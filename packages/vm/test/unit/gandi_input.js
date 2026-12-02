const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const S = require('../../src/engine/input/sources');

/*
 * 输入系统：动作、按键组、组合键、触发方式、改键、键位配置 JSON、手柄、存档。
 */

const SVG = {assetId: 'cd21514d0531fdffb22204e0ec5ed84a', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0};

const project = ({blocks = {}, input = null, variables = {}} = {}) => {
    const p = {
        targets: [{
            isStage: true, name: 'Stage', variables, lists: {}, broadcasts: {}, blocks: {}, comments: {},
            currentCostume: 0, costumes: [Object.assign({name: 'b'}, SVG)], sounds: [], volume: 100, layerOrder: 0,
            tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null
        }, {
            isStage: false, name: '主角', variables: {}, lists: {}, broadcasts: {}, blocks, comments: {},
            currentCostume: 0, costumes: [Object.assign({name: 'c'}, SVG)],
            sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90,
            draggable: false, rotationStyle: 'all around'
        }],
        monitors: [],
        extensions: Object.keys(blocks).length ? ['gandiInput'] : [],
        meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    };
    if (input) p.gandi = {input};
    return p;
};

/** 假的钟和假的手柄；step() 推一帧。 */
const setup = async opts => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project(opts)));
    const input = vm.runtime.input;
    input.active = true;
    let now = 1000;
    input.now = () => now;
    let pads = null;
    input.getGamepads = () => pads;
    const store = new Map();
    input.storage = {getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v)};
    const key = (code, isDown) => vm.postIOData('keyboard', {code, key: code, isDown});
    return {
        vm, input, store, key,
        tick: (ms = 16) => {
            now += ms;
            input.step();
        },
        down: code => key(code, true),
        up: code => key(code, false),
        setPad: p => {
            pads = p;
        }
    };
};

const pad = (pressed = {}, axes = [0, 0, 0, 0], id = 'Xbox 360 Controller (XInput STANDARD GAMEPAD)') => [{
    id, connected: true, mapping: 'standard',
    buttons: S.PAD_BUTTONS.map(n => ({value: pressed[n] || 0, pressed: (pressed[n] || 0) >= 0.5})),
    axes
}];

test('来源：按物理位置认键，简写的组合键，按键名称', t => {
    t.equal(S.keySourceOf({code: 'KeyA', key: 'A'}), 'key:a');
    t.equal(S.keySourceOf({code: 'Digit1', key: '!'}), 'key:1', 'Shift+1 还是 1');
    t.equal(S.keySourceOf({code: 'ShiftRight', key: 'Shift'}), 'key:shift');
    t.equal(S.keySourceOf({key: ' '}), 'key:space', '没有 code 时从 key 推');
    t.equal(S.keySourceOf({key: 'left arrow'}), 'key:left');
    t.same(S.normalizeBinding('key:control+key:s'), {input: 'key:s', with: ['key:control']});
    t.same(S.normalizeBinding({input: 'key:shift', how: 'hold'}), {input: 'key:shift', how: 'hold', time: 0.4});
    t.equal(S.normalizeBinding('bogus'), null);
    t.equal(S.normalizeBinding({input: 'nope:x'}), null);
    const zh = {lang: 'zh', brand: 'xbox'};
    t.equal(S.labelOfBinding({input: 'key:s', with: ['key:control']}, zh), 'Ctrl+S');
    t.equal(S.labelOfDirs({up: 'key:w', down: 'key:s', left: 'key:a', right: 'key:d'}, zh), 'WASD');
    t.equal(S.labelOfDirs({up: 'key:up', down: 'key:down', left: 'key:left', right: 'key:right'}, zh), '方向键');
    t.equal(S.labelOfSource('pad:leftStick.up', zh), '左摇杆 ↑', '摇杆方向');
    t.equal(S.labelOfSource('pad:rightStick.left', {lang: 'en'}), 'Right stick ←');
    t.same(S.normalizeBinding({up: 'key:w'}), null, '合成绑定不再认（迁移时拆开）');
    t.same(S.normalizeBinding({input: 'pad:leftStick.up', how: 'hold'}), {input: 'pad:leftStick.up'}, '摇杆方向没有触发方式');
    t.equal(S.labelOfSource('pad:south', {brand: 'ps'}), '✕');
    t.equal(S.labelOfSource('pad:south', {brand: 'switch'}), 'B');
    t.equal(S.brandOf('054c-0ce6-DualSense Wireless Controller'), 'ps');
    t.end();
});

test('没装扩展：键盘事件不记，step 什么都不做', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const input = vm.runtime.input;
    t.equal(input.active, false);
    vm.postIOData('keyboard', {code: 'Space', key: ' ', isDown: true});
    input.step();
    t.equal(input._src.size, 0);
    t.equal(input.frame, 0);
    t.end();
});

test('默认动作：八个，id 和绑定照方案', async t => {
    const {input} = await setup();
    t.same(input.config.actions.map(a => a.id), ['up', 'down', 'left', 'right', 'jump', 'confirm', 'cancel', 'pause']);
    t.ok(input.config.actions.every(a => !('type' in a)), '没有类型了');
    const keys = id => input.config.binds.filter(b => b.action === id).map(b => b.input);
    t.same(keys('up'), ['key:up', 'key:w', 'pad:up', 'pad:leftStick.up', 'touch:stick.up']);
    t.same(keys('right'), ['key:right', 'key:d', 'pad:right', 'pad:leftStick.right', 'touch:stick.right']);
    t.same(keys('jump'), ['key:space', 'pad:south', 'touch:jump']);
    t.same(keys('confirm'), ['key:enter', 'pad:south', 'touch:confirm'], '确认和跳跃共用南键');
    t.same(keys('cancel'), ['key:escape', 'pad:east']);
    t.same(keys('pause'), ['key:p', 'pad:start']);
    t.equal(input.config.v, 2);
    t.end();
});

test('移动输入：W 是 y = 1；W + D 斜向压回长度 1；方向键也绑着；删掉方向动作时是 0', async t => {
    const {input, tick, down, up} = await setup();
    down('KeyW');
    tick();
    t.equal(input.moveInput('y'), 1);
    t.equal(input.moveInput('x'), 0);
    t.ok(input.is('up', 'held'));
    down('KeyD');
    tick();
    t.equal(input.moveInput('x'), 0.7071, '斜向不更快');
    t.equal(input.moveInput('y'), 0.7071);
    up('KeyW');
    up('KeyD');
    down('ArrowLeft');
    tick();
    t.equal(input.moveInput('x'), -1, '方向键');
    up('ArrowLeft');
    down('KeyA');
    down('KeyD');
    tick();
    t.equal(input.moveInput('x'), 0, '左右同时按抵消');
    const cfg = input.getConfig();
    cfg.actions = cfg.actions.filter(a => !['up', 'down', 'left', 'right'].includes(a.id));
    input.setConfig(cfg);
    tick();
    t.equal(input.moveInput('x'), 0, '删掉了不报错');
    t.end();
});

test('力度：键盘是 1；摇杆方向按分量、死区 0.2 线性映射；扳机按推了多少；按住阈值 0.5', async t => {
    const cfg = {
        actions: [{id: 'up', name: '上'}, {id: 'right', name: '右'}, {id: 'left', name: '左'}, {id: 'down', name: '下'}, {id: 'gas', name: '油门'}],
        groups: [{id: 'g', name: 'g', priority: 0, on: true}],
        binds: [
            {action: 'up', group: 'g', input: 'pad:leftStick.up'}, {action: 'down', group: 'g', input: 'pad:leftStick.down'},
            {action: 'left', group: 'g', input: 'pad:leftStick.left'}, {action: 'right', group: 'g', input: 'pad:leftStick.right'},
            {action: 'gas', group: 'g', input: 'pad:rt'}, {action: 'up', group: 'g', input: 'key:w'}
        ]
    };
    const {input, tick, setPad, down} = await setup({input: cfg});
    setPad(pad({}, [0, -0.1, 0, 0]));
    tick();
    t.equal(input.strength('up'), 0, '死区内是 0');
    setPad(pad({}, [0, -0.6, 0, 0]));
    tick();
    t.equal(input.strength('up'), 0.5, '推 0.6：(0.6 − 0.2) / 0.8 = 0.5');
    t.ok(input.is('up', 'held'), '力度 0.5 算按住');
    t.ok(input.is('up', 'pressed'), '过线那一帧刚按下');
    t.equal(input.strength('down'), 0, '反方向是 0');
    setPad(pad({}, [0, -0.5, 0, 0]));
    tick();
    t.notOk(input.is('up', 'held'), '0.375 不算按住');
    t.ok(input.is('up', 'released'), '回到线下那一帧刚松开');
    setPad(pad({}, [1, -1, 0, 0]));
    tick();
    t.equal(input.strength('up'), 0.7071, '斜推满：上、右各 0.707');
    t.equal(input.strength('right'), 0.7071);
    t.equal(input.moveInput('x'), 0.7071, '移动输入按这四个 id 合成');
    setPad(pad({rt: 0.6}));
    tick();
    t.equal(input.strength('gas'), 0.5, '扳机 0.6 → 0.5');
    setPad(pad({}, [0, -0.3, 0, 0]));
    down('KeyW');
    tick();
    t.equal(input.strength('up'), 1, '键盘和摇杆一起：取大的');
    t.end();
});

test('手柄摇杆半推：移动输入 y = 0.5', async t => {
    const {input, tick, setPad} = await setup();
    setPad(pad({}, [0, -0.6, 0, 0]));
    tick();
    t.equal(input.moveInput('y'), 0.5);
    setPad(pad({}, [-1, 0, 0, 0]));
    tick();
    t.equal(input.moveInput('x'), -1);
    t.ok(input.isDevice('pad'));
    t.end();
});

test('输入轴：正 − 负；认名字；认不出当 0', async t => {
    const {input, tick, down} = await setup();
    down('KeyD');
    tick();
    t.equal(input.axis('left', 'right'), 1);
    t.equal(input.axis('右', '左'), -1, '按名字');
    t.equal(input.axis('nope', 'right'), 1, '认不出的那头是 0');
    t.equal(input.axis('', ''), 0);
    t.end();
});

test('按钮：按住、刚按下只一帧、刚松开；一帧之内按下又松开不丢', async t => {
    const {input, tick, down, up} = await setup();
    down('Space');
    tick();
    t.ok(input.is('jump', 'pressed'));
    t.ok(input.is('jump', 'held'));
    tick();
    t.notOk(input.is('jump', 'pressed'), '只一帧');
    t.ok(input.is('jump', 'held'));
    t.ok(input.heldTime('jump') > 0);
    up('Space');
    tick();
    t.ok(input.is('jump', 'released'));
    t.notOk(input.is('jump', 'held'));
    tick();
    t.notOk(input.is('jump', 'released'));

    down('Space');
    up('Space');
    tick();
    t.ok(input.is('jump', 'pressed'), '轻点：刚按下为真');
    t.notOk(input.is('jump', 'held'), '按住为假');
    t.ok(input.is('_any_', 'pressed'), '任意动作');
    t.end();
});

test('缓冲和用掉；模拟点一下、模拟按住；停止时全部松开、模拟丢掉', async t => {
    const cfg = {
        actions: [{id: 'jump', name: '跳', type: 'button', buffer: 0.1}],
        groups: [{id: 'g', name: '通用', priority: 0, on: true}],
        binds: [{action: 'jump', group: 'g', input: 'key:space'}]
    };
    const {vm, input, tick, down} = await setup({input: cfg});
    down('Space');
    tick(16);
    tick(50);
    t.ok(input.is('jump', 'pressed'), '缓冲时间内还算刚按下');
    input.consume('jump');
    t.notOk(input.is('jump', 'pressed'), '用掉就没了');
    tick(16);
    t.notOk(input.is('jump', 'pressed'));
    vm.runtime.stopAll();
    tick();
    t.notOk(input.is('jump', 'held'), '停止时松开');

    input.simulateTap('jump');
    tick();
    t.ok(input.is('jump', 'pressed'));
    tick();
    t.notOk(input.is('jump', 'held'), '点一下：下一帧自动松开');
    input.simulateHold('jump', true);
    tick();
    tick();
    t.ok(input.is('jump', 'held'));
    vm.runtime.stopAll();
    tick();
    t.notOk(input.is('jump', 'held'), '停止时模拟的按住丢掉');
    t.end();
});

test('按键组：优先级高的组拿走同一个键；吃掉输入；下一帧生效；停止回到初始', async t => {
    const cfg = {
        actions: [
            {id: 'jump', name: '跳', type: 'button'},
            {id: 'brake', name: '刹车', type: 'button'},
            {id: 'fire', name: '开火', type: 'button'},
            {id: 'back', name: '返回', type: 'button'}
        ],
        groups: [
            {id: 'walk', name: '通用', priority: 0, on: true},
            {id: 'car', name: '驾驶', priority: 5, on: false},
            {id: 'menu', name: '菜单', priority: 10, on: false, consume: true}
        ],
        binds: [
            {action: 'jump', group: 'walk', input: 'key:space'},
            {action: 'fire', group: 'walk', input: 'key:f'},
            {action: 'brake', group: 'car', input: 'key:space'},
            {action: 'back', group: 'menu', input: 'key:escape'}
        ]
    };
    const {vm, input, tick, down, up} = await setup({input: cfg});
    input.setGroupOn('驾驶', true);
    t.ok(input.groupOn('car'), '排了的也算');
    down('Space');
    tick();
    t.ok(input.is('brake', 'pressed'));
    t.notOk(input.is('jump', 'held'), '空格给了驾驶');
    up('Space');
    tick();

    input.setGroupOn('menu', true);
    tick();
    down('KeyF');
    tick();
    t.notOk(input.is('fire', 'held'), '菜单吃掉输入：它没绑的键也收不到');
    up('KeyF');
    input.setGroupOn('menu', false);
    tick();
    down('KeyF');
    tick();
    t.ok(input.is('fire', 'pressed'));

    vm.runtime.stopAll();
    t.notOk(input.groupOn('car'), '停止回到初始');
    t.end();
});

test('切组那一刻还按着的键，在新组里不算刚按下', async t => {
    const cfg = {
        actions: [{id: 'open', name: '开菜单', type: 'button'}, {id: 'cancel', name: '取消', type: 'button'}],
        groups: [{id: 'g', name: '通用', priority: 0, on: true}, {id: 'm', name: '菜单', priority: 10, on: false, consume: true}],
        binds: [{action: 'open', group: 'g', input: 'key:escape'}, {action: 'cancel', group: 'm', input: 'key:escape'}]
    };
    const {input, tick, down} = await setup({input: cfg});
    down('Escape');
    tick();
    t.ok(input.is('open', 'pressed'));
    input.setGroupOn('m', true);
    tick();
    t.notOk(input.is('cancel', 'pressed'), '不会同时触发菜单里的取消');
    t.ok(input.is('cancel', 'held'));
    t.end();
});

test('组合键：修饰键多的挡住少的；先按主键再按修饰键不算', async t => {
    const cfg = {
        actions: [{id: 'crouch', name: '下蹲', type: 'button'}, {id: 'save', name: '存档', type: 'button'}],
        groups: [{id: 'g', name: '通用', priority: 0, on: true}],
        binds: [{action: 'crouch', group: 'g', input: 'key:s'}, {action: 'save', group: 'g', input: 'key:s', with: ['key:control']}]
    };
    const {input, tick, down, up} = await setup({input: cfg});
    down('ControlLeft');
    tick();
    down('KeyS');
    tick();
    t.ok(input.is('save', 'pressed'));
    t.notOk(input.is('crouch', 'held'), 'Ctrl+S 挡住 S');
    up('KeyS');
    up('ControlLeft');
    tick();
    down('KeyS');
    tick();
    t.ok(input.is('crouch', 'pressed'));
    down('ControlLeft');
    tick();
    t.notOk(input.is('save', 'held'), '主键先按的不算组合键');
    t.end();
});

test('触发方式：长按、轻点、双击、连发', async t => {
    const cfg = {
        actions: ['h', 'tp', 'd', 'r'].map(id => ({id, name: id, type: 'button'})),
        groups: [{id: 'g', name: 'g', priority: 0, on: true}],
        binds: [
            {action: 'h', group: 'g', input: 'key:h', how: 'hold', time: 0.4},
            {action: 'tp', group: 'g', input: 'key:t', how: 'tap', time: 0.25},
            {action: 'd', group: 'g', input: 'key:d', how: 'double', time: 0.3},
            {action: 'r', group: 'g', input: 'key:r', how: 'repeat', time: 0.1}
        ]
    };
    const {input, tick, down, up} = await setup({input: cfg});
    down('KeyH');
    tick(16);
    t.notOk(input.is('h', 'held'));
    tick(450);
    t.ok(input.is('h', 'pressed'), '按满 0.4 秒');
    tick(16);
    t.notOk(input.is('h', 'pressed'));
    up('KeyH');

    down('KeyT');
    tick(16);
    t.notOk(input.is('tp', 'pressed'), '轻点在松开时才算');
    up('KeyT');
    tick(50);
    t.ok(input.is('tp', 'pressed'));
    down('KeyT');
    tick(16);
    tick(400);
    up('KeyT');
    tick(16);
    t.notOk(input.is('tp', 'pressed'), '按太久不算轻点');

    down('KeyD');
    tick();
    t.notOk(input.is('d', 'pressed'));
    up('KeyD');
    tick(100);
    down('KeyD');
    tick();
    t.ok(input.is('d', 'pressed'), '0.3 秒内第二下');
    up('KeyD');
    tick();

    down('KeyR');
    tick(16);
    t.ok(input.is('r', 'pressed'));
    tick(50);
    t.notOk(input.is('r', 'pressed'));
    tick(60);
    t.ok(input.is('r', 'pressed'), '按住每 0.1 秒一次');
    t.end();
});

test('改键：录一个新键，冲突时交换；Esc 取消；超时取消；保留键录不进去', async t => {
    const {input, tick, down, up} = await setup();
    let h = input.listen('jump', 'key');
    t.equal(h.state, 'waiting');
    tick();
    down('F12');
    tick();
    t.equal(h.state, 'waiting', 'F12 录不进去');
    down('KeyK');
    tick();
    t.equal(h.state, 'done');
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:k'}]);
    up('KeyK');
    up('F12');
    tick();

    h = input.listen('jump', 'key');
    tick();
    down('Enter');
    tick();
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:enter'}]);
    t.same(input.bindsFor('confirm', 'key'), [{input: 'key:k'}], '确认原来的回车换给了跳跃，跳跃原来的 K 给了确认');
    up('Enter');
    tick();

    h = input.listen('jump', 'key');
    tick();
    down('Escape');
    tick();
    t.equal(h.state, 'cancelled');
    up('Escape');

    h = input.listen('jump', 'key');
    tick(6000);
    t.equal(h.state, 'waiting', '默认等 10 秒');
    tick(5000);
    t.equal(h.state, 'cancelled', '10 秒没按自动取消');
    h = input.listen('jump', 'key', 2);
    tick(2500);
    t.equal(h.state, 'cancelled', '自己给的限时');
    h = input.listen('jump', 'key', 0);
    tick(60000);
    t.equal(h.state, 'waiting', '0 是一直等');
    input.cancelListen();
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:enter'}], '取消、超时都不改键');

    // 组合键：按住修饰键再按主键
    h = input.listen('pause', 'key');
    tick();
    down('ShiftLeft');
    tick();
    down('KeyP');
    tick();
    t.same(input.bindsFor('pause', 'key'), [{input: 'key:p', with: ['key:shift']}]);
    up('KeyP');
    up('ShiftLeft');
    tick();
    t.end();
});

test('改键：方向动作只录一个键，替换第一个绑定，其余的留着', async t => {
    const {input, tick, down} = await setup();
    const h = input.listen('up', 'key');
    t.equal(h.part, '');
    tick();
    down('KeyI');
    tick();
    t.equal(h.state, 'done');
    t.same(input.bindsFor('up', 'key'), [{input: 'key:i'}, {input: 'key:w'}], '↑ 换成 I，W 还在');
    tick();
    t.equal(input.moveInput('y'), 1);
    t.end();
});

test('键位配置 JSON：只含改过的部分；载入容错；变了才触发；空字符串恢复默认', async t => {
    const {vm, input, tick, down} = await setup();
    let changed = 0;
    vm.runtime.on('GANDI_INPUT_BINDINGS', () => changed++);
    t.equal(input.exportJSON(), '{"v":1,"over":{}}');
    input.rebind('jump', 'key', 'key:k');
    t.equal(input.exportJSON(), '{"v":1,"over":{"jump":{"key":["key:k"]}}}');
    t.equal(changed, 1);
    const json = input.exportJSON();

    input.resetAll();
    t.equal(changed, 2);
    input.loadJSON(json);
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:k'}]);
    t.equal(changed, 3);
    input.loadJSON(json);
    t.equal(changed, 3, '内容没变不触发（载入云存档时不会来回存）');

    input.loadJSON('不是 JSON');
    input.loadJSON('{"v":1}');
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:k'}], '坏数据什么都不做');
    input.loadJSON('{"v":9,"over":{"gone":{"key":["key:x"]},"jump":{"key":["key:f11","key:j"],"pad":["pad:north"],"weird":1}}}');
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:j'}], '删掉的动作、保留键跳过；版本新也认能认的');
    t.same(input.bindsFor('jump', 'pad'), [{input: 'pad:north'}]);
    input.loadJSON('{"v":1,"over":{"cancel":{"pad":["pad:west"],"key":["key:escape"]}}}');
    t.same(input.bindsFor('cancel', 'key'), [{input: 'key:escape'}], '作者默认里本来就有的保留键可以');
    input.loadJSON('');
    t.equal(input.exportJSON(), '{"v":1,"over":{}}', '空字符串 = 恢复全部默认');

    input.rebind('jump', 'key', 'key:k');
    tick();
    down('KeyK');
    tick();
    t.ok(input.is('jump', 'pressed'), '改完马上生效');
    t.end();
});

test('内置自动保存：默认开；作品设了自己保存就不碰存储；换作品清掉 key', async t => {
    const {vm, input, store} = await setup();
    input.setAutosaveKey('gandi.input:1');
    input.rebind('jump', 'key', 'key:k');
    t.equal(store.get('gandi.input:1'), '{"v":1,"over":{"jump":{"key":["key:k"]}}}');
    input.resetAll();
    store.set('gandi.input:1', '{"v":1,"over":{"jump":{"key":["key:u"]}}}');
    input.setAutosaveKey('gandi.input:1');
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:u'}], '设 key 时读回上次存的');

    await vm.loadProject(JSON.stringify(project({input: Object.assign(input.getConfig(), {selfSave: true})})));
    t.equal(input._storageKey, null, '换作品清掉 key');
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:space'}], '换作品清掉玩家改过的');
    store.set('gandi.input:2', '{"v":1,"over":{"jump":{"key":["key:u"]}}}');
    input.setAutosaveKey('gandi.input:2');
    t.same(input.bindsFor('jump', 'key'), [{input: 'key:space'}], '自己保存：不读');
    input.rebind('jump', 'key', 'key:k');
    t.equal(store.get('gandi.input:2'), '{"v":1,"over":{"jump":{"key":["key:u"]}}}', '自己保存：不写');
    t.end();
});

test('手柄：按钮、摇杆死区、当前设备、按键名称随品牌变', async t => {
    const {vm, input, tick, setPad, down} = await setup();
    const devices = [];
    vm.runtime.on('GANDI_INPUT_DEVICE', d => devices.push(d));
    setPad(pad({south: 1}));
    tick();
    t.ok(input.is('jump', 'pressed'));
    t.ok(input.isDevice('pad'));
    t.equal(input.keyName('jump', 'zh'), 'A');
    setPad(pad({}, [0.1, 0, 0, 0]));
    tick();
    t.equal(input.moveInput('x'), 0, '死区内当没推');
    setPad(pad({}, [1, 0, 0, 0]));
    tick();
    t.equal(input.moveInput('x'), 1);
    setPad(pad({}, [0, -1, 0, 0]));
    tick();
    t.equal(input.moveInput('y'), 1, '手柄 y 向下为正，换成向上为正');
    t.equal(input.keyName('up', 'zh'), '十字键↑', '手柄那一列的第一条');
    setPad(pad({}, [0, 0, 0, 0], '054c-0ce6-DualSense Wireless Controller'));
    tick();
    t.equal(input.keyName('jump', 'zh'), '✕');
    down('Space');
    tick();
    t.ok(input.isDevice('key'));
    t.equal(input.keyName('jump', 'zh'), '空格');
    t.equal(input.keyName('up', 'zh'), '↑');
    t.equal(input.keyName('_nope_', 'zh'), '');
    t.same(devices, ['pad', 'key']);
    setPad(null);
    tick();
    t.end();
});

test('改键：手柄按一个键；推摇杆录成那一个方向，要先回中；扳机；选择键取消', async t => {
    const {input, tick, setPad} = await setup();
    let h = input.listen('jump', 'pad');
    tick();
    setPad(pad({north: 1}));
    tick();
    t.equal(h.state, 'done');
    t.same(input.bindsFor('jump', 'pad'), [{input: 'pad:north'}]);
    setPad(pad({}));
    tick();

    setPad(pad({}, [0, 0, 1, 0]));
    tick();
    h = input.listen('right', 'pad');
    tick();
    t.equal(h.state, 'waiting', '开始时正推着的不算');
    setPad(pad({}, [0, 0, 0, 0]));
    tick();
    setPad(pad({}, [0, 0, 0.9, -0.2]));
    tick();
    t.equal(h.state, 'done');
    t.same(input.bindsFor('right', 'pad')[0], {input: 'pad:rightStick.right'}, '录成「右摇杆 →」');
    t.equal(input.labelOf({input: 'pad:rightStick.right'}, 'zh'), '右摇杆 →');
    setPad(pad({}));
    tick();
    h = input.listen('jump', 'pad');
    tick();
    setPad(pad({rt: 1}));
    tick();
    t.same(input.bindsFor('jump', 'pad')[0], {input: 'pad:rt'}, '扳机');
    setPad(pad({}));
    tick();

    h = input.listen('jump', 'pad');
    tick();
    setPad(pad({select: 1}));
    tick();
    t.equal(h.state, 'cancelled');
    t.equal(input.listen('jump', 'touch').state, 'cancelled', '触屏不能录');
    t.end();
});

test('触屏：按钮和摇杆报值；手指一碰切到触屏；设置页开着时动作当没按', async t => {
    const {vm, input, tick, down} = await setup();
    const devices = [];
    vm.runtime.on('GANDI_INPUT_DEVICE', d => devices.push(d));
    input.setInitialDevice('touch');
    t.ok(input.isDevice('touch'));
    t.same(devices, [], '一开始就知道的设备不发事件');
    input.setTouch('jump', 1);
    tick();
    t.ok(input.is('jump', 'pressed'), '触屏按钮');
    input.setTouch('jump', 0);
    input.setTouch('stick', {x: 0, y: 1});
    tick();
    t.equal(input.moveInput('y'), 1, '触屏摇杆绑着上下左右四个方向');
    t.ok(input.is('up', 'pressed'));
    input.setTouch('stick', {x: 0, y: 0});
    down('KeyD');
    tick();
    t.ok(input.isDevice('key'));
    input.noteTouch();
    tick();
    t.ok(input.isDevice('touch'));
    t.same(devices, ['key', 'touch']);

    input.setSuspended(true);
    tick();
    t.equal(input.moveInput('x'), 0, '设置页开着：按着的 D 也当没按');
    const h = input.listen('jump', 'key');
    tick();
    down('KeyK');
    tick();
    t.equal(h.state, 'done', '设置页里照样能录键');
    input.setSuspended(false);
    tick();
    t.equal(input.moveInput('x'), 0, '关掉后要重新按才算');
    t.end();
});

test('存档：没改过不写；改过整份写进 gandi.input，读回来一样', async t => {
    const {vm, input} = await setup();
    t.notOk(JSON.parse(vm.toJSON()).gandi.input, '没改过不写');
    const cfg = input.getConfig();
    cfg.actions.push({id: 'dash', name: '冲刺', type: 'button', future: 1});
    cfg.binds.push({action: 'dash', group: 'main', input: 'key:shift'});
    input.setConfig(cfg);
    const saved = JSON.parse(vm.toJSON()).gandi.input;
    t.equal(saved.actions.find(a => a.id === 'dash').future, 1, '不认识的键原样带着走');
    const vm2 = makeTestVM();
    await vm2.loadProject(vm.toJSON());
    t.same(vm2.runtime.input.config, input.config);
    t.ok(vm2.runtime.input.actionOf('冲刺'), '按名字也认');
    t.end();
});

// ------------------------------------------------------------------ 积木

const hatScript = (id, opcode, fields, then) => Object.assign({
    [id]: {opcode, next: `${id}_n`, parent: null, inputs: {}, fields, shadow: false, topLevel: true, x: 0, y: 0}
}, then(`${id}_n`, id));

const changeVar = (id, parent) => ({
    [id]: {opcode: 'data_changevariableby', next: null, parent, inputs: {VALUE: [1, [4, '1']]},
        fields: {VARIABLE: ['计数', 'v1']}, shadow: false, topLevel: false}
});

const runBlocksProject = async compiled => {
    const blocks = Object.assign(
        hatScript('h1', 'gandiInput_whenAction', {ACTION: ['jump', null], EVENT: ['press', null]}, changeVar),
        hatScript('h2', 'gandiInput_whenAction', {ACTION: ['_any_', null], EVENT: ['release', null]}, (id, parent) => ({
            [id]: {opcode: 'data_changevariableby', next: null, parent, inputs: {VALUE: [1, [4, '10']]},
                fields: {VARIABLE: ['计数', 'v1']}, shadow: false, topLevel: false}
        }))
    );
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(JSON.stringify(project({blocks, variables: {v1: ['计数', 0]}})));
    t0(vm);
    return vm;
};
const t0 = vm => {
    vm.runtime.input.now = () => 0;
};

for (const compiled of [false, true]) {
    test(`积木：当动作按下 / 任意动作松开（${compiled ? '编译器' : '解释器'}）`, async t => {
        const vm = await runBlocksProject(compiled);
        t.ok(vm.runtime.input.active, '装了扩展就开始工作');
        const v = () => vm.runtime.getTargetForStage().variables.v1.value;
        vm.start();
        vm.postIOData('keyboard', {code: 'Space', key: ' ', isDown: true});
        vm.runtime._step();
        vm.runtime._step();
        t.equal(v(), 1);
        vm.postIOData('keyboard', {code: 'KeyP', key: 'p', isDown: true});
        vm.runtime._step();
        vm.runtime._step();
        t.equal(v(), 1, '别的动作不触发');
        vm.postIOData('keyboard', {code: 'Space', key: ' ', isDown: false});
        vm.runtime._step();
        vm.runtime._step();
        t.equal(v(), 11, '任意动作松开');
        vm.stop();
        t.end();
    });
}

const Ext = require('../../src/extensions/gandi_input');

const infoOf = (vm, opcode) => vm.runtime._blockInfo.find(c => c.id === 'gandiInput').blocks
    .map(b => b.info).find(i => i && i.opcode === opcode);

test('积木栏：顶上三块（老方向积木藏起来），其余五组折起，存档一组在最后；opcode 清单', async t => {
    const vm = makeTestVM();
    await vm.extensionManager.loadExtensionURL('gandiInput');
    const ext = vm.runtime._blockInfo.find(c => c.id === 'gandiInput');
    const items = ext.blocks.map(b => (typeof b.info === 'string' ? b.info : (b.info.opcode || b.info.func)));
    t.equal(items[0], 'MANAGE');
    const groups = items.filter(x => x.startsWith('---'));
    t.equal(groups.length, 5);
    t.ok(groups.every(x => x.endsWith('|fold-closed')), '五组都默认折起');
    t.same(items.slice(1, items.indexOf(groups[0])), ['whenAction', 'actionIs', 'moveInput', 'vector']);
    t.ok(infoOf(vm, 'vector').hideFromPalette, '老「方向」积木不在积木栏');
    t.same(items.slice(items.indexOf(groups[0]) + 1, items.indexOf(groups[1])),
        ['axis', 'value', 'heldTime', 'consume', 'keyName', 'deviceIs', 'whenDeviceChanged'], '「更多」一组');
    // 中文文案：用一个只给默认（中文）的 formatMessage 起一份
    const zh = new Ext({getFormatMessage: () => m => m.default, input: vm.runtime.input}).getInfo().blocks;
    const zhText = op => zh.find(x => x.opcode === op).text;
    t.equal(zhText('actionIs'), '[ACTION] [STATE]?', '中文去掉「动作」前缀，读起来是「跳跃 刚按下?」');
    t.equal(zhText('whenAction'), '当 [ACTION] 被 [EVENT]');
    t.equal(zhText('value'), '[ACTION] 的力度');
    t.equal(zhText('moveInput'), '移动输入 [AXIS]');
    t.equal(zhText('axis'), '输入轴 从 [NEG] 到 [POS]');
    t.same(items.slice(items.indexOf(groups[4]) + 1), ['whenBindingsChanged', 'bindingsJSON', 'loadBindings'], '存档三块在最后');
    t.equal(items.filter(x => x !== 'MANAGE' && !x.startsWith('---')).length, 25);
    t.end();
});

test('积木定义：没有配置也能出；默认值取配置里真有的', async t => {
    const vm = makeTestVM();
    // 播放器、老作品：配置还没装好或是空的
    vm.runtime.input.config = undefined;
    const bare = new Ext(vm.runtime);
    const info = bare.getInfo();
    const of = op => info.blocks.find(b => b.opcode === op);
    t.equal(of('vector').arguments.ACTION.defaultValue, '', '没有配置照样出积木');
    t.equal(of('whenAction').arguments.ACTION.defaultValue, '_any_', '帽子没有动作时默认任意动作');
    t.equal(of('enableGroup').arguments.GROUP.defaultValue, '');

    const vm2 = makeTestVM();
    await vm2.loadProject(JSON.stringify(project({input: {
        actions: [{id: 'fire', name: '开火', type: 'button'}, {id: 'aim', name: '瞄准', type: 'vector'}, {id: 'gas', name: '油门', type: 'value'}],
        groups: [{id: 'play', name: '游戏', priority: 0, on: true}, {id: 'menu', name: '菜单', priority: 10, on: false}],
        binds: []
    }})));
    await vm2.extensionManager.loadExtensionURL('gandiInput');
    t.equal(infoOf(vm2, 'whenAction').arguments.ACTION.defaultValue, 'fire', '没有「跳跃」时取第一个动作');
    t.equal(infoOf(vm2, 'vector').arguments.ACTION.defaultValue, 'aim', '老方向积木的下拉是迁移留下的别名');
    t.equal(infoOf(vm2, 'vector').arguments.ACTION.menu, 'vectors');
    t.equal(infoOf(vm2, 'axis').arguments.NEG.defaultValue, 'fire', '没有「左」「右」时取第一个动作');
    t.equal(infoOf(vm2, 'enableGroup').arguments.GROUP.defaultValue, 'menu');
    t.equal(infoOf(vm2, 'rumble').arguments.STRENGTH.defaultValue, 50, '振动强度是百分比');
    t.equal(infoOf(vm2, 'listen').arguments.SECS.defaultValue, 10);
    t.end();
});

test('积木菜单：不再展开方向子项；老方向积木的下拉只有别名；空的时候给（无）；改了配置积木栏跟着刷新', async t => {
    const {vm, input} = await setup();
    const ext = new Ext(vm.runtime);
    t.same(ext.vectorMenu().map(x => x.value), [''], '新作品没有方向动作');
    t.same(ext.actionMenu().map(x => x.value), ['up', 'down', 'left', 'right', 'jump', 'confirm', 'cancel', 'pause']);
    t.same(ext.actionAnyMenu().map(x => x.value).slice(0, 2), ['_any_', 'up'], '不再展开方向子项');
    let refreshed = 0;
    const was = vm.runtime.requestToolboxExtensionsUpdate;
    vm.runtime.requestToolboxExtensionsUpdate = () => {
        refreshed++;
    };
    const cfg = input.getConfig();
    cfg.actions = cfg.actions.filter(a => a.id !== 'pause');
    input.setConfig(cfg);
    t.equal(refreshed, 1, '改配置要刷新积木栏');
    vm.runtime.requestToolboxExtensionsUpdate = was;
    t.notOk(ext.actionMenu().some(x => x.value === 'pause'));
    const keep = input.config;
    input.config = null;
    t.same(ext.actionMenu().map(x => x.value), [''], '配置没了也不抛');
    t.same(ext.groupMenu().map(x => x.value), ['']);
    t.same(ext.actionAnyMenu().map(x => x.value), ['_any_']);
    input.config = keep;
    t.end();
});

test('积木：力度、移动输入、输入轴；标记为已处理；振动百分比；空的动作什么都不做', async t => {
    const {vm, input, tick, down} = await setup();
    const ext = new Ext(vm.runtime);
    down('KeyD');
    down('Space');
    tick();
    t.equal(ext.value({ACTION: 'right'}), 1, '力度');
    t.equal(ext.value({ACTION: 'jump'}), 1, '按住是 1');
    t.equal(ext.value({ACTION: 'up'}), 0);
    t.equal(ext.value({ACTION: ''}), 0, '空的动作是 0');
    t.equal(ext.moveInput({AXIS: 'x'}), 1);
    t.equal(ext.moveInput({AXIS: 'y'}), 0);
    t.equal(ext.axis({NEG: 'left', POS: 'right'}), 1);
    t.ok(ext.actionIs({ACTION: 'jump', STATE: 'pressed'}));
    ext.consume({ACTION: 'jump'});
    t.notOk(ext.actionIs({ACTION: 'jump', STATE: 'pressed'}), '标记为已处理后不再算刚按下');
    tick();
    t.notOk(ext.actionIs({ACTION: 'jump', STATE: 'pressed'}), '下一帧也不算');
    t.ok(ext.actionIs({ACTION: 'jump', STATE: 'held'}), '按住照算');
    ext.consume({ACTION: ''});
    t.equal(ext.vector({ACTION: '', AXIS: 'x'}), 0);
    let got = null;
    const Gamepad = require('../../src/io/gamepad');
    const real = Gamepad.rumble;
    Gamepad.rumble = (pads, strength, secs) => {
        got = [strength, secs];
    };
    ext.rumble({STRENGTH: 50, SECS: 0.2});
    t.same(got, [0.5, 0.2], '强度按百分比换成 0 到 1');
    ext.rumble({STRENGTH: 300, SECS: 1});
    t.same(got, [1, 1], '超过 100 按 100');
    Gamepad.rumble = real;
    t.equal(input.active, true);
    t.end();
});

test('模拟按住：点绿旗、停止都松开', async t => {
    const {vm, input, tick} = await setup();
    input.simulateHold('jump', true);
    tick();
    t.ok(input.is('jump', 'held'));
    vm.runtime.emit('PROJECT_START');
    tick();
    t.notOk(input.is('jump', 'held'), '绿旗松开');
    input.simulateHold('jump', true);
    tick();
    t.ok(input.is('jump', 'held'));
    vm.runtime.emit('PROJECT_STOP_ALL');
    tick();
    t.notOk(input.is('jump', 'held'), '停止松开');
    t.end();
});

for (const compiled of [false, true]) {
    test(`积木：等待改键，限时到了脚本接着走、键位不变（${compiled ? '编译器' : '解释器'}）`, async t => {
        const blocks = hatScript('h1', 'event_whenflagclicked', {}, (id, parent) => ({
            [id]: {opcode: 'gandiInput_listen', next: `${id}_n`, parent, inputs: {
                ACTION: [1, `${id}_a`], DEVICE: [1, `${id}_d`], SECS: [1, [4, '1']]
            }, fields: {}, shadow: false, topLevel: false},
            [`${id}_a`]: {opcode: 'gandiInput_menu_actions', next: null, parent: id, inputs: {},
                fields: {actions: ['jump', null]}, shadow: true, topLevel: false},
            [`${id}_d`]: {opcode: 'gandiInput_menu_listenDevices', next: null, parent: id, inputs: {},
                fields: {listenDevices: ['key', null]}, shadow: true, topLevel: false},
            [`${id}_n`]: {opcode: 'data_changevariableby', next: null, parent: id, inputs: {VALUE: [1, [4, '1']]},
                fields: {VARIABLE: ['计数', 'v1']}, shadow: false, topLevel: false}
        }));
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: compiled});
        await vm.loadProject(JSON.stringify(project({blocks, variables: {v1: ['计数', 0]}})));
        let now = 0;
        vm.runtime.input.now = () => now;
        const v = () => vm.runtime.getTargetForStage().variables.v1.value;
        vm.greenFlag();
        for (let i = 0; i < 3; i++) vm.runtime._step();
        t.ok(vm.runtime.input.listening(), '在等');
        t.equal(v(), 0);
        now += 1500;
        for (let i = 0; i < 3; i++) vm.runtime._step();
        t.notOk(vm.runtime.input.listening(), '超时取消');
        t.equal(v(), 1, '脚本接着往下走');
        t.same(vm.runtime.input.bindsFor('jump', 'key'), [{input: 'key:space'}], '键位不变');
        t.end();
    });
}

test('启用但还没拖积木：存档带上扩展，读回来仍是启用的；卸掉扩展就停；换作品先停', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    t.equal(vm.runtime.input.active, false);
    vm.extensionManager.loadExtensionIdSync('gandiInput');
    t.equal(vm.runtime.input.active, true);
    const saved = JSON.parse(vm.toJSON());
    t.ok(saved.extensions.includes('gandiInput'), '没有积木也记着扩展');
    const vm2 = makeTestVM();
    await vm2.loadProject(JSON.stringify(saved));
    t.ok(vm2.extensionManager.isExtensionLoaded('gandiInput'), '读回来扩展还在');
    t.equal(vm2.runtime.input.active, true);
    vm2.extensionManager.deleteExtensionById('gandiInput');
    t.equal(vm2.runtime.input.active, false, '卸掉就停');
    vm.runtime.input.active = true;
    await vm.loadProject(JSON.stringify(project()));
    t.equal(vm.runtime.input.active, false, '换成没装扩展的作品就停');
    t.end();
});

// ------------------------------------------------------------------ 帽子一帧一次、老作品迁移

test('帽子：一帧最多一次；按住不连发；摇杆过线那一帧发一次', async t => {
    const {vm, input, tick, down, setPad} = await setup();
    const calls = [];
    vm.runtime.hasScriptsForOpcode = () => true;
    vm.runtime.startInputHats = (op, f, param) => {
        if (param) calls.push(param.gandiInput.map(e => `${e.action}:${e.event}`).join(','));
    };
    down('KeyW');
    down('ArrowUp');
    tick();
    t.same(calls, ['up:press'], 'W 和 ↑ 同时按，「上」只发一次');
    tick();
    tick();
    t.same(calls, ['up:press'], '按住不连发');
    setPad(pad({}, [0.9, 0, 0, 0]));
    tick();
    setPad(pad({}, [1, 0, 0, 0]));
    tick();
    t.same(calls, ['up:press', 'right:press'], '摇杆过线发一次');
    void input;
    t.end();
});

/** 上一版（v1）作品的输入配置：方向动作 move、aim，数值动作 gas，按钮上挂着四键合成。 */
const OLD_CONFIG = {
    v: 1,
    actions: [
        {id: 'move', name: '移动', type: 'vector', deadzone: 0.15},
        {id: 'jump', name: '跳跃', type: 'button'},
        {id: 'aim', name: '瞄准', type: 'vector'},
        {id: 'gas', name: '油门', type: 'value'},
        {id: 'any4', name: '随便', type: 'button'}
    ],
    groups: [{id: 'main', name: '通用', priority: 0, on: true}],
    binds: [
        {action: 'move', group: 'main', up: 'key:w', down: 'key:s', left: 'key:a', right: 'key:d'},
        {action: 'move', group: 'main', up: 'key:up', down: 'key:down', left: 'key:left', right: 'key:right'},
        {action: 'move', group: 'main', input: 'pad:leftStick'},
        {action: 'move', group: 'main', input: 'touch:stick'},
        {action: 'jump', group: 'main', input: 'key:space'},
        {action: 'aim', group: 'main', input: 'pad:rightStick'},
        {action: 'gas', group: 'main', input: 'pad:rt'},
        {action: 'gas', group: 'main', neg: 'key:q', pos: 'key:e'},
        {action: 'any4', group: 'main', up: 'key:i', down: 'key:k'}
    ],
    touch: [{id: 'stick', kind: 'stick', anchor: 'bl', x: 110, y: -110, size: 140}],
    selfSave: false
};

test('迁移：方向动作拆成四个按键动作，数值动作变按键动作，合成绑定拆开；存档写新格式、往返不变', async t => {
    const {vm, input, tick, down, up, setPad} = await setup({input: OLD_CONFIG});
    const cfg = input.config;
    t.equal(cfg.v, 2);
    t.same(cfg.actions.map(a => a.id), ['up', 'down', 'left', 'right', 'jump', 'aim_up', 'aim_down', 'aim_left', 'aim_right', 'gas', 'gas_neg', 'any4']);
    t.same(cfg.actions.slice(0, 4).map(a => a.name), ['上', '下', '左', '右'], '默认的 move 拆成上下左右');
    t.equal(cfg.actions.find(a => a.id === 'aim_up').name, '瞄准·上');
    t.ok(cfg.actions.every(a => !('type' in a) && !('deadzone' in a)));
    const keys = id => cfg.binds.filter(b => b.action === id).map(b => b.input);
    t.same(keys('up'), ['key:w', 'key:up', 'pad:leftStick.up', 'touch:stick.up']);
    t.same(keys('aim_left'), ['pad:rightStick.left']);
    t.same(keys('gas'), ['pad:rt', 'key:e']);
    t.same(keys('gas_neg'), ['key:q']);
    t.same(keys('any4'), ['key:i', 'key:k'], '按钮上的合成绑定拆成两条单键');
    t.same(cfg.aliases.move, {up: 'up', down: 'down', left: 'left', right: 'right'});
    t.same(cfg.aliases.gas, {neg: 'gas_neg', pos: 'gas'});

    down('KeyD');
    tick();
    t.equal(input.moveInput('x'), 1, '迁移后照常走');
    t.equal(input.vector('move', 'x'), 1, '老「方向」积木按四个动作算');
    t.equal(input.vector('move', 'angle'), 90);
    t.ok(input.is('move', 'held'), '老的整体「按住」= 任一方向按住');
    t.ok(input.is('move', 'pressed'));
    t.equal(input.keyName('move', 'zh', 'key'), 'WASD', '老动作的按键名称');
    up('KeyD');
    down('KeyQ');
    tick();
    t.equal(input.strength('gas'), -1, '老数值动作读到的仍是 正 − 负');
    up('KeyQ');
    setPad(pad({rt: 1}));
    tick();
    t.equal(input.strength('gas'), 1);
    setPad(null);
    tick();

    input.loadJSON('{"v":1,"over":{"move":{"key":[{"up":"key:i","down":"key:k","left":"key:j","right":"key:l"}],"pad":["pad:rightStick"]}}}');
    t.same(input.bindsFor('up', 'key'), [{input: 'key:i'}], '玩家老键位存档里的「移动」拆到上下左右');
    t.same(input.bindsFor('right', 'pad'), [{input: 'pad:rightStick.right'}], '整根摇杆拆成方向');
    input.loadJSON('');

    const saved = JSON.parse(vm.toJSON()).gandi.input;
    t.equal(saved.v, 2, '存档写回新格式');
    const vm2 = makeTestVM();
    await vm2.loadProject(vm.toJSON());
    t.same(vm2.runtime.input.config, input.config, '往返不变');
    t.end();
});

for (const compiled of [false, true]) {
    test(`迁移：引用老「移动」的积木照样能跑——当 [移动] 被按下、[移动] 按住?、方向 [移动] 的 x（${compiled ? '编译器' : '解释器'}）`, async t => {
        const blocks = Object.assign(
            hatScript('h1', 'gandiInput_whenAction', {ACTION: ['move', null], EVENT: ['press', null]}, changeVar),
            hatScript('h2', 'gandiInput_whenAction', {ACTION: ['_any_', null], EVENT: ['press', null]}, (id, parent) => ({
                [id]: {opcode: 'data_changevariableby', next: null, parent, inputs: {VALUE: [1, [4, '100']]},
                    fields: {VARIABLE: ['计数', 'v1']}, shadow: false, topLevel: false}
            })),
            hatScript('h3', 'event_whenflagclicked', {}, (id, parent) => ({
                [id]: {opcode: 'control_forever', next: null, parent, inputs: {SUBSTACK: [2, `${id}_if`]}, fields: {}, shadow: false, topLevel: false},
                [`${id}_if`]: {opcode: 'control_if', next: null, parent: id, inputs: {CONDITION: [2, `${id}_c`], SUBSTACK: [2, `${id}_mv`]},
                    fields: {}, shadow: false, topLevel: false},
                [`${id}_c`]: {opcode: 'gandiInput_actionIs', next: null, parent: `${id}_if`, inputs: {ACTION: [1, `${id}_ca`], STATE: [1, `${id}_cs`]},
                    fields: {}, shadow: false, topLevel: false},
                [`${id}_ca`]: {opcode: 'gandiInput_menu_actionsAny', next: null, parent: `${id}_c`, inputs: {}, fields: {actionsAny: ['move', null]}, shadow: true, topLevel: false},
                [`${id}_cs`]: {opcode: 'gandiInput_menu_states', next: null, parent: `${id}_c`, inputs: {}, fields: {states: ['held', null]}, shadow: true, topLevel: false},
                [`${id}_mv`]: {opcode: 'motion_changexby', next: null, parent: `${id}_if`, inputs: {DX: [3, `${id}_v`, [4, '0']]}, fields: {}, shadow: false, topLevel: false},
                [`${id}_v`]: {opcode: 'gandiInput_vector', next: null, parent: `${id}_mv`, inputs: {ACTION: [1, `${id}_va`], AXIS: [1, `${id}_vx`]},
                    fields: {}, shadow: false, topLevel: false},
                [`${id}_va`]: {opcode: 'gandiInput_menu_vectors', next: null, parent: `${id}_v`, inputs: {}, fields: {vectors: ['move', null]}, shadow: true, topLevel: false},
                [`${id}_vx`]: {opcode: 'gandiInput_menu_axes', next: null, parent: `${id}_v`, inputs: {}, fields: {axes: ['x', null]}, shadow: true, topLevel: false}
            }))
        );
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: compiled});
        await vm.loadProject(JSON.stringify(project({blocks, variables: {v1: ['计数', 0]}, input: OLD_CONFIG})));
        t0(vm);
        const v = () => vm.runtime.getTargetForStage().variables.v1.value;
        const sprite = vm.runtime.targets.find(x => !x.isStage);
        vm.greenFlag();
        vm.runtime._step();
        vm.postIOData('keyboard', {code: 'KeyD', key: 'd', isDown: true});
        vm.runtime._step();
        vm.runtime._step();
        t.equal(v(), 101, '按 D：当 [移动] 被按下触发一次，任意动作也只算「右」那一次');
        t.ok(sprite.x > 0, '「如果 [移动] 按住? 那么 x 增加 方向 [移动] 的 x」走起来了');
        vm.postIOData('keyboard', {code: 'KeyW', key: 'w', isDown: true});
        vm.runtime._step();
        vm.runtime._step();
        t.equal(v(), 201, '再按 W：移动已经按住，不再触发；任意动作 +100');
        vm.stop();
        t.end();
    });
}

for (const compiled of [false, true]) {
    test(`积木：移动输入走一个角色；输入轴（${compiled ? '编译器' : '解释器'}）`, async t => {
        const reporter = (id, parent, opcode, inputs, fields) => ({
            [id]: {opcode, next: null, parent, inputs, fields: {}, shadow: false, topLevel: false},
            ...fields
        });
        const blocks = hatScript('h1', 'event_whenflagclicked', {}, (id, parent) => Object.assign({
            [id]: {opcode: 'control_forever', next: null, parent, inputs: {SUBSTACK: [2, `${id}_x`]}, fields: {}, shadow: false, topLevel: false},
            [`${id}_x`]: {opcode: 'motion_changexby', next: `${id}_y`, parent: id, inputs: {DX: [3, `${id}_ax`, [4, '0']]}, fields: {}, shadow: false, topLevel: false},
            [`${id}_y`]: {opcode: 'motion_changeyby', next: null, parent: `${id}_x`, inputs: {DY: [3, `${id}_my`, [4, '0']]}, fields: {}, shadow: false, topLevel: false}
        }, reporter(`${id}_ax`, `${id}_x`, 'gandiInput_axis', {NEG: [1, `${id}_n`], POS: [1, `${id}_p`]}, {
            [`${id}_n`]: {opcode: 'gandiInput_menu_actions', next: null, parent: `${id}_ax`, inputs: {}, fields: {actions: ['left', null]}, shadow: true, topLevel: false},
            [`${id}_p`]: {opcode: 'gandiInput_menu_actions', next: null, parent: `${id}_ax`, inputs: {}, fields: {actions: ['right', null]}, shadow: true, topLevel: false}
        }), reporter(`${id}_my`, `${id}_y`, 'gandiInput_moveInput', {AXIS: [1, `${id}_a`]}, {
            [`${id}_a`]: {opcode: 'gandiInput_menu_moveAxes', next: null, parent: `${id}_my`, inputs: {}, fields: {moveAxes: ['y', null]}, shadow: true, topLevel: false}
        })));
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: compiled});
        await vm.loadProject(JSON.stringify(project({blocks})));
        t0(vm);
        const sprite = vm.runtime.targets.find(x => !x.isStage);
        vm.greenFlag();
        vm.runtime._step();
        vm.postIOData('keyboard', {code: 'KeyW', key: 'w', isDown: true});
        vm.postIOData('keyboard', {code: 'KeyD', key: 'd', isDown: true});
        for (let i = 0; i < 4; i++) vm.runtime._step();
        t.ok(sprite.y > 0, '按 W：移动输入 y 是正的，往上走');
        t.ok(sprite.x > 0, '按 D：输入轴从左到右是 1');
        vm.stop();
        t.end();
    });
}

test('迁移：只有 v1 字段的触屏摇杆布局、玩家改过的整根摇杆也拆开', async t => {
    const {input} = await setup({input: {
        actions: [{id: 'walk', name: '走', type: 'vector'}],
        groups: [{id: 'g', name: 'g', priority: 0, on: true}],
        binds: [{action: 'walk', group: 'g', input: 'touch:pad1'}],
        touch: [{id: 'pad1', kind: 'stick'}]
    }});
    t.same(input.config.actions.map(a => a.id), ['walk_up', 'walk_down', 'walk_left', 'walk_right']);
    t.same(input.config.binds.map(b => b.input), ['touch:pad1.up', 'touch:pad1.down', 'touch:pad1.left', 'touch:pad1.right']);
    input.setTouch('pad1', {x: 1, y: 0});
    input.step();
    t.ok(input.is('walk_right', 'held'));
    t.equal(input.vector('walk', 'x'), 1);
    t.end();
});
