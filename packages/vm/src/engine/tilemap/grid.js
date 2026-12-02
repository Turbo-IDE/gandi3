/*
 * 格子怎么摆到画面上、一格挨着哪几格。四种摆法：
 *
 *   ortho    正交：横平竖直。
 *   iso      等距：菱形，第 0 列第 0 行在最上面，列往右下、行往左下。
 *   stagger  交错等距：也是菱形，但行是横着排的，奇数行往右错半格（Tiled 的 staggered）。
 *   hex      六边形：尖顶朝上，行是横着排的，奇数行往右错半格；行距是格高的四分之三。
 *
 * 正交和等距的地图坐标是「格子平面」（列 × 格宽、行 × 格高），等距在换算舞台坐标时才压成菱形
 * （Tilemap.project / unproject）。交错等距和六边形压不成一个平面，它们的地图坐标就是画面上的位置，
 * 一点落在哪一格、一格的中心在哪儿，都要在这里问。
 *
 * 所以别处不要自己拿「x ÷ 格宽」算列：一律问 cellAt / centreOf。纯函数，只认 map 上的
 * orientation、tileWidth、tileHeight、cols、rows。
 */
const {eightWay, fourWay} = require('./pathfind');

const ORIENTATIONS = ['ortho', 'iso', 'stagger', 'hex'];

/** 正交和等距：格子平面，列行和坐标是线性关系。 */
const flat = map => map.orientation === 'ortho' || map.orientation === 'iso';

/** 相邻两行在地图坐标里差多少。 */
const rowPitch = map => {
    if (map.orientation === 'stagger') return map.tileHeight / 2;
    if (map.orientation === 'hex') return map.tileHeight * 0.75;
    return map.tileHeight;
};

/**
 * 地图坐标里的一点落在哪一格。
 * @param {object} map 地图。
 * @param {number} x 地图 x。
 * @param {number} y 地图 y。
 * @param {Array<number>} out 写到这里：[列, 行]，整数。
 * @returns {Array<number>} out。
 */
const cellAt = (map, x, y, out) => {
    const tw = map.tileWidth;
    const th = map.tileHeight;
    if (map.orientation === 'stagger') {
        /*
         * 换到菱形的两条斜轴上：a = x/宽 + y/高，b = y/高 - x/宽。每个菱形在这上面是一个以整数点为
         * 中心的单位方块，四舍五入就知道是哪一个；a + b 是奇数的在偶数行，是偶数的在奇数行。
         */
        const a = Math.round((x / tw) + (y / th));
        const b = Math.round((y / th) - (x / tw));
        if ((a + b) & 1) {
            const k = (a + b - 1) / 2;
            out[0] = k - b;
            out[1] = 2 * k;
        } else {
            const k = (a + b - 2) / 2;
            out[0] = k - b;
            out[1] = (2 * k) + 1;
        }
        return out;
    }
    if (map.orientation === 'hex') {
        // 先算斜坐标（q 沿行、r 是行），在立方坐标里取整，再换回「奇数行右错」的列行
        const rf = (y - (th / 2)) / (th * 0.75);
        const qf = ((x - (tw / 2)) / tw) - (rf / 2);
        let q = Math.round(qf);
        let r = Math.round(rf);
        const s = Math.round(-qf - rf);
        const dq = Math.abs(q - qf);
        const dr = Math.abs(r - rf);
        const ds = Math.abs(s + qf + rf);
        if (dq > dr && dq > ds) q = -r - s;
        else if (dr > ds) r = -q - s;
        out[0] = q + ((r - (r & 1)) / 2);
        out[1] = r;
        return out;
    }
    out[0] = Math.floor(x / tw);
    out[1] = Math.floor(y / th);
    return out;
};

/**
 * 一格左上角（它那张图的外接框的左上角）在地图坐标里的位置。只给交错等距和六边形用。
 * @param {object} map 地图。
 * @param {number} c 列。
 * @param {number} r 行。
 * @param {Array<number>} out 写到这里。
 * @returns {Array<number>} out。
 */
const boxOf = (map, c, r, out) => {
    out[0] = (c * map.tileWidth) + ((r & 1) ? map.tileWidth / 2 : 0);
    out[1] = r * rowPitch(map);
    return out;
};

/**
 * 一格的中心（可以带格内的偏移）在地图坐标里的位置。
 * @param {object} map 地图。
 * @param {number} c 列。
 * @param {number} r 行。
 * @param {Array<number>} out 写到这里。
 * @param {number} [fx=0.5] 格内横向 0–1。
 * @param {number} [fy=0.5] 格内纵向 0–1。
 * @returns {Array<number>} out。
 */
const centreOf = (map, c, r, out, fx = 0.5, fy = 0.5) => {
    if (flat(map)) {
        out[0] = (c + fx) * map.tileWidth;
        out[1] = (r + fy) * map.tileHeight;
        return out;
    }
    boxOf(map, c, r, out);
    out[0] += fx * map.tileWidth;
    out[1] += fy * map.tileHeight;
    return out;
};

/**
 * 一格的轮廓，地图坐标。
 * @param {object} map 地图。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {Array<number>} [x, y, x, y, …]，顺时针。
 */
const polygonOf = (map, c, r) => {
    const tw = map.tileWidth;
    const th = map.tileHeight;
    if (flat(map)) {
        const x = c * tw;
        const y = r * th;
        return [x, y, x + tw, y, x + tw, y + th, x, y + th];
    }
    const x = (c * tw) + ((r & 1) ? tw / 2 : 0);
    const y = r * rowPitch(map);
    if (map.orientation === 'stagger') {
        return [x + (tw / 2), y, x + tw, y + (th / 2), x + (tw / 2), y + th, x, y + (th / 2)];
    }
    return [x + (tw / 2), y, x + tw, y + (th / 4), x + tw, y + (th * 0.75), x + (tw / 2), y + th, x, y + (th * 0.75), x, y + (th / 4)];
};

/** 整张地图（名义范围）在地图坐标里多宽多高。 */
const sizeOf = map => {
    if (flat(map)) return [map.cols * map.tileWidth, map.rows * map.tileHeight];
    return [(map.cols * map.tileWidth) + (map.tileWidth / 2), ((map.rows - 1) * rowPitch(map)) + map.tileHeight];
};

// 行是横排、奇数行右错半格：斜着的四个邻居跟着行的奇偶变
const STAGGER_EVEN = [[0, -1, 1], [0, 1, 1], [-1, 1, 1], [-1, -1, 1]];
const STAGGER_ODD = [[1, -1, 1], [1, 1, 1], [0, 1, 1], [0, -1, 1]];
const HEX_EVEN = [[1, 0, 1], [0, 1, 1], [-1, 1, 1], [-1, 0, 1], [-1, -1, 1], [0, -1, 1]];
const HEX_ODD = [[1, 0, 1], [1, 1, 1], [0, 1, 1], [-1, 0, 1], [0, -1, 1], [1, -1, 1]];
const staggerWay = (c, r) => ((r & 1) ? STAGGER_ODD : STAGGER_EVEN);
const hexWay = (c, r) => ((r & 1) ? HEX_ODD : HEX_EVEN);

/**
 * 这张地图上一格挨着哪几格。
 * @param {object} map 地图。
 * @param {boolean} [diagonal] 正交、等距的地图上算不算四个角。
 * @returns {function(number, number): Array<Array<number>>} (列, 行) → [[列差, 行差, 路程倍数], …]。
 */
const neighboursOf = (map, diagonal) => {
    if (map.orientation === 'stagger') return staggerWay;
    if (map.orientation === 'hex') return hexWay;
    return diagonal ? eightWay : fourWay;
};

module.exports = {ORIENTATIONS, flat, rowPitch, cellAt, boxOf, centreOf, polygonOf, sizeOf, neighboursOf};
