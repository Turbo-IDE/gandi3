const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * #579：广播改名后存盘重开，消息名退回旧名、老的「当接收到」全部失灵。
 * 改名只改了 Variable.name，存盘写的是 value（广播的 value 就是名字）。
 */

const MSG = 'msgid';

const project = (broadcastName, hatValue, menuValue) => ({
    targets: [
        {
            isStage: true, name: 'Stage', variables: {}, lists: {},
            broadcasts: {[MSG]: broadcastName},
            blocks: {}, comments: {}, currentCostume: 0,
            costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'b', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
                dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180}],
            sounds: [], volume: 100, layerOrder: 0
        },
        {
            isStage: false, name: 'S', variables: {[`v`]: ['hits', 0]}, lists: {}, broadcasts: {},
            blocks: {
                hat: {opcode: 'event_whenbroadcastreceived', next: 'inc', parent: null, inputs: {},
                    fields: {BROADCAST_OPTION: [hatValue, MSG]}, shadow: false, topLevel: true, x: 0, y: 0},
                inc: {opcode: 'data_changevariableby', next: null, parent: 'hat',
                    inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['hits', 'v']}, shadow: false, topLevel: false},
                flag: {opcode: 'event_whenflagclicked', next: 'send', parent: null, inputs: {}, fields: {},
                    shadow: false, topLevel: true, x: 0, y: 200},
                send: {opcode: 'event_broadcast', next: null, parent: 'flag',
                    inputs: {BROADCAST_INPUT: [1, 'menu']}, fields: {}, shadow: false, topLevel: false},
                menu: {opcode: 'event_broadcast_menu', next: null, parent: 'send', inputs: {},
                    fields: {BROADCAST_OPTION: [menuValue, MSG]}, shadow: true, topLevel: false}
            },
            comments: {}, currentCostume: 0,
            costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'c', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
                dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0}],
            sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90,
            draggable: false, rotationStyle: 'all around'
        }
    ],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

const sprite = vm => vm.runtime.targets.find(t => !t.isStage);
const hits = vm => sprite(vm).variables.v.value;
const runFlag = vm => {
    vm.greenFlag();
    for (let i = 0; i < 5; i++) vm.runtime._step();
};

test('改名后存盘重开：消息名是新名，老帽子照样收到', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project('old', 'old', 'old')));
    vm.setEditingTarget(sprite(vm).id);
    sprite(vm).blocks.blocklyListen({type: 'var_rename', varId: MSG, oldName: 'old', newName: 'new'});

    const saved = JSON.parse(vm.toJSON());
    const stageJson = saved.targets.find(x => x.isStage);
    t.equal(stageJson.broadcasts[MSG], 'new', '存盘写的是新名字');

    const vm2 = makeTestVM();
    await vm2.loadProject(JSON.stringify(saved));
    t.equal(vm2.runtime.getTargetForStage().variables[MSG].name, 'new');
    t.equal(sprite(vm2).blocks.getBlock('hat').fields.BROADCAST_OPTION.value, 'new');
    runFlag(vm2);
    t.equal(Number(hits(vm2)), 1, '老的「当接收到」收到了');
    t.end();
});

test('已经存坏的作品（消息旧名、帽子新名）读进来自愈', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project('old', 'new', 'old')));
    t.equal(sprite(vm).blocks.getBlock('hat').fields.BROADCAST_OPTION.value, 'old', '帽子字段改回消息现在的名字');
    runFlag(vm);
    t.equal(Number(hits(vm)), 1, '收得到');
    t.end();
});
