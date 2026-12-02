// The strip is display geometry only. Its vertices never enter the point pool.
// Adjacent segments share their join vertices, avoiding a double alpha blend
// at each node. A bounded miter avoids spikes when the rope turns sharply.
export class RopeGeometry {
    constructor(world, record) {
        this.world = world;
        this.record = record;
        this.version = 0;
        this.builds = 0;
        this.checked = '';
    }
    prepare() {
        const r = this.record,
            p = this.world.points.pool,
            a = r.config.appearance,
            key =
                this.world.points.positionRevision +
                ':' +
                r.topologyRevision +
                ':' +
                [a.width, a.textureMode, a.textureScale, a.cap].join(':');
        if (this.checked === key && this.sourceMesh === r.mesh) return this.data;
        this.checked = key;
        const stamp = [
            r.topologyRevision,
            a.width,
            a.textureMode,
            a.textureScale,
            a.cap,
            ...Array.from(r.indices, i => p.x[i] + ',' + p.y[i])
        ].join('|');
        if (this.stamp === stamp && this.sourceMesh === r.mesh) return this.data;
        const nodes = [],
            triangles = [],
            positions = [],
            neighbors = Array.from(r.indices, () => []);
        for (const edge of r.edges) {
            neighbors[edge.a].push(edge.b);
            neighbors[edge.b].push(edge.a);
        }
        if (neighbors.some(list => list.length > 2)) throw Error('软绳显示暂不支持分叉节点');
        const paths = [],
            visited = new Set(),
            walk = start => {
                const path = [start];
                let previous = -1,
                    current = start;
                while (true) {
                    const next = neighbors[current].find(
                        n => n !== previous && !visited.has(Math.min(current, n) + ':' + Math.max(current, n))
                    );
                    if (next === undefined) break;
                    visited.add(Math.min(current, next) + ':' + Math.max(current, next));
                    path.push(next);
                    previous = current;
                    current = next;
                    if (current === start) break;
                }
                if (path.length > 1) paths.push(path);
            };
        for (let i = 0; i < neighbors.length; i++) if (neighbors[i].length === 1) walk(i);
        for (let i = 0; i < neighbors.length; i++) if (neighbors[i].length) walk(i);
        const radius = a.width / 2,
            at = n => ({x: p.x[r.indices[n]], y: p.y[r.indices[n]]});
        const sample = r.edges.find(
            e => Math.abs((r.mesh.nodes[e.a].uv?.[0] ?? 0) - (r.mesh.nodes[e.b].uv?.[0] ?? 0)) > 1e-12
        );
        const fallbackNode = r.mesh.nodes.findIndex(
            n => Math.abs((n.uv?.[0] ?? 0) - (r.mesh.nodes[0].uv?.[0] ?? 0)) > 1e-12
        );
        const uvLength = sample
            ? sample.rest / Math.abs(r.mesh.nodes[sample.a].uv[0] - r.mesh.nodes[sample.b].uv[0])
            : fallbackNode > 0
              ? Math.hypot(
                    r.restNodes[fallbackNode].x - r.restNodes[0].x,
                    r.restNodes[fallbackNode].y - r.restNodes[0].y
                ) / Math.abs(r.mesh.nodes[fallbackNode].uv[0] - r.mesh.nodes[0].uv[0])
              : 1;
        const uAt = n => (r.mesh.nodes[n].uv?.[0] ?? 0) * (a.textureMode === 'repeat' ? uvLength / a.textureScale : 1),
            uScale = a.textureMode === 'repeat' ? 1 / a.textureScale : 1 / Math.max(uvLength, 1e-10);
        const vertex = (x, y, u, v) => {
            const id = nodes.length;
            nodes.push({uv: [u, v]});
            positions.push([x, y]);
            return id;
        };
        const tangent = (a, b) => {
            const x = b.x - a.x,
                y = b.y - a.y,
                length = Math.hypot(x, y);
            return length > 1e-10 ? [x / length, y / length] : null;
        };
        for (const path of paths) {
            const closed = path.at(-1) === path[0],
                count = closed ? path.length - 1 : path.length,
                points = path.slice(0, count).map(at),
                dirs = [];
            for (let k = 0; k < (closed ? count : count - 1); k++)
                dirs.push(tangent(points[k], points[(k + 1) % count]));
            const fallback = dirs.find(Boolean) || [1, 0];
            for (let k = 0; k < dirs.length; k++) dirs[k] ||= k ? dirs[k - 1] : fallback;
            const pairs = [];
            for (let k = 0; k < count; k++) {
                const before = dirs[k ? k - 1 : closed ? count - 1 : 0],
                    after = dirs[Math.min(k, dirs.length - 1)],
                    nx = -before[1] - after[1],
                    ny = before[0] + after[0],
                    length = Math.hypot(nx, ny);
                let x, y;
                if (length < 1e-8) {
                    x = -after[1] * radius;
                    y = after[0] * radius;
                } else {
                    const ux = nx / length,
                        uy = ny / length,
                        denom = Math.abs(-after[1] * ux + after[0] * uy),
                        miter = Math.min(radius * 2, radius / Math.max(0.00001, denom));
                    x = ux * miter;
                    y = uy * miter;
                }
                const q = points[k],
                    u = uAt(path[k]);
                pairs.push([vertex(q.x + x, q.y + y, u, 0), vertex(q.x - x, q.y - y, u, 1)]);
            }
            for (let k = 0; k < (closed ? count : count - 1); k++) {
                const [al, ar] = pairs[k],
                    [bl, br] = pairs[(k + 1) % count];
                triangles.push([al, ar, br], [al, br, bl]);
            }
            if (!closed && a.cap === 'round')
                for (const end of [0, count - 1]) {
                    const q = points[end],
                        d = dirs[end ? dirs.length - 1 : 0],
                        sign = end ? 1 : -1,
                        nx = -d[1],
                        ny = d[0],
                        u = uAt(path[end]),
                        ring = [pairs[end][1]];
                    for (let k = 1; k < 8; k++) {
                        const angle = -Math.PI / 2 + (k * Math.PI) / 8,
                            along = Math.cos(angle) * radius * sign,
                            across = Math.sin(angle) * radius;
                        ring.push(
                            vertex(
                                q.x + d[0] * along + nx * across,
                                q.y + d[1] * along + ny * across,
                                u + along * uScale,
                                0.5 - across / (2 * radius)
                            )
                        );
                    }
                    ring.push(pairs[end][0]);
                    for (let k = 1; k < 8; k++) triangles.push([ring[0], ring[k], ring[k + 1]]);
                }
        }
        // A fully detached node is a finite fragment, not an empty/infinite
        // drawable. Keep its cross-section visible and queryable.
        for (let n = 0; n < neighbors.length; n++)
            if (!neighbors[n].length) {
                const q = at(n),
                    u = uAt(n),
                    center = vertex(q.x, q.y, u, 0.5),
                    ring = [];
                for (let k = 0; k < 16; k++) {
                    const angle = (k * Math.PI) / 8,
                        x = Math.cos(angle) * radius,
                        y = Math.sin(angle) * radius;
                    ring.push(vertex(q.x + x, q.y + y, u + x * uScale, 0.5 - y / (2 * radius)));
                }
                for (let k = 0; k < 16; k++) triangles.push([center, ring[k], ring[(k + 1) % 16]]);
            }
        const pool = {x: Float64Array.from(positions, p => p[0]), y: Float64Array.from(positions, p => p[1])},
            mesh = {nodes, triangles};
        this.data = {mesh, pool, indices: Int32Array.from(nodes, (_, i) => i), revision: ++this.version};
        this.stamp = stamp;
        this.sourceMesh = r.mesh;
        this.builds++;
        return this.data;
    }
}
