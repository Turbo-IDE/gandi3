import {Doc, NodeId, PathNode, SceneNode, findNode, matrixTo, removeNodes, updateNode} from './doc';
import {IDENTITY, Mat, Vec, apply, applyVector, compose, cubicAt, distance, invert, vec} from './geom';
import {Anchor, PathData, SubPath, nearestOnPath, segment} from './path';

/**
 * 钢笔的几何：从哪一头接着画、两条线怎么接成一条、在哪儿弯一段。
 *
 * 一条子路径两头都能续：从尾巴续就往后加点，从开头续就往前加点，不把整条倒过来 ——
 * 倒过来会让毛笔的尖头、虚线的起点这些「有方向」的画法跟着翻面，人只是想把线画长一点。
 * 所以正在画的那一头记成 `end`，往前画时「朝新点的那根手柄」是 `in`，往后画时是 `out`。
 */

export type PenEnd = 'start' | 'end';

/** 正在画的那一头：画到哪条路径、哪条子路径、哪一头。 */
export interface PenTip {
    id: NodeId;
    sub: number;
    end: PenEnd;
}

/** 朝着下一个新点的那根手柄。 */
export const forward = (end: PenEnd): 'in' | 'out' => (end === 'end' ? 'out' : 'in');
/** 朝着来路的那根手柄。 */
export const backward = (end: PenEnd): 'in' | 'out' => (end === 'end' ? 'in' : 'out');

export const tipIndex = (sub: SubPath, end: PenEnd): number =>
    (end === 'end' ? sub.anchors.length - 1 : 0);

const replaceSub = (path: PathData, index: number, sub: SubPath): PathData => ({
    subPaths: path.subPaths.map((s, i) => (i === index ? sub : s))
});

/** 在正在画的那一头加一个点。返回新点在子路径里的序号。 */
export const addAtTip = (
    path: PathData, sub: number, end: PenEnd, anchor: Anchor
): {path: PathData; index: number} => {
    const source = path.subPaths[sub];
    if (!source) {
        return {path, index: -1};
    }
    const anchors = end === 'end' ? [...source.anchors, anchor] : [anchor, ...source.anchors];
    return {
        path: replaceSub(path, sub, {...source, anchors}),
        index: end === 'end' ? anchors.length - 1 : 0
    };
};

/** 删掉正在画的那一头的点（画的过程中按 Backspace）。删空了整条子路径拿掉。 */
export const dropTip = (path: PathData, sub: number, end: PenEnd): PathData => {
    const source = path.subPaths[sub];
    if (!source) {
        return path;
    }
    if (source.anchors.length <= 1) {
        return {subPaths: path.subPaths.filter((_, i) => i !== sub)};
    }
    const anchors = end === 'end' ? source.anchors.slice(0, -1) : source.anchors.slice(1);
    return replaceSub(path, sub, {...source, anchors});
};

/** 改一个点的某些字段。 */
export const patchAnchor = (
    path: PathData, sub: number, index: number, patch: Partial<Anchor>
): PathData => {
    const source = path.subPaths[sub];
    const a = source?.anchors[index];
    if (!a) {
        return path;
    }
    return replaceSub(path, sub, {
        ...source, anchors: source.anchors.map((x, i) => (i === index ? {...a, ...patch} : x))
    });
};

/** 反过来走：点序倒过来，每个点的 in / out 对调，形状一点不变。 */
export const reverseSub = (sub: SubPath): SubPath => ({
    ...sub,
    anchors: sub.anchors.slice().reverse().map(a => ({...a, in: a.out, out: a.in}))
});

/** 一条开放子路径的某一头。 */
export interface Endpoint {
    id: NodeId;
    sub: number;
    end: PenEnd;
    /** 文档坐标。 */
    at: Vec;
}

/** 看得见、没锁的路径，连同它到文档的矩阵（一路乘下来，不逐个 matrixTo —— 那是每个都从根找一遍）。 */
const pathsIn = function* (
    nodes: SceneNode[], skip: (node: SceneNode) => boolean, m: Mat = IDENTITY
): Generator<{node: PathNode; m: Mat}> {
    for (const node of nodes) {
        if (node.hidden || node.locked || skip(node)) {
            continue;
        }
        const into = compose(m, node.transform);
        if (node.kind === 'group') {
            yield* pathsIn(node.children, skip, into);
        } else if (node.kind === 'path') {
            yield {node, m: into};
        }
    }
};

/**
 * 指针附近的开放端点：哪条路径都算（不用先选中），隐藏的、锁住的、别人拿着的不算。
 *
 * `prefer` 里的路径（正在画的、选中的）距离相同的时候先算 —— 两条线的头叠在一起时，
 * 手上正在弄的那条才是人要的。
 */
export const endpointNear = (
    doc: Doc, at: Vec, radius: number, prefer: NodeId[],
    skip: (node: SceneNode) => boolean = () => false,
    exclude?: (e: Endpoint) => boolean
): Endpoint | null => {
    let best: {e: Endpoint; d: number} | null = null;
    for (const {node, m} of pathsIn(doc.children, skip)) {
        const bias = prefer.includes(node.id) ? 0 : 0.01;
        node.path.subPaths.forEach((sub, si) => {
            if (sub.closed || sub.anchors.length === 0) {
                return;
            }
            const ends: PenEnd[] = sub.anchors.length === 1 ? ['end'] : ['start', 'end'];
            for (const end of ends) {
                const p = apply(m, sub.anchors[tipIndex(sub, end)].at);
                const e: Endpoint = {id: node.id, sub: si, end, at: p};
                if (exclude?.(e)) {
                    continue;
                }
                const d = distance(p, at) + bias;
                if (d <= radius + bias && (!best || d < best.d)) {
                    best = {e, d};
                }
            }
        });
    }
    return best ? (best as {e: Endpoint}).e : null;
};

/** 指针附近某几条路径上的任意锚点。 */
export const anchorNear = (
    doc: Doc, ids: NodeId[], at: Vec, radius: number
): {id: NodeId; sub: number; index: number; at: Vec} | null => {
    let best: {hit: {id: NodeId; sub: number; index: number; at: Vec}; d: number} | null = null;
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const m = matrixTo(doc, id);
        node.path.subPaths.forEach((sub, si) => {
            sub.anchors.forEach((a, ai) => {
                const p = apply(m, a.at);
                const d = distance(p, at);
                if (d <= radius && (!best || d < best.d)) {
                    best = {hit: {id, sub: si, index: ai, at: p}, d};
                }
            });
        });
    }
    return best ? (best as {hit: {id: NodeId; sub: number; index: number; at: Vec}}).hit : null;
};

/** 指针附近某几条路径的轮廓：在哪一段、段上的 t、那一点在文档里的位置。 */
export const outlineNear = (
    doc: Doc, ids: NodeId[], at: Vec, radius: number
): {id: NodeId; sub: number; index: number; t: number; at: Vec} | null => {
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const m = matrixTo(doc, id);
        const inverse = invert(m);
        if (!inverse) {
            continue;
        }
        const scale = Math.max(Math.hypot(inverse.a, inverse.b), Math.hypot(inverse.c, inverse.d));
        const found = nearestOnPath(node.path, apply(inverse, at), radius * scale);
        if (found) {
            const sub = node.path.subPaths[found.sub];
            const next = sub.anchors[(found.index + 1) % sub.anchors.length];
            const point = cubicAt(segment(sub.anchors[found.index], next), found.t);
            return {id, sub: found.sub, index: found.index, t: found.t, at: apply(m, point)};
        }
    }
    return null;
};

/** 路径上所有锚点的文档坐标（吸附用）。 */
export const anchorPoints = (doc: Doc, ids: NodeId[]): Vec[] => {
    const out: Vec[] = [];
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const m = matrixTo(doc, id);
        for (const sub of node.path.subPaths) {
            for (const a of sub.anchors) {
                out.push(apply(m, a.at));
            }
        }
    }
    return out;
};

/** 把一个点连同手柄换到另一个坐标系。 */
const carry = (a: Anchor, m: Mat): Anchor => ({
    ...a, at: apply(m, a.at), in: applyVector(m, a.in), out: applyVector(m, a.out)
});

/**
 * 正在画的线落到另一条开放线的端点上：接成一条。
 *
 * 落点就是对方那个端点本身（它成了接缝），新的一段从手上这一头连过去。对方在别的
 * 图形里时，它整个并进来（别的子路径也跟着，换到这边的坐标系），那个图形删掉 ——
 * 样式留手上这条的。两边的方向尽量不动：只有两头都朝外（尾接尾、头接头）时才必须倒
 * 一条，倒的是对方那条。
 *
 * 返回新文档，以及接缝那个点在哪儿、它哪根手柄朝着来路（拖出曲线时要用）。
 */
export const joinEndpoints = (
    doc: Doc, from: PenTip, to: Endpoint
): {doc: Doc; sub: number; index: number; facing: 'in' | 'out'} | null => {
    const mine = findNode(doc, from.id);
    const theirs = findNode(doc, to.id);
    if (!mine || mine.kind !== 'path' || !theirs || theirs.kind !== 'path') {
        return null;
    }
    const drawing = mine.path.subPaths[from.sub];
    if (!drawing) {
        return null;
    }
    let other: SubPath | undefined;
    let rest: SubPath[];
    if (to.id === from.id) {
        if (to.sub === from.sub) {
            return null;
        }
        other = mine.path.subPaths[to.sub];
        rest = mine.path.subPaths.filter((_, i) => i !== from.sub && i !== to.sub);
    } else {
        const inverse = invert(matrixTo(doc, from.id));
        if (!inverse) {
            return null;
        }
        const into = compose(inverse, matrixTo(doc, to.id));
        const moved = theirs.path.subPaths.map(s => ({...s, anchors: s.anchors.map(a => carry(a, into))}));
        other = moved[to.sub];
        rest = [
            ...mine.path.subPaths.filter((_, i) => i !== from.sub),
            ...moved.filter((_, i) => i !== to.sub)
        ];
    }
    if (!other) {
        return null;
    }
    /*
     * 拼法：手上这条的尾巴 → 对方的开头。
     *   手上从尾巴画、对方给的是开头：原样 A + B；
     *   手上从开头画、对方给的是尾巴：B + A（对方在前），谁都不倒；
     *   其余两种倒对方那条。
     */
    let merged: Anchor[];
    let index: number;
    let facing: 'in' | 'out';
    if (from.end === 'end') {
        const b = to.end === 'start' ? other : reverseSub(other);
        merged = [...drawing.anchors, ...b.anchors];
        index = drawing.anchors.length;
        facing = 'in';
    } else {
        const b = to.end === 'end' ? other : reverseSub(other);
        merged = [...b.anchors, ...drawing.anchors];
        index = b.anchors.length - 1;
        facing = 'out';
    }
    const joined: SubPath = {anchors: merged, closed: false};
    const subPaths = [...rest];
    const at = Math.min(from.sub, subPaths.length);
    subPaths.splice(at, 0, joined);
    let next = updateNode(doc, from.id, node =>
        (node.kind === 'path' ? {...node, path: {subPaths}} : node));
    if (to.id !== from.id) {
        next = removeNodes(next, [to.id]);
    }
    return {doc: next, sub: at, index, facing};
};

/**
 * 按住一段曲线拖：让曲线上按下去的那一点跟着指针走。
 *
 * 两根控制柄沿同一个方向挪，挪多少按 t 分配（靠近哪头，哪头的手柄动得多）。这样挪
 * 出来的 B(t) 正好落在指针下面：3(1-t)²t·w0 + 3(1-t)t²·w1 = 1，取 w0 ∝ (1-t)、
 * w1 ∝ t。t 太靠两头时分母趋零，夹到 [0.1, 0.9]。
 */
export const bendWeights = (t: number): {w0: number; w1: number} => {
    const u = Math.min(0.9, Math.max(0.1, t));
    const k = 1 / (3 * u * (1 - u) * (((1 - u) * (1 - u)) + (u * u)));
    return {w0: k * (1 - u), w1: k * u};
};

/** 手柄长度为零 = 没有手柄。 */
export const isZero = (v: Vec): boolean => Math.abs(v.x) < 1e-9 && Math.abs(v.y) < 1e-9;

export const negate = (v: Vec): Vec => vec(-v.x, -v.y);
