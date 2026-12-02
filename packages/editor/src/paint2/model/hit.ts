import {
    Doc, Fill, NodeId, SceneNode, drawnAs, findNode, localBounds, matrixTo,
    outlinedStroke, paintShows, strokeShows, widestStroke
} from './doc';
import {
    IDENTITY, Mat, Rect, Vec, apply, compose, invert, rectContains,
    rectTransform, scaleOf, vec
} from './geom';
import {PathData, nearestOnPath, segments, tracePath} from './path';
import {touchesPaintedGeometry} from './marqueeGeometry';

/**
 * What is under the pointer.
 *
 * Done here rather than by the browser, because there is no DOM to ask -- the
 * document is drawn onto a canvas. That turns out to be the better way round:
 * hit testing can be done in document coordinates, at whatever tolerance the
 * zoom calls for, and a thin line can be given a fat target without being
 * drawn fat.
 *
 * Front to back, because that is the order a click resolves in: the thing on
 * top wins.
 */

/** A shared canvas for isPointInPath; never drawn, only measured. */
let scratch: CanvasRenderingContext2D | null = null;
const context = (): CanvasRenderingContext2D | null => {
    if (!scratch) {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        scratch = canvas.getContext('2d');
    }
    return scratch;
};

export interface Hit {
    id: NodeId;
    /** The chain of ancestors, outermost first, not including the node. */
    parents: NodeId[];
    /** Document -> the node's own coordinates. */
    inverse: Mat;
}

/**
 * How near counts as a hit, in document units.
 *
 * Constant on screen rather than in the document, so a thin line is as easy to
 * click at 10% as at 800%. Four screen pixels is what feels right and is what
 * every editor lands on.
 */
export const tolerance = (zoom: number): number => 4 / Math.max(zoom, 1e-6);

const hitsNode = (
    node: SceneNode, at: Vec, near: number
): boolean => {
    switch (node.kind) {
    case 'path': {
        const ctx = context();
        if (!ctx) {
            return false;
        }
        /*
         * A filled path is hit anywhere inside it; an unfilled one only near
         * its outline. Clicking the empty middle of an outlined circle should
         * not select it -- that is what makes it possible to work with shapes
         * behind other shapes.
         *
         * Measured against the shape as *drawn*: an outlined stroke is a solid
         * ribbon on screen, so it should be hit like one.  See PathNode.outline.
         */
        const drawn = drawnAs(node);
        if (drawn.fills.some(paintShows)) {
            const region = new Path2D();
            tracePath(drawn.path, region);
            if (ctx.isPointInPath(region, at.x, at.y, drawn.fillRule)) {
                return true;
            }
        }
        const found = nearestOnPath(
            drawn.path, at, near + (widestStroke(node) / 2)
        );
        return found !== null;
    }
    case 'raster':
    case 'text': {
        const box = localBounds(node);
        return !!box && rectContains(box, at);
    }
    case 'group':
        // A group is hit through its children, handled by the walk.
        return false;
    default:
        return false;
    }
};

/** 遮罩按 renderer.traceNode 的轮廓裁剪，不是可选择的普通孩子；锁定/隐藏不取消裁剪。 */
const insideClip = (mask: SceneNode, at: Vec): boolean => {
    const inverse = invert(mask.transform);
    if (!inverse) {
        return false;
    }
    const local = apply(inverse, at);
    // renderer 尚不铺组/文字遮罩的轮廓；不能拿包围盒冒充可见区域。
    if (mask.kind !== 'path' && mask.kind !== 'raster') {
        return false;
    }
    if (mask.kind === 'raster' && !(mask.cornerRadius && mask.cornerRadius > 0)) {
        return local.x >= 0 && local.y >= 0 && local.x <= mask.width && local.y <= mask.height;
    }
    const ctx = context();
    if (!ctx) {
        return false;
    }
    ctx.beginPath();
    if (mask.kind === 'path') {
        tracePath(drawnAs(mask).path, ctx);
    } else {
        const r = Math.min(mask.cornerRadius ?? 0, mask.width / 2, mask.height / 2);
        if (r > 0 && ctx.roundRect) {
            ctx.roundRect(0, 0, mask.width, mask.height, r);
        } else {
            ctx.rect(0, 0, mask.width, mask.height);
        }
    }
    // 与 renderer 的 ctx.clip() 一致：默认 nonzero，而非节点填充的 evenodd。
    // 遮罩门限不使用指针容差，避免在裁剪区域外选到内容。
    return ctx.isPointInPath(local.x, local.y, 'nonzero');
};

// Do not let pointer tolerance reach wholly clipped-away geometry.
const visibleNearClip = (node: SceneNode, ancestors: SceneNode[], at: Vec, near: number, into: Mat): boolean => {
    if (!ancestors.some(n => n.kind === 'group' && n.clip)) return true;
    const world = invert(into);
    if (!world) return false;
    const point = apply(world, at), radius = near * scaleOf(world);
    let branch = node;
    for (let i = ancestors.length - 1; i >= 0; i--) {
        const parent = ancestors[i];
        if (parent.kind !== 'group') return false;
        branch = {...parent, children: parent.clip ? [parent.children[0], branch] : [branch]};
    }
    return touchesPaintedGeometry(branch, {x: point.x - radius, y: point.y - radius,
        width: 2 * radius, height: 2 * radius});
};

const walkHit = (
    nodes: SceneNode[], at: Vec, near: number, parents: NodeId[], into: Mat, ancestors: SceneNode[] = []
): Hit | null => {
    // Back to front in the array, so front to back for a click.
    for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if (node.hidden || node.locked) {
            continue;
        }
        const inverse = invert(node.transform);
        if (!inverse) {
            continue;
        }
        const local = apply(inverse, at);
        const localNear = near * scaleOf(inverse);

        if (node.kind === 'group') {
            if (node.clip && node.children.length > 0 && !insideClip(node.children[0], local)) {
                continue;
            }
            const below = walkHit(
                node.clip ? node.children.slice(1) : node.children, local, localNear,
                [...parents, node.id], compose(inverse, into), [...ancestors, node]
            );
            if (below) {
                return below;
            }
            continue;
        }
        // Cheap rejection before the real test.
        const box = localBounds(node);
        if (box && !rectContains(
            {
                x: box.x - localNear, y: box.y - localNear,
                width: box.width + (localNear * 2), height: box.height + (localNear * 2)
            }, local
        )) {
            continue;
        }
        if (hitsNode(node, local, localNear) && visibleNearClip(node, ancestors, at, near, into)) {
            return {id: node.id, parents, inverse: compose(inverse, into)};
        }
    }
    return null;
};

export const hitTest = (doc: Doc, at: Vec, zoom: number): Hit | null =>
    walkHit(doc.children, at, tolerance(zoom), [], IDENTITY);

/**
 * 油漆桶点到的是哪个图形的哪一层颜色。
 *
 * 跟 hitTest 有两处不同：
 *
 * - 没有填充的闭合图形，点在里面也算 —— 先描轮廓再往里倒颜色，是油漆桶最常见
 *   的用法。hitTest 故意不算，是为了能隔着空心图形选到后面的东西。
 * - 要说出是哪一层：点在描边上就是那一圈描边（几层描边叠着时，看得见的是后画
 *   的那层），点在里面就是最上面那层还看得见的填充。描边画在填充上面，所以先
 *   看描边。
 */
export interface PaintHit extends Hit {
    layer: 'fill' | 'stroke';
    /** 节点自己的 fills / strokes 里的下标。-1：一层看得见的填充都没有，要新加一层。 */
    index: number;
}

/** 最上面那层看得见的颜色，没有就是 -1。 */
const topShowing = (fills: Fill[]): number => {
    for (let i = fills.length - 1; i >= 0; i--) {
        if (paintShows(fills[i])) {
            return i;
        }
    }
    return -1;
};

/**
 * 空心图形的「里面」只算闭合的那几段。
 *
 * 一条没闭合的曲线，canvas 填充时会替它连上首尾，可那块地方在人眼里不是一个
 * 图形。首尾差不多碰上的也算闭合 —— 铅笔圈一圈很难正好回到起点。
 */
const closedPart = (path: PathData, near: number): PathData => ({
    subPaths: path.subPaths.filter(sub => {
        if (sub.closed) {
            return true;
        }
        const {anchors} = sub;
        if (anchors.length < 3) {
            return false;
        }
        const first = anchors[0].at;
        const last = anchors[anchors.length - 1].at;
        return Math.hypot(first.x - last.x, first.y - last.y) <= near * 2;
    })
});

const paintAt = (
    node: SceneNode, at: Vec, near: number
): {layer: 'fill' | 'stroke'; index: number} | null => {
    if (node.kind === 'text') {
        const box = localBounds(node);
        return box && rectContains(box, at) ? {layer: 'fill', index: topShowing(node.fills)} : null;
    }
    const ctx = node.kind === 'path' ? context() : null;
    if (node.kind !== 'path' || !ctx) {
        return null;
    }
    const drawn = drawnAs(node);
    const inside = (path: PathData): boolean => {
        const region = new Path2D();
        tracePath(path, region);
        return ctx.isPointInPath(region, at.x, at.y, drawn.fillRule);
    };
    // 描边画成了形状（outline）：那条带子就是描边，节点自己的填充压在底下看不见。
    const outlined = node.outline ? outlinedStroke(node) : null;
    if (outlined) {
        return inside(drawn.path) ? {layer: 'stroke', index: node.strokes.indexOf(outlined)} : null;
    }
    const inShape = inside(drawn.path);
    /*
     * 描边只放宽半个 tolerance：细描边要点得中，放宽太多的话，贴着边往里点一下
     * 改掉的就成了描边。
     */
    const slack = near / 2;
    let reach = 0;
    for (const stroke of node.strokes) {
        if (strokeShows(stroke)) {
            reach = Math.max(reach, (stroke.align ?? 'center') === 'center' ? stroke.width / 2 : stroke.width);
        }
    }
    const found = reach > 0 ? nearestOnPath(drawn.path, at, reach + slack) : null;
    if (found) {
        for (let i = node.strokes.length - 1; i >= 0; i--) {
            const stroke = node.strokes[i];
            if (!strokeShows(stroke)) {
                continue;
            }
            const align = stroke.align ?? 'center';
            if (found.distance > (align === 'center' ? stroke.width / 2 : stroke.width) + slack) {
                continue;
            }
            // 内描边只在图形里面，外描边只在外面；贴着轮廓那一点两边都算。
            const wrongSide = align === 'inside' ? !inShape : align === 'outside' && inShape;
            if (wrongSide && found.distance > slack) {
                continue;
            }
            return {layer: 'stroke', index: i};
        }
    }
    const filled = node.fills.some(paintShows);
    if (filled ? inShape : inside(closedPart(drawn.path, near))) {
        return {layer: 'fill', index: topShowing(node.fills)};
    }
    return null;
};

const walkPaint = (
    nodes: SceneNode[], at: Vec, near: number, parents: NodeId[], into: Mat, ancestors: SceneNode[] = []
): PaintHit | 'blocked' | null => {
    for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if (node.hidden || node.locked) {
            continue;
        }
        const inverse = invert(node.transform);
        if (!inverse) {
            continue;
        }
        const local = apply(inverse, at);
        const localNear = near * scaleOf(inverse);
        if (node.kind === 'group') {
            if (node.clip && node.children.length > 0 && !insideClip(node.children[0], local)) {
                continue;
            }
            const below = walkPaint(
                node.clip ? node.children.slice(1) : node.children, local, localNear,
                [...parents, node.id], compose(inverse, into), [...ancestors, node]
            );
            if (below) {
                return below;
            }
            continue;
        }
        const box = localBounds(node);
        if (!box || !rectContains(
            {
                x: box.x - localNear, y: box.y - localNear,
                width: box.width + (localNear * 2), height: box.height + (localNear * 2)
            }, local
        )) {
            continue;
        }
        // 位图没有颜色层可改，但它挡在前面，不能隔着它去倒后面的图形。
        if (node.kind === 'raster') {
            if (rectContains(box, local)) {
                return 'blocked';
            }
            continue;
        }
        const got = paintAt(node, local, localNear);
        if (got && visibleNearClip(node, ancestors, at, near, into)) {
            return {id: node.id, parents, inverse: compose(inverse, into), ...got};
        }
    }
    return null;
};

export const hitPaint = (doc: Doc, at: Vec, zoom: number): PaintHit | null => {
    const got = walkPaint(doc.children, at, tolerance(zoom), [], IDENTITY);
    return got === 'blocked' ? null : got;
};

/**
 * Everything inside a rubber band.
 *
 * Only top-level nodes, and only those wholly inside -- which is Illustrator's
 * rule rather than Figma's "touching counts". Wholly-inside is the one that
 * lets a band be drawn across a crowded drawing without sweeping up half of
 * it, and there is a modifier for the other behaviour later.
 */
export const hitBand = (doc: Doc, band: Rect): NodeId[] => {
    const out: NodeId[] = [];
    for (const node of doc.children) {
        if (node.hidden || node.locked) {
            continue;
        }
        const box = localBounds(node);
        if (!box) {
            continue;
        }
        const inParent = rectTransform(node.transform, box);
        if (rectContains(band, {x: inParent.x, y: inParent.y}) &&
            rectContains(band, {
                x: inParent.x + inParent.width, y: inParent.y + inParent.height
            })) {
            out.push(node.id);
        }
    }
    return out;
};

/** Whether any part of the node is within the band, for the touch variant. */
export const hitBandTouching = (doc: Doc, band: Rect): NodeId[] => {
    const out: NodeId[] = [];
    for (const node of doc.children) {
        if (node.hidden || node.locked) {
            continue;
        }
        if (touchesPaintedGeometry(node, band)) {
            out.push(node.id);
        }
    }
    return out;
};

/**
 * The anchor of a path nearest a point, for the node tool.
 *
 * Returns document-space information: which node, which sub-path, which
 * anchor, and whether the handle rather than the anchor was hit.
 */
export interface AnchorHit {
    id: NodeId;
    sub: number;
    index: number;
    part: 'anchor' | 'in' | 'out';
    at: Vec;
}

export const hitAnchors = (
    doc: Doc, ids: NodeId[], at: Vec, zoom: number
): AnchorHit | null => {
    const near = tolerance(zoom) * 1.6;
    // Written to and read after the loops; the annotation is what keeps
    // TypeScript from narrowing it to `never` inside the closure below.
    let best = null as {hit: AnchorHit; distance: number} | null;

    /*
     * 顺着选中的 id 去找，而不是扫一遍顶层。
     *
     * 从素材库来的造型是层层 <g> 包起来的，双击进去选中的那条路径通常在第五
     * 层 —— 扫顶层根本碰不到它。变换也必须用整条链（matrixTo），只用节点自己
     * 那一层的话，测的是错的坐标系。覆盖层画锚点用的就是整条链，所以之前的表
     * 现是「点画在对的地方，但一个也抓不住」。
     */
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const matrix = matrixTo(doc, id);
        const inverse = invert(matrix);
        if (!inverse) {
            continue;
        }
        const local = apply(inverse, at);
        const localNear = near * scaleOf(inverse);

        for (let s = 0; s < node.path.subPaths.length; s++) {
            const {anchors} = node.path.subPaths[s];
            for (let i = 0; i < anchors.length; i++) {
                const a = anchors[i];
                const consider = (part: AnchorHit['part'], point: Vec): void => {
                    const d = Math.hypot(point.x - local.x, point.y - local.y);
                    if (d > localNear) {
                        return;
                    }
                    // Handles win ties: they sit on top of the anchor when
                    // they are short, and the one being aimed at is the one
                    // that can still be moved.
                    const weighted = part === 'anchor' ? d + 1e-6 : d;
                    if (!best || weighted < best.distance) {
                        best = {
                            hit: {id: node.id, sub: s, index: i, part,
                                at: apply(matrix, point)},
                            distance: weighted
                        };
                    }
                };
                consider('anchor', a.at);
                if (a.in.x || a.in.y) {
                    consider('in', vec(a.at.x + a.in.x, a.at.y + a.in.y));
                }
                if (a.out.x || a.out.y) {
                    consider('out', vec(a.at.x + a.out.x, a.at.y + a.out.y));
                }
            }
        }
    }
    return best ? best.hit : null;
};

/** Where on a selected path's outline a click landed, for inserting a point. */
export const hitOutline = (
    doc: Doc, ids: NodeId[], at: Vec, zoom: number
): {id: NodeId; sub: number; index: number; t: number} | null => {
    /*
     * 比选中图形的 4px 宽一些，和原版变形工具的 6.25px 对齐：节点工具里按住轮廓就是要加点
     * 拖弯，4px 时常常没按上、落成了框选（反馈 #571「边框判定更小」）。锚点比它还宽
     * （6.4px），而且先测，所以点和手柄不会被轮廓抢走。
     */
    const near = tolerance(zoom) * 1.5;
    // 同 hitAnchors：按 id 找，用整条变换链。
    for (const id of ids) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const inverse = invert(matrixTo(doc, id));
        if (!inverse) {
            continue;
        }
        const found = nearestOnPath(
            node.path, apply(inverse, at), near * scaleOf(inverse)
        );
        if (found) {
            return {id: node.id, sub: found.sub, index: found.index, t: found.t};
        }
    }
    return null;
};

export {segments};
