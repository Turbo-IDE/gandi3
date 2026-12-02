const test = require('tap').test;

// Mock `window` and `document.createElement` for twgl.js.
global.window = {};
global.document = {
    createElement: () => ({getContext: () => {}})
};

const Drawable = require('../../src/Drawable');
const EmptySkin = require('../../src/EmptySkin');
const MockSkin = require('../fixtures/MockSkin');

// 空皮肤：一张造型都没有的角色穿的那一张。这里只验不依赖 GL 的那几条约定。

test('空皮肤没有纹理、尺寸为零', t => {
    const skin = new EmptySkin(7, {});
    t.equal(skin.id, 7);
    t.equal(skin.isEmpty, true);
    t.same(skin.size, [0, 0]);
    t.equal(skin.getTexture([100, 100]), null);
    t.equal(skin.getCompositePasses([100, 100]), null);
    t.doesNotThrow(() => skin.restoreContext());
    t.doesNotThrow(() => skin.updateSilhouette());
    t.end();
});

test('穿空皮肤的 drawable：包围盒是位置上的一个点，逐点问一律不碰', t => {
    const drawable = new Drawable(1, {});
    drawable.skin = new EmptySkin(7, {});
    drawable.updateProperties({position: [30, -40], direction: 45, scale: [200, 200]});

    // 凸包是空的，getFastBounds 退到 AABB
    drawable.setConvexHullPoints([]);
    t.equal(drawable.needsConvexHullPoints(), true);
    const bounds = drawable.getFastBounds();
    t.equal(Number(bounds.left.toFixed(3)), 30);
    t.equal(Number(bounds.right.toFixed(3)), 30);
    t.equal(Number(bounds.top.toFixed(3)), -40);
    t.equal(Number(bounds.bottom.toFixed(3)), -40);

    t.doesNotThrow(() => drawable.updateCPURenderAttributes());
    t.notOk(drawable.isTouching([30, -40, 0]));
    t.notOk(drawable.isTouching([0, 0, 0]));
    t.end();
});

test('换上真皮肤再换回空皮肤，drawable 都跟得上', t => {
    const drawable = new Drawable(1, {});
    const empty = new EmptySkin(7, {});
    const real = new MockSkin(8);
    real.size = [20, 10];

    drawable.skin = empty;
    t.equal(drawable.getAABB().width, 0);
    drawable.skin = real;
    t.equal(Number(drawable.getAABB().width.toFixed(3)), 20);
    drawable.skin = empty;
    t.equal(drawable.getAABB().width, 0);
    // 共用的空皮肤记着穿它的 drawable，换走以后要摘掉
    drawable.skin = real;
    t.equal(empty._alteredDrawables.size, 0);
    t.end();
});
