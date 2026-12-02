import {Doc, NodeId, PathNode, SceneNode, findNode, localBounds, matrixTo, updateNode} from './doc';
import {IDENTITY, Mat, Rect, Vec, compose, invert, mat, rectTransform, rectUnion, rotation, scaling, translation, vec, apply, applyVector} from './geom';
import {pathBounds} from './path';
import {starMatchesPath, transformStarSpec} from './starShape';

/**
 * Moving, scaling and rotating a selection.
 *
 * Every one of these is a matrix applied *outside* a node's own transform: the
 * node keeps its own coordinates and its own shape, and what changes is how it
 * sits in the world. That is what lets several nodes be scaled together about
 * one corner without any of them being touched individually, and it is why
 * nothing here has to know what kind of node it is working on.
 */

/**
 * The box around a selection, in document coordinates.
 *
 * `matrixTo` already walks the parent chain and includes the node's own
 * transform, so this is the node's own bounds put through it -- no assumption
 * that the selection is at the top level.
 */
export const selectionBounds = (doc: Doc, ids: NodeId[]): Rect | null => {
    let box: Rect | null = null;
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node) {
            continue;
        }
        const local = localBounds(node);
        if (local) {
            box = rectUnion(box, rectTransform(matrixTo(doc, id), local));
        }
    }
    return box;
};

/**
 * 选区里真正会被缩放的那部分的包围盒。
 *
 * 路径不算描边：路径的缩放是烘进点里的（scaleSelection），描边宽度不跟着变，所以缩放
 * 只作用在线条本身上。别的节点（组、文字、位图）的缩放叠在变换上，描边跟着一起缩，
 * 照 localBounds 算。拿它和 selectionBounds 一比，差出来的就是不跟着缩的那一圈描边。
 */
export const selectionGeometryBounds = (doc: Doc, ids: NodeId[]): Rect | null => {
    let box: Rect | null = null;
    const visit = (node: SceneNode, matrix: Mat): void => {
        if (node.hidden) return;
        if (node.kind === 'group') {
            const children = node.clip ? node.children.slice(0, 1) : node.children;
            for (const child of children) visit(child, compose(matrix, child.transform));
            return;
        }
        const local = node.kind === 'path' ? pathBounds(node.path, 0) : localBounds(node);
        if (local) box = rectUnion(box, rectTransform(matrix, local));
    };
    for (const id of ids) {
        const node = findNode(doc, id);
        if (node) visit(node, matrixTo(doc, id));
    }
    return box;
};

/**
 * Apply a document-space matrix to each node in the selection.
 *
 * The matrix is in document coordinates, so a node inside a group needs it
 * expressed in the group's coordinates instead -- otherwise dragging a
 * grouped shape moves it by the group's scale rather than by the pointer.
 */
export const applyToSelection = (doc: Doc, ids: NodeId[], m: Mat): Doc => {
    let next = doc;
    for (const id of ids) {
        next = updateNode(next, id, node => ({
            ...node,
            transform: compose(inParentSpace(doc, id, m), node.transform)
        }));
    }
    return next;
};

/**
 * `m`, which is in document space, expressed in the parent of `id`.
 *
 * Without this, dragging a shape that sits inside a scaled group moves it by
 * the group's scale rather than by the pointer -- the classic "it runs away
 * from the mouse" bug. The parent's matrix is `matrixTo` for the node with the
 * node's own transform taken back off.
 */
const inParentSpace = (doc: Doc, id: NodeId, m: Mat): Mat => {
    const node = findNode(doc, id);
    if (!node) {
        return m;
    }
    const own = invert(node.transform);
    const parent = own ? compose(matrixTo(doc, id), own) : IDENTITY;
    const inverse = invert(parent);
    return inverse ? compose(inverse, compose(m, parent)) : m;
};

export const moveSelection = (doc: Doc, ids: NodeId[], by: Vec): Doc =>
    applyToSelection(doc, ids, translation(by.x, by.y));

/**
 * 缩放选区：路径节点把缩放**烘进路径点**，别的节点照旧叠进变换。
 *
 * 圆角是非破坏性的（node.cornerRadius，画的时候才在路径自己的坐标里切圆），
 * 缩放要是叠进 node.transform，画出来的圆再被拉一次 —— 横着拉矩形，四个角就成了
 * 椭圆角，用户看到的是「圆角跟着拉伸」。Figma 的做法是改形状本身，圆角半径不动，
 * 只有轮廓化（烘成几何）之后才跟着变。所以路径节点把文档空间的缩放换算到自己的
 * 局部坐标，直接作用在锚点上：anchor 是绝对点走完整矩阵，in / out 是相对向量只走
 * 线性部分。描边宽度也因此不跟着变，和 Figma 一致。
 *
 * 只对缩放这么做。移动叠进变换又快又对；旋转要是烘进点，选框就变成旋转后形状的
 * 轴对齐包围盒，手柄也跟着不对了。
 */
export const scaleSelection = (doc: Doc, ids: NodeId[], m: Mat, scaleStrokes = false): Doc => {
    // Keep group transforms unchanged when preserving stroke widths. Apply the
    // same parent-space operation recursively to every child, including clips.
    const bake = (node: PathNode, local: Mat): SceneNode => ({
        ...node,
        star: starMatchesPath(node.star, node.path) ? transformStarSpec(node.star, local) : undefined,
        path: {
            subPaths: node.path.subPaths.map(sub => ({
                ...sub,
                anchors: sub.anchors.map(a => ({
                    ...a,
                    at: apply(local, a.at),
                    in: applyVector(local, a.in),
                    out: applyVector(local, a.out)
                }))
            }))
        }
    });
    const resize = (node: SceneNode, inParent: Mat): SceneNode => {
        const own = invert(node.transform);
        if (!own) return {...node, transform: compose(inParent, node.transform)};
        const local = compose(own, compose(inParent, node.transform));
        if (scaleStrokes) {
            /*
             * 描边跟着缩放：整个缩放叠进变换。可带圆角的路径照样叠的话，横竖拉得不一样时
             * 圆角被拉成椭圆角（#412）。所以把缩放拆成两半：等比的那一份 k 照旧叠进变换，
             * 描边、效果、圆角一起按 k 变；剩下 x、y 不一样的那一份烘进路径点，圆角是按
             * 烘完的真实尺寸切的，还是圆的。合起来和整个叠进变换画在同一个位置。
             */
            if (node.kind === 'path' && isRounded(node) && isDistorted(local)) {
                const k = Math.sqrt(Math.abs((local.a * local.d) - (local.b * local.c)));
                if (k > 1e-9) {
                    return {
                        ...bake(node, compose(scaling(1 / k), local)),
                        transform: compose(node.transform, scaling(k))
                    };
                }
            }
            return {...node, transform: compose(inParent, node.transform)};
        }
        if (node.kind === 'group') {
            return {...node, children: node.children.map(child => resize(child, local))};
        }
        if (node.kind !== 'path') {
            return {...node, transform: compose(inParent, node.transform)};
        }
        return bake(node, local);
    };
    let next = doc;
    for (const id of ids) {
        next = updateNode(next, id, node => resize(node, inParentSpace(doc, id, m)));
    }
    return next;
};

/** 路径上有没有圆角：整条的 cornerRadius，或者某个锚点自己的。 */
const isRounded = (node: PathNode): boolean => {
    const r = node.cornerRadius;
    if (Array.isArray(r) ? r.some(v => v > 0) : (r ?? 0) > 0) return true;
    return node.path.subPaths.some(sub => sub.anchors.some(a => (a.cornerRadius ?? 0) > 0));
};

/**
 * 这个变换会不会把圆拉成椭圆：x、y 两个方向缩放得不一样，或者带斜切。
 *
 * 开着「缩放时描边跟着变」，缩放是叠进 node.transform 的；圆角却是在路径自己的坐标里切的，
 * 矩阵再一拉，四个角就成了椭圆角（先把矩形拉宽、再设圆角，整条边鼓成桶形）。
 */
export const isDistorted = (m: Mat): boolean => {
    const sx = Math.hypot(m.a, m.b);
    const sy = Math.hypot(m.c, m.d);
    return Math.abs(sx - sy) > 1e-6 * Math.max(sx, sy, 1) ||
        Math.abs((m.a * m.c) + (m.b * m.d)) > 1e-6 * Math.max(sx * sy, 1);
};

/**
 * 把路径节点自己的变换烘进路径点，变换换成单位矩阵。形状看起来不变，但之后切圆角是按
 * 画出来的真实尺寸切的。描边宽度不再跟着矩阵被拉，这是代价；要圆角就得接受它。
 * 组的变换不在这里处理，只管节点自己的。
 */
export const bakeOwnTransform = (node: SceneNode): SceneNode => {
    if (node.kind !== 'path') return node;
    const m = node.transform;
    return {
        ...node,
        transform: IDENTITY,
        star: starMatchesPath(node.star, node.path) ? transformStarSpec(node.star, m) : undefined,
        path: {
            subPaths: node.path.subPaths.map(sub => ({
                ...sub,
                anchors: sub.anchors.map(a => ({
                    ...a,
                    at: apply(m, a.at),
                    in: applyVector(m, a.in),
                    out: applyVector(m, a.out)
                }))
            }))
        }
    };
};

/* Handles ----------------------------------------------------------------- */

/**
 * The eight corners and edges, plus a rotation handle above the box.
 *
 * Named by compass point so the arithmetic that scales about the opposite
 * corner can find it: dragging `se` scales about `nw`.
 */
export type HandleId =
    | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';

export const handlePositions = (box: Rect): Record<HandleId, Vec> => {
    const {x, y, width: w, height: h} = box;
    return {
        nw: vec(x, y),
        n: vec(x + (w / 2), y),
        ne: vec(x + w, y),
        e: vec(x + w, y + (h / 2)),
        se: vec(x + w, y + h),
        s: vec(x + (w / 2), y + h),
        sw: vec(x, y + h),
        w: vec(x, y + (h / 2)),
        // Placed by the caller, which knows the zoom; this is the anchor it
        // is measured from.
        rotate: vec(x + (w / 2), y)
    };
};

const OPPOSITE: Record<Exclude<HandleId, 'rotate'>, HandleId> = {
    nw: 'se', n: 's', ne: 'sw', e: 'w', se: 'nw', s: 'n', sw: 'ne', w: 'e'
};

/**
 * The matrix for dragging a scale handle to `to`.
 *
 * `uniform` keeps the proportions -- shift, and the default for a corner in
 * most editors is the other way round, but Scratch's costumes are drawings
 * rather than layouts and squashing one by accident is the more annoying
 * mistake. `fromCentre` scales about the middle instead of the far corner.
 */
export const scaleMatrix = (
    box: Rect, handle: Exclude<HandleId, 'rotate'>, to: Vec,
    opts: {uniform?: boolean; fromCentre?: boolean} = {}
): Mat => {
    const points = handlePositions(box);
    const anchor = opts.fromCentre
        ? vec(box.x + (box.width / 2), box.y + (box.height / 2))
        : points[OPPOSITE[handle]];
    const moving = points[handle];

    const spanX = moving.x - anchor.x;
    const spanY = moving.y - anchor.y;
    // An edge handle only moves one axis; the other keeps its scale.
    const freeX = handle !== 'n' && handle !== 's';
    const freeY = handle !== 'e' && handle !== 'w';

    let sx = freeX && Math.abs(spanX) > 1e-9 ? (to.x - anchor.x) / spanX : 1;
    let sy = freeY && Math.abs(spanY) > 1e-9 ? (to.y - anchor.y) / spanY : 1;

    if (opts.uniform && freeX && freeY) {
        // The larger of the two, so the shape follows the pointer rather than
        // lagging behind on the axis that moved less.
        const s = Math.abs(sx) > Math.abs(sy) ? Math.abs(sx) : Math.abs(sy);
        sx = s * Math.sign(sx || 1);
        sy = s * Math.sign(sy || 1);
    }

    /*
     * A scale of zero is not undoable by dragging back: everything collapses
     * onto a line and the box has no width left to scale from. Held just off
     * zero, the shape can be pulled back out or flipped through.
     */
    const guard = (n: number): number =>
        (Math.abs(n) < 1e-3 ? Math.sign(n || 1) * 1e-3 : n);

    return scaling(guard(sx), guard(sy), anchor);
};

export const rotateMatrix = (
    box: Rect, from: Vec, to: Vec, opts: {snap?: boolean} = {}
): Mat => {
    const centre = vec(box.x + (box.width / 2), box.y + (box.height / 2));
    const a0 = Math.atan2(from.y - centre.y, from.x - centre.x);
    const a1 = Math.atan2(to.y - centre.y, to.x - centre.x);
    let delta = a1 - a0;
    if (opts.snap) {
        const step = Math.PI / 12;
        delta = Math.round(delta / step) * step;
    }
    return rotation(delta, centre);
};

/**
 * 一个节点在文档里转了多少度，-180..180。
 *
 * 翻转过的（行列式为负）先把镜像去掉再量 —— 不然水平翻转过的图形什么都没转也读成
 * 180°，属性栏里的数就对不上画面。
 */
export const angleOf = (doc: Doc, id: NodeId): number | null => {
    if (!findNode(doc, id)) {
        return null;
    }
    const m = matrixTo(doc, id);
    const flipped = (m.a * m.d) - (m.b * m.c) < 0;
    const radians = flipped ? Math.atan2(-m.b, -m.a) : Math.atan2(m.b, m.a);
    return radians * 180 / Math.PI;
};

/**
 * 把这几个节点都转到 `degrees` 度，各绕各的中心。
 *
 * 中心取节点自己的包围盒中心再过一遍它的变换，而不是转过之后的外接框中心 —— 后者
 * 会随角度变，一个不对称的图形连着改几次角度会一点点漂走。
 */
export const setAngle = (doc: Doc, ids: NodeId[], degrees: number): Doc => {
    let next = doc;
    for (const id of ids) {
        const node = findNode(next, id);
        const now = angleOf(next, id);
        const local = node ? localBounds(node) : null;
        if (now === null || !local) {
            continue;
        }
        // 转最短的那一边：从 170° 改成 -170° 是转 20°，不是 340°。
        const delta = ((((degrees - now) % 360) + 540) % 360) - 180;
        if (Math.abs(delta) < 1e-9) {
            continue;
        }
        // 节点自己包围盒的中心，用整条变换链送到文档坐标里 —— applyToSelection 吃的
        // 是文档坐标。
        const centre = apply(matrixTo(next, id), vec(local.x + (local.width / 2), local.y + (local.height / 2)));
        next = applyToSelection(next, [id], rotation(delta * Math.PI / 180, centre));
    }
    return next;
};

/** The flip a mirror button applies, about the selection's own centre. */
export const flipMatrix = (box: Rect, axis: 'x' | 'y'): Mat => {
    const centre = vec(box.x + (box.width / 2), box.y + (box.height / 2));
    return axis === 'x'
        ? scaling(-1, 1, centre)
        : scaling(1, -1, centre);
};

export const identityMatrix = (): Mat => mat(1, 0, 0, 1, 0, 0);
