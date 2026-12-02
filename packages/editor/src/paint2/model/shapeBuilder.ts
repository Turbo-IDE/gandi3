import {combineCurves, pathSegments} from './booleanCurve';
import {flattenPath, ringArea} from './boolean';
import {
    Doc, NodeId, PathNode, SceneNode, drawnAs, matrixTo, paintShows, pathTo, strokeShows, walk
} from './doc';
import {IDENTITY, Mat, Vec, apply, applyVector, invert} from './geom';
import {touchesPaintedGeometry} from './marqueeGeometry';
import {PathData, pathBounds} from './path';

/** A region is in document/world coordinates, including its Bézier handles.
 * sourceIds records every covering input, back to front; styleSourceId is the
 * topmost one. These are preview IDs, not edits to the source document. */
export interface ShapeBuilderRegion {
    id: NodeId;
    node: PathNode;
    sourceIds: NodeId[];
    styleSourceId: NodeId;
}

export interface ShapeBuilderSource {
    node: PathNode;
    /** Materialized drawnAs geometry/style, with an identity world transform. */
    worldNode: PathNode;
    worldToLocal: Mat;
}

export interface ShapeBuilderState {
    sourceDoc: Doc;
    sourceIds: NodeId[];
    sources: ShapeBuilderSource[];
    regions: ShapeBuilderRegion[];
    tolerance: number;
}

const transformPath = (path: PathData, matrix: Mat): PathData => ({
    subPaths: path.subPaths.map(sub => ({
        ...sub,
        anchors: sub.anchors.map(a => ({
            ...a, at: apply(matrix, a.at), in: applyVector(matrix, a.in), out: applyVector(matrix, a.out)
        }))
    }))
});
const combine = (left: PathData, right: PathData, mode: 'union' | 'intersect' | 'subtract', tol: number): PathData =>
    combineCurves(pathSegments(left, IDENTITY), pathSegments(right, IDENTITY), mode, tol);
const finitePath = (path: PathData): boolean => path.subPaths.every(sub => sub.anchors.every(a =>
    [a.at, a.in, a.out].every(p => Number.isFinite(p.x) && Number.isFinite(p.y))));
const winding = (ring: Vec[], p: Vec): number => {
    let n = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const cross = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
        if (a.y <= p.y && b.y > p.y && cross > 0) n++;
        if (a.y > p.y && b.y <= p.y && cross < 0) n--;
    }
    return n;
};

/** Split disconnected islands without separating their holes. Boolean output
 * has nested, noncrossing rings. A hole belongs to its nearest outer island. */
const components = (path: PathData, tol: number): PathData[] => {
    const entries = path.subPaths.map(sub => {
        const ring = flattenPath({subPaths: [sub]}, IDENTITY, tol / 4)[0] ?? [];
        return {sub, ring, area: Math.abs(ringArea(ring))};
    }).filter(e => e.ring.length >= 3 && e.area > tol * tol);
    const parents = entries.map((entry, i) => {
        let parent = -1;
        entries.forEach((other, j) => {
            if (j !== i && other.area > entry.area && winding(other.ring, entry.ring[0]) !== 0 &&
                (parent < 0 || other.area < entries[parent].area)) parent = j;
        });
        return parent;
    });
    const depth = (i: number): number => parents[i] < 0 ? 0 : 1 + depth(parents[i]);
    return entries.flatMap((entry, i) => depth(i) % 2 ? [] : [{
        subPaths: [entry.sub, ...entries.filter((_, j) => parents[j] === i).map(e => e.sub)]
    }]);
};

/** combineCurves normalises compound rings as evenodd. Resolve the actual
 * drawnAs fill rule first, so nested same-direction nonzero rings do not
 * accidentally become holes. Winding-zero faces must survive until all input
 * rings have been processed (a later ring can fill them again). */
const canonicalPath = (path: PathData, rule: 'nonzero' | 'evenodd', tol: number): PathData => {
    if (path.subPaths.length === 1) return combine(path, {subPaths: []}, 'union', tol);
    let faces: {path: PathData; count: number}[] = [];
    for (const sub of path.subPaths) {
        const own = {subPaths: [sub]};
        const flat = flattenPath(own, IDENTITY, tol / 4)[0] ?? [];
        const sign = rule === 'evenodd' ? 1 : Math.sign(ringArea(flat));
        if (!sign) continue;
        let remaining = own;
        const next: typeof faces = [];
        for (const face of faces) {
            const inside = combine(face.path, own, 'intersect', tol);
            const outside = combine(face.path, own, 'subtract', tol);
            if (inside.subPaths.length) next.push({path: inside, count: face.count + sign});
            if (outside.subPaths.length) next.push({path: outside, count: face.count});
            if (remaining.subPaths.length) remaining = combine(remaining, face.path, 'subtract', tol);
        }
        if (remaining.subPaths.length) next.push({path: remaining, count: sign});
        faces = next;
    }
    let result: PathData = {subPaths: []};
    for (const face of faces) {
        if (rule === 'evenodd' ? Math.abs(face.count) % 2 === 1 : face.count !== 0) {
            result = combine(result, face.path, 'union', tol);
        }
    }
    return result;
};

const materialized = (node: PathNode, path: PathData): PathNode => {
    const drawn = drawnAs(node);
    // Parameters describe the old anchors. Reapplying them rounds/outlines the
    // already-materialized geometry a second time.
    const {cornerRadius: _corner, cornerSmoothing: _smoothing, outline: _outline, star: _star, ...base} = node;
    return {...base, path, fills: drawn.fills, strokes: drawn.strokes, fillRule: 'nonzero', transform: IDENTITY};
};

/** Prepare an arrangement without modifying doc or consuming global node IDs.
 *
 * Initial scope: explicit path-node IDs, closed drawnAs contours. Nested
 * invertible affine transforms (including reflections/skews) are supported.
 * Hidden/locked/zero-opacity ancestry, clipping masks, non-path selections,
 * open unoutlined paths and empty/invisible inputs reject the WHOLE operation.
 * Ordinary strokes remain styles on region boundaries; this is an area builder,
 * not a stroke-expansion tool. Self-intersections inherit combineCurves limits.
 * Group compositing and bounding-box gradients retain their source style, not
 * a raster-equivalent appearance after division. Unselected nodes are untouched.
 */
export const prepareShapeRegions = (doc: Doc, ids: readonly NodeId[]): ShapeBuilderState | null => {
    const selected = new Set(ids);
    if (!selected.size) return null;
    const sources: ShapeBuilderSource[] = [];
    let span = 1;
    for (const node of walk(doc.children)) {
        if (!selected.has(node.id)) continue;
        const chain = pathTo(doc.children, node.id)!;
        if (node.kind !== 'path' || chain.some(n => n.hidden || n.locked || (n.opacity ?? 1) !== 1 ||
            (n.blend && n.blend !== 'normal') || n.effects?.some(e => e.on !== false) ||
            (n.kind === 'group' && n.clip))) return null;
        const matrix = matrixTo(doc, node.id), inverse = invert(matrix);
        if (!inverse || !Object.values(matrix).every(Number.isFinite)) return null;
        const drawn = drawnAs(node);
        const paints = [...drawn.fills, ...drawn.strokes.filter(s => s.on !== false).map(s => s.fill)]
            .filter(f => f.on !== false);
        // Fail before preparing regions rather than silently rebasing gradients
        // or changing translucent layer compositing after division.
        if (paints.some(f => f.kind !== 'solid' || (f.opacity ?? 1) !== 1 ||
            !/^(?:#[\da-f]{6}|#[\da-f]{3}|[a-z]+)$/i.test(f.colour) ||
            ['transparent', 'currentcolor', 'inherit', 'none'].includes(f.colour.toLowerCase()))) return null;
        if (!drawn.path.subPaths.length || drawn.path.subPaths.some(sub => !sub.closed || sub.anchors.length < 2) ||
            !finitePath(drawn.path) || (!drawn.fills.some(paintShows) && !drawn.strokes.some(strokeShows))) return null;
        const path = transformPath(drawn.path, matrix), box = pathBounds(path);
        if (!box || !finitePath(path)) return null;
        span = Math.max(span, box.width, box.height);
        sources.push({node, worldNode: materialized(node, path), worldToLocal: inverse});
    }
    if (sources.length !== selected.size) return null;
    // Same scale convention as pathfinder, but in actual world coordinates.
    const tolerance = span / 1000;
    type Piece = {path: PathData; sourceIds: NodeId[]};
    let pieces: Piece[] = [];
    for (const source of sources) {
        const path = canonicalPath(source.worldNode.path, drawnAs(source.node).fillRule, tolerance);
        if (!path.subPaths.length) return null;
        source.worldNode = {...source.worldNode, path};
        const next: Piece[] = [];
        let remainder = path;
        for (const piece of pieces) {
            const inside = combine(piece.path, path, 'intersect', tolerance);
            const outside = combine(piece.path, path, 'subtract', tolerance);
            if (inside.subPaths.length) next.push({path: inside, sourceIds: [...piece.sourceIds, source.node.id]});
            if (outside.subPaths.length) next.push({path: outside, sourceIds: piece.sourceIds});
            if (remainder.subPaths.length) remainder = combine(remainder, piece.path, 'subtract', tolerance);
        }
        if (remainder.subPaths.length) next.push({path: remainder, sourceIds: [source.node.id]});
        pieces = next;
    }
    const occupied = new Set([...walk(doc.children)].map(n => n.id));
    let serial = 0;
    const regions: ShapeBuilderRegion[] = [];
    for (const piece of pieces) {
        const styleSourceId = piece.sourceIds[piece.sourceIds.length - 1];
        const style = sources.find(s => s.node.id === styleSourceId)!.worldNode;
        for (const path of components(piece.path, tolerance)) {
            let id: NodeId;
            do { id = `shape-builder-region-${serial++}`; } while (occupied.has(id));
            occupied.add(id);
            regions.push({id, node: {...style, id, path}, sourceIds: [...piece.sourceIds], styleSourceId});
        }
    }
    return regions.length ? {sourceDoc: doc, sourceIds: sources.map(s => s.node.id), sources, regions, tolerance} : null;
};

/** Alias used by the interactive tool. Entering/cancelling the tool never edits. */
export const createShapeBuilder = prepareShapeRegions;

/** Pick an area in document/world units, NOT screen/canvas pixels. Uses the
 * existing exact Canvas geometry utility when available, its offline fallback
 * otherwise. No stroke hit slop: a point outside every face is a true no-hit.
 * Shared boundaries choose the last preview region deterministically. */
export const builderPick = (state: ShapeBuilderState, point: Vec): NodeId | null => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    for (let i = state.regions.length - 1; i >= 0; i--) {
        const region = state.regions[i];
        if (touchesPaintedGeometry({
            ...region.node, fills: [{kind: 'solid', colour: '#000'}], strokes: [], opacity: 1,
            hidden: false, locked: false, effects: []
        }, {x: point.x, y: point.y, width: 0, height: 0})) return region.id;
    }
    return null;
};

/** Commit ONE action as ONE new immutable snapshot. Caller owns undo/history.
 * Validate sourceDoc === the current editor doc before calling; rebuild the
 * state after a commit or any other edit. Empty/stale/unknown region IDs return
 * null, and therefore must not create an undo entry. A single-face merge is a
 * deliberate extraction/division, except when the input is already one face.
 *
 * Untouched regions retain their topmost source style. A merge takes the
 * topmost contributing source style, independent of drag order. Output replaces
 * source nodes at their original parent/stack slots; world coordinates AND
 * handle vectors are mapped into that source's local space, with its original
 * transform retained. Unselected siblings/descendants keep IDs and identity.
 */
export const commitShapeBuilder = (
    state: ShapeBuilderState, regionIds: readonly NodeId[], mode: 'merge' | 'delete'
): {doc: Doc; ids: NodeId[]} | null => {
    const picked = new Set(regionIds);
    if (!picked.size || (mode !== 'merge' && mode !== 'delete') ||
        [...picked].some(id => !state.regions.some(r => r.id === id))) return null;
    if (mode === 'merge' && state.regions.length === 1 && state.sourceIds.length === 1) return null;
    const remaining = state.regions.filter(r => !picked.has(r.id));
    const outputs = [...remaining];
    let mergedId: NodeId | null = null;
    if (mode === 'merge') {
        const merging = state.regions.filter(r => picked.has(r.id));
        let path = merging[0].node.path;
        for (const region of merging.slice(1)) path = combine(path, region.node.path, 'union', state.tolerance);
        if (!path.subPaths.length || !finitePath(path)) return null;
        const contributing = new Set(merging.flatMap(r => r.sourceIds));
        const source = [...state.sources].reverse().find(s => contributing.has(s.node.id))!;
        const occupied = new Set([...walk(state.sourceDoc.children)].map(n => n.id));
        state.regions.forEach(r => occupied.add(r.id));
        let serial = 0;
        do { mergedId = `shape-builder-merge-${serial++}`; } while (occupied.has(mergedId));
        outputs.push({id: mergedId, node: {...source.worldNode, id: mergedId, path},
            sourceIds: state.sourceIds.filter(id => contributing.has(id)), styleSourceId: source.node.id});
    }
    const replacements = new Map<NodeId, PathNode[]>();
    for (const id of state.sourceIds) replacements.set(id, []);
    for (const region of outputs) {
        const source = state.sources.find(s => s.node.id === region.styleSourceId)!;
        const path = transformPath(region.node.path, source.worldToLocal);
        if (!finitePath(path)) return null;
        replacements.get(source.node.id)!.push({...region.node, path, transform: source.node.transform});
    }
    const replace = (nodes: SceneNode[]): SceneNode[] => {
        let changed = false;
        const result: SceneNode[] = [];
        for (const node of nodes) {
            const replacement = replacements.get(node.id);
            if (replacement) { result.push(...replacement); changed = true; continue; }
            if (node.kind === 'group') {
                const children = replace(node.children);
                if (children !== node.children) { result.push({...node, children}); changed = true; continue; }
            }
            result.push(node);
        }
        return changed ? result : nodes;
    };
    const children = replace(state.sourceDoc.children);
    if (children === state.sourceDoc.children) return null;
    return {doc: {...state.sourceDoc, children}, ids: mergedId ? [mergedId] : outputs.map(r => r.id)};
};
