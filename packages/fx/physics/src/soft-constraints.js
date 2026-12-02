import {UNIT_SCALE} from './config.js';
import {pointInverseMass} from './point-pool.js';
import {bodyInverseInertia, pushBody, flushBodyPushes} from './point-collision.js';

const wrap = x => Math.atan2(Math.sin(x), Math.cos(x));
export function solveStretch(p, a, b, c, dt) {
    const dx = p.x[a] - p.x[b],
        dy = p.y[a] - p.y[b],
        length = Math.hypot(dx, dy),
        nx = length > 1e-9 ? dx / length : c.nx,
        ny = length > 1e-9 ? dy / length : c.ny;
    const wa = pointInverseMass(p, a),
        wb = pointInverseMass(p, b),
        alpha = c.compliance / (dt * dt),
        denom = wa + wb + alpha;
    if (denom <= 0) return;
    const change = (-(length - c.rest) - alpha * c.lambda) / denom;
    c.lambda += change;
    p.x[a] += wa * nx * change;
    p.y[a] += wa * ny * change;
    p.x[b] -= wb * nx * change;
    p.y[b] -= wb * ny * change;
}
export function solveArea(p, a, b, c, area, dt) {
    const ax = (p.y[b] - p.y[c]) / 2,
        ay = (p.x[c] - p.x[b]) / 2,
        bx = (p.y[c] - p.y[a]) / 2,
        by = (p.x[a] - p.x[c]) / 2,
        cx = (p.y[a] - p.y[b]) / 2,
        cy = (p.x[b] - p.x[a]) / 2;
    const value = ((p.x[b] - p.x[a]) * (p.y[c] - p.y[a]) - (p.y[b] - p.y[a]) * (p.x[c] - p.x[a])) / 2;
    const wa = pointInverseMass(p, a),
        wb = pointInverseMass(p, b),
        wc = pointInverseMass(p, c),
        alpha = area.compliance / (dt * dt),
        denom = wa * (ax * ax + ay * ay) + wb * (bx * bx + by * by) + wc * (cx * cx + cy * cy) + alpha;
    if (denom < 1e-20) return;
    const change = (-(value - area.rest) - alpha * area.lambda) / denom;
    area.lambda += change;
    p.x[a] += wa * ax * change;
    p.y[a] += wa * ay * change;
    p.x[b] += wb * bx * change;
    p.y[b] += wb * by * change;
    p.x[c] += wc * cx * change;
    p.y[c] += wc * cy * change;
}
export function solveBend(p, a, b, c, bend, dt) {
    const ux = p.x[a] - p.x[b],
        uy = p.y[a] - p.y[b],
        vx = p.x[c] - p.x[b],
        vy = p.y[c] - p.y[b],
        u2 = ux * ux + uy * uy,
        v2 = vx * vx + vy * vy;
    if (u2 < 1e-16 || v2 < 1e-16) return;
    const ax = uy / u2,
        ay = -ux / u2,
        cx = -vy / v2,
        cy = vx / v2,
        bx = -ax - cx,
        by = -ay - cy;
    const wa = pointInverseMass(p, a),
        wb = pointInverseMass(p, b),
        wc = pointInverseMass(p, c),
        alpha = bend.compliance / (dt * dt),
        denom = wa * (ax * ax + ay * ay) + wb * (bx * bx + by * by) + wc * (cx * cx + cy * cy) + alpha;
    if (denom < 1e-20) return;
    const error = wrap(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) - bend.rest),
        change = (-error - alpha * bend.lambda) / denom;
    bend.lambda += change;
    p.x[a] += wa * ax * change;
    p.y[a] += wa * ay * change;
    p.x[b] += wb * bx * change;
    p.y[b] += wb * by * change;
    p.x[c] += wc * cx * change;
    p.y[c] += wc * cy * change;
}
export {bodyInverseInertia as inverseBodyInertia} from './point-collision.js';

// 钉在刚体上的节点：双向时刚体被拉动的位移攒进 pushes，和液体点对刚体的推动一起在这轮迭代末写回
export function solveBodyPin(p, i, pin, dt, bidirectional, pushes = null) {
    const body = pin.record.native,
        anchor = body.getWorldPoint({
            x: pin.x / UNIT_SCALE,
            y: pin.y / UNIT_SCALE
        }),
        center = body.getWorldCenter(),
        rx = (anchor.x - center.x) * UNIT_SCALE,
        ry = (anchor.y - center.y) * UNIT_SCALE;
    const wp = pointInverseMass(p, i),
        dynamic = bidirectional && body.getType() === 'dynamic',
        wb = dynamic ? 1 / body.getMass() : 0,
        wi = dynamic ? bodyInverseInertia(body) : 0;
    const a = wp + wb + wi * ry * ry,
        b = -wi * rx * ry,
        d = wp + wb + wi * rx * rx,
        det = a * d - b * b;
    if (det < 1e-20) return;
    const x = p.x[i] - anchor.x * UNIT_SCALE,
        y = p.y[i] - anchor.y * UNIT_SCALE,
        lx = (-d * x + b * y) / det,
        ly = (b * x - a * y) / det;
    p.x[i] += wp * lx;
    p.y[i] += wp * ly;
    if (!dynamic) return;
    const own = pushes || new Map();
    pushBody(own, body, -wb * lx, -wb * ly, -wi * (rx * ly - ry * lx));
    if (!pushes) flushBodyPushes(own, dt);
}
