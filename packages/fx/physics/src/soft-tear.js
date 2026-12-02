import {validateSoftMesh} from './soft-config.js';
import {copy} from './config.js';

export const edgeKey = (a, b) => Math.min(a, b) + ':' + Math.max(a, b);
const faceArea = (nodes, [a, b, c]) =>
    Math.abs(
        (nodes[b].x - nodes[a].x) * (nodes[c].y - nodes[a].y) - (nodes[b].y - nodes[a].y) * (nodes[c].x - nodes[a].x)
    ) / 2;

// Cut triangle adjacency, then split each vertex into its connected face fans.
// Faces and UVs are retained. Crack tips remain shared until another cut splits
// their fan; a lone interior edge records a seam without inventing a hole.
// Existing node numbers stay on the first fan; new numbers are appended.
export function tearMesh(input, cuts) {
    const mesh = validateSoftMesh(input),
        count = mesh.nodes.length;
    if (!Array.isArray(cuts) || cuts.length > mesh.edges.length) throw Error('撕裂需要网格边的节点对数组');
    const existing = new Set(mesh.edges.map(([a, b]) => edgeKey(a, b))),
        seams = new Set((mesh.seams || []).map(([a, b]) => edgeKey(a, b))),
        selected = new Set();
    for (const pair of cuts) {
        if (
            !Array.isArray(pair) ||
            pair.length !== 2 ||
            pair.some(n => !Number.isInteger(n) || n < 0 || n >= count) ||
            pair[0] === pair[1]
        )
            throw Error('撕裂节点对无效');
        const key = edgeKey(...pair);
        if (!existing.has(key)) throw Error('撕裂节点之间没有连接');
        if (!seams.has(key)) selected.add(key);
    }
    if (!selected.size) return null;
    const edgeFaces = new Map(),
        incident = Array.from({length: count}, () => []);
    mesh.triangles.forEach((tri, f) => {
        for (const n of tri) incident[n].push(f);
        for (const [a, b] of [
            [tri[0], tri[1]],
            [tri[1], tri[2]],
            [tri[2], tri[0]]
        ]) {
            const key = edgeKey(a, b);
            if (!edgeFaces.has(key)) edgeFaces.set(key, []);
            edgeFaces.get(key).push(f);
        }
    });
    for (const key of selected) {
        if (edgeFaces.get(key)?.length === 1) throw Error('表面边界已经分离，不能沿此边继续撕裂');
        seams.add(key);
    }
    const sources = Array.from({length: count}, (_, n) => n),
        fractions = Array(count).fill(1),
        nodes = copy(mesh.nodes),
        maps = mesh.triangles.map(t => new Map(t.map(n => [n, n])));
    const faceWeights = mesh.triangles.map(t => faceArea(mesh.nodes, t));
    const links = Array.from({length: count}, () => new Map());
    for (const [key, faces] of edgeFaces)
        if (faces.length === 2 && !seams.has(key)) {
            const [a, b] = key.split(':').map(Number);
            for (const n of [a, b])
                for (const [x, y] of [
                    [faces[0], faces[1]],
                    [faces[1], faces[0]]
                ]) {
                    if (!links[n].has(x)) links[n].set(x, []);
                    links[n].get(x).push(y);
                }
        }
    const affected = new Set([...seams].flatMap(key => key.split(':').map(Number)));
    for (let n = 0; n < count; n++) {
        if (!affected.has(n)) continue;
        const pending = new Set(incident[n]),
            fans = [];
        while (pending.size) {
            const stack = [pending.values().next().value],
                fan = [];
            pending.delete(stack[0]);
            while (stack.length) {
                const f = stack.pop();
                fan.push(f);
                for (const g of links[n].get(f) || []) if (pending.delete(g)) stack.push(g);
            }
            fans.push(fan);
        }
        if (fans.length < 2) continue;
        const weights = fans.map(fan => fan.reduce((v, f) => v + faceWeights[f], 0)),
            total = weights.reduce((a, b) => a + b, 0);
        let remaining = 1;
        for (let k = 0; k < fans.length; k++) {
            const node = k ? nodes.length : n,
                fraction = k === fans.length - 1 ? remaining : weights[k] / total;
            remaining -= fraction;
            if (k) {
                nodes.push(copy(mesh.nodes[n]));
                sources.push(n);
            }
            fractions[node] = fraction;
            for (const f of fans[k]) maps[f].set(n, node);
        }
    }
    const triangles = mesh.triangles.map((t, f) => t.map(n => maps[f].get(n))),
        edges = new Map(),
        mapped = new Map(),
        pendingSeams = [];
    for (const [a, b] of mesh.edges) {
        const key = edgeKey(a, b),
            faces = edgeFaces.get(key) || [],
            pairs = [];
        if (faces.length) {
            for (const f of faces) pairs.push([maps[f].get(a), maps[f].get(b)]);
        } else if (!seams.has(key)) pairs.push([a, b]);
        const unique = new Map(pairs.map(([i, j]) => [edgeKey(i, j), i < j ? [i, j] : [j, i]]));
        mapped.set(key, [...unique.values()]);
        for (const [k, pair] of unique) edges.set(k, pair);
        if (faces.length === 2 && seams.has(key) && unique.size === 1) pendingSeams.push([...unique.values()][0]);
    }
    const bends = [],
        bendKeys = new Set();
    for (const [a, b, c] of mesh.bends) {
        const ab = edgeKey(a, b),
            bc = edgeKey(b, c);
        if (seams.has(ab) || seams.has(bc)) continue;
        const directed = (key, from, to) =>
            (mapped.get(key) || []).map(pair => (sources[pair[0]] === from ? pair : [pair[1], pair[0]]));
        for (const [aa, bb] of directed(ab, a, b))
            for (const [bbb, cc] of directed(bc, b, c))
                if (bb === bbb) {
                    const key = bb + ':' + Math.min(aa, cc) + ':' + Math.max(aa, cc);
                    if (!bendKeys.has(key)) {
                        bendKeys.add(key);
                        bends.push([aa, bb, cc]);
                    }
                }
    }
    const next = validateSoftMesh({
        nodes,
        triangles,
        edges: [...edges.values()],
        bends,
        seams: pendingSeams,
        detached: !edges.size
    });
    return {mesh: next, sources, fractions, cuts: [...selected].map(key => key.split(':').map(Number))};
}

// Compile independently of mutation so allocation/validation failure cannot
// leave an old mesh with a partially replaced set of constraints.
export function softConstraints(mesh, nodes, c) {
    const edges = [],
        areas = [],
        bends = [],
        adjacent = new Set(),
        seams = new Set((mesh.seams || []).map(([a, b]) => edgeKey(a, b)));
    for (const [a, b] of mesh.edges) {
        adjacent.add(a * nodes.length + b);
        if (seams.has(edgeKey(a, b))) continue;
        const dx = nodes[a].x - nodes[b].x,
            dy = nodes[a].y - nodes[b].y,
            rest = Math.hypot(dx, dy);
        edges.push({a, b, rest, nx: dx / rest, ny: dy / rest, compliance: c.stretchCompliance, lambda: 0});
    }
    for (const [a, b, d] of mesh.triangles)
        areas.push({
            a,
            b,
            c: d,
            rest:
                ((nodes[b].x - nodes[a].x) * (nodes[d].y - nodes[a].y) -
                    (nodes[b].y - nodes[a].y) * (nodes[d].x - nodes[a].x)) /
                2,
            compliance: c.areaCompliance,
            lambda: 0
        });
    for (const [a, b, d] of mesh.bends) {
        const ux = nodes[a].x - nodes[b].x,
            uy = nodes[a].y - nodes[b].y,
            vx = nodes[d].x - nodes[b].x,
            vy = nodes[d].y - nodes[b].y;
        bends.push({
            a,
            b,
            c: d,
            rest: Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy),
            compliance: c.bendCompliance,
            lambda: 0
        });
    }
    return {edges, areas, bends, adjacent, count: mesh.edges.length + mesh.triangles.length + mesh.bends.length};
}
