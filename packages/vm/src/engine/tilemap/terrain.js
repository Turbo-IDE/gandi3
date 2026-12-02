/*
 * 地形：自动拼接。
 *
 * 「这一格是草地」是一层意思，边角用哪一块瓦片由这里查表决定。地形定义在图块集上：
 *   {id, name, mode, tiles, outside, joins, at}
 * tiles 是 {瓦片号: 掩码}：这种地形用到的每一块瓦片，各是哪种连接（照 Godot 的地形、Tiled 的 Wang 集，
 * 连接记在每块瓦片上，素材怎么排都行）。模板（TEMPLATES）只是一键把一片瓦片的掩码填好的预设。
 *
 * 老作品没有 tiles，只有 at：模板在图块集里左上角那一块的瓦片号，按 mode 的固定排法推出每块的掩码
 * （expandLegacy）。存档两样都写，没更新的播放器照旧按 at 读。
 *
 * 缺某种连接时选最接近的那块（pick）：边比角重要，对不上的位按分量扣分，扣得最少的胜出。
 *
 * 三种匹配方式（「掩码」是这一格周围哪些地方也是同一种地形）：
 *   edge    四边，16 块，4×4。掩码位：上 1、右 2、下 4、左 8。适合路、管道、平台。
 *   corner  四角，15 块，4×4（右下角那格空着）。掩码位：左上 1、右上 2、左下 4、右下 8，说的是
 *           格子的四个角落在不在这片地形里。适合草地、水岸这种成片的地面，边缘是圆的。
 *   blob    整套，47 块，7×7。八个方向都看（角只在两条邻边都在时才算）。适合有内角的墙体。
 *
 * 不另存一层「这一格是什么地形」：格子里放的是哪块瓦片，反查一下就知道它属于哪种地形、是哪种
 * 邻接。所以拼出来的结果就是普通瓦片，读档不用重算，手工改一格也不会和地形数据对不上。
 *
 * 地形还可以带一份「也算同一种」的瓦片（joins）：它们不是模板里的块、自己不会被重拼，但旁边的
 * 地形把它们当自己人，不朝它们画边。斜坡接在地面上、地面那一侧就不会多出一道草皮。只对四边和
 * 整套有用。
 *
 * 同一种邻接在模板里出现不止一次时（整套模板里有几格是重复的），它们是同一种情况的不同画法，
 * 按格子坐标的哈希挑一块 —— 同一个位置永远是同一块。
 */
const uid = require('../../util/uid');
const {makeCell, INDEX_MASK, SLOT_SHIFT, SLOT_MASK} = require('./tile-layer');

/** 四边：列管左右连不连，行管上下连不连。整片读起来是一个单块、一横条、一竖条和一个 3×3 的方块。 */
const EDGE_MASKS = [];
for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
        EDGE_MASKS.push(
            (y === 2 || y === 3 ? 1 : 0) | (x === 1 || x === 2 ? 2 : 0) |
            (y === 1 || y === 2 ? 4 : 0) | (x === 2 || x === 3 ? 8 : 0));
    }
}

/**
 * 四角：一张 5×5 的顶点图，相邻格子共用的角是同一个顶点，所以整片能画成一幅连着的画：
 *   #....
 *   .##.#
 *   .####
 *   #.#..
 *   #....
 */
const CORNER_MASKS = [9, 12, 4, 8, 10, 15, 13, 14, 6, 11, 7, 3, 5, 2, 1, 0];

/** 整套：通行的 7×7 排法。位：上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128。 */
const BLOB_MASKS = [
    0, 4, 92, 124, 116, 80, 0,
    16, 20, 87, 223, 241, 21, 64,
    29, 117, 85, 71, 221, 125, 112,
    31, 253, 113, 28, 127, 247, 209,
    23, 199, 213, 95, 255, 245, 81,
    5, 84, 93, 119, 215, 193, 17,
    0, 1, 7, 197, 69, 68, 65
];

const MODES = {
    edge: {width: 4, height: 4, masks: EDGE_MASKS, full: 15, count: 16},
    corner: {width: 4, height: 4, masks: CORNER_MASKS, full: 15, count: 15},
    blob: {width: 7, height: 7, masks: BLOB_MASKS, full: 255, count: 47}
};

/**
 * 选最接近的那块时每一位有多重：边（上下左右）比角重。整套模式里边是 1、4、16、64，角是 2、8、32、128；
 * 四边模式四位都是边；四角模式四位都是角。
 */
const WEIGHTS = {
    edge: [[1, 4], [2, 4], [4, 4], [8, 4]],
    corner: [[1, 1], [2, 1], [4, 1], [8, 1]],
    blob: [[1, 4], [2, 1], [4, 4], [8, 1], [16, 4], [32, 1], [64, 4], [128, 1]]
};

/**
 * 内置模板：一片瓦片的相对位置 → 掩码。套用模板就是把框住的那片按这张表写进 terrain.tiles。
 * id 一旦上线不能改（编辑器按它记住作者上次用的是哪种）；名字和说明在编辑器里翻译。
 *
 *   nine        九宫格 3×3：四角、四边、中间。没有内角，内角处按 pick 选最接近的（中间那块，只差一个角）
 *   nine-inner  九宫格加内角 5×3：左边 3×3 是九宫格，右上 2×2 是四个内角，缺口朝 2×2 的中心
 *   strip-h     横条 3×1：左端、中段、右端（横版的平台）
 *   strip-h4    横条加单块 4×1：左端、中段、右端、单独一块
 *   strip-v     竖条 1×3：上端、中段、下端（柱子、梯子）
 *   corner      四角 4×4（15 块），edge 四边 4×4（16 块），blob 整套 7×7（47 块）：老的三种排法
 */
const fromLayout = (id, mode) => {
    const layout = MODES[mode];
    const cells = [];
    for (let i = 0; i < layout.masks.length; i++) {
        // 四角模板里掩码 0 是「四个角都不在」，就是空，不占瓦片
        if (mode === 'corner' && layout.masks[i] === 0) continue;
        cells.push([i % layout.width, Math.floor(i / layout.width), layout.masks[i]]);
    }
    return {id, mode, width: layout.width, height: layout.height, cells};
};
const grid = (id, mode, width, rows) => {
    const cells = [];
    rows.forEach((row, y) => row.forEach((mask, x) => {
        if (mask !== null) cells.push([x, y, mask]);
    }));
    return {id, mode, width, height: rows.length, cells};
};
const TEMPLATES = [
    grid('nine', 'blob', 3, [[28, 124, 112], [31, 255, 241], [7, 199, 193]]),
    grid('nine-inner', 'blob', 5, [[28, 124, 112, 247, 223], [31, 255, 241, 253, 127], [7, 199, 193, null, null]]),
    grid('strip-h', 'edge', 3, [[2, 10, 8]]),
    grid('strip-h4', 'edge', 4, [[2, 10, 8, 0]]),
    grid('strip-v', 'edge', 1, [[4], [5], [1]]),
    fromLayout('corner', 'corner'),
    fromLayout('edge', 'edge'),
    fromLayout('blob', 'blob')
];

/**
 * 把一个模板放在第 at 块（左上角）上，得到 {瓦片号: 掩码}。伸出图块集的格子不要。
 * @param {object} template TEMPLATES 里的一项，或者作者存的同样形状的模板。
 * @param {number} at 左上角的瓦片号。
 * @param {number} columns 图块集的列数。
 * @param {number} count 图块集一共几块。
 * @returns {object} {瓦片号: 掩码}。
 */
const placeTemplate = (template, at, columns, count) => {
    const tiles = {};
    if (!(columns > 0)) return tiles;
    const col0 = (at - 1) % columns;
    const row0 = Math.floor((at - 1) / columns);
    for (const [dx, dy, mask] of template.cells) {
        const col = col0 + dx;
        if (col >= columns) continue;
        const index = ((row0 + dy) * columns) + col + 1;
        if (index < 1 || index > count) continue;
        if (!(index in tiles)) tiles[index] = mask;
    }
    return tiles;
};

/**
 * 老作品的地形（只有 at、没有 tiles）：按 mode 的固定排法推出来的 {瓦片号: 掩码}。
 * 同一块瓦片在老规则里也只取第一次出现的掩码，和以前的查表逐块一样。
 * @param {object} terrain 地形。
 * @param {number} columns 图块集的列数。
 * @param {number} count 图块集一共几块。
 * @returns {object} {瓦片号: 掩码}。
 */
const expandLegacy = (terrain, columns, count) => {
    if (!MODES[terrain.mode]) return {};
    return placeTemplate(fromLayout(terrain.mode, terrain.mode), terrain.at, columns, count);
};

/**
 * 这种地形实际用的 {瓦片号: 掩码}：写了 tiles 就是它，否则按 at 推。
 * @param {object} terrain 地形。
 * @param {number} columns 图块集的列数。
 * @param {number} count 图块集一共几块。
 * @returns {object} {瓦片号: 掩码}。
 */
const tilesOfTerrain = (terrain, columns, count) => (terrain.tiles ? terrain.tiles : expandLegacy(terrain, columns, count));

/** 八邻 → 整套模板认的掩码：角只在两条邻边都在时才算。 */
const reduceBlob = n => {
    let m = n & (1 | 4 | 16 | 64);
    if ((n & 2) && (n & 1) && (n & 4)) m |= 2;
    if ((n & 8) && (n & 4) && (n & 16)) m |= 8;
    if ((n & 32) && (n & 16) && (n & 64)) m |= 32;
    if ((n & 128) && (n & 64) && (n & 1)) m |= 128;
    return m;
};

const hash = (c, r) => {
    let h = Math.imul(c, 73856093) ^ Math.imul(r, 19349663);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
};

/**
 * 新建一条地形定义。
 * @param {object} options {id, name, mode, tiles, at, outside, joins}。
 * @returns {object} 地形。
 */
/**
 * 收拾 {瓦片号: 掩码}：号是正整数，掩码是 0–255 的整数；别的丢掉。
 * @param {*} tiles 传进来的值。
 * @returns {?object} 收拾好的；不是对象就是 null（老作品，按 at 推）。
 */
const cleanTiles = tiles => {
    if (!tiles || typeof tiles !== 'object' || Array.isArray(tiles)) return null;
    const out = {};
    for (const key of Object.keys(tiles)) {
        const index = Number(key);
        const mask = Number(tiles[key]);
        if (Number.isInteger(index) && index >= 1 && Number.isInteger(mask) && mask >= 0 && mask <= 255) out[index] = mask;
    }
    return out;
};

const makeTerrain = (options = {}) => ({
    id: options.id || uid(),
    name: String(options.name || '地形'),
    mode: MODES[options.mode] ? options.mode : 'corner',
    at: Math.max(1, Math.round(Number(options.at) || 1)),
    // {瓦片号: 掩码}；null 是老作品，按 at 和固定排法推
    tiles: cleanTiles(options.tiles),
    // 地图外面算不算同一种地形：算，地图边上就不出现边框
    outside: options.outside === 'empty' ? 'empty' : 'same',
    // 也算同一种的瓦片号
    joins: Array.isArray(options.joins) ?
        Array.from(new Set(options.joins.map(Number).filter(n => Number.isInteger(n) && n >= 1))) : []
});

/**
 * 一套图块集的地形查表，按图块集现在的列数和图建好后缓存在图块集上。
 * @param {Tileset} tileset 图块集。
 * @returns {{byIndex: Map<number, {terrain: object, mask: number}>, tiles: Map<string, Map<number, Array<number>>>,
 *     missing: Map<string, Array<number>>, joined: Map<number, Set<object>>}} byIndex 瓦片号 → 它是哪种地形的哪种邻接；
 *     tiles 地形 id → 掩码 → 瓦片号；missing 地形 id → 模板里缺的掩码；joined 瓦片号 → 把它当自己人的那几种地形。
 */
const tableOf = tileset => {
    const terrains = tileset.terrains || [];
    const atlas = tileset.atlas;
    const key = `${tileset.columns}|${tileset.count}|${atlas ? atlas.version : -1}|${tileset.terrainRevision || 0}`;
    if (tileset._terrainTable && tileset._terrainKey === key) return tileset._terrainTable;
    const byIndex = new Map();
    const tiles = new Map();
    const missing = new Map();
    const joined = new Map();
    const columns = tileset.columns;
    for (const terrain of terrains) {
        const mode = MODES[terrain.mode];
        const map = new Map();
        const lacks = [];
        tiles.set(terrain.id, map);
        missing.set(terrain.id, lacks);
        for (const index of terrain.joins || []) {
            if (!joined.has(index)) joined.set(index, new Set());
            joined.get(index).add(terrain);
        }
        if (!mode || !(columns > 0)) continue;
        const own = tilesOfTerrain(terrain, columns, tileset.count);
        const wanted = new Set();
        if (!terrain.tiles) {
            // 老作品：伸出图块集的那几格也算缺，和以前一样
            for (const mask of mode.masks) {
                if (!(terrain.mode === 'corner' && mask === 0)) wanted.add(mask);
            }
        }
        for (const key of Object.keys(own)) {
            const index = Number(key);
            // 整套模式的角只在两条邻边都连着时才算：作者点出来的多余的角在这里收掉，查表才对得上
            const mask = terrain.mode === 'blob' ? reduceBlob(own[key]) : own[key];
            // 四角模式里掩码 0 是空，不占瓦片
            if (terrain.mode === 'corner' && mask === 0) continue;
            wanted.add(mask);
            if (index > tileset.count) continue;
            // 全透明的格子当作没画
            if (atlas && atlas.blank && atlas.blank[index] === 1) continue;
            if (!map.has(mask)) map.set(mask, []);
            map.get(mask).push(index);
            // 一块瓦片只归先定义的那种地形
            if (!byIndex.has(index)) byIndex.set(index, {terrain, mask});
        }
        // 缺的：这种地形说要有、但那几块还没画的连接
        for (const mask of wanted) {
            if (!map.has(mask)) lacks.push(mask);
        }
    }
    tileset._terrainTable = {byIndex, tiles, missing, joined};
    tileset._terrainKey = key;
    return tileset._terrainTable;
};

/** 每张「掩码 → 瓦片号」查表各自记着「要这种连接时最接近的是哪几块」；查表重建了缓存跟着没。 */
const nearestCache = new WeakMap();

/**
 * 要的这种连接没画时，最接近的是哪几块：每一位对不上就扣它的分量（边 4、角 1），扣得最少的那几种掩码的
 * 瓦片都算（同分的按格子位置挑一块）。照 Godot 的地形：只画了横条的平台，单独一格时取一块端头，不是空着；
 * 只画了九宫格的地形，内角处取只差一个角的中间那块。
 * @param {Map<number, Array<number>>} map 掩码 → 瓦片号。
 * @param {string} modeName 匹配方式。
 * @param {number} mask 要的掩码。
 * @returns {Array<number>} 瓦片号；一块都没有是空的。
 */
const nearest = (map, modeName, mask) => {
    let cache = nearestCache.get(map);
    if (!cache) {
        cache = new Map();
        nearestCache.set(map, cache);
    }
    const hit = cache.get(mask);
    if (hit) return hit;
    const weights = WEIGHTS[modeName] || WEIGHTS.blob;
    let best = Infinity;
    let list = [];
    for (const [have, tiles] of map) {
        let cost = 0;
        for (const [bit, weight] of weights) {
            if ((have & bit) !== (mask & bit)) cost += weight;
        }
        if (cost < best) {
            best = cost;
            list = tiles.slice();
        } else if (cost === best) {
            list = list.concat(tiles);
        }
    }
    cache.set(mask, list);
    return list;
};

/**
 * 这种邻接用哪块瓦片：有就用它（几块同样连接的按格子位置挑），没有就用最接近的。
 * @param {Map<number, Array<number>>} map 掩码 → 瓦片号。
 * @param {string} modeName 匹配方式。
 * @param {number} mask 掩码。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {number} 瓦片号；这种地形一块瓦片都没有时是 0。
 */
const pick = (map, modeName, mask, c, r) => {
    const list = map.get(mask) || nearest(map, modeName, mask);
    if (!list || list.length === 0) return 0;
    return list.length === 1 ? list[0] : list[hash(c, r) % list.length];
};

/**
 * 把一批格子设成（或擦掉）一种地形后，要改哪些格子、改成什么。只算不写。
 * @param {function(number, number): number} read 读一个格子现在的值。
 * @param {Tileset} tileset 地形所在的图块集。
 * @param {object} terrain 地形。
 * @param {number} slot 这套图块集在地图里的槽。
 * @param {Array<Array<number>>} points 要改的位置 [[列, 行], …]。四角模板下 `vertices` 为真时这些是
 *     格子的角（第 列 条竖线和第 行 条横线的交点），否则是格子，一格带上它的四个角。
 * @param {?boolean} on true 设成这种地形，false 擦掉；null 是这些位置刚被别的东西改过（画了一块普通
 *     瓦片、擦掉一格），只让旁边属于这种地形的格子照着重拼。
 * @param {{cols: number, rows: number}} size 地图的名义大小（「地图外面算同类」要用）。
 * @param {boolean} [vertices=false] points 是不是角。
 * @returns {Array<Array<number>>} [[列, 行, 新值], …]，只有真的要变的。
 */
const terrainEdits = (read, tileset, terrain, slot, points, on, size, vertices = false) => {
    const mode = MODES[terrain.mode];
    const table = tableOf(tileset);
    const map = table.tiles.get(terrain.id);
    const edits = [];
    if (!mode || !map || map.size === 0) return edits;
    const byIndex = table.byIndex;
    const key = (c, r) => `${c},${r}`;
    /** 这一格现在是不是这种地形，是的话是哪种邻接；不是返回 -1。 */
    const maskAt = (c, r) => {
        const cell = read(c, r);
        if (cell === 0 || ((cell >>> SLOT_SHIFT) & SLOT_MASK) !== slot) return -1;
        const found = byIndex.get(cell & INDEX_MASK);
        return found && found.terrain === terrain ? found.mask : -1;
    };
    const emit = (c, r, value) => {
        if (read(c, r) !== value) edits.push([c, r, value]);
    };

    if (terrain.mode === 'corner') {
        if (on === null) return edits;
        // 角的开关
        const corners = new Map();
        for (const [c, r] of points) {
            if (vertices) {
                corners.set(key(c, r), on);
            } else {
                corners.set(key(c, r), on);
                corners.set(key(c + 1, r), on);
                corners.set(key(c, r + 1), on);
                corners.set(key(c + 1, r + 1), on);
            }
        }
        const done = new Set();
        for (const text of corners.keys()) {
            const [vx, vy] = text.split(',').map(Number);
            // 一个角挨着四个格子
            for (let dy = -1; dy <= 0; dy++) {
                for (let dx = -1; dx <= 0; dx++) {
                    const c = vx + dx;
                    const r = vy + dy;
                    const k = key(c, r);
                    if (done.has(k)) continue;
                    done.add(k);
                    const current = maskAt(c, r);
                    let mask = current < 0 ? 0 : current;
                    const apply = (bit, x, y) => {
                        const state = corners.get(key(x, y));
                        if (state === true) mask |= bit;
                        else if (state === false) mask &= ~bit;
                    };
                    apply(1, c, r);
                    apply(2, c + 1, r);
                    apply(4, c, r + 1);
                    apply(8, c + 1, r + 1);
                    if (mask === 0) {
                        // 四个角都不在了：是这种地形的才擦，别的瓦片不动
                        if (current >= 0) emit(c, r, 0);
                    } else if (mask !== current) {
                        const index = pick(map, terrain.mode, mask, c, r);
                        if (index) emit(c, r, makeCell(index, slot));
                    }
                }
            }
        }
        return edits;
    }

    // 四边、整套：成员是格子
    const override = new Map();
    if (on !== null) {
        for (const [c, r] of points) override.set(key(c, r), on);
    }
    const outside = terrain.outside !== 'empty';
    const joined = table.joined;
    const inside = (c, r) => c >= 0 && r >= 0 && c < size.cols && r < size.rows;
    /*
     * (c, r) 这一格算不算这种地形，问的是 (fc, fr) 那一格的邻居。画着这种地形的格子永远算，不管在不在地图的
     * 名义大小里：地图没有边，作者常在负坐标、名义大小外面画，以前先判「在地图外」就把那里画好的邻居全当成空，
     * 每一格都拼成孤零零的一块。「地图外」只管名义大小外面的空格，而且只对贴着边、本身在里面的那一格起作用。
     */
    const member = (c, r, fc, fr) => {
        const state = override.get(key(c, r));
        if (typeof state === 'boolean') return state;
        if (maskAt(c, r) >= 0) return true;
        // 「也算同一种」的瓦片：旁边的地形不朝它画边
        if (joined.size > 0) {
            const cell = read(c, r);
            if (cell !== 0 && ((cell >>> SLOT_SHIFT) & SLOT_MASK) === slot) {
                const owners = joined.get(cell & INDEX_MASK);
                if (owners && owners.has(terrain)) return true;
            }
        }
        if (!inside(c, r) && inside(fc, fr) && read(c, r) === 0) return outside;
        return false;
    };
    const blob = terrain.mode === 'blob';
    const done = new Set();
    const centres = on === null ? points : Array.from(override.keys(), text => text.split(',').map(Number));
    for (const [pc, pr] of centres) {
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const c = pc + dx;
                const r = pr + dy;
                const k = key(c, r);
                if (done.has(k)) continue;
                done.add(k);
                const state = override.get(k);
                if (state === false) {
                    if (maskAt(c, r) >= 0) emit(c, r, 0);
                    continue;
                }
                // 没点到的格子：是这种地形才跟着改
                if (state !== true && maskAt(c, r) < 0) continue;
                const n = member(c, r - 1, c, r) ? 1 : 0;
                const e = member(c + 1, r, c, r) ? 1 : 0;
                const s = member(c, r + 1, c, r) ? 1 : 0;
                const w = member(c - 1, r, c, r) ? 1 : 0;
                let mask;
                if (blob) {
                    mask = reduceBlob(n | (member(c + 1, r - 1, c, r) ? 2 : 0) | (e << 2) | (member(c + 1, r + 1, c, r) ? 8 : 0) |
                        (s << 4) | (member(c - 1, r + 1, c, r) ? 32 : 0) | (w << 6) | (member(c - 1, r - 1, c, r) ? 128 : 0));
                } else {
                    mask = n | (e << 1) | (s << 2) | (w << 3);
                }
                // 已经是这种邻接的不动：模板里有几块同样邻接的画法时，不要每画一笔都把旁边的换一块
                if (state !== true && maskAt(c, r) === mask) continue;
                const index = pick(map, terrain.mode, mask, c, r);
                if (index) emit(c, r, makeCell(index, slot));
            }
        }
    }
    return edits;
};

/**
 * 四面都连着的那块（大片填充时整片铺它）：没画就是最接近的。
 * @param {Tileset} tileset 图块集。
 * @param {object} terrain 地形。
 * @param {number} [c=0] 列（几块同样连接的按位置挑）。
 * @param {number} [r=0] 行。
 * @returns {number} 瓦片号；一块都没有是 0。
 */
const fullTileOf = (tileset, terrain, c = 0, r = 0) => {
    const mode = MODES[terrain.mode];
    const map = mode ? tableOf(tileset).tiles.get(terrain.id) : null;
    return map && map.size ? pick(map, terrain.mode, mode.full, c, r) : 0;
};

module.exports = {
    MODES, TEMPLATES, fullTileOf, makeTerrain, tableOf, terrainEdits, reduceBlob, placeTemplate, expandLegacy, tilesOfTerrain, nearest
};
