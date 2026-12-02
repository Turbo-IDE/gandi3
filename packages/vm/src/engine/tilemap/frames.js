/**
 * 瓦片动画的帧：一块会动的瓦片轮着画哪几块。整个系统（渲染器的图集、取色和碰到颜色、编辑器的预览和
 * 瓦片集面板、CLI 的校验）都从这里取，排列规则只有这一份。
 *
 * 两种写法：
 *
 * - 线性（旧的，1×1 的瓦片）：第 k 帧是「首块号 + k × step」。会动的自动图块（每帧是一整套模板）
 *   靠 step 跳过一整套。
 * - 二维（照 Godot 的 TileSetAtlasSource）：帧是从首块起、和首块一样大的一串块，横着排，
 *   每行 animColumns 帧，满了换到下一排；帧和帧之间隔 animGap 格。大瓦片（span 比 1×1 大）
 *   一律按这种算，1×1 的写了 animColumns / animGap 也按这种算。
 *
 *       首块在 (c0, r0)，占 W × H 格，每行 P 帧
 *       第 k 帧：列 = c0 + (k % P) × (W + gx)，行 = r0 + floor(k / P) × (H + gy)
 *
 * 帧的大小、脚底、碰撞、标签、挡光都只看首块；帧那几块自己的信息不参与（它们作为普通瓦片照常能用）。
 * 放不进图块集的帧截掉。
 */

/** 帧数的上限：瓦片表里帧数占 8 位。 */
const MAX_FRAMES = 255;

/**
 * @param {?object} info 首块的信息。
 * @returns {boolean} 按二维排列算（大瓦片，或者写了 animColumns / animGap）。
 */
const isGridLayout = info => Boolean(info && (
    (Array.isArray(info.span) && (info.span[0] > 1 || info.span[1] > 1)) ||
    info.animColumns > 0 ||
    (Array.isArray(info.animGap) && (info.animGap[0] > 0 || info.animGap[1] > 0))
));

const whole = (v, lo, hi) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo;
};

/**
 * 二维排列的几何：首块的位置、一帧多大、每行几帧、一共能放几帧。
 * @param {?object} info 首块的信息。
 * @param {number} index 首块的瓦片号。
 * @param {number} columns 图块集的列数。
 * @param {number} rows 图块集的行数。
 * @returns {{c0: number, r0: number, w: number, h: number, gx: number, gy: number, perRow: number, room: number}}
 *     room 是这样排最多放得下几帧。
 */
const gridLayout = (info, index, columns, rows) => {
    columns = Math.max(1, columns | 0);
    rows = Math.max(1, rows | 0);
    const c0 = (index - 1) % columns;
    const r0 = Math.floor((index - 1) / columns);
    const span = info && Array.isArray(info.span) ? info.span : [1, 1];
    const w = whole(span[0], 1, columns - c0);
    const h = whole(span[1], 1, Math.max(1, rows - r0));
    const gap = info && Array.isArray(info.animGap) ? info.animGap : [0, 0];
    const gx = whole(gap[0], 0, 255);
    const gy = whole(gap[1], 0, 255);
    // 这一行往右放得下几帧
    const fitRow = Math.max(1, Math.floor((columns - c0 + gx) / (w + gx)));
    const asked = info && info.animColumns > 0 ? whole(info.animColumns, 1, MAX_FRAMES) : fitRow;
    const perRow = Math.min(asked, fitRow);
    const bands = Math.max(1, Math.floor((rows - r0 + gy) / (h + gy)));
    return {c0, r0, w, h, gx, gy, perRow, room: Math.min(MAX_FRAMES, perRow * bands)};
};

/**
 * 这一块按它现在的排列，最多能有几帧。
 * @param {?object} info 首块的信息（可以是还没存进去的新值）。
 * @param {number} index 首块的瓦片号。
 * @param {number} columns 图块集的列数。
 * @param {number} rows 图块集的行数。
 * @param {number} count 图块集一共几块。
 * @returns {number} 至少 1。
 */
const frameRoom = (info, index, columns, rows, count) => {
    if (!(index >= 1 && index <= count)) return 1;
    if (isGridLayout(info)) return Math.max(1, gridLayout(info, index, columns, rows).room);
    const step = info && info.step > 1 ? whole(info.step, 1, 255) : 1;
    return Math.max(1, Math.min(MAX_FRAMES, Math.floor((count - index) / step) + 1));
};

/**
 * 一块会动的瓦片的每一帧（每帧左上角那一格的瓦片号）。第 0 帧是首块自己；不动的瓦片只有它自己。
 * @param {?object} info 首块的信息。
 * @param {number} index 首块的瓦片号。
 * @param {number} columns 图块集的列数。
 * @param {number} rows 图块集的行数。
 * @param {number} count 图块集一共几块。
 * @returns {Array<number>} 瓦片号。
 */
const frameTiles = (info, index, columns, rows, count) => {
    const frames = info && info.frames > 1 ? whole(info.frames, 1, MAX_FRAMES) : 1;
    if (frames <= 1 || !(index >= 1 && index <= count)) return [index];
    const n = Math.min(frames, frameRoom(info, index, columns, rows, count));
    const list = new Array(n);
    if (isGridLayout(info)) {
        const g = gridLayout(info, index, columns, rows);
        const cols = Math.max(1, columns | 0);
        for (let k = 0; k < n; k++) {
            const c = g.c0 + ((k % g.perRow) * (g.w + g.gx));
            const r = g.r0 + (Math.floor(k / g.perRow) * (g.h + g.gy));
            list[k] = (r * cols) + c + 1;
        }
        return list;
    }
    const step = info.step > 1 ? whole(info.step, 1, 255) : 1;
    for (let k = 0; k < n; k++) list[k] = index + (k * step);
    return list;
};

/**
 * 错开播放时这一格的起始相位，0–1。只看格子在地图上的整数坐标：跨区块没有接缝，每次打开都一样。
 * 着色器里（scratch-render 的 tilemap/shaders.js）有一份逐位相同的，改一边要改另一边。
 * @param {number} c 地图上的列。
 * @param {number} r 地图上的行。
 * @returns {number} [0, 1)。
 */
const cellPhase = (c, r) => {
    let h = (Math.imul(c | 0, 0x9E3779B1) ^ Math.imul(r | 0, 0x85EBCA77)) >>> 0;
    h = (h ^ (h >>> 15)) >>> 0;
    h = Math.imul(h, 0x2C1B3C6D) >>> 0;
    h = (h ^ (h >>> 12)) >>> 0;
    return (h >>> 8) / 16777216;
};

module.exports = {frameTiles, frameRoom, gridLayout, isGridLayout, cellPhase, MAX_FRAMES};
