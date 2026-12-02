// Real MCP stdio adapter + isolated random-port CLI bridge. Temporary files stay in the owned CLI package.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket from 'ws';
import {createBridge} from '../../../../cli/lib/bridge.mjs';
import {toolDescriptors} from '../../../../cli/lib/tool-contract.mjs';
const code = 'e'.repeat(48);
const home = fs.mkdtempSync(path.join(fileURLToPath(new URL('../../../../cli/tests/', import.meta.url)), '.adapter-'));
fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
const bridge = createBridge({code, wsPort: 0, httpPort: 0, log: () => {}});
await bridge.ready;
const transport = new StdioClientTransport({command: process.execPath,
    args: ['scripts/gandi-mcp.mjs'], cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    env: {...process.env, GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${bridge.http.address().port}`}, stderr: 'pipe'});
const client = new Client({name: 'adapter-test', version: '1.0.0'});
let editor;
try {
    editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
    await once(editor, 'open');
    const paired = once(editor, 'message');
    editor.send(JSON.stringify({type: 'pair', code, generation: 'project-A'}));
    const first = JSON.parse((await paired)[0].toString());
    assert.equal(first.type, 'paired');
    const incoming = [];
    editor.on('message', frame => {
        const request = JSON.parse(frame.toString());
        if (request.type !== 'request') return;
        incoming.push(request);
        editor.send(JSON.stringify({type: 'response', id: request.id, result: {method: request.method, ref: request.args.ref}}));
    });
    let diagnostic = '';
    transport.stderr.on('data', chunk => { diagnostic += chunk.toString(); });
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    for (const descriptor of toolDescriptors) {
        const exposed = tools.find(tool => tool.name === descriptor.name);
        assert.deepEqual(exposed.inputSchema, descriptor.inputSchema);
    }
    assert.ok(tools.some(tool => tool.name === 'bind_project'));
    const call = async (name, args = {}) => {
        const result = await client.callTool({name, arguments: args});
        return {error: result.isError === true, value: JSON.parse(result.content[0].text)};
    };
    assert.deepEqual((await call('read_file', {ref: 'sprite/page.js'})).value, {method: 'read_file', ref: 'sprite/page.js'});
    assert.equal(incoming.at(-1).generation, 'project-A');
    assert.equal(incoming.at(-1).session, first.session);
    const write = {ref: 'sprite/page.js', content: 'text', baseRev: 'one'};
    assert.equal((await call('write_file', write)).value.code, 'E_PROJECT_CHANGED');
    assert.equal((await call('run', {seconds: 2})).value.code, 'E_ARGS');
    assert.equal((await call('write_file', {...write, unknown: true})).value.code, 'E_ARGS');
    assert.equal((await call('bind_project')).value.bound, true);
    assert.equal((await call('write_file', write)).value.method, 'write_file');
    const reset = once(editor, 'message');
    editor.send(JSON.stringify({type: 'project-reset', generation: 'project-B', loading: false}));
    await reset;
    assert.equal((await call('write_file', write)).value.code, 'E_PROJECT_CHANGED');
    assert.equal((await call('run', {})).value.code, 'E_PROJECT_CHANGED');
    assert.equal((await call('read_file', {ref: 'sprite/page.js'})).value.method, 'read_file');
    assert.equal((await call('bind_project')).value.generation, 'project-B');
    assert.equal((await call('run', {frames: 2})).value.method, 'run');
    // MCP cancellation must abort adapter HTTP and send browser cancellation (not merely discard a reply).
    editor.removeAllListeners('message');
    const requestFrame = once(editor, 'message');
    const abort = new AbortController();
    const pending = client.callTool({name: 'get_overview', arguments: {}}, undefined, {signal: abort.signal}).catch(error => error);
    const active = JSON.parse((await requestFrame)[0].toString());
    assert.equal(active.type, 'request');
    const cancelFrame = once(editor, 'message');
    abort.abort();
    await pending;
    const timeout = setTimeout(() => { editor.terminate(); }, 5000);
    try { assert.deepEqual(JSON.parse((await cancelFrame)[0].toString()), {type: 'cancel', id: active.id}); }
    finally { clearTimeout(timeout); }
    assert.match(diagnostic, /Using the running gandi connect bridge/);
    assert.doesNotMatch(diagnostic, /already in use/);
    console.log('MCP adapter: shared metadata, strict args, explicit binding, project reset and random ports passed');
} finally {
    await client.close(); editor?.close(); await bridge.close(); fs.rmSync(home, {recursive: true, force: true});
}
