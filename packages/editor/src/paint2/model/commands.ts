import {
    BlendMode, Doc, Effect, Fill, GroupNode, NodeId, OutlineStyle, PathNode, SceneNode, Stroke,
    TextNode, drawnAs, findNode,
    groupNode, insertNodes, isParent, localBounds, matrixTo, newId, parentOf,
    pathNode, pathTo, removeNodes, solid, tightBoundsIn, updateNode, walk
} from './doc';
import {BooleanOp, Seg, combineCurves, pathSegments, segsToPath} from './booleanCurve';
import type {PathData} from './path';
import {
    offsetPath, roughen, roundCorners, simplifyPath, zigzag
} from './pathFx';
import {textToPathData} from './textToPath';
import {textOnPath} from './textOnPath';
import {warpPath} from './warp';
export type {Warp} from './warp';
import type {Warp} from './warp';
import {tweenNode} from './tween';
import {shiftFill, shiftStroke} from './recolor';
import {
    IDENTITY, Mat, Rect, Vec, apply, applyVector, compose, invert, rectUnion,
    scaling, translation, vec
} from './geom';
import {selectionBounds} from './transform';

/**
 * The things a menu item or a panel button does.
 *
 * Kept out of the React hook so they can be reasoned about and tested as plain
 * functions from document to document: given this document and this selection,
 * here is the document afterwards. The hook's job is only to decide when to
 * call them and what to put on the undo stack.
 */

/* Properties -------------------------------------------------------------- */

export const setProps = (
    doc: Doc, ids: NodeId[], patch: Partial<SceneNode>
): Doc => {
    let next = doc;
    for (const id of ids) {
        next = updateNode(next, id, node => ({...node, ...patch} as SceneNode));
    }
    return next;
};

/** Edit the fill list of every selected node that has one. */
export const editFills = (
    doc: Doc, ids: NodeId[], edit: (fills: Fill[]) => Fill[]
): Doc => {
    let next = doc;
    for (const id of ids) {
        next = updateNode(next, id, node => {
            if (node.kind !== 'path' && node.kind !== 'text') {
                return node;
            }
            const fills = edit(node.fills);
            return fills === node.fills ? node : {...node, fills};
        });
    }
    return next;
};

export const editStrokes = (
    doc: Doc, ids: NodeId[], edit: (strokes: Stroke[]) => Stroke[]
): Doc => {
    let next = doc;
    for (const id of ids) {
        next = updateNode(next, id, node => {
            if (node.kind !== 'path' && node.kind !== 'text') {
                return node;
            }
            const strokes = edit(node.strokes);
            return strokes === node.strokes ? node : {...node, strokes};
        });
    }
    return next;
};

export const editEffects = (
    doc: Doc, ids: NodeId[], edit: (effects: Effect[]) => Effect[]
): Doc => {
    let next = doc;
    for (const id of ids) {
        next = updateNode(next, id, node => {
            const effects = edit(node.effects ?? []);
            return {...node, effects};
        });
    }
    return next;
};

/** A sensible new fill: the colour of the last one, or a mid blue. */
export const nextFill = (fills: Fill[]): Fill => {
    const last = fills[fills.length - 1];
    if (last && last.kind === 'solid') {
        return solid(last.colour);
    }
    return solid('#4c97ff');
};

export const nextStroke = (strokes: Stroke[]): Stroke => {
    const last = strokes[strokes.length - 1];
    return last
        ? {...last, fill: {...last.fill}}
        : {fill: solid('#000000'), width: 1, align: 'center', join: 'round', cap: 'round'};
};

export const nextEffect = (kind: Effect['kind']): Effect => {
    switch (kind) {
    case 'dropShadow':
        return {kind, offset: vec(0, 4), blur: 8, spread: 0, colour: 'rgba(0,0,0,0.25)'};
    case 'innerShadow':
        return {kind, offset: vec(0, 2), blur: 6, spread: 0, colour: 'rgba(0,0,0,0.25)'};
    case 'layerBlur':
        return {kind, blur: 6};
    default:
        return {kind: 'backgroundBlur', blur: 12};
    }
};

/* Order ------------------------------------------------------------------- */

/**
 * Move nodes within their parent's list.
 *
 * `to` is 'front', 'back', 'forward' or 'backward'. Several nodes keep their
 * relative order, which is what makes bringing a group of shapes forward feel
 * like moving one thing.
 */
export const reorder = (
    doc: Doc, ids: NodeId[], to: 'front' | 'back' | 'forward' | 'backward'
): Doc => {
    const want = new Set(ids);
    const shuffle = (list: SceneNode[]): SceneNode[] => {
        const picked = list.filter(n => want.has(n.id));
        if (picked.length === 0) {
            return list;
        }
        const rest = list.filter(n => !want.has(n.id));
        if (to === 'front') {
            return [...rest, ...picked];
        }
        if (to === 'back') {
            return [...picked, ...rest];
        }
        // One step, computed from the original positions so that a run of
        // selected nodes moves together rather than piling up.
        const out = [...list];
        const indices = list.map((n, i) => (want.has(n.id) ? i : -1))
            .filter(i => i !== -1);
        if (to === 'forward') {
            for (let k = indices.length - 1; k >= 0; k--) {
                const i = indices[k];
                if (i + 1 < out.length && !want.has(out[i + 1].id)) {
                    [out[i], out[i + 1]] = [out[i + 1], out[i]];
                }
            }
        } else {
            for (const i of indices) {
                if (i - 1 >= 0 && !want.has(out[i - 1].id)) {
                    [out[i], out[i - 1]] = [out[i - 1], out[i]];
                }
            }
        }
        return out;
    };

    const deep = (nodes: SceneNode[]): SceneNode[] => {
        const shuffled = shuffle(nodes);
        let changed = shuffled !== nodes;
        const out = shuffled.map(node => {
            if (!isParent(node)) {
                return node;
            }
            const kids = deep(node.children);
            if (kids === node.children) {
                return node;
            }
            changed = true;
            return {...node, children: kids};
        });
        return changed ? out : nodes;
    };

    const children = deep(doc.children);
    return children === doc.children ? doc : {...doc, children};
};

/* Grouping ---------------------------------------------------------------- */

/* Boolean --------------------------------------------------------------- */

/**
 * 把选中的形状加、减、交、叉成一个。
 *
 * 结果放在最底下那个的位置上，样式也用它的 —— 跟 Figma 一致，而且符合直觉：
 * 减法里被保留的就是底下那个，颜色跟着走不会让人吃惊。
 *
 * 只认路径。选中里有组、图片或文字就整个不做，返回原样 —— 「悄悄跳过一部分」
 * 比「什么都没发生」更难发现。
 */
export const booleanOp = (
    doc: Doc, ids: NodeId[], op: BooleanOp
): {doc: Doc; id: NodeId | null} => {
    if (ids.length < 2) {
        return {doc, id: null};
    }
    // 按图层顺序，底下的在前。
    const order = new Map<NodeId, number>();
    let seen = 0;
    for (const node of walk(doc.children)) {
        order.set(node.id, seen++);
    }
    const picked = [...ids]
        .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
        .map(id => findNode(doc, id))
        .filter((n): n is PathNode => !!n && n.kind === 'path');
    if (picked.length !== ids.length) {
        return {doc, id: null};
    }

    const bottom = picked[0];
    const parent = parentOf(doc, bottom.id);
    const intoParent = invert(matrixTo(doc, bottom.id)) ?? IDENTITY;
    const toParent = compose(bottom.transform, intoParent);

    let made: PathNode;
    if (op === 'exclude') {
        /*
         * 异或不用算交点。
         *
         * 两个形状叠在一起、按奇偶规则填充，重叠的部分正好被数了两次而落空 ——
         * 这就是异或的定义。于是曲线一条都不用拍成折线，原样搬过来即可。
         */
        const subPaths = picked.flatMap(node => {
            const m = compose(toParent, matrixTo(doc, node.id));
            return node.path.subPaths.map(sub => ({
                ...sub,
                anchors: sub.anchors.map(a => ({
                    at: apply(m, a.at),
                    in: applyVector(m, a.in),
                    out: applyVector(m, a.out),
                    join: a.join
                }))
            }));
        });
        made = {
            ...pathNode({subPaths}, bottom.fills, bottom.strokes),
            fillRule: 'evenodd',
            opacity: bottom.opacity,
            blend: bottom.blend,
            effects: bottom.effects,
            name: bottom.name
        };
    } else {
        /*
         * 容差按整体大小定。
         *
         * 求交、判重合、串接头都用它。固定值在一个 3000 单位宽的图上太松、在 10
         * 单位宽的图上又太紧，取包围盒的千分之一两头都合适。
         */
        const boxes = picked.map(n => tightBoundsIn(n));
        const span = boxes.reduce((most, b) => Math.max(
            most, b ? Math.max(b.width, b.height) : 0
        ), 1);
        const tolerance = span / 1000;

        /*
         * 在曲线上直接做，不拍成折线。
         *
         * 结果的节点数 = 原始节点数 + 交点数：矩形减个圆是五个节点带两段真圆弧，
         * 而不是三百个点拼出来的多边形。见 booleanCurve。
         */
        let segs = pathSegments(picked[0].path, matrixTo(doc, picked[0].id));
        let path: PathData = {subPaths: []};
        for (const node of picked.slice(1)) {
            const next = pathSegments(node.path, matrixTo(doc, node.id));
            path = combineCurves(segs, next, op, tolerance);
            segs = pathSegments(path, IDENTITY);
        }
        if (path.subPaths.length === 0) {
            // 交集为空之类：不留一个看不见的空壳。
            return {doc: removeNodes(doc, ids), id: null};
        }
        made = {
            ...pathNode({
                subPaths: path.subPaths.map(sub => ({
                    ...sub,
                    anchors: sub.anchors.map(a => ({...a, at: apply(toParent, a.at)}))
                }))
            }, bottom.fills, bottom.strokes),
            fillRule: 'nonzero',
            opacity: bottom.opacity,
            blend: bottom.blend,
            effects: bottom.effects,
            name: bottom.name
        };
    }

    const siblings = parent
        ? (findNode(doc, parent) as GroupNode | null)?.children ?? []
        : doc.children;
    const at = siblings.filter(n => !ids.includes(n.id))
        .findIndex(n => (order.get(n.id) ?? 0) > (order.get(bottom.id) ?? 0));
    const without = removeNodes(doc, ids);
    return {
        doc: insertNodes(without, parent, at < 0 ? siblings.length : at, [made]),
        id: made.id
    };
};

/* Components (a reusable-drawing stamp) ----------------------------------- */

/** Fresh ids down a subtree, so a stored component can be stamped many times. */
const reId = (node: SceneNode): SceneNode => {
    if (node.kind === 'group') {
        return {...node, id: newId(), children: node.children.map(reId)};
    }
    return {...node, id: newId()};
};

/**
 * Drop copies of some stored nodes into the document (top level).
 *
 * 给了 centre 就把整组东西搬到那一点上（包围盒中心对齐）—— 拖进来的组件得落在
 * 鼠标那儿，而不是当初存它时的坐标（那可能在视野外）。
 */
export const stampNodes = (
    doc: Doc, nodes: SceneNode[], centre?: Vec, opts: {keepIds?: boolean} = {}
): {doc: Doc; ids: NodeId[]} => {
    if (nodes.length === 0) {
        return {doc, ids: []};
    }
    /*
     * keepIds：跨画板接力（transfer）是"同一个东西搬过去"，不是复制 —— id 不变，协作里
     * 别人看到的就是一次移动而不是一删一建（评审 1.2）。目标文档里撞了 id 才换新的。
     */
    const taken = new Set<NodeId>();
    if (opts.keepIds) {
        const walk = (list: SceneNode[]): void => {
            for (const n of list) {
                taken.add(n.id);
                if (n.kind === 'group') {
                    walk(n.children);
                }
            }
        };
        walk(doc.children);
    }
    const keep = (node: SceneNode): SceneNode => {
        if (taken.has(node.id)) {
            return reId(node);
        }
        taken.add(node.id);
        return node.kind === 'group' ? {...node, children: node.children.map(keep)} : node;
    };
    let cloned = nodes.map(opts.keepIds ? keep : reId);
    if (centre) {
        let box: Rect | null = null;
        for (const node of cloned) {
            box = rectUnion(box, tightBoundsIn(node));
        }
        if (box) {
            const dx = centre.x - (box.x + (box.width / 2));
            const dy = centre.y - (box.y + (box.height / 2));
            cloned = cloned.map(node => ({
                ...node,
                transform: compose(translation(dx, dy), node.transform)
            }));
        }
    }
    return {
        doc: insertNodes(doc, null, doc.children.length, cloned),
        ids: cloned.map(n => n.id)
    };
};

/* Blend ------------------------------------------------------------------- */

/** Two path nodes selected, so a blend has a start and an end. */
export const canBlend = (doc: Doc, ids: NodeId[]): boolean =>
    ids.filter(id => findNode(doc, id)?.kind === 'path').length >= 2;

/**
 * Blend two shapes: drop `steps` in-between copies that morph from one to the
 * other, like Illustrator's blend tool. Reuses the frame-tween interpolation
 * (transform, shape, colour), just within one costume instead of across frames.
 */
export const blend = (doc: Doc, ids: NodeId[], steps: number): {doc: Doc; ids: NodeId[]} => {
    const order = new Map<NodeId, number>();
    let seen = 0;
    for (const node of walk(doc.children)) {
        order.set(node.id, seen++);
    }
    const picked = [...ids]
        .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
        .map(id => findNode(doc, id))
        .filter((n): n is PathNode => !!n && n.kind === 'path');
    if (picked.length < 2 || steps < 1) {
        return {doc, ids: []};
    }
    const a = picked[0];
    const b = picked[picked.length - 1];
    const made: SceneNode[] = [];
    for (let k = 1; k <= steps; k++) {
        const t = k / (steps + 1);
        made.push({...tweenNode(a, b, t), id: newId()});
    }
    const parent = parentOf(doc, a.id);
    const siblings = parent
        ? (findNode(doc, parent) as GroupNode | null)?.children ?? []
        : doc.children;
    const at = siblings.findIndex(n => n.id === a.id);
    return {
        doc: insertNodes(doc, parent, (at < 0 ? siblings.length : at) + 1, made),
        ids: made.map(n => n.id)
    };
};

/* Recolour ---------------------------------------------------------------- */

const recolourNode = (node: SceneNode, dHue: number, sMul: number, lMul: number): SceneNode => {
    if (node.kind === 'path' || node.kind === 'text') {
        return {
            ...node,
            fills: node.fills.map(f => shiftFill(f, dHue, sMul, lMul)),
            strokes: node.strokes.map(s => shiftStroke(s, dHue, sMul, lMul))
        };
    }
    if (node.kind === 'group') {
        return {...node, children: node.children.map(c => recolourNode(c, dHue, sMul, lMul))};
    }
    return node;
};

/** Shift every colour under the selection: hue in degrees, sat/light as factors. */
export const recolorCmd = (
    doc: Doc, ids: NodeId[], dHue: number, sMul: number, lMul: number
): Doc => {
    let out = doc;
    for (const id of ids) {
        out = updateNode(out, id, node => recolourNode(node, dHue, sMul, lMul));
    }
    return out;
};

/* Graphic styles ---------------------------------------------------------- */

/** A reusable look: fills, strokes, effects, opacity and blend together. */
export interface GraphicStyle {
    fills: Fill[];
    strokes: Stroke[];
    effects: Effect[];
    opacity?: number;
    blend?: BlendMode;
}

/** Pull a node's whole appearance out as a style. */
export const styleOf = (node: SceneNode): GraphicStyle => ({
    fills: node.kind === 'path' || node.kind === 'text' ? node.fills : [],
    strokes: node.kind === 'path' || node.kind === 'text' ? node.strokes : [],
    effects: node.effects ?? [],
    opacity: node.opacity,
    blend: node.blend
});

/** Paint a saved style onto every selected node. */
export const applyStyle = (doc: Doc, ids: NodeId[], style: GraphicStyle): Doc => {
    let out = doc;
    for (const id of ids) {
        out = updateNode(out, id, node => {
            const base = {
                ...node,
                effects: style.effects,
                opacity: style.opacity,
                blend: style.blend
            };
            if (node.kind === 'path' || node.kind === 'text') {
                return {...base, fills: style.fills, strokes: style.strokes} as SceneNode;
            }
            return base as SceneNode;
        });
    }
    return out;
};

/* Pathfinder -------------------------------------------------------------- */

export type Pathfinder = 'divide' | 'trim' | 'crop' | 'minusBack';

/**
 * 路径查找器:像 Illustrator 那样,对一堆重叠的路径做分割 / 修边 / 裁剪 / 减去后方,
 * 结果可能是好几块各自带颜色的路径 —— 这是它跟普通布尔(只出一个形状)的区别。
 *
 * - divide 分割:所有重叠处都切成独立的小块,重叠区归上面那层的颜色。
 * - trim 修边:每一层被它上面的层盖住的部分删掉,层还是各自独立、各留各的颜色。
 * - crop 裁剪:只留在最上层形状里面的部分,丢掉最上层本身。
 * - minusBack 减去后方:最上层减掉下面所有层。
 *
 * 只认路径(跟布尔一样),选中里有别的就原样返回。结果放到顶层、用世界坐标,免得
 * 还要迁就原来所在组的变换。
 */
export const pathfinder = (
    doc: Doc, ids: NodeId[], mode: Pathfinder
): {doc: Doc; ids: NodeId[]} => {
    if (ids.length < 2) {
        return {doc, ids: []};
    }
    const order = new Map<NodeId, number>();
    let seen = 0;
    for (const node of walk(doc.children)) {
        order.set(node.id, seen++);
    }
    const picked = [...ids]
        .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
        .map(id => findNode(doc, id))
        .filter((n): n is PathNode => !!n && n.kind === 'path');
    if (picked.length !== ids.length) {
        return {doc, ids: []};
    }

    const boxes = picked.map(n => tightBoundsIn(n));
    const span = boxes.reduce((most, b) => Math.max(
        most, b ? Math.max(b.width, b.height) : 0
    ), 1);
    const tolerance = span / 1000;

    // 跟布尔一样走曲线，不拍折线；见 booleanCurve。
    const flats = picked.map(node => {
        const segs = pathSegments(node.path, matrixTo(doc, node.id));
        return {node, segs, path: segsToPath(segs)};
    });
    const combine = (
        left: Seg[][], right: Seg[][], op: 'union' | 'subtract' | 'intersect'
    ): {path: PathData; segs: Seg[][]} => {
        const path = combineCurves(left, right, op, tolerance);
        return {path, segs: pathSegments(path, IDENTITY)};
    };

    interface Piece {
        path: PathData;
        segs: Seg[][];
        src: PathNode;
    }
    let results: Piece[] = [];
    if (mode === 'crop') {
        const top = flats[flats.length - 1];
        for (const f of flats.slice(0, -1)) {
            const got = combine(f.segs, top.segs, 'intersect');
            if (got.path.subPaths.length > 0) {
                results.push({...got, src: f.node});
            }
        }
    } else if (mode === 'trim') {
        for (let i = 0; i < flats.length; i++) {
            let cur = {path: flats[i].path, segs: flats[i].segs};
            for (let j = i + 1; j < flats.length && cur.segs.length > 0; j++) {
                cur = combine(cur.segs, flats[j].segs, 'subtract');
            }
            if (cur.path.subPaths.length > 0) {
                results.push({...cur, src: flats[i].node});
            }
        }
    } else if (mode === 'minusBack') {
        const top = flats[flats.length - 1];
        let cur = {path: top.path, segs: top.segs};
        for (let j = 0; j < flats.length - 1 && cur.segs.length > 0; j++) {
            cur = combine(cur.segs, flats[j].segs, 'subtract');
        }
        if (cur.path.subPaths.length > 0) {
            results.push({...cur, src: top.node});
        }
    } else {
        // divide:逐层把已有区块切成"在这层里/不在这层里"两半,增量搭出平面分划。
        let regions: Piece[] = [];
        for (const f of flats) {
            const next: Piece[] = [];
            let remainder = {path: f.path, segs: f.segs};
            for (const region of regions) {
                const inter = combine(region.segs, f.segs, 'intersect');
                const diff = combine(region.segs, f.segs, 'subtract');
                if (inter.path.subPaths.length > 0) {
                    next.push({...inter, src: f.node});
                }
                if (diff.path.subPaths.length > 0) {
                    next.push({...diff, src: region.src});
                }
                if (remainder.segs.length > 0) {
                    remainder = combine(remainder.segs, region.segs, 'subtract');
                }
            }
            if (remainder.path.subPaths.length > 0) {
                next.push({...remainder, src: f.node});
            }
            regions = next;
        }
        results = regions;
    }

    if (results.length === 0) {
        return {doc: removeNodes(doc, ids), ids: []};
    }

    const made = results.map(region => ({
        ...pathNode(region.path, region.src.fills, region.src.strokes),
        fillRule: 'nonzero' as const,
        opacity: region.src.opacity,
        blend: region.src.blend,
        effects: region.src.effects,
        transform: IDENTITY
    }));
    const without = removeNodes(doc, ids);
    return {
        doc: insertNodes(without, null, without.children.length, made),
        ids: made.map(n => n.id)
    };
};

/**
 * Make one path out of several, keeping every sub-path -- a compound path.
 *
 * Unlike a boolean, nothing is cut away: the sub-paths are gathered as they are
 * into a single node filled by the even-odd rule, so a ring inside another ring
 * reads as a hole (a donut, a letter O) while separate shapes just sit side by
 * side. It is reversible -- releaseCompound splits it back -- which is what
 * makes it a compound path rather than an exclude.
 */
export const buildCompound = (doc: Doc, ids: NodeId[]): {doc: Doc; id: NodeId | null} => {
    if (ids.length < 2) {
        return {doc, id: null};
    }
    const order = new Map<NodeId, number>();
    let seen = 0;
    for (const node of walk(doc.children)) {
        order.set(node.id, seen++);
    }
    const picked = [...ids]
        .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
        .map(id => findNode(doc, id))
        .filter((n): n is PathNode => !!n && n.kind === 'path');
    if (picked.length !== ids.length) {
        return {doc, id: null};
    }
    const bottom = picked[0];
    const parent = parentOf(doc, bottom.id);
    const intoParent = invert(matrixTo(doc, bottom.id)) ?? IDENTITY;
    const toParent = compose(bottom.transform, intoParent);

    const subPaths = picked.flatMap(node => {
        const m = compose(toParent, matrixTo(doc, node.id));
        return node.path.subPaths.map(sub => ({
            ...sub,
            anchors: sub.anchors.map(a => ({
                at: apply(m, a.at),
                in: applyVector(m, a.in),
                out: applyVector(m, a.out),
                join: a.join
            }))
        }));
    });
    const made: PathNode = {
        ...pathNode({subPaths}, bottom.fills, bottom.strokes),
        transform: toParent,
        fillRule: 'evenodd',
        opacity: bottom.opacity,
        blend: bottom.blend,
        effects: bottom.effects,
        name: bottom.name
    };
    const siblings = parent
        ? (findNode(doc, parent) as GroupNode | null)?.children ?? []
        : doc.children;
    const at = siblings.filter(n => !ids.includes(n.id))
        .findIndex(n => (order.get(n.id) ?? 0) > (order.get(bottom.id) ?? 0));
    const without = removeNodes(doc, ids);
    return {
        doc: insertNodes(without, parent, at < 0 ? siblings.length : at, [made]),
        id: made.id
    };
};

/** A compound path is a path with more than one sub-path. */
export const canReleaseCompound = (doc: Doc, ids: NodeId[]): boolean =>
    ids.some(id => {
        const n = findNode(doc, id);
        return !!n && n.kind === 'path' && n.path.subPaths.length > 1;
    });

/**
 * Split a compound path back into one path per sub-path.
 *
 * Each piece keeps the compound's transform, so it stays exactly where it was;
 * the even-odd hole becomes a plain filled shape once it is on its own.
 */
export const releaseCompound = (doc: Doc, ids: NodeId[]): {doc: Doc; ids: NodeId[]} => {
    let out = doc;
    const madeIds: NodeId[] = [];
    for (const id of ids) {
        const node = findNode(out, id);
        if (!node || node.kind !== 'path' || node.path.subPaths.length < 2) {
            madeIds.push(id);
            continue;
        }
        const parent = parentOf(out, id);
        const siblings = parent
            ? (findNode(out, parent) as GroupNode | null)?.children ?? []
            : out.children;
        const at = siblings.findIndex(n => n.id === id);
        const made: PathNode[] = node.path.subPaths.map(sub => ({
            ...pathNode({subPaths: [sub]}, node.fills, node.strokes),
            transform: node.transform,
            fillRule: 'nonzero',
            opacity: node.opacity,
            blend: node.blend,
            effects: node.effects
        }));
        out = insertNodes(removeNodes(out, [id]), parent, at < 0 ? siblings.length : at, made);
        madeIds.push(...made.map(m => m.id));
    }
    return {doc: out, ids: madeIds};
};

/**
 * Wrap the selection in a group, in place.
 *
 * The group goes where the frontmost member was, so grouping does not change
 * what is in front of what. Only members sharing a parent can be grouped;
 * gathering nodes from different groups would have to move them, which is a
 * different operation and a surprising one.
 *
 * 一层也能编：图层面板里右键一层点「编组」，就是给它套一个组，好往里拖别的层
 * （Figma 也是这样）。
 */
export const group = (doc: Doc, ids: NodeId[]): {doc: Doc; id: NodeId | null} => {
    if (ids.length < 1) {
        return {doc, id: null};
    }
    const parent = parentOf(doc, ids[0]);
    for (const id of ids) {
        if (parentOf(doc, id) !== parent) {
            return {doc, id: null};
        }
    }
    const siblings = parent
        ? (findNode(doc, parent) as GroupNode | null)?.children ?? []
        : doc.children;
    const want = new Set(ids);
    const picked = siblings.filter(n => want.has(n.id));
    if (picked.length < 1) {
        return {doc, id: null};
    }
    const frontmost = siblings.reduce(
        (best, n, i) => (want.has(n.id) ? i : best), 0
    );
    const before = siblings.slice(0, frontmost + 1).filter(n => !want.has(n.id)).length;

    const made = groupNode(picked);
    const without = removeNodes(doc, ids);
    return {doc: insertNodes(without, parent, before, [made]), id: made.id};
};

/**
 * Undo a group, keeping every child exactly where it looks.
 *
 * The group's own transform has to be folded into each child, or a rotated or
 * scaled group would fling its children about the moment it was opened.
 */
export const ungroup = (doc: Doc, ids: NodeId[]): {doc: Doc; ids: NodeId[]} => {
    let next = doc;
    const freed: NodeId[] = [];
    for (const id of ids) {
        const node = findNode(next, id);
        if (!node || node.kind !== 'group') {
            continue;
        }
        const parent = parentOf(next, id);
        const siblings = parent
            ? (findNode(next, parent) as GroupNode | null)?.children ?? []
            : next.children;
        const at = siblings.findIndex(n => n.id === id);
        const children = node.children.map(child => ({
            ...child,
            transform: compose(node.transform, child.transform)
        }));
        freed.push(...children.map(c => c.id));
        next = insertNodes(removeNodes(next, [id]), parent, at, children);
    }
    return {doc: next, ids: freed};
};

/* Clipping mask ----------------------------------------------------------- */

/** A clip needs the topmost object as the mask and something under it to clip. */
export const canClip = (doc: Doc, ids: NodeId[]): boolean =>
    ids.length >= 2 && ids.every(id => parentOf(doc, id) === parentOf(doc, ids[0]));

/** Whether any selected node is itself a clip group. */
export const hasClip = (doc: Doc, ids: NodeId[]): boolean =>
    ids.some(id => {
        const n = findNode(doc, id);
        return !!n && n.kind === 'group' && !!n.clip;
    });

/**
 * Clip the selection with the topmost object.
 *
 * The frontmost selected shape becomes the mask: only what falls inside its
 * outline shows. It is a group with `clip` set, and the renderer already knows
 * to use the group's first child as the mask (see render.ts), so building one is
 * grouping the selection and moving the mask to the front of the children.
 *
 * The mask's own fill is not painted -- only its shape matters -- which is how a
 * clipping mask behaves in Figma and Illustrator. Reversible with releaseClip.
 */
export const buildClip = (doc: Doc, ids: NodeId[]): {doc: Doc; id: NodeId | null} => {
    if (!canClip(doc, ids)) {
        return {doc, id: null};
    }
    const {doc: grouped, id} = group(doc, ids);
    if (!id) {
        return {doc, id: null};
    }
    return {
        doc: updateNode(grouped, id, node => {
            if (node.kind !== 'group' || node.children.length < 2) {
                return node;
            }
            // group() leaves children in z-order (last is frontmost); the
            // renderer masks with children[0], so the frontmost is the mask.
            const kids = node.children;
            const mask = kids[kids.length - 1];
            return {...node, clip: true, children: [mask, ...kids.slice(0, -1)]};
        }),
        id
    };
};

/** Turn a clip group back into an ordinary group (the mask shows again). */
export const releaseClip = (doc: Doc, ids: NodeId[]): Doc => {
    let out = doc;
    for (const id of ids) {
        const node = findNode(out, id);
        if (node && node.kind === 'group' && node.clip) {
            out = updateNode(out, id, n => (n.kind === 'group' ? {...n, clip: false} : n));
        }
    }
    return out;
};

/* Path effects ------------------------------------------------------------ */

/** Run a transform over every selected path node, in place. */
const eachPath = (
    doc: Doc, ids: NodeId[], fn: (node: PathNode) => PathNode
): Doc => {
    let out = doc;
    for (const id of ids) {
        const node = findNode(out, id);
        if (node && node.kind === 'path') {
            out = updateNode(out, id, () => fn(node));
        }
    }
    return out;
};

/** Whether any selected node is a path (path effects apply to those). */
export const hasPath = (doc: Doc, ids: NodeId[]): boolean =>
    ids.some(id => findNode(doc, id)?.kind === 'path');

/** Bake rounded corners into the geometry. */
export const roundCornersCmd = (doc: Doc, ids: NodeId[], radius: number): Doc =>
    eachPath(doc, ids, n => ({...n, path: roundCorners(n.path, radius)}));

/** Thin out anchors, keeping the shape within `tolerance`. */
export const simplifyCmd = (doc: Doc, ids: NodeId[], tolerance: number): Doc =>
    eachPath(doc, ids, n => ({...n, path: simplifyPath(n.path, tolerance)}));

/** Offset the outline outward (positive) or inward (negative). */
export const offsetCmd = (doc: Doc, ids: NodeId[], dist: number): Doc =>
    eachPath(doc, ids, n => ({...n, path: offsetPath(n.path, dist)}));

/** Jitter the outline (size = max displacement, detail = point spacing). */
export const roughenCmd = (doc: Doc, ids: NodeId[], size: number, detail: number): Doc =>
    eachPath(doc, ids, n => ({...n, path: roughen(n.path, size, detail)}));

/** Add zig-zag ridges of height `size` along the outline. */
export const zigzagCmd = (
    doc: Doc, ids: NodeId[], size: number, detail: number, smooth: boolean
): Doc => eachPath(doc, ids, n => ({...n, path: zigzag(n.path, size, detail, smooth)}));

/** Envelope-warp the geometry (arch, wave, bulge), amount in roughly -1..1. */
export const warpCmd = (doc: Doc, ids: NodeId[], mode: Warp, amount: number): Doc =>
    eachPath(doc, ids, n => ({...n, path: warpPath(n.path, mode, amount)}));

/**
 * Draw the stroke as a filled shape -- or stop doing so, with `null`.
 *
 * Only a flag: the line keeps its own points and its own stroke, and the shape
 * is worked out when it is drawn (see PathNode.outline and drawnAs).  So the
 * three styles can be switched between as often as you like, and each switch
 * is computed from the original line rather than from the last result.
 *
 * Baking it in instead would make the second press outline the outline, and
 * each pass resamples and offsets along the normals -- the point count doubles
 * every time and the shape creeps outwards, so a few presses turn a drawn line
 * into a spray of spikes.
 */
export const setOutlineCmd = (doc: Doc, ids: NodeId[], style: OutlineStyle | null): Doc =>
    eachPath(doc, ids, node => ({...node, outline: style ?? undefined}));

/** The style the selection is drawn with, or null if they disagree. */
export const outlineOf = (doc: Doc, ids: NodeId[]): OutlineStyle | null => {
    const styles = new Set<OutlineStyle | undefined>();
    for (const id of ids) {
        const node = findNode(doc, id);
        if (node && node.kind === 'path') {
            styles.add(node.outline);
        }
    }
    return styles.size === 1 ? [...styles][0] ?? null : null;
};

/**
 * Make the outline permanent: the shape becomes the path, the stroke is gone.
 *
 * The non-destructive form covers the drawing; this is for when the ribbon
 * itself needs to be edited -- node by node, or as one side of a boolean.
 * There is no way back from it, which is why it is a separate command rather
 * than what the buttons do.
 */
export const flattenOutlineCmd = (doc: Doc, ids: NodeId[]): Doc =>
    eachPath(doc, ids, node => {
        if (!node.outline) {
            return node;
        }
        const drawn = drawnAs(node);
        return {
            ...node,
            path: drawn.path,
            fills: drawn.fills,
            strokes: drawn.strokes,
            fillRule: drawn.fillRule,
            outline: undefined,
            cornerRadius: undefined,
            cornerSmoothing: undefined
        };
    });

/* Text on a path ---------------------------------------------------------- */

/** Selection has both a text node and a path node to lay it on. */
export const canTextOnPath = (doc: Doc, ids: NodeId[]): boolean => {
    const kinds = ids.map(id => findNode(doc, id)?.kind);
    return kinds.includes('text') && kinds.includes('path');
};

/**
 * Lay a text's glyphs along a path.
 *
 * Takes the first selected text and the first selected path, bakes the glyphs
 * onto the path as outlines (in the path's own space, kept beside it so the
 * path stays as a guide), and drops the original text. Async for the font.
 */
export const textOnPathCmd = async (doc: Doc, ids: NodeId[]): Promise<Doc> => {
    const nodes = ids.map(id => findNode(doc, id));
    const textNode = nodes.find((n): n is TextNode => !!n && n.kind === 'text');
    const pathHost = nodes.find((n): n is PathNode => !!n && n.kind === 'path');
    if (!textNode || !pathHost) {
        return doc;
    }
    const made = await textOnPath(textNode, pathHost.path);
    if (!made) {
        return doc;
    }
    const parent = parentOf(doc, pathHost.id);
    const siblings = parent
        ? (findNode(doc, parent) as GroupNode | null)?.children ?? []
        : doc.children;
    const at = siblings.findIndex(n => n.id === pathHost.id);
    const node: PathNode = {
        ...pathNode(made, textNode.fills.length > 0 ? textNode.fills : [solid('#000000')], []),
        transform: pathHost.transform,
        fillRule: 'nonzero',
        opacity: textNode.opacity,
        blend: textNode.blend,
        effects: textNode.effects
    };
    const without = removeNodes(doc, [textNode.id]);
    // 文字节点删掉后,path 的兄弟位置可能变,重新定位。
    const sibs2 = parent
        ? (findNode(without, parent) as GroupNode | null)?.children ?? []
        : without.children;
    const at2 = sibs2.findIndex(n => n.id === pathHost.id);
    return insertNodes(without, parent, (at2 < 0 ? at : at2) + 1, [node]);
};

/* Text to outlines -------------------------------------------------------- */

/** Whether any selected node is text (text→path applies to those). */
export const hasText = (doc: Doc, ids: NodeId[]): boolean =>
    ids.some(id => findNode(doc, id)?.kind === 'text');

/**
 * 转曲的结果。
 *
 * 只回一份文档是不够的，调用方有两件事要交代：
 *
 *   - **选中该落在新路径上**。文字节点被整个删掉了，接着选它的旧 id 等于没选，
 *     属性面板会变成空的 —— 所以要给出「旧 id → 新 id」的对照。
 *   - **没转成的要说得出为什么**。取不到字体字节（没注册、没缓存、从别处粘来的
 *     SVG 带着本机没有的字体）时这个节点原样留着，静默跳过看起来就是按钮坏了。
 */
export interface TextToPathResult {
    doc: Doc;
    /** 旧文字节点 id → 转出来的路径 id。没转成的不在里面。 */
    made: Record<NodeId, NodeId>;
    /** 没转成的那些节点用的字体名，去重。 */
    missing: string[];
    /**
     * 因为有字取不到字形而没转的：字体名 → 那些字。屏幕上它们本来就是方框（哪个字体
     * 都没有），转出来也只能是方框，所以整个节点不转，让用户换字体。
     */
    noGlyph: Array<{font: string; chars: string[]}>;
}

/**
 * Turn text into vector outlines.
 *
 * Each text node becomes a path (the glyphs as one compound outline, non-zero
 * fill so counters stay hollow), in place and keeping its transform and fill.
 * Async because the font's bytes may still be loading; a node whose font we
 * cannot get the bytes for is left as text.
 */
export const textToPathCmd = async (doc: Doc, ids: NodeId[]): Promise<TextToPathResult> => {
    let out = doc;
    const made: Record<NodeId, NodeId> = {};
    const missing: string[] = [];
    const noGlyph: Array<{font: string; chars: string[]}> = [];
    for (const id of ids) {
        const node = findNode(out, id);
        if (!node || node.kind !== 'text') {
            continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const done = await textToPathData(node);
        if (done.missing.length > 0) {
            const had = noGlyph.find(g => g.font === node.font);
            if (had) {
                had.chars = [...new Set([...had.chars, ...done.missing])];
            } else {
                noGlyph.push({font: node.font, chars: done.missing});
            }
            continue;
        }
        const pathData = done.path;
        if (!pathData) {
            // 全是空白：没有轮廓可转，留着它。字形取不到的情况现在都会退到描字形，
            // `missing` 只为调用方的老分支留着。
            continue;
        }
        const parent = parentOf(out, id);
        const siblings = parent
            ? (findNode(out, parent) as GroupNode | null)?.children ?? []
            : out.children;
        const at = siblings.findIndex(n => n.id === id);
        const path: PathNode = {
            ...pathNode(pathData, node.fills, []),
            transform: node.transform,
            fillRule: 'nonzero',
            opacity: node.opacity,
            blend: node.blend,
            effects: node.effects,
            name: node.name
        };
        out = insertNodes(removeNodes(out, [id]), parent, at < 0 ? siblings.length : at, [path]);
        made[id] = path.id;
    }
    return {doc: out, made, missing, noGlyph};
};

/* Alignment --------------------------------------------------------------- */

export type Align = 'left' | 'centreX' | 'right' | 'top' | 'centreY' | 'bottom';

/**
 * Line the selection up.
 *
 * One node aligns to the whole drawing's bounds -- which is what Figma does
 * and is more useful than doing nothing. Several align to each other.
 */
export const align = (doc: Doc, ids: NodeId[], how: Align): Doc => {
    if (ids.length === 0) {
        return doc;
    }
    let frame: Rect | null = null;
    if (ids.length === 1) {
        for (const node of doc.children) {
            frame = rectUnion(frame, tightBoundsIn(node));
        }
    } else {
        frame = selectionBounds(doc, ids);
    }
    if (!frame) {
        return doc;
    }

    let next = doc;
    for (const id of ids) {
        const box = boxOf(next, id);
        if (!box) {
            continue;
        }
        let dx = 0;
        let dy = 0;
        switch (how) {
        case 'left':
            dx = frame.x - box.x;
            break;
        case 'right':
            dx = (frame.x + frame.width) - (box.x + box.width);
            break;
        case 'centreX':
            dx = (frame.x + (frame.width / 2)) - (box.x + (box.width / 2));
            break;
        case 'top':
            dy = frame.y - box.y;
            break;
        case 'bottom':
            dy = (frame.y + frame.height) - (box.y + box.height);
            break;
        default:
            dy = (frame.y + (frame.height / 2)) - (box.y + (box.height / 2));
            break;
        }
        if (dx || dy) {
            next = nudge(next, id, vec(dx, dy));
        }
    }
    return next;
};

/** Even gaps between three or more nodes, along one axis. */
export const distribute = (doc: Doc, ids: NodeId[], axis: 'x' | 'y'): Doc => {
    if (ids.length < 3) {
        return doc;
    }
    const boxes = ids
        .map(id => ({id, box: boxOf(doc, id)}))
        .filter((b): b is {id: NodeId; box: Rect} => !!b.box)
        .sort((a, b) => (axis === 'x' ? a.box.x - b.box.x : a.box.y - b.box.y));
    if (boxes.length < 3) {
        return doc;
    }

    const first = boxes[0].box;
    const last = boxes[boxes.length - 1].box;
    const span = axis === 'x'
        ? (last.x + last.width) - first.x
        : (last.y + last.height) - first.y;
    const used = boxes.reduce(
        (a, b) => a + (axis === 'x' ? b.box.width : b.box.height), 0
    );
    const gap = (span - used) / (boxes.length - 1);

    let next = doc;
    let cursor = axis === 'x' ? first.x : first.y;
    for (const {id, box} of boxes) {
        const now = axis === 'x' ? box.x : box.y;
        const by = cursor - now;
        if (Math.abs(by) > 1e-9) {
            next = nudge(next, id, axis === 'x' ? vec(by, 0) : vec(0, by));
        }
        cursor += (axis === 'x' ? box.width : box.height) + gap;
    }
    return next;
};

/** A node's bounds in document space, ignoring effects. */
const boxOf = (doc: Doc, id: NodeId): Rect | null => {
    const node = findNode(doc, id);
    if (!node) {
        return null;
    }
    const local = localBounds(node);
    if (!local) {
        return null;
    }
    const m = matrixTo(doc, id);
    const corners = [
        vec(local.x, local.y), vec(local.x + local.width, local.y),
        vec(local.x + local.width, local.y + local.height), vec(local.x, local.y + local.height)
    ].map(p => vec(
        (m.a * p.x) + (m.c * p.y) + m.e,
        (m.b * p.x) + (m.d * p.y) + m.f
    ));
    const xs = corners.map(p => p.x);
    const ys = corners.map(p => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return {x: minX, y: minY, width: Math.max(...xs) - minX, height: Math.max(...ys) - minY};
};

/** Move one node by a document-space offset, whatever it is nested inside. */
export const nudge = (doc: Doc, id: NodeId, by: Vec): Doc => {
    const node = findNode(doc, id);
    if (!node) {
        return doc;
    }
    const own = invert(node.transform);
    const parent = own ? compose(matrixTo(doc, id), own) : IDENTITY;
    const inverse = invert(parent);
    const inParent = inverse
        ? compose(inverse, compose(translation(by.x, by.y), parent))
        : translation(by.x, by.y);
    return updateNode(doc, id, n => ({...n, transform: compose(inParent, n.transform)}));
};

/* Duplicating ------------------------------------------------------------- */

/** 整棵子树换新 id，组里的孩子也换 —— 粘贴、盖组件都要用。 */
export const freshIds = (node: SceneNode): SceneNode => {
    const copy = {...node, id: newId()} as SceneNode;
    if (isParent(copy)) {
        return {...copy, children: copy.children.map(freshIds)};
    }
    return copy;
};

/**
 * Copy the selection, offset a little so the copy is visible.
 *
 * Every id is renewed, including inside groups -- two nodes with one id is the
 * kind of thing that works until something looks a node up and gets the wrong
 * one.
 */
export const duplicate = (
    doc: Doc, ids: NodeId[], by: Vec = vec(10, 10)
): {doc: Doc; ids: NodeId[]} => {
    let next = doc;
    const made: NodeId[] = [];
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node) {
            continue;
        }
        // 按 next 找位置：前面复制出来的已经插进去了，按原文档算会落到别人后面。
        const parent = parentOf(next, id);
        const siblings = parent
            ? (findNode(next, parent) as GroupNode | null)?.children ?? []
            : next.children;
        const at = siblings.findIndex(n => n.id === id) + 1;
        const copy = freshIds(node);
        made.push(copy.id);
        next = insertNodes(next, parent, at, [copy]);
        next = nudge(next, copy.id, by);
    }
    return {doc: next, ids: made};
};

/* Flipping ---------------------------------------------------------------- */

export const flip = (doc: Doc, ids: NodeId[], axis: 'x' | 'y'): Doc => {
    const box = selectionBounds(doc, ids);
    if (!box) {
        return doc;
    }
    const centre = vec(box.x + (box.width / 2), box.y + (box.height / 2));
    const m: Mat = axis === 'x' ? scaling(-1, 1, centre) : scaling(1, -1, centre);
    let next = doc;
    for (const id of ids) {
        const node = findNode(next, id);
        if (!node) {
            continue;
        }
        const own = invert(node.transform);
        const parent = own ? compose(matrixTo(next, id), own) : IDENTITY;
        const inverse = invert(parent);
        const inParent = inverse ? compose(inverse, compose(m, parent)) : m;
        next = updateNode(next, id, n => ({
            ...n, transform: compose(inParent, n.transform)
        }));
    }
    return next;
};

/* Selection helpers ------------------------------------------------------- */

export const everyId = (doc: Doc): NodeId[] =>
    doc.children.filter(n => !n.locked && !n.hidden).map(n => n.id);

/** Whether any of these can be grouped -- two or more with the same parent. */
export const canGroup = (doc: Doc, ids: NodeId[]): boolean => {
    if (ids.length < 2) {
        return false;
    }
    const parent = parentOf(doc, ids[0]);
    return ids.every(id => parentOf(doc, id) === parent);
};

export const canUngroup = (doc: Doc, ids: NodeId[]): boolean =>
    ids.some(id => findNode(doc, id)?.kind === 'group');

/* Moving in the layer tree ------------------------------------------------- */

/**
 * 在图层树里把 `id` 挪到 `target` 旁边，或者挪进 `target` 这个组。
 *
 * `place` 按图层列表说（列表最上面是画布最前面）：`above` 是挪到它前面一层，`below`
 * 是挪到它后面一层，`into` 是放进这个组、排在组里最前面。可以跨组 —— 图层列表里拖
 * 一个图形进出组就是这个。
 *
 * **画布上的位置不动。** 节点的 transform 是相对父级的，换了父级得换算：先拿它在
 * 文档里的整条变换，再除掉新父级的，得到在新父级里的那一份。不换算的话，拖进一个
 * 挪过、缩过的组，图形会跳到别处去。
 *
 * 挪走之后原来那个组要是空了，一并删掉 —— 留一个什么都没有的组，列表里多一行点不
 * 出东西的「组」。挪到自己或自己的子孙里是无意义的，原样返回。
 */
export const moveNode = (
    doc: Doc, id: NodeId, target: NodeId, place: 'above' | 'below' | 'into'
): Doc => {
    const node = findNode(doc, id);
    const goal = findNode(doc, target);
    if (!node || !goal || id === target) {
        return doc;
    }
    // 不能挪进自己的子孙里。
    if ((pathTo(doc.children, target) ?? []).some(n => n.id === id)) {
        return doc;
    }
    if (place === 'into' && goal.kind !== 'group') {
        return doc;
    }
    const world = matrixTo(doc, id);
    const oldParent = parentOf(doc, id);

    let next = removeNodes(doc, [id]);
    // 挪空了的组一路往上删（组里只剩这个组的话，它也跟着空了）。
    let emptied = oldParent;
    while (emptied && emptied !== target) {
        const group = findNode(next, emptied);
        if (!group || group.kind !== 'group' || group.children.length > 0) {
            break;
        }
        const up = parentOf(next, emptied);
        next = removeNodes(next, [emptied]);
        emptied = up;
    }
    if (!findNode(next, target)) {
        return doc;
    }

    const parent = place === 'into' ? target : parentOf(next, target);
    const siblings = parent === null
        ? next.children
        : (findNode(next, parent) as GroupNode).children;
    // children 从后往前画：列表里的「上面」是下标大的那一边。
    let at: number;
    if (place === 'into') {
        at = siblings.length;
    } else {
        const i = siblings.findIndex(n => n.id === target);
        at = place === 'above' ? i + 1 : i;
    }
    const parentWorld = parent === null ? IDENTITY : matrixTo(next, parent);
    const inverse = invert(parentWorld);
    const local = inverse ? compose(inverse, world) : node.transform;
    return insertNodes(next, parent, at, [{...node, transform: local}]);
};

export {pathTo, walk};
