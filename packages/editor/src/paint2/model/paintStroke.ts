import {combineCurves, cutByRegion, pathSegments} from './booleanCurve';
import {
    Doc, Fill, NodeId, PathNode, SceneNode, drawnAs, localBounds, matrixTo, paintShows,
    pathNode, removeNodes, strokeShows, updateNode
} from './doc';
import {IDENTITY, Mat, Rect, apply, applyVector, invert, rectOverlaps, rectTransform} from './geom';
import {PathData, pathBounds} from './path';

/**
 * 矢量的画笔和橡皮：一笔扫过的形状（model/blob.ts 的 strokeBlob）落到文档上。
 *
 * 跟 Scratch 旧编辑器的同名工具一个意思：画笔画出来的是一块填了当前颜色的色块，碰到同色
 * 的色块就长在一起；橡皮从图形上擦掉它经过的地方。都是抬手时一次算完、算一步撤销。
 */

const transformPath = (path: PathData, m: Mat): PathData => ({
    subPaths: path.subPaths.map(sub => ({
        ...sub,
        anchors: sub.anchors.map(a => ({...a, at: apply(m, a.at), in: applyVector(m, a.in), out: applyVector(m, a.out)}))
    }))
});

/** 布尔运算的容差，跟 booleanOp 一样取包围盒的千分之一。 */
const tolFor = (...boxes: Array<Rect | null>): number => Math.max(1e-3, boxes.reduce((most, b) =>
    (b ? Math.max(most, b.width, b.height) : most), 0) / 1000);

/**
 * 橡皮擦掉一块。
 *
 * - 有填充的图形：从填充的区域里减掉这一块，描边沿着新的边照画 —— 擦过描边的地方，切口
 *   上也会有描边，跟 Scratch 一样。
 * - 只有描边的线条（铅笔、钢笔画的线，空心的轮廓）：沿着橡皮的边剪断，扔掉橡皮底下的几截。
 *   按面积去减的话，切口会被当成新的边描上一圈。
 * - 描边画成了形状的（锥化、叶形……）、带圆角的：先按画出来的样子固化，再擦。
 * - 文字、位图不擦；组往里走；剪切蒙版的蒙版形状不擦（它管的是裁剪，不是画面）。
 * - 擦空了的图形直接删掉。
 *
 * 有选中的只擦选中的（和它们里面的），没选中就擦碰到的所有东西。锁住、隐藏的不动。
 * @param doc 文档。
 * @param blob 橡皮这一笔的形状，文档坐标。
 * @param scope 只擦这些；空就是全部。
 * @returns 擦过的文档；什么都没碰到就是原来那份。
 */
export const eraseWith = (doc: Doc, blob: PathData, scope: NodeId[]): Doc => {
    const blobBox = pathBounds(blob, 0);
    if (!blobBox) {
        return doc;
    }
    let next = doc;
    const visit = (nodes: SceneNode[], inScope: boolean, clipped: boolean): void => {
        nodes.forEach((node, index) => {
            if (node.hidden || node.locked) {
                return;
            }
            const scoped = inScope || scope.length === 0 || scope.includes(node.id);
            if (node.kind === 'group') {
                visit(node.children, scoped, node.clip === true);
                return;
            }
            if (!scoped || node.kind !== 'path' || (clipped && index === 0)) {
                return;
            }
            const toDoc = matrixTo(doc, node.id);
            const own = localBounds(node);
            if (!own || !rectOverlaps(rectTransform(toDoc, own), blobBox)) {
                return;
            }
            const intoNode = invert(toDoc);
            if (!intoNode) {
                return;
            }
            const eraser = transformPath(blob, intoNode);
            const drawn = drawnAs(node);
            const tol = tolFor(own, pathBounds(eraser, 0));
            const filled = drawn.fills.some(paintShows);
            if (!filled && !drawn.strokes.some(strokeShows)) {
                return;
            }
            const left = filled
                ? combineCurves(pathSegments(drawn.path, IDENTITY), pathSegments(eraser, IDENTITY), 'subtract', tol)
                : cutByRegion(drawn.path, eraser, tol);
            if (left.subPaths.length === 0) {
                next = removeNodes(next, [node.id]);
                return;
            }
            next = updateNode(next, node.id, n => {
                if (n.kind !== 'path') {
                    return n;
                }
                // 圆角和描边画法都已经烘进 drawn 里了，留着会在新形状上再来一遍。
                const {cornerRadius: _r, cornerSmoothing: _s, outline: _o, ...rest} = n;
                return {
                    ...rest,
                    path: left,
                    fills: drawn.fills,
                    strokes: drawn.strokes,
                    fillRule: filled ? 'nonzero' : n.fillRule
                };
            });
        });
    };
    visit(doc.children, false, false);
    return next;
};

/** 画笔能跟它长在一起的色块：只有这一种颜色、没描边、没效果，别的一概不认。 */
const sameBlob = (node: SceneNode, paint: Fill): node is PathNode => {
    if (node.kind !== 'path' || node.hidden || node.locked || node.outline || node.effects?.length ||
        (node.opacity ?? 1) < 1 || (node.blend && node.blend !== 'normal') || node.strokes.some(strokeShows)) {
        return false;
    }
    const shown = node.fills.filter(paintShows);
    return shown.length === 1 && JSON.stringify(shown[0]) === JSON.stringify(paint);
};

/**
 * 画笔画下一块。
 *
 * 碰到同色的色块就合成一个（Scratch 旧编辑器的画笔就是这样，涂一片颜色不会变成几十个
 * 碎块）。合完的色块放在最上层，所以只合「上面没压着别的图形」的那些 —— 否则合完它会
 * 跑到那个图形上面去，画面就变了。只看顶层的图形。
 * @param doc 文档。
 * @param blob 这一笔的形状，文档坐标。
 * @param paint 当前颜色。
 * @returns 画完的文档，和画出来（或合出来）的那个图形。
 */
export const brushWith = (doc: Doc, blob: PathData, paint: Fill): {doc: Doc; id: NodeId} => {
    const blobBox = pathBounds(blob, 0);
    const kids = doc.children;
    const boxOf = (node: SceneNode): Rect | null => {
        const own = localBounds(node);
        return own ? rectTransform(node.transform, own) : null;
    };
    let shape = blob;
    let merged = false;
    const taken: PathNode[] = [];
    if (blobBox) {
        for (let i = 0; i < kids.length; i++) {
            const node = kids[i];
            const box = boxOf(node);
            if (!sameBlob(node, paint) || !box || !rectOverlaps(box, blobBox)) {
                continue;
            }
            const covered = kids.slice(i + 1).some(above => {
                if (above.hidden || sameBlob(above, paint)) {
                    return false;
                }
                const b = boxOf(above);
                return Boolean(b && rectOverlaps(b, box));
            });
            if (covered) {
                continue;
            }
            const own = transformPath(drawnAs(node).path, node.transform);
            const tol = tolFor(box, blobBox);
            /*
             * 包围盒挨着不算：真碰到了才合。
             *
             * 只做一次并集，看轮廓有没有变少 —— 没碰到的两块并起来还是各自那几圈。以前先求一次
             * 交集判断碰没碰到、再求并集，布尔运算做两遍，同色的地方涂得越多，每一笔抬手卡得越久。
             * 画圈把自己围成一个环的那种（两圈变成外圈加一个洞，圈数不变）会当成没碰到、留成两块，
             * 画面上看不出区别。
             */
            const joined = combineCurves(pathSegments(shape, IDENTITY), pathSegments(own, IDENTITY), 'union', tol);
            if (joined.subPaths.length >= shape.subPaths.length + own.subPaths.length) {
                continue;
            }
            shape = joined;
            merged = true;
            taken.push(node);
        }
    }
    if (!merged) {
        const node: PathNode = {...pathNode(blob, [paint], []), fillRule: 'evenodd'};
        return {doc: {...doc, children: [...kids, node]}, id: node.id};
    }
    // 用最底下那个的身份：一直往同一块上涂，它就一直是同一个图形（补间认的是身份）。
    const first = taken[0];
    const node: PathNode = {...pathNode(shape, [paint], []), id: first.id, name: first.name, fillRule: 'nonzero'};
    const without = removeNodes(doc, taken.map(n => n.id));
    return {doc: {...without, children: [...without.children, node]}, id: node.id};
};
