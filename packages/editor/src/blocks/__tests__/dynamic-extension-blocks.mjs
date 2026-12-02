import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));

// mutationToDom builds a DOM element; the browser has one, node does not.
globalThis.document = {createElement: () => {
    const attrs = {};
    return {setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: k => attrs[k] ?? null};
}};

/**
 * Bundle the two modules under test.  dynamicExtensionBlocks has no imports;
 * extensions only needs its collaborators stubbed.
 */
const bundle = async entry => {
    const {outputFiles} = await build({
        entryPoints: [entry], bundle: true, platform: 'node', format: 'esm',
        write: false, logLevel: 'silent',
        plugins: [{name: 'stub-collaborators', setup(plugin) {
            for (const name of ['./loadBlockly', './placeholders', './expandableBlocks']) {
                plugin.onResolve({filter: new RegExp(`^${name.replace('.', '\\.')}$`)},
                    () => ({path: name, namespace: 'stub'}));
            }
            plugin.onLoad({filter: /.*/, namespace: 'stub'}, args => ({contents: ({
                './loadBlockly': 'export const BLOCKS_MEDIA = "/media/";',
                './placeholders': `export const installPlaceholderBlocks = () => {};
                    export const noticeRealDefinitions = () => {};`,
                './expandableBlocks': `export const readExpandableSpecs = () => null;
                    export const makeExpandableExtensionBlock = () => null;`
            })[args.path]}));
        }}]
    });
    const url = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
    return import(url);
};

/** A fake Blockly block implementing just what the factory calls. */
const fakeBlock = (initial = {}) => {
    const calls = [];
    const block = {
        calls,
        inputList: [],
        connections: {output: false, previous: false, next: false},
        recorded: {},
        jsonInit(json) {
            calls.push(['jsonInit', json]);
            if (json.output !== undefined) this.connections.output = true;
            if (json.previousStatement !== undefined) this.connections.previous = true;
            if (json.nextStatement !== undefined) this.connections.next = true;
            for (let i = 0; json[`message${i}`] !== undefined; i++) {
                for (const arg of json[`args${i}`] ?? []) {
                    if (arg.name) this.inputList.push({name: arg.name, arg});
                }
            }
        },
        setOutput(v) { calls.push(['setOutput', v]); if (!v) this.connections.output = false; else this.connections.output = true; },
        setPreviousStatement(v) { calls.push(['setPreviousStatement', v]); this.connections.previous = Boolean(v); },
        setNextStatement(v) { calls.push(['setNextStatement', v]); this.connections.next = Boolean(v); },
        setOutputShape(v) { calls.push(['setOutputShape', v]); this.recorded.shape = v; },
        setCheckboxInFlyout(v) { calls.push(['setCheckboxInFlyout', v]); this.recorded.checkbox = v; },
        setColour(a, b, c) { calls.push(['setColour', a, b, c]); this.recorded.colour = [a, b, c]; },
        removeInput(name, quiet) {
            const at = this.inputList.findIndex(i => i.name === name);
            if (at >= 0) this.inputList.splice(at, 1);
            else if (!quiet) throw new Error(`input ${name} not found`);
        },
        interpolate_(message, args) {
            // Mirror the real check: every %n must pair with exactly one arg.
            const referenced = [...message.matchAll(/%(\d+)/g)].map(m => Number(m[1]));
            assert.equal(referenced.length, args.length,
                `message "${message}" references ${referenced.length} of ${args.length} args`);
            assert.equal(new Set(referenced).size, referenced.length, 'duplicated %n');
            this.inputList.push(...args.map(a => ({name: a.name, arg: a})));
            calls.push(['interpolate', message, args]);
        },
        ...initial
    };
    return block;
};

const domWith = infoStr => ({getAttribute: name => (name === 'blockInfo' ? infoStr : null)});

const blocklyStub = {
    OUTPUT_SHAPE_HEXAGONAL: 1,
    OUTPUT_SHAPE_ROUND: 2,
    OUTPUT_SHAPE_SQUARE: 3
};

const pythonCategory = {
    id: 'GandiPython',
    name: 'Python',
    color1: '#437EAC',
    color2: '#36658A',
    color3: '#2A4E6A',
    menuInfo: {dynamicMenu: {items: ['one', 'two']}},
    menus: [],
    customFieldTypes: {},
    blocks: []
};
const runtimeStub = {_convertMenuItems: items => items.map(i => [i, i])};

const {makeDynamicExtensionBlock} = await bundle(path.join(here, '../dynamicExtensionBlocks.ts'));

const pythonEntry = () => ({
    info: {
        opcode: 'runPythonAndReturn',
        isDynamic: true,
        blockType: 'reporter',
        text: '调用文件 [FILE] 中的方法 [METHOD]，传入参数 [ARGS]，并返回结果',
        arguments: {FILE: {type: 'string'}, METHOD: {type: 'string'}, ARGS: {type: 'string'}}
    },
    json: {
        type: 'GandiPython_runPythonAndReturn',
        inputsInline: true,
        category: 'Python',
        colour: '#437EAC',
        output: 'String',
        outputShape: 2,
        message0: '%1 %2调用文件 %3 中的方法 %4',
        args0: [{type: 'input_value', name: 'FILE'}, {type: 'input_value', name: 'METHOD'}]
    }
});

// --- 1. init falls back to the VM's static JSON (labelled inputs, no mutation) ---
{
    const def = makeDynamicExtensionBlock(blocklyStub, pythonCategory, pythonEntry(), runtimeStub);
    const block = fakeBlock();
    def.init.call(block);
    const [, json] = block.calls.find(c => c[0] === 'jsonInit');
    assert.equal(json.type, 'GandiPython_runPythonAndReturn');
    assert.equal(json.output, 'String');
    assert.ok(block.inputList.some(i => i.name === 'FILE'), 'static json inputs applied');
    // pre-mutation clone/paste must carry the full instance info, not '{}'
    const mutation = def.mutationToDom.call(block);
    assert.deepEqual(JSON.parse(mutation.getAttribute('blockInfo')).opcode, 'runPythonAndReturn');
}

// --- 2. domToMutation rebuilds the instance shape from blockInfo ---
{
    const def = makeDynamicExtensionBlock(blocklyStub, pythonCategory, pythonEntry(), runtimeStub);
    const block = fakeBlock();
    def.init.call(block);
    const info = pythonEntry().info;
    def.domToMutation.call(block, domWith(JSON.stringify(info)));
    const inputs = block.inputList.map(i => i.name);
    assert.deepEqual(inputs, ['FILE', 'METHOD', 'ARGS'], `got ${inputs.join(',')}`);
    assert.equal(block.connections.output, true, 'reporter keeps output');
    assert.equal(block.connections.previous, false, 'reporter has no previous');
    assert.equal(block.recorded.shape, 2, 'round output shape');
    assert.equal(block.recorded.checkbox, true, 'monitor checkbox on');
    assert.equal(block.blockInfoText, JSON.stringify(info));
}

// --- 3. a damaged/empty blockInfo keeps the init shape instead of emptying ---
{
    const def = makeDynamicExtensionBlock(blocklyStub, pythonCategory, pythonEntry(), runtimeStub);
    const block = fakeBlock();
    def.init.call(block);
    const before = block.inputList.length;
    def.domToMutation.call(block, domWith('{}'));
    def.domToMutation.call(block, domWith('not json'));
    assert.equal(block.inputList.length, before, 'init inputs untouched');
}

// --- 4. menu arguments become dropdowns, unknown types degrade to value inputs ---
{
    const entry = {
        info: {
            opcode: 'dynMenu',
            isDynamic: true,
            blockType: 'command',
            text: 'pick [B] with [C]',
            arguments: {B: {type: 'string', menu: 'dynamicMenu'}, C: {type: 'color'}}
        },
        json: {type: 'GandiPython_dynMenu', message0: '%1', args0: []}
    };
    const def = makeDynamicExtensionBlock(blocklyStub, pythonCategory, entry, runtimeStub);
    const block = fakeBlock();
    def.init.call(block);
    def.domToMutation.call(block, domWith(JSON.stringify(entry.info)));
    const args = block.calls.find(c => c[0] === 'interpolate')[2];
    assert.equal(args[0].type, 'field_dropdown');
    assert.deepEqual(args[0].options, [['one', 'one'], ['two', 'two']]);
    assert.equal(args[1].type, 'input_value', 'unknown arg type still gets an input');
    assert.equal(block.connections.previous, true, 'command gets previous');
    assert.equal(block.connections.next, true, 'command gets next');
    assert.equal(block.connections.output, false, 'command drops any output');
}

// --- 5. multi-line text with branches interleaves SUBSTACK slots like the VM ---
{
    const entry = {
        info: {
            opcode: 'dynLoop',
            isDynamic: true,
            blockType: 'loop',
            text: ['loop with [A]', 'again [A]'],
            branchCount: 2,
            arguments: {A: {type: 'number'}}
        },
        json: {type: 'GandiPython_dynLoop', message0: '%1', args0: []}
    };
    const def = makeDynamicExtensionBlock(blocklyStub, pythonCategory, entry, runtimeStub);
    const block = fakeBlock();
    def.init.call(block);
    def.domToMutation.call(block, domWith(JSON.stringify(entry.info)));
    const inputs = block.inputList.map(i => i.name);
    assert.deepEqual(inputs, ['A', 'SUBSTACK', 'A', 'SUBSTACK2'], `got ${inputs.join(',')}`);
    assert.equal(block.recorded.shape, 3, 'loop uses square shape');
    assert.equal(block.connections.next, true, 'non-terminal loop has next');
}

// --- 6. wiring: installExtensionBlocks defines dynamic types (and never marks them unsupported) ---
{
    const {installExtensionBlocks, unsupported} =
        await bundle(path.join(here, '../extensions.ts'));
    const categories = [pythonCategory];
    categories[0] = {...pythonCategory, blocks: [pythonEntry()]};
    const handlers = {};
    const blockly = {
        Blocks: {},
        defineBlocksWithJsonArray(jsons) {
            for (const json of jsons) this.Blocks[json.type] = {isPlaceholder_: false};
        }
    };
    const vm = {
        runtime: {_blockInfo: categories, ...runtimeStub},
        on(event, fn) { handlers[event] = fn; }
    };
    installExtensionBlocks(blockly, vm);
    assert.equal(typeof blockly.Blocks.GandiPython_runPythonAndReturn, 'object',
        'dynamic factory installed at replay time');
    assert.equal(unsupported.size, 0, 'dynamic types no longer recorded as unsupported');
    // EXTENSION_ADDED with the same category re-installs without throwing.
    handlers.EXTENSION_ADDED(categories[0]);
    assert.equal(typeof blockly.Blocks.GandiPython_runPythonAndReturn, 'object');
}

console.log('dynamic-extension-blocks tests passed');
