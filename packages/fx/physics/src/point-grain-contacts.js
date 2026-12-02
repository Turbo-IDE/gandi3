import {pointInverseMass} from './point-pool.js';

// Reused contact records: projection removes overlap, impulses change velocity.

// Circular points have translational mass only (no hidden angular inertia).
export class GrainContacts {
    constructor(maximum = 80000) {
        this.maximum = maximum;
        this.keys = new Map();
        this.items = [];
        this.count = 0;
        this.dropped = 0;
        this.maximumImpulse = 0;
    }
    reset() {
        this.keys.clear();
        this.count = 0;
        this.dropped = 0;
        this.maximumImpulse = 0;
    }
    record(p, i, j, nx, ny, a, b) {
        const key = i * p.maximum + j;
        let hit = this.keys.get(key);
        if (!hit) {
            // 接触表满了：这一对这一步不处理（位置投影已经把它们推开了），记个数，不抛异常
            if (this.count >= this.maximum) {
                this.dropped++;
                return null;
            }
            hit = this.items[this.count] || (this.items[this.count] = {});
            this.count++;
            Object.assign(hit, {i, j, normalImpulse: 0, tangentImpulse: 0});
            this.keys.set(key, hit);
        }
        const initial = (p.startVX[i] - p.startVX[j]) * nx + (p.startVY[i] - p.startVY[j]) * ny;
        Object.assign(hit, {
            nx,
            ny,
            wa: pointInverseMass(p, i),
            wb: pointInverseMass(p, j),
            friction: Math.sqrt(a.friction * b.friction),
            desired:
                initial < -Math.max(a.restitutionThreshold, b.restitutionThreshold)
                    ? -Math.max(a.restitution, b.restitution) * initial
                    : 0
        });
        return hit;
    }
    solve(p, iterations) {
        for (let iteration = 0; iteration < iterations; iteration++)
            for (let k = 0; k < this.count; k++) {
                const h = this.items[k],
                    {i, j, nx, ny, wa, wb} = h,
                    inverseMass = wa + wb;
                if (inverseMass <= 0) continue;
                let vx = p.vx[i] - p.vx[j],
                    vy = p.vy[i] - p.vy[j];
                const next = Math.max(0, h.normalImpulse + (h.desired - vx * nx - vy * ny) / inverseMass),
                    normal = next - h.normalImpulse;
                h.normalImpulse = next;
                p.vx[i] += normal * nx * wa;
                p.vy[i] += normal * ny * wa;
                p.vx[j] -= normal * nx * wb;
                p.vy[j] -= normal * ny * wb;
                vx = p.vx[i] - p.vx[j];
                vy = p.vy[i] - p.vy[j];
                const limit = h.friction * next;
                const tangent = Math.max(
                        -limit,
                        Math.min(limit, h.tangentImpulse - (-vx * ny + vy * nx) / inverseMass)
                    ),
                    change = tangent - h.tangentImpulse;
                h.tangentImpulse = tangent;
                p.vx[i] -= change * ny * wa;
                p.vy[i] += change * nx * wa;
                p.vx[j] += change * ny * wb;
                p.vy[j] -= change * nx * wb;
            }
        for (let k = 0; k < this.count; k++)
            this.maximumImpulse = Math.max(this.maximumImpulse, this.items[k].normalImpulse);
    }
    clear() {
        this.reset();
        this.items = [];
    }
}
