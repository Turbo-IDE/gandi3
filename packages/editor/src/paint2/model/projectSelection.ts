import {type Doc, type SceneNode, drawnAs, matrixTo, pathTo, strokeShows, updateNode, walk} from './doc';
import {type Mat, type Rect, type Vec, apply, applyVector, compose, invert} from './geom';
import {type PathData} from './path';
import {makeProjective, projectPath} from './freeTransform';

const mapPath = (path: PathData, matrix: Mat): PathData => ({subPaths: path.subPaths.map(sub => ({
    ...sub, anchors: sub.anchors.map(anchor => ({at: apply(matrix, anchor.at),
        in: applyVector(matrix, anchor.in), out: applyVector(matrix, anchor.out), join: anchor.join}))
}))});
const finiteMatrix = (matrix: Mat): boolean => Object.values(matrix).every(Number.isFinite);
const finitePath = (path: PathData): boolean => path.subPaths.every(sub => sub.anchors.every(anchor =>
    [anchor.at, anchor.in, anchor.out].every(point => Number.isFinite(point.x) && Number.isFinite(point.y))));

export type ProjectionIssue = 'selection' | 'node-kind' | 'stroke' | 'paint' | 'effects' | 'blend' | 'opacity';

const compositingIssue = (node: SceneNode): ProjectionIssue | null => {
    if (node.effects?.some(effect => effect.on !== false)) return 'effects';
    if (node.blend !== undefined && node.blend !== 'normal') return 'blend';
    if ((node.opacity ?? 1) !== 1) return 'opacity';
    return null;
};

/** 只放行已能按填充轮廓投影的外观；与面板共用原因，不能靠 UI 独自拦截。 */
export const projectionIssue = (doc: Doc, ids: string[]): ProjectionIssue | null => {
    if (!ids.length) return 'selection';
    const checked = new Set<SceneNode>();
    const visit = (node: SceneNode): ProjectionIssue | null => {
        if (checked.has(node)) return null;
        checked.add(node);
        if (node.locked || node.hidden) return 'selection';
        const issue = compositingIssue(node);
        if (issue) return issue;
        if (node.kind === 'group') {
            if (!node.children.length) return 'selection';
            for (const child of node.children) {
                const childIssue = visit(child);
                if (childIssue) return childIssue;
            }
            return null;
        }
        if (node.kind !== 'path') return 'node-kind';
        // 必须看实际绘制结果：outline 会把描边变成填充，不能只看存储的 strokes。
        const drawn = drawnAs(node);
        if (drawn.strokes.some(strokeShows)) return 'stroke';
        const paints = [...drawn.fills, ...drawn.strokes.filter(stroke => stroke.on !== false).map(stroke => stroke.fill)];
        if (paints.some(paint => paint.on !== false && paint.kind !== 'solid')) return 'paint';
        if (paints.some(paint => paint.on !== false && (paint.opacity ?? 1) !== 1)) return 'opacity';
        return null;
    };
    for (const id of new Set(ids)) {
        const chain = pathTo(doc.children, id);
        if (!chain) return 'selection';
        // 未选中的祖先仍参与合成；只检查它的外观，不牵连未选中的兄弟节点。
        for (const ancestor of chain.slice(0, -1)) {
            if (ancestor.locked || ancestor.hidden) return 'selection';
            const issue = compositingIssue(ancestor);
            if (issue) return issue;
        }
        const issue = visit(chain[chain.length - 1]);
        if (issue) return issue;
    }
    return null;
};

/**
 * Project vector geometry atomically; text/raster require explicit conversion first.
 * Preserve group/clip structure and local frames. A locked/hidden ancestor or any
 * unsupported descendant rejects the WHOLE selection, never a partial subtree.
 */
export const projectSelection = (doc: Doc, ids: string[], box: Rect, quad: readonly Vec[]): Doc | null => {
    const projection = makeProjective(box, quad);
    if (!projection || projectionIssue(doc, ids)) return null;
    // Ambiguous ids would let updateNode modify an unrelated branch as well.
    const seen = new Set<string>();
    for (const node of walk(doc.children)) {
        if (seen.has(node.id)) return null;
        seen.add(node.id);
    }
    const selected = new Set(ids);
    const roots: string[] = [];
    for (const id of selected) {
        const chain = pathTo(doc.children, id);
        if (!chain || chain.some(node => node.locked || node.hidden || !finiteMatrix(node.transform))) return null;
        // A group and its selected child must not project that child twice.
        if (!chain.slice(0, -1).some(node => selected.has(node.id))) roots.push(id);
    }
    const visit = (node: SceneNode, world: Mat): SceneNode | null => {
        if (node.locked || node.hidden || !finiteMatrix(world)) return null;
        const inverse = invert(world);
        if (!inverse || !finiteMatrix(inverse)) return null;
        if (node.kind === 'group') {
            if (!node.children.length) return null;
            const children: SceneNode[] = [];
            for (const child of node.children) {
                const projected = visit(child, compose(world, child.transform));
                if (!projected) return null;
                children.push(projected);
            }
            return {...node, children};
        }
        if (node.kind !== 'path') return null;
        const drawn = drawnAs(node);
        const projected = projectPath(projection, mapPath(drawn.path, world), {tolerance: 0.05});
        if (!projected) return null;
        const path = mapPath(projected, inverse);
        if (!finitePath(path)) return null;
        // The frame is unchanged. Geometry returns to its original local coordinates.
        return {...node, path, fills: drawn.fills, strokes: drawn.strokes,
            fillRule: drawn.fillRule, cornerRadius: undefined, cornerSmoothing: undefined, outline: undefined, star: undefined};
    };
    const replacements = new Map<string, SceneNode>();
    for (const id of roots) {
        const chain = pathTo(doc.children, id)!;
        const replacement = visit(chain[chain.length - 1], matrixTo(doc, id));
        if (!replacement) return null;
        replacements.set(id, replacement);
    }
    let next = doc;
    for (const [id, replacement] of replacements) next = updateNode(next, id, () => replacement);
    return next;
};
