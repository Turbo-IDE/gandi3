/**
 * 碰撞箱编辑器：碰撞体这一节、两把工具、装配里的「碰撞」页、舞台上的轮廓叠加层。
 *
 * **这是内置的，不是扩展**。判定本来就在 scratch-vm 里（`engine/collision-shapes.js`），
 * 画碰撞箱也不该先让作者去装一个扩展 —— 物理扩展只负责让这些形状动起来（刚体、关节、
 * 液体），不负责「这只角色长什么形状」。所以这一整套从 physics 扩展搬进了宿主，扩展那边
 * 只留下仿真和积木。
 *
 * 数据还是存在 `extensionStorage['gandi3.engine']` 的 `hull` 这一节里，格式没动，
 * 物理扩展装上之后照读不误。
 *
 * 注意 `HULL_DEFAULTS` 一共有三份：这里（编辑器）、`physics/src/rig.js`（仿真）、
 * `scratch-vm/src/engine/collision-shapes.js`（判定）。改一处要三处一起改。
 */

import * as reg from '../../registry';
import {costumeScope, resolveData, transaction} from '../../objects';
import {targetById} from '@/vm/engine';
import {alphaContours} from './contours.js';
import {createCollisionPage} from './index.js';
import {tr} from './l10n.js';
import {SIZE_HANDLES, resizeHull} from './resize.js';
import {resizeCursor} from '../../gizmo';

export const HULL_NS = 'hull';
/**
 * 碰撞体一件的格式版本：新建的每一件带 `v: 1`。作品里没有 `v` 的是这之前建的，格式一样，照着读；
 * 以后要改格式从 2 写起。不放进 HULL_DEFAULTS：那张表三处要一致，而且默认值是读的时候垫上去的，
 * 垫了就分不出哪些是旧的。
 */
export const HULL_VERSION = 1;
export const TINT = '#35d0c4';

/** 碰撞体一件的默认值。和 physics/src/rig.js、scratch-vm 的 mergeHull 必须一致。 */
export const HULL_DEFAULTS = {
    on: true,
    source: 'box',
    dx: 0,
    dy: 0,
    width: 60,
    height: 60,
    radius: 30,
    angle: 0,
    polygon: null,
    sensor: false,
    simplify: 1
};

/** 工具条上那两个图标。 */
const ICONS = {
    hull: '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3.2 5.4h11.6v7.2H3.2z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="3.2" cy="5.4" r="1.5" fill="currentColor"/><circle cx="14.8" cy="5.4" r="1.5" fill="currentColor"/><circle cx="3.2" cy="12.6" r="1.5" fill="currentColor"/><circle cx="14.8" cy="12.6" r="1.5" fill="currentColor"/></svg>',
    area: '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2.6" y="2.6" width="12.8" height="12.8" rx="1.4" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 2.6"/></svg>'
};

/** 碰撞索引里形状的种类，和 scratch-vm collision-shapes.js 的 CIRCLE / CAPSULE / POLY 一致。 */
const SHAPE_CIRCLE = 0;
const SHAPE_CAPSULE = 1;

/** 胶囊（线段 + 半径）的外轮廓，舞台坐标。两头各 12 段半圆。 */
const capsuleOutline = s => {
    const a = Math.atan2(s.y1 - s.y0, s.x1 - s.x0);
    const out = [];
    const arc = (cx, cy, from) => {
        for (let i = 0; i <= 12; i++) {
            const t = from + ((Math.PI * i) / 12);
            out.push({x: cx + (s.r * Math.cos(t)), y: cy + (s.r * Math.sin(t))});
        }
    };
    arc(s.x1, s.y1, a - (Math.PI / 2));
    arc(s.x0, s.y0, a + (Math.PI / 2));
    return out;
};

/**
 * 走像素判定的角色：画渲染器算的凸包，虚线。
 *
 * 只给配了碰撞体、却因为「按造型轮廓」或者哪一件坏了而退回像素的角色画 —— 什么都没配的
 * 角色本来就是像素判定，给每个角色都套一圈虚线只是噪音。
 */
const drawPixelHull = (g, runtime, target) => {
    const mode = runtime.getCollisionMode?.(target.isOriginal === false ? (target.sprite?.clones?.[0]?.id ?? target.id) : target.id);
    if (!mode || !mode.items || mode.items.length === 0) {
        return;
    }
    const renderer = runtime.renderer;
    const drawable = renderer?._allDrawables?.[target.drawableID];
    if (!drawable || typeof drawable._getTransformedHullPoints !== 'function') {
        return;
    }
    // getBounds 顺带把凸包算好（渲染器懒算）
    renderer.getBounds(target.drawableID);
    const pts = drawable._getTransformedHullPoints();
    if (pts && pts.length >= 3) {
        g.outline(pts.map(p => ({x: p[0], y: -p[1]})), {tint: TINT, dash: true});
    }
};

/** 运行期：判定和「一键装物理」都要问它。 */
const runtimeOf = () => globalThis.__engine?.vm?.runtime ?? null;

const SOURCES = [
    {value: 'box', label: '方框'},
    {value: 'circle', label: '圆'},
    {value: 'capsule', label: '胶囊'},
    {value: 'polygon', label: '多边形'},
    {value: 'costume', label: '按造型轮廓'}
];
const sourceLabel = s => {
    const label = SOURCES.find(x => x.value === s)?.label;
    return label ? tr(label) : s;
};

/** 椭圆那一圈点（本地坐标）。顶点数取 4 的倍数，两个半径正好落在采样点上。 */
const ovalPoints = (cx, cy, rx, ry, deg) => {
    const n = 32;
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
        const th = (i / n) * Math.PI * 2;
        const ax = rx * Math.cos(th), ay = ry * Math.sin(th);
        out[i] = {x: cx + (ax * c) - (ay * s), y: cy + (ax * s) + (ay * c)};
    }
    return out;
};

/** 碰撞体的外框，本地坐标；多边形按顶点算。 */
const hullPoints = h => {
    const cx = Number(h.dx || 0), cy = Number(h.dy || 0);
    if (h.source === 'polygon') {
        return (h.polygon || []).map(([x, y]) => ({x: cx + Number(x), y: cy + Number(y)}));
    }
    const w = Number(h.width) / 2, hh = Number(h.height) / 2;
    return spin([{x: -w, y: -hh}, {x: w, y: -hh}, {x: w, y: hh}, {x: -w, y: hh}], Number(h.angle || 0))
        .map(p => ({x: cx + p.x, y: cy + p.y}));
};

/**
 * 这个闭合多边形有没有自己缠在一起。
 *
 * 缠在一起的多边形没法分解成凸块，物理引擎要么忽略要么给出奇怪的碰撞 —— 画的时候
 * 就标红，比运行起来发现角色穿墙好找。相邻的两条边共用一个端点，不算相交。
 */
const selfIntersects = pts => {
    const n = pts.length;
    if (n < 4) {
        return false;
    }
    const cross = (o, a, b) => ((a.x - o.x) * (b.y - o.y)) - ((a.y - o.y) * (b.x - o.x));
    const hits = (a, b, c, d) => {
        const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
    };
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            // 挨着的两条边、以及首尾那一对，共用端点不算
            if (j === i + 1 || (i === 0 && j === n - 1)) {
                continue;
            }
            if (hits(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) {
                return true;
            }
        }
    }
    return false;
};

/** 绕原点转一个角度（度）。斜坡、斜墙全靠它。 */
const spin = (pts, deg) => {
    if (!deg) {
        return pts;
    }
    const a = (deg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
    return pts.map(p => ({x: p.x * cs - p.y * sn, y: p.x * sn + p.y * cs}));
};

/* ---------- 按造型轮廓生成碰撞体 ---------- */

/**
 * 一张游戏大地图当造型，作者要沿着地形配一堆碰撞箱 —— 一个个手画方框谁都受不了。
 * 这里把造型像素化，沿不透明区域的边界取轮廓，每一块不相连的区域各生成一个多边形碰撞体。
 *
 * 宿主只把 `rasterize` / `bounds` / `refresh` 给了工具上下文（RigToolContext），分节里的
 * 按钮拿到的是 SectionApi，上面没有这三样。工具的 draw 每重画一次都带着同一份宿主钩子
 * 过来，所以这里顺手记住最近一次 —— 按钮就能用上，而功能还是留在属性栏里（比「拿着工具
 * 按住某个键点一下画布」好找，也不用跟已经很满的 placeHint 抢位置）。不在装配编辑器里
 * （舞台叠加层之类）时是 null，按钮只在控制台说一句。
 */
let toolHost = null;

/** 块数上限：一张地图动辄上百块，全生成会把物理世界和编辑器一起拖垮，只留面积最大的那些。 */
const MAX_PIECES = 40;
/** 一块最多留多少个顶点：超了就把容差往上抬，直到降下来。 */
const MAX_VERTICES = 60;
/** 比这还小的碎块（本地单位平方）当噪点扔掉：抗锯齿边上的孤立像素。 */
const MIN_AREA = 8;

const shoelace = loop => loop.reduce((s, p, i) => {
    const q = loop[(i + 1) % loop.length];
    return s + (p[0] * q[1]) - (q[0] * p[1]);
}, 0) / 2;

/** 点到线段的距离。 */
const segDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.min(1, Math.max(0, (((p[0] - a[0]) * dx) + ((p[1] - a[1]) * dy)) / ((dx * dx) + (dy * dy) || 1)));
    return Math.hypot(p[0] - a[0] - (t * dx), p[1] - a[1] - (t * dy));
};

/**
 * Douglas–Peucker：一条开链（首尾两点保留）。
 * 递归会在几万个点的轮廓上爆栈，用一个显式的栈。
 */
const simplifyOpen = (pts, tol) => {
    if (pts.length < 3) {
        return pts.slice();
    }
    const keep = new Uint8Array(pts.length);
    keep[0] = 1;
    keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
        const [lo, hi] = stack.pop();
        let max = 0, at = -1;
        for (let i = lo + 1; i < hi; i++) {
            const d = segDist(pts[i], pts[lo], pts[hi]);
            if (d > max) {
                max = d;
                at = i;
            }
        }
        if (at > 0 && max > tol) {
            keep[at] = 1;
            stack.push([lo, at], [at, hi]);
        }
    }
    return pts.filter((_, i) => keep[i]);
};

/**
 * 闭合环的简化：环没有端点，先挑一对「离得最远」的点当两个锚（第一点，和离它最远的那点），
 * 拆成两条开链各简化一遍再接回去 —— 不然 DP 的第一条基线会从环上随便一处切过去，
 * 把整个环压成一根线。
 */
const simplifyClosed = (loop, tol) => {
    if (loop.length < 4 || tol <= 0) {
        return loop.slice();
    }
    let far = 0, best = -1;
    for (let i = 1; i < loop.length; i++) {
        const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]);
        if (d > best) {
            best = d;
            far = i;
        }
    }
    const a = simplifyOpen(loop.slice(0, far + 1), tol);
    const b = simplifyOpen([...loop.slice(far), loop[0]], tol);
    return [...a.slice(0, -1), ...b.slice(0, -1)];
};

/** 取整后去掉重复点和一条直线上的中间点。 */
const tidy = loop => {
    const out = [];
    for (const p of loop) {
        const q = [Math.round(p[0]), Math.round(p[1])];
        if (!out.length || q[0] !== out.at(-1)[0] || q[1] !== out.at(-1)[1]) {
            out.push(q);
        }
    }
    while (out.length > 1 && out[0][0] === out.at(-1)[0] && out[0][1] === out.at(-1)[1]) {
        out.pop();
    }
    return out;
};

/**
 * 一张造型 → 一批碰撞体（相对物体旋转中心的 dx / dy 加相对块中心的顶点）。
 * 结果按 (造型名 + 简化值) 缓存：4096² 的图跑一次轮廓上百毫秒，作者调完别的参数回来再点
 * 不该再等一遍。
 */
const traceCache = new Map();

const tracePieces = async (host, costume, tol) => {
    const key = `${costume}|${tol}`;
    if (traceCache.has(key)) {
        return traceCache.get(key);
    }
    const box = host.bounds;
    const image = await host.rasterize();
    // 像素 (i, j) 对应本地 (x0 + i, y0 + j)；轮廓走的是像素边界，坐标直接加就是本地坐标
    const groups = alphaContours(image, 0.1, 0);
    const pieces = [];
    for (const {outer} of groups) {
        const local = outer.map(([x, y]) => [box.x0 + x, box.y0 + y]);
        let loop = tidy(simplifyClosed(local, tol));
        // 顶点还是太多就把容差往上抬：地图的边缘全是锯齿，一块几千个点很常见
        for (let t = Math.max(tol, 1); loop.length > MAX_VERTICES && t <= 256; t *= 1.6) {
            loop = tidy(simplifyClosed(local, t));
        }
        const area = Math.abs(shoelace(loop));
        if (loop.length < 3 || area < MIN_AREA) {
            continue;
        }
        const xs = loop.map(p => p[0]), ys = loop.map(p => p[1]);
        const dx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2);
        const dy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
        pieces.push({area, dx, dy, polygon: loop.map(([x, y]) => [x - dx, y - dy])});
    }
    pieces.sort((a, b) => b.area - a.area);
    const kept = pieces.slice(0, MAX_PIECES);
    if (pieces.length > MAX_PIECES) {
        console.log(`[physics] 造型「${costume}」有 ${pieces.length} 块不相连的区域，只生成面积最大的 ${MAX_PIECES} 块`);
    }
    traceCache.set(key, kept);
    return kept;
};


/**
 * 运行期怎么判碰撞：问 runtime.getCollisionMode，而不是自己从数据猜。
 *
 * 猜和实际走的路一旦分家，页面上写着「形状」、跑起来还是逐像素，作者根本没法查。
 * 运行期给的是分流逻辑同一个 return，所以这里只负责翻成人话。老版本没有这个函数
 * 时返回 null，调用方退回按数据说事。
 */
const WHY = {
    'no-colliders': '尚未添加碰撞体，按造型的不透明像素判定',
    'costume-outline': '形状为「按造型轮廓」，整个角色退回逐像素判定',
    'bad-polygon': '顶点少于三个，或自相交、无法分解为凸多边形',
    'zero-area': '宽或高为 0'
};

const collisionMode = (object, runtime, costume) => {
    const ask = runtime?.getCollisionMode;
    if (typeof ask !== 'function') {
        return null;
    }
    try {
        // 带上编辑器正在看的那张造型：它常常不是舞台上穿着的那张
        return ask.call(runtime, object.spriteId, costume) ?? null;
    } catch (err) {
        console.error('[物理] 问不到碰撞判定方式', err);
        return null;
    }
};

/**
 * 哪几件把整个角色拖回了像素：按名字点名，作者才知道去删哪一个。
 *
 * 名字直接用运行期给的那个。拿 `index` 回自己这边的表里找会错：那份表有物体和造型
 * 两层，运行期用的是哪一层这边不一定猜得到，猜错就点错人。
 */
const blockers = mode => (mode.items || [])
    .filter(row => row && row.ok === false && row.why && row.why !== 'disabled' && row.why !== 'malformed')
    .map(row => ({
        name: row.name || tr('第 {n} 件', {n: row.index + 1}),
        why: WHY[row.why] ? tr(WHY[row.why]) : row.why
    }));


/**
 * 作品里还有几个角色一个碰撞体都没画。
 *
 * 碰撞是成对的：这一个角色画得再好，撞上的那个没画，这一对照样退回逐像素。数据上
 * 完全正常，所以作者看不出来 —— 在这里数一下，告诉他还差谁。
 */
const othersWithout = (object, runtime) => {
    const ask = runtime?.getCollisionMode;
    if (typeof ask !== 'function' || !Array.isArray(runtime.targets)) {
        return null;
    }
    const names = [];
    for (const t of runtime.targets) {
        if (t.isStage || t.isOriginal === false || t.id === object.spriteId) {
            continue;
        }
        try {
            if (ask.call(runtime, t.id)?.mode !== 'shape') {
                names.push(t.sprite?.name || t.getName?.() || t.id);
            }
        } catch {
            // 问不到就当它不算数，不影响主结论
        }
    }
    return names;
};


/**
 * 这个角色是不是被非等比拉伸了（宽高缩放不一样）。
 *
 * 非等比时圆和胶囊不再是圆和胶囊，得按椭圆当多边形算，大量重叠时明显更贵；
 * 等比（含镜像）没有这个代价，所以判据取绝对值，和物理 shapePieces 那条一致。
 */
const stretched = (object, runtime) => {
    const t = (runtime?.targets || []).find(x => x.id === object.spriteId);
    const two = t?.size2d;
    if (!Array.isArray(two) || two.length !== 2) {
        return false;
    }
    return Math.abs(Math.abs(two[0]) - Math.abs(two[1])) > 1e-9;
};

/*
 * 这个物体现在到底按什么判碰撞：页头那句和右栏底下那块用的是同一份。
 *
 * 「按造型轮廓」那一件是引擎自己按像素算的，和手画的形状不是一回事，
 * 混在一起时说清楚，免得作者以为自己画的框在起作用。
 */
const statusOf = (object, costume) => {
    const hulls = object.items(HULL_NS)
        .map(h => ({...HULL_DEFAULTS, ...h}))
        .filter(h => h.on !== false);
    const mode = collisionMode(object, runtimeOf(), costume);
    if (mode) {
        if (mode.mode === 'shape') {
            const runtime2 = runtimeOf();
            const without = othersWithout(object, runtime2) || [];
            const tail = without.length
                ? tr('；作品中还有 {n} 个角色未配置碰撞体（{names}{etc}），与其判定时仍按逐像素', {
                    n: without.length,
                    names: without.slice(0, 3).join(tr('、')),
                    etc: without.length > 3 ? tr(' 等') : ''
                })
                : '';
            const stretch = stretched(object, runtime2)
                ? tr('；该角色被非等比拉伸，圆和胶囊需按椭圆处理，大量重叠时开销更高（等比缩放无此开销）')
                : '';
            return {
                text: tr('{n} 个形状', {n: mode.shapes}),
                tone: without.length ? undefined : 'ok',
                hint: tr('「碰到角色?」按这些形状判定') + tail + stretch
            };
        }
        const bad = blockers(mode);
        if (bad.length) {
            const named = bad.map(b => tr('「{name}」{why}', {name: b.name, why: b.why})).join(tr('；'));
            return {
                text: hulls.length ? tr('退回逐像素') : tr('逐像素'),
                tone: 'warn',
                hint: named + (hulls.length > bad.length ? tr('。其余手动绘制的形状一并失效') : '')
            };
        }
        return {
            text: tr('逐像素'),
            tone: hulls.length ? 'warn' : undefined,
            hint: tr(WHY[mode.reason] || '按造型的不透明像素判定')
        };
    }
    // 老运行期问不到，只好按数据说 —— 只说数据事实，不替它保证走哪条路
    if (hulls.length === 0) {
        return {text: tr('没有碰撞体'), tone: 'warn', hint: tr('该物体尚未配置碰撞体')};
    }
    const byOutline = hulls.filter(h => h.source === 'costume').length;
    const shaped = hulls.length - byOutline;
    if (byOutline) {
        return {
            text: shaped ? tr('{n} 个形状没生效', {n: shaped}) : tr('按造型轮廓'),
            tone: 'warn',
            hint: tr('其中 {n} 项为「按造型轮廓」，整个角色退回逐像素判定', {n: byOutline})
        };
    }
    return {text: tr('{n} 个形状', {n: shaped}), tone: 'ok', hint: tr('这些形状会同步至物理引擎')};
};

/**
 * 「按轮廓生成多边形」按下去之后：像素化 → 轮廓 → 简化 → 每块一个碰撞体。
 * 当前这一件改成第一块（面积最大的那块），其余的新装几件；一条撤销。
 *
 * 同一次描出来的几块带着同一个 `traced` 记号。改简化值重新描的时候，先把上次那一组里
 * 另外几块拿掉，不然每调一次就多出几块；也靠这个记号判断这一件有没有「简化」可调。
 * @param {object} api 这一件的 SectionApi（碰撞页自己拼了一个同形状的）。
 * @param {{simplify: number}} [opts] 用这个简化值（右栏滑杆松手时给），不给就用这一件存着的。
 */
let tracing = false;
const traceHulls = async (api, opts = {}) => {
    if (tracing) {
        return;
    }
    const host = toolHost;
    if (!host || !host.bounds) {
        console.warn('[physics] 按轮廓生成：现在没有可用的造型（装配编辑器没开，或者这一帧是空的）');
        return;
    }
    tracing = true;
    host.refresh();
    try {
        const tol = Math.max(0, Number(opts.simplify ?? api.data().simplify ?? HULL_DEFAULTS.simplify));
        const pieces = await tracePieces(host, api.costume ?? '', tol);
        if (!pieces.length) {
            console.warn('[physics] 按轮廓生成：这一帧里没找到能用的轮廓');
            return;
        }
        // 多个不相连的区域各成一件：物理引擎要的是凸多边形或多个形状，硬凑成一个会把空隙也填上
        transaction(tr('按轮廓生成碰撞体'), () => {
            const self = api.data();
            if (self.traced && api.object) {
                for (const it of api.object.items(HULL_NS)) {
                    if (it.traced === self.traced && it.id !== self.id) {
                        api.object.removeItem(HULL_NS, it.id);
                    }
                }
            }
            const traced = Math.random().toString(36).slice(2, 8);
            const [first, ...rest] = pieces;
            api.set({source: 'polygon', dx: first.dx, dy: first.dy, polygon: first.polygon, simplify: tol, traced});
            for (const p of rest) {
                api.object?.addItem(HULL_NS,
                    {v: HULL_VERSION, source: 'polygon', dx: p.dx, dy: p.dy, polygon: p.polygon, simplify: tol, traced}, tr('碰撞体', {_: '一件'}));
            }
        });
    } catch (err) {
        console.error('[physics] 按轮廓生成失败', err);
    } finally {
        tracing = false;
        host.refresh();
    }
};


/** 画在这一页右栏顶上的那几节（物理扩展的「物理」）：扩展写了 `page: 'collision'` 的「一份」的节。 */
const bodySections = () => reg.listObjectSections().filter(d => d.page === 'collision' && !d.many && d.rows);

/**
 * 页头那句前面的半句：这张造型现在是什么身体（「静止」「角色」……）。没开就不说。
 * 按造型问，因为这一节逐层覆盖，同一个角色的两张造型可以不一样。
 */
const bodyStatus = (object, costume) => {
    const target = targetById(object.spriteId);
    if (!target) {
        return '';
    }
    const said = [];
    for (const def of bodySections()) {
        const d = {...def.defaults, ...resolveData(target, def.id, costumeScope(costume)).data};
        if (d.on && def.summary) {
            said.push(def.summary(d));
        }
    }
    return said.join(' · ');
};

/** 装上：一节 + 两把工具 + 一页 + 舞台叠加层。返回卸载函数。 */
export const installCollisionEditor = () => {
    const ID = 'builtin.collision';
    const off = [];
    const ctx = {
        registerObjectSection: def => off.push(reg.addObjectSection(ID, def)),
        registerRigTool: def => off.push(reg.addRigTool(ID, def)),
        registerRigPage: def => off.push(reg.addRigPage(ID, def)),
        registerStageLayer: def => off.push(reg.addStageLayer(ID, def))
    };

    /* ---- 装配编辑器里这一页：碰撞排第一，左右两栏自己画，画布留给宿主 ---- */
    const collision = createCollisionPage({
        ns: HULL_NS,
        version: HULL_VERSION,
        defaults: HULL_DEFAULTS,
        tint: TINT,
        status: statusOf,
        bodySections,
        bodyStatus,
        trace: traceHulls,
        tracing: () => tracing,
        toolHost: () => toolHost
    });
    ctx.registerRigPage(collision.page);

    /* ---- 碰撞体：一列 ---- */
    ctx.registerObjectSection({
        id: HULL_NS,
        title: '碰撞体',
        tint: TINT,
        many: true,
        itemName: tr('碰撞体', {_: '一件'}),
        defaults: HULL_DEFAULTS,
        summary: d => (d.on === false ? tr('关') : sourceLabel(d.source)),
        rows: [
            {kind: 'switch', key: 'on', label: '开'},
            {kind: 'select', key: 'source', label: '形状', options: SOURCES,
                hint: d => {
                    if (d.source !== 'polygon') {
                        return null;
                    }
                    const pts = (d.polygon || []).map(([x, y]) => ({x: Number(x), y: Number(y)}));
                    if (pts.length < 3) {
                        return '不足三个顶点';
                    }
                    return selfIntersects(pts) ? '轮廓自己缠在一起了' : null;
                }},
            {kind: 'group', label: '中心', when: d => d.source !== 'costume', children: [
                {kind: 'number', key: 'dx', label: 'x', min: -4000, max: 4000},
                {kind: 'number', key: 'dy', label: 'y', min: -4000, max: 4000}
            ]},
            {kind: 'group', label: '尺寸', when: d => d.source === 'box' || d.source === 'capsule', children: [
                {kind: 'number', key: 'width', label: '宽', min: 1, max: 4000},
                {kind: 'number', key: 'height', label: '高', min: 1, max: 4000}
            ]},
            {kind: 'number', key: 'radius', label: '半径', min: 1, max: 4000, when: d => d.source === 'circle'},
            {kind: 'number', key: 'angle', label: '角度', suffix: '°', min: -180, max: 180, when: d => d.source === 'box' || d.source === 'capsule'},
            {kind: 'switch', key: 'sensor', label: '只检测', hint: d => (d.sensor ? '只报接触，不碰撞' : null)},
            {kind: 'number', key: 'simplify', label: '简化', min: 0, max: 8, step: 0.5},
            {kind: 'button', label: '按轮廓生成多边形', onClick: traceHulls, when: () => !tracing},
            {kind: 'note', text: '生成中…', when: () => tracing}
        ]
    });

    /* ---- 碰撞体工具 ---- */
    ctx.registerRigTool({
        id: 'hull',
        label: tr('碰撞体', {_: '一件'}),
        key: 'B',
        tint: TINT,
        icon: ICONS.hull,
        section: HULL_NS,
        movable: true,
        sticky: true,
        placeHint: tr('拖动生成矩形 · 单击放置默认尺寸 · Shift 单击绘制多边形 · Enter 完成'),
        /* 覆盖检查那两层（红 = 没盖住、橙 = 多余）；开关在碰撞页右栏 */
        paintAll (c2d, view, ctxs) {
            collision.paintAll(c2d, view, ctxs);
        },
        onDeleteHandle (handle, {data: d, set}) {
            if (handle.startsWith('v:')) {
                const i = Number(handle.slice(2));
                // 手改过顶点就不再是描出来的那份：去掉记号，调简化值不会把手改的覆盖掉
                set({polygon: (d.polygon || []).filter((_, k) => k !== i), traced: ''});
            }
        },
        draw (g, c) {
            const {data: d, selected} = c;
            // 顺手记下宿主给工具的那三样，属性栏里的「按轮廓生成」要用（见上面 toolHost 那段）
            toolHost = {bounds: c.bounds, rasterize: c.rasterize, refresh: c.refresh};
            if (d.on === false) {
                return;
            }
            const cx = Number(d.dx || 0), cy = Number(d.dy || 0);
            if (d.source === 'circle') {
                const rx = Math.abs(Number(d.radius) || 0);
                const ry = d.ry === undefined || d.ry === null ? rx : Math.abs(Number(d.ry) || 0);
                const oval = Math.abs(ry - rx) > 1e-9;
                if (oval) {
                    // 椭圆按判定用的那一圈点画，画出来的就是跑起来算的那一圈
                    g.outline(ovalPoints(cx, cy, rx, ry, Number(d.angle || 0)), {tint: TINT, closed: true});
                } else {
                    g.ring(cx, cy, rx, {tint: TINT});
                }
                if (selected) {
                    const ax = spin([{x: rx, y: 0}], Number(d.angle || 0))[0];
                    const ay = spin([{x: 0, y: ry}], Number(d.angle || 0))[0];
                    // 两颗半径手柄各沿自己那根轴拉，光标是那根轴（转过角度后）方向的箭头
                    const turn = Number(d.angle || 0);
                    g.handle('pos', cx, cy, {shape: 'big', tint: TINT, cursor: 'move'});
                    g.handle('radius', cx + ax.x, cy + ax.y, {shape: 'round', tint: TINT, cursor: resizeCursor(turn)});
                    g.handle('radiusY', cx + ay.x, cy + ay.y, {shape: 'round', tint: TINT, cursor: resizeCursor(turn + 90)});
                    const top = spin([{x: 0, y: -ry - 18}], Number(d.angle || 0))[0];
                    g.line(cx, cy, cx + top.x, cy + top.y, {tint: TINT, dash: true, width: 1});
                    g.handle('rotate', cx + top.x, cy + top.y, {shape: 'round', tint: TINT});
                }
                return;
            }
            if (d.source === 'costume') {
                g.dot(cx, cy, {tint: TINT});
                g.label(cx, cy, tr('按造型轮廓'), {tint: TINT});
                return;
            }
            if (d.source === 'capsule') {
                // 胶囊就画成胶囊：以前画的是它的外接方框，和舞台上的碰撞形状对不上
                g.stadium(cx, cy, Number(d.width), Number(d.height), Number(d.angle || 0), {tint: TINT});
            } else if (d.source === 'box') {
                g.rect(cx, cy, Number(d.width), Number(d.height), Number(d.angle || 0), {tint: TINT});
            }
            const pts = hullPoints(d);
            const tangled = d.source === 'polygon' && selfIntersects(pts);
            if (d.source === 'polygon' && pts.length >= 2) {
                g.outline(pts, {tint: TINT, closed: pts.length >= 3, warn: tangled});
            } else if (pts.length === 1) {
                g.dot(pts[0].x, pts[0].y, {tint: TINT});
            }
            if (!selected) {
                return;
            }
            // 中心那颗拖的是整件，跟按在身体上一样是四向箭头
            g.handle('pos', cx, cy, {shape: 'big', tint: TINT, cursor: 'move'});
            if (d.source === 'polygon') {
                g.nodes(pts, {tint: TINT, idPrefix: 'v'});
            } else {
                for (const [direction, x, y] of SIZE_HANDLES) {
                    const handle = spin([{x: x * Number(d.width) / 2, y: y * Number(d.height) / 2}], Number(d.angle || 0))[0];
                    /*
                     * 光标按手柄在框上的方位取（方框的边角方向，不是对角线的真实斜率）再加上
                     * 转角：跟造型编辑器的选择框同一套，正方形和细长条的角手柄都是 45°。
                     */
                    const at = (Math.atan2(y, x) * 180) / Math.PI + Number(d.angle || 0);
                    g.handle(`size:${direction}`, cx + handle.x, cy + handle.y, {shape: 'round', tint: TINT, cursor: resizeCursor(at)});
                }
                // 上边中点外面一点：拖它转角度
                const top = spin([{x: 0, y: -Number(d.height) / 2 - 18}], Number(d.angle || 0))[0];
                g.line(cx, cy, cx + top.x, cy + top.y, {tint: TINT, dash: true, width: 1});
                g.handle('rotate', cx + top.x, cy + top.y, {shape: 'round', tint: TINT});
            }
        },
        onDrag (handle, pt, {data: d, set}) {
            const cx = Number(d.dx || 0), cy = Number(d.dy || 0);
            if (handle === 'pos') {
                set({dx: Math.round(pt.x), dy: Math.round(pt.y)});
            } else if (handle === 'size' || handle.startsWith('size:')) {
                const size = resizeHull(d, handle === 'size' ? 'se' : handle.slice(5), pt);
                if (size) set(size);
            } else if (handle === 'rotate') {
                const deg = (Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90;
                const snapped = Math.round(deg / 15) * 15;
                set({angle: Math.abs(deg - snapped) < 4 ? snapped : Math.round(deg)});
            } else if (handle === 'radius' || handle === 'radiusY') {
                // 手柄沿着椭圆自己的两根轴走：先把指针转回它的方向，再取那一根轴上的长度
                const local = spin([{x: pt.x - cx, y: pt.y - cy}], -Number(d.angle || 0))[0];
                const v = Math.max(1, Math.round(Math.abs(handle === 'radius' ? local.x : local.y)));
                if (handle === 'radius') {
                    // 正圆时拖横向那颗仍然整体缩放，不会一拖就变成椭圆
                    const rx = Math.abs(Number(d.radius) || 0);
                    const ry = d.ry === undefined || d.ry === null ? rx : Math.abs(Number(d.ry) || 0);
                    set(Math.abs(ry - rx) > 1e-9 ? {radius: v} : {radius: v, ry: v});
                } else {
                    set({ry: v});
                }
            } else if (handle.startsWith('v:')) {
                const i = Number(handle.slice(2));
                set({polygon: (d.polygon || []).map((p, k) => (k === i ? [Math.round(pt.x - cx), Math.round(pt.y - cy)] : p)), traced: ''});
            }
        },
        /**
         * 点在空白处：手上正选着一个多边形碰撞体就给它加顶点；否则新放一个。
         * 新放的默认是方框，Shift 点是新建一个多边形从这一点开始画。
         */
        /**
         * 按下去拖一段：拖出多大就是多大的一件，种类看工具轨上拿着哪一把。
         *
         * 圆从圆心往外拖（拖多远就是半径），别的按拖出来的那个框算；多边形拖出来的是
         * 一个四边形，之后拖顶点改形状 —— 拖一下就有东西，比空着让人点四下强。
         */
        onPlaceDrag (from, to, {create: add}) {
            // 新建的每一件带上格式版本
            const create = patch => add({v: HULL_VERSION, ...patch});
            const source = collision.pending() || 'box';
            const cx = Math.round((from.x + to.x) / 2);
            const cy = Math.round((from.y + to.y) / 2);
            const w = Math.max(2, Math.round(Math.abs(to.x - from.x)));
            const h = Math.max(2, Math.round(Math.abs(to.y - from.y)));
            let made;
            if (source === 'circle') {
                made = create({
                    source: 'circle',
                    dx: Math.round(from.x),
                    dy: Math.round(from.y),
                    radius: Math.max(2, Math.round(Math.hypot(to.x - from.x, to.y - from.y)))
                });
            } else if (source === 'polygon') {
                const hw = Math.max(2, Math.round(w / 2));
                const hh = Math.max(2, Math.round(h / 2));
                made = create({source: 'polygon', dx: cx, dy: cy, polygon: [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]});
            } else {
                made = create({source, dx: cx, dy: cy, width: w, height: h});
            }
            // 落在左栏选中的那一层（宿主的 create 一律落在共用那一层）
            collision.placeInScope(made);
            collision.placed();
        },
        onPlace (pt, {item, set, create: add, shiftKey, bounds, rasterize, refresh}) {
            // 新建的每一件带上格式版本
            const create = patch => add({v: HULL_VERSION, ...patch});
            toolHost = {bounds, rasterize, refresh};
            const source = collision.pending();
            if (item && item.source === 'polygon' && (source === 'polygon' || !source || shiftKey)) {
                const cx = Number(item.dx || 0), cy = Number(item.dy || 0);
                set({polygon: [...(item.polygon || []), [Math.round(pt.x - cx), Math.round(pt.y - cy)]], traced: ''});
                return;
            }
            if (shiftKey || source === 'polygon') {
                create({source: 'polygon', dx: Math.round(pt.x), dy: Math.round(pt.y), polygon: [[0, 0]]});
                return;
            }
            // 拿着某一把形状工具点一下（没拖）：在点的位置放一个默认大小的，再拖手柄调
            if (source) {
                collision.placeInScope(create(source === 'circle'
                    ? {source, dx: Math.round(pt.x), dy: Math.round(pt.y), radius: 30}
                    : {source, dx: Math.round(pt.x), dy: Math.round(pt.y), width: 60, height: source === 'capsule' ? 30 : 60}));
                collision.placed();
                return;
            }
            /*
             * 点一下（没拖）放的方框：直接套住整个造型。
             *
             * 落在鼠标那一点、60×60 的话，作者第一件事永远是把它拖到角色身上再拉大 ——
             * 而绝大多数角色的第一个碰撞体就是「整个人」。要别的大小就拖着画。
             */
            const box = bounds;
            if (box && box.x1 > box.x0 && box.y1 > box.y0) {
                create({
                    source: 'box',
                    dx: Math.round((box.x0 + box.x1) / 2),
                    dy: Math.round((box.y0 + box.y1) / 2),
                    width: Math.max(4, Math.round(box.x1 - box.x0)),
                    height: Math.max(4, Math.round(box.y1 - box.y0))
                });
                return;
            }
            create({source: 'box', dx: Math.round(pt.x), dy: Math.round(pt.y)});
        }
    });

    /* ---- 选区：圈一块，再一键套框 ---- */
    ctx.registerRigTool({
        id: 'hullArea',
        label: tr('选区'),
        tint: TINT,
        icon: ICONS.area,
        section: HULL_NS,
        placeHint: tr('拖动框选需要包围的区域 · 然后使用右侧「一键套框」'),
        /* 这把工具不编辑任何一件，只记一个范围；每一件的手柄仍由 hull 那把画 */
        draw () {},
        onPlaceDrag (from, to) {
            collision.setArea({
                x0: Math.min(from.x, to.x),
                y0: Math.min(from.y, to.y),
                x1: Math.max(from.x, to.x),
                y1: Math.max(from.y, to.y)
            });
        },
        /* 点一下（没拖）＝取消选区，回到整张造型 */
        onPlace () {
            collision.setArea(null);
        }
    });

    /* ---- 舞台叠加层 ---- */
    ctx.registerStageLayer({
        id: 'hull',
        label: tr('碰撞体'),
        tint: TINT,
        defaultOn: 'selected',
        /*
         * 画的是**判定用的那一份**形状（VM 碰撞索引的 shapesOnStage），不在这里另算。
         *
         * 以前这里按 size + 方向把作者那张表自己摆到舞台上：两轴各自缩放、旋转中心偏移、
         * 造型自己加的那几件、克隆体，漏一样画出来就和判定对不上 —— 叠加层画着一个框，
         * 碰撞却发生在别处，作者只能猜。现在两边是同一个数。
         *
         * 走像素判定的角色（碰撞体是「按造型轮廓」、或者哪一件坏了）画渲染器的凸包，虚线：
         * 像素判定大致就是这个范围，虚线说明「这不是你画的形状，是按像素算的」。
         * 舞台坐标 y 向上，叠加层 y 向下，所以 y 全部取负。
         */
        draw (g, {targets}) {
            const runtime = runtimeOf();
            const index = runtime?.getCollisionIndex?.();
            if (!index?.shapesOnStage) {
                return;
            }
            for (const t of targets) {
                if (!t.object) {
                    continue;
                }
                const target = runtime.getTargetById(t.targetId);
                if (!target) {
                    continue;
                }
                const shapes = index.shapesOnStage(target);
                if (shapes === null) {
                    drawPixelHull(g, runtime, target);
                    continue;
                }
                for (const s of shapes) {
                    if (s.t === SHAPE_CIRCLE) {
                        g.ring(s.x, -s.y, s.r, {tint: TINT});
                    } else if (s.t === SHAPE_CAPSULE) {
                        g.outline(capsuleOutline(s).map(p => ({x: p.x, y: -p.y})), {tint: TINT});
                    } else {
                        const pts = [];
                        for (let k = 0; k + 1 < s.pts.length; k += 2) {
                            pts.push({x: s.pts[k], y: -s.pts[k + 1]});
                        }
                        if (pts.length >= 2) {
                            g.outline(pts, {tint: TINT});
                        }
                    }
                }
            }
        }
    });


    return () => {
        for (const fn of off) {
            fn();
        }
    };
};
