const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 「项目帧率」（interpolation_projectframerate）：读作品设置里的帧率，不是量出来的画面帧率。
 * 解释器和编译器两条路都要跑到；监视器要能存、能读。
 */
if (typeof global.document === 'undefined') global.document = {hidden: true};

const sb3Block = (opcode, extra) => Object.assign({
    opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false
}, extra || {});
const costume = {
    name: 'c', bitmapResolution: 1, dataFormat: 'svg', assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
    md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', rotationCenterX: 0, rotationCenterY: 0
};

const project = () => ({
    targets: [
        {
            isStage: true, name: 'Stage', variables: {'v-fps': ['fps', 0]}, lists: {}, broadcasts: {},
            blocks: {
                hat: sb3Block('event_whenflagclicked', {next: 'set', topLevel: true}),
                set: sb3Block('data_setvariableto', {
                    parent: 'hat',
                    inputs: {VALUE: [3, 'fps', [10, '']]},
                    fields: {VARIABLE: ['fps', 'v-fps']}
                }),
                fps: sb3Block('interpolation_projectframerate', {parent: 'set'})
            },
            comments: {}, currentCostume: 0, costumes: [costume], sounds: [], volume: 100, layerOrder: 0,
            tempo: 60, videoTransparency: 50, videoState: 'off', textToSpeechLanguage: null
        }
    ],
    monitors: [{
        id: 'projectframerate', mode: 'default', opcode: 'interpolation_projectframerate',
        params: {}, spriteName: null, value: 0, width: 0, height: 0, x: 5, y: 5, visible: true
    }],
    extensions: [],
    meta: {semver: '3.0.0', vm: '1.0.0', agent: 'test'}
});

const run = async (compiled, framerate) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    vm.runtime.on('EXTENSIONS_FAILED_TO_LOAD', failed => {
        throw new Error(`补帧积木不该被当成扩展：${JSON.stringify(failed)}`);
    });
    await vm.loadProject(JSON.stringify(project()));
    vm.runtime.setFramerate(framerate);
    vm.greenFlag();
    for (let i = 0; i < 4; i++) vm.runtime._step();
    const stage = vm.runtime.getTargetForStage();
    return {vm, value: stage.variables['v-fps'].value};
};

for (const compiled of [false, true]) {
    const mode = compiled ? '编译器' : '解释器';
    test(`项目帧率：${mode}读到设置的帧率`, async t => {
        t.equal((await run(compiled, 30)).value, 30, '30 帧');
        t.equal((await run(compiled, 120)).value, 120, '120 帧');
        t.equal((await run(compiled, 0)).value, 60, '0（跟随屏幕）按 60');
        t.end();
    });
}

test('项目帧率：不是实时帧率，measuredFramerate 变了它不动', async t => {
    const {vm} = await run(false, 45);
    vm.runtime.measuredFramerate = 12.3;
    const ext = vm.runtime.getTargetForStage();
    t.ok(ext, '舞台在');
    const prim = vm.runtime.getOpcodeFunction('interpolation_projectframerate');
    t.equal(prim({}, {}), 45);
    t.end();
});

test('项目帧率：监视器存读往返', async t => {
    const {vm} = await run(false, 60);
    const monitors = JSON.parse(vm.toJSON()).monitors;
    const saved = monitors.find(m => m.opcode === 'interpolation_projectframerate');
    t.ok(saved, '存档里有这个监视器');
    t.equal(saved.id, 'projectframerate');
    const vm2 = makeTestVM();
    await vm2.loadProject(vm.toJSON());
    t.ok(vm2.runtime.monitorBlocks.getBlock('projectframerate'), '读回来监视器的积木还在');
    t.end();
});
