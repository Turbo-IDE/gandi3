// 流动的水：泰拉瑞亚那种。把一块区域切成格子，每格记有多少水（0 到 1，压得深可以略多于 1），
// 每一步水往下、往两边、压力大了往上流，所以它会顺着地形流、灌满坑、连通的两边水位拉平。
//
// 哪些格子挡水问的是物理世界：瓦片地图的实心瓦片、静止的物体都算，所以挖开地形水自己会流过去。
// 水量守恒（除了淌出区域边界的），停下来以后不再计算。
import {Vec2} from 'planck';
import {UNIT_SCALE} from './config.js';

export const FLOW_MAX_CELLS = 40000;
const MAX_MASS = 1;
const COMPRESS = 0.05; // 每深一格多压进去这么多：连通器两边水位能拉平靠的就是它
const MIN_MASS = 0.0005; // 比这少的水不算
const MIN_FLOW = 0.005;
const SPEED = 1; // 一步里一格最多流出多少
const SETTLED = 0.0006; // 这一步流动最多的一格少于它就算停了
const LEVEL_HELD = 0.95; // 下面那格有这么满，才算托得住上面的水
const LEVEL_RATE = 0.25;
const RESOLID_STEPS = 20; // 隔多少步看一眼地形变了没

// 这一格和下面那格加起来 total，下面那格该有多少
const stableBelow = total => {
    if (total <= MAX_MASS) return MAX_MASS;
    if (total < 2 * MAX_MASS + COMPRESS) return (MAX_MASS * MAX_MASS + total * COMPRESS) / (MAX_MASS + COMPRESS);
    return (total + COMPRESS) / 2;
};

export class FlowGrid {
    constructor(left, top, cols, rows, cell) {
        this.left = left;
        this.top = top;
        this.cols = cols;
        this.rows = rows;
        this.cell = cell;
        const n = cols * rows;
        this.mass = new Float32Array(n);
        this.next = new Float32Array(n);
        this.solid = new Uint8Array(n);
        this.settled = false;
        this.frame = 0;
        this.tick = 0;
        this.solidKey = '';
    }
    index(x, y) {
        const c = Math.floor((x - this.left) / this.cell),
            r = Math.floor((this.top - y) / this.cell);
        return c < 0 || r < 0 || c >= this.cols || r >= this.rows ? -1 : r * this.cols + c;
    }
    /** 往一块地方加水（负数是抽水）。返回实际加进去多少格的水。 */
    pour(x, y, amount, radius = 0) {
        const r = Math.max(0, Math.ceil(radius / this.cell));
        let added = 0;
        for (let dy = -r; dy <= r; dy++)
            for (let dx = -r; dx <= r; dx++) {
                if (dx * dx + dy * dy > r * r + 0.5) continue;
                const i = this.index(x + dx * this.cell, y + dy * this.cell);
                if (i < 0 || this.solid[i]) continue;
                const before = this.mass[i];
                this.mass[i] = Math.max(0, before + amount);
                added += this.mass[i] - before;
            }
        this.settled = false;
        this.frame++;
        return added;
    }
    total() {
        let sum = 0;
        for (let i = 0; i < this.mass.length; i++) sum += this.mass[i];
        return sum;
    }
    /** 问物理世界每格是不是实心。格子里有实心的东西就算，水流不进去。 */
    sampleSolid(world, ignore) {
        const {cols, rows, cell, left, top, solid, mass} = this,
            point = Vec2(0, 0);
        let changed = false;
        for (let r = 0; r < rows; r++)
            for (let c = 0; c < cols; c++) {
                const i = r * cols + c;
                point.x = (left + (c + 0.5) * cell) / UNIT_SCALE;
                point.y = (top - (r + 0.5) * cell) / UNIT_SCALE;
                let hit = 0;
                world.engine.queryAABB({lowerBound: point, upperBound: point, getCenter: () => point}, fixture => {
                    if (fixture.isSensor() || fixture.getBody().getType() !== 'static') return true;
                    if (ignore?.has(fixture.getBody())) return true;
                    if (world.bodies.get(fixture.getUserData()?.bodyId)?.config.oneWay) return true;
                    const shape = fixture.getShape();
                    if (shape.getType() === 'chain' || shape.getType() === 'edge') return true;
                    if (shape.testPoint(fixture.getBody().getTransform(), point)) {
                        hit = 1;
                        return false;
                    }
                    return true;
                });
                if (hit !== solid[i]) {
                    solid[i] = hit;
                    changed = true;
                }
                // 地形盖上来了：这格的水没地方待了，挤到上面去
                if (hit && mass[i] > 0) {
                    if (r > 0 && !solid[i - cols]) mass[i - cols] += mass[i];
                    mass[i] = 0;
                }
            }
        if (changed) {
            this.settled = false;
            this.frame++;
        }
        return changed;
    }
    /** 地形变没变：静止物体的数量和位置拼成一串比，不用每步把所有格子都问一遍。 */
    resolid(world) {
        if (++this.tick % RESOLID_STEPS && this.solidKey) return;
        let key = '';
        for (const record of world.bodies.values()) {
            if (record.config.type !== 'static') continue;
            const p = record.native.getPosition();
            key += `${record.id}:${p.x.toFixed(3)},${p.y.toFixed(3)},${record.fixtures.length};`;
        }
        if (key === this.solidKey) return;
        this.solidKey = key;
        this.sampleSolid(world);
    }
    /** 一步。三遍扫完写回：下、左右、上，顺序不能换，不然水会往上「爬」。 */
    step() {
        if (this.settled) return;
        const {cols, rows, mass, solid, next} = this;
        next.set(mass);
        let most = 0;
        const flowTo = (i, j, amount) => {
            next[i] -= amount;
            next[j] += amount;
            if (amount > most) most = amount;
        };
        for (let r = rows - 1; r >= 0; r--)
            for (let c = 0; c < cols; c++) {
                const i = r * cols + c;
                if (solid[i]) continue;
                let remaining = mass[i];
                if (remaining < MIN_MASS) continue;
                // 下
                if (r < rows - 1) {
                    const j = i + cols;
                    if (!solid[j]) {
                        let flow = stableBelow(remaining + mass[j]) - mass[j];
                        if (flow > MIN_FLOW) flow *= 0.5;
                        flow = Math.max(0, Math.min(flow, SPEED, remaining));
                        if (flow > 0) {
                            flowTo(i, j, flow);
                            remaining -= flow;
                        }
                    }
                } else if (remaining > 0) {
                    // 淌出区域底边
                    flowTo(i, i, 0);
                }
                if (remaining < MIN_MASS) continue;
                // 左右
                for (const [ok, j] of [
                    [c > 0, i - 1],
                    [c < cols - 1, i + 1]
                ]) {
                    if (!ok || solid[j] || remaining <= 0) continue;
                    // 左右两边各分差值的三分之一：再多两格之间就来回晃了
                    const flow = Math.max(0, Math.min((mass[i] - mass[j]) / 3, remaining));
                    if (flow > MIN_MASS * 0.2) {
                        flowTo(i, j, flow);
                        remaining -= flow;
                    }
                }
                if (remaining < MIN_MASS) continue;
                // 上：压得比该有的多才往上走
                if (r > 0) {
                    const j = i - cols;
                    if (!solid[j]) {
                        let flow = remaining - stableBelow(remaining + mass[j]);
                        if (flow > MIN_FLOW) flow *= 0.5;
                        flow = Math.max(0, Math.min(flow, SPEED, remaining));
                        if (flow > 0) flowTo(i, j, flow);
                    }
                }
            }
        for (let i = 0; i < next.length; i++) mass[i] = next[i] < MIN_MASS * 0.2 ? 0 : next[i];
        most = Math.max(most, this.level());
        this.frame++;
        if (most < SETTLED) this.settled = true;
    }
    /**
     * 同一行连着的、底下托得住的水往平均拉一点。只靠相邻格子互相分，水位差是扩散着抹平的，
     * 宽度翻倍时间翻四倍，一大片水要好几秒才平。水量不变，返回一格最多变了多少。
     */
    level() {
        const {cols, rows, mass, solid} = this;
        let most = 0;
        for (let r = rows - 1; r >= 0; r--) {
            const base = r * cols;
            let c = 0;
            while (c < cols) {
                const i = base + c,
                    held = r === rows - 1 ? false : solid[i + cols] || mass[i + cols] >= LEVEL_HELD;
                if (solid[i] || mass[i] < MIN_FLOW || !held) {
                    c++;
                    continue;
                }
                let end = c,
                    sum = 0;
                for (; end < cols; end++) {
                    const k = base + end;
                    if (solid[k] || mass[k] < MIN_FLOW || !(solid[k + cols] || mass[k + cols] >= LEVEL_HELD)) break;
                    sum += mass[k];
                }
                if (end - c > 2) {
                    const mean = sum / (end - c);
                    for (let k = base + c; k < base + end; k++) {
                        const change = (mean - mass[k]) * LEVEL_RATE;
                        mass[k] += change;
                        if (Math.abs(change) > most) most = Math.abs(change);
                    }
                }
                c = end;
            }
        }
        return most;
    }
    /** x, y 这个位置有水吗。格子不足一半的时候，按它在格子里的水位算。 */
    contains(x, y) {
        const i = this.index(x, y);
        if (i < 0 || this.solid[i] || this.mass[i] < MIN_FLOW) return false;
        const r = Math.floor((this.top - y) / this.cell),
            inCell = (this.top - r * this.cell - y) / this.cell; // 0 在格子顶，1 在格子底
        return 1 - inCell <= Math.min(1, this.mass[i]);
    }
    /** x 这一列从 y 往上第一个水面的高度；y 不在水里就是 y 往下最近的。 */
    surfaceAbove(x, y) {
        const c = Math.floor((x - this.left) / this.cell);
        if (c < 0 || c >= this.cols) return -Infinity;
        let r = Math.max(0, Math.min(this.rows - 1, Math.floor((this.top - y) / this.cell)));
        const at = k => k * this.cols + c;
        if (this.mass[at(r)] < MIN_FLOW || this.solid[at(r)]) {
            for (; r < this.rows; r++) if (!this.solid[at(r)] && this.mass[at(r)] >= MIN_FLOW) break;
            if (r >= this.rows) return -Infinity;
        }
        while (r > 0 && !this.solid[at(r - 1)] && this.mass[at(r - 1)] >= MIN_FLOW) r--;
        return this.top - (r + 1) * this.cell + Math.min(1, this.mass[at(r)]) * this.cell;
    }
    /** 包围盒有多大一部分泡在水里（在盒子里撒点数）。 */
    immersion(box) {
        const nx = 4,
            ny = 6;
        let inside = 0;
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++)
                if (
                    this.contains(
                        box.left + ((i + 0.5) / nx) * (box.right - box.left),
                        box.bottom + ((j + 0.5) / ny) * (box.top - box.bottom)
                    )
                )
                    inside++;
        return inside / (nx * ny);
    }
    /**
     * 给着色器的：r 是这格的水量（实心格子填周围的水，不然水贴着墙会缩回去半格，反正地形盖在上面），
     * g 是这格顶到水面有几格深。
     */
    pack(out) {
        const {cols, rows, mass, solid} = this;
        for (let c = 0; c < cols; c++) {
            let depth = 0;
            for (let r = 0; r < rows; r++) {
                const i = r * cols + c;
                let m = mass[i];
                if (solid[i]) {
                    m = Math.max(
                        c > 0 && !solid[i - 1] ? mass[i - 1] : 0,
                        c < cols - 1 && !solid[i + 1] ? mass[i + 1] : 0,
                        r > 0 && !solid[i - cols] ? mass[i - cols] : 0
                    );
                }
                if (m >= MIN_FLOW) depth += r === 0 || depth ? 1 : Math.min(1, m);
                else depth = 0;
                out[i * 2] = Math.min(1, m);
                out[i * 2 + 1] = depth;
            }
        }
    }
}
