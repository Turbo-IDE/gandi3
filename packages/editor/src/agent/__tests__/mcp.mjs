import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket from 'ws';
import {fileURLToPath} from 'node:url';
const guiRoot = fileURLToPath(new URL('../../../', import.meta.url));

const transport = new StdioClientTransport({command: process.execPath,
    args: ['scripts/gandi-mcp.mjs'], cwd: guiRoot, env: {...process.env, GANDI_MCP_TEST_PORT: '0'},
    stderr: 'pipe'});
const client = new Client({name: 'integration-test', version: '1.0.0'});
let ws;
try {
    const pairing = new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error(`MCP did not start: ${output}`)), 10000);
        transport.stderr.on('data', chunk => {
            output += chunk.toString();
            const match = /Port: (\d+);.*pairing code: ([a-f0-9]{48})/.exec(output);
            if (match) { clearTimeout(timer); resolve({port: Number(match[1]), code: match[2]}); }
        });
    });
    await client.connect(transport);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    assert.deepEqual(names.sort(), ['add_extension', 'apply_patch', 'arrange', 'assert', 'begin_turn', 'bind_project', 'changes_since', 'check',
        'get_blocks_help', 'get_guide', 'get_overview', 'get_project_settings', 'set_project_settings', 'list_extensions', 'list_files', 'list_restore_points', 'list_scenes', 'list_turns', 'lookup_extension',
        'cancel_operation', 'export_project', 'find_files', 'operation_status', 'search_files', 'get_extension_blocks', 'list_extension_sources',
        'preview_edit', 'edit_file', 'validate_test_suite', 'run_test_suite',
        'project_outline', 'read_file', 'read_logs', 'read_state', 'restore', 'run', 'run_sandbox_js', 'runner_close',
        'runner_reload', 'runner_status', 'save_restore_point', 'scene_edit', 'scene_runtime', 'undo_turn', 'view', 'write_file'].sort());
    // 运行调试那几个都能选在哪跑：后台舞台（默认）或编辑器舞台
    const tools = (await client.listTools()).tools;
    for (const name of ['run', 'read_state', 'assert', 'view']) {
        const runner = tools.find(tool => tool.name === name).inputSchema.properties.runner;
        assert.deepEqual(runner?.enum, ['background', 'host-stage'], `${name} has a runner option`);
    }
    // 协作中写入不再一刀切拒绝：描述里写的是按账号权限检查、实时同步
    for (const name of ['write_file', 'apply_patch', 'run_sandbox_js', 'add_extension']) {
        const description = tools.find(tool => tool.name === name).description;
        assert.ok(/checked against the paired user's own permissions/.test(description), `${name} describes collab writes`);
        assert.ok(!/Refused in collaborative rooms/.test(description), `${name} no longer refuses in rooms`);
    }
    const unpaired = await client.callTool({name: 'list_files', arguments: {}});
    assert.equal(unpaired.isError, true);
    assert.equal(JSON.parse(unpaired.content[0].text).code, 'E_NO_EDITOR');
    const {port, code} = await pairing;
    // 配对被拒要说原因：码不对 → E_BAD_CODE，已被占用 → E_ALREADY_PAIRED；都先收到 pair-error 再断开
    const tryPair = async sendCode => {
        const peer = new WebSocket(`ws://127.0.0.1:${port}`);
        await new Promise((resolve, reject) => { peer.once('open', resolve); peer.once('error', reject); });
        const first = new Promise(resolve => peer.once('message', frame => resolve(JSON.parse(frame.toString()))));
        const closed = new Promise(resolve => peer.once('close', resolve));
        peer.send(JSON.stringify({type: 'pair', code: sendCode}));
        return {peer, reply: await first, closed};
    };
    const wrong = await tryPair('0'.repeat(48));
    assert.equal(wrong.reply.type, 'pair-error');
    assert.equal(wrong.reply.code, 'E_BAD_CODE');
    await wrong.closed;
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({type: 'pair', code}));
    assert.equal(JSON.parse((await new Promise(resolve => ws.once('message', resolve))).toString()).type, 'paired');
    const second = await tryPair(code);
    assert.equal(second.reply.code, 'E_ALREADY_PAIRED');
    await second.closed;
    ws.on('message', frame => {
        const message = JSON.parse(frame.toString());
        if (message.type !== 'request') return;
        assert.equal(typeof message.session, 'string');
        assert.equal(message.generation, 0); // legacy mock pair deliberately omits generation
        let result;
        let error;
        if (message.method === 'list_files') result = [{id: 'test', path: '/test.js', rev: 'abc'}];
        else if (message.method === 'get_overview') result = {total: 1, byKind: {code: 1}};
        else if (message.method === 'read_file') result = {content: 'hello', rev: 'abc'};
        else if (message.method === 'search_files') result = {results: [{id: 'test', line: 1, column: 1}]};
        else if (message.method === 'check') result = {valid: false, diagnostics: [{code: 'E_UNKNOWN_BLOCK'}]};
        else if (message.method === 'get_blocks_help') result = [{opcode: 'motion_movesteps'}];
        else if (message.method === 'get_guide') result = 'Use category.opcode';
        else if (message.method === 'list_extensions') result = {count: 1,
            extensions: [{extensionId: 'gandiLighting', name: '光照', loaded: false}]};
        else if (message.method === 'add_extension') result = {extensionId: message.args.extensionId,
            loaded: true, alreadyLoaded: false};
        else if (message.args.baseRev === null && message.args.ref === '/自动化/scripts/demo.js')
            result = {kind: 'script', content: message.args.content, rev: 'script-rev'};
        else if (message.args.baseRev !== 'abc') error = {code: 'E_CONFLICT', message: 'Changed'};
        else result = {content: message.args.content, rev: 'def'};
        ws.send(JSON.stringify({type: 'response', id: message.id, result, error}));
    });
    assert.equal(JSON.parse((await client.callTool({name: 'list_files', arguments: {}})).content[0].text)[0].id, 'test');
    assert.equal(JSON.parse((await client.callTool({name: 'read_file', arguments: {ref: 'test'}})).content[0].text).content, 'hello');
    assert.equal(JSON.parse((await client.callTool({name: 'get_overview', arguments: {}})).content[0].text).total, 1);
    assert.equal(JSON.parse((await client.callTool({name: 'search_files', arguments: {query: 'hello'}})).content[0].text).results[0].line, 1);
    assert.equal(JSON.parse((await client.callTool({name: 'check', arguments: {ref: 'test', content: 'invalid'}})).content[0].text).valid, false);
    assert.equal(JSON.parse((await client.callTool({name: 'get_blocks_help', arguments: {query: 'move'}})).content[0].text)[0].opcode, 'motion_movesteps');
    assert.match(JSON.parse((await client.callTool({name: 'get_guide', arguments: {topic: 'syntax'}})).content[0].text), /category/);
    assert.ok((await client.listTools()).tools.find(tool => tool.name === 'get_guide')
        .inputSchema.properties.topic.enum.includes('comments'));
    assert.equal(JSON.parse((await client.callTool({name: 'list_extensions', arguments: {query: '光照'}}))
        .content[0].text).extensions[0].extensionId, 'gandiLighting');
    const notBound = await client.callTool({name: 'write_file', arguments: {ref: 'test', content: 'world', baseRev: 'abc'}});
    assert.equal(JSON.parse(notBound.content[0].text).code, 'E_PROJECT_CHANGED');
    assert.equal(JSON.parse((await client.callTool({name: 'bind_project', arguments: {}})).content[0].text).bound, true);
    const unknownArg = await client.callTool({name: 'run', arguments: {seconds: 2}});
    assert.equal(JSON.parse(unknownArg.content[0].text).code, 'E_ARGS');
    assert.equal(JSON.parse((await client.callTool({name: 'add_extension', arguments: {extensionId: 'gandiLighting'}}))
        .content[0].text).loaded, true);
    const written = await client.callTool({name: 'write_file', arguments: {ref: 'test', content: 'world', baseRev: 'abc'}});
    assert.equal(JSON.parse(written.content[0].text).content, 'world');
    const created = await client.callTool({name: 'write_file', arguments: {
        ref: '/自动化/scripts/demo.js', content: 'async function main() {}', baseRev: null}});
    assert.equal(JSON.parse(created.content[0].text).kind, 'script');
    const conflict = await client.callTool({name: 'write_file', arguments: {ref: 'test', content: 'x', baseRev: 'old'}});
    assert.equal(conflict.isError, true);
    assert.equal(JSON.parse(conflict.content[0].text).code, 'E_CONFLICT');
    console.log('MCP stdio initialize, tools/list, pairing, tools/call and structured conflict passed');
} finally {
    ws?.close();
    await client.close();
}
