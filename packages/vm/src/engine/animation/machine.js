/**
 * 片段的帧怎么数、动画机怎么走。纯函数，编辑器的「试一试」和运行时用的是同一套（设计稿 4.1、5.2）。
 */

/**
 * 片段一遍有多少拍（每帧的相对时长加起来）。
 * @param {Array.<{d: number}>} frames 帧
 * @returns {number} 拍数
 */
const beatsOf = frames => {
    let s = 0;
    for (let i = 0; i < frames.length; i++) s += frames[i].d > 0 ? frames[i].d : 1;
    return s;
};

/**
 * 片段在第 pos 拍（未取模，从片段开头算起，可以超过一遍）时是第几帧。
 * @param {Array.<{d: number}>} frames 帧
 * @param {string} loop once / hold / loop / pingpong
 * @param {number} pos 拍
 * @returns {{index: number, done: boolean, lap: number}} 帧号；只播一次的播完了没有；循环的第几遍（从 0 起）
 */
const frameAtBeat = (frames, loop, pos) => {
    const n = frames.length;
    if (n === 0) return {index: 0, done: true, lap: 0};
    const beats = beatsOf(frames);
    let at = pos < 0 ? 0 : pos;
    let lap = 0;
    let done = false;
    if (loop === 'loop') {
        lap = Math.floor(at / beats);
        at -= lap * beats;
    } else if (loop === 'pingpong') {
        // 来回：两头那一帧只停一次（同 Godot），一个来回是 2 × 拍数 − 首尾两帧
        if (n === 1) return {index: 0, done: false, lap: Math.floor(at / beats)};
        const first = frames[0].d > 0 ? frames[0].d : 1;
        const last = frames[n - 1].d > 0 ? frames[n - 1].d : 1;
        const span = (2 * beats) - first - last;
        lap = Math.floor(at / span);
        at -= lap * span;
        if (at >= beats) {
            // 回程：从倒数第二帧往回数
            let back = at - beats;
            for (let i = n - 2; i >= 1; i--) {
                const d = frames[i].d > 0 ? frames[i].d : 1;
                if (back < d) return {index: i, done: false, lap};
                back -= d;
            }
            return {index: 0, done: false, lap};
        }
    } else if (at >= beats) {
        return {index: n - 1, done: true, lap: 0};
    }
    let acc = 0;
    for (let i = 0; i < n; i++) {
        acc += frames[i].d > 0 ? frames[i].d : 1;
        if (at < acc) return {index: i, done, lap};
    }
    return {index: n - 1, done, lap};
};

/**
 * 一条条件此刻满不满足。
 * @param {{param: string, op: string, value: *}} c 条件
 * @param {Object.<string, *>} values 参数 id → 当前值
 * @param {Array.<{id: string, type: string}>} params 参数定义
 * @returns {boolean} 满足
 */
const condHolds = (c, values, params) => {
    let p = null;
    for (let i = 0; i < params.length; i++) {
        if (params[i].id === c.param) {
            p = params[i];
            break;
        }
    }
    if (!p) return false;
    const v = values[p.id];
    if (p.type === 'trigger') return v === true;
    if (p.type === 'bool') return (c.op === '≠') !== (Boolean(v) === Boolean(c.value));
    const a = Number(v) || 0;
    const b = Number(c.value) || 0;
    switch (c.op) {
    case '=': return a === b;
    case '≠': return a !== b;
    case '>': return a > b;
    case '<': return a < b;
    case '≥': return a >= b;
    case '≤': return a <= b;
    default: return false;
    }
};

/**
 * 一条转移此刻能不能走（不看它从哪出发）。
 * @param {object} tr 转移
 * @param {Object.<string, *>} values 参数值
 * @param {Array} params 参数定义
 * @param {boolean} finished 出发的状态这一遍播完了
 * @param {number} progress 出发的状态播到哪了（1 = 一遍，可以大于 1）；不知道是 Infinity
 * @returns {boolean} 能走
 */
const transitionPasses = (tr, values, params, finished, progress) => {
    if (tr.timing === 'end' && !finished) return false;
    const exitAt = typeof tr.exitAt === 'number' && tr.exitAt > 0 ? tr.exitAt : 0;
    // 「至少播到 N%」（同 Unity 的 Exit Time，可以大于 100：播几遍）
    if (exitAt && progress * 100 < exitAt) return false;
    const when = tr.when || [];
    // 没写条件又是「立即」的转移等于一直满足，那样的状态待不住：当作没写（写了「至少播到」的除外）
    if (when.length === 0 && tr.timing !== 'end' && !exitAt) return false;
    for (let i = 0; i < when.length; i++) {
        if (!condHolds(when[i], values, params)) return false;
    }
    return true;
};

/**
 * 这一步走哪条转移：先看任意状态出发的，再看当前状态的，都按列表顺序，第一条满足的就走。
 * 一步最多走一条（设计稿 5.2），不连跳，免得两条互相满足的转移来回抖。
 * @param {object} m 动画机（或子动画机：一张图，有 transitions）
 * @param {string} current 当前状态 id
 * @param {Object.<string, *>} values 参数值
 * @param {boolean} finished 当前状态的片段这一遍播完了（只播一次的播到头、循环的刚绕回开头）
 * @param {boolean} locked 当前状态还在不可打断的那一段里
 * @param {Array} [params] 参数定义（子动画机没有自己的，用最外层的）
 * @param {number} [progress] 当前状态播到哪了，见 transitionPasses
 * @returns {?object} 转移，没有是 null
 */
const pickTransition = (m, current, values, finished, locked, params, progress) => {
    const list = m.transitions || [];
    const defs = params || m.params || [];
    const at = typeof progress === 'number' ? progress : Infinity;
    const pass = tr => transitionPasses(tr, values, defs, finished, at);
    for (let i = 0; i < list.length; i++) {
        const tr = list[i];
        if (tr.from !== null && typeof tr.from !== 'undefined') continue;
        // 「可以切到自己」：任意状态出发、目标就是当前状态也走（受伤中再受伤从头播）
        if (tr.to === current && !tr.self) continue;
        if (pass(tr)) return tr;
    }
    if (locked) return null;
    for (let i = 0; i < list.length; i++) {
        const tr = list[i];
        if (tr.from === current && pass(tr)) return tr;
    }
    return null;
};

/**
 * 从 from 到 to 沿转移走的最短路（不看条件，同 Godot 的 travel）。
 * @param {object} m 动画机
 * @param {string} from 起点状态 id
 * @param {string} to 终点状态 id
 * @returns {?Array.<object>} 依次要走的转移；走不通是 null，已经在那儿是 []
 */
const pathTo = (m, from, to) => {
    if (from === to) return [];
    const prev = new Map([[from, null]]);
    const queue = [from];
    while (queue.length) {
        const at = queue.shift();
        for (const tr of m.transitions || []) {
            if (tr.from !== at || prev.has(tr.to)) continue;
            prev.set(tr.to, tr);
            if (tr.to === to) {
                const path = [];
                let cur = to;
                while (cur !== from) {
                    const step = prev.get(cur);
                    path.unshift(step);
                    cur = step.from;
                }
                return path;
            }
            queue.push(tr.to);
        }
    }
    return null;
};

/* ------------------------------------------------------------------ 属性轨道 */

/** 每条轨道的种类：加在画面上的量。缩放是百分比（100 = 原样），显示是 1 / 0，其余是加上去的数。 */
const TRACK_PROPS = {
    offsetX: {base: 0},
    offsetY: {base: 0},
    rotation: {base: 0},
    scaleX: {base: 100},
    scaleY: {base: 100},
    ghost: {base: 0, effect: 'ghost'},
    brightness: {base: 0, effect: 'brightness'},
    color: {base: 0, effect: 'color'},
    fisheye: {base: 0, effect: 'fisheye'},
    whirl: {base: 0, effect: 'whirl'},
    pixelate: {base: 0, effect: 'pixelate'},
    mosaic: {base: 0, effect: 'mosaic'},
    visible: {base: 1}
};

const smooth = k => k * k * (3 - (2 * k));

/**
 * 一条轨道在第 pos 拍（这一遍里的位置）的值。关键帧按拍记 `[[拍, 值], …]`，可以落在两帧之间。
 * @param {{prop: string, ease: string, keys: Array.<Array.<number>>}} track 轨道
 * @param {number} pos 拍
 * @returns {number} 值；没有关键帧是这种轨道的原样值
 */
const trackValueAt = (track, pos) => {
    const keys = track && Array.isArray(track.keys) ? track.keys : [];
    const def = TRACK_PROPS[track && track.prop];
    if (keys.length === 0) return def ? def.base : 0;
    if (pos <= keys[0][0]) return Number(keys[0][1]) || 0;
    const last = keys[keys.length - 1];
    if (pos >= last[0]) return Number(last[1]) || 0;
    for (let i = 1; i < keys.length; i++) {
        if (pos < keys[i][0]) {
            const a = keys[i - 1][0];
            const b = keys[i][0];
            const x = Number(keys[i - 1][1]) || 0;
            const y = Number(keys[i][1]) || 0;
            if (track.ease === 'step' || track.prop === 'visible') return x;
            const k = b > a ? (pos - a) / (b - a) : 1;
            return x + ((y - x) * (track.ease === 'ease' ? smooth(k) : k));
        }
    }
    return Number(last[1]) || 0;
};

/** 什么都不叠的那一份。 */
const emptyVisual = () => ({ox: 0, oy: 0, rot: 0, sx: 1, sy: 1, fx: {}, hide: false});

/**
 * 把一个片段在 pos 拍的轨道叠到 out 上，乘上权重（动画层用；1 是原样）。
 * @param {object} out emptyVisual() 那种
 * @param {Array} tracks 片段的轨道
 * @param {number} pos 拍
 * @param {number} w 权重 0–1
 * @returns {object} out
 */
const addTracks = (out, tracks, pos, w) => {
    for (const tr of tracks || []) {
        const def = TRACK_PROPS[tr.prop];
        if (!def) continue;
        const v = trackValueAt(tr, pos);
        switch (tr.prop) {
        case 'offsetX': out.ox += v * w; break;
        case 'offsetY': out.oy += v * w; break;
        case 'rotation': out.rot += v * w; break;
        case 'scaleX': out.sx *= 1 + (((v / 100) - 1) * w); break;
        case 'scaleY': out.sy *= 1 + (((v / 100) - 1) * w); break;
        case 'visible': if (v < 0.5 && w >= 0.5) out.hide = true; break;
        default:
            if (def.effect) out.fx[def.effect] = (out.fx[def.effect] || 0) + (v * w);
        }
    }
    return out;
};

/** 两份叠加量之间插值（属性过渡用）。 */
const mixVisual = (a, b, k) => {
    const fx = {};
    for (const name of new Set([...Object.keys(a.fx), ...Object.keys(b.fx)])) {
        fx[name] = ((a.fx[name] || 0) * (1 - k)) + ((b.fx[name] || 0) * k);
    }
    return {
        ox: (a.ox * (1 - k)) + (b.ox * k),
        oy: (a.oy * (1 - k)) + (b.oy * k),
        rot: (a.rot * (1 - k)) + (b.rot * k),
        sx: (a.sx * (1 - k)) + (b.sx * k),
        sy: (a.sy * (1 - k)) + (b.sy * k),
        fx,
        hide: k < 0.5 ? a.hide : b.hide
    };
};

/** 什么都没叠。 */
const isEmptyVisual = v => !v || (v.ox === 0 && v.oy === 0 && v.rot === 0 && v.sx === 1 && v.sy === 1 && !v.hide &&
    Object.keys(v.fx).every(k => v.fx[k] === 0));

/** 两份是不是一样（一样就不用再交给渲染器）。 */
const sameVisual = (a, b) => {
    if (!a || !b) return a === b;
    if (a.ox !== b.ox || a.oy !== b.oy || a.rot !== b.rot || a.sx !== b.sx || a.sy !== b.sy || a.hide !== b.hide) return false;
    const ka = Object.keys(a.fx);
    if (ka.length !== Object.keys(b.fx).length) return false;
    return ka.every(k => a.fx[k] === b.fx[k]);
};

/* ------------------------------------------------------------------ 混合空间 */

/**
 * 混合空间挑哪个片段：离参数位置最近的那个点（离散，同 Godot BlendSpace 的 DISCRETE）。
 * 两个轴各按点的范围归一再算距离，免得一个轴的数大压过另一个。
 * @param {{points: Array.<{x: number, y: number, clip: string}>}} blend 混合空间
 * @param {number} x 横轴参数的值
 * @param {?number} y 纵轴参数的值（一维是 null）
 * @returns {?string} 片段名
 */
const blendPick = (blend, x, y) => {
    const pts = blend && Array.isArray(blend.points) ? blend.points.filter(p => p && p.clip) : [];
    if (pts.length === 0) return null;
    const span = key => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const p of pts) {
            lo = Math.min(lo, Number(p[key]) || 0);
            hi = Math.max(hi, Number(p[key]) || 0);
        }
        return (hi - lo) || 1;
    };
    const sx = span('x');
    const sy = y === null ? 1 : span('y');
    let best = pts[0];
    let bestD = Infinity;
    for (const p of pts) {
        const dx = ((Number(p.x) || 0) - x) / sx;
        const dy = y === null ? 0 : ((Number(p.y) || 0) - y) / sy;
        const d = (dx * dx) + (dy * dy);
        if (d < bestD - 1e-12) {
            bestD = d;
            best = p;
        }
    }
    return best.clip;
};

module.exports = {
    beatsOf, frameAtBeat, condHolds, transitionPasses, pickTransition, pathTo,
    TRACK_PROPS, trackValueAt, emptyVisual, addTracks, mixVisual, isEmptyVisual, sameVisual, blendPick
};
