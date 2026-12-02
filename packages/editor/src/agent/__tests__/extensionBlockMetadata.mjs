// Run: node --test src/agent/__tests__/extensionBlockMetadata.mjs
// Transpile in memory, without changing existing files or installing dependencies.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../extensionBlockMetadata.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ES2020}}).outputText;
const {readRuntimeExtensionBlocks: read} = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const category = (id, infos, menuInfo = {}) => ({id, blocks: infos.map(info => ({info})), menuInfo});
const runtime = (...categories) => ({_blockInfo: categories});
const command = (opcode, extra = {}) => ({opcode, blockType: 'command', text: 'move [X]', arguments: {}, ...extra});

test('exact ID, local/full opcodes, scalar arguments, menu refs, shapes and branches', () => {
    const input = runtime(category('same', [command('bad')]), category('same_under', [command('go', {
        shape: 'stack', branchCount: 2, terminal: false, hideFromPalette: true,
        arguments: {X: {type: 'number', defaultValue: 10, menu: 'directions', field: 'VALUE'},
            Y: {type: 'Boolean', defaultValue: false}, Z: {type: 'string', defaultValue: null}}
    })], {directions: {acceptReporters: true, items: ['left', {text: 'right', value: 'r'}, ['down', 'd']]}}));
    const out = read(input, 'same_under');
    assert.equal(out.available, true);
    assert.equal(out.complete, true);
    assert.equal(out.blocks.length, 1);
    const block = out.blocks[0];
    assert.equal(block.opcode, 'same_under_go');
    assert.equal(block.localOpcode, 'go');
    assert.equal(block.shape, 'stack');
    assert.equal(block.branchCount, 2);
    assert.equal(block.hideFromPalette, true);
    assert.equal(block.arguments.X.defaultValue, 10);
    assert.equal(block.arguments.Y.defaultValue, false);
    assert.equal(block.arguments.Z.defaultValue, null);
    assert.equal(block.arguments.X.field, 'VALUE');
    assert.equal(block.menus.X, 'directions');
    assert.equal(block.source, 'runtime');
    assert.equal(Object.hasOwn(block, 'runnable'), false);
    assert.equal(out.menus.directions.dynamic, false);
    assert.equal(out.menus.directions.acceptReporters, true);
    assert.deepEqual(JSON.parse(JSON.stringify(out.menus.directions.items)), ['left', {text: 'right', value: 'r'}, ['down', 'd']]);
    assert.equal(read(input, 'same_unde').available, false);
    input._blockInfo[1].blocks[0].info.arguments.X.defaultValue = 30;
    assert.equal(block.arguments.X.defaultValue, 10, 'returned data is cloned');
});

test('never invoke dynamic menus, getters, formatters, getInfo or schema helpers', () => {
    let calls = 0;
    const poison = () => { calls++; throw new Error('must never execute'); };
    const info = command('safe', {getInfo: poison, runtimeSchema: poison, exportSchema: poison,
        text: {id: 'ext.move', default: 'move [X]', 'zh-CN': '移动 [X]', en: 'move [X]'},
        arguments: {X: {type: 'number'}}});
    Object.defineProperty(info, 'shape', {enumerable: true, get: poison});
    Object.defineProperty(info.arguments.X, 'defaultValue', {enumerable: true, get: poison});
    const menus = {dynamic: {items: poison}, named: {items: 'dynamicMenu'}, direct: poison};
    Object.defineProperty(menus, 'poison', {enumerable: true, get: poison});
    const input = runtime(category('ext', [info], menus));
    Object.defineProperty(input, 'getInfo', {get: poison});
    const out = read(input, 'ext');
    assert.equal(calls, 0);
    assert.equal(out.available, true);
    assert.equal(out.complete, false);
    assert.equal(out.blocks[0].text.default, 'move [X]');
    assert.equal(out.blocks[0].text['zh-CN'], '移动 [X]');
    assert.equal(out.blocks[0].shape, undefined);
    assert.equal(out.blocks[0].arguments.X.defaultValue, undefined);
    for (const name of ['dynamic', 'named', 'direct']) {
        assert.equal(out.menus[name].dynamic, true);
        assert.equal(out.menus[name].items, null);
    }
    assert.ok(out.diagnostics.some(d => /accessor/.test(d)));
    assert.ok(out.diagnostics.some(d => /unresolved/.test(d)));
});

test('unavailable getters and inherited accessors never execute; own category remains available', () => {
    let calls = 0;
    const poison = () => { calls++; throw new Error('getter'); };
    const input = {};
    Object.defineProperty(input, '_blockInfo', {get: poison});
    assert.equal(read(input, 'ext').available, false);
    const proto = {};
    Object.defineProperty(proto, 'text', {get: poison});
    const info = Object.assign(Object.create(proto), {opcode: 'safe', blockType: 'command'});
    const c = category('ext', [info]);
    Object.defineProperty(c, 'menuInfo', {get: poison});
    const out = read(runtime(c), 'ext');
    assert.equal(out.available, true);
    assert.equal(out.complete, false);
    assert.equal(out.blocks[0].text, undefined);
    assert.ok(out.diagnostics.some(d => /inherited/.test(d)));
    assert.equal(calls, 0);
    const inheritedRuntime = Object.create({_blockInfo: [c]});
    assert.equal(read(inheritedRuntime, 'ext').available, false);
});

test('inherited menu and argument metadata is ignored with a diagnostic', () => {
    let calls = 0;
    const proto = {};
    Object.defineProperty(proto, 'hidden', {enumerable: true, get() { calls++; throw new Error('inherited'); }});
    const menus = Object.assign(Object.create(proto), {static: ['ok']});
    const arg = Object.assign(Object.create(proto), {type: 'number'});
    const out = read(runtime(category('ext', [command('safe', {arguments: {X: arg}})], menus)), 'ext');
    assert.equal(calls, 0);
    assert.equal(Object.hasOwn(out.menus, 'hidden'), false);
    assert.equal(Object.hasOwn(out.blocks[0].arguments.X, 'hidden'), false);
    assert.equal(out.complete, false);
    assert.ok(out.diagnostics.some(d => /inherited accessor/.test(d)));
});

test('missing menu list is complete; a present dynamic menu is incomplete', () => {
    const withoutMenus = category('ext', [command('safe')]);
    delete withoutMenus.menuInfo;
    const missingList = read(runtime(withoutMenus), 'ext');
    assert.equal(missingList.available, true);
    assert.equal(missingList.complete, true);
    assert.deepEqual(Object.keys(missingList.menus), []);
    assert.deepEqual(missingList.diagnostics, []);
    const dynamic = read(runtime(category('ext', [command('safe')], {choices: {items: 'getChoices'}})), 'ext');
    assert.equal(dynamic.complete, false);
    assert.equal(dynamic.menus.choices.dynamic, true);
    assert.equal(dynamic.menus.choices.items, null);
    assert.ok(dynamic.diagnostics.some(d => /dynamic menu/.test(d)));
});

test('unknown blocks and palette controls are excluded clearly', () => {
    const out = read(runtime(category('ext', [command('yes'), command('no', {blockType: 'unknown'}),
        {opcode: 'button', blockType: 'button'}, {blockType: 'menu'}, {blockType: 'xml'}, '---', 'label', {}])), 'ext');
    assert.deepEqual(out.blocks.map(b => b.localOpcode), ['yes']);
    assert.equal(out.complete, false);
    assert.ok(out.diagnostics.some(d => /unsupported\/non-block/.test(d)));
});

test('null prototypes, cycles, unsafe keys and dynamic custom fields are safe', () => {
    const defaults = JSON.parse('{"__proto__":{"polluted":true},"safe":"yes","constructor":"bad"}');
    defaults.self = defaults;
    let calls = 0;
    const info = command('safe', {arguments: {X: {type: 'custom', defaultValue: defaults, callback: () => calls++}}});
    const out = read(runtime(category('ext', [info])), 'ext');
    assert.equal(calls, 0);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.getPrototypeOf(out.menus), null);
    assert.equal(Object.getPrototypeOf(out.blocks[0].arguments), null);
    assert.equal(Object.getPrototypeOf(out.blocks[0].arguments.X.defaultValue), null);
    assert.equal(Object.hasOwn(out.blocks[0].arguments.X.defaultValue, '__proto__'), false);
    assert.equal(Object.hasOwn(out.blocks[0].arguments.X.defaultValue, 'self'), false);
    assert.equal(out.complete, false);
    assert.doesNotThrow(() => JSON.stringify(out));
});

test('bounded blocks, strings, arguments, menu items, entries and diagnostics', () => {
    const args = Object.fromEntries(Array.from({length: 101}, (_, i) => [`a${i}`, {type: 'string', defaultValue: 'x'.repeat(2000)}]));
    const out = read(runtime(category('ext', Array.from({length: 1001}, (_, i) => command(`b${i}`, {text: 'x'.repeat(2000), arguments: args})),
        {huge: {items: Array.from({length: 1001}, () => 'z')}})), 'ext');
    assert.ok(out.blocks.length <= 1000);
    assert.ok(Object.keys(out.blocks[0].arguments).length <= 100);
    assert.equal(out.blocks[0].text.length, 1024);
    assert.equal(out.blocks[0].arguments.a0.defaultValue.length, 1024);
    assert.equal(out.menus.huge.items.length, 1000);
    assert.ok(out.diagnostics.length <= 64);
    assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 2 * 1024 * 1024);
    assert.equal(out.complete, false);
});

test('throwing and revoked proxies degrade to diagnostics; traps are not preventable', () => {
    let traps = 0;
    const input = new Proxy({}, {getOwnPropertyDescriptor() { traps++; throw new Error('descriptor trap'); }});
    const unavailable = read(input, 'ext');
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.complete, false);
    assert.equal(traps, 1, 'JavaScript necessarily invokes the descriptor proxy trap');
    const hostile = new Proxy({}, {ownKeys() { traps++; throw new Error('ownKeys trap'); }});
    const partial = read(runtime(category('ext', [command('safe', {arguments: {X: hostile}})])), 'ext');
    assert.equal(partial.available, true);
    assert.equal(partial.complete, false);
    assert.ok(partial.diagnostics.some(d => /enumerated/.test(d)));
    const {proxy, revoke} = Proxy.revocable([], {});
    revoke();
    for (const target of [proxy, runtime(category('ext', [command('safe', {text: proxy})])),
        runtime(category('ext', [command('safe')], {revoked: {items: proxy}})),
        runtime(category('ext', [command('safe', {arguments: {X: {defaultValue: proxy}}})]))]) {
        const out = read(target, 'ext');
        assert.equal(out.complete, false);
        assert.doesNotThrow(() => JSON.stringify(out));
    }
});

test('menu count, category scan, depth and identifier caps cannot silently look complete', () => {
    const menus = Object.fromEntries(Array.from({length: 1001}, (_, i) => [`menu${i}`, ['ok']]));
    const menuOut = read(runtime(category('ext', [command('safe')], menus)), 'ext');
    assert.equal(Object.keys(menuOut.menus).length, 1000);
    assert.equal(menuOut.complete, false);
    const categories = Array.from({length: 5000}, () => category('other', []));
    categories.push(category('ext', [command('safe')]));
    const unavailable = read(runtime(...categories), 'ext');
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.complete, false);
    let nested = {leaf: 'too deep'};
    for (let i = 0; i < 8; i++) nested = {child: nested};
    const out = read(runtime(category('ext', [command('safe', {arguments: {X: {defaultValue: nested}}}),
        command('x'.repeat(129))])), 'ext');
    assert.deepEqual(out.blocks.map(b => b.localOpcode), ['safe']);
    assert.equal(out.complete, false);
    assert.ok(out.diagnostics.some(d => /over-depth/.test(d)));
    assert.ok(out.diagnostics.some(d => /overlong/.test(d)));
    assert.equal(read(runtime(category('x'.repeat(129), [])), 'x'.repeat(129)).available, false);
});

test('output byte cap includes Unicode and escaped strings', () => {
    const many = Array.from({length: 1000}, (_, i) => command(`b${i}`, {text: '\u0000'.repeat(1024), tooltip: '😀'.repeat(512)}));
    const out = read(runtime(category('ext', many)), 'ext');
    assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 2 * 1024 * 1024);
    assert.ok(out.diagnostics.some(d => /byte cap/.test(d)));
    assert.equal(out.complete, false);
});

test('real VM registration: exact underscore IDs, useful metadata and zero reader execution', () => {
    const vmRoot = process.env.SCRATCH_VM_ROOT ?? fileURLToPath(new URL('../../../../vm/', import.meta.url));
    const VirtualMachine = require(`${vmRoot}/src/virtual-machine.js`);
    const vm = new VirtualMachine();
    const calls = {menu: 0, getInfo: 0, getters: 0, formatter: 0, blockly: 0};
    const restores = [];
    const replace = (object, key, descriptor) => {
        const original = Object.getOwnPropertyDescriptor(object, key);
        Object.defineProperty(object, key, {configurable: true, ...descriptor});
        restores.push(() => {
            if (original) Object.defineProperty(object, key, original);
            else delete object[key];
        });
    };
    const poison = kind => () => { calls[kind]++; throw new Error(`reader executed ${kind}`); };
    const ownExtension = {
        dynamicMenu() { calls.menu++; return ['registration-only menu']; },
        move_by() {},
        get_value() {},
        getInfo() {
            calls.getInfo++;
            return {id: 'metadata_test_under', name: 'Metadata test', blocks: [command('move_by', {
                text: 'move [DISTANCE] towards [DIRECTION]',
                arguments: {DISTANCE: {type: 'number', defaultValue: 12},
                    DIRECTION: {type: 'string', defaultValue: 'right', menu: 'dynamic'}}
            }), {opcode: 'get_value', blockType: 'reporter', text: 'value of [NAME]',
                arguments: {NAME: {type: 'string', defaultValue: 'score'}}}],
                menus: {dynamic: {acceptReporters: true, items: 'dynamicMenu'}, static: ['left', 'right']}};
        }
    };
    try {
        // Registration/preparation is allowed to run getInfo/menu/formatter code. Only the
        // interval after counter reset is the reader's non-execution contract.
        vm.extensionManager._registerInternalExtension({getInfo: () => ({id: 'metadata_test',
            name: 'Conflicting prefix', blocks: [], menus: {}})});
        vm.extensionManager._registerInternalExtension(ownExtension);
        const actual = vm.runtime._blockInfo.find(c => c.id === 'metadata_test_under');
        const fullOpcodes = actual.blocks.map(b => b.json.type);
        assert.deepEqual(actual.blocks.map(b => b.info.opcode), ['move_by', 'get_value']);
        assert.deepEqual(fullOpcodes, ['metadata_test_under_move_by', 'metadata_test_under_get_value']);
        assert.equal(typeof actual.menuInfo.dynamic.items, 'function');
        assert.ok(calls.getInfo > 0, 'setup really invoked getInfo');
        for (const key of Object.keys(calls)) calls[key] = 0;

        const baseline = read(vm.runtime, 'metadata_test_under');
        assert.equal(baseline.available, true);
        assert.equal(baseline.complete, false, 'the unresolved dynamic menu alone is incomplete');
        assert.deepEqual(baseline.blocks.map(b => b.opcode), fullOpcodes);
        assert.equal(baseline.blocks[0].text, 'move [DISTANCE] towards [DIRECTION]');
        assert.equal(baseline.blocks[0].arguments.DISTANCE.defaultValue, 12);
        assert.equal(baseline.blocks[0].arguments.DIRECTION.defaultValue, 'right');
        assert.equal(baseline.blocks[1].text, 'value of [NAME]');
        assert.equal(baseline.blocks[1].arguments.NAME.defaultValue, 'score');
        assert.equal(baseline.blocks[0].menus.DIRECTION, 'dynamic');
        assert.equal(baseline.menus.dynamic.dynamic, true);
        assert.equal(baseline.menus.dynamic.items, null);
        assert.equal(baseline.menus.dynamic.acceptReporters, true);
        assert.deepEqual(baseline.menus.static.items, ['left', 'right']);
        assert.equal(read(vm.runtime, 'metadata_test').blocks.length, 0);
        assert.equal(read(vm.runtime, 'metadata_test_unde').available, false);

        // Inject hostile own accessors only after VM preparation, which is not data-only.
        replace(actual.blocks[0].info, 'shape', {enumerable: true, get: poison('getters')});
        replace(actual.blocks[0].info.arguments.DISTANCE, 'defaultValue',
            {enumerable: true, get: poison('getters')});
        replace(actual.menuInfo, 'hostile', {enumerable: true, get: poison('getters')});
        replace(actual.blocks[0], 'json', {enumerable: true, get: poison('blockly')});
        replace(ownExtension, 'getInfo', {get: poison('getInfo')});
        for (const key of ['getFormatMessage', 'makeMessageContextForTarget'])
            replace(vm.runtime, key, {value: poison('formatter')});
        for (const key of ['_convertBlockForScratchBlocks', 'getBlocksJSON', 'getBlocksXML'])
            replace(vm.runtime, key, {value: poison('blockly')});
        for (const key of ['Blockly', 'ScratchBlocks']) replace(globalThis, key, {get: poison('blockly')});
        const out = read(vm.runtime, 'metadata_test_under');
        assert.equal(out.available, true);
        assert.equal(out.complete, false);
        assert.deepEqual(out.blocks.map(b => b.opcode), fullOpcodes);
        assert.equal(out.blocks[0].localOpcode, 'move_by');
        assert.equal(out.blocks[0].shape, undefined);
        assert.equal(out.blocks[0].arguments.DISTANCE.defaultValue, undefined);
        assert.equal(out.blocks[0].arguments.DIRECTION.defaultValue, 'right');
        assert.ok(out.diagnostics.some(d => /accessor/.test(d)));
        assert.deepEqual(calls, {menu: 0, getInfo: 0, getters: 0, formatter: 0, blockly: 0});
        assert.doesNotThrow(() => JSON.stringify(out));
    } finally {
        for (const restore of restores.reverse()) restore();
        vm.runtime.dispose();
    }
});
