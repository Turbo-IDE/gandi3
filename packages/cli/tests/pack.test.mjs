import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import WebSocket from 'ws';

const root = fileURLToPath(new URL('../', import.meta.url));
// The test packs and installs the way users do, with npm itself. Under `pnpm test` npm_execpath points at pnpm,
// whose pack takes other flags, so only use it when it is npm; otherwise find the npm bundled with this Node.
const npmCli = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')
].find(candidate => candidate && /npm-cli\.c?js$/.test(candidate) && fs.existsSync(candidate));
const invoke = (bin, env, args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {env: {...process.env, ...env}});
    const out = []; const err = [];
    child.stdout.on('data', chunk => out.push(chunk)); child.stderr.on('data', chunk => err.push(chunk)); child.once('error', reject);
    const timer = setTimeout(() => { child.kill(); reject(new Error('Installed command timed out')); }, 10000);
    child.once('close', code => {
        clearTimeout(timer);
        try { resolve({code, data: JSON.parse(Buffer.concat(code === 0 ? out : err).toString())}); }
        catch (value) { reject(new Error(`${value.message}: ${Buffer.concat(err).toString()}`)); }
    });
});
test('packed tarball installs cleanly offline and performs first connect/read/check/write/run', {timeout: 60000}, async () => {
    const temporary = fs.mkdtempSync(path.join(root, 'tests/.pack-'));
    const consumer = path.join(temporary, 'consumer'); const home = path.join(temporary, 'config');
    fs.mkdirSync(consumer); fs.mkdirSync(home);
    let connect; let editor;
    const npm = args => {
        const result = spawnSync(process.execPath, [npmCli, ...args, '--cache', path.join(temporary, 'cache')],
            {cwd: root, stdio: 'inherit', timeout: 30000});
        assert.equal(result.status, 0, `npm ${args.join(' ')}: ${result.error?.message ?? ''}`);
    };
    try {
        npm(['pack', '.', '--pack-destination', temporary]);
        // Use the already installed declared dependency tarball, so no registry or global cache is required.
        // npm may hoist ws to the editor's node_modules instead of this package's directory.
        const require = createRequire(import.meta.url);
        const dependencyRoot = path.dirname(require.resolve('ws/package.json'));
        npm(['pack', dependencyRoot, '--pack-destination', temporary]);
        const wsTarball = fs.readdirSync(temporary).find(name => /^ws-.*\.tgz$/.test(name));
        const cliTarball = fs.readdirSync(temporary).find(name => /^kukemc-gandi-cli-.*\.tgz$/.test(name));
        assert.ok(wsTarball && cliTarball);
        npm(['install', '--prefix', consumer, '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
            path.join(temporary, wsTarball), path.join(temporary, cliTarball)]);
        const installed = path.join(consumer, 'node_modules/@kukemc/gandi-cli');
        assert.equal(fs.existsSync(path.join(installed, 'tests')), false);
        assert.deepEqual(fs.readdirSync(path.join(installed, 'bin')), ['gandi.mjs'], 'Only the real CLI entry is shipped, never concurrent test fixtures');
        const installedPackage = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'));
        assert.equal(installedPackage.name, '@kukemc/gandi-cli');
        assert.equal(installedPackage.license, 'MIT');
        assert.equal(installedPackage.publishConfig.registry, 'https://registry.npmjs.org/');
        assert.equal(installedPackage.publishConfig.access, 'public');
        assert.equal(installedPackage.publishConfig.tag, 'latest');
        assert.match(fs.readFileSync(path.join(installed, 'LICENSE'), 'utf8'), /MIT License/);
        assert.equal(installedPackage.scripts.preinstall, undefined);
        assert.equal(installedPackage.scripts.install, undefined);
        assert.equal(installedPackage.scripts.postinstall, undefined);
        assert.equal(installedPackage.exports['./tool-contract'].types, './lib/tool-contract.d.mts');
        assert.equal(installedPackage.exports['./tool-contract'].import, './lib/tool-contract.mjs');
        const contract = await import(new URL(`file:///${path.join(installed, 'lib/tool-contract.mjs').replaceAll('\\', '/')}`));
        assert.ok(contract.toolContract.run.inputSchema.properties.frames);
        const installedGuides = await import(new URL(`file:///${path.join(installed, 'lib/guides.mjs').replaceAll('\\', '/')}`));
        for (const topic of ['development', 'recommended-extensions', 'organization', 'layout', 'project-settings']) {
            assert.ok(installedGuides.guides[topic]);
            assert.ok(contract.toolContract.get_guide.inputSchema.properties.topic.enum.includes(topic));
        }
        assert.equal(fs.existsSync(path.join(installed, 'lib/development-guides.d.mts')), true);
        const bin = path.join(installed, 'bin/gandi.mjs');
        const baseEnv = {...process.env, GANDI_CLI_HOME: home, GANDI_CLI_WS_PORT: '0', GANDI_CLI_HTTP_PORT: '0'};
        delete baseEnv.GANDI_CLI_ENDPOINT;
        connect = spawn(process.execPath, [bin, 'connect'], {env: baseEnv});
        let logs = '';
        const started = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Installed connect not ready: ${logs}`)), 10000);
            connect.stderr.on('data', chunk => {
                logs += chunk.toString();
                const match = /listening on 127\.0\.0\.1:(\d+) \(editor\), (\d+) \(CLI\)/.exec(logs);
                if (match) { clearTimeout(timer); resolve({ws: Number(match[1]), http: Number(match[2])}); }
            });
            connect.once('error', reject);
        });
        const ports = await started;
        const code = JSON.parse(fs.readFileSync(path.join(home, 'cli-pairing.json'), 'utf8')).code;
        const env = {...baseEnv, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${ports.http}`};
        // Even a second connect on DIFFERENT random ports must not replace a live owner's credentials.
        assert.equal((await invoke(bin, baseEnv, ['connect', '--new-code'])).data.error.code, 'E_BUSY');
        assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'cli-pairing.json'), 'utf8')).code, code);
        assert.equal((await invoke(bin, env, ['doctor'])).data.paired, false);
        editor = new WebSocket(`ws://127.0.0.1:${ports.ws}`); await once(editor, 'open');
        const paired = once(editor, 'message'); editor.send(JSON.stringify({type: 'pair', code, generation: 'packed-project'})); await paired;
        editor.on('message', frame => {
            const item = JSON.parse(frame.toString());
            if (item.type !== 'request') return;
            const result = item.method === 'read_file' ? {content: 'original', rev: 'r1'} :
                item.method === 'check' ? {valid: true} : item.method === 'get_overview' ? {project: 'pack fixture'} : item.args;
            editor.send(JSON.stringify({type: 'response', id: item.id, result}));
        });
        assert.equal((await invoke(bin, env, ['bind'])).data.bound, true);
        assert.equal((await invoke(bin, env, ['read', 'page'])).data.rev, 'r1');
        const draft = path.join(temporary, 'draft.js'); fs.writeFileSync(draft, 'when.flagclicked(() => {});');
        assert.equal((await invoke(bin, env, ['check', 'page', '--file', draft])).data.valid, true);
        assert.equal((await invoke(bin, env, ['write', 'page', '--file', draft, '--base-rev', 'r1'])).data.content, 'when.flagclicked(() => {});');
        assert.equal((await invoke(bin, env, ['run', '--json', '{"frames":120}'])).data.frames, 120);
        assert.equal((await invoke(bin, env, ['run', '--json', '{"seconds":2}'])).data.error.code, 'E_ARGS');
    } finally {
        editor?.close();
        if (connect && connect.exitCode === null) { const exited = once(connect, 'exit'); connect.kill(); await exited; }
        // Explicitly verified temp directory is a direct child of the owned tests directory.
        assert.equal(path.dirname(temporary), path.join(root, 'tests'));
        fs.rmSync(temporary, {recursive: true, force: true});
    }
});
