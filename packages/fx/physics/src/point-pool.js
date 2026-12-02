const FLOAT_FIELDS = [
    'x',
    'y',
    'px',
    'py',
    'vx',
    'vy',
    'mass',
    'radius',
    'age',
    'life',
    'lambda',
    'density',
    'dx',
    'dy',
    'startVX',
    'startVY',
    'grainDX',
    'grainDY'
];

// Dense active indices over stable slots. Generation numbers prevent a retired
// particle handle from referring to a later occupant of the same slot.
export class PhysicsPointPool {
    constructor(maximum) {
        this.maximum = maximum;
        this.count = 0;
        this.freeCount = maximum;
        this.alive = new Uint32Array(maximum);
        this.slot = new Int32Array(maximum).fill(-1);
        this.free = new Uint32Array(maximum);
        this.generation = new Uint32Array(maximum);
        this.group = new Int32Array(maximum).fill(-1);
        this.owner = new Array(maximum).fill(null);
        this.ownerIndex = new Int32Array(maximum).fill(-1);
        this.active = new Uint8Array(maximum);
        this.fixed = new Uint8Array(maximum);
        this.initialDensityPending = new Uint8Array(maximum);
        for (const k of FLOAT_FIELDS) this[k] = new Float64Array(maximum);
        for (let i = 0; i < maximum; i++) this.free[i] = maximum - i - 1;
    }
    add(group, v = {}) {
        if (!this.freeCount) throw Error('物理点数量超过预算');
        const i = this.free[--this.freeCount];
        this.generation[i]++;
        this.slot[i] = this.count;
        this.alive[this.count++] = i;
        this.group[i] = group;
        this.owner[i] = null;
        this.ownerIndex[i] = -1;
        this.active[i] = 1;
        this.fixed[i] = 0;
        this.initialDensityPending[i] = 0;
        this.x[i] = Number(v.x) || 0;
        this.y[i] = Number(v.y) || 0;
        this.vx[i] = Number(v.vx) || 0;
        this.vy[i] = Number(v.vy) || 0;
        this.age[i] = Number(v.age) || 0;
        this.life[i] = Number(v.life) || 0;
        this.mass[i] = v.mass ?? 1;
        this.radius[i] = v.radius ?? 3;
        this.px[i] = this.x[i];
        this.py[i] = this.y[i];
        this.lambda[i] = this.density[i] = this.dx[i] = this.dy[i] = 0;
        this.startVX[i] = this.startVY[i] = this.grainDX[i] = this.grainDY[i] = 0;
        return this.handle(i);
    }
    index(handle) {
        const text = String(handle),
            at = text.indexOf(':'),
            i = Number(text.slice(0, at)),
            g = Number(text.slice(at + 1));
        return at > 0 &&
            Number.isInteger(i) &&
            i >= 0 &&
            i < this.maximum &&
            this.slot[i] >= 0 &&
            this.generation[i] === g
            ? i
            : -1;
    }
    handle(i) {
        return `${i}:${this.generation[i]}`;
    }
    remove(handle) {
        const i = this.index(handle);
        if (i < 0) return false;
        return this.removeIndex(i);
    }
    removeIndex(i) {
        if (this.slot[i] < 0) return false;
        const at = this.slot[i],
            last = this.alive[--this.count];
        this.alive[at] = last;
        this.slot[last] = at;
        this.slot[i] = -1;
        this.group[i] = -1;
        this.owner[i] = null;
        this.ownerIndex[i] = -1;
        this.active[i] = 0;
        this.free[this.freeCount++] = i;
        return true;
    }
    clear() {
        while (this.count) this.removeIndex(this.alive[this.count - 1]);
    }
}

export const pointInverseMass = (pool, i) => (pool.fixed?.[i] ? 0 : 1 / pool.mass[i]);

const hashCell = (cx, cy) => Math.imul(cx, 0x9e3779b1) ^ Math.imul(cy, 0x85ebca77);

/*
 * 均匀网格上的空间哈希，计数排序建表：一次 build 只做两遍线性扫描，不分配对象、
 * 不拼字符串。每个点记下自己所在格的整数坐标，查询时按格坐标精确比对，哈希撞桶
 * 不会带进别的格的点，也不会把同一个点访问两次。
 *
 * `each` 的访问预算用完时停止并置 `exhausted`，不抛异常 —— 查不全只会让结果粗一点，
 * 抛出去会让整个世界停下。
 */
export class PointGrid {
    constructor(maximum) {
        this.capacity = maximum;
        this.cell = 1;
        this.inverse = 1;
        this.visits = 0;
        this.budget = 2000000;
        this.exhausted = false;
        this.cellX = new Int32Array(maximum);
        this.cellY = new Int32Array(maximum);
        this.items = new Int32Array(maximum);
        this.bucket = new Int32Array(maximum);
        this.size = 0;
        this.mask = 0;
        this.start = new Int32Array(1);
        this.indexed = 0;
    }
    build(pool, cell, group = null) {
        this.cell = Math.max(0.001, cell);
        this.inverse = 1 / this.cell;
        this.visits = 0;
        this.exhausted = false;
        const n = pool.count;
        let size = 64;
        while (size < n * 2) size <<= 1;
        if (size !== this.size) {
            this.size = size;
            this.mask = size - 1;
            this.start = new Int32Array(size + 1);
        } else this.start.fill(0);
        const {start, cellX, cellY, bucket, items, inverse, mask} = this,
            alive = pool.alive,
            px = pool.x,
            py = pool.y,
            groups = pool.group;
        let indexed = 0;
        for (let k = 0; k < n; k++) {
            const i = alive[k];
            bucket[k] = -1;
            if (group !== null && groups[i] !== group) continue;
            const cx = Math.floor(px[i] * inverse),
                cy = Math.floor(py[i] * inverse);
            // 飞到 NaN / 无穷远的点不进索引，不影响别的点
            if (!(cx > -1e9 && cx < 1e9 && cy > -1e9 && cy < 1e9)) continue;
            cellX[i] = cx;
            cellY[i] = cy;
            const h = hashCell(cx, cy) & mask;
            bucket[k] = h;
            start[h + 1]++;
            indexed++;
        }
        for (let h = 0; h < size; h++) start[h + 1] += start[h];
        const fill = this.fill || (this.fill = new Int32Array(0));
        if (fill.length < size) this.fill = new Int32Array(size);
        this.fill.set(start.subarray(0, size));
        for (let k = 0; k < n; k++) {
            const h = bucket[k];
            if (h >= 0) items[this.fill[h]++] = alive[k];
        }
        this.indexed = indexed;
    }
    /** 与以 (x, y) 为中心、边长 2·radius 的方框重叠的格里所有点（调用方自己按距离筛）。 */
    each(x, y, radius, callback) {
        const inverse = this.inverse,
            x0 = Math.floor((x - radius) * inverse),
            x1 = Math.floor((x + radius) * inverse),
            y0 = Math.floor((y - radius) * inverse),
            y1 = Math.floor((y + radius) * inverse);
        if (!(x0 > -1e9 && x1 < 1e9 && y0 > -1e9 && y1 < 1e9)) return;
        const {start, items, cellX, cellY, mask} = this;
        // 查询框比整个点云还大时，逐格扫描反而更慢：直接扫全部点
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.indexed) {
            for (let k = 0; k < this.indexed; k++) {
                const j = items[k],
                    cx = cellX[j],
                    cy = cellY[j];
                if (cx < x0 || cx > x1 || cy < y0 || cy > y1) continue;
                if (++this.visits > this.budget) {
                    this.exhausted = true;
                    return;
                }
                callback(j);
            }
            return;
        }
        for (let cy = y0; cy <= y1; cy++)
            for (let cx = x0; cx <= x1; cx++) {
                const h = hashCell(cx, cy) & mask;
                for (let k = start[h], end = start[h + 1]; k < end; k++) {
                    const j = items[k];
                    if (cellX[j] !== cx || cellY[j] !== cy) continue;
                    if (++this.visits > this.budget) {
                        this.exhausted = true;
                        return;
                    }
                    callback(j);
                }
            }
    }
    clear() {
        this.indexed = 0;
        this.start.fill(0);
    }
}

/*
 * 邻居表（CSR）：每个子步开始时对液体点按核半径找一次邻居，之后这一子步里的
 * 密度迭代、粘度都直接遍历这张表 —— 原来每轮迭代都要重建网格、每个点走闭包查 9 格。
 * 每个点最多记 MAX_NEIGHBORS 个，超出的丢掉并计数（极端挤压时只是算得粗一点）。
 */
export const MAX_NEIGHBORS = 64;
export class NeighborTable {
    constructor(maximum) {
        this.start = new Int32Array(maximum + 1);
        this.count = new Int32Array(maximum);
        this.list = new Int32Array(maximum * MAX_NEIGHBORS);
        this.truncated = 0;
    }
    /**
     * pool 里 group 相同、距离小于 radiusOf(i) 的点对。只给 want(i) 为真的点建表。
     * 同时收集跨组候选对（颗粒碰撞用），返回数量。
     */
    build(pool, grid, want, radiusOf) {
        const {count, list} = this,
            {start, items, cellX, cellY, mask, inverse} = grid,
            alive = pool.alive,
            x = pool.x,
            y = pool.y,
            group = pool.group,
            active = pool.active;
        this.truncated = 0;
        for (let n = 0; n < pool.count; n++) {
            const i = alive[n];
            count[i] = 0;
            if (!want(i)) continue;
            const r = radiusOf(i),
                r2 = r * r,
                xi = x[i],
                yi = y[i],
                gi = group[i],
                x0 = Math.floor((xi - r) * inverse),
                x1 = Math.floor((xi + r) * inverse),
                y0 = Math.floor((yi - r) * inverse),
                y1 = Math.floor((yi + r) * inverse),
                base = i * MAX_NEIGHBORS;
            let c = 0;
            for (let cy = y0; cy <= y1; cy++)
                for (let cx = x0; cx <= x1; cx++) {
                    const h = hashCell(cx, cy) & mask;
                    for (let k = start[h], end = start[h + 1]; k < end; k++) {
                        const j = items[k];
                        if (cellX[j] !== cx || cellY[j] !== cy || group[j] !== gi || !active[j]) continue;
                        const dx = xi - x[j],
                            dy = yi - y[j];
                        if (dx * dx + dy * dy >= r2) continue;
                        if (c < MAX_NEIGHBORS) list[base + c++] = j;
                        else this.truncated++;
                    }
                }
            count[i] = c;
        }
    }
}
