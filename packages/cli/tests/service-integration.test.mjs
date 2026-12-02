import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const invoke = (bin, env, args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {env, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    const deadline = setTimeout(() => {child.kill();reject(new Error('CLI lifecycle command timeout'));}, 15000);
    child.stdout.on('data', chunk => {stdout += chunk;});child.stderr.on('data', chunk => {stderr += chunk;});
    child.on('error', error => {clearTimeout(deadline);reject(error);});
    child.on('close', code => {clearTimeout(deadline);resolve({code, stdout, stderr});});
});
const success = result => {assert.equal(result.code, 0, result.stderr);return JSON.parse(result.stdout);};

test('actual CLI detached start, doctor, stop and restart preserve grants without touching fixed live port', async () => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'gandi-service-integration-'));
    const copied = path.join(temporary, 'package'), home = path.join(temporary, 'home');
    const reservation = createServer();
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    const env = {...process.env, GANDI_CLI_HOME: home};
    for (const key of ['GANDI_CLI_ENDPOINT', 'GANDI_CLI_HTTP_PORT', 'GANDI_CLI_WS_PORT', 'GANDI_CLI_PROFILE']) delete env[key];
    const bin = path.join(copied, 'bin', 'gandi.mjs');
    let started = false;
    try {
        await fs.mkdir(copied, {recursive: true});
        for (const directory of ['bin', 'lib']) await fs.cp(path.join(packageRoot, directory), path.join(copied, directory), {recursive: true});
        await fs.mkdir(path.join(copied, 'node_modules'), {recursive: true});
        const ws = path.dirname(createRequire(import.meta.url).resolve('ws/package.json'));
        await fs.cp(ws, path.join(copied, 'node_modules', 'ws'), {recursive: true});
        // The hub port is configurable (GANDI_CLI_HUB_PORT), so the isolated copy needs no source rewriting.
        env.GANDI_CLI_HUB_PORT = String(port);
        const first = success(await invoke(bin, env, ['start']));started = true;
        assert.equal(first.started, true);assert.equal(first.running, true);assert.equal(first.endpoint, `http://127.0.0.1:${port}`);
        const credentialPath = path.join(home, 'cli-pairing.json');
        const credential = await fs.readFile(credentialPath, 'utf8');
        assert(!JSON.stringify(first).includes(JSON.parse(credential).code));
        const second = success(await invoke(bin, env, ['start']));
        assert.equal(second.started, false);assert.equal(second.pid, first.pid);
        const doctor = success(await invoke(bin, env, ['doctor']));
        assert.equal(doctor.bridge, true);assert.equal(doctor.paired, false);assert.match(doctor.next, /Connect CLI/);
        const grantsPath = path.join(home, 'website-grants.json');
        const grants = JSON.parse(await fs.readFile(grantsPath, 'utf8'));
        grants.grants = [{origin: 'https://gandi.kuke.ink', hash: 'd'.repeat(64)}];
        // Write only this isolated dormant fixture, never live user grant state.
        success(await invoke(bin, env, ['stop']));started = false;
        await fs.writeFile(grantsPath, JSON.stringify(grants));
        assert.equal(success(await invoke(bin, env, ['stop'])).alreadyStopped, true);
        const restarted = success(await invoke(bin, env, ['start']));started = true;
        assert.equal(restarted.started, true);
        assert.deepEqual(JSON.parse(await fs.readFile(grantsPath, 'utf8')), grants);
        assert.equal(await fs.readFile(credentialPath, 'utf8'), credential);
        success(await invoke(bin, env, ['stop']));started = false;
        assert.deepEqual(JSON.parse(await fs.readFile(grantsPath, 'utf8')), grants);
        await assert.rejects(fs.stat(path.join(home, 'cli-startup.lock')), {code: 'ENOENT'});
    } finally {
        if (started) success(await invoke(bin, env, ['stop']));
        assert.equal(path.dirname(temporary), os.tmpdir());assert.match(path.basename(temporary), /^gandi-service-integration-/);
        await fs.rm(temporary, {recursive: true, force: true});
    }
});
