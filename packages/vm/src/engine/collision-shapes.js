/**
 * 作者手画的碰撞体 → 可以做几何判定的本地形状。
 *
 * 为什么不从物理扩展里拿：碰撞体是跟着作品存下来的（`target.extensionStorage['gandi3.engine']`），
 * 物理扩展装没装都在。`touching sprite?` 的快路径要在播放器里、在没装引擎扩展的作品里
 * 一样能跑，所以这里自己读存档，不引用 gandi-engine 的任何模块。
 *
 * 坐标约定抄装配编辑器那一套（gandi-engine `physics/src/editor.js` 的 `hullPoints` +
 * `fx-core/src/host.js` 的 `localOnStage`），**不是**抄物理刚体那一套：物理把位置和旋转
 * 交给刚体带，形状只给本地坐标；这里没有刚体，只能自己把本地坐标摆到舞台上。两套的
 * 一致性靠「同一份 dx/dy/angle + 同一套 localOnStage 语义」保证。
 *
 * 本地坐标 y 向下、单位是造型像素、原点是角色旋转中心；舞台坐标 y 向上。
 */

const {pathNameOf} = require('../util/folder-tree');

const STORE_KEY = 'gandi3.engine';
const HULL_NS = 'hull';
/** 造型文件夹分隔符，和资源库一致。 */
const SEP = '//';

/** 形状种类。判定函数按这三个整数分派，别改数值。 */
const CIRCLE = 0;
const CAPSULE = 1;
const POLY = 2;

/** 一件碰撞体的默认值，和 gandi-engine `physics/src/rig.js` 的 HULL_DEFAULTS 对齐。 */
const HULL_DEFAULTS = {
    on: true,
    source: 'box',
    dx: 0, dy: 0,
    width: 60, height: 60, radius: 30,
    polygon: null,
    angle: 0,
    sensor: false
};

/** 克隆体的存档是空的，配置永远读本体那一份。 */
const originalOf = target => (target && target.isOriginal === false ?
    ((target.sprite && target.sprite.clones && target.sprite.clones[0]) || target) : target);

const storeOf = target => {
    const o = originalOf(target);
    const es = o && o.extensionStorage;
    return (es && es[STORE_KEY]) || null;
};

const costumeFolder = name => {
    const at = name.lastIndexOf(SEP);
    return at > 0 ? name.slice(0, at) : '';
};

/**
 * 这张造型头上的所有文件夹，从根到它自己：`''` → `'a'` → `'a//b'`。
 *
 * 碰撞体按这条链一路相加，所以每一级都要。链最长也就是文件夹的层数，而且只在
 * 解析缓存失效时才走一遍。
 */
const folderChain = costumeName => {
    const folder = costumeFolder(costumeName);
    const out = [''];
    if (folder === '') return out;
    const parts = folder.split(SEP);
    let at = parts[0];
    out.push(at);
    for (let i = 1; i < parts.length; i++) {
        at += SEP + parts[i];
        out.push(at);
    }
    return out;
};

/** 造型属于哪个物体：盖得住它的最长那个 mark。一份的那种节（刚体）还按它算。 */
const objectIdOf = (marks, costumeName) => {
    const folder = costumeFolder(costumeName);
    let best = '';
    for (let i = 0; i < marks.length; i++) {
        const m = marks[i];
        if ((folder === m || folder.indexOf(m + SEP) === 0) && m.length > best.length) best = m;
    }
    return best;
};

const NO_MARKS = [];

/*
 * 碰撞体分两层：物体（一整个文件夹共用）和造型（单个造型自己那一份）。
 *
 * 为什么是「覆盖」不是「合并」：作者在造型这一层画了东西，意思就是「这个造型跟组里
 * 其它造型长得不一样」，把组里那份再叠上来只会多出他没画的形状。空表同理 —— 空表是
 * 「这个造型故意没有碰撞体」，必须让它退回像素，而不是「好心」退回组里那份。
 */
/** 碰撞体来自造型自己那一层。 */
/** 碰撞体来自物体（文件夹）那一层。 */

/**
 * 宿主编辑器改了装配数据会自己加版本号；播放器里没有宿主，版本恒 0（等于永久缓存）。
 * @param {object} target 角色。
 * @returns {number} 版本号。
 */
const storeVersionOf = target => {
    const hook = globalThis.__gandi3Engine;
    if (!hook) return 0;
    if (typeof hook.storeVersion === 'function') {
        const o = originalOf(target);
        return o ? hook.storeVersion(o.id) : 0;
    }
    return typeof hook.version === 'function' ? hook.version() : 0;
};

/**
 * 编辑器装配数据的总版本号：哪个角色的数据改了都加一。播放器里没有宿主，恒 0。
 * @returns {number} 版本号。
 */
const hostVersion = () => {
    const hook = globalThis.__gandi3Engine;
    return hook && typeof hook.version === 'function' ? hook.version() : 0;
};

const hasOwn = Object.prototype.hasOwnProperty;

/**
 * 造型自己那一层的碰撞体表。
 *
 * **空数组也算「有」** —— 它就是「这个造型故意没有碰撞体」的写法，所以这里用
 * undefined（而不是 null / 空表）表示「这一层没写」。存档坏了（不是对象、这一行不是
 * 对象、没有 items）一律当没写，退回物体那一层：编辑器还没发写入的那一版，绝大多数
 * 作品根本没有 `costumes` 这一节。
 * @param {object} store 存档对象。
 * @param {string} costumeName 造型全名（含文件夹）。
 * @returns {Array<object>|undefined} 碰撞体表；undefined = 这一层没写。
 */
const costumeHullsOf = (store, costumeName) => {
    const rows = store && store.costumes;
    // 造型名是用户起的，'constructor' 之类会顺着原型链摸到东西，必须只认自有属性
    if (!rows || typeof rows !== 'object' || !hasOwn.call(rows, costumeName)) return undefined;
    const row = rows[costumeName];
    if (!row || typeof row !== 'object') return undefined;
    const items = row.items;
    if (!items || typeof items !== 'object') return undefined;
    const list = items[HULL_NS];
    return Array.isArray(list) ? list : undefined;
};

/**
 * 物体（文件夹）那一层的碰撞体表。
 * @param {object} store 存档对象。
 * @param {string} objectId 物体 id。
 * @returns {Array<object>|undefined} 碰撞体表；undefined = 这一层没写。
 */
const objectHullsOf = (store, objectId) => {
    const obj = store && store.objects && store.objects[objectId];
    const list = obj && obj.items && obj.items[HULL_NS];
    return Array.isArray(list) ? list : undefined;
};

/**
 * 两层**相加**：物体（文件夹）那一份 ＋ 这张造型自己那一份。
 *
 * 组里配的是这一组共有的（比如整个人的身体框），造型那一层加的是这一帧多出来的
 * （比如攻击帧伸出去的拳头）。相加而不是覆盖，作者就不用在「跟着组」和「自己配」
 * 之间来回切 —— 一张造型要多一块，加一块就是了。
 *
 * 顺序是组在前、造型在后，和编辑器里列出来的顺序一致。
 * `anchors` / `data` 不在此列：刚体那些参数只有物体那一层有。
 * @param {object} store 存档对象。
 * @param {string} objectId 物体 id。
 * @param {string} costumeName 造型全名。
 * @returns {{list: Array<object>|null, fromObjectCount: number, fromCostumeCount: number}} 合并后的表，以及两层各出了几件。
 */
const resolveHulls = (store, objectId, costumeName) => {
    /*
     * 上级链：根目录 → 一级文件夹 → …… → 这张造型所在的那一层。
     * 不给造型名时（老调用）就只看传进来的那个物体，行为不变。
     */
    const chain = costumeName ? folderChain(costumeName) : [objectId || ''];
    let shared = null;
    let g = 0;
    for (let i = 0; i < chain.length; i++) {
        const list = objectHullsOf(store, chain[i]);
        if (list === undefined || list.length === 0) continue;
        g += list.length;
        shared = shared === null ? list : shared.concat(list);
    }
    const own = costumeHullsOf(store, costumeName);
    const c = own === undefined ? 0 : own.length;
    if (shared === null) {
        return own === undefined ?
            {list: null, fromObjectCount: 0, fromCostumeCount: 0} :
            {list: own, fromObjectCount: 0, fromCostumeCount: c};
    }
    if (c === 0) return {list: shared, fromObjectCount: g, fromCostumeCount: 0};
    // 合出来的这个数组会被 resolveOfTarget 记住，形状缓存也按它的地址做键，所以不是每次都拼
    return {list: shared.concat(own), fromObjectCount: g, fromCostumeCount: c};
};

/*
 * 「这只角色现在穿的造型该用哪一份碰撞体」按
 * (存档版本号, 造型序号, 造型名, marks 数组引用, 造型数, store.costumes 引用, 这一行的引用)
 * 记住上一次的答案 —— 中间四项和 host.js 同一套键（换造型 / 改名 / 加删造型都在里面），
 * 最后两项是造型那一层：编辑器改一个造型时**整行换成新对象**，所以比引用就够，不用深比。
 *
 * 版本号那一项管的是**文件夹那几层**：在装配编辑器里新装一个碰撞体，动的是
 * `store.objects[id].items.hull`，上面那几项一个都不变 —— 少了它，第一次问出来的
 * 「这只角色没有碰撞体」会一直用下去，画多少个框都还是逐像素，而且一声不吭。
 * 播放器里没有宿主，版本恒 0，等于这一项不存在。
 */
const idCache = new WeakMap();
const resolveOfTarget = (target, version) => {
    if (!target) return {id: '', list: null, fromObjectCount: 0, fromCostumeCount: 0};
    const v = version === undefined ? storeVersionOf(target) : version;
    const store = storeOf(target);
    const marks = (store && store.marks) || NO_MARKS;
    const sprite = target.sprite;
    const costumes = sprite && sprite.costumes;
    const ci = target.currentCostume || 0;
    const len = costumes ? costumes.length : 0;
    // 引擎存档里造型的键是「全名」（文件夹各级用 // 连上名字），按现在的 folder 字段算出同一个串
    const name = (costumes && costumes[ci] && pathNameOf(costumes[ci])) || '';
    const rows = (store && store.costumes) || null;
    const row = (rows && typeof rows === 'object' && hasOwn.call(rows, name)) ? rows[name] : undefined;
    const hit = idCache.get(target);
    if (hit !== undefined && hit.v === v && hit.ci === ci && hit.name === name && hit.marks === marks &&
        hit.len === len && hit.rows === rows && hit.row === row) {
        return hit;
    }
    const id = objectIdOf(marks, name);
    const got = resolveHulls(store, id, name);
    const entry = {
        v, ci, name, marks, len, rows, row, id,
        list: got.list, fromObjectCount: got.fromObjectCount, fromCostumeCount: got.fromCostumeCount
    };
    idCache.set(target, entry);
    return entry;
};

const objectIdOfTarget = target => resolveOfTarget(target).id;

const num = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
};

/** 本地坐标下把一组点绕原点转 deg 度（顺时针为正，y 向下 —— 和装配编辑器的 `spin` 同义）。 */
const spinInto = (out, pts, deg) => {
    const rad = deg * Math.PI / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i];
        const y = pts[i + 1];
        out[i] = (x * c) - (y * s);
        out[i + 1] = (x * s) + (y * c);
    }
    return out;
};

/* ------------------------------------------------------------------ 凸分解 */

const cross3 = (ax, ay, bx, by, cx, cy) => ((bx - ax) * (cy - ay)) - ((by - ay) * (cx - ax));

/** 有向面积的两倍。用来判方向和退化。 */
const area2 = pts => {
    let s = 0;
    for (let i = 0, n = pts.length; i < n; i += 2) {
        const j = (i + 2) % n;
        s += (pts[i] * pts[j + 1]) - (pts[j] * pts[i + 1]);
    }
    return s;
};

/** 这一圈点是不是凸的（允许共线）。 */
const isConvex = pts => {
    const n = pts.length / 2;
    if (n < 3) return false;
    let sign = 0;
    for (let i = 0; i < n; i++) {
        const a = i * 2;
        const b = ((i + 1) % n) * 2;
        const c = ((i + 2) % n) * 2;
        const z = cross3(pts[a], pts[a + 1], pts[b], pts[b + 1], pts[c], pts[c + 1]);
        if (Math.abs(z) < 1e-9) continue;
        const s = z > 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (sign !== s) return false;
    }
    return sign !== 0;
};

/**
 * 凹多边形切成三角形（耳切）。
 *
 * SAT 只认凸多边形，而作者手画的轮廓经常是凹的。这一步只在读存档时做一次、结果缓存，
 * 不在判定热路径上，所以用最朴实的 O(n²) 耳切就够；切不动（自交之类）时返回 null，
 * 让调用方退回像素判定，而不是给出错的答案。
 * @param {Array<number>} pts 扁平顶点表。
 * @returns {Array<Array<number>>|null} 若干个三角形，失败返回 null。
 */
const earClip = pts => {
    const n = pts.length / 2;
    // 面积为零的轮廓（三点共线之类）没有内部，切出来的块会对任何点都返回命中
    if (n < 3 || Math.abs(area2(pts)) < 1e-9) return null;
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(i);
    // 统一成代数意义上的逆时针（y 向下时视觉上是顺时针，不影响算法）
    if (area2(pts) < 0) idx.reverse();
    const out = [];
    let guard = (n * n) + 16;
    while (idx.length > 3 && guard-- > 0) {
        let clipped = false;
        for (let i = 0; i < idx.length; i++) {
            const i0 = idx[(i + idx.length - 1) % idx.length];
            const i1 = idx[i];
            const i2 = idx[(i + 1) % idx.length];
            const ax = pts[i0 * 2];
            const ay = pts[(i0 * 2) + 1];
            const bx = pts[i1 * 2];
            const by = pts[(i1 * 2) + 1];
            const cx = pts[i2 * 2];
            const cy = pts[(i2 * 2) + 1];
            if (cross3(ax, ay, bx, by, cx, cy) <= 0) continue;
            let ok = true;
            for (let k = 0; k < idx.length && ok; k++) {
                const m = idx[k];
                if (m === i0 || m === i1 || m === i2) continue;
                const px = pts[m * 2];
                const py = pts[(m * 2) + 1];
                if (cross3(ax, ay, bx, by, px, py) >= 0 &&
                    cross3(bx, by, cx, cy, px, py) >= 0 &&
                    cross3(cx, cy, ax, ay, px, py) >= 0) ok = false;
            }
            if (!ok) continue;
            out.push([ax, ay, bx, by, cx, cy]);
            idx.splice(i, 1);
            clipped = true;
            break;
        }
        if (!clipped) return null;
    }
    if (idx.length !== 3) return null;
    out.push([
        pts[idx[0] * 2], pts[(idx[0] * 2) + 1],
        pts[idx[1] * 2], pts[(idx[1] * 2) + 1],
        pts[idx[2] * 2], pts[(idx[2] * 2) + 1]
    ]);
    return out;
};

/* ------------------------------------------------------------------ 读存档 */

/*
 * 退回像素的理由。装配编辑器的碰撞页要把这几个字直接摆给作者看，所以它们既是
 * 诊断也是**路由本身用的返回值** —— 判定只认「有没有形状」，理由是同一次解析顺手
 * 带出来的，不是事后另算一遍。多一份推导就多一种说法，作者会看见「显示形状、实际像素」。
 */
/** 一件碰撞体都没有（没存档 / 没这个物体 / 全是关掉的）。 */
const NO_COLLIDERS = 'no-colliders';
/** 有一件写着「按造型轮廓」：没有几何，整只退回像素。 */
const COSTUME_OUTLINE = 'costume-outline';
/** 多边形点不够、坐标不是数、或者自交切不动。 */
const BAD_POLYGON = 'bad-polygon';
/** 画出来没有面积（零宽零高、顶点共线）。 */
const ZERO_AREA = 'zero-area';
/** 作者自己关掉的那一件。不拖累整只角色，只是不算数。 */
const DISABLED = 'disabled';
/** 这一项根本不是个对象（存档坏了）。运行时直接跳过，也不拖累整只角色。 */
const MALFORMED = 'malformed';

/**
 * 一件碰撞体 → 若干本地形状，**外带读不出来时的理由**。
 *
 * 这是几何解析唯一的一份实现：`shapesOfHull`（路由用）和装配编辑器的碰撞页都从这里出，
 * 所以不可能出现「页面说好、判定说坏」。
 * @param {object} h 合并过默认值的一件碰撞体。
 * @returns {{shapes: Array<object>|null, why: ?string}} 形状表与理由（有形状时 why 为 null）。
 */
const shapesOfHullWhy = h => {
    const dx = num(h.dx, 0);
    const dy = num(h.dy, 0);
    const angle = num(h.angle, 0);
    switch (h.source) {
    case 'circle': {
        /*
         * 圆和椭圆是同一种：`ry` 不给、或者和 `radius` 相等就是正圆，走 CIRCLE 那条
         * 快路径；两个半径不一样就当椭圆，在本地直接切成多边形。
         *
         * 玩家角色的碰撞箱在游戏里十有八九是个竖着的椭圆（脚下窄、身子高），所以这不是
         * 附加功能，是主力形状之一。切多边形而不另加一种形状：椭圆没有「圆心到边距离恒定」
         * 这条性质，圆-圆、圆-胶囊那几个闭式判定全用不上，硬加一种只会让窄相位多一堆分支。
         */
        const r = Math.abs(num(h.radius, 30));
        const ry = h.ry === undefined || h.ry === null ? r : Math.abs(num(h.ry, r));
        if (Math.abs(ry - r) < 1e-9) return {shapes: [{t: CIRCLE, x: dx, y: dy, r}], why: null};
        if (!(r > 0) || !(ry > 0)) return {shapes: null, why: ZERO_AREA};
        return {shapes: [ellipsePoly(dx, dy, r, ry, angle, arcSegments(Math.max(r, ry), 1))], why: null};
    }
    case 'capsule': {
        // 装配编辑器画的是跑道形：短边定半径，长边方向是轴向，整体再转 angle。
        const w = Math.abs(num(h.width, 60));
        const hgt = Math.abs(num(h.height, 60));
        const r = Math.min(w, hgt) / 2;
        const half = Math.max(0, (Math.max(w, hgt) / 2) - r);
        const along = w >= hgt ? [-half, 0, half, 0] : [0, -half, 0, half];
        const p = spinInto([0, 0, 0, 0], along, angle);
        return {
            shapes: [{t: CAPSULE, x0: dx + p[0], y0: dy + p[1], x1: dx + p[2], y1: dy + p[3], r}],
            why: null
        };
    }
    case 'polygon': {
        const raw = h.polygon;
        if (!Array.isArray(raw) || raw.length < 3) return {shapes: null, why: BAD_POLYGON};
        const flat = [];
        for (let i = 0; i < raw.length; i++) {
            const p = raw[i];
            if (!p) return {shapes: null, why: BAD_POLYGON};
            const x = num(Array.isArray(p) ? p[0] : p.x, NaN);
            const y = num(Array.isArray(p) ? p[1] : p.y, NaN);
            if (!Number.isFinite(x) || !Number.isFinite(y)) return {shapes: null, why: BAD_POLYGON};
            flat.push(dx + x, dy + y);
        }
        // 手画的多边形没有 angle（装配编辑器也不给它这一栏）
        if (Math.abs(area2(flat)) < 1e-9) return {shapes: null, why: ZERO_AREA};
        if (isConvex(flat)) return {shapes: [{t: POLY, pts: flat}], why: null};
        const pieces = earClip(flat);
        if (!pieces) return {shapes: null, why: BAD_POLYGON};
        // 切出来的三角形只给判定用。舞台叠加层要画作者画的那一圈（`shapesOnStage` 读
        // outline / part），逐块描边就是一团从顶点散出去的乱线。
        return {shapes: pieces.map((pts, part) => ({t: POLY, pts, outline: flat, part})), why: null};
    }
    case 'costume':
        // 「按造型轮廓」没有几何，整只退回像素判定
        return {shapes: null, why: COSTUME_OUTLINE};
    default: {
        const w = num(h.width, 60) / 2;
        const hh = num(h.height, 60) / 2;
        const pts = spinInto([0, 0, 0, 0, 0, 0, 0, 0], [-w, -hh, w, -hh, w, hh, -w, hh], angle);
        for (let i = 0; i < 8; i += 2) {
            pts[i] += dx;
            pts[i + 1] += dy;
        }
        if (Math.abs(area2(pts)) < 1e-9) return {shapes: null, why: ZERO_AREA};
        return {shapes: [{t: POLY, pts}], why: null};
    }
    }
};

/**
 * 一件碰撞体 → 若干本地形状。看不懂或没有几何的返回 null（调用方据此整只退回像素）。
 * @param {object} h 合并过默认值的一件碰撞体。
 * @returns {Array<object>|null} 本地形状表。
 */
const shapesOfHull = h => shapesOfHullWhy(h).shapes;

/** 一项存档 → 合并过默认值的一件碰撞体。 */
const mergeHull = raw => {
    const h = {};
    for (const k in HULL_DEFAULTS) h[k] = HULL_DEFAULTS[k];
    for (const k in raw) {
        // 下划线开头的是编辑器自己的记号（_locked 之类），运行时一律不看
        if (k.charCodeAt(0) === 95) continue;
        h[k] = raw[k];
    }
    return h;
};

/**
 * 这个物体上启用的碰撞体 → 本地形状表，**外带逐件的账**。
 *
 * `buildLocal`（路由）和 `explainTarget`（碰撞页）都只有这一条路径，区别只有一个
 * `full`：路由遇到第一件读不出来的就可以收工，页面还要把后面几件也标出来给作者看。
 * 两种走法的 `shapes` 完全一样 —— 一旦有一件拦路，结果就是 null，后面算什么都不影响。
 * @param {Array<object>|null} list 已经选好层的碰撞体表。
 * @param {boolean} full 是否把每一件都走完（页面用）。
 * @returns {{shapes: Array<object>|null, items: Array<object>, reason: ?string}} 形状表、逐件的账、理由。
 */
/** 这一件叫什么；没起名就是 null，调用方自己写「第 n 件」。 */
const nameOf = raw => (typeof raw.name === 'string' && raw.name !== '' ? raw.name : null);

const explainList = (list, full) => {
    if (!Array.isArray(list) || list.length === 0) return {shapes: null, items: [], reason: NO_COLLIDERS};
    const out = [];
    const items = full ? [] : null;
    let reason = null;
    for (let i = 0; i < list.length; i++) {
        const raw = list[i];
        if (!raw || typeof raw !== 'object') {
            if (full) items.push({index: i, name: null, source: null, ok: false, why: MALFORMED});
            continue;
        }
        const h = mergeHull(raw);
        if (h.on === false) {
            // 关掉的那一件不算数，但也**不**把整只角色拖回像素 —— 作者按掉它就是这个意思
            if (full) items.push({index: i, name: nameOf(raw), source: h.source, ok: false, why: DISABLED});
            continue;
        }
        const got = shapesOfHullWhy(h);
        // 有一件读不出几何（按造型轮廓 / 画坏了），整只退回像素：
        // 绝不让同一只角色对不同对象用不同语义。
        if (got.shapes === null) {
            if (reason === null) reason = got.why;
            if (!full) return {shapes: null, items: [], reason};
            items.push({index: i, name: nameOf(raw), source: h.source, ok: false, why: got.why});
            continue;
        }
        if (full) items.push({index: i, name: nameOf(raw), source: h.source, ok: true, why: null});
        for (let k = 0; k < got.shapes.length; k++) out.push(got.shapes[k]);
    }
    if (reason !== null) return {shapes: null, items: items || [], reason};
    if (out.length === 0) return {shapes: null, items: items || [], reason: NO_COLLIDERS};
    return {shapes: out, items: items || [], reason: null};
};

/**
 * 这个物体 / 这个造型上启用的碰撞体 → 本地形状表，外带逐件的账。
 * @param {object} store 存档对象。
 * @param {string} objectId 物体 id。
 * @param {boolean} full 是否把每一件都走完（页面用）。
 * @param {string=} costumeName 造型全名；给了就把这张造型自己那一层也加进来。
 * @returns {{shapes: Array<object>|null, items: Array<object>, reason: ?string, fromObjectCount: number, fromCostumeCount: number}} 诊断。
 */
const explainLocal = (store, objectId, full, costumeName) => {
    const got = resolveHulls(store, objectId, costumeName === undefined ? '' : costumeName);
    const out = explainList(got.list, full);
    out.fromObjectCount = got.fromObjectCount;
    out.fromCostumeCount = got.fromCostumeCount;
    return out;
};

/**
 * 这个物体 / 这个造型上启用的碰撞体 → 本地形状表。
 * @param {object} store 存档对象。
 * @param {string} objectId 物体 id。
 * @param {string=} costumeName 造型全名；给了就先看造型自己那一层。
 * @returns {Array<object>|null} 本地形状表；null = 这只角色不走快路径。
 */
const buildLocal = (store, objectId, costumeName) => explainLocal(store, objectId, false, costumeName).shapes;

/* --------------------------------------------------- 非等比缩放下的圆和胶囊 */

/*
 * 角色可以被**非等比**缩放（`size2d` 是 [宽%, 高%]，比如拉成 200% 宽 50% 高）。
 * 两个轴缩得不一样时，圆画出来是椭圆、胶囊画出来两头是椭圆帽 —— 再按圆和胶囊判
 * 就和作者在舞台上看见的对不上。物理那边（gandi-engine `physics/src/geometry.js`
 * 的 `shapePieces`）遇到这种情况就把圆换成多边形，这里照做，判据也照抄它那一行。
 *
 * 只在真的不等比时换：圆-圆判定是七八纳秒的事，换成多边形要贵一个量级，而绝大多数
 * 角色是等比的 —— 为了「统一」让所有人付这笔钱是亏的。
 */

/** 等比的判据，和 physics `shapePieces` 里那一行同一个数。 */
const ISO_EPS = 1e-9;
/**
 * 折线代替圆弧的最大矢高（舞台单位）。一个舞台像素，和舞台叠加层画的那条椭圆对不上
 * 的部分肉眼看不出来。
 */
const SAG_TOL = 1;
/**
 * 圆的分段数下限 / 上限。
 *
 * 上限是给 SAT 的预算，不是画质预算：窄相的凸-凸是 O(n·m)，两个 32 边形**叠在一起**
 * （包围盒挡不住、必须走完所有分离轴）要 17 µs，64 边形是 80 µs —— 顶点翻倍，代价翻四倍。
 * 32 段在 1 px 矢高下够画到半径 205 的圆，比整个舞台还大的碰撞体才会看出一点棱角。
 */
const MIN_SEG = 12;
const MAX_SEG = 32;

/**
 * 两个轴缩得一样吗（带符号翻转也算一样：镜像不改变圆的形状）。
 * @param {number} sx 横向缩放。
 * @param {number} sy 纵向缩放。
 * @returns {boolean} 等比。
 */
const isIsotropic = (sx, sy) => Math.abs(Math.abs(sx) - Math.abs(sy)) < ISO_EPS;

/**
 * 角色的两个轴各自的缩放。
 *
 * 和 gandi-engine `fx-core/src/host.js` 的 `scaleOf` 同一套语义（`size2d` 不可用时
 * 退回 `size`）—— 两边算出来的位置必须分毫不差，不然碰撞体和舞台上画的框对不上。
 * @param {object} target RenderedTarget。
 * @returns {Array<number>} [sx, sy]。
 */
const scaleOf = target => {
    const two = target && target.size2d;
    if (Array.isArray(two) && two.length === 2 &&
        Number.isFinite(two[0]) && Number.isFinite(two[1]) && (two[0] || two[1])) {
        return [two[0] / 100, two[1] / 100];
    }
    const one = (target && typeof target.size === 'number' ? target.size : 100) / 100;
    return [one, one];
};

/**
 * 半径为 r 的圆在舞台上要切成几段。
 *
 * 按矢高定：段数太少，拉得很大的圆会看出棱角；写死一个数的话，小圆又在白付顶点的钱。
 * @param {number} r 本地半径。
 * @param {number} s 舞台上更大的那个轴的缩放。
 * @returns {number} 段数。
 */
const arcSegments = (r, s) => {
    const radius = Math.abs(r) * Math.abs(s);
    if (!(radius > SAG_TOL)) return MIN_SEG;
    const n = Math.ceil(Math.PI / Math.acos(1 - (SAG_TOL / radius)));
    if (n < MIN_SEG) return MIN_SEG;
    return n > MAX_SEG ? MAX_SEG : n;
};

/** 圆 → 本地正多边形。仿射变换会把它压成椭圆，和物理 `circleLoop` 再 `transform` 同义。 */
const circlePoly = (s, n) => {
    const pts = new Array(n * 2);
    for (let i = 0; i < n; i++) {
        const th = (i / n) * Math.PI * 2;
        pts[i * 2] = s.x + (s.r * Math.cos(th));
        pts[(i * 2) + 1] = s.y + (s.r * Math.sin(th));
    }
    return {t: POLY, pts};
};

/** 椭圆 → 本地多边形（先按两个半径取点，再整体转 deg 度）。 */
const ellipsePoly = (x, y, rx, ry, deg, seg) => {
    /*
     * 顶点数取 4 的倍数：这样 0 / 90 / 180 / 270 四个点一定在采样点上，两个半径就是
     * 画出来的实际半径。不取整的话最上面那一点可能落在两个采样点之间，椭圆比作者填的
     * 数矮一点点 —— 数对不上是很难查的那类问题。
     */
    const n = Math.max(MIN_SEG, Math.min(MAX_SEG, Math.ceil(seg / 4) * 4));
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const sn = Math.sin(rad);
    const pts = new Array(n * 2);
    for (let i = 0; i < n; i++) {
        const th = (i / n) * Math.PI * 2;
        const ax = rx * Math.cos(th);
        const ay = ry * Math.sin(th);
        pts[i * 2] = x + (ax * c) - (ay * sn);
        pts[(i * 2) + 1] = y + (ax * sn) + (ay * c);
    }
    return {t: POLY, pts};
};

/** 胶囊 → 本地跑道形多边形：两头各半个圆弧，中间直接连上。 */
const capsulePoly = (s, m) => {
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    // 两端重合的胶囊就是个圆，按圆切 —— 照跑道形切会切出一串重复顶点
    if (((dx * dx) + (dy * dy)) < 1e-18) return circlePoly({x: s.x0, y: s.y0, r: s.r}, m * 2);
    const ang = Math.atan2(dy, dx);
    const pts = new Array((m + 1) * 4);
    let w = 0;
    for (let i = 0; i <= m; i++) {
        const th = ang - (Math.PI / 2) + ((i / m) * Math.PI);
        pts[w++] = s.x1 + (s.r * Math.cos(th));
        pts[w++] = s.y1 + (s.r * Math.sin(th));
    }
    for (let i = 0; i <= m; i++) {
        const th = ang + (Math.PI / 2) + ((i / m) * Math.PI);
        pts[w++] = s.x0 + (s.r * Math.cos(th));
        pts[w++] = s.y0 + (s.r * Math.sin(th));
    }
    return {t: POLY, pts};
};

/**
 * 非等比缩放下，把本地形状表里的圆和胶囊换成多边形。
 *
 * 换的是**本地**形状：后面那一步仿射本来就带着 sx/sy，正多边形过一遍就成了椭圆，
 * 和物理 `shapePieces` 先 `circleLoop` 再 `transform` 是同一个东西。
 *
 * 半径为零的那些原样留着：它们本来就是一个点 / 一条线段，换成多边形反而会得到一圈
 * 重合的顶点，那种多边形对**任何**点都返回命中。
 * @param {Array<object>} local 本地形状表。
 * @param {number} sx 横向缩放。
 * @param {number} sy 纵向缩放。
 * @returns {Array<object>} 换过的表；没有圆和胶囊时原样返回入参。
 */
const degenerateAniso = (local, sx, sy) => {
    let need = false;
    for (let i = 0; i < local.length; i++) {
        const s = local[i];
        if ((s.t === CIRCLE || s.t === CAPSULE) && s.r > 0) {
            need = true;
            break;
        }
    }
    if (!need) return local;
    const big = Math.max(Math.abs(sx), Math.abs(sy));
    const out = new Array(local.length);
    for (let i = 0; i < local.length; i++) {
        const s = local[i];
        if (s.t === CIRCLE && s.r > 0) out[i] = circlePoly(s, arcSegments(s.r, big));
        else if (s.t === CAPSULE && s.r > 0) out[i] = capsulePoly(s, Math.ceil(arcSegments(s.r, big) / 2));
        else out[i] = s;
    }
    return out;
};

/*
 * 本地形状表按 (碰撞体表那个数组的引用, 存档版本) 缓存。
 *
 * 直接拿数组当键，是因为「该用哪一份」已经由 resolveOfTarget 定了：两层里选中的那
 * 一份换了（编辑器整行换新对象、切到另一个造型、作品重载），键自然就换了，不会出现
 * 「同一个物体下两个造型互相读到对方形状」那种静默错账。挂在 WeakMap 上，换掉的旧表
 * 跟着存档一起被回收。
 */
const localCache = new WeakMap();

/**
 * 这只角色现在（按当前造型）该用的本地形状表。
 * @param {object} target RenderedTarget。
 * @returns {Array<object>|null} 本地形状表；null = 走像素判定。
 */
const localShapesOf = target => {
    const store = storeOf(target);
    if (!store) return null;
    // 版本号两处都要，问一次用两处
    const v = storeVersionOf(target);
    const r = resolveOfTarget(target, v);
    if (r.list === null) return null;
    const hit = localCache.get(r.list);
    if (hit !== undefined && hit.v === v) return hit.shapes;
    const shapes = explainList(r.list, false).shapes;
    localCache.set(r.list, {v, shapes});
    return shapes;
};

/**
 * 这只角色的存档里有没有引擎那一节。
 *
 * 纯像素的作品每问一次都要先过这里，所以它必须只有两次属性读取、零分配：没有这一节
 * 的作品从此一步都不会走进形状那条路，回归风险和开销都是零。
 * @param {object} target RenderedTarget。
 * @returns {boolean} 有存档。
 */
const hasStore = target => storeOf(target) !== null;

/**
 * 这只角色到底走形状还是走像素，以及是哪一件碰撞体让它走了像素。
 *
 * 给装配编辑器的碰撞页用（`Runtime.getCollisionMode`）。走的是和 `localShapesOf`
 * 同一套 `storeOf` / `objectIdOfTarget` / `explainLocal`，所以它说「形状」的时候
 * `touching sprite?` 一定也走形状 —— 这正是页面自己按数据猜做不到的事。
 *
 * 不进缓存：一来它只在编辑器重绘时调用，二来再加一份缓存就多一处要失效的地方。
 *
 * 给了 `costumeName` 就按那一张算，而不是角色现在穿的那张 —— 装配编辑器里看的
 * 常常不是舞台上穿着的那一张，不区分的话页面会拿另一张的账去说这一张。
 * @param {object} target RenderedTarget（可以是 null / 克隆体 / 舞台）。
 * @param {string=} costumeName 造型全名；不给就用角色现在穿的那张。
 * @returns {{shapes: Array<object>|null, items: Array<object>, reason: ?string, fromObjectCount: number, fromCostumeCount: number}} 形状表、逐件的账、理由、两层各出了几件。
 */
const explainTarget = (target, costumeName) => {
    const store = storeOf(target);
    if (!store) return {shapes: null, items: [], reason: NO_COLLIDERS, fromObjectCount: 0, fromCostumeCount: 0};
    let got;
    if (typeof costumeName === 'string' && costumeName !== '') {
        const marks = store.marks || NO_MARKS;
        got = resolveHulls(store, objectIdOf(marks, costumeName), costumeName);
    } else {
        got = resolveOfTarget(target);
    }
    const out = explainList(got.list, true);
    out.fromObjectCount = got.fromObjectCount;
    out.fromCostumeCount = got.fromCostumeCount;
    return out;
};

module.exports = {
    hasStore,
    CIRCLE, CAPSULE, POLY,
    HULL_DEFAULTS,
    STORE_KEY,
    localShapesOf,
    explainTarget,
    scaleOf,
    isIsotropic,
    degenerateAniso,
    ISO_EPS, SAG_TOL, MIN_SEG, MAX_SEG,
    objectIdOfTarget,
    storeVersionOf,
    hostVersion,
    NO_COLLIDERS, COSTUME_OUTLINE, BAD_POLYGON, ZERO_AREA, DISABLED, MALFORMED,
    // 单元测试要直接戳这几个
    _shapesOfHull: shapesOfHull,
    _earClip: earClip,
    _isConvex: isConvex,
    _buildLocal: buildLocal,
    _explainLocal: explainLocal,
    _resolveHulls: resolveHulls,
    _arcSegments: arcSegments,
    _circlePoly: circlePoly,
    _ellipsePoly: ellipsePoly,
    _capsulePoly: capsulePoly
};
