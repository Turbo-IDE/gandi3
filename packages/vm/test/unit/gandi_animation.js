const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const {detectClips} = require('../../src/engine/animation/detect');
const {frameAtBeat, pickTransition, pathTo} = require('../../src/engine/animation/machine');
const {rekeyEngineCostumes} = require('../../src/util/folder-tree');

/*
 * 动画：片段识别、帧怎么数、平时 / 一次性两种播放、让位、动画机、克隆、停止、存档。
 */

const SVG = {assetId: 'cd21514d0531fdffb22204e0ec5ed84a', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0};
const costume = name => Object.assign({name}, SVG);

const MACHINE = {
    template: 'test',
    entry: 's_stand',
    states: [
        {id: 's_stand', name: '站', clip: '站', x: 0, y: 0},
        {id: 's_run', name: '跑', clip: '跑', x: 100, y: 0},
        {id: 's_hurt', name: '受伤', clip: '攻击', x: 200, y: 0}
    ],
    params: [
        {id: 'p_moving', name: '在走', type: 'bool', source: {kind: 'blocks'}},
        {id: 'p_hurt', name: '受伤', type: 'trigger', source: {kind: 'blocks'}}
    ],
    transitions: [
        {id: 't_any', from: null, to: 's_hurt', when: [{param: 'p_hurt', op: '=', value: true}], timing: 'now', start: 'begin', interrupt: true},
        {id: 't1', from: 's_stand', to: 's_run', when: [{param: 'p_moving', op: '=', value: true}], timing: 'now', start: 'begin', interrupt: true},
        {id: 't2', from: 's_run', to: 's_stand', when: [{param: 'p_moving', op: '=', value: false}], timing: 'now', start: 'begin', interrupt: true},
        {id: 't3', from: 's_hurt', to: 's_stand', when: [], timing: 'end', start: 'begin', interrupt: true}
    ]
};

const project = ({machine = null, blocks = {}, clips = []} = {}) => ({
    targets: [{
        isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
        currentCostume: 0, costumes: [Object.assign({name: 'b'}, SVG)], sounds: [], volume: 100, layerOrder: 0,
        tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null
    }, {
        isStage: false, name: '主角', variables: {}, lists: {}, broadcasts: {}, blocks, comments: {},
        currentCostume: 0,
        costumes: ['站', '跑1', '跑2', '跑3', '攻击1', '攻击2'].map(costume),
        sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90,
        draggable: false, rotationStyle: 'all around',
        extensionStorage: {
            'gandi3.engine': {
                v: 1, marks: [],
                objects: {'': {anchors: [], data: {animation: {
                    v: 1,
                    clips: [{id: 'c_atk', name: '攻击', fps: 10, loop: 'once',
                        frames: {'': [{costume: '攻击1', d: 1}, {costume: '攻击2', d: 1}]},
                        events: [{at: 1, name: '出拳'}], sounds: []}].concat(clips),
                    machine
                }}}}
            }
        }
    }],
    monitors: [],
    extensions: [],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

/** 时间由测试自己推：每一步走 dt 秒（真实时间在无头测试里几乎不走）。 */
const fakeClock = (vm, dt) => {
    let now = 0;
    vm.runtime.animation._clock = {
        deltaFor: () => dt,
        nowFor: () => now,
        tick: () => {
            now += dt;
        }
    };
    return vm.runtime.animation._clock;
};

const load = async opts => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project(opts)));
    const hero = vm.runtime.targets.find(t => t.getName() === '主角');
    return {vm, hero, anim: vm.runtime.animation};
};

const costumeName = t => t.getCostumes()[t.currentCostume].name;

const steps = (vm, clock, n) => {
    for (let i = 0; i < n; i++) {
        clock.tick();
        vm.runtime.animation.step();
    }
};

test('识别：数字结尾归成一个片段，存档里的同名片段盖过识别结果', async t => {
    const flat = detectClips(['站', '跑1', '跑2', '跑10', '攻击1'], '');
    t.same(flat.variants, []);
    t.same(flat.clips.map(c => [c.name, c.frames['']]), [['站', ['站']], ['跑', ['跑1', '跑2', '跑10']], ['攻击', ['攻击1']]]);
    const mario = detectClips(['小//站', '小//跑1', '小//跑2', '大//站', '大//跑1', '大//蹲', '道具//宝箱'], '');
    t.same(mario.variants, ['小', '大'], '两个文件夹有两个以上同名片段才是外观组');
    t.same(mario.clips.map(c => c.name), ['站', '跑', '蹲']);
    t.same(mario.clips[2].frames, {'大': ['大//蹲']});
    // 新角色的造型都在自动建的「造型」文件夹里：文件夹里认得出好几个片段就拆开，只有一组才整个算一个
    t.same(detectClips(['造型//站', '造型//跑1', '造型//跑2'], '').clips.map(c => c.name), ['站', '跑']);
    // 默认名（造型1、costume1、只有一组的「造型」文件夹）不认成片段
    t.same(detectClips(['造型1', '造型2'], '').clips, []);
    t.same(detectClips(['造型//造型1'], '').clips, []);
    t.same(detectClips(['costume1', '站'], '').clips.map(c => c.name), ['站']);
    t.same(detectClips(['走//走2', '走//走1'], '').clips.map(c => [c.name, c.frames['']]), [['走', ['走//走1', '走//走2']]]);
    t.same(detectClips(['走//2', '走//1'], '').clips.map(c => [c.name, c.frames['']]), [['走', ['走//1', '走//2']]]);

    const {hero, anim} = await load();
    const d = anim.describe(hero);
    t.same(d.clips.map(c => [c.name, c.auto]), [['站', true], ['跑', true], ['攻击', false]]);
    t.equal(d.byName.get('攻击').fps, 10);
    t.end();
});

test('帧：相对时长、播一次、来回、循环的圈数', t => {
    const f = [{d: 1}, {d: 2}, {d: 1}];
    t.same([0, 0.9, 1, 2.9, 3, 3.9].map(p => frameAtBeat(f, 'loop', p).index), [0, 0, 1, 1, 2, 2]);
    t.equal(frameAtBeat(f, 'loop', 4.5).lap, 1);
    t.same(frameAtBeat(f, 'once', 9), {index: 2, done: true, lap: 0});
    // 来回：0 1 1 2 | 1 1 | 0 1 1 2 …（两头不重复）
    t.same([0, 1, 3, 4, 5, 6, 7].map(p => frameAtBeat(f, 'pingpong', p).index), [0, 1, 2, 1, 1, 0, 1]);
    t.end();
});

test('积木播放：循环片段是平时动画，一次性的盖在上面、播完回去，循环里再播平时的不打断它', async t => {
    const {vm, hero, anim} = await load();
    const clock = fakeClock(vm, 0.05);
    anim.play(hero, '跑', false);
    steps(vm, clock, 1);
    t.equal(costumeName(hero), '跑1');
    steps(vm, clock, 3); // 8 fps × 0.2 s = 1.6 拍
    t.equal(costumeName(hero), '跑2');
    const lapBefore = hero._anim.pos;
    anim.play(hero, '跑', false);
    t.equal(hero._anim.pos, lapBefore, '已经在播就不从头来');

    anim.play(hero, '攻击', false);
    steps(vm, clock, 1);
    t.equal(costumeName(hero), '攻击1');
    anim.play(hero, '跑', false); // 循环里那句「播放 跑」
    steps(vm, clock, 2); // 10 fps：0.15 s = 1.5 拍
    t.equal(costumeName(hero), '攻击2', '一次性动画没被打断');
    steps(vm, clock, 2);
    t.equal(costumeName(hero), '跑1', '播完回到平时动画，从头');
    t.end();
});

test('让位：积木换造型就停在那一帧，继续动画再接着播', async t => {
    const {vm, hero, anim} = await load();
    const clock = fakeClock(vm, 0.05);
    anim.play(hero, '跑', false);
    steps(vm, clock, 1);
    hero.setCostume(0); // 「换成 站 造型」
    steps(vm, clock, 6);
    t.equal(costumeName(hero), '站');
    t.equal(hero._anim.yielded, true);
    anim.resume(hero);
    steps(vm, clock, 1);
    t.match(costumeName(hero), /^跑/);
    t.end();
});

test('事件帧和「当到达动画事件」', async t => {
    const blocks = {
        hat: {opcode: 'gandiAnimation_whenEvent', next: 'set', parent: null, inputs: {}, fields: {EVENT: ['出拳', null]}, shadow: false, topLevel: true, x: 0, y: 0},
        set: {opcode: 'motion_setx', next: null, parent: 'hat', inputs: {X: [1, [4, '77']]}, fields: {}, shadow: false, topLevel: false}
    };
    const {vm, hero, anim} = await load({blocks});
    const clock = fakeClock(vm, 0.05);
    anim.play(hero, '攻击', false);
    for (let i = 0; i < 6; i++) {
        clock.tick();
        vm.runtime._step();
    }
    t.equal(hero.x, 77);
    t.end();
});

test('动画机：绿旗进入口，参数走转移，任意状态的触发，播完就走', async t => {
    const {vm, hero, anim} = await load({machine: MACHINE});
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    steps(vm, clock, 1);
    t.equal(hero._anim.m.state, 's_stand');
    t.equal(costumeName(hero), '站');
    anim.setParam(hero, '在走', true);
    steps(vm, clock, 1);
    t.equal(hero._anim.m.state, 's_run');
    steps(vm, clock, 1);
    t.match(costumeName(hero), /^跑/);
    anim.trigger(hero, '受伤');
    steps(vm, clock, 1);
    t.equal(hero._anim.m.state, 's_hurt');
    t.equal(hero._anim.m.values.p_hurt, false, '用掉的触发熄灭');
    anim.setParam(hero, '在走', false);
    steps(vm, clock, 6);
    t.equal(hero._anim.m.state, 's_stand', '受伤播完回到站');
    // 没被用掉的触发过了保留时间就熄灭：停在受伤里（任意状态那条不对自己走），时间往后推
    hero._anim.m.state = 's_hurt';
    anim.trigger(hero, '受伤');
    t.equal(hero._anim.m.values.p_hurt, true);
    for (let i = 0; i < 3; i++) clock.tick();
    anim._readParams(hero, hero._anim, hero._anim.m);
    t.equal(hero._anim.m.values.p_hurt, false);
    t.end();
});

test('动画机：走过去沿最短路，走不通直接切；pickTransition 一步只走一条', t => {
    t.same(pathTo(MACHINE, 's_stand', 's_run').map(x => x.id), ['t1']);
    t.equal(pathTo(MACHINE, 's_run', 's_hurt'), null);
    const values = {p_moving: true, p_hurt: false};
    t.equal(pickTransition(MACHINE, 's_stand', values, false, false).id, 't1');
    t.equal(pickTransition(MACHINE, 's_hurt', values, false, false), null, '播完才走的那条没播完不走');
    t.equal(pickTransition(MACHINE, 's_hurt', values, true, false).id, 't3');
    t.end();
});

test('克隆体接着本体那一帧播，停止时全部清掉', async t => {
    const {vm, hero, anim} = await load();
    const clock = fakeClock(vm, 0.05);
    anim.play(hero, '跑', false);
    steps(vm, clock, 4);
    const clone = hero.makeClone();
    vm.runtime.addTarget(clone);
    t.ok(clone._anim);
    t.not(clone._anim, hero._anim);
    t.equal(clone._anim.pos, hero._anim.pos);
    t.equal(anim.active.size, 2);
    vm.stopAll();
    t.equal(anim.active.size, 0);
    t.equal(hero._anim, null);
    t.end();
});

test('存档：装动画数据就带上积木扩展，往返不丢；造型改名片段跟着改', async t => {
    const {vm} = await load({machine: MACHINE});
    const json = JSON.parse(vm.toJSON());
    t.ok(json.extensions.includes('gandiAnimation'));
    const hero = json.targets.find(x => x.name === '主角');
    t.same(hero.extensionStorage['gandi3.engine'].objects[''].data.animation.machine.entry, 's_stand');
    const store = JSON.parse(JSON.stringify(hero.extensionStorage['gandi3.engine']));
    t.ok(rekeyEngineCostumes(store, [['攻击1', '招式//攻击1']]));
    t.equal(store.objects[''].data.animation.clips[0].frames[''][0].costume, '招式//攻击1');
    t.end();
});

test('积木：播放 [跑] 从绿旗跑起来', async t => {
    const blocks = {
        flag: {opcode: 'event_whenflagclicked', next: 'play', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0},
        play: {opcode: 'gandiAnimation_play', next: null, parent: 'flag', inputs: {NAME: [1, 'menu']}, fields: {MODE: ['carry', null]}, shadow: false, topLevel: false},
        menu: {opcode: 'gandiAnimation_menu_clips', next: null, parent: 'play', inputs: {}, fields: {clips: ['跑', null]}, shadow: true, topLevel: false}
    };
    const {vm, hero} = await load({blocks});
    t.ok(vm.extensionManager.isExtensionLoaded('gandiAnimation'));
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    for (let i = 0; i < 3; i++) {
        clock.tick();
        vm.runtime._step();
    }
    t.match(costumeName(hero), /^跑/);
    t.end();
});

/* ------------------------------------------------------------------ 第二轮：属性轨道、过渡、混合空间、子动画机、层 */

const stateOf = hero => hero._anim.m.state;

test('属性轨道：画面叠加量只改画面，不改坐标；片段换走就撤掉', async t => {
    const clips = [{id: 'c_bob', name: '呼吸', fps: 10, loop: 'loop', frames: {'': [{costume: '站', d: 2}, {costume: '站', d: 2}]},
        tracks: [{prop: 'offsetY', ease: 'linear', keys: [[0, 0], [2, -4], [4, 0]]}, {prop: 'ghost', ease: 'step', keys: [[0, 30]]},
            {prop: 'bogus', keys: [[0, 1]]}],
        events: [], sounds: []}];
    const {vm, hero, anim} = await load({clips});
    t.equal(anim.describe(hero).byName.get('呼吸').tracks.length, 2, '不认识的轨道丢掉');
    const clock = fakeClock(vm, 0.1);
    anim.play(hero, '呼吸', false);
    steps(vm, clock, 1); // 1 拍
    t.ok(hero._animVis);
    t.equal(Math.round(hero._animVis.oy), -2);
    t.equal(hero._animVis.fx.ghost, 30);
    t.equal(hero.y, 0, '坐标不动');
    t.equal(hero.effects.ghost, 0, '积木的特效值不动');
    anim.play(hero, '跑', false);
    steps(vm, clock, 1);
    t.equal(hero._animVis, null, '换成没有轨道的片段，叠加量撤掉');
    anim.play(hero, '呼吸', false);
    steps(vm, clock, 1);
    vm.stopAll();
    t.equal(hero._animVis, null, '停止时撤掉');
    t.end();
});

test('属性过渡：换状态时叠加量用 N 秒过渡过去', async t => {
    const clips = [{id: 'c_up', name: '抬', fps: 10, loop: 'loop', frames: {'': [{costume: '站', d: 1}]},
        tracks: [{prop: 'offsetY', ease: 'step', keys: [[0, 10]]}], events: [], sounds: []}];
    const machine = {
        entry: 's_up', params: [{id: 'p', name: '下', type: 'bool', source: {kind: 'blocks'}}],
        states: [{id: 's_up', name: '抬', clip: '抬', x: 0, y: 0}, {id: 's_run', name: '跑', clip: '跑', x: 0, y: 0}],
        transitions: [{id: 't', from: 's_up', to: 's_run', when: [{param: 'p', op: '=', value: true}], timing: 'now', start: 'begin',
            interrupt: true, fade: 0.4}]
    };
    const {vm, hero, anim} = await load({clips, machine});
    const clock = fakeClock(vm, 0.1);
    vm.greenFlag();
    steps(vm, clock, 1);
    t.equal(hero._animVis.oy, 10);
    anim.setParam(hero, '下', true);
    steps(vm, clock, 2); // 进入跑之后过渡走了 0.1 秒（这一步）+ 0.1
    t.equal(stateOf(hero), 's_run');
    t.ok(hero._animVis && hero._animVis.oy > 0 && hero._animVis.oy < 10, `过渡中：${hero._animVis && hero._animVis.oy}`);
    steps(vm, clock, 4);
    t.equal(hero._animVis, null, '过渡完');
    t.end();
});

test('转移：至少播到 N%，任意状态的「可以切到自己」', async t => {
    const machine = {
        entry: 's_run', params: [{id: 'h', name: '受伤', type: 'trigger', source: {kind: 'blocks'}}],
        states: [{id: 's_run', name: '跑', clip: '跑', x: 0, y: 0}, {id: 's_stand', name: '站', clip: '站', x: 0, y: 0},
            {id: 's_hurt', name: '受伤', clip: '攻击', x: 0, y: 0}],
        transitions: [
            {id: 'any', from: null, to: 's_hurt', when: [{param: 'h', op: '=', value: true}], timing: 'now', start: 'begin', interrupt: true, self: true},
            {id: 'out', from: 's_run', to: 's_stand', when: [], timing: 'now', start: 'begin', interrupt: true, exitAt: 150}
        ]
    };
    const {vm, hero, anim} = await load({machine});
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    // 跑：3 帧，8 fps，一遍 0.375 秒；150% 是 0.5625 秒
    steps(vm, clock, 10);
    t.equal(stateOf(hero), 's_run', '0.5 秒，还没到 150%');
    steps(vm, clock, 3);
    t.equal(stateOf(hero), 's_stand', '过了 150% 就走');
    anim.trigger(hero, '受伤');
    steps(vm, clock, 1);
    t.equal(stateOf(hero), 's_hurt');
    steps(vm, clock, 1);
    const before = hero._anim.pos;
    anim.trigger(hero, '受伤');
    steps(vm, clock, 1);
    t.ok(hero._anim.pos < before, '受伤中再受伤：从头播');
    t.end();
});

test('混合空间：二维按参数挑最近的片段，换片段接着进度', async t => {
    const clips = [
        {id: 'c_l', name: '左', fps: 8, loop: 'loop', frames: {'': [{costume: '跑1', d: 1}, {costume: '跑2', d: 1}]}, events: [], sounds: []},
        {id: 'c_r', name: '右', fps: 8, loop: 'loop', frames: {'': [{costume: '攻击1', d: 1}, {costume: '攻击2', d: 1}]}, events: [], sounds: []}
    ];
    const machine = {
        entry: 's_walk',
        params: [{id: 'mx', name: 'mx', type: 'number', source: {kind: 'blocks'}}, {id: 'my', name: 'my', type: 'number', source: {kind: 'blocks'}}],
        states: [{id: 's_walk', name: '走', kind: 'blend2d', x: 0, y: 0,
            blend: {x: 'mx', y: 'my', points: [{x: -1, y: 0, clip: '左'}, {x: 1, y: 0, clip: '右'}, {x: 0, y: 0, clip: '站'}]}}],
        transitions: []
    };
    const {vm, hero, anim} = await load({clips, machine});
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    steps(vm, clock, 1);
    t.equal(costumeName(hero), '站');
    anim.setParam(hero, 'mx', 0.9);
    anim.setParam(hero, 'my', 0.2);
    steps(vm, clock, 3);
    t.match(costumeName(hero), /^攻击/);
    const pos = hero._anim.pos;
    anim.setParam(hero, 'mx', -1);
    steps(vm, clock, 1);
    t.match(costumeName(hero), /^跑/);
    t.ok(hero._anim.pos > pos, '换方向不从头走');
    t.end();
});

test('子动画机：进到里面一路走到入口，走到出口交回外面「播完就走」的转移；在状态认里外两层', async t => {
    const hats = [];
    const machine = {
        entry: 's_stand',
        params: [{id: 'atk', name: '攻击', type: 'trigger', source: {kind: 'blocks'}}],
        states: [
            {id: 's_stand', name: '站', clip: '站', x: 0, y: 0},
            {id: 's_fight', name: '战斗', kind: 'machine', x: 0, y: 0, sub: {
                entry: 's_punch',
                states: [{id: 's_punch', name: '出拳', clip: '攻击', x: 0, y: 0}],
                transitions: [{id: 'tx', from: 's_punch', to: '_exit_', when: [], timing: 'end', start: 'begin', interrupt: true}]
            }}
        ],
        transitions: [
            {id: 'in', from: 's_stand', to: 's_fight', when: [{param: 'atk', op: '=', value: true}], timing: 'now', start: 'begin', interrupt: true},
            {id: 'back', from: 's_fight', to: 's_stand', when: [], timing: 'end', start: 'begin', interrupt: true}
        ]
    };
    const {vm, hero, anim} = await load({machine});
    const realHats = vm.runtime.startHats.bind(vm.runtime);
    vm.runtime.startHats = (op, f, target, param, sceneId) => {
        if (param && param.animation) hats.push([op.replace('gandiAnimation_', ''), JSON.stringify(param.animation)]);
        return realHats(op, f, target, param, sceneId);
    };
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    steps(vm, clock, 1);
    anim.trigger(hero, '攻击');
    steps(vm, clock, 1);
    t.same(hero._anim.m.base.path, ['s_fight', 's_punch']);
    t.ok(anim.inState(hero, '战斗') && anim.inState(hero, '出拳'));
    t.equal(anim.info(hero).state, '出拳');
    t.ok(hats.some(([op, p]) => op === 'whenEnter' && p.includes('战斗')) && hats.some(([op, p]) => op === 'whenEnter' && p.includes('出拳')));
    steps(vm, clock, 8); // 攻击 2 帧 10 fps = 0.2 秒，出口，再交回外面
    t.same(hero._anim.m.base.path, ['s_stand']);
    t.ok(hats.some(([op, p]) => op === 'whenExit' && p.includes('出拳')) && hats.some(([op, p]) => op === 'whenExit' && p.includes('战斗')));
    anim.travel(hero, '出拳', false);
    t.same(hero._anim.m.base.path, ['s_fight', 's_punch'], '直接切到子动画机里面的状态');
    t.end();
});

test('动画层：只叠属性轨道、不换造型，按权重叠；积木改权重', async t => {
    const clips = [{id: 'c_f', name: '闪', fps: 10, loop: 'loop', frames: {'': [{costume: '攻击1', d: 1}]},
        tracks: [{prop: 'ghost', ease: 'step', keys: [[0, 80]]}], events: [], sounds: []}];
    const machine = {
        entry: 's_stand', params: [],
        states: [{id: 's_stand', name: '站', clip: '站', x: 0, y: 0}], transitions: [],
        layers: [{id: 'L1', name: '闪烁', weight: 50, entry: 'f', states: [{id: 'f', name: '闪', clip: '闪', x: 0, y: 0}], transitions: []}]
    };
    const {vm, hero, anim} = await load({clips, machine});
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    steps(vm, clock, 2);
    t.equal(costumeName(hero), '站', '层不换造型');
    t.equal(hero._animVis.fx.ghost, 40);
    anim.setLayerWeight(hero, '闪烁', 0);
    steps(vm, clock, 1);
    t.equal(hero._animVis, null);
    t.end();
});

test('积木：等待动画事件', async t => {
    const blocks = {
        flag: {opcode: 'event_whenflagclicked', next: 'play', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0},
        play: {opcode: 'gandiAnimation_play', next: 'wait', parent: 'flag', inputs: {NAME: [1, 'menu']}, fields: {MODE: ['carry', null]}, shadow: false, topLevel: false},
        menu: {opcode: 'gandiAnimation_menu_clips', next: null, parent: 'play', inputs: {}, fields: {clips: ['攻击', null]}, shadow: true, topLevel: false},
        wait: {opcode: 'gandiAnimation_waitEvent', next: 'setx', parent: 'play', inputs: {EVENT: [1, 'emenu']}, fields: {}, shadow: false, topLevel: false},
        emenu: {opcode: 'gandiAnimation_menu_eventsWait', next: null, parent: 'wait', inputs: {}, fields: {eventsWait: ['出拳', null]}, shadow: true, topLevel: false},
        setx: {opcode: 'motion_setx', next: null, parent: 'wait', inputs: {X: [1, [4, '55']]}, fields: {}, shadow: false, topLevel: false}
    };
    const {vm, hero} = await load({blocks});
    const clock = fakeClock(vm, 0.03);
    vm.greenFlag();
    clock.tick();
    vm.runtime._step();
    clock.tick();
    vm.runtime._step();
    t.equal(hero.x, 0, '还没到');
    for (let i = 0; i < 6; i++) {
        clock.tick();
        vm.runtime._step();
    }
    t.equal(hero.x, 55);
    t.end();
});

test('积木表：21 块，[参数] 先后中英文一样', async t => {
    const {vm} = await load();
    vm.extensionManager.loadExtensionIdSync('gandiAnimation');
    const info = vm.runtime._blockInfo.find(x => x.id === 'gandiAnimation');
    const blocks = info.blocks.filter(b => b.info && b.info.opcode).map(b => b.info);
    t.equal(blocks.length, 21);
    const Ext = require('../../src/extensions/gandi_animation');
    const zh = new Ext(vm.runtime);
    for (const b of blocks) {
        const order = text => (text.match(/\[([A-Z]+)\]/g) || []).join(',');
        zh.formatMessage = m => m.default;
        const zhText = zh.t(b.opcode);
        t.equal(order(b.text), order(zhText), b.opcode);
        t.same(Object.keys(b.arguments), (zhText.match(/\[([A-Z]+)\]/g) || []).map(x => x.slice(1, -1)), `${b.opcode} 参数键序`);
    }
    t.end();
});

test('沙盒：同一套规则推替身，不动角色本身', async t => {
    const {vm, hero, anim} = await load({machine: MACHINE});
    const box = anim.sandbox(hero, '');
    let snap = box.step(0.05);
    t.same(snap.path, ['s_stand']);
    t.equal(snap.costume, '站');
    box.setValue('p_moving', true);
    snap = box.step(0.05);
    t.same(snap.path, ['s_run']);
    t.equal(snap.lastEdge, 't1');
    snap = box.step(0.05);
    t.match(snap.costume, /^跑/);
    box.trigger('受伤');
    snap = box.step(0.05);
    t.same(snap.path, ['s_hurt']);
    t.equal(costumeName(hero), '站', '角色本身的造型没动');
    t.equal(hero._anim, null);
    t.equal(anim.active.size, 0, '沙盒不进每一步的名单');
    void vm;
    t.end();
});

test('俯视角：没有物理时朝向和在走按位移算，混合空间按朝向挑片段，停下以后待机朝着最后的方向', async t => {
    const clips = [
        {id: 'u', name: '走上', fps: 8, loop: 'loop', frames: {'': [{costume: '跑1', d: 1}]}, events: [], sounds: []},
        {id: 'd', name: '走下', fps: 8, loop: 'loop', frames: {'': [{costume: '跑2', d: 1}]}, events: [], sounds: []},
        {id: 's', name: '走侧', fps: 8, loop: 'loop', frames: {'': [{costume: '跑3', d: 1}]}, events: [], sounds: []},
        {id: 'iu', name: '待机上', fps: 8, loop: 'loop', frames: {'': [{costume: '攻击1', d: 1}]}, events: [], sounds: []},
        {id: 'id', name: '待机下', fps: 8, loop: 'loop', frames: {'': [{costume: '攻击2', d: 1}]}, events: [], sounds: []},
        {id: 'is', name: '待机侧', fps: 8, loop: 'loop', frames: {'': [{costume: '站', d: 1}]}, events: [], sounds: []}
    ];
    const pts = k => [{x: 0, y: -1, clip: `${k}下`}, {x: 0, y: 1, clip: `${k}上`}, {x: 1, y: 0, clip: `${k}侧`}, {x: -1, y: 0, clip: `${k}侧`}];
    const machine = {
        entry: 's_idle',
        params: [{id: 'mv', name: '在走', type: 'bool', source: {kind: 'physics', key: 'moving'}},
            {id: 'fx', name: '朝向 x', type: 'number', source: {kind: 'physics', key: 'faceX'}},
            {id: 'fy', name: '朝向 y', type: 'number', source: {kind: 'physics', key: 'faceY'}}],
        states: [{id: 's_idle', name: '待机', kind: 'blend2d', x: 0, y: 0, blend: {x: 'fx', y: 'fy', points: pts('待机')}},
            {id: 's_walk', name: '走', kind: 'blend2d', x: 0, y: 0, blend: {x: 'fx', y: 'fy', points: pts('走')}}],
        transitions: [
            {id: 'go', from: 's_idle', to: 's_walk', when: [{param: 'mv', op: '=', value: true}], timing: 'now', start: 'begin', interrupt: true},
            {id: 'stop', from: 's_walk', to: 's_idle', when: [{param: 'mv', op: '=', value: false}], timing: 'now', start: 'begin', interrupt: true}
        ]
    };
    const {vm, hero} = await load({clips, machine});
    const clock = fakeClock(vm, 0.05);
    vm.greenFlag();
    steps(vm, clock, 1);
    t.equal(costumeName(hero), '攻击2', '一开始待机朝下');
    hero.setXY(0, 5);
    steps(vm, clock, 2);
    hero.setXY(0, 10);
    steps(vm, clock, 1);
    t.equal(stateOf(hero), 's_walk');
    t.equal(costumeName(hero), '跑1', '往上走');
    steps(vm, clock, 3);
    t.equal(stateOf(hero), 's_idle');
    t.equal(costumeName(hero), '攻击1', '停下来以后待机朝上');
    t.end();
});
