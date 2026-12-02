const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const sb3 = require('../../src/serialization/sb3');
const JSGenerator = require('../../src/compiler/jsgen');

// 用真正的 URL 装载、扩展注册、项目反序列化和调度器，避免只测伪造的 IR 元数据。
const source = `(() => {
    class Extension {
        constructor () { this.log = []; this.value = 0; this.hatCalls = 0; }
        getInfo () {
            return {id: 'dynamicCompile', name: 'dynamic compile', blocks: [
                {opcode: 'set', blockType: 'command', text: 'set [N]', arguments: {N: {type: 'number'}}},
                {opcode: 'read', blockType: 'reporter', text: 'read'},
                {opcode: 'readAsync', blockType: 'reporter', text: 'read async'},
                {opcode: 'record', blockType: 'command', text: 'record [V]', arguments: {V: {type: 'string'}}},
                {opcode: 'yieldOnce', blockType: 'command', text: 'yield'},
                {opcode: 'whenReady', blockType: 'hat', text: 'when ready', isEdgeActivated: false},
                {opcode: 'whenEdge', blockType: 'hat', text: 'when edge', isEdgeActivated: true},
                {opcode: 'whenEvent', blockType: 'event', text: 'when event', isEdgeActivated: false},
                {opcode: 'shape', blockType: 'reporter', text: 'shape', isDynamic: true},
                {opcode: 'branch', blockType: 'conditional', text: 'branch', branchCount: 1}
            ]};
        }
        set (a) { this.value = Number(a.N); this.log.push('set:' + this.value); }
        read (a, u) { this.log.push('read:' + u.thread.peekStack()); return this.value; }
        readAsync () { this.log.push('async'); return Promise.resolve(this.value + 1); }
        record (a, u) { this.log.push('record:' + a.V + '@' + u.target.getName()); }
        yieldOnce (a, u) {
            if (!u.stackFrame.yielded) { u.stackFrame.yielded = true; this.log.push('yield'); u.yield(); }
            else { this.log.push('resume'); }
        }
        whenReady () { this.hatCalls++; return this.value > 0; }
        whenEdge () { return this.value > 0; }
        shape (a, u, info) { return info.opcode + ':' + a.N; }
        branch (a, u) { u.startBranch(1, false); }
    }
    Scratch.extensions.register(new Extension());
})();`;
const url = 'https://example.invalid/dynamic-compile.js';
const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3'));

const withScriptHost = async (callback, scriptSource = source, scriptURL = url) => {
    const keys = ['fetch', 'Scratch', 'IIFEExtensionInfoList', 'tempExt', '__GANDI_ENGINE_BUILD__'];
    const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
    global.fetch = async requested => {
        if (!String(requested).startsWith(scriptURL)) throw new Error('Unexpected extension URL');
        return {ok: true, url: scriptURL, text: async () => scriptSource};
    };
    try {
        return await callback();
    } finally {
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(global, key, descriptor);
            else delete global[key];
        }
    }
};

const str = value => [1, [10, String(value)]];
const blocksOf = () => {
    const blocks = {};
    const block = (id, opcode, next, parent, inputs = {}, topLevel = false, mutation = undefined) => {
        blocks[id] = {opcode, next, parent, inputs, fields: {}, shadow: false, topLevel, mutation};
    };
    const reporter = (id, opcode, inputs = {}, mutation) => {
        block(id, opcode, null, null, inputs, false, mutation);
        return [3, id, [10, '']];
    };
    block('flag', 'event_whenflagclicked', 'set', null, {}, true);
    block('set', 'dynamicCompile_set', 'sync', 'flag', {N: str(14)});
    block('sync', 'dynamicCompile_record', 'async', 'set', {V: reporter('read', 'dynamicCompile_read')});
    block('async', 'dynamicCompile_record', 'yield', 'sync', {V: reporter('readAsync', 'dynamicCompile_readAsync')});
    block('yield', 'dynamicCompile_yieldOnce', 'shape', 'async');
    block('shape', 'dynamicCompile_record', 'branch', 'yield', {V: reporter('dynamic', 'dynamicCompile_shape', {N: str(7)}, {
        tagName: 'mutation', children: [], blockInfo: {isDynamic: true, opcode: 'instance', blockType: 'reporter'}
    })});
    block('branch', 'dynamicCompile_branch', null, 'shape', {SUBSTACK: [2, 'body']});
    block('body', 'dynamicCompile_record', null, 'branch', {V: str('branch')});
    for (const [id, opcode] of [['hat', 'whenReady'], ['edge', 'whenEdge'], ['event', 'whenEvent']]) {
        block(id, `dynamicCompile_${opcode}`, `${id}body`, null, {}, true);
        block(`${id}body`, 'dynamicCompile_record', null, id, {V: str(id)});
    }
    return blocks;
};

const stepUntilDone = async runtime => {
    for (let step = 0; step < 100; step++) {
        runtime._step();
        await new Promise(resolve => setImmediate(resolve));
        if (!runtime.threads.length) return;
    }
    throw new Error('Dynamic extension script did not finish');
};

for (const compiled of [false, true]) {
    test(`URL-loaded unsandboxed extension ${compiled ? 'compiled' : 'interpreted'}`, async t => {
        const vm = new VirtualMachine();
        t.teardown(() => vm.quit());
        vm.setCompilerOptions({enabled: compiled});
        const errors = [];
        const generated = [];
        vm.runtime.on('COMPILE_ERROR', (target, error) => errors.push(String(error)));
        JSGenerator.testingApparatus = {report: (generator, factory) => generated.push(factory)};
        t.teardown(() => { JSGenerator.testingApparatus = null; });
        await vm.loadProject(fixture);
        vm.attachStorage(new (require('scratch-storage'))());
        await withScriptHost(() => vm.extensionManager.loadExtensionURL(url));
        t.ok(vm.extensionManager.isExtensionLoaded('dynamicCompile'), 'extension manager reports loaded');
        const category = vm.runtime._blockInfo.find(info => info.id === 'dynamicCompile');
        t.equal(category.blocks.find(block => block.info.opcode === 'read').info.blockType, 'reporter', 'registered reporter metadata');
        t.type(vm.runtime.getOpcodeFunction('dynamicCompile_read'), 'function', 'registered reporter primitive');
        const extension = vm.runtime.ext_dynamicCompile;
        const target = vm.runtime.targets.find(item => !item.isStage);
        target.blocks._blocks = {};
        target.blocks._scripts = [];
        const blocks = blocksOf();
        sb3.deserializeBlocks(blocks);
        for (const block of Object.values(blocks)) target.blocks.createBlock(block);
        vm.greenFlag();
        if (compiled) t.ok(vm.runtime.threads.every(thread => thread.isCompiled), 'green-flag thread is truly compiled');
        await stepUntilDone(vm.runtime);
        const flagLog = extension.log.filter(entry => entry !== 'record:edge@Sprite1');
        t.same(flagLog.slice(0, 8), [
            'set:14', compiled ? 'read:read' : 'read:sync', 'record:14@Sprite1', 'async',
            'record:15@Sprite1', 'yield', 'resume', 'record:instance:7@Sprite1'
        ], 'reporter, promise, yield/resume and dynamic mutation execute correctly');
        t.ok(extension.log.includes('record:branch@Sprite1'), 'conditional branch executed');
        t.ok(extension.log.includes('record:edge@Sprite1'), 'edge-activated hat ran');
        vm.runtime.startHats('dynamicCompile_whenReady');
        vm.runtime.startHats('dynamicCompile_whenEvent');
        if (compiled) t.ok(vm.runtime.threads.every(thread => thread.isCompiled), 'predicate and event hat threads are compiled');
        await stepUntilDone(vm.runtime);
        t.ok(extension.hatCalls > 0, 'predicate hat primitive evaluated');
        t.ok(extension.log.includes('record:hat@Sprite1'), 'predicate hat body ran');
        t.ok(extension.log.includes('record:event@Sprite1'), 'event hat body ran');
        t.same(errors, [], 'no compiler errors');
        if (compiled) t.ok(generated.some(factory => factory.includes('dynamicCompile_read')), 'compiler generated reporter call');
    });
}

// 含下划线的合法扩展 id 必须按已注册的完整 opcode 查，不能误分成另一个分类。
test('registered extension ids containing underscores', async t => {
    const vm = new VirtualMachine();
    t.teardown(() => vm.quit());
    await vm.loadProject(fixture);
    const instance = {
        getInfo: () => ({id: 'dynamic_compile', name: 'underscores', blocks: [
            {opcode: 'value', blockType: 'reporter', text: 'value'}
        ]}),
        value: () => 14
    };
    vm.extensionManager.registerExtension('dynamic_compile', instance);
    const target = vm.runtime.targets.find(item => !item.isStage);
    target.createVariable('value', 'value', '');
    target.blocks._blocks = {};
    target.blocks._scripts = [];
    const blocks = {
        flag: {opcode: 'event_whenflagclicked', next: 'set', parent: null, inputs: {}, fields: {}, topLevel: true},
        set: {opcode: 'data_setvariableto', next: null, parent: 'flag', inputs: {VALUE: [3, 'reporter', [10, '']]}, fields: {VARIABLE: ['value', 'value']}},
        reporter: {opcode: 'dynamic_compile_value', next: null, parent: 'set', inputs: {}, fields: {}}
    };
    sb3.deserializeBlocks(blocks);
    for (const block of Object.values(blocks)) target.blocks.createBlock(block);
    vm.setCompilerOptions({enabled: true});
    const errors = [];
    vm.runtime.on('COMPILE_ERROR', (unused, error) => errors.push(String(error)));
    vm.greenFlag();
    t.ok(vm.runtime.threads.every(thread => thread.isCompiled), 'full opcode finds registered metadata');
    await stepUntilDone(vm.runtime);
    t.equal(target.variables.value.value, 14, 'registered reporter is executed');
    t.same(errors, [], 'no unknown input errors');
    instance.n = 21;
    const category = vm.runtime._blockInfo.find(info => info.id === 'dynamic_compile');
    category.blocks.find(block => block.info.opcode === 'value').info.compileSpec = {
        sync: true, pure: false, raw: false, returns: 'number', js: '$$.n', args: {}
    };
    vm.runtime.resetAllCaches();
    vm.greenFlag();
    t.ok(vm.runtime.threads.every(thread => thread.isCompiled), 'underscore id template is compiled');
    await stepUntilDone(vm.runtime);
    t.equal(target.variables.value.value, 21, 'template resolves the full extension instance id');
});

// 可选兄弟仓库集成：用发给浏览器的真实粒子 bundle、真实 rig 和真实粒子池，不替换块实现。
const particlesBundle = path.resolve(__dirname, '../../../editor/public/engine/gandi-particles.js');
for (const compiled of [false, true]) {
    test(`actual gandiParticles rigCount ${compiled ? 'compiled' : 'interpreted'}`, {
        skip: !fs.existsSync(particlesBundle) && 'Sibling GUI particles bundle is not available'
    }, async t => {
        const vm = new VirtualMachine();
        t.teardown(() => vm.quit());
        await vm.loadProject(fixture);
        vm.attachStorage(new (require('scratch-storage'))());
        const particlesURL = 'https://example.invalid/gandi-particles.js';
        await withScriptHost(() => vm.extensionManager.loadExtensionURL(particlesURL),
            fs.readFileSync(particlesBundle, 'utf8'), particlesURL);
        const extension = vm.runtime.ext_gandiParticles;
        t.teardown(() => extension.controller.dispose());
        t.ok(vm.extensionManager.isExtensionLoaded('gandiParticles'), 'actual extension URL is loaded');
        const target = vm.runtime.targets.find(item => !item.isStage);
        target.extensionStorage['gandi3.engine'] = {
            marks: [], objects: {'': {items: {emitter: [{id: 'fixture', name: 'fixture', asset: 'fire', trigger: 'manual'}]}}}, costumes: {}
        };
        extension.emitterRig.refresh();
        target.createVariable('count', 'count', '');
        target.blocks._blocks = {};
        target.blocks._scripts = [];
        const blocks = {
            flag: {opcode: 'event_whenflagclicked', next: 'burst', parent: null, inputs: {}, fields: {}, topLevel: true},
            burst: {opcode: 'gandiParticles_rigBurst', next: 'set', parent: 'flag', inputs: {NAME: str('all'), COUNT: [1, [4, '14']]}, fields: {}},
            set: {opcode: 'data_setvariableto', next: null, parent: 'burst', inputs: {VALUE: [3, 'reporter', [10, '']]}, fields: {VARIABLE: ['count', 'count']}},
            reporter: {opcode: 'gandiParticles_rigCount', next: null, parent: 'set', inputs: {NAME: str('all')}, fields: {}}
        };
        sb3.deserializeBlocks(blocks);
        for (const block of Object.values(blocks)) target.blocks.createBlock(block);
        vm.setCompilerOptions({enabled: compiled});
        const errors = [];
        vm.runtime.on('COMPILE_ERROR', (unused, error) => errors.push(String(error)));
        vm.greenFlag();
        t.equal(vm.runtime.threads[0].isCompiled, compiled, 'thread actually uses requested execution mode');
        await stepUntilDone(vm.runtime);
        t.equal(target.variables.count.value, 14, 'real particle command and reporter produce count14');
        t.equal(extension.rigCount({NAME: 'all'}, {target}), 14, 'real particle pool contains fourteen particles');
        t.same(errors, [], 'no IR unknown input or other compiler errors');
    });
}
