import {SceneNode, Stroke, drawnAs, localBounds, paintShows, strokeShows} from './doc';
import {Cubic, IDENTITY, Mat, Rect, Vec, apply, compose, cubicSplit, invert} from './geom';
import {PathData, segments, tracePath} from './path';

/** Geometry tolerance in document units, not a pointer hit-target allowance. */
const FLATNESS = 0.01;
const EPS = 1e-8;
type Ring = Vec[];
interface Region {
    rings: Ring[];
    rule: 'nonzero' | 'evenodd';
    box: Rect;
    inverted?: boolean;
    /** Canvas resolves winding cancellation and exact curved/stroked membership. */
    test?: (point: Vec) => boolean;
}
let measuring: CanvasRenderingContext2D | null = null;
const measurementContext = (): CanvasRenderingContext2D | null => {
    if (!measuring && typeof document !== 'undefined') {
        measuring = document.createElement('canvas').getContext('2d');
    }
    return measuring;
};
const cross = (a: Vec, b: Vec, c: Vec): number =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const lerp = (a: Vec, b: Vec, t: number): Vec =>
    ({x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t});
const distance = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
const overlap = (a: Rect, b: Rect): boolean =>
    a.x <= b.x + b.width + EPS && b.x <= a.x + a.width + EPS &&
    a.y <= b.y + b.height + EPS && b.y <= a.y + a.height + EPS;
const rectangle = (r: Rect): Ring => [
    {x: r.x, y: r.y}, {x: r.x + r.width, y: r.y},
    {x: r.x + r.width, y: r.y + r.height}, {x: r.x, y: r.y + r.height}
];
const region = (rings: Ring[], matrix: Mat, rule: Region['rule'] = 'nonzero'): Region => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    const transformed = rings.map(ring => ring.map(p => {
        const q = apply(matrix, p);
        left = Math.min(left, q.x); top = Math.min(top, q.y);
        right = Math.max(right, q.x); bottom = Math.max(bottom, q.y);
        return q;
    }));
    return {rings: transformed, rule, box: {x: left, y: top, width: right - left, height: bottom - top}};
};

/** Control points must be near the *segment*, not its infinite line: a collinear
 * cubic may double back beyond its endpoints. Recursive splitting preserves it. */
const flatten = (c: Cubic, out: Ring, tolerance: number, depth = 0): void => {
    const nearSegment = (p: Vec): number => {
        const dx = c.p1.x - c.p0.x, dy = c.p1.y - c.p0.y;
        const squared = dx * dx + dy * dy;
        const t = squared ? Math.max(0, Math.min(1,
            ((p.x - c.p0.x) * dx + (p.y - c.p0.y) * dy) / squared)) : 0;
        return distance(p, lerp(c.p0, c.p1, t));
    };
    if (depth >= 20 || Math.max(nearSegment(c.c0), nearSegment(c.c1)) <= tolerance) {
        out.push(c.p1);
        return;
    }
    const halves = cubicSplit(c, 0.5);
    flatten(halves[0], out, tolerance, depth + 1);
    flatten(halves[1], out, tolerance, depth + 1);
};
const flattenPath = (path: PathData, tolerance: number): {points: Ring; closed: boolean}[] =>
    path.subPaths.map(sub => {
        const points = sub.anchors.length ? [sub.anchors[0].at] : [];
        for (const {cubic} of segments(sub)) flatten(cubic, points, tolerance);
        return {points, closed: sub.closed};
    });

const onSegment = (a: Vec, b: Vec, p: Vec): boolean =>
    Math.abs(cross(a, b, p)) <= EPS * Math.max(1, distance(a, b)) &&
    p.x >= Math.min(a.x, b.x) - EPS && p.x <= Math.max(a.x, b.x) + EPS &&
    p.y >= Math.min(a.y, b.y) - EPS && p.y <= Math.max(a.y, b.y) + EPS;
const contains = (r: Region, p: Vec): boolean => {
    if (r.test) return r.test(p);
    let winding = 0;
    for (const ring of r.rings) {
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i], b = ring[(i + 1) % ring.length];
            if (onSegment(a, b, p)) return true;
            if (a.y <= p.y && b.y > p.y && cross(a, b, p) > 0) winding++;
            if (a.y > p.y && b.y <= p.y && cross(a, b, p) < 0) winding--;
        }
    }
    const inside = r.rule === 'evenodd' ? Math.abs(winding) % 2 === 1 : winding !== 0;
    return r.inverted ? !inside : inside;
};
const edges = (r: Region): [Vec, Vec][] => r.rings.flatMap(ring =>
    ring.map((p, i): [Vec, Vec] => [p, ring[(i + 1) % ring.length]]));

/** An intersection has a vertex of an input boundary or a crossing of two
 * boundaries. Testing those against *all* masks avoids pairwise-overlap errors
 * (shape and mask each touch the band, but in different places). */
const intersects = (shape: Region, constraints: Region[]): boolean => {
    const all = [shape, ...constraints];
    if (all.some(r => !r.inverted && (!r.rings.length || !overlap(shape.box, r.box)))) return false;
    const accepts = (p: Vec): boolean => all.every(r => contains(r, p));
    if (all.some(r => r.rings.some(ring => ring.some(accepts)))) return true;
    const boundaries = all.map(edges);
    for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
            for (const [a, b] of boundaries[i]) {
                for (const [c, d] of boundaries[j]) {
                    const dx = b.x - a.x, dy = b.y - a.y;
                    const ex = d.x - c.x, ey = d.y - c.y;
                    const den = dx * ey - dy * ex;
                    if (Math.abs(den) < EPS) continue; // Collinear contacts have an endpoint above.
                    const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / den;
                    const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / den;
                    if (t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS &&
                        accepts(lerp(a, b, Math.max(0, Math.min(1, t))))) return true;
                }
            }
        }
    }
    return false;
};

const circle = (p: Vec, radius: number, tolerance: number): Ring => {
    const steps = Math.max(12, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tolerance / radius))));
    return Array.from({length: steps}, (_, i) => ({
        x: p.x + radius * Math.cos(i * 2 * Math.PI / steps),
        y: p.y + radius * Math.sin(i * 2 * Math.PI / steps)
    }));
};

/** Split at dash boundaries, retaining joins inside each painted run. */
const dashRuns = (points: Ring, closed: boolean, dash?: number[]): {points: Ring; closed: boolean}[] => {
    if (!dash?.length || dash.some(n => !Number.isFinite(n) || n < 0) || !dash.some(n => n > 0)) {
        return [{points, closed}];
    }
    const pattern = dash.length % 2 ? [...dash, ...dash] : dash;
    let index = 0, remaining = pattern[0];
    const runs: {points: Ring; closed: boolean}[] = [];
    let run: Ring = [];
    const advance = (): void => {
        do { index = (index + 1) % pattern.length; remaining = pattern[index]; } while (remaining === 0);
    };
    if (!remaining) advance();
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], length = distance(a, b);
        let walked = 0;
        while (walked < length - EPS) {
            const step = Math.min(remaining, length - walked);
            const start = lerp(a, b, walked / length), end = lerp(a, b, (walked + step) / length);
            if (index % 2 === 0) {
                if (!run.length) run.push(start);
                run.push(end);
            }
            walked += step; remaining -= step;
            if (remaining <= EPS) {
                if (run.length) { runs.push({points: run, closed: false}); run = []; }
                advance();
            }
        }
    }
    if (run.length) runs.push({points: run, closed: false});
    // A painted dash spanning the seam has a join there, not two caps.
    if (closed && runs.length && distance(runs[0].points[0], points[0]) < EPS &&
        distance(runs[runs.length - 1].points.slice(-1)[0], points[0]) < EPS) {
        if (runs.length === 1) runs[0].closed = true;
        else {
            const last = runs.pop()!;
            runs[0].points = [...last.points, ...runs[0].points.slice(1)];
        }
    }
    return runs;
};

/** A stroke is the union of segment ribbons, joins and end caps. It is built
 * locally, then transformed: anisotropic scales/skews must not widen it by a
 * single guessed document-space radius. */
const strokeRings = (points: Ring, closed: boolean, stroke: Stroke, tolerance: number): Ring[] => {
    const p = points.filter((v, i) => i === 0 || distance(v, points[i - 1]) > EPS);
    if (closed && p.length > 1 && distance(p[0], p[p.length - 1]) < EPS) p.pop();
    const radius = stroke.width / ((stroke.align ?? 'center') === 'center' ? 2 : 1);
    if (p.length < 2) return p.length && stroke.cap === 'round' ? [circle(p[0], radius, tolerance)] : [];
    const rings: Ring[] = [];
    const normals: Vec[] = [];
    const count = closed ? p.length : p.length - 1;
    for (let i = 0; i < count; i++) {
        const a = p[i], b = p[(i + 1) % p.length], length = distance(a, b);
        const n = {x: -(b.y - a.y) / length * radius, y: (b.x - a.x) / length * radius};
        normals.push(n);
        rings.push([{x: a.x + n.x, y: a.y + n.y}, {x: b.x + n.x, y: b.y + n.y},
            {x: b.x - n.x, y: b.y - n.y}, {x: a.x - n.x, y: a.y - n.y}]);
    }
    for (let i = closed ? 0 : 1; i < (closed ? p.length : p.length - 1); i++) {
        const at = p[i], before = normals[(i + count - 1) % count], after = normals[i];
        if ((stroke.join ?? 'round') === 'round') {
            rings.push(circle(at, radius, tolerance));
            continue;
        }
        for (const sign of [-1, 1]) {
            const a = {x: at.x + sign * before.x, y: at.y + sign * before.y};
            const b = {x: at.x + sign * after.x, y: at.y + sign * after.y};
            const polygon = [at, a];
            const den = radius * radius + before.x * after.x + before.y * after.y;
            if (stroke.join === 'miter' && den > EPS) {
                const tip = {x: at.x + sign * (before.x + after.x) * radius * radius / den,
                    y: at.y + sign * (before.y + after.y) * radius * radius / den};
                if (distance(tip, at) <= radius * (stroke.miterLimit ?? 10)) polygon.push(tip);
            }
            polygon.push(b); rings.push(polygon);
        }
    }
    if (!closed) {
        for (const [at, normal, sign] of [[p[0], normals[0], -1],
            [p[p.length - 1], normals[count - 1], 1]] as [Vec, Vec, number][]) {
            if ((stroke.cap ?? 'round') === 'round') rings.push(circle(at, radius, tolerance));
            if (stroke.cap === 'square') {
                const dx = normal.y * sign, dy = -normal.x * sign;
                rings.push([{x: at.x + normal.x, y: at.y + normal.y},
                    {x: at.x + normal.x + dx, y: at.y + normal.y + dy},
                    {x: at.x - normal.x + dx, y: at.y - normal.y + dy},
                    {x: at.x - normal.x, y: at.y - normal.y}]);
            }
        }
    }
    return rings;
};

const localTolerance = (matrix: Mat): number => FLATNESS /
    Math.max(Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d), 1e-6);
const pathRegion = (path: PathData, matrix: Mat, rule: Region['rule'] = 'nonzero'): Region => {
    const result = region(flattenPath(path, localTolerance(matrix))
        .map(s => s.points).filter(points => {
            if (points.length < 3) return false;
            const other = points.find(p => distance(points[0], p) > EPS);
            return !!other && points.some(p => Math.abs(cross(points[0], other, p)) > EPS);
        }), matrix, rule);
    const ctx = measurementContext(), inverse = invert(matrix);
    if (ctx && inverse) {
        const canvasPath = new Path2D();
        tracePath(path, canvasPath);
        result.test = point => {
            const local = apply(inverse, point);
            return ctx.isPointInPath(canvasPath, local.x, local.y, rule);
        };
    }
    return result;
};
const maskRegion = (node: SceneNode, matrix: Mat): Region => {
    if (node.kind === 'path') return pathRegion(drawnAs(node).path, matrix);
    if (node.kind === 'raster' && (node.cornerRadius ?? 0) > 0) {
        const r = Math.min(node.cornerRadius!, node.width / 2, node.height / 2);
        const points: Ring = [];
        const tolerance = localTolerance(matrix);
        const steps = Math.max(4, Math.ceil(Math.PI / 2 / Math.acos(Math.max(-1, 1 - tolerance / r))));
        for (const [x, y, start] of [[node.width - r, r, -Math.PI / 2],
            [node.width - r, node.height - r, 0], [r, node.height - r, Math.PI / 2], [r, r, Math.PI]]) {
            for (let i = 0; i <= steps; i++) {
                const angle = start + i / steps * Math.PI / 2;
                points.push({x: x + r * Math.cos(angle), y: y + r * Math.sin(angle)});
            }
        }
        return region([points], matrix);
    }
    const box = localBounds(node);
    // Existing text/raster hit semantics use their local frame (not glyph/pixel alpha).
    return region(box ? [rectangle(box)] : [], matrix);
};

/** Only the touch variant uses painted geometry. Effects and text/raster alpha
 * are deliberately not selectable beyond the model's existing frame semantics. */
export const touchesPaintedGeometry = (node: SceneNode, band: Rect): boolean => {
    const bandRegion = region([rectangle(band)], IDENTITY);
    const walk = (current: SceneNode, parent: Mat, clips: Region[]): boolean => {
        if (current.hidden || current.locked || (current.opacity ?? 1) <= 0) return false;
        const matrix = compose(parent, current.transform);
        if (Math.abs(matrix.a * matrix.d - matrix.b * matrix.c) < 1e-12) return false;
        if (current.kind === 'group') {
            const [mask, ...rest] = current.children;
            if (current.clip && mask) {
                const clipping = maskRegion(mask, compose(matrix, mask.transform));
                return rest.some(child => walk(child, matrix, [...clips, clipping]));
            }
            return current.children.some(child => walk(child, matrix, clips));
        }
        if (current.kind !== 'path') return intersects(maskRegion(current, matrix), clips);
        const drawn = drawnAs(current), tolerance = localTolerance(matrix);
        const flattened = flattenPath(drawn.path, tolerance);
        const rings = flattened.filter(sub => sub.points.length > 2).map(sub => sub.points);
        const fill = pathRegion(drawn.path, matrix, drawn.fillRule);
        if (drawn.fills.some(paintShows) && intersects(fill, clips)) return true;
        for (const stroke of drawn.strokes) {
            if (!strokeShows(stroke)) continue;
            const constraints = [...clips];
            const ctx = measurementContext(), inverse = invert(matrix);
            let strokeTest: ((point: Vec) => boolean) | undefined;
            if (ctx && inverse) {
                const canvasPath = new Path2D();
                tracePath(drawn.path, canvasPath);
                strokeTest = point => {
                    const local = apply(inverse, point);
                    ctx.lineWidth = stroke.width * ((stroke.align ?? 'center') === 'center' ? 1 : 2);
                    ctx.lineCap = stroke.cap ?? 'round';
                    ctx.lineJoin = stroke.join ?? 'round';
                    ctx.miterLimit = stroke.miterLimit ?? 10;
                    ctx.setLineDash(stroke.dash ?? []);
                    return ctx.isPointInStroke(canvasPath, local.x, local.y);
                };
            }
            if (stroke.align === 'inside') constraints.push(pathRegion(drawn.path, matrix));
            if (stroke.align === 'outside') {
                // Renderer clips outside with evenodd, independently of fillRule.
                constraints.push({...region(rings, matrix, 'evenodd'), inverted: true});
            }
            // Test band/mask vertices with exact Canvas membership first. This
            // also catches a very small band between a curve and its flat chord.
            if (strokeTest && constraints.some(r => r.rings.some(ring => ring.some(point =>
                strokeTest!(point) && constraints.every(clip => contains(clip, point)))))) return true;
            for (const sub of flattened) {
                for (const run of dashRuns(sub.points, sub.closed, stroke.dash)) {
                    for (const ribbon of strokeRings(run.points, run.closed, stroke, tolerance)) {
                        const piece = region([ribbon], matrix);
                        if (strokeTest) piece.test = strokeTest;
                        if (intersects(piece, constraints)) return true;
                    }
                }
            }
        }
        return false;
    };
    return walk(node, IDENTITY, [bandRegion]);
};
