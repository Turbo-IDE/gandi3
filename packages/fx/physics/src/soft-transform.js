export function softTargetPose(target) {
    const rendered = target._getRenderedDirectionAndScale?.(),
        scale = rendered?.scale || target._size2d || [target.size ?? 100, target.size ?? 100];
    return {
        x: target.x || 0,
        y: target.y || 0,
        direction: rendered?.direction ?? target.direction ?? 90,
        scaleX: scale[0] / 100,
        scaleY: scale[1] / 100
    };
}
export function poseMatrix(p) {
    if (
        !['x', 'y', 'direction', 'scaleX', 'scaleY'].every(k => Number.isFinite(p[k])) ||
        Math.abs(p.scaleX) < 1e-7 ||
        Math.abs(p.scaleY) < 1e-7
    )
        throw Error('软体变换需要有限坐标和非零缩放');
    const angle = ((90 - p.direction) * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle);
    return [c * p.scaleX, s * p.scaleX, -s * p.scaleY, c * p.scaleY, p.x, p.y];
}
export function inverseMatrix(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    return [
        m[3] / det,
        -m[1] / det,
        -m[2] / det,
        m[0] / det,
        (m[2] * m[5] - m[3] * m[4]) / det,
        (m[1] * m[4] - m[0] * m[5]) / det
    ];
}
export function multiply(a, b) {
    return [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5]
    ];
}
export const transformPoint = (m, p) => ({...p, x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5]});

// Teleport current positions AND previous positions, and transform velocity
// vectors without translation. No elapsed time or artificial impulse is added.
// Initial mesh/state stay independent of the running rest shape for reset/save.
export function transformSoft(system, record, from, to, localRest) {
    const next = poseMatrix(to),
        delta = multiply(next, inverseMatrix(poseMatrix(from))),
        p = system.points.pool;
    const rest = localRest.map(n => transformPoint(next, n));
    if (rest.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 1e7 || Math.abs(p.y) > 1e7))
        throw Error('软体静止形状超出坐标范围');
    const states = [];
    for (const i of record.indices) {
        const values = [];
        for (const [x, y, position] of [
            ['x', 'y', true],
            ['px', 'py', true],
            ['vx', 'vy', false],
            ['startVX', 'startVY', false],
            ['dx', 'dy', false],
            ['grainDX', 'grainDY', false]
        ]) {
            const xx = delta[0] * p[x][i] + delta[2] * p[y][i] + (position ? delta[4] : 0),
                yy = delta[1] * p[x][i] + delta[3] * p[y][i] + (position ? delta[5] : 0);
            if (!Number.isFinite(xx) || !Number.isFinite(yy) || Math.abs(xx) > 1e9 || Math.abs(yy) > 1e9)
                throw Error('软体变换超出坐标范围');
            values.push([x, y, xx, yy]);
        }
        states.push([i, values]);
    }
    const edges = record.edges.map(edge => {
        const dx = rest[edge.a].x - rest[edge.b].x,
            dy = rest[edge.a].y - rest[edge.b].y,
            length = Math.hypot(dx, dy);
        if (length < 1e-7) throw Error('软体缩放产生零长度连接');
        return {rest: length, nx: dx / length, ny: dy / length};
    });
    const areas = record.areas.map(c => {
        const a = rest[c.a],
            b = rest[c.b],
            d = rest[c.c],
            area = ((b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x)) / 2;
        if (Math.abs(area) < 1e-7) throw Error('软体缩放产生零面积');
        return area;
    });
    const bends = record.bends.map(c => {
        const a = rest[c.a],
            b = rest[c.b],
            d = rest[c.c],
            ux = a.x - b.x,
            uy = a.y - b.y,
            vx = d.x - b.x,
            vy = d.y - b.y;
        return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    });
    for (const [i, values] of states)
        for (const [x, y, xx, yy] of values) {
            p[x][i] = xx;
            p[y][i] = yy;
        }
    record.edges.forEach((c, n) => Object.assign(c, edges[n], {lambda: 0}));
    record.areas.forEach((c, n) => {
        c.rest = areas[n];
        c.lambda = 0;
    });
    record.bends.forEach((c, n) => {
        c.rest = bends[n];
        c.lambda = 0;
    });
    record.restNodes = rest;
    system.points.positionRevision++;
    system.points.revision++;
    system.revision++;
}

// Best-fitting rigid pose keeps reporters/attached effects on the deformed
// sprite. Texture center is not assumed to equal its physical center of mass.
export function fitSoftPose(system, record, localRest, pose, rotate = true) {
    const p = system.points.pool;
    let mass = 0,
        px = 0,
        py = 0,
        qx = 0,
        qy = 0;
    for (let n = 0; n < record.indices.length; n++) {
        const i = record.indices[n],
            m = p.mass[i],
            q = localRest[n];
        mass += m;
        px += m * p.x[i];
        py += m * p.y[i];
        qx += m * q.x * pose.scaleX;
        qy += m * q.y * pose.scaleY;
    }
    px /= mass;
    py /= mass;
    qx /= mass;
    qy /= mass;
    let cross = 0,
        dot = 0;
    for (let n = 0; n < record.indices.length; n++) {
        const i = record.indices[n],
            m = p.mass[i],
            q = localRest[n],
            ax = q.x * pose.scaleX - qx,
            ay = q.y * pose.scaleY - qy,
            bx = p.x[i] - px,
            by = p.y[i] - py;
        dot += m * (ax * bx + ay * by);
        cross += m * (ax * by - ay * bx);
    }
    const angle =
            rotate && Math.hypot(dot, cross) > 1e-9 ? Math.atan2(cross, dot) : ((90 - pose.direction) * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle);
    return {...pose, x: px - c * qx + s * qy, y: py - s * qx - c * qy, direction: 90 - (angle * 180) / Math.PI};
}
