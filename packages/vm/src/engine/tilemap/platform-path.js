/*
 * 横版（带重力）寻路：敌人在平台之间走、跳、落着去追人。
 *
 * 俯视的寻路（pathfind.js）把每一格都当成能站的地方；横版不行 —— 能站的只有脚下有地面的格子，
 * 从一格到另一格要么走过去、要么从边上掉下去、要么跳过去。所以这里的图是：
 *
 *   点    能站的格子：脚在这一格里，脚下是实心的瓦片或者单向平台（或者这一格本身是斜坡、半砖），
 *         头顶够高。
 *   走    左右挨着的两个点；有斜坡、半砖的地方可以上下差一格。
 *   落    往旁边一格是空的：走出去，一直掉到下面第一个能站的格子。
 *   跳    往左右各几格的地方跳一次，看落在哪儿（能跳多高多远由调用方给）。
 *
 * 跳是照着一次真的跳算的：每次都是跳满的，平地上正好落在「能跳多远」那么远的地方；头撞到顶
 * 就从那儿往下掉；被墙挡着就贴着墙往上升，高过墙头再过去；到了要去的那一列就直着落。不知道
 * 角色真实的速度和重力 —— 所以「能跳多高多远」要照着角色实际的本事填，填大了它会去跳够不着
 * 的台子，填小了它会放着能跳的路不走。
 *
 * 纯函数，不知道地图、角色，只认一个 `kind(c, r)`。每个点的出边算过一次就记在图上，同一张图
 * （地图没改、跳跃本事一样）被一群敌人反复问时只在第一次算。
 */

/** 一格是什么。 */
const EMPTY = 0;
/** 实心：进不去，能站在它上面。 */
const BLOCK = 1;
/** 单向平台：能穿过去，也能站在它上面。 */
const LEDGE = 2;
/** 斜坡、下半格的半砖：脚能踩在这一格里面。 */
const RAMP = 3;

/** 一次寻路最多展开这么多点。 */
const MAX_VISITS = 6000;
/** 往下掉、往下跳最多看这么多格。 */
const MAX_DROP = 64;

/**
 * 建一张图。
 * @param {function(number, number): number} kind (列, 行) → EMPTY / BLOCK / LEDGE / RAMP。
 * @param {{c0: number, r0: number, w: number, h: number}} region 只在这一块里找（格子）。
 * @param {{up: number, across: number, tall: number}} can 能跳几格高、几格远，身子几格高（可以不是整数）。
 * @returns {object} 图，交给 route。
 */
const makeGraph = (kind, region, can) => ({
    kind,
    region,
    up: Math.max(0, Math.min(16, Math.floor(can.up))),
    across: Math.max(0, Math.min(24, Math.floor(can.across))),
    tall: Math.max(1, Math.min(8, Math.ceil(can.tall))),
    body: Math.max(0.1, Math.min(8, can.tall)),
    edges: new Map(),
    types: new Map()
});

const idOf = (graph, c, r) => ((r - graph.region.r0) * graph.region.w) + (c - graph.region.c0);

const typeAt = (graph, c, r) => {
    const g = graph.region;
    // 范围外面：左右是墙，上面是天、下面是空的（掉出去）
    if (c < g.c0 || c >= g.c0 + g.w) return BLOCK;
    if (r < g.r0 || r >= g.r0 + g.h) return EMPTY;
    const id = idOf(graph, c, r);
    let type = graph.types.get(id);
    if (typeof type === 'undefined') {
        type = graph.kind(c, r);
        graph.types.set(id, type);
    }
    return type;
};

/** 身子放得下：脚在 (c, r)，往上 tall 格都不是实心的。脚那一格可以是斜坡（feet 为 true 时）。 */
const fits = (graph, c, r, feet) => {
    for (let k = 0; k < graph.tall; k++) {
        const type = typeAt(graph, c, r - k);
        if (type === BLOCK) return false;
        if (type === RAMP && !(feet && k === 0)) return false;
    }
    return true;
};

/**
 * 这一格能不能站。
 * @param {object} graph 图。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {boolean} 能站。
 */
const standable = (graph, c, r) => {
    const g = graph.region;
    if (c < g.c0 || c >= g.c0 + g.w || r < g.r0 || r >= g.r0 + g.h) return false;
    if (!fits(graph, c, r, true)) return false;
    if (typeAt(graph, c, r) === RAMP) return true;
    const below = r + 1 >= g.r0 + g.h ? EMPTY : typeAt(graph, c, r + 1);
    return below === BLOCK || below === LEDGE;
};

/** 半空中身子放得下：脚在 feet 行、头在 head 行（head ≤ feet），中间没有实心的。 */
const clear = (graph, c, feet, head) => {
    for (let row = feet; row >= head; row--) {
        const type = typeAt(graph, c, row);
        if (type === BLOCK || type === RAMP) return false;
    }
    return true;
};

/**
 * 从 (c, r) 往旁边 dx 格跳一次，落在哪儿。
 *
 * 时间 t 从 0 到 1 是平地上一次满跳：横着走 across 格，高度 4·up·t·(1 − t)。头撞到顶：从撞到的
 * 那一刻、那个高度重新往下掉。横着被挡住：这一步不往前。到了 dx 那一列不再往前。往下穿过一格的
 * 上沿时，下面那一格是实心的、单向平台就落在它上面，是斜坡就落在它里面。
 * @param {object} graph 图。
 * @param {number} c 起跳的列。
 * @param {number} r 起跳的行。
 * @param {number} dx 往旁边几格（0 是原地往上跳）。
 * @returns {?Array<number>} 落在 [列, 行]；掉出去了是 null。
 */
const jumpFrom = (graph, c, r, dx) => {
    const up = graph.up;
    const across = Math.max(1, graph.across);
    const body = graph.body;
    const far = Math.abs(dx);
    const dir = Math.sign(dx);
    const dt = 1 / (8 * Math.max(up, across));
    const bottom = graph.region.r0 + graph.region.h;
    // 高度：h = h0 − 4·up·(t − t0)²。起跳时顶点在 t = 0.5、高 up；撞顶以后顶点就是撞的那一下
    let t0 = 0.5;
    let h0 = up;
    let h = 0;
    let x = 0;
    let col = c;
    let row = r;
    for (let t = dt; t < 16; t += dt) {
        let next = h0 - (4 * up * (t - t0) * (t - t0));
        let feet = r - Math.floor(next + 1e-6);
        if (t < t0) {
            // 往上：头顶进了实心的格子就撞顶
            if (!clear(graph, col, Math.min(row, feet), r - Math.floor(next + body - 1e-6))) {
                t0 = t;
                h0 = h;
                next = h;
                feet = row;
            }
        } else if (feet > row) {
            // 往下：一格一格穿，看落在哪儿
            for (let into = row + 1; into <= feet; into++) {
                if (into >= bottom || into - r > MAX_DROP) return null;
                const type = typeAt(graph, col, into);
                if (type === BLOCK || type === LEDGE) return [col, into - 1];
                if (type === RAMP) return [col, into];
            }
        }
        h = next;
        row = feet;
        if (x < far) {
            const reach = Math.min(far, x + (across * dt));
            const to = Math.floor(c + 0.5 + (dir * reach));
            if (to === col) {
                x = reach;
            } else if (clear(graph, to, row, r - Math.floor(h + body - 1e-6))) {
                x = reach;
                col = to;
            }
        }
    }
    return null;
};

/**
 * 一个点的出边。每条 [到哪一列, 到哪一行, 路程, 往哪边（-1 / 0 / 1）, 是不是跳]。
 * @param {object} graph 图。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {Array<Array<number>>} 出边。
 */
const edgesOf = (graph, c, r) => {
    const id = idOf(graph, c, r);
    const had = graph.edges.get(id);
    if (had) return had;
    const list = [];
    const walked = new Set();
    const bottom = graph.region.r0 + graph.region.h;
    for (const d of [-1, 1]) {
        // 走：平着走；有斜坡、半砖的地方上下差一格
        let to = null;
        if (standable(graph, c + d, r)) to = r;
        else if (standable(graph, c + d, r - 1) && (typeAt(graph, c, r) === RAMP || typeAt(graph, c + d, r) === RAMP)) to = r - 1;
        else if (standable(graph, c + d, r + 1) && typeAt(graph, c + d, r + 1) === RAMP && fits(graph, c + d, r, false)) to = r + 1;
        if (to !== null) {
            list.push([c + d, to, 1, d, 0]);
            walked.add(`${c + d},${to}`);
            continue;
        }
        // 落：旁边是空的，走出去掉到下面第一个能站的地方
        if (!fits(graph, c + d, r, false)) continue;
        for (let down = r + 1; down < bottom && down - r <= MAX_DROP; down++) {
            if (!fits(graph, c + d, down, true)) break;
            if (standable(graph, c + d, down)) {
                list.push([c + d, down, 1 + ((down - r) * 0.5), d, 0]);
                walked.add(`${c + d},${down}`);
                break;
            }
        }
    }
    // 跳：往左右每一格各跳一次（还有原地往上：穿过头顶的单向平台），落在哪儿算哪儿
    if (graph.up > 0) {
        for (let dx = -graph.across; dx <= graph.across; dx++) {
            const land = jumpFrom(graph, c, r, dx);
            // 没到要去的那一列（半路被墙挡回来）、落回原地的不算
            if (!land || land[0] !== c + dx || (dx === 0 && land[1] === r)) continue;
            if (walked.has(`${land[0]},${land[1]}`) || !standable(graph, land[0], land[1])) continue;
            walked.add(`${land[0]},${land[1]}`);
            list.push([land[0], land[1], Math.abs(dx) + graph.up + 1 + (Math.max(0, land[1] - r) * 0.5), Math.sign(dx), 1]);
        }
    }
    graph.edges.set(id, list);
    return list;
};

/**
 * 从一个能站的格子到另一个，找一条路（A*）。
 * @param {object} graph 图。
 * @param {number} c 起点列。
 * @param {number} r 起点行。
 * @param {number} gc 目标列。
 * @param {number} gr 目标行。
 * @returns {?Array<Array<number>>} 一步一步的边 [[到哪一列, 到哪一行, 路程, 往哪边, 是不是跳], …]；
 *     已经在目标上是空的；走不到是 null。
 */
const route = (graph, c, r, gc, gr) => {
    if (!standable(graph, c, r) || !standable(graph, gc, gr)) return null;
    if (c === gc && r === gr) return [];
    const start = idOf(graph, c, r);
    const goal = idOf(graph, gc, gr);
    const w = graph.region.w;
    const best = new Map([[start, 0]]);
    const from = new Map();
    // 二叉堆：[估计的总路程, 已经走的, 点]
    const heap = [[Math.abs(gc - c), 0, start]];
    const push = item => {
        heap.push(item);
        let at = heap.length - 1;
        while (at > 0) {
            const parent = (at - 1) >> 1;
            if (heap[parent][0] <= heap[at][0]) break;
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
                const rr = l + 1;
                let small = at;
                if (l < heap.length && heap[l][0] < heap[small][0]) small = l;
                if (rr < heap.length && heap[rr][0] < heap[small][0]) small = rr;
                if (small === at) break;
                const t = heap[small];
                heap[small] = heap[at];
                heap[at] = t;
                at = small;
            }
        }
        return top;
    };
    let visits = 0;
    while (heap.length) {
        const [, done, id] = pop();
        if (done > best.get(id)) continue;
        if (id === goal) {
            const path = [];
            let at = goal;
            while (at !== start) {
                const step = from.get(at);
                path.push(step[1]);
                at = step[0];
            }
            return path.reverse();
        }
        if (++visits > MAX_VISITS) return null;
        const nc = graph.region.c0 + (id % w);
        const nr = graph.region.r0 + Math.floor(id / w);
        const edges = edgesOf(graph, nc, nr);
        for (let i = 0; i < edges.length; i++) {
            const edge = edges[i];
            const next = idOf(graph, edge[0], edge[1]);
            const total = done + edge[2];
            if (best.has(next) && best.get(next) <= total) continue;
            best.set(next, total);
            from.set(next, [id, edge]);
            push([total + Math.abs(gc - edge[0]), total, next]);
        }
    }
    return null;
};

module.exports = {makeGraph, standable, edgesOf, jumpFrom, route, EMPTY, BLOCK, LEDGE, RAMP};
