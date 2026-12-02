import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

export const configDir = () => process.env.GANDI_CLI_HOME || path.join(
    process.env.APPDATA || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'gandi3');
export const codePath = () => path.join(configDir(), 'cli-pairing.json');
const profileSuffix = () => {
    const name = process.env.GANDI_CLI_PROFILE;
    if (!name) return '';
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) throw Object.assign(new Error('Invalid CLI profile name'), {code: 'E_ARGS'});
    return `.${name}`;
};
export const bindingPath = () => path.join(configDir(), `cli-binding${profileSuffix()}.json`);
export const bridgeEndpoint = () => {
    const selected = !process.env.GANDI_CLI_ENDPOINT && !process.env.GANDI_CLI_HTTP_PORT ? readDeviceSelection() : null;
    const url = new URL(process.env.GANDI_CLI_ENDPOINT || selected?.endpoint || `http://127.0.0.1:${process.env.GANDI_CLI_HTTP_PORT ?? 17395}`);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) throw Object.assign(new Error('Bridge endpoint must be a loopback HTTP origin'), {code: 'E_ARGS'});
    return url.origin;
};
/** Where this process looks for credentials: lets a failed connection explain which HOME it used. */
export const homeDiagnostics = () => ({configDir: configDir(), codePath: codePath(), codeFileExists: fs.existsSync(codePath()),
    profile: process.env.GANDI_CLI_PROFILE || null, customHome: Boolean(process.env.GANDI_CLI_HOME)});
export const cliVersion = (() => {
    try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? 'unknown'; }
    catch { return 'unknown'; }
})();
export const readPairingCode = () => {
    try {
        const saved = JSON.parse(fs.readFileSync(codePath(), 'utf8'));
        return /^[a-f0-9]{48}$/.test(saved?.code) ? saved.code : null;
    } catch { return null; }
};
/** Client commands must not create/rotate credentials while a running bridge owns them. */
export const pairingCode = () => readPairingCode() || (() => {
    throw Object.assign(new Error(`No saved credential file at ${codePath()}; start gandi connect with this GANDI_CLI_HOME, or point GANDI_CLI_HOME at the directory the running hub uses`),
        {code: 'E_NO_CREDENTIAL', details: homeDiagnostics()});
})();
export const preparePairingCode = ({rotate = false} = {}) => (!rotate && readPairingCode()) || randomBytes(24).toString('hex');
export const savePairingCode = code => {
    fs.mkdirSync(configDir(), {recursive: true, mode: 0o700});
    const temporary = `${codePath()}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({code, created: new Date().toISOString()}), {mode: 0o600, flag: 'wx'});
    try { fs.renameSync(temporary, codePath()); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
};
export const startupLockPath = () => path.join(configDir(), 'cli-startup.lock');
const processAlive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code === 'EPERM'; } // EPERM: exists but belongs to someone else
};
/**
 * The startup lock is held for the lifetime of the hub process. A lock whose recorded pid no longer exists was left
 * by a crash or a killed terminal: it is reclaimed, otherwise `gandi start` would time out forever. A lock without a
 * readable pid is only reclaimed once it is old enough that a startup still writing it is impossible.
 */
export const startupLockHolder = () => {
    let raw;
    try { raw = fs.readFileSync(startupLockPath(), 'utf8'); } catch { return null; }
    let pid = null;
    try { pid = JSON.parse(raw)?.pid ?? null; } catch { /* half-written */ }
    if (Number.isSafeInteger(pid) && pid > 0) return {pid, alive: processAlive(pid)};
    let age = 0;
    try { age = Date.now() - fs.statSync(startupLockPath()).mtimeMs; } catch { return null; }
    return {pid: null, alive: age < 10000};
};
/**
 * `hubDown`: the caller has just seen the hub port refuse connections. The hub listens within a second of taking the
 * lock, so an older lock with nothing listening is stale even if its pid has since been reused by another program.
 */
export const reclaimDeadStartupLock = ({hubDown = false} = {}) => {
    const holder = startupLockHolder();
    if (!holder) return false;
    let age = 0;
    try { age = Date.now() - fs.statSync(startupLockPath()).mtimeMs; } catch { return false; }
    if (holder.alive && !(hubDown && age > 15000)) return false;
    try { fs.unlinkSync(startupLockPath()); return true; } catch { return false; }
};
/** Serialize startup/credential publication. A lock left by a process that no longer exists is reclaimed. */
export const acquireStartupLock = () => {
    fs.mkdirSync(configDir(), {recursive: true, mode: 0o700});
    const lock = startupLockPath();
    let descriptor;
    for (let attempt = 0; ; attempt++) {
        try { descriptor = fs.openSync(lock, 'wx', 0o600); break; }
        catch (value) {
            if (value.code === 'EEXIST' && attempt === 0 && reclaimDeadStartupLock()) continue;
            if (value.code === 'EEXIST') throw Object.assign(new Error(`Another CLI hub (pid ${startupLockHolder()?.pid ?? 'unknown'}) owns ${lock}; ` +
                'run gandi stop, or gandi restart'), {code: 'E_BUSY'});
            throw value;
        }
    }
    fs.writeFileSync(descriptor, JSON.stringify({pid: process.pid}));
    let released = false;
    return () => {
        if (released) return;
        released = true;
        fs.closeSync(descriptor);
        // already reclaimed by a later start that saw no hub listening: nothing left to remove
        try { fs.unlinkSync(lock); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    };
};
export const readBinding = () => {
    try { return JSON.parse(fs.readFileSync(bindingPath(), 'utf8')); }
    catch { return null; }
};
export const writeBinding = value => {
    fs.mkdirSync(configDir(), {recursive: true, mode: 0o700});
    fs.writeFileSync(bindingPath(), JSON.stringify(value), {mode: 0o600});
};
/** The hub port is fixed unless GANDI_CLI_HUB_PORT is set (tests and side-by-side hubs). */
export const deviceHubPort = () => {
    const raw = process.env.GANDI_CLI_HUB_PORT;
    if (raw === undefined || raw === '') return 17396;
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Object.assign(new Error('GANDI_CLI_HUB_PORT must be an integer from 1 to 65535'), {code: 'E_ARGS'});
    return port;
};
export const deviceHubEndpoint = () => `http://127.0.0.1:${deviceHubPort()}`;
export const deviceSelectionPath = () => path.join(configDir(), `cli-editor${profileSuffix()}.json`);
export const readDeviceSelection = () => {
    try {return JSON.parse(fs.readFileSync(deviceSelectionPath(), 'utf8'));} catch {return null;}
};
export const writeDeviceSelection = value => {
    fs.mkdirSync(configDir(), {recursive: true, mode: 0o700});
    fs.writeFileSync(deviceSelectionPath(), JSON.stringify(value), {mode: 0o600});
};
export const bindingForEndpoint = () => {
    const binding = readBinding();
    return binding?.endpoint === bridgeEndpoint() ? binding : null;
};
