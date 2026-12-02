import {SOFT_LIMITS} from './soft-config.js';

const key = (a, b) => (a < b ? a + ':' + b : b + ':' + a);

// Earcut can discard a zero-area face along a collinear diagonal. The
// remaining faces still cover the image, but one face may have a long edge
// while its neighbor uses several shorter edges. Stitch those existing
// vertices into both sides before refinement; do not split the surface into
// disconnected fans or change the source silhouette.
export function conformTriangulation(nodes, triangles) {
    const edges = new Map();
    for (const [a, b, c] of triangles)
        for (const [i, j] of [
            [a, b],
            [b, c],
            [c, a]
        ]) {
            const k = key(i, j),
                edge = edges.get(k);
            if (edge) edge.count++;
            else edges.set(k, {a: i, b: j, count: 1});
        }
    const ordered = ['x', 'y'].map(axis => nodes.map((p, i) => ({v: p[axis], i})).sort((a, b) => a.v - b.v));
    const lower = (list, value) => {
        let a = 0,
            b = list.length;
        while (a < b) {
            const mid = (a + b) >> 1;
            if (list[mid].v < value) a = mid + 1;
            else b = mid;
        }
        return a;
    };
    const splits = new Map();
    let visits = 0;
    for (const [k, edge] of edges) {
        if (edge.count !== 1) continue;
        const a = nodes[edge.a],
            b = nodes[edge.b],
            dx = b.x - a.x,
            dy = b.y - a.y,
            length2 = dx * dx + dy * dy;
        const axis = Math.abs(dx) < Math.abs(dy) ? 0 : 1,
            field = axis ? 'y' : 'x',
            list = ordered[axis],
            min = Math.min(a[field], b[field]),
            max = Math.max(a[field], b[field]),
            found = [];
        for (let n = lower(list, min - 1e-9); n < list.length && list[n].v <= max + 1e-9; n++) {
            if (++visits > 4000000) throw Error('软体共线边连接超过检查预算');
            const i = list[n].i,
                p = nodes[i];
            if (i === edge.a || i === edge.b || p.component !== a.component) continue;
            if (
                p.x < Math.min(a.x, b.x) - 1e-9 ||
                p.x > Math.max(a.x, b.x) + 1e-9 ||
                p.y < Math.min(a.y, b.y) - 1e-9 ||
                p.y > Math.max(a.y, b.y) + 1e-9
            )
                continue;
            const px = p.x - a.x,
                py = p.y - a.y,
                t = (px * dx + py * dy) / length2;
            // This determinant threshold stays below the minimum accepted
            // face area, so a real thin triangle's opposite vertex is kept.
            if (t > 1e-12 && t < 1 - 1e-12 && Math.abs(dx * py - dy * px) <= 1e-9) found.push({i, t});
        }
        if (found.length) splits.set(k, {a: edge.a, b: edge.b, nodes: found.sort((a, b) => a.t - b.t).map(p => p.i)});
    }
    if (!splits.size) return {triangles, splitEdges: 0, visits};
    const result = [];
    for (const original of triangles) {
        let faces = [original];
        for (const [a, b] of [
            [original[0], original[1]],
            [original[1], original[2]],
            [original[2], original[0]]
        ]) {
            const split = splits.get(key(a, b));
            if (!split) continue;
            const mids = split.a === a ? split.nodes : [...split.nodes].reverse(),
                next = [];
            for (const face of faces) {
                const at = face.indexOf(a);
                if (at < 0 || face[(at + 1) % 3] !== b) {
                    next.push(face);
                    continue;
                }
                const opposite = face[(at + 2) % 3],
                    path = [a, ...mids, b];
                for (let n = 0; n < path.length - 1; n++) {
                    if (next.length + result.length >= SOFT_LIMITS.constraints)
                        throw Error('软体共线边连接超过三角形预算');
                    next.push([path[n], path[n + 1], opposite]);
                }
            }
            faces = next;
        }
        if (result.length + faces.length > SOFT_LIMITS.constraints) throw Error('软体共线边连接超过三角形预算');
        result.push(...faces);
    }
    return {triangles: result, splitEdges: splits.size, visits};
}
