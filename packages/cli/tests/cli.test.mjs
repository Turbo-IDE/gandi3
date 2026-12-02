import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import WebSocket from 'ws';
import {createBridge} from '../lib/bridge.mjs';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const temporaryRoot = fileURLToPath(new URL('./', import.meta.url));
export const invoke = (binPath, env, arguments_, input) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binPath, ...arguments_], {env: {...process.env, ...env}});
    const stdout = []; const stderr = [];
    child.stdout.on('data', data => stdout.push(data)); child.stderr.on('data', data => stderr.push(data));
    child.once('error', reject);
    const timer = setTimeout(() => { child.kill(); reject(new Error('CLI command timed out')); }, 15000);
    child.once('close', code => {
        clearTimeout(timer);
        const out = Buffer.concat(stdout).toString(); const err = Buffer.concat(stderr).toString();
        try { resolve({code, stdout: out, stderr: err, result: JSON.parse(code === 0 ? out : err)}); }
        catch (value) { reject(new Error(`${value.message}: ${err || out}`)); }
    });
    if (input) {
        let index = 0;
        const write = () => { if (index === input.length) child.stdin.end(); else { child.stdin.write(input.subarray(index, ++index)); setImmediate(write); } };
        write();
    } else child.stdin.end();
});
test('CLI strict flags, runtime discovery, UTF-8 stdin and consistent project binding', async () => {
    const home = fs.mkdtempSync(path.join(temporaryRoot, '.cli-test-'));
    const code = 'f'.repeat(48);
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log: () => {}});
    let editor;
    try {
        await bridge.ready;
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${bridge.http.address().port}`};
        const run = (...args) => invoke(bin, env, args);
        assert.equal((await run('guide', 'start')).code, 0);
        assert.equal((await run('doctor')).result.paired, false);
        for (const args of [['patch', '--file', 'missing', '--dryrun'], ['patch', '--file'],
            ['write', 'p', '--file', 'missing', '--stdin', '--base-rev', 'null'], ['run', '--json', '{}', '--json', '{}'],
            ['overview', 'extra'], ['guide', 'scripts', '--seconds', '2'], ['run', '--json', ''], ['run', '--args-file', ''], ['read', 'p', '--limit', '0']]) {
            const answer = await run(...args);
            assert.equal(answer.result.error.code, 'E_ARGS', JSON.stringify(args));
        }
        assert.equal((await run('run', '--json', '{"seconds":2}')).result.error.code, 'E_ARGS');
        assert.equal((await run('call', 'unknown')).result.error.code, 'E_TOOL');
        editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
        await once(editor, 'open');
        const paired = once(editor, 'message');
        editor.send(JSON.stringify({type: 'pair', code, generation: 1}));
        await paired;
        const incoming = [];
        editor.on('message', frame => {
            const item = JSON.parse(frame.toString());
            if (item.type !== 'request') return;
            incoming.push(item);
            const result = item.method === 'get_overview' ? {total: 1, project: 'test'} :
                item.method === 'get_guide' ? `authoritative ${item.args.topic}: async function main({vfs, tools, net, input, log}) expectedRev` :
                    item.method === 'list_files' ? (item.args.kind === 'sprite' && !item.args.includeRig ?
                        {files: [{id: 'sprite', path: '/hero/sprite.json', kind: 'sprite', rev: 'one'}], hidden: {rig: 7}, hint: 'hidden'} :
                        [{id: 'page', path: '/hero/main.js', kind: 'blocks', rev: 'one'}]) :
                    item.method === 'write_file' && item.args.ref === '/hero/warn.js' ?
                        {...item.args, warnings: [{code: 'W_TEST', message: 'careful', line: 2}], notes: ['a note']} : item.args;
            editor.send(JSON.stringify({type: 'response', id: item.id, result}));
        });
        assert.equal((await run('run')).result.error.code, 'E_NOT_BOUND');
        assert.equal((await run('call', 'run')).result.error.code, 'E_NOT_BOUND');
        assert.equal((await run('bind')).result.bound, true);
        assert.equal((await run('files', '--kind', 'blocks')).result[0].kind, 'blocks');
        // rig files hidden: stdout stays the plain array, the hidden count goes to stderr; --include-rig maps to includeRig
        const hidden = await run('files', '--kind', 'sprite');
        assert.ok(Array.isArray(hidden.result)); assert.equal(hidden.result[0].kind, 'sprite');
        assert.match(hidden.stderr, /7 rig file\(s\) hidden.*--include-rig/);
        await run('files', '--kind', 'sprite', '--include-rig');
        assert.equal(incoming.at(-1).args.includeRig, true);
        assert.deepEqual((await run('files', '**/*.js', '--kind', 'blocks', '--limit', '5')).result,
            {glob:'**/*.js',kind:'blocks',limit:5});
        assert.equal(incoming.at(-1).method, 'find_files');
        assert.deepEqual((await run('grep', 'score', '--glob', '**/*.js', '--context', '2', '--count')).result,
            {query:'score',glob:'**/*.js',context:2,mode:'count'});
        assert.equal(incoming.at(-1).method, 'search_files');
        assert.deepEqual((await run('read', 'p', '--offset', '2', '--limit', '5')).result,{ref:'p',offset:2,limit:5});
        assert.equal((await run('grep', 'x', '--files', '--count')).result.error.code,'E_ARGS');
        assert.equal((await run('files', '*.js', '--json', '{"glob":"*.png"}')).result.error.code,'E_ARGS');
        assert.equal((await run('export', '--output', 'out.zip')).result.error.code,'E_ARGS');
        assert.ok((await run('operations')).result.operations.length > 0);
        assert.match((await run('guide', 'scripts')).result.content, /main\(\{vfs/);
        assert.equal(incoming.at(-1).method, 'get_guide');
        assert.equal((await run('tools')).result.editorTools.find(tool => tool.name === 'run').inputSchema.additionalProperties, false);
        const content = 'when.flagclicked(() => { looks.say("中🙂文"); });';
        const written = await invoke(bin, env, ['write', '/hero/battle/logic.js', '--stdin', '--base-rev', 'null'], Buffer.from(content));
        assert.equal(written.result.content, content);
        assert.equal(written.stderr, '', 'no warnings, nothing on stderr');
        // compile warnings / notes: stdout JSON complete, one summary line on stderr
        const warned = await invoke(bin, env, ['write', '/hero/warn.js', '--stdin', '--base-rev', 'null'], Buffer.from(content));
        assert.equal(warned.result.warnings[0].code, 'W_TEST'); assert.deepEqual(warned.result.notes, ['a note']);
        assert.match(warned.stderr, /^gandi: 1 warning\(s\): W_TEST \(line 2\); 1 note\(s\)/);
        assert.equal((await run('run', '--json', '{"frames":120}')).result.frames, 120);
        assert.equal((await run('call', 'run', '--json', '{"frames":120}')).result.frames, 120);
        assert.equal(incoming.at(-1).generation, 1);
        const reset = once(editor, 'message');
        editor.send(JSON.stringify({type: 'project-reset', generation: 2, loading: false}));
        await reset;
        assert.equal((await run('doctor')).result.bound, false);
        assert.equal((await run('run')).result.error.code, 'E_PROJECT_CHANGED');
    } finally {
        editor?.close(); await bridge.close();
        fs.rmSync(home, {recursive: true, force: true});
    }
});
test('failed connect --new-code preserves credentials and exits without ready log', async () => {
    const home = fs.mkdtempSync(path.join(temporaryRoot, '.startup-test-'));
    const code = 'a'.repeat(48);
    const credential = path.join(home, 'cli-pairing.json');
    const contents = JSON.stringify({code});
    fs.writeFileSync(credential, contents);
    const blocker = createServer(); blocker.listen(0, '127.0.0.1'); await once(blocker, 'listening');
    try {
        const answer = await invoke(bin, {GANDI_CLI_HOME: home, GANDI_CLI_WS_PORT: '0',
            GANDI_CLI_HTTP_PORT: String(blocker.address().port)}, ['connect', '--new-code']);
        assert.equal(answer.code, 1);
        assert.equal(answer.result.error.code, 'EADDRINUSE');
        assert.doesNotMatch(answer.stderr, /bridge listening/);
        assert.equal(fs.readFileSync(credential, 'utf8'), contents);
        assert.equal(fs.existsSync(path.join(home, 'cli-startup.lock')), false);
    } finally { await new Promise(resolve => blocker.close(resolve)); fs.rmSync(home, {recursive: true, force: true}); }
});
