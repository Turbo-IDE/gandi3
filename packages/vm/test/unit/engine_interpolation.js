const test = require('tap').test;
const Runtime = require('../../src/engine/runtime');
const Sprite = require('../../src/sprites/sprite');
const RenderedTarget = require('../../src/sprites/rendered-target');
const interpolate = require('../../src/engine/tw-interpolate');

/* 够用的假渲染器：补帧只问它几件事。 */
const fakeRenderer = () => {
    const calls = {position: [], dirScale: [], effects: []};
    const drawable = {
        getAABB: () => ({width: 40, height: 40})
    };
    return {
        calls,
        _allDrawables: {0: drawable},
        updateDrawablePosition: (id, xy) => calls.position.push([xy[0], xy[1]]),
        updateDrawableDirectionScale: (id, dir, scale) => calls.dirScale.push([dir, scale[0], scale[1]]),
        updateDrawableEffect: (id, name, value) => calls.effects.push([name, value]),
        updateDrawableSkinId: () => {},
        updateDrawableVisible: () => {},
        updateDrawableEffects: () => {},
        getCurrentSkinSize: () => [40, 40],
        getSkinSize: () => [40, 40],
        getFencedPositionOfDrawable: (id, xy) => xy,
        destroyDrawable: () => {},
        createDrawable: () => 0
    };
};

const makeTarget = (name = '角色1') => {
    const runtime = new Runtime();
    const renderer = fakeRenderer();
    runtime.renderer = renderer;
    const sprite = new Sprite(null, runtime);
    sprite.name = name;
    const target = new RenderedTarget(sprite, runtime);
    target.renderer = renderer;
    target.drawableID = 0;
    target.visible = true;
    runtime.targets.push(target);
    return {runtime, renderer, target};
};

/**
 * 走一步：拍快照 → 脚本改状态 → 半帧处重画。
 *
 * 改状态那一下角色自己也会推一次位置给渲染器，所以重画之前把日志清掉 —— 留下的
 * 就只有补帧自己做的事。
 */
const halfFrame = (runtime, renderer, mutate) => {
    interpolate.setupInitialState(runtime);
    mutate();
    renderer.calls.position.length = 0;
    renderer.calls.dirScale.length = 0;
    renderer.calls.effects.length = 0;
    interpolate.interpolate(runtime, 0.5);
};

test('默认是自动：小位移补，大位移当成瞬移', t => {
    const {runtime, renderer, target} = makeTarget();
    target.setXY(0, 0);

    halfFrame(runtime, renderer, () => target.setXY(20, 0));
    t.same(renderer.calls.position.pop(), [10, 0], '20 格的一半是 10');

    renderer.calls.position.length = 0;
    halfFrame(runtime, renderer, () => target.setXY(1000, 0));
    t.equal(renderer.calls.position.length, 0, '1000 格是瞬移，不补');
    t.end();
});

test('模式 on：再大的位移也补', t => {
    const {runtime, renderer, target} = makeTarget();
    target.interpolationMode = 'on';
    target.setXY(0, 0);

    halfFrame(runtime, renderer, () => target.setXY(1000, 0));
    t.same(renderer.calls.position.pop(), [500, 0], '作者说了一直补，那个容差就不该再拦');
    t.end();
});

test('模式 off：连快照都不建', t => {
    const {runtime, renderer, target} = makeTarget();
    target.interpolationMode = 'off';
    target.setXY(0, 0);

    halfFrame(runtime, renderer, () => target.setXY(20, 0));
    t.equal(target.interpolationData, null);
    t.equal(renderer.calls.position.length, 0);
    t.end();
});

test('容差可以自己定', t => {
    const {runtime, renderer, target} = makeTarget();
    target.interpolationTolerance = 0;
    target.setXY(0, 0);

    halfFrame(runtime, renderer, () => target.setXY(5000, 0));
    t.same(renderer.calls.position.pop(), [2500, 0], '容差 0 = 再大的位移也补');
    t.end();
});

test('特效：亮度也补，不再只有虚像', t => {
    const {runtime, renderer, target} = makeTarget();

    halfFrame(runtime, renderer, () => {
        target.setEffect('ghost', 10);
        target.setEffect('brightness', 20);
    });
    const seen = {};
    for (const [name, value] of renderer.calls.effects) {
        seen[name] = value;
    }
    t.equal(seen.ghost, 5, '虚像 0 → 10 的一半');
    t.equal(seen.brightness, 10, '亮度 0 → 20 的一半');
    t.end();
});

test('特效：变化太大当成瞬变', t => {
    const {runtime, renderer, target} = makeTarget();
    target.setEffect('color', 199);

    // 199 → 0 是作者自己把颜色拨回去，不该扫过整个色环
    halfFrame(runtime, renderer, () => target.setEffect('color', 0));
    t.notOk(renderer.calls.effects.some(([name]) => name === 'color'), '199 → 0 不补');

    renderer.calls.effects.length = 0;
    target.setEffect('color', 195);
    halfFrame(runtime, renderer, () => target.setEffect('color', 205));
    const color = renderer.calls.effects.find(([name]) => name === 'color');
    t.ok(color, '195 → 205 要补 —— VM 里的颜色值不回绕，线性插值就是对的');
    t.equal(color[1], 200);
    t.end();
});

test('本帧不插值：起点对齐到当前', t => {
    const {runtime, renderer, target} = makeTarget();
    target.setXY(0, 0);

    interpolate.setupInitialState(runtime);
    target.setXY(20, 0);
    target.snapInterpolation('position');
    renderer.calls.position.length = 0;
    interpolate.interpolate(runtime, 0.5);
    t.equal(renderer.calls.position.length, 0, '起点等于终点就没东西可补');

    // 只对齐位置，别的照常补
    renderer.calls.effects.length = 0;
    interpolate.setupInitialState(runtime);
    target.setXY(40, 0);
    target.setEffect('ghost', 10);
    target.snapInterpolation('position');
    renderer.calls.position.length = 0;
    renderer.calls.effects.length = 0;
    interpolate.interpolate(runtime, 0.5);
    t.equal(renderer.calls.position.length, 0, '位置不补');
    t.ok(renderer.calls.effects.some(([name, value]) => name === 'ghost' && value === 5), '虚像照补');
    t.end();
});

test('配置：角色自己的压过文件夹，多层取最近的一层', t => {
    const runtime = new Runtime();
    // 文件夹是角色的 folder 字段（路径用 / 分隔），名字是纯名字
    const make = (name, folder = '') => {
        const sprite = new Sprite(null, runtime);
        sprite.name = name;
        sprite.folder = folder;
        const target = new RenderedTarget(sprite, runtime);
        runtime.targets.push(target);
        return target;
    };
    const loose = make('玩家');
    const inUI = make('血条', 'UI');
    const deep = make('按钮', 'UI/面板');
    const own = make('子弹', 'UI');
    own.interpolationSetting = 'on';

    runtime.interpolationFolders = {'UI': 'off', 'UI/面板': 'auto'};
    runtime.applyInterpolationConfig();

    t.equal(loose.interpolationMode, 'auto', '不在文件夹里的不受影响');
    t.equal(inUI.interpolationMode, 'off', '跟着它的文件夹');
    t.equal(deep.interpolationMode, 'auto', '多层取最近的一层，不是最外层');
    t.equal(own.interpolationMode, 'on', '角色自己说过的压过文件夹');
    t.end();
});

test('配置：绿旗把积木改过的值拨回去', t => {
    const runtime = new Runtime();
    const sprite = new Sprite(null, runtime);
    sprite.name = '血条';
    sprite.folder = 'UI';
    const target = new RenderedTarget(sprite, runtime);
    runtime.targets.push(target);
    runtime.interpolationFolders = {'UI': 'off'};
    runtime.applyInterpolationConfig();
    t.equal(target.interpolationMode, 'off');

    // 积木在运行期改成一直补
    target.interpolationMode = 'on';
    runtime.applyInterpolationConfig();
    t.equal(target.interpolationMode, 'off', '配置是作品的初始状态，每次运行从同一处开始');
    t.end();
});

test('克隆体继承本体当时的设置，之后各改各的', t => {
    const {runtime, target} = makeTarget();
    // 克隆会把全部属性推给渲染器，那一趟要读造型
    target.sprite.costumes_ = [{name: '造型1', skinId: 0, rotationCenterX: 20, rotationCenterY: 20, bitmapResolution: 1}];
    target.interpolationMode = 'on';
    target.interpolationTolerance = 7;

    const clone = target.makeClone();
    t.ok(clone, '克隆出来了');
    t.equal(clone.interpolationMode, 'on');
    t.equal(clone.interpolationTolerance, 7);

    clone.interpolationMode = 'off';
    t.equal(target.interpolationMode, 'on', '改克隆体不影响本体');
    runtime.dispose();
    t.end();
});

test('休眠场景：上一帧留下的快照要清掉', t => {
    const {runtime, target} = makeTarget();
    target.setXY(0, 0);
    interpolate.setupInitialState(runtime);
    t.ok(target.interpolationData, '先有一份');

    // 场景睡了：drawable 没了
    target.renderer = null;
    target.drawableID = null;
    interpolate.setupInitialState(runtime);
    t.equal(target.interpolationData, null, '清掉了，不然后台改位置会去 getAABB 一个 undefined');

    target.x = 60;
    t.doesNotThrow(() => interpolate.interpolate(runtime, 0.5));
    t.end();
});

test('瞬间面向 / 瞬间改大小 / 瞬间改特效：做完就对齐快照', t => {
    const {runtime, renderer, target} = makeTarget();
    const rt = runtime;
    const util = {target};

    // 方向
    target.setDirection(90);
    interpolate.setupInitialState(rt);
    rt._primitives.interpolation_pointindirection({DIRECTION: 200}, util);
    renderer.calls.dirScale.length = 0;
    interpolate.interpolate(rt, 0.5);
    t.equal(target.direction, -160, '真的转过去了');
    t.equal(renderer.calls.dirScale.length, 0, '这一帧不补这次转向');

    // 大小
    target.setSize(100);
    interpolate.setupInitialState(rt);
    rt._primitives.interpolation_setsize({SIZE: 140}, util);
    renderer.calls.dirScale.length = 0;
    interpolate.interpolate(rt, 0.5);
    t.equal(target.size, 140);
    t.equal(renderer.calls.dirScale.length, 0, '这一帧不补这次变大');

    // 特效
    target.setEffect('ghost', 0);
    interpolate.setupInitialState(rt);
    rt._primitives.interpolation_seteffect({EFFECT: 'GHOST', VALUE: 20}, util);
    renderer.calls.effects.length = 0;
    interpolate.interpolate(rt, 0.5);
    t.equal(target.effects.ghost, 20);
    t.equal(renderer.calls.effects.length, 0, '这一帧不补这次变淡');

    // 夹紧和原版一致
    rt._primitives.interpolation_seteffect({EFFECT: 'GHOST', VALUE: 500}, util);
    t.equal(target.effects.ghost, 100, '虚像夹在 0–100，和原版那块积木一样');
    rt._primitives.interpolation_seteffect({EFFECT: 'BRIGHTNESS', VALUE: -500}, util);
    t.equal(target.effects.brightness, -100);

    t.end();
});
