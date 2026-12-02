const test = require('tap').test;
const Runtime = require('../../src/engine/runtime');
const {CollisionIndex, FALLBACK} = require('../../src/engine/collision-index');
const {localShapesOf, _resolveHulls} = require('../../src/engine/collision-shapes');

/*
 * `runtime.getCollisionMode(targetId)` —— 装配编辑器碰撞页的那个问句。
 *
 * 它存在的全部理由是「别让页面自己猜」：页面按存档猜的话，会出现页面写着形状、
 * `touching sprite?` 其实在跑像素。所以这里除了逐个理由的用例，还有一个**发散闸门**：
 * 把 rendered-target.js 里那两行路由照抄一遍，逐个用例对照 —— 哪天谁把解析改成两份，
 * 这一条会先红。
 */

/** 伪造一只够 Runtime / CollisionIndex 用的角色。 */
const makeTarget = (id, hull, opts = {}) => {
    const store = hull === null ? null : {
        marks: [''],
        objects: {'': {items: {hull}}}
    };
    const sprite = {name: id, clones: [], costumes: [{name: 'c'}]};
    const t = {
        id, sprite, isOriginal: true,
        currentCostume: 0, drawableID: 0,
        x: 0, y: 0, direction: 90, size: 100, rotationStyle: 'all around',
        visible: true, dragging: false
    };
    if (store) t.extensionStorage = {'gandi3.engine': store};
    else if (opts.emptyStorage) t.extensionStorage = {};
    sprite.clones.push(t);
    return t;
};

/** 一只克隆体：存档是空的，配置得从本体那份读。 */
const cloneOf = (original, id) => {
    const c = Object.assign({}, original, {id, isOriginal: false, extensionStorage: {}, drawableID: 1});
    original.sprite.clones.push(c);
    return c;
};

const withTargets = targets => {
    const runtime = new Runtime();
    runtime.targets = targets;
    return runtime;
};

const GOOD = [
    {source: 'box', width: 20, height: 20},
    {source: 'circle', radius: 8, dx: 30},
    {source: 'polygon', polygon: [[0, 0], [10, 0], [10, 10], [0, 10]]}
];
/** 自交、耳切切不动的一圈点。 */
const TANGLED = [[-10, 1], [10, -16], [3, 8], [12, 0], [19, -19], [-1, 10]];

test('没有碰撞体 → 像素', t => {
    const noStorage = makeTarget('a', null);
    const emptyStorage = makeTarget('b', null, {emptyStorage: true});
    const emptyList = makeTarget('c', []);
    const runtime = withTargets([noStorage, emptyStorage, emptyList]);
    for (const id of ['a', 'b', 'c']) {
        const m = runtime.getCollisionMode(id);
        t.equal(m.mode, 'pixel', `${id}：像素`);
        t.equal(m.reason, 'no-colliders', `${id}：没有碰撞体`);
        t.equal(m.shapes, 0);
        t.same(m.items, [], `${id}：没有可列的行`);
    }
    t.end();
});

test('认不出的角色 id 不抛错', t => {
    const runtime = withTargets([makeTarget('a', GOOD)]);
    t.same(runtime.getCollisionMode('没这只'), {mode: 'pixel', shapes: 0, reason: 'no-colliders', fromObjectCount: 0, fromCostumeCount: 0, items: []});
    t.same(runtime.getCollisionMode(undefined), {mode: 'pixel', shapes: 0, reason: 'no-colliders', fromObjectCount: 0, fromCostumeCount: 0, items: []});
    t.same(runtime.getCollisionMode(null), {mode: 'pixel', shapes: 0, reason: 'no-colliders', fromObjectCount: 0, fromCostumeCount: 0, items: []});
    t.end();
});

test('全是好的 → 形状，逐行对齐', t => {
    const runtime = withTargets([makeTarget('a', GOOD)]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'shape');
    t.equal(m.reason, null);
    t.equal(m.shapes, 3, '三件各出一个形状');
    t.same(m.items, [
        {index: 0, name: null, source: 'box', ok: true, why: null},
        {index: 1, name: null, source: 'circle', ok: true, why: null},
        {index: 2, name: null, source: 'polygon', ok: true, why: null}
    ]);
    t.end();
});

test('按造型轮廓的一件把整只角色拉回像素', t => {
    const hull = [GOOD[0], {source: 'costume'}, GOOD[1]];
    const runtime = withTargets([makeTarget('a', hull)]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'pixel');
    t.equal(m.reason, 'costume-outline');
    t.equal(m.shapes, 0, '退回像素了就一个形状都不算');
    t.equal(m.items.length, 3, '后面那件也要列出来，页面要画整张表');
    t.same(m.items[1], {index: 1, name: null, source: 'costume', ok: false, why: 'costume-outline'});
    t.equal(m.items[2].ok, true, '拦路的后面那件本身是好的，照实说');
    t.end();
});

test('画坏的多边形', t => {
    const two = withTargets([makeTarget('a', [GOOD[0], {source: 'polygon', polygon: [[0, 0], [5, 5]]}])]);
    const m1 = two.getCollisionMode('a');
    t.equal(m1.mode, 'pixel');
    t.equal(m1.reason, 'bad-polygon', '两个点连不成面');
    t.equal(m1.items[1].index, 1);

    const tangled = withTargets([makeTarget('a', [{source: 'polygon', polygon: TANGLED}])]);
    const m2 = tangled.getCollisionMode('a');
    t.equal(m2.mode, 'pixel');
    t.equal(m2.reason, 'bad-polygon', '自交的切不成三角形');
    t.end();
});

test('零面积', t => {
    const runtime = withTargets([makeTarget('a', [{source: 'box', width: 0, height: 20}, GOOD[1]])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'pixel');
    t.equal(m.reason, 'zero-area');
    t.same(m.items[0], {index: 0, name: null, source: 'box', ok: false, why: 'zero-area'});
    t.end();
});

test('关掉的一件不拖累整只角色', t => {
    const hull = [GOOD[0], {source: 'costume', on: false}, GOOD[1]];
    const runtime = withTargets([makeTarget('a', hull)]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'shape', '关掉的那件按作者的意思就是不算数');
    t.equal(m.reason, null);
    t.equal(m.shapes, 2);
    t.same(m.items[1], {index: 1, name: null, source: 'costume', ok: false, why: 'disabled'}, '和坏掉的区分开');
    t.equal(m.items[2].index, 2, '行号不因为跳过而错位');

    const allOff = withTargets([makeTarget('a', [{source: 'box', on: false}])]);
    const off = allOff.getCollisionMode('a');
    t.equal(off.mode, 'pixel', '全关掉就等于没画');
    t.equal(off.reason, 'no-colliders');
    t.equal(off.items[0].why, 'disabled');
    t.end();
});

test('存档里混进了不是对象的一项', t => {
    const runtime = withTargets([makeTarget('a', [null, GOOD[0], 7])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'shape', '运行时是跳过它，不是退回像素');
    t.equal(m.items[0].why, 'malformed');
    t.equal(m.items[2].why, 'malformed');
    t.equal(m.items[1].ok, true);
    t.end();
});

test('克隆体读本体那份存档', t => {
    const original = makeTarget('a', GOOD);
    const clone = cloneOf(original, 'a-clone');
    const runtime = withTargets([original, clone]);
    t.same(runtime.getCollisionMode('a-clone'), runtime.getCollisionMode('a'), '克隆体和本体一个答案');
    t.equal(runtime.getCollisionMode('a-clone').mode, 'shape');
    t.end();
});

test('造型文件夹对不上任何物体', t => {
    const target = makeTarget('a', GOOD);
    target.sprite.costumes = [{name: '别的//造型'}];
    // 存档里只有「车」这个物体，而现在穿的造型在「别的」文件夹下
    target.extensionStorage['gandi3.engine'] = {marks: ['车'], objects: {车: {items: {hull: GOOD}}}};
    const runtime = withTargets([target]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'pixel');
    t.equal(m.reason, 'no-colliders', '这只角色现在这身造型上没有物体');
    t.end();
});

/*
 * 发散闸门。
 *
 * 下面的 routesToShape 是 rendered-target.js `isTouchingSprite` 那两行的逐字抄写
 * （`hasStore` 已经在 `localShapesOf` 的 storeOf 里等价地做过一次，这里靠 index 的
 * FALLBACK 表达）。getCollisionMode 和它必须永远同进同出。
 */
const routesToShape = (target, runtime) => {
    const index = new CollisionIndex(runtime);
    const answer = index.touchingSprite(target, target.sprite);
    return answer !== FALLBACK;
};

test('getCollisionMode 不可能和真正的路由说两样话', t => {
    const CASES = [
        ['没存档', null],
        ['空存档', []],
        ['全好', GOOD],
        ['只有圆', [{source: 'circle', radius: 5}]],
        ['只有胶囊', [{source: 'capsule', width: 40, height: 10, angle: 30}]],
        ['凹多边形', [{source: 'polygon', polygon: [[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]]}]],
        ['混了造型轮廓', [GOOD[0], {source: 'costume'}]],
        ['只有造型轮廓', [{source: 'costume'}]],
        ['两点多边形', [{source: 'polygon', polygon: [[0, 0], [5, 5]]}]],
        ['自交多边形', [{source: 'polygon', polygon: TANGLED}]],
        ['零面积方框', [{source: 'box', width: 0, height: 10}]],
        ['坐标不是数', [{source: 'polygon', polygon: [[0, 0], [10, NaN], [5, 5]]}]],
        ['全关掉', [{source: 'box', on: false}]],
        ['关掉一件坏的', [GOOD[0], {source: 'costume', on: false}]],
        ['关掉一件好的', [{source: 'box', on: false}, GOOD[1]]],
        ['夹了脏数据', [null, GOOD[0]]],
        ['整张表都是脏数据', [null, 'x']]
    ];
    for (const [name, hull] of CASES) {
        const target = makeTarget('t', hull);
        const runtime = withTargets([target]);
        const m = runtime.getCollisionMode('t');
        t.equal(m.mode === 'shape', routesToShape(target, runtime), `${name}：和路由一致`);
        // 形状条数也得是同一份解析出来的，不然页面上的「3 个形状」是另算的
        const real = localShapesOf(target);
        t.equal(m.shapes, real === null ? 0 : real.length, `${name}：形状条数一致`);
        // 克隆体走的是同一条路由，答案必须一样
        const clone = cloneOf(target, 't-clone');
        const rc = withTargets([target, clone]);
        t.equal(rc.getCollisionMode('t-clone').mode, m.mode, `${name}：克隆体一致`);
    }
    t.end();
});

/* --------------------------------------------------------- 两层碰撞体 */

/*
 * 碰撞体有两层，**相加**：物体那一份（一整个造型文件夹共用）＋ 这张造型自己那一份。
 *
 * 组里配的是这一组共有的（整个人的身体框），造型那一层加的是这一帧多出来的（攻击帧
 * 伸出去的拳头）。以前是「造型那层写了就整份顶掉组」，作者得在两种模式之间切；改成
 * 相加之后没有模式可切，要多一块就加一块。
 */

/** 两层存档的角色。costumeNames 是造型全名（含文件夹）。 */
const makeLayered = (id, store, costumeNames, ci) => {
    const sprite = {name: id, clones: [], costumes: costumeNames.map(name => ({name}))};
    const t = {
        id, sprite, isOriginal: true,
        currentCostume: ci || 0, drawableID: 0,
        x: 0, y: 0, direction: 90, size: 100, rotationStyle: 'all around',
        visible: true, dragging: false,
        extensionStorage: {'gandi3.engine': store}
    };
    sprite.clones.push(t);
    return t;
};

const BOX = {source: 'box', width: 20, height: 20};
const CIRCLES = [{source: 'circle', radius: 5}, {source: 'circle', radius: 6, dx: 20}];

const layered = (costumes, objects) => ({
    v: 1,
    marks: ['演员'],
    objects: objects === undefined ? {演员: {items: {hull: [BOX]}}} : objects,
    costumes
});

test('只有物体那层', t => {
    const runtime = withTargets([makeLayered('a', layered(undefined), ['演员//走//03'])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'shape');
    t.equal(m.shapes, 1);
    t.equal(m.fromObjectCount, 1);
    t.equal(m.fromCostumeCount, 0);
    t.end();
});

test('只有造型那层', t => {
    const store = layered({'演员//走//03': {items: {hull: CIRCLES}}}, {});
    const runtime = withTargets([makeLayered('a', store, ['演员//走//03'])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'shape');
    t.equal(m.shapes, 2, '物体那层根本没有这个物体，照样能走形状');
    t.equal(m.fromObjectCount, 0);
    t.equal(m.fromCostumeCount, 2);
    t.end();
});

test('两层都有：加在一起', t => {
    const store = layered({'演员//走//03': {items: {hull: CIRCLES}}});
    const runtime = withTargets([makeLayered('a', store, ['演员//走//03'])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.shapes, 3, '1 + 2，不是覆盖');
    t.equal(m.fromObjectCount, 1);
    t.equal(m.fromCostumeCount, 2);
    t.same(m.items.map(it => it.source), ['box', 'circle', 'circle'], '组里那件排在前面');
    t.end();
});

test('造型那层是空表 = 什么都没加', t => {
    const store = layered({'演员//走//03': {items: {hull: []}}});
    const runtime = withTargets([makeLayered('a', store, ['演员//走//03'])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.mode, 'shape', '空表不再有「这张明确不要」的含义，组里那份照常生效');
    t.equal(m.shapes, 1);
    t.equal(m.fromCostumeCount, 0);

    const nobody = withTargets([makeLayered('b', {v: 1, marks: [], objects: {}}, ['演员//走//03'])]);
    const none = nobody.getCollisionMode('b');
    t.equal(none.mode, 'pixel', '两层都没有才是逐像素');
    t.equal(none.reason, 'no-colliders');
    t.equal(none.fromObjectCount, 0);
    t.equal(none.fromCostumeCount, 0);
    t.end();
});

test('造型那层没有这一行 → 只有组的那份', t => {
    const store = layered({'演员//走//01': {items: {hull: CIRCLES}}});
    const runtime = withTargets([makeLayered('a', store, ['演员//走//03'])]);
    const m = runtime.getCollisionMode('a');
    t.equal(m.shapes, 1);
    t.equal(m.fromCostumeCount, 0, '别的造型加的那几件不算在这一张头上');
    t.end();
});

test('换造型换的是造型那一层，组里那份一直在', t => {
    const store = layered({'演员//走//03': {items: {hull: CIRCLES}}, '演员//走//04': {items: {hull: []}}});
    const target = makeLayered('a', store, ['演员//走//01', '演员//走//03', '演员//走//04']);
    const runtime = withTargets([target]);
    t.match(runtime.getCollisionMode('a'), {mode: 'shape', shapes: 1, fromCostumeCount: 0}, '01：只有组里那份');
    target.currentCostume = 1;
    t.match(runtime.getCollisionMode('a'), {mode: 'shape', shapes: 3, fromObjectCount: 1, fromCostumeCount: 2}, '03：组 + 自己');
    target.currentCostume = 2;
    t.match(runtime.getCollisionMode('a'), {mode: 'shape', shapes: 1, fromCostumeCount: 0}, '04：自己是空表');
    target.currentCostume = 0;
    t.match(runtime.getCollisionMode('a'), {mode: 'shape', shapes: 1, fromCostumeCount: 0}, '切回去');
    t.end();
});

test('克隆体照本体的两层读', t => {
    const store = layered({'演员//走//03': {items: {hull: CIRCLES}}});
    const original = makeLayered('a', store, ['演员//走//03']);
    const clone = cloneOf(original, 'a-clone');
    const runtime = withTargets([original, clone]);
    t.same(runtime.getCollisionMode('a-clone'), runtime.getCollisionMode('a'));
    t.equal(runtime.getCollisionMode('a-clone').shapes, 3);
    t.end();
});

test('造型那层存档坏了就当没加', t => {
    const BROKEN = [
        ['costumes 不是对象', 7],
        ['costumes 是 null', null],
        ['这一行不是对象', {'演员//走//03': 'x'}],
        ['这一行是 null', {'演员//走//03': null}],
        ['没有 items', {'演员//走//03': {}}],
        ['items 不是对象', {'演员//走//03': {items: 3}}],
        ['hull 不是数组', {'演员//走//03': {items: {hull: {}}}}],
        ['写的是别的命名空间', {'演员//走//03': {items: {anchors: []}}}]
    ];
    for (const [name, costumes] of BROKEN) {
        const runtime = withTargets([makeLayered('a', layered(costumes), ['演员//走//03'])]);
        const m = runtime.getCollisionMode('a');
        t.equal(m.shapes, 1, `${name}：只剩组里那份`);
        t.equal(m.fromCostumeCount, 0, `${name}：造型那层不算数`);
    }
    // 造型名是用户起的，别顺着原型链摸到 Object.prototype 上的东西
    const flat = {v: 1, marks: [''], objects: {'': {items: {hull: [BOX]}}}, costumes: {}};
    const proto = withTargets([makeLayered('a', flat, ['constructor'])]);
    t.equal(proto.getCollisionMode('a').fromCostumeCount, 0, 'constructor 这种名字不算「写了」');
    t.end();
});

test('两层相加也一样进发散闸门', t => {
    const CASES = [
        ['两层都好', {'演员//走//03': {items: {hull: CIRCLES}}}, undefined],
        ['造型层空表', {'演员//走//03': {items: {hull: []}}}, undefined],
        ['造型层混了造型轮廓', {'演员//走//03': {items: {hull: [BOX, {source: 'costume'}]}}}, undefined],
        ['造型层画坏了', {'演员//走//03': {items: {hull: [{source: 'polygon', polygon: [[0, 0]]}]}}}, undefined],
        ['造型层全关掉', {'演员//走//03': {items: {hull: [{source: 'box', on: false}]}}}, undefined],
        ['造型层脏数据', {'演员//走//03': {items: {hull: [null, BOX]}}}, undefined],
        ['没写造型层', {}, undefined],
        ['组里那件坏了，造型层也救不回来', {'演员//走//03': {items: {hull: CIRCLES}}},
            {演员: {items: {hull: [{source: 'costume'}]}}}],
        ['两层都没有', {}, {}]
    ];
    for (const [name, costumes, objects] of CASES) {
        const target = makeLayered('t', layered(costumes, objects), ['演员//走//03']);
        const runtime = withTargets([target]);
        const m = runtime.getCollisionMode('t');
        t.equal(m.mode === 'shape', routesToShape(target, runtime), `${name}：和路由一致`);
        const real = localShapesOf(target);
        t.equal(m.shapes, real === null ? 0 : real.length, `${name}：形状条数一致`);
        // 两层各出了几件也得出自同一次解析
        const resolved = _resolveHulls(target.extensionStorage['gandi3.engine'], '演员', '演员//走//03');
        t.equal(m.fromObjectCount, resolved.fromObjectCount, `${name}：fromObjectCount 一致`);
        t.equal(m.fromCostumeCount, resolved.fromCostumeCount, `${name}：fromCostumeCount 一致`);
    }
    t.end();
});

/*
 * 逐件的账带上名字：调用方不用拿 index 回自己那份表里找。
 *
 * 两层作用域之后「自己那份表」到底是哪一份，正是最容易搞错的地方 —— 编辑器按
 * index 回物体那一层找，而运行期用的是造型那一层，点名就会点错人。
 */
test('items 里带名字', t => {
    const target = makeTarget('a', [
        {name: '身体', source: 'box', width: 20, height: 20},
        {name: '脚', source: 'costume'},
        {source: 'circle', radius: 5}
    ]);
    const m = withTargets([target]).getCollisionMode('a');
    t.equal(m.mode, 'pixel', '有一件按造型轮廓，整只退回像素');
    t.same(m.items.map(i => i.name), ['身体', '脚', null], '起了名的给名字，没起的给 null');
    t.end();
});

/*
 * 可以问「某一张造型」而不是「现在穿的那张」。
 *
 * 装配编辑器里看的常常不是舞台上穿着的那张；不区分的话，页面会拿另一张的账来说这一张。
 */
test('getCollisionMode 可以指定造型', t => {
    const target = makeTarget('a', [{source: 'box', width: 20, height: 20}]);
    target.sprite.costumes = [{name: '站'}, {name: '蹲'}];
    const store = target.extensionStorage['gandi3.engine'];
    store.costumes = {蹲: {items: {hull: []}}};

    store.costumes['蹲'] = {items: {hull: [{source: 'circle', radius: 9}]}};
    const runtime = withTargets([target]);
    const worn = runtime.getCollisionMode('a');
    t.equal(worn.mode, 'shape', '穿着「站」：只有物体那一层');
    t.equal(worn.shapes, 1);
    t.equal(worn.fromCostumeCount, 0);

    const asked = runtime.getCollisionMode('a', '蹲');
    t.equal(asked.shapes, 2, '问「蹲」就把「蹲」自己加的那件也算进来');
    t.equal(asked.fromObjectCount, 1);
    t.equal(asked.fromCostumeCount, 1);

    t.same(runtime.getCollisionMode('a', '站'), worn, '问穿着的那张，和不问一样');
    t.end();
});

/*
 * 在编辑器里新装一个碰撞体，动的是 store.objects[id].items.hull 这个数组的内容 ——
 * 造型、造型名、marks、store.costumes 全都没变。解析缓存少了版本号这一项，第一次
 * 问出来的「这只角色没有碰撞体」会一直用下去：画多少个框都还是逐像素，一声不吭。
 */
test('组那一层改了，下一次判定就得跟上', t => {
    const target = makeTarget('a', []);
    const store = target.extensionStorage['gandi3.engine'];
    const runtime = withTargets([target]);
    t.equal(runtime.getCollisionMode('a').mode, 'pixel', '一开始一件都没有');
    t.equal(localShapesOf(target), null);

    let version = 0;
    globalThis.__gandi3Engine = {version: () => version};
    try {
        store.objects[''].items.hull = [{source: 'box', width: 20, height: 20}];
        version = 1;
        t.equal(runtime.getCollisionMode('a').mode, 'shape', '加了一件就认出来');
        t.ok(localShapesOf(target), '路由也跟着换了');

        store.objects[''].items.hull = [];
        version = 2;
        t.equal(runtime.getCollisionMode('a').mode, 'pixel', '删光了也跟着变回去');
        t.equal(localShapesOf(target), null);
    } finally {
        delete globalThis.__gandi3Engine;
    }
    t.end();
});
