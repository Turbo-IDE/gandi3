// 离屏组（被当造型看着的后台场景）的记账：建 drawable 归组、挪进挪出、组内图层序、销毁、
// 不在主绘制表里所以主画面 / 点选 / 碰撞看不见。不需要 GL：只用到 RenderWebGL 里管表的那几个方法。
const tap = require('tap');

global.window = global.window || {};
global.document = global.document || {createElement: () => ({getContext: () => {}})};
global.performance = global.performance || {now: () => Date.now()};

const RenderWebGL = require('../../src/RenderWebGL.js');
const Drawable = require('../../src/Drawable.js');
const LayerManager = require('../../src/LayerManager.js');
const RenderConstants = require('../../src/RenderConstants.js');

/**
 * 只有表、没有 GL 的渲染器。
 * @returns {RenderWebGL} 渲染器
 */
const makeRenderer = () => {
    const r = Object.create(RenderWebGL.prototype);
    r._allDrawables = [];
    r._drawList = [];
    r._drawOrderIndex = [];
    r._skinHolds = new Map();
    r._offstage = new Map();
    r._createOffstage = null;
    r._sceneSkins = new Set();
    r._nextDrawableId = RenderConstants.ID_NONE + 1;
    r._groupOrdering = [];
    r._layerGroups = {};
    r.layerManager = new LayerManager(r);
    r.tilemap = {picking: false, _drawableDestroyed: () => {}};
    r.dirty = false;
    r.setLayerGroupOrdering(['background', 'video', 'pen', 'sprite']);
    return r;
};

tap.test('建 drawable：开着目标组时进离屏组，不进主绘制表', t => {
    const r = makeRenderer();
    const onstage = r.createDrawable('sprite');
    r.createOffstageGroup('B');
    r.setDrawableTargetGroup('B');
    const stageB = r.createDrawable('background');
    const spriteB1 = r.createDrawable('sprite');
    const spriteB2 = r.createDrawable('sprite');
    r.setDrawableTargetGroup(null);
    const onstage2 = r.createDrawable('sprite');

    t.same(r._drawList, [onstage, onstage2], '主绘制表里只有前台的');
    t.same(r._offstage.get('B').list, [stageB, spriteB1, spriteB2], '离屏组按建的次序，背景在最下面');
    t.equal(r.offstageKeyOf(spriteB1), 'B');
    t.equal(r.offstageKeyOf(onstage), null);
    t.equal(r.getDrawableOrder(spriteB2), 2, '组内的下标');
    t.equal(r.getDrawableOrderInGroup(spriteB2, 'sprite'), 1, '角色层里排第二');
    t.equal(r._layerGroups.sprite.drawListOffset, 0, '主绘制表的组偏移没被离屏组动过');
    t.end();
});

tap.test('组内改图层序：和原版一样夹在层组范围里', t => {
    const r = makeRenderer();
    r.createOffstageGroup('B');
    r.setDrawableTargetGroup('B');
    const stage = r.createDrawable('background');
    const a = r.createDrawable('sprite');
    const b = r.createDrawable('sprite');
    const c = r.createDrawable('sprite');
    r.setDrawableTargetGroup(null);
    const list = () => r._offstage.get('B').list.slice();

    r.setDrawableOrder(a, Infinity, 'sprite');
    t.same(list(), [stage, b, c, a], '移到最前');
    r.setDrawableOrder(a, -Infinity, 'sprite');
    t.same(list(), [stage, a, b, c], '移到最后：仍在舞台上面');
    r.setDrawableOrder(a, 1, 'sprite', true);
    t.same(list(), [stage, b, a, c], '前移一层');
    t.equal(r.setDrawableOrder(stage, Infinity, 'sprite'), null, '不在这个层组里就不动');
    t.end();
});

tap.test('挪进挪出：组偏移跟着改，回到主绘制表的组尾', t => {
    const r = makeRenderer();
    const bg = r.createDrawable('background');
    const s1 = r.createDrawable('sprite');
    const s2 = r.createDrawable('sprite');
    r.createOffstageGroup('B');
    r.moveDrawableOffstage(bg, 'B');
    r.moveDrawableOffstage(s1, 'B');
    t.same(r._drawList, [s2]);
    t.equal(r._layerGroups.sprite.drawListOffset, 0, '背景挪走以后角色层从 0 开始');
    t.same(r._offstage.get('B').list, [bg, s1]);

    r.moveDrawableOnstage(bg);
    r.moveDrawableOnstage(s1);
    t.same(r._drawList, [bg, s2, s1], '背景回到背景层，角色回到角色层的最上面');
    t.equal(r._layerGroups.sprite.drawListOffset, 1);
    t.equal(r.offstageKeyOf(s1), null);
    t.end();
});

tap.test('销毁离屏的 drawable：从组里删，不碰主绘制表；收掉组把剩下的放回去', t => {
    const r = makeRenderer();
    const keep = r.createDrawable('sprite');
    r.createOffstageGroup('B');
    r.setDrawableTargetGroup('B');
    const gone = r.createDrawable('sprite');
    const left = r.createDrawable('sprite');
    r.setDrawableTargetGroup(null);
    r.destroyDrawable(gone, 'sprite');
    t.same(r._offstage.get('B').list, [left]);
    t.same(r._drawList, [keep]);
    t.notOk(r._allDrawables[gone], '真的销毁了');

    r.destroyOffstageGroup('B');
    t.notOk(r._offstage.has('B'));
    t.same(r._drawList, [keep, left], '组里剩下的（扩展的画布这类）回到主绘制表');
    t.end();
});

tap.test('图层管理器的文件夹：挪进离屏组时从文件夹里摘掉', t => {
    const r = makeRenderer();
    const s = r.createDrawable('sprite');
    r.layerManager.rootFolder.add(s);
    t.equal(r._allDrawables[s]._layerFolder, r.layerManager.rootFolder);
    r.createOffstageGroup('B');
    r.moveDrawableOffstage(s, 'B');
    t.equal(r._allDrawables[s]._layerFolder, null);
    t.end();
});

tap.test('目标组不存在时照常进主绘制表', t => {
    const r = makeRenderer();
    r.setDrawableTargetGroup('nope');
    const s = r.createDrawable('sprite');
    t.same(r._drawList, [s]);
    t.type(r._allDrawables[s], Drawable);
    t.end();
});
