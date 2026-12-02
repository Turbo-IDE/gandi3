import {SOFT_LIMITS, validateSoftMesh} from './soft-config.js';
import {triangulatePolygon, simplifyContour, signedArea} from './geometry.js';
import {conformTriangulation} from './soft-conforming.js';

const edgeKey = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
// Conforming refinement marks a shared edge once and splits every incident
// triangle. Refining each face independently would create cracks/T-junctions.
export function contourMesh(contours, {spacing = 20, uvBounds} = {}) {
    if (!Array.isArray(contours) || !contours.length || !Number.isFinite(spacing) || spacing < 0.001 || spacing > 1e6)
        throw Error('软体造型网格参数无效');
    // 网格太细时约束传不遍整张网，大角色会塌：按面积把节点控制在四百个左右
    const area = contours.reduce(
        (sum, c) =>
            sum + Math.abs(signedArea(c.outer)) - (c.holes || []).reduce((n, h) => n + Math.abs(signedArea(h)), 0),
        0
    );
    spacing = Math.max(spacing, Math.sqrt(Math.max(area, 0) / 400));
    // 逐像素的锯齿轮廓化简掉，台阶不再变成一圈密密麻麻的节点。容差必须远小于描边宽度：按间距的
    // 两成化简（间距 14 时 2.8 像素）会把 3 像素的描边切掉，边缘一段有一段没有
    const originals = contours;
    contours = contours.map(c => {
        const simplify = loop => simplifyContour(loop, Math.min(spacing * 0.2, 0.5), Math.min(spacing * 0.5, 4));
        return {outer: simplify(c.outer), holes: (c.holes || []).map(simplify)};
    });
    const nodes = [],
        byPosition = new Map();
    let triangles = [];
    const add = (x, y, component) => {
        const key = component + ':' + x + ',' + y,
            existing = byPosition.get(key);
        if (existing !== undefined) return existing;
        if (nodes.length >= SOFT_LIMITS.nodes) throw Error('软体造型网格节点超过预算，请增大网格间距');
        const index = nodes.length;
        nodes.push({x, y, component});
        byPosition.set(key, index);
        return index;
    };
    for (const [component, contour] of contours.entries()) {
        if (!contour || !Array.isArray(contour.outer) || !Array.isArray(contour.holes ?? []))
            throw Error('软体造型轮廓无效');
        let pieces;
        try {
            pieces = triangulatePolygon(contour.outer, contour.holes || []);
        } catch {
            // 化简后自相交之类：用原轮廓
            const original = originals[component];
            pieces = triangulatePolygon(original.outer, original.holes || []);
        }
        for (const triangle of pieces) triangles.push(triangle.map(([x, y]) => add(x, y, component)));
    }
    if (!triangles.length) throw Error('软体造型没有有效面积');
    triangles = conformTriangulation(nodes, triangles).triangles;
    for (let round = 0; round < 32; round++) {
        const split = new Map();
        for (const [a, b, c] of triangles)
            for (const [i, j] of [
                [a, b],
                [b, c],
                [c, a]
            ]) {
                const key = edgeKey(i, j);
                if (split.has(key)) continue;
                const p = nodes[i],
                    q = nodes[j];
                if (Math.hypot(q.x - p.x, q.y - p.y) > spacing * (1 + 1e-10))
                    split.set(key, add((p.x + q.x) / 2, (p.y + q.y) / 2, p.component));
            }
        if (!split.size) break;
        const next = [];
        for (let [a, b, c] of triangles) {
            let ab = split.get(edgeKey(a, b)),
                bc = split.get(edgeKey(b, c)),
                ca = split.get(edgeKey(c, a)),
                count = Number(ab !== undefined) + Number(bc !== undefined) + Number(ca !== undefined);
            if (!count) {
                next.push([a, b, c]);
                continue;
            }
            if (count === 3) {
                next.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
                continue;
            }
            // Rotate so a single split is AB, or the two splits are AB/BC.
            while (ab === undefined || (count === 2 && bc === undefined)) {
                [a, b, c] = [b, c, a];
                [ab, bc, ca] = [bc, ca, ab];
            }
            if (count === 1) next.push([a, ab, c], [ab, b, c]);
            else next.push([b, bc, ab], [a, ab, c], [ab, bc, c]);
        }
        if (next.length > SOFT_LIMITS.constraints) throw Error('软体造型三角形超过预算');
        triangles = next;
        if (round === 31) throw Error('软体造型网格细分未收敛');
    }
    const extent = uvBounds || {
        left: Math.min(...nodes.map(n => n.x)),
        right: Math.max(...nodes.map(n => n.x)),
        bottom: Math.min(...nodes.map(n => n.y)),
        top: Math.max(...nodes.map(n => n.y))
    };
    if (
        ![extent.left, extent.right, extent.bottom, extent.top].every(Number.isFinite) ||
        extent.left >= extent.right ||
        extent.bottom >= extent.top
    )
        throw Error('软体纹理范围无效');
    for (const node of nodes)
        node.uv = [
            (node.x - extent.left) / (extent.right - extent.left),
            (extent.top - node.y) / (extent.top - extent.bottom)
        ];
    const edges = new Map();
    for (const [a, b, c] of triangles)
        for (const [i, j] of [
            [a, b],
            [b, c],
            [c, a]
        ]) {
            const key = edgeKey(i, j),
                edge = edges.get(key);
            if (edge) edge.count++;
            else edges.set(key, {a: i, b: j, count: 1});
        }
    const adjacent = new Map();
    for (const e of edges.values())
        if (e.count === 1)
            for (const [a, b] of [
                [e.a, e.b],
                [e.b, e.a]
            ]) {
                if (!adjacent.has(a)) adjacent.set(a, []);
                adjacent.get(a).push(b);
            }
        else if (e.count !== 2) throw Error('软体造型网格不是有效的二维表面');
    const bends = [];
    for (const [b, neighbors] of adjacent)
        if (neighbors.length === 2) bends.push([neighbors[0], b, neighbors[1]]);
        else throw Error('软体造型边界存在分叉或重合');
    return {...validateSoftMesh({nodes, triangles, bends}), uvBounds: {...extent}};
}
