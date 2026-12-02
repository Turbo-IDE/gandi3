// All roots on [0,1], including tangencies. Derivative roots partition the
// polynomial into monotone intervals, so this cannot skip a narrow crossing
// between samples. Degree is at most six; work is bounded independently of
// travel distance or radius. Inputs are translated/scaled before construction.
const evaluate = (p, t) => {
    let v = 0;
    for (let i = p.length - 1; i >= 0; i--) v = v * t + p[i];
    return v;
};
const multiply = (a, b) => {
    const out = new Array(a.length + b.length - 1).fill(0);
    for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) out[i + j] += a[i] * b[j];
    return out;
};
const add = (a, b, factor = 1) =>
    Array.from({length: Math.max(a.length, b.length)}, (_, i) => (a[i] || 0) + factor * (b[i] || 0));
const dot = (a, b) => [
    a[0] * b[0] + a[1] * b[1],
    a[0] * b[2] + a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[2] * b[2] + a[3] * b[3]
];
const circleRoots = (q, r) => {
    const speed = q[2] * q[2] + q[3] * q[3];
    if (!speed) return [];
    const mid = -(q[0] * q[2] + q[1] * q[3]) / speed,
        x = q[0] + q[2] * mid,
        y = q[1] + q[3] * mid,
        remaining = r * r - x * x - y * y;
    if (remaining < 0) return [];
    const dt = Math.sqrt(remaining / speed);
    return [mid - dt, mid + dt].filter(t => t >= 0 && t <= 1);
};
function roots(input, visit) {
    visit();
    const scale = Math.max(...input.map(Math.abs));
    if (!scale) return [];
    const p = input.map(v => v / scale);
    while (p.length > 1 && Math.abs(p.at(-1)) < 1e-15) p.pop();
    const degree = p.length - 1;
    if (!degree) return [];
    if (degree === 1) {
        const t = -p[0] / p[1];
        return t >= 0 && t <= 1 ? [t] : [];
    }
    if (degree === 2) {
        const [c, b, a] = p,
            disc = b * b - 4 * a * c;
        if (disc < 0) return [];
        const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(disc));
        return (q ? [q / a, c / q] : [-b / (2 * a)]).filter(t => t >= 0 && t <= 1).sort((a, b) => a - b);
    }
    const critical = roots(
            p.slice(1).map((v, i) => v * (i + 1)),
            visit
        ),
        points = [0, ...critical, 1],
        result = [];
    for (const t of points) if (Math.abs(evaluate(p, t)) < 1e-12) result.push(t);
    for (let i = 1; i < points.length; i++) {
        let low = points[i - 1],
            high = points[i],
            fl = evaluate(p, low),
            fh = evaluate(p, high);
        if (fl * fh >= 0) continue;
        for (let k = 0; k < 56; k++) {
            visit();
            const mid = (low + high) * 0.5,
                fm = evaluate(p, mid);
            if (fm === 0) {
                low = high = mid;
                break;
            }
            if (fl * fm <= 0) {
                high = mid;
                fh = fm;
            } else {
                low = mid;
                fl = fm;
            }
        }
        result.push((low + high) * 0.5);
    }
    return result.sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 1e-12);
}

// Point and both edge vertices move linearly within a solver substep. Radius
// follows the existing contact model: interpolate nodal radii at the segment
// projection. Endpoint caps are considered only in their projection region.
const noBudget = () => {};
export function sweepPointEdgeRadius(
    x0,
    y0,
    x1,
    y1,
    ax0,
    ay0,
    bx0,
    by0,
    ax1,
    ay1,
    bx1,
    by1,
    pointRadius,
    ar,
    br = ar,
    visit = noBudget
) {
    const rawQ = [x0 - ax0, y0 - ay0, x1 - ax1 - (x0 - ax0), y1 - ay1 - (y0 - ay0)],
        rawE = [bx0 - ax0, by0 - ay0, bx1 - ax1 - (bx0 - ax0), by1 - ay1 - (by0 - ay0)];
    visit();
    if (rawQ[2] === 0 && rawQ[3] === 0 && rawE[2] === 0 && rawE[3] === 0) return null;
    const scale = Math.max(...rawQ.map(Math.abs), ...rawE.map(Math.abs), pointRadius + ar, pointRadius + br, 1e-12),
        q = rawQ.map(v => v / scale),
        e = rawE.map(v => v / scale),
        ra = (pointRadius + ar) / scale,
        rb = (pointRadius + br) / scale,
        dr = rb - ra;
    if (ra < 0 || rb < 0 || !Number.isFinite(scale)) throw Error('连续碰撞几何无效');
    const contactAt = time => {
        visit();
        const ex = e[0] + e[2] * time,
            ey = e[1] + e[3] * time,
            qx = q[0] + q[2] * time,
            qy = q[1] + q[3] * time,
            length = ex * ex + ey * ey,
            projection = length ? (qx * ex + qy * ey) / length : 0,
            t = Math.max(0, Math.min(1, projection)),
            dx = qx - t * ex,
            dy = qy - t * ey,
            distance = Math.hypot(dx, dy),
            radius = ra + dr * t;
        // Polynomial cancellation can produce a near root outside the capsule.
        // Validate in geometric distance, with a radius-relative tolerance.
        const tolerance = Math.max(1e-13, Math.abs(radius) * 1e-8);
        if (distance > radius + tolerance || distance < 1e-14) return null;
        const nx = dx / distance,
            ny = dy / distance,
            ld = 2 * (ex * e[2] + ey * e[3]),
            dd = q[2] * ex + q[3] * ey + qx * e[2] + qy * e[3],
            td = projection > 0 && projection < 1 ? (dd - projection * ld) / length : 0;
        const separating = nx * (q[2] - t * e[2]) + ny * (q[3] - t * e[3]) - dr * td;
        if (separating > 1e-11 || (time === 0 && separating >= -1e-13)) return null;
        return {time, t, nx, ny};
    };
    const initial = contactAt(0);
    if (initial) return initial;
    const l = dot(e, e),
        d = dot(q, e),
        cross = [
            e[0] * q[1] - e[1] * q[0],
            e[0] * q[3] + e[2] * q[1] - e[1] * q[2] - e[3] * q[0],
            e[2] * q[3] - e[3] * q[2]
        ];
    const qb = q.map((v, i) => v - e[i]);

    let edgeRoots;
    if (e[2] === 0 && e[3] === 0) {
        const length = Math.hypot(e[0], e[1]);
        edgeRoots = [];
        if (length)
            for (const sign of [-1, 1]) {
                const offset = cross[0] / length + sign * (ra + (dr * d[0]) / l[0]),
                    rate = cross[1] / length + (sign * dr * d[1]) / l[0];
                if (rate) {
                    const t = -offset / rate;
                    if (t >= 0 && t <= 1) edgeRoots.push(t);
                }
            }
    } else {
        const numerator = add(
                l.map(v => v * ra),
                d,
                dr
            ),
            interior = dr
                ? add(multiply(multiply(cross, cross), l), multiply(numerator, numerator), -1)
                : add(multiply(cross, cross), l, -ra * ra);
        edgeRoots = roots(interior, visit);
    }
    const candidates = [...circleRoots(q, ra), ...circleRoots(qb, rb), ...edgeRoots].sort((a, b) => a - b);
    for (const time of candidates) {
        const hit = contactAt(time);
        if (hit) return hit;
    }
    return null;
}
