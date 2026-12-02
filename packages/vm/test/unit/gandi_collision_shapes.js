const test = require('tap').test;
const {CIRCLE, CAPSULE, POLY, _shapesOfHull, _isConvex, _earClip, _buildLocal, _resolveHulls, localShapesOf} =
    require('../../src/engine/collision-shapes');
const {shapesTouch, shapeHasPoint, segSegDist2, pointInConvex} = require('../../src/engine/collision-narrow');

/*
 * 形状碰撞的窄相和读存档那一层。
 *
 * 这条路**故意**和像素判定给出不同的答案（判的是作者画的形状，不是不透明像素），
 * 所以差异测试（collide-diff）对它不适用，正确性只能靠手算的用例钉住。每个组合都要
 * 有「刚好贴上」「差一点点」「一个包住另一个」三档：碰撞判定出 bug 几乎总是出在
 * 这三档的边界上，而不是在明显分开或明显重叠的情形。
 */

const circle = (x, y, r) => ({t: CIRCLE, x, y, r});
const capsule = (x0, y0, x1, y1, r) => ({t: CAPSULE, x0, y0, x1, y1, r});
const poly = pts => ({t: POLY, pts});
/** 中心在 (x, y)、边长 2h 的正方形。 */
const box = (x, y, h) => poly([x - h, y - h, x + h, y - h, x + h, y + h, x - h, y + h]);

/** 对称性：碰撞判定必须和问的顺序无关，不然会出现「A 碰到 B 但 B 没碰到 A」。 */
const both = (t, a, b, want, msg) => {
    t.equal(shapesTouch(a, b), want, `${msg} (a,b)`);
    t.equal(shapesTouch(b, a), want, `${msg} (b,a)`);
};

test('圆 vs 圆', t => {
    both(t, circle(0, 0, 10), circle(30, 0, 10), false, '分开');
    both(t, circle(0, 0, 10), circle(20, 0, 10), true, '刚好贴上');
    both(t, circle(0, 0, 10), circle(21, 0, 10), false, '差一个单位');
    both(t, circle(0, 0, 10), circle(19, 0, 10), true, '差一个单位的另一边');
    both(t, circle(0, 0, 10), circle(0, 0, 2), true, '整个包住');
    // 3-4-5：距离正好 5
    both(t, circle(0, 0, 2), circle(3, 4, 3), true, '斜着刚好贴上');
    both(t, circle(0, 0, 2), circle(3, 4, 2.9), false, '斜着差一点');
    t.end();
});

test('圆 vs 方（凸多边形）', t => {
    both(t, box(0, 0, 10), circle(30, 0, 10), false, '分开');
    both(t, box(0, 0, 10), circle(20, 0, 10), true, '贴边');
    both(t, box(0, 0, 10), circle(20.5, 0, 10), false, '差半个单位');
    // 角上：圆心在 (10+3, 10+4)，半径 5 正好够到角
    both(t, box(0, 0, 10), circle(13, 14, 5), true, '贴角');
    both(t, box(0, 0, 10), circle(13, 14, 4.9), false, '差一点够不到角');
    both(t, box(0, 0, 10), circle(0, 0, 1), true, '圆在方里面');
    both(t, box(0, 0, 1), circle(0, 0, 50), true, '方在圆里面');
    t.end();
});

test('方 vs 方（SAT）', t => {
    both(t, box(0, 0, 10), box(30, 0, 10), false, '分开');
    both(t, box(0, 0, 10), box(20, 0, 10), true, '边对边刚好贴上');
    both(t, box(0, 0, 10), box(20.001, 0, 10), false, '差一丝');
    both(t, box(0, 0, 10), box(20, 20, 10), true, '角对角刚好贴上');
    both(t, box(0, 0, 10), box(5, 5, 2), true, '整个在里面');
    // 转 45° 的方块：对角半径 10√2 ≈ 14.142
    const diamond = cx => poly([cx - 14.142, 0, cx, -14.142, cx + 14.142, 0, cx, 14.142]);
    both(t, box(0, 0, 10), diamond(30), false, '菱形分开');
    both(t, box(0, 0, 10), diamond(24), true, '菱形尖顶到边');
    // 「分离轴只看边法线」的经典反例方向：两个细长条交叉成十字
    both(t, poly([-50, -2, 50, -2, 50, 2, -50, 2]), poly([-2, -50, 2, -50, 2, 50, -2, 50]),
        true, '十字交叉');
    t.end();
});

test('胶囊', t => {
    const horiz = capsule(-20, 0, 20, 0, 5);
    both(t, horiz, circle(30, 0, 5), true, '圆贴住胶囊端头');
    both(t, horiz, circle(30.5, 0, 5), false, '差半个单位');
    both(t, horiz, circle(0, 10, 5), true, '圆贴住胶囊侧面');
    both(t, horiz, circle(0, 11, 5), false, '侧面差一个单位');
    // 胶囊 vs 胶囊：平行，中心距 10 = 5 + 5
    both(t, horiz, capsule(-20, 10, 20, 10, 5), true, '平行刚好贴上');
    both(t, horiz, capsule(-20, 10.5, 20, 10.5, 5), false, '平行差半个单位');
    both(t, horiz, capsule(0, -50, 0, 50, 1), true, '十字交叉');
    // 胶囊 vs 多边形
    both(t, horiz, box(30, 0, 5), true, '端头贴方块');
    both(t, horiz, box(31, 0, 5), false, '端头差一个单位');
    both(t, capsule(0, 0, 0, 0, 5), circle(0, 10, 5), true, '零长胶囊就是圆');
    t.end();
});

test('点在形状里', t => {
    t.ok(shapeHasPoint(circle(0, 0, 10), 6, 8), '圆周上');
    t.notOk(shapeHasPoint(circle(0, 0, 10), 6, 8.001), '圆外');
    t.ok(shapeHasPoint(box(0, 0, 10), 10, 10), '方块角上');
    t.notOk(shapeHasPoint(box(0, 0, 10), 10.001, 0), '方块外');
    t.ok(shapeHasPoint(capsule(-10, 0, 10, 0, 3), 13, 0), '胶囊端头');
    t.notOk(shapeHasPoint(capsule(-10, 0, 10, 0, 3), 13.1, 0), '胶囊端头外');
    t.end();
});

test('绕向不能影响答案（左右翻转会把顶点顺序反过来）', t => {
    const ccw = poly([-10, -10, 10, -10, 10, 10, -10, 10]);
    const cw = poly([-10, 10, 10, 10, 10, -10, -10, -10]);
    t.ok(pointInConvex(ccw.pts, 0, 0) && pointInConvex(cw.pts, 0, 0), '两种绕向都认得里面的点');
    t.equal(shapesTouch(ccw, circle(20, 0, 10)), shapesTouch(cw, circle(20, 0, 10)), '答案一致');
    t.end();
});

test('线段距离', t => {
    t.equal(segSegDist2(0, 0, 10, 0, 5, -5, 5, 5), 0, '相交');
    t.equal(segSegDist2(0, 0, 10, 0, 0, 3, 10, 3), 9, '平行');
    t.equal(segSegDist2(0, 0, 10, 0, 14, 0, 20, 0), 16, '共线不相交');
    t.end();
});

/* ------------------------------------------------------------ 读存档那一层 */

test('碰撞体 → 本地形状', t => {
    const boxHull = _shapesOfHull({source: 'box', dx: 5, dy: 7, width: 20, height: 10, angle: 0});
    t.equal(boxHull.length, 1);
    t.equal(boxHull[0].t, POLY);
    t.same(Array.from(boxHull[0].pts), [-5, 2, 15, 2, 15, 12, -5, 12], '方框四角，含 dx/dy');

    const turned = _shapesOfHull({source: 'box', dx: 0, dy: 0, width: 20, height: 10, angle: 90});
    // 顺时针 90°（本地 y 向下）：(x, y) → (-y, x)
    t.ok(Math.abs(turned[0].pts[0] - 5) < 1e-9 && Math.abs(turned[0].pts[1] + 10) < 1e-9, '转 90° 的第一角');

    const c = _shapesOfHull({source: 'circle', dx: 1, dy: 2, radius: 9});
    t.same(c, [{t: CIRCLE, x: 1, y: 2, r: 9}], '圆');

    const cap = _shapesOfHull({source: 'capsule', dx: 0, dy: 0, width: 40, height: 10, angle: 0});
    t.equal(cap[0].t, CAPSULE);
    t.equal(cap[0].r, 5, '短边定半径');
    t.same([cap[0].x0, cap[0].y0, cap[0].x1, cap[0].y1], [-15, 0, 15, 0], '长边定轴向');

    const tall = _shapesOfHull({source: 'capsule', dx: 0, dy: 0, width: 10, height: 40, angle: 0});
    t.same([tall[0].x0, tall[0].y0, tall[0].x1, tall[0].y1], [0, -15, 0, 15], '竖着的胶囊');

    t.equal(_shapesOfHull({source: 'costume'}), null, '按造型轮廓：没有几何');
    t.equal(_shapesOfHull({source: 'polygon', polygon: [[0, 0], [1, 1]]}), null, '不到三个点');
    t.equal(_shapesOfHull({source: 'box', width: 0, height: 10}), null, '零尺寸');
    t.end();
});

test('凹多边形切成凸块', t => {
    // L 形（本地坐标）
    const L = [[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]];
    const shapes = _shapesOfHull({source: 'polygon', dx: 0, dy: 0, polygon: L});
    t.ok(shapes.length >= 2, '切成了不止一块');
    for (const s of shapes) {
        t.equal(s.t, POLY);
        t.ok(_isConvex(s.pts), '每一块都是凸的');
    }
    // 凹口里的点不能算在里面：L 的右上角 (25, 25) 在外面
    t.notOk(shapes.some(s => shapeHasPoint(s, 25, 25)), '凹口不算里面');
    t.ok(shapes.some(s => shapeHasPoint(s, 5, 5)), 'L 的拐角算里面');
    t.ok(shapes.some(s => shapeHasPoint(s, 25, 5)), 'L 的横臂算里面');
    t.ok(shapes.some(s => shapeHasPoint(s, 5, 25)), 'L 的竖臂算里面');

    const convex = _shapesOfHull({source: 'polygon', polygon: [[0, 0], [10, 0], [10, 10], [0, 10]]});
    t.equal(convex.length, 1, '本来就凸的不切');
    t.equal(_earClip([0, 0, 10, 0, 0, 0]), null, '退化的切不动');
    t.end();
});

test('物体上的一列碰撞体', t => {
    const store = {
        v: 1,
        marks: ['车'],
        objects: {
            车: {
                items: {
                    hull: [
                        {id: 'a', source: 'box', dx: 0, dy: 0, width: 20, height: 20},
                        {id: 'b', source: 'circle', dx: 30, dy: 0, radius: 5, on: false},
                        {id: 'c', source: 'circle', dx: -30, dy: 0, radius: 5, _locked: true}
                    ]
                }
            },
            空: {items: {hull: []}},
            像素: {items: {hull: [{id: 'a', source: 'box'}, {id: 'b', source: 'costume'}]}}
        }
    };
    const shapes = _buildLocal(store, '车');
    t.equal(shapes.length, 2, '关掉的那件不算，_locked 那件照常算');
    t.equal(shapes[1].t, CIRCLE);
    t.equal(_buildLocal(store, '空'), null, '一件都没有');
    t.equal(_buildLocal(store, '像素'), null, '有一件是按造型轮廓 → 整只退回像素');
    t.equal(_buildLocal(store, '没这个物体'), null, '物体不存在');
    t.end();
});

/*
 * 文件夹是一层层叠上来的：根目录的 + 每一级文件夹的 + 这张造型自己的。
 *
 * 以前是「就近覆盖」——归离它最近的那个被标成物体的文件夹，上面几级一概不算。结果是
 * 作者在外层配好身体框，一把某个子文件夹设为物体，里面的造型突然什么都没有了。
 */
test('沿文件夹链一路相加', t => {
    const store = {
        marks: ['车', '车//轮'],
        objects: {
            '': {items: {hull: [{source: 'capsule', width: 20, height: 8}]}},
            车: {items: {hull: [{source: 'box', width: 10, height: 10}]}},
            '车//轮': {items: {hull: [{source: 'circle', radius: 4}]}}
        }
    };
    const target = {
        isOriginal: true,
        extensionStorage: {'gandi3.engine': store},
        currentCostume: 0,
        sprite: {costumes: [{name: '车//正面'}, {name: '车//轮//左'}, {name: '别的'}]}
    };
    t.equal(localShapesOf(target).length, 2, '车//正面：根目录的 + 车 的');
    target.currentCostume = 1;
    t.equal(localShapesOf(target).length, 3, '车//轮//左：三级全算');
    t.same(localShapesOf(target).map(x => x.t), [CAPSULE, POLY, CIRCLE], '从外往里排：胶囊、方框、圆');
    target.currentCostume = 2;
    t.equal(localShapesOf(target).length, 1, '根目录那张只拿到根目录那一件');
    t.end();
});

/* --------------------------------------------------- 造型自己那一层的碰撞体 */

const layeredStore = costumes => ({
    v: 1,
    marks: ['演员'],
    objects: {演员: {items: {hull: [{source: 'box', width: 20, height: 20}]}}},
    costumes
});

const layeredTarget = (store, names, ci) => ({
    isOriginal: true,
    extensionStorage: {'gandi3.engine': store},
    currentCostume: ci || 0,
    sprite: {costumes: names.map(name => ({name}))}
});

test('两层碰撞体：组的那份 + 这张自己那份', t => {
    const CIRCLE_ROW = {items: {hull: [{source: 'circle', radius: 5}]}};
    const store = layeredStore({'演员//走//03': CIRCLE_ROW, '演员//走//04': {items: {hull: []}}});

    t.match(_resolveHulls(store, '演员', '演员//走//01'), {fromObjectCount: 1, fromCostumeCount: 0}, '没写就只有组里那份');
    t.match(_resolveHulls(store, '演员', '演员//走//03'), {fromObjectCount: 1, fromCostumeCount: 1}, '两层都有');
    t.match(_resolveHulls(store, '演员', '演员//走//04'), {fromObjectCount: 1, fromCostumeCount: 0}, '空表什么都没加');
    t.match(_resolveHulls(store, '没这个物体', '没写过的造型'), {fromObjectCount: 0, fromCostumeCount: 0}, '两层都没有');
    t.equal(_resolveHulls(store, '没这个物体', '没写过的造型').list, null);

    t.equal(_buildLocal(store, '演员', '演员//走//01')[0].t, POLY, '组里的方框');
    t.equal(_buildLocal(store, '演员', '演员//走//03').length, 2, '加在一起：组的方框 + 自己那个圆');
    t.same(_buildLocal(store, '演员', '演员//走//03').map(s => s.t), [POLY, CIRCLE], '组的排在前面');
    t.equal(_buildLocal(store, '演员', '演员//走//04').length, 1, '空表不影响组里那份');
    t.equal(_buildLocal(store, '演员')[0].t, POLY, '不给造型名时就是老行为');
    t.end();
});

test('按当前造型在两层之间切换', t => {
    const store = layeredStore({'演员//走//03': {items: {hull: [{source: 'circle', radius: 5}]}}});
    const target = layeredTarget(store, ['演员//走//01', '演员//走//03']);
    t.same(localShapesOf(target).map(x => x.t), [POLY], '01 只有组里那份');
    target.currentCostume = 1;
    t.same(localShapesOf(target).map(x => x.t), [POLY, CIRCLE], '03 是组的 + 自己那份');
    target.currentCostume = 0;
    t.same(localShapesOf(target).map(x => x.t), [POLY], '切回去也要换回来');
    t.end();
});

/*
 * 缓存失效。编辑器改一个造型的碰撞体时是**整行换成新对象**，运行时没有别的通知渠道
 * （播放器里连版本号都恒 0），所以缓存键里必须有 `store.costumes` 和这一行的引用。
 * 少了它们，作者改完之后的下一次判定会照着上一次的形状算，而且一声不吭 —— 这条用例
 * 就是拦这个的。
 */
test('换掉造型那一行，下一次问就得是新形状', t => {
    const store = layeredStore({'演员//走//03': {items: {hull: [{source: 'circle', radius: 5}]}}});
    const target = layeredTarget(store, ['演员//走//03']);
    t.same(localShapesOf(target).map(x => x.t), [POLY, CIRCLE], '先问一次，把缓存填上');

    store.costumes['演员//走//03'] = {items: {hull: [{source: 'box', width: 8, height: 8}]}};
    t.same(localShapesOf(target).map(x => x.t), [POLY, POLY], '换了一行：不用任何别的失效事件');

    store.costumes['演员//走//03'] = {items: {hull: []}};
    t.equal(localShapesOf(target).length, 1, '换成空表：只剩组里那份');

    store.costumes = {};
    t.equal(localShapesOf(target).length, 1, '整节换掉：还是只有组里那份');

    store.costumes = {'演员//走//03': {items: {hull: [{source: 'circle', radius: 9}]}}};
    t.equal(localShapesOf(target)[1].r, 9, '整节换成新的一份：用新的');
    t.end();
});

/*
 * 椭圆：玩家角色的碰撞箱在游戏里十有八九是竖着的椭圆，所以圆这一种带两个半径。
 * 相等就还是正圆（走闭式判定那条快路径），不等就在本地切成多边形。
 */
test('圆带第二个半径就是椭圆', t => {
    const {_shapesOfHull} = require('../../src/engine/collision-shapes');
    const circle = _shapesOfHull({source: 'circle', radius: 20});
    t.equal(circle[0].t, CIRCLE, '不给 ry 还是正圆');
    t.equal(_shapesOfHull({source: 'circle', radius: 20, ry: 20})[0].t, CIRCLE, 'ry 等于 radius 也是正圆');

    const oval = _shapesOfHull({source: 'circle', radius: 12, ry: 30});
    t.equal(oval.length, 1);
    t.equal(oval[0].t, POLY, '两个半径不一样 → 多边形');
    const xs = [];
    const ys = [];
    for (let i = 0; i < oval[0].pts.length; i += 2) {
        xs.push(oval[0].pts[i]);
        ys.push(oval[0].pts[i + 1]);
    }
    t.ok(Math.abs(Math.max(...xs) - 12) < 0.001, '横半径 12');
    t.ok(Math.abs(Math.max(...ys) - 30) < 0.001, '竖半径 30');
    t.ok(oval[0].pts.length / 2 >= 12, '顶点够多，不会看出是多边形');

    // 转 90° 之后长短轴对调
    const turned = _shapesOfHull({source: 'circle', radius: 12, ry: 30, angle: 90});
    const tx = [];
    for (let i = 0; i < turned[0].pts.length; i += 2) tx.push(turned[0].pts[i]);
    t.ok(Math.abs(Math.max(...tx) - 30) < 0.001, '转 90° 后横向是 30');

    t.equal(_shapesOfHull({source: 'circle', radius: 0, ry: 10}), null, '半径是 0 → 不算数');
    t.end();
});
