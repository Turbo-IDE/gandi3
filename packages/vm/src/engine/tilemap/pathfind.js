/*
 * 寻路：从目标格往外算一张「距离场」，场上任何一格都能直接读出下一步该往哪走。
 *
 * 为什么不是每次问都跑一遍 A*：问路的常常是一群角色（十几个敌人追同一个玩家），目标是同一个。
 * 距离场算一次，所有人共用；目标换了格子才重算。
 *
 * 一格挨着哪几格由调用方给（`neighbours`）：正交、等距是上下左右四格，开了走斜线再加四个角；
 * 交错等距、六边形的邻居跟着行的奇偶变（grid.js）。进入一格的代价至少是 1，瓦片可以写得更贵
 * （沼泽、草丛）；代价是 0 的格子不能走。纯函数，不知道地图、角色，只认一个 `cost(c, r)`。
 */

/** 一次最多展开这么多格。再大的地图由调用方先框出一块来。 */
const MAX_CELLS = 262144;

const DC = [1, 0, -1, 0];
const DR = [0, 1, 0, -1];

/** 上下左右。每项 [列差, 行差, 路程倍数]。 */
const FOUR = [[1, 0, 1], [0, 1, 1], [-1, 0, 1], [0, -1, 1]];
/** 加上四个角；斜着走一步的路程是根号 2。 */
const EIGHT = FOUR.concat([[1, 1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2], [1, -1, Math.SQRT2]]);
const fourWay = () => FOUR;
const eightWay = () => EIGHT;

/**
 * 从目标格出发算距离场。
 * @param {{c0: number, r0: number, w: number, h: number}} region 算哪一块（格子）。
 * @param {function(number, number): number} cost 进入这一格的代价；0 是不能走。
 * @param {number} gc 目标列。
 * @param {number} gr 目标行。
 * @param {function(number, number): Array<Array<number>>} [neighbours] (列, 行) → 挨着的格子
 *     [[列差, 行差, 路程倍数], …]；不给就是上下左右。斜着的（列差、行差都不是 0，而且正着的两格也在
 *     名单里的那种）不许擦着墙角过：旁边两格有一格不能走就不走。
 * @returns {?{c0: number, r0: number, w: number, h: number, dist: Float32Array, gc: number, gr: number}}
 *     距离场，dist[行 * w + 列] 是走到目标的总代价，走不到是 Infinity；目标不在范围里是 null。
 */
const flowField = (region, cost, gc, gr, neighbours = fourWay) => {
    const {c0, r0, w, h} = region;
    if (!(w > 0 && h > 0) || w * h > MAX_CELLS) return null;
    if (gc < c0 || gr < r0 || gc >= c0 + w || gr >= r0 + h) return null;
    const dist = new Float32Array(w * h).fill(Infinity);
    // 进入代价先算好：每格只问一次
    const enter = new Float32Array(w * h);
    for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) enter[(r * w) + c] = cost(c0 + c, r0 + r);
    }
    // 二叉堆，存格子的下标，按 dist 排
    const heap = [];
    const push = i => {
        heap.push(i);
        let at = heap.length - 1;
        while (at > 0) {
            const parent = (at - 1) >> 1;
            if (dist[heap[parent]] <= dist[heap[at]]) break;
            const t = heap[parent];
            heap[parent] = heap[at];
            heap[at] = t;
            at = parent;
        }
    };
    const pop = () => {
        const top = heap[0];
        const last = heap.pop();
        if (heap.length) {
            heap[0] = last;
            let at = 0;
            for (;;) {
                const l = (at * 2) + 1;
                const r = l + 1;
                let best = at;
                if (l < heap.length && dist[heap[l]] < dist[heap[best]]) best = l;
                if (r < heap.length && dist[heap[r]] < dist[heap[best]]) best = r;
                if (best === at) break;
                const t = heap[best];
                heap[best] = heap[at];
                heap[at] = t;
                at = best;
            }
        }
        return top;
    };
    const squares = neighbours === fourWay || neighbours === eightWay;
    const start = ((gr - r0) * w) + (gc - c0);
    // 目标格自己是墙也照算：站在墙边问「去墙里那一格」，能走到它旁边
    dist[start] = 0;
    push(start);
    while (heap.length) {
        const i = pop();
        const d = dist[i];
        const c = i % w;
        const r = (i - c) / w;
        const list = neighbours(c0 + c, r0 + r);
        for (let k = 0; k < list.length; k++) {
            const dc = list[k][0];
            const dr = list[k][1];
            const nc = c + dc;
            const nr = r + dr;
            if (nc < 0 || nr < 0 || nc >= w || nr >= h) continue;
            const n = (nr * w) + nc;
            if (enter[n] === 0) continue;
            // 斜着走：不许擦着墙角过
            if (squares && dc !== 0 && dr !== 0 && (enter[(r * w) + nc] === 0 || enter[(nr * w) + c] === 0)) continue;
            // 往外推一步：从 n 走进 i，付的是进入 i 的代价（目标格算 1）
            const step = (i === start ? 1 : enter[i]) * list[k][2];
            const nd = d + step;
            if (nd < dist[n]) {
                dist[n] = nd;
                push(n);
            }
        }
    }
    return {c0, r0, w, h, dist, enter, gc, gr, neighbours, squares};
};

/**
 * 站在这一格，下一步往哪一格走。
 * @param {object} field flowField 的结果。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {?Array<number>} [列差, 行差]；已经到了、走不到、不在范围里是 null。
 */
const stepFrom = (field, c, r) => {
    const {c0, r0, w, h, dist} = field;
    const x = c - c0;
    const y = r - r0;
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const here = dist[(y * w) + x];
    if (here === 0) return null;
    const goal = ((field.gr - r0) * w) + (field.gc - c0);
    let best = null;
    // 走进旁边那一格要付它的进入代价：比的是「进去的代价 + 从那儿到目标的代价」
    let bestTotal = Infinity;
    // 一样贵时偏向离目标直线更近的那个方向，走出来的路不贴着墙拐来拐去
    let bestGap = Infinity;
    const list = field.neighbours(c, r);
    for (let k = 0; k < list.length; k++) {
        const dc = list[k][0];
        const dr = list[k][1];
        const nx = x + dc;
        const ny = y + dr;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = (ny * w) + nx;
        const d = dist[n];
        if (d === Infinity) continue;
        const entry = n === goal ? 1 : field.enter[n];
        if (entry === 0) continue;
        if (field.squares && dc !== 0 && dr !== 0 &&
            (field.enter[(y * w) + nx] === 0 || field.enter[(ny * w) + x] === 0)) continue;
        const total = d + (entry * list[k][2]);
        const gap = Math.abs((c0 + nx) - field.gc) + Math.abs((r0 + ny) - field.gr);
        if (total < bestTotal - 1e-6 || (Math.abs(total - bestTotal) <= 1e-6 && gap < bestGap)) {
            best = list[k];
            bestTotal = total;
            bestGap = gap;
        }
    }
    // 自己站在走不到的地方（here 是 Infinity）而旁边有路：best 也会选出来
    return best;
};

/**
 * 从这一格到目标的整条路。
 * @param {object} field flowField 的结果。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {Array<Array<number>>} [[列, 行], …]，不含起点、含目标；走不到是空的。
 */
const pathFrom = (field, c, r) => {
    const out = [];
    let x = c;
    let y = r;
    for (let guard = 0; guard < MAX_CELLS; guard++) {
        const step = stepFrom(field, x, y);
        if (!step) break;
        x += step[0];
        y += step[1];
        out.push([x, y]);
    }
    // 没走到目标就停了：这条路不算数
    if (out.length && (x !== field.gc || y !== field.gr)) return [];
    return out;
};

module.exports = {flowField, stepFrom, pathFrom, MAX_CELLS, DC, DR, fourWay, eightWay};
