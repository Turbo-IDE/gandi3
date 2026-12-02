import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {toolDescriptors, toolContract, validateToolArgs, requiresBinding, isReadonlyTool} from '../lib/tool-contract.mjs';
import {commandHelp} from '../lib/project-guides.mjs';
import {assertExactToolNames} from './tool-names.mjs';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const temporaryRoot = fileURLToPath(new URL('./', import.meta.url));
const discovery = ['list_extensions', 'lookup_extension', 'get_extension_blocks', 'list_extension_sources'];
const invoke = (env, args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {env: {...process.env, ...env}});
    const stdout = []; const stderr = [];
    child.stdout.on('data', data => stdout.push(data));
    child.stderr.on('data', data => stderr.push(data));
    child.once('error', reject);
    const timer = setTimeout(() => { child.kill(); reject(new Error('Discovery CLI command timed out')); }, 15000);
    child.once('close', code => {
        clearTimeout(timer);
        const out = Buffer.concat(stdout).toString(); const err = Buffer.concat(stderr).toString();
        let result;
        try { result = JSON.parse(code === 0 ? out : err); } catch { /* command help is plain text */ }
        resolve({code, stdout: out, stderr: err, result});
    });
    child.stdin.end();
});
const withFixture = async body => {
    const home = fs.mkdtempSync(path.join(temporaryRoot, '.extension-discovery-'));
    const code = 'e'.repeat(48); // synthetic local fixture credential, never an editor credential
    const incoming = [];
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    const server = createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const item = JSON.parse(Buffer.concat(chunks).toString());
        incoming.push({url: request.url, authorization: request.headers.authorization, ...item});
        const result = item.method === 'list_extensions' ? {
            count: 1, extensions: [{id: 'fixture', loaded: false}], catalogue: {complete: false},
            total: 3, hasMore: true, nextOffset: 1, scan: {complete: false},
            sources: [{source: 'extension-service', status: 'unavailable'}], args: item.args
        } : item.method === 'get_extension_blocks' ? {
            extensionId: item.args.extensionId, blocks: [{opcode: 'fixture_sample', runnable: false}],
            source: 'static', complete: false, dynamicMenus: 'unknown', args: item.args
        } : item.method === 'list_extension_sources' ? {
            sources: [{source: 'bundled', status: 'available'}, {source: 'marketplace', enumerable: false}]
        } : {method: item.method, args: item.args};
        response.writeHead(200, {'Content-Type': 'application/json'});
        response.end(JSON.stringify({ok: true, result}));
    });
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${server.address().port}`};
        await body((...args) => invoke(env, args), incoming);
    } finally {
        await new Promise(resolve => server.close(resolve));
        // home is the exact directory created above, never a computed project or user-config path.
        fs.rmSync(home, {recursive: true, force: true});
    }
};

test('extension discovery descriptors are strict read-only metadata with no binding or approval', () => {
    assertExactToolNames(assert, toolDescriptors);
    for (const name of discovery) {
        const descriptor = toolContract[name];
        assert.ok(descriptor, `${name} is discoverable`);
        assert.equal(descriptor.inputSchema.additionalProperties, false);
        assert.equal(descriptor.binding, 'none');
        assert.deepEqual(descriptor.effects, ['read']);
        assert.deepEqual(descriptor.approval, []);
        assert.equal(descriptor.revision, null);
        assert.ok(Object.isFrozen(descriptor.inputSchema));
        const args = name === 'get_extension_blocks' || name === 'lookup_extension' ? {extensionId: 'fixture'} : {};
        assert.equal(requiresBinding(name, args), false);
        assert.equal(isReadonlyTool(name, args), true);
        for (const forged of [{approved: true}, {approval: ['extension-install']}, {effects: ['read']},
            {binding: 'none'}, {session: 'forged'}, {allowInstall: true}]) {
            assert.throws(() => validateToolArgs(name, {...args, ...forged}), error => error.code === 'E_ARGS');
        }
    }
    assert.equal(requiresBinding('add_extension', {extensionId: 'fixture'}), true);
    assert.throws(() => validateToolArgs('add_extension', {extensionId: 'fixture', approved: true}), error => error.code === 'E_ARGS');
});

test('extension list schema accepts exact filters and rejects invalid types, lengths, bounds and unknown flags', () => {
    const valid = {query: '摄像头 tracking', limit: 200, offset: 10000, paged: true,
        source: 'extension-service', tag: 'games', loaded: false, searchIn: 'introduction', includeHidden: true};
    assert.equal(validateToolArgs('list_extensions', valid), valid);
    validateToolArgs('list_extensions', {});
    validateToolArgs('list_extensions', {query: 'q'.repeat(256), tag: 't'.repeat(64), limit: 1, offset: 0, paged: false});
    for (const source of ['bundled', 'extension-service', 'loaded-from-url', 'all']) validateToolArgs('list_extensions', {source});
    for (const searchIn of ['introduction', 'blocks', 'all']) validateToolArgs('list_extensions', {searchIn});
    for (const args of [{query: 'q'.repeat(257)}, {query: 1}, {tag: 't'.repeat(65)}, {tag: []},
        {limit: 0}, {limit: 201}, {limit: 1.5}, {limit: '50'}, {limit: NaN},
        {offset: -1}, {offset: 10001}, {offset: 0.5}, {offset: '0'}, {offset: Infinity},
        {paged: 'true'}, {loaded: 'false'}, {includeHidden: 1}, {source: 'marketplace'}, {source: 'auto'},
        {searchIn: 'semantic'}, {all: true}, {install: true}, {nested: {approved: true}}]) {
        assert.throws(() => validateToolArgs('list_extensions', args), error => error.code === 'E_ARGS', JSON.stringify(args));
    }
});

test('block preview and source schemas preserve required exact IDs and the id-only detail interface', () => {
    const valid = {extensionId: 'x'.repeat(128), query: 'q'.repeat(256), limit: 200, offset: 10000, source: 'static'};
    assert.equal(validateToolArgs('get_extension_blocks', valid), valid);
    for (const source of ['auto', 'runtime', 'static']) validateToolArgs('get_extension_blocks', {extensionId: 'fixture', source});
    validateToolArgs('get_extension_blocks', {extensionId: 'fixture', query: '', limit: 1, offset: 0});
    for (const args of [{}, {extensionId: ''}, {extensionId: 'x'.repeat(129)}, {extensionId: 1},
        {extensionId: 'fixture', query: 'q'.repeat(257)}, {extensionId: 'fixture', source: 'bundled'},
        {extensionId: 'fixture', limit: 0}, {extensionId: 'fixture', limit: 201}, {extensionId: 'fixture', limit: 1.5},
        {extensionId: 'fixture', offset: -1}, {extensionId: 'fixture', offset: 10001}, {extensionId: 'fixture', offset: 0.5},
        {extensionId: 'fixture', paged: true}, {extensionId: 'fixture', url: 'https://invalid.test/extension.js'}]) {
        assert.throws(() => validateToolArgs('get_extension_blocks', args), error => error.code === 'E_ARGS');
    }
    validateToolArgs('list_extension_sources', {});
    for (const args of [{source: 'all'}, {query: ''}, {refresh: true}, null, []]) {
        assert.throws(() => validateToolArgs('list_extension_sources', args), error => error.code === 'E_ARGS');
    }
    for (const args of [{extensionId: 'fixture', includeBlocks: true}, {extensionId: 'fixture', blockQuery: 'value'}]) {
        assert.throws(() => validateToolArgs('lookup_extension', args), error => error.code === 'E_ARGS');
    }
});

test('discovery CLI forwards multi-token filters and preserves bounded incomplete results without binding', async () => {
    await withFixture(async (run, incoming) => {
        const all = await run('extensions');
        assert.equal(all.code, 0);
        assert.deepEqual(incoming.at(-1).args, {query: ''}); // backend owns default limit 50
        assert.equal(all.result.count, 1);
        assert.equal(all.result.total, 3);
        assert.equal(all.result.catalogue.complete, false);
        assert.equal(all.result.scan.complete, false);
        assert.equal(all.result.sources[0].status, 'unavailable');
        const filtered = await run('extensions', '摄像头', 'tracking', '--limit', '200', '--offset', '10000', '--paged',
            '--source', 'extension-service', '--tag', 'games', '--unloaded', '--search-in', 'blocks', '--include-hidden');
        assert.equal(filtered.code, 0);
        assert.deepEqual(incoming.at(-1).args, {query: '摄像头 tracking', limit: 200, offset: 10000, paged: true,
            source: 'extension-service', tag: 'games', loaded: false, searchIn: 'blocks', includeHidden: true});
        assert.equal(incoming.at(-1).method, 'list_extensions');
        assert.equal((await run('extensions', '--loaded', '--source', 'loaded-from-url')).code, 0);
        assert.deepEqual(incoming.at(-1).args, {query: '', source: 'loaded-from-url', loaded: true});
        assert.equal((await run('extensions', '--offset', '0')).code, 0);
        assert.deepEqual(incoming.at(-1).args, {query: '', offset: 0, paged: true});
        assert.equal((await run('extensions', '--', '--literal', 'query')).code, 0);
        assert.equal(incoming.at(-1).args.query, '--literal query');
        const preview = await run('extension-blocks', 'fixture', 'set', '数值', '--limit', '1', '--offset', '0', '--source', 'static');
        assert.equal(preview.code, 0);
        assert.equal(preview.result.blocks[0].runnable, false);
        assert.equal(preview.result.complete, false);
        assert.equal(preview.result.dynamicMenus, 'unknown');
        assert.equal(incoming.at(-1).method, 'get_extension_blocks');
        assert.deepEqual(incoming.at(-1).args, {extensionId: 'fixture', query: 'set 数值', limit: 1, offset: 0, source: 'static'});
        assert.equal((await run('extension-blocks', 'fixture')).code, 0);
        assert.deepEqual(incoming.at(-1).args, {extensionId: 'fixture', query: ''});
        assert.equal((await run('extension-sources')).result.sources[1].enumerable, false);
        assert.equal(incoming.at(-1).method, 'list_extension_sources');
        assert.deepEqual(incoming.at(-1).args, {});
        assert.equal((await run('extension', 'fixture')).code, 0);
        assert.equal(incoming.at(-1).method, 'lookup_extension');
        assert.deepEqual(incoming.at(-1).args, {extensionId: 'fixture'});
        assert.equal((await run('blocks', 'control', 'wait', '--paged', '--limit', '10')).code, 0);
        assert.equal(incoming.at(-1).method, 'get_blocks_help');
        assert.deepEqual(incoming.at(-1).args, {query: 'control wait', limit: 10, paged: true});
        for (const request of incoming) {
            assert.equal(request.url, '/call');
            assert.equal(request.authorization, `Bearer ${'e'.repeat(48)}`);
            assert.equal(Object.hasOwn(request, 'session'), false);
        }
    });
});

test('discovery CLI rejects strict flag, integer, enum, query and approval errors before HTTP', async () => {
    await withFixture(async (run, incoming) => {
        const cases = [
            ['extensions', '--loaded', '--unloaded'], ['extensions', '--all'], ['extensions', '--loaded', '--loaded'],
            ['extensions', '--limit'], ['extensions', '--tag', ''], ['extensions', '--limit', '0'],
            ['extensions', '--limit', '201'], ['extensions', '--limit', '1.5'], ['extensions', '--limit', 'no'],
            ['extensions', '--offset', '-1'], ['extensions', '--offset', '10001'], ['extensions', '--offset', '0.5'],
            ['extensions', '--source', 'marketplace'], ['extensions', '--search-in', 'semantic'],
            ['extensions', '--tag', 't'.repeat(65)], ['extensions', 'q'.repeat(257)],
            ['extensions', '--include-hidden', 'true', '--loaded', '--unloaded'],
            ['extension-blocks'], ['extension-blocks', ''], ['extension-blocks', 'x'.repeat(129)],
            ['extension-blocks', 'fixture', 'q'.repeat(257)], ['extension-blocks', 'fixture', '--paged'],
            ['extension-blocks', 'fixture', '--source', 'bundled'], ['extension-blocks', 'fixture', '--limit', '201'],
            ['extension-blocks', 'fixture', '--offset', '10001'], ['extension-blocks', 'fixture', '--source'],
            ['extension-sources', 'extra'], ['extension-sources', '--source', 'all'], ['extension', 'fixture', '--include-blocks'],
            ['call', 'get_extension_blocks', '--json', '{"extensionId":"fixture","approved":true}'],
            ['call', 'list_extension_sources', '--json', '{"approval":["extension-install"]}']
        ];
        for (const args of cases) {
            const result = await run(...args);
            assert.equal(result.code, 1, JSON.stringify(args));
            assert.equal(result.result?.error.code, 'E_ARGS', `${JSON.stringify(args)}: ${result.stderr}`);
        }
        assert.equal(incoming.length, 0, 'invalid requests never reach HTTP');
    });
});

test('new discovery schemas and command-specific help are available offline', async () => {
    const home = fs.mkdtempSync(path.join(temporaryRoot, '.extension-discovery-offline-'));
    try {
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: 'http://127.0.0.1:1'};
        const result = await invoke(env, ['tools', 'extension']);
        assert.equal(result.code, 0);
        for (const name of discovery) assert.ok(result.result.editorTools.some(item => item.name === name));
        for (const command of ['extensions', 'extension', 'extension-blocks', 'extension-sources']) {
            const result = await invoke(env, [command, '--help']);
            assert.equal(result.code, 0);
            assert.ok(result.stdout.startsWith(commandHelp[command])); // followed by the options every editor command takes
            assert.match(result.stdout, /[Rr]ead-only|never execute/);
        }
        assert.match(commandHelp.extensions, /configured sources.*not all Internet/);
        assert.match(commandHelp['extension-blocks'], /AST.*without executing\/installing/);
        assert.match(commandHelp['extension-blocks'], /runnable:false/);
        assert.match(commandHelp['extension-blocks'], /dynamic menus.*unknown/);
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
});
