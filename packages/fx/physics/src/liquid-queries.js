import {UNIT_SCALE} from './config.js';
import {PointGrid} from './point-pool.js';
import {Transform, AABB} from 'planck';

const EMPTY = Object.freeze({ratio: 0, samples: 0, iterations: 0, residual: 0, estimated: true});
const finite = (value, label) => {
    const n = Number(value);
    if (value === '' || !Number.isFinite(n)) throw Error(label + '需要有限数值');
    return n;
};
export const liquidQueryBudget = limit => ({
    limit,
    work: 0,
    consume(count) {
        this.work += count;
        if (this.work > this.limit)
            throw Error('液体查询超过计算预算，请降低查询精度、减少查询对象或提高世界的液体查询预算');
    }
});
// Queries never advance physics or apply buoyancy. The fluid field immediately
// outside the solid supplies boundary values; harmonic extension estimates the
// displaced liquid inside the body instead of counting impossible overlaps.
export class LiquidQueries {
    constructor() {
        this.groups = new WeakMap();
        this.geometry = new WeakMap();
        this.results = new WeakMap();
        this.gridBuilds = 0;
        this.geometryBuilds = 0;
        this.samples = 0;
        this.visits = 0;
        this.immersions = 0;
    }
    field(system, group) {
        let field = this.groups.get(group);
        if (field?.revision === system.positionRevision) return field;
        const p = system.pool,
            grid = field?.grid || new PointGrid(p.maximum),
            bounds = [Infinity, -Infinity, Infinity, -Infinity];
        grid.build(p, group.h, group.index);
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.group[i] !== group.index) continue;
            bounds[0] = Math.min(bounds[0], p.x[i] - group.h);
            bounds[1] = Math.max(bounds[1], p.x[i] + group.h);
            bounds[2] = Math.min(bounds[2], p.y[i] - group.h);
            bounds[3] = Math.max(bounds[3], p.y[i] + group.h);
        }
        field = {system, group, grid, bounds, revision: system.positionRevision};
        this.groups.set(group, field);
        this.gridBuilds++;
        return field;
    }
    density(field, x, y, budget) {
        const {system, group, grid, bounds} = field;
        if (x < bounds[0] || x > bounds[1] || y < bounds[2] || y > bounds[3]) return 0;
        const p = system.pool;
        let rho = 0;
        const before = grid.visits;
        grid.each(x, y, group.h, j => {
            budget?.consume(1);
            if (!p.active[j]) return;
            const dx = p.x[j] - x,
                dy = p.y[j] - y;
            rho += p.mass[j] * system.kernel(dx * dx + dy * dy, group.h);
        });
        this.samples++;
        this.visits += grid.visits - before;
        return rho / group.config.density;
    }
    contains(system, id, x, y) {
        const group = system.require(id);
        x = finite(x, 'X');
        y = finite(y, 'Y');
        if (!group.count || !group.config.enabled) return false;
        const field = this.field(system, group);
        field.grid.visits = 0;
        return this.density(field, x, y) >= 0.5;
    }
    mesh(record, resolution, fixtures, budget) {
        let variants = this.geometry.get(record);
        if (variants?.fixtures !== record.fixtures) {
            variants = {fixtures: record.fixtures, values: new Map()};
            this.geometry.set(record, variants);
        }
        const key = resolution + ':' + fixtures.map(f => record.fixtures.indexOf(f)).join(',');
        if (variants.values.has(key)) return variants.values.get(key);
        const identity = new Transform({x: 0, y: 0}, 0),
            box = new AABB(),
            bounds = [Infinity, -Infinity, Infinity, -Infinity];
        for (const f of fixtures) {
            f.getShape().computeAABB(box, identity, 0);
            bounds[0] = Math.min(bounds[0], box.lowerBound.x * UNIT_SCALE);
            bounds[1] = Math.max(bounds[1], box.upperBound.x * UNIT_SCALE);
            bounds[2] = Math.min(bounds[2], box.lowerBound.y * UNIT_SCALE);
            bounds[3] = Math.max(bounds[3], box.upperBound.y * UNIT_SCALE);
        }
        if (!fixtures.length) return null;
        const width = bounds[1] - bounds[0],
            height = bounds[3] - bounds[2],
            scale = Math.max(width, height) / resolution;
        if (!(scale > 0)) return null;
        const nx = Math.max(2, Math.ceil(width / scale)),
            ny = Math.max(2, Math.ceil(height / scale)),
            cols = nx + 2,
            rows = ny + 2,
            dx = width / nx,
            dy = height / ny,
            mask = new Uint8Array(cols * rows),
            inside = [],
            boundary = new Set();
        budget?.consume(nx * ny * fixtures.length);
        const x0 = bounds[0] - dx * 0.5,
            y0 = bounds[2] - dy * 0.5;
        for (let y = 1; y <= ny; y++)
            for (let x = 1; x <= nx; x++) {
                const point = {
                    x: (x0 + x * dx) / UNIT_SCALE,
                    y: (y0 + y * dy) / UNIT_SCALE
                };
                if (fixtures.some(f => f.getShape().testPoint(identity, point))) {
                    const i = y * cols + x;
                    mask[i] = 1;
                    inside.push(i);
                }
            }
        for (const i of inside) for (const j of [i - 1, i + 1, i - cols, i + cols]) if (!mask[j]) boundary.add(j);
        const mesh = {cols, rows, dx, dy, x0, y0, mask, inside, boundary: [...boundary], bounds};
        if (variants.values.size >= 4) variants.values.delete(variants.values.keys().next().value);
        variants.values.set(key, mesh);
        this.geometryBuilds++;
        return mesh;
    }
    immersion(system, id, record, budget = liquidQueryBudget(system.world.config.liquidQueryBudget)) {
        const group = system.require(id),
            c = group.config,
            body = record.native;
        if (!c.enabled || !group.count || !body.isActive()) return EMPTY;
        let fixtures = record.fixtures.filter(
            f =>
                f.getShape().getType() !== 'edge' &&
                f.getShape().getType() !== 'chain' &&
                f.getFilterCategoryBits() & group.mask &&
                f.getFilterMaskBits() & group.category
        );
        if (fixtures.some(f => !f.isSensor())) fixtures = fixtures.filter(f => !f.isSensor());
        const mesh = this.mesh(record, c.immersionResolution, fixtures, budget);
        if (!mesh?.inside.length) return EMPTY;
        let saved = this.results.get(record);
        if (!saved) this.results.set(record, (saved = new WeakMap()));
        const previous = saved.get(group),
            p = body.getPosition(),
            angle = body.getAngle();
        const signature = [system.positionRevision, p.x, p.y, angle, mesh];
        if (previous && previous.signature.every((v, i) => v === signature[i])) return previous.result;
        const field = this.field(system, group),
            {cols, rows, inside, boundary, dx, dy, x0, y0} = mesh,
            values = new Float64Array(cols * rows),
            cos = Math.cos(angle),
            sin = Math.sin(angle),
            px = p.x * UNIT_SCALE,
            py = p.y * UNIT_SCALE;
        let min = 1,
            max = 0,
            sum = 0;
        field.grid.visits = 0;
        for (const i of boundary) {
            const x = x0 + (i % cols) * dx,
                y = y0 + Math.floor(i / cols) * dy,
                v = Math.min(1, this.density(field, px + x * cos - y * sin, py + x * sin + y * cos, budget) / 0.5);
            values[i] = v;
            min = Math.min(min, v);
            max = Math.max(max, v);
            sum += v;
        }
        let iterations = 0,
            residual = 0,
            ratio;
        if (min >= 0.5) ratio = 1;
        else if (max < 0.5) ratio = 0;
        else {
            const average = sum / boundary.length,
                wx = 1 / (dx * dx),
                wy = 1 / (dy * dy),
                denom = 2 * (wx + wy);
            for (const i of inside) values[i] = average;
            // Red-black relaxation avoids a directional bias while propagating
            // boundary conditions across large fully displaced interiors.
            for (; iterations < c.immersionIterations; iterations++) {
                budget.consume(inside.length);
                residual = 0;
                for (let parity = 0; parity < 2; parity++)
                    for (const i of inside) {
                        if ((((i % cols) + Math.floor(i / cols)) & 1) !== parity) continue;
                        const value =
                            ((values[i - 1] + values[i + 1]) * wx + (values[i - cols] + values[i + cols]) * wy) / denom;
                        residual = Math.max(residual, Math.abs(value - values[i]));
                        values[i] = value;
                    }
                if (residual < 1e-5) {
                    iterations++;
                    break;
                }
            }
            ratio = inside.reduce((n, i) => n + (values[i] >= 0.5 ? 1 : 0), 0) / inside.length;
        }
        const result = Object.freeze({
            ratio,
            samples: inside.length,
            boundarySamples: boundary.length,
            iterations,
            residual,
            estimated: true
        });
        this.immersions++;
        saved.set(group, {signature, result});
        return result;
    }
    inspect() {
        return {
            gridBuilds: this.gridBuilds,
            geometryBuilds: this.geometryBuilds,
            samples: this.samples,
            neighborVisits: this.visits,
            immersions: this.immersions
        };
    }
    clear() {
        this.groups = new WeakMap();
        this.geometry = new WeakMap();
        this.results = new WeakMap();
    }
}
