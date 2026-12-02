/*
 * 方盒子和瓦片地图的碰撞：沿地图移动、射线。
 *
 * 全都在地图坐标里算（单位，y 向下，第 0 列第 0 行的左上角是原点），不知道角色、舞台、渲染器。
 * 地图通过一个 `world` 对象来问：
 *   world.tw / world.th      一格多大
 *   world.probe(c, r)        这一格是什么：0 空、1 实心、2 单向平台；
 *                            同时把 world.shape（翻好的形状，见 shapes.js）和 world.flags 填上
 *
 * 沿地图移动的规矩：
 *   - 一次移动拆成不超过半格的小步，每步先横后竖。
 *   - 方块形状（整格、半格）四面都挡。
 *   - 斜面只管脚底正中那一点：盒子的底边中点落在斜面上，所以盒子的角会略微吃进坡里，
 *     换来的是上下坡不抖、不卡。从斜面高的那一头撞上去照样挡。
 *   - 站在坡上往高处走时，不高过坡顶的东西不挡（坡顶接着的平地就是这种）。
 *   - 下坡吸附：上一步站着、这一步没有往上走，脚下不远处是坡，就贴下去，不会一格一格往下掉。
 *   - 单向平台只在往下走、而且这一步之前脚底在平台顶面之上时才算数。
 */
const {BOX, FLOOR, CEIL, POLY, bandOf} = require('./shapes');

const __band = [0, 0];

const EPS = 1e-4;
/**
 * 盒子已经吃进瓦片里这么一点时仍然当它「刚好贴着」。盒子的边是从角色的包围盒换算来的，
 * 每帧带着千分之一量级的误差；没有这点余量，站在地上的角色会被自己脚下的地板当成墙挡住，
 * 或者从地板里漏下去。
 */
const SKIN = 0.02;
/** 一次移动最多拆成多少小步。超过的部分按最后的步长硬走（一帧飞出去几十格的东西不指望精确）。 */
const MAX_STEPS = 256;

const SOLID = 1;
const PLATFORM = 2;

/** 找落点时先记在这里，定下来用哪个再抄进接触结果。 */
const __flatCells = [];
const __rampCells = [];

/**
 * 沿地图移动一个盒子。
 * @param {object} world 地图。
 * @param {{l: number, t: number, r: number, b: number}} box 盒子，原地改成移动后的位置。
 * @param {number} dx 想横着走多少。
 * @param {number} dy 想竖着走多少（向下为正）。
 * @param {?object} prev 上一次移动的接触结果（同一个盒子）；没有就是 null。
 * @param {object} out 接触结果写到这里：{left, right, up, down, slope, cells}，
 *     前四个是贴着的那几块瓦片的标签位或在一起（没贴着是 0），slope 是脚下是不是斜面；
 *     cells.left / right / up / down 是那一侧贴着的格子，[列, 行, 标签, 列, 行, 标签, …]。
 * @returns {object} out。
 */
const moveBox = (world, box, dx, dy, prev, out) => {
    const tw = world.tw;
    const th = world.th;
    let wasGrounded = Boolean(prev && prev.down);
    let onSlope = Boolean(prev && prev.slope);
    // 站在哪块斜面上：它高的那一头的 y、高的那一头朝哪边（+1 右、-1 左）
    let slopeTop = prev && prev.slope ? prev.slopeTop : 0;
    let slopeDir = prev && prev.slope ? prev.slopeDir : 0;
    out.left = 0;
    out.right = 0;
    out.up = 0;
    out.down = 0;
    out.slope = false;
    out.slopeTop = 0;
    out.slopeDir = 0;
    const cells = out.cells || (out.cells = {left: [], right: [], up: [], down: []});
    cells.left.length = 0;
    cells.right.length = 0;
    cells.up.length = 0;
    cells.down.length = 0;

    const count = Math.max(1, Math.ceil(Math.max(Math.abs(dx) / (tw * 0.5), Math.abs(dy) / (th * 0.5))));
    const steps = Math.min(MAX_STEPS, count);
    const sx = dx / steps;
    const sy = dy / steps;
    const gradient = th / tw;

    for (let step = 0; step < steps; step++) {
        // ---------------------------------------------------------------- 横
        if (sx !== 0) {
            const right = sx > 0;
            const from = right ? box.r : box.l;
            let to = from + sx;
            const r0 = Math.floor((box.t + SKIN) / th);
            const r1 = Math.floor((box.b - SKIN) / th);
            const c0 = right ? Math.floor((from - EPS) / tw) : Math.floor((to + EPS) / tw);
            const c1 = right ? Math.floor((to - EPS) / tw) : Math.floor((from + EPS) / tw);
            // 正在上坡：不高过坡顶的东西不挡
            const uphill = onSlope && ((right && slopeDir > 0) || (!right && slopeDir < 0));
            let hit = 0;
            const sideCells = right ? cells.right : cells.left;
            sideCells.length = 0;
            for (let r = r0; r <= r1; r++) {
                for (let c = c0; c <= c1; c++) {
                    if (world.probe(c, r) !== SOLID) continue;
                    const s = world.shape;
                    let face;
                    let top;
                    let bottom;
                    if (s.kind === POLY) {
                        // 自己画的多边形：盒子这一段高度里它伸到哪儿，立面就在哪儿
                        if (!bandOf(s.points, 0, ((box.t + SKIN) / th) - r, ((box.b - SKIN) / th) - r, __band)) continue;
                        face = (c + (right ? __band[0] : __band[1])) * tw;
                        top = (r + s.b) * th;
                        bottom = (r + s.d) * th;
                    } else if (s.kind === BOX) {
                        face = (c + (right ? s.a : s.c)) * tw;
                        top = (r + s.b) * th;
                        bottom = (r + s.d) * th;
                    } else {
                        // 斜面朝着我的这一头有多高：0 就是没有立面，走得上去
                        const h = right ? s.a : s.b;
                        if (h <= 0) continue;
                        face = (c + (right ? 0 : 1)) * tw;
                        if (s.kind === FLOOR) {
                            top = (r + 1 - h) * th;
                            bottom = (r + 1) * th;
                        } else {
                            top = r * th;
                            bottom = (r + h) * th;
                        }
                    }
                    if (top >= box.b - SKIN || bottom <= box.t + SKIN) continue;
                    if (uphill && s.kind !== CEIL && top >= slopeTop - EPS) continue;
                    if (right ? (from <= face + SKIN && to > face + EPS) : (from >= face - SKIN && to < face - EPS)) {
                        to = face;
                        hit = world.flags | 1;
                        sideCells.length = 0;
                        sideCells.push(c, r, hit);
                    } else if (hit !== 0 && Math.abs(to - face) <= EPS) {
                        // 和已经挡住我的那一块在同一条立面上：也贴着
                        hit |= world.flags | 1;
                        sideCells.push(c, r, world.flags | 1);
                    }
                }
            }
            const moved = to - from;
            box.l += moved;
            box.r += moved;
            if (hit) {
                if (right) out.right = hit;
                else out.left = hit;
            } else if (right) {
                out.left = 0;
                cells.left.length = 0;
            } else {
                out.right = 0;
                cells.right.length = 0;
            }
        }

        // ---------------------------------------------------------------- 竖
        const cx = (box.l + box.r) / 2;
        const cc = Math.floor(cx / tw);
        const fx = (cx / tw) - cc;
        const c0 = Math.floor((box.l + SKIN) / tw);
        const c1 = Math.floor((box.r - SKIN) / tw);
        const height = box.b - box.t;
        const feet = box.b;

        if (sy < 0) {
            // 往上：找天花板
            let to = box.t + sy;
            let hit = 0;
            const r0 = Math.floor((to + EPS) / th);
            const r1 = Math.floor((box.t - EPS) / th);
            for (let r = r1; r >= r0; r--) {
                for (let c = c0; c <= c1; c++) {
                    if (world.probe(c, r) !== SOLID) continue;
                    const s = world.shape;
                    let bottom;
                    if (s.kind === POLY) {
                        // 盒子这一段宽度里，多边形最低的地方
                        if (!bandOf(s.points, 1, ((box.l + SKIN) / tw) - c, ((box.r - SKIN) / tw) - c, __band)) continue;
                        bottom = (r + __band[1]) * th;
                    } else if (s.kind === BOX) {
                        if ((c + s.a) * tw >= box.r - SKIN || (c + s.c) * tw <= box.l + SKIN) continue;
                        bottom = (r + s.d) * th;
                    } else if (s.kind === CEIL) {
                        if (c !== cc) continue;
                        bottom = (r + s.a + ((s.b - s.a) * fx)) * th;
                    } else {
                        // 地面斜面的底是平的
                        bottom = (r + 1) * th;
                    }
                    if (bottom <= box.t + SKIN && to < bottom) {
                        to = bottom;
                        hit = world.flags | 1;
                        cells.up.length = 0;
                        cells.up.push(c, r, hit);
                    } else if (hit !== 0 && Math.abs(to - bottom) <= EPS) {
                        hit |= world.flags | 1;
                        cells.up.push(c, r, world.flags | 1);
                    }
                }
            }
            box.t = to;
            box.b = to + height;
            if (hit) out.up = hit;
            else cells.up.length = 0;
        }

        // 脚下：往下走时找落点；不管往哪走，脚底中点吃进斜面里了都要顶出来
        const down = sy >= 0;
        const want = down ? feet + sy : box.b;
        // 下坡吸附能够着多远
        const reach = Math.abs(sx) * gradient;
        const snap = down && wasGrounded && dy >= 0 ? reach + EPS : 0;
        // 刚从坡上走到平地：脚底比平地低这么一点，要抬上去
        const lift = onSlope ? reach + SKIN : SKIN;
        // 平的落点（方块、平台）和斜面的落点分开找，最后再定用哪个
        let flat = Infinity;
        let flatFlags = 0;
        let ramp = Infinity;
        let rampFlags = 0;
        let rampTop = 0;
        let rampDir = 0;
        __flatCells.length = 0;
        __rampCells.length = 0;
        const rFeet = Math.floor((box.b - EPS) / th);
        const rLast = Math.floor((want + snap + EPS) / th);
        for (let r = rFeet - 1; r <= rLast; r++) {
            for (let c = c0; c <= c1; c++) {
                const kind = world.probe(c, r);
                if (kind === 0) continue;
                const s = world.shape;
                let y;
                if (kind === PLATFORM) {
                    if (!down) continue;
                    y = (r + (s.kind === BOX ? s.b : 0)) * th;
                    // 这一步之前脚底要在平台顶面之上
                    if (feet > y + SKIN) continue;
                } else if (s.kind === POLY) {
                    // 盒子这一段宽度里，多边形最高的地方：站在那儿（不当坡走，是一块平的落点）
                    if (!down) continue;
                    if (!bandOf(s.points, 1, ((box.l + SKIN) / tw) - c, ((box.r - SKIN) / tw) - c, __band)) continue;
                    y = (r + __band[0]) * th;
                    if (y < feet - lift) continue;
                } else if (s.kind === BOX) {
                    if (!down) continue;
                    if ((c + s.a) * tw >= box.r - SKIN || (c + s.c) * tw <= box.l + SKIN) continue;
                    y = (r + s.b) * th;
                    if (y < feet - lift) continue;
                } else if (s.kind === FLOOR) {
                    if (c !== cc) continue;
                    y = (r + 1 - (s.a + ((s.b - s.a) * fx))) * th;
                    // 斜面在头顶以上：那是另一层楼
                    if (y < box.t + EPS) continue;
                    if (!down && y >= box.b) continue;
                    if (y < ramp) {
                        ramp = y;
                        rampFlags = world.flags | 1;
                        rampTop = (r + 1 - Math.max(s.a, s.b)) * th;
                        rampDir = s.b > s.a ? 1 : (s.a > s.b ? -1 : 0);
                        __rampCells.length = 0;
                        __rampCells.push(c, r, rampFlags);
                    }
                    continue;
                } else {
                    continue;
                }
                if (y < flat - EPS) {
                    flat = y;
                    flatFlags = world.flags | (kind === SOLID ? 1 : 0);
                    __flatCells.length = 0;
                    __flatCells.push(c, r, flatFlags);
                } else if (y <= flat + EPS) {
                    // 一样高的另一块：脚同时踩着它（差一丁点的取高的那个当落点，和原来一样）
                    if (y < flat) flat = y;
                    flatFlags |= world.flags | (kind === SOLID ? 1 : 0);
                    __flatCells.push(c, r, world.flags | (kind === SOLID ? 1 : 0));
                }
            }
        }
        /*
         * 脚底中点在斜面上方时听斜面的：和坡顶一样高、或者更矮的平台面不算落点（坡顶接着的那块
         * 平地就是这种 —— 盒子的后角还搭在上面，但人已经该顺着坡往下走了）。比坡顶还高的照算。
         */
        let floorSlope = ramp !== Infinity && !(flat < rampTop - EPS && flat < ramp);
        const floor = floorSlope ? ramp : flat;
        const floorFlags = floorSlope ? rampFlags : flatFlags;
        const floorTop = rampTop;
        const floorDir = rampDir;
        if (down) {
            if (want >= floor - EPS) {
                box.b = floor;
                box.t = floor - height;
                out.down = floorFlags | 1;
            } else if (snap > 0 && floor - want <= snap && (floorSlope || onSlope)) {
                box.b = floor;
                box.t = floor - height;
                out.down = floorFlags | 1;
            } else {
                box.b = want;
                box.t = want - height;
                out.down = 0;
                floorSlope = false;
            }
        } else if (floorSlope && floor < box.b) {
            // 往上跳的同时往坡里走：顶出来，算站住了
            box.b = floor;
            box.t = floor - height;
            out.down = floorFlags | 1;
        } else {
            out.down = 0;
            floorSlope = false;
        }
        cells.down.length = 0;
        if (out.down !== 0) {
            const from = floorSlope ? __rampCells : __flatCells;
            for (let i = 0; i < from.length; i++) cells.down.push(from[i]);
        }
        wasGrounded = out.down !== 0;
        onSlope = wasGrounded && floorSlope;
        slopeTop = onSlope ? floorTop : 0;
        slopeDir = onSlope ? floorDir : 0;
    }
    out.slope = onSlope;
    out.slopeTop = slopeTop;
    out.slopeDir = slopeDir;
    return out;
};

const __poly = new Float64Array(8);

/**
 * 射线和一格里的形状：从哪儿进去。
 * @param {object} shape 翻好的形状。
 * @param {number} ox 起点在这一格里的 x（格子为 1）。
 * @param {number} oy 起点在这一格里的 y。
 * @param {number} vx 方向 x（格子为 1）。
 * @param {number} vy 方向 y。
 * @returns {number} 进入的 t（沿方向走多少倍）；碰不到是 Infinity，起点就在里面是 0。
 */
const rayShape = (shape, ox, oy, vx, vy) => {
    let p = __poly;
    if (shape.kind === POLY) {
        p = shape.points;
    } else if (shape.kind === BOX) {
        p[0] = shape.a; p[1] = shape.b;
        p[2] = shape.c; p[3] = shape.b;
        p[4] = shape.c; p[5] = shape.d;
        p[6] = shape.a; p[7] = shape.d;
    } else if (shape.kind === FLOOR) {
        p[0] = 0; p[1] = 1 - shape.a;
        p[2] = 1; p[3] = 1 - shape.b;
        p[4] = 1; p[5] = 1;
        p[6] = 0; p[7] = 1;
    } else {
        p[0] = 0; p[1] = 0;
        p[2] = 1; p[3] = 0;
        p[4] = 1; p[5] = shape.b;
        p[6] = 0; p[7] = shape.a;
    }
    // 凸多边形（顺时针，y 向下）：逐条边裁
    let enter = 0;
    let exit = Infinity;
    const n = p.length;
    for (let i = 0; i < n; i += 2) {
        const x0 = p[i];
        const y0 = p[i + 1];
        const ex = p[(i + 2) % n] - x0;
        const ey = p[(i + 3) % n] - y0;
        // 边的外法线（顺时针绕，y 向下时外侧在左手边）
        const nx = ey;
        const ny = -ex;
        if (nx === 0 && ny === 0) continue;
        const distance = ((ox - x0) * nx) + ((oy - y0) * ny);
        const speed = (vx * nx) + (vy * ny);
        if (speed === 0) {
            if (distance > 0) return Infinity;
            continue;
        }
        const t = -distance / speed;
        if (speed < 0) {
            if (t > enter) enter = t;
        } else if (t < exit) {
            exit = t;
        }
        if (enter > exit) return Infinity;
    }
    return enter;
};

/**
 * 射线：从一点出发沿一个方向，到第一块带指定标志的瓦片有多远。
 * @param {object} world 地图。
 * @param {number} x 起点。
 * @param {number} y 起点。
 * @param {number} vx 方向（不用归一）。
 * @param {number} vy 方向，向下为正。
 * @param {number} limit 最远看多远，单位。
 * @param {number} mask 标志位掩码。
 * @param {?object} hit 命中的格子写到这里 {c, r}。
 * @returns {number} 距离；limit 以内没有是 Infinity。
 */
const raycast = (world, x, y, vx, vy, limit, mask, hit) => {
    const length = Math.sqrt((vx * vx) + (vy * vy));
    if (!(length > 0) || !(limit > 0)) return Infinity;
    const tw = world.tw;
    const th = world.th;
    const dx = vx / length;
    const dy = vy / length;
    let c = Math.floor(x / tw);
    let r = Math.floor(y / th);
    const stepC = dx > 0 ? 1 : -1;
    const stepR = dy > 0 ? 1 : -1;
    const deltaC = dx === 0 ? Infinity : Math.abs(tw / dx);
    const deltaR = dy === 0 ? Infinity : Math.abs(th / dy);
    let nextC = dx === 0 ? Infinity : (((dx > 0 ? c + 1 : c) * tw) - x) / dx;
    let nextR = dy === 0 ? Infinity : (((dy > 0 ? r + 1 : r) * th) - y) / dy;
    let travelled = 0;
    // 最多看这么多格，免得 limit 给了个天文数字
    for (let guard = 0; guard < 4096 && travelled <= limit; guard++) {
        const kind = world.probe(c, r);
        if ((world.flags & mask) !== 0) {
            let at = travelled;
            if (kind === SOLID && (world.flags & mask) === 1) {
                // 只因为「实心」才算数的格子看形状：换到格子内坐标里求交
                at = rayShape(world.shape, (x / tw) - c, (y / th) - r, dx / tw, dy / th);
            }
            if (at !== Infinity && at <= limit) {
                if (hit) {
                    hit.c = c;
                    hit.r = r;
                }
                return Math.max(0, at);
            }
        }
        if (nextC < nextR) {
            travelled = nextC;
            nextC += deltaC;
            c += stepC;
        } else {
            travelled = nextR;
            nextR += deltaR;
            r += stepR;
        }
    }
    return Infinity;
};

module.exports = {moveBox, raycast, rayShape, EPS, SKIN, SOLID, PLATFORM};
