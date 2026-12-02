import {projectPoint} from './point-collision.js';
import {MAX_NEIGHBORS} from './point-pool.js';

// Resolve an inconsistent birth arrangement before its displacement becomes
// velocity. The following normal step still supplies pressure and buoyancy.
export class InitialDensity {
    constructor(system) {
        this.system = system;
        this.pending = new Set();
        this.lastMs = 0;
        this.lastVisits = 0;
        this.targets = new Float64Array(system.pool.maximum);
    }
    mark(group, all = false) {
        if (group.config.mode !== 'fluid' || group.config.initialDensityMode !== 'relax') return;
        if (all) {
            const p = this.system.pool;
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                if (p.group[i] === group.index) p.initialDensityPending[i] = 1;
            }
        }
        this.pending.add(group.index);
        group.initialDensityStatus = {state: 'pending', iterations: 0, compression: 0, error: ''};
    }
    remove(group) {
        this.pending.delete(group.index);
        const p = this.system.pool;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.group[i] === group.index) p.initialDensityPending[i] = 0;
        }
        group.initialDensityStatus = {state: 'ready', iterations: 0, compression: 0, error: ''};
    }
    clear() {
        this.pending.clear();
    }
    inspect() {
        return {
            pending: this.pending.size,
            simulationMs: this.lastMs,
            neighborVisits: this.lastVisits,
            groups: [...this.system.groups.values()]
                .filter(g => g.config.mode === 'fluid')
                .map(g => ({
                    id: g.id,
                    ...(g.initialDensityStatus || {state: 'ready', iterations: 0, compression: 0, error: ''})
                }))
        };
    }
    seedCoincident(indices) {
        const s = this.system,
            p = s.pool,
            buckets = new Map();
        for (const i of indices) {
            const key = p.group[i] + ':' + p.x[i] + ',' + p.y[i];
            let bucket = buckets.get(key);
            if (!bucket) buckets.set(key, (bucket = []));
            bucket.push(i);
        }
        for (const bucket of buckets.values()) {
            if (bucket.length < 2) continue;
            const group = s.byIndex.get(p.group[bucket[0]]),
                epsilon = Math.min(group.config.spacing * 0.001, group.config.radius * 0.01),
                offsets = [];
            let sumX = 0,
                sumY = 0,
                mass = 0;
            for (let n = 0; n < bucket.length; n++) {
                const a = n * 2.399963229728653,
                    r = epsilon * Math.sqrt(n + 1),
                    x = Math.cos(a) * r,
                    y = Math.sin(a) * r,
                    m = p.mass[bucket[n]];
                offsets.push([x, y]);
                sumX += m * x;
                sumY += m * y;
                mass += m;
            }
            for (let n = 0; n < bucket.length; n++) {
                const i = bucket[n];
                p.x[i] += offsets[n][0] - sumX / mass;
                p.y[i] += offsets[n][1] - sumY / mass;
            }
        }
    }
    /** 已建好邻居表时，各组最大的压缩比例。 */
    measure(selected) {
        const s = this.system,
            p = s.pool,
            {count, list} = s.neighborTable,
            result = new Map([...selected].map(index => [index, 0]));
        let work = 0;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n],
                g = s.groupAt[p.group[i]];
            if (!p.active[i] || !selected.has(g.index)) continue;
            let rho = 0;
            const base = i * MAX_NEIGHBORS;
            for (let k = base; k < base + count[i]; k++) {
                const j = list[k],
                    x = p.x[i] - p.x[j],
                    y = p.y[i] - p.y[j];
                rho += p.mass[j] * s.kernel(x * x + y * y, g.h);
            }
            work += count[i];
            p.density[i] = rho;
            result.set(g.index, Math.max(result.get(g.index), rho / this.targets[i] - 1));
        }
        this.work += work * 3; // 同一张邻居表：密度迭代走两遍，测量走一遍
        return result;
    }
    /**
     * 新出生的液体点先挪到不被压缩的位置，再开始正常模拟（否则出生时的挤压会变成速度，
     * 整团水炸开）。算不完（超预算、迭代上限内没收敛）就停在当前最好的位置：剩下的一点
     * 压缩交给正常的压力求解慢慢释放，不报错、不停世界。
     */
    prepare(dt) {
        if (!this.pending.size) return;
        const s = this.system,
            p = s.pool,
            selected = new Set(),
            indices = [],
            stillPending = new Set();
        let cell = 1;
        for (const g of s.groups.values()) cell = Math.max(cell, g.h);
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n],
                g = s.groupAt[p.group[i]];
            if (p.initialDensityPending[i]) {
                stillPending.add(g.index);
                if (
                    p.active[i] &&
                    g.config.enabled &&
                    g.config.mode === 'fluid' &&
                    g.config.initialDensityMode === 'relax'
                )
                    selected.add(g.index);
            }
        }
        for (const index of this.pending)
            if (!stillPending.has(index)) {
                this.pending.delete(index);
                const g = s.byIndex.get(index);
                if (g) g.initialDensityStatus = {state: 'ready', iterations: 0, compression: 0, error: ''};
            }
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.active[i] && selected.has(p.group[i])) indices.push(i);
        }
        if (!indices.length) return;
        const activeGroups = new Set(indices.map(i => p.group[i]));
        for (const g of selected) if (!activeGroups.has(g)) selected.delete(g);
        const start = performance.now(),
            remaining = new Set(selected),
            iterations = new Map([...selected].map(i => [i, 0])),
            budget = s.world.config.initialDensityBudget,
            finish = (index, state, compression, note = '') => {
                s.byIndex.get(index).initialDensityStatus = {
                    state,
                    iterations: iterations.get(index),
                    compression,
                    error: note
                };
                remaining.delete(index);
            };
        let measured = null;
        this.work = 0;
        try {
            s.grid.build(p, cell);
            // Existing fluid may already carry mechanical compression. Only
            // the density introduced by new points belongs to birth packing.
            const unusable = new Set();
            for (const i of indices) {
                const g = s.groupAt[p.group[i]];
                let previous = 0;
                if (!p.initialDensityPending[i])
                    s.neighbors(i, j => {
                        if (p.initialDensityPending[j]) return;
                        const x = p.x[i] - p.x[j],
                            y = p.y[i] - p.y[j];
                        previous += p.mass[j] * s.kernel(x * x + y * y, g.h);
                    });
                this.targets[i] = Math.max(g.config.density, previous);
                if (p.mass[i] * g.kernelFactor > this.targets[i] * (1 + g.config.initialDensityTolerance))
                    unusable.add(g.index);
            }
            // 参考密度比单个点自己的核密度还小：这组怎么排都「压缩」，跳过整理，直接按压力模拟
            for (const index of unusable) {
                const g = s.byIndex.get(index);
                finish(index, 'ready', 0, `液体“${g.config.name}”参考密度低于单点核密度，已跳过出生整理`);
            }
            this.work += s.grid.visits;
            this.seedCoincident(indices);
            while (remaining.size) {
                if (this.work > budget) {
                    for (const index of [...remaining]) finish(index, 'ready', measured?.get(index) || 0, '');
                    break;
                }
                for (const i of indices)
                    if (remaining.has(p.group[i])) {
                        p.px[i] = p.x[i];
                        p.py[i] = p.y[i];
                    }
                s.densityPass(dt, remaining, this.targets);
                for (const i of indices)
                    if (remaining.has(p.group[i])) {
                        const g = s.groupAt[p.group[i]];
                        projectPoint(s.world, p, i, {...g.collision, bidirectional: false}, dt);
                    }
                s.buildNeighbors(cell, remaining);
                measured = this.measure(remaining);
                for (const index of [...remaining]) {
                    const g = s.byIndex.get(index),
                        count = iterations.get(index) + 1,
                        compression = measured.get(index);
                    iterations.set(index, count);
                    if (compression <= g.config.initialDensityTolerance || count >= g.config.initialDensityIterations)
                        finish(index, 'ready', compression);
                }
            }
            for (const i of indices) {
                p.px[i] = p.x[i];
                p.py[i] = p.y[i];
                p.initialDensityPending[i] = 0;
            }
            const waiting = new Set();
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                if (p.initialDensityPending[i]) waiting.add(p.group[i]);
            }
            for (const index of selected) {
                if (waiting.has(index)) s.byIndex.get(index).initialDensityStatus.state = 'pending';
                else this.pending.delete(index);
            }
            s.positionRevision++;
            s.revision++;
        } finally {
            this.lastVisits = this.work;
            this.lastMs = performance.now() - start;
        }
    }
}
