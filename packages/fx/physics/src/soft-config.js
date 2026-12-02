import {copy} from './config.js';
import {ropeAppearance, ropeLighting} from './rope-config.js';

export const SOFT_LIMITS = {bodies: 128, nodes: 4096, constraints: 50000};
const finite = (value, label, min = -1e7, max = 1e7) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        throw Error('软体参数无效：' + label);
    return value;
};
const integer = (value, label, min, max) => {
    finite(value, label, min, max);
    if (!Number.isInteger(value)) throw Error('软体参数需要整数：' + label);
    return value;
};
export function normalizeSoftConfig(input = {}) {
    const v = input;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('软体配置必须是对象');
    const id = String(v.id || '');
    if (!id || id.length > 160) throw Error('软体需要有效 ID');
    const kind = v.kind ?? 'soft';
    if (!['soft', 'cloth', 'rope'].includes(kind)) throw Error('未知软体类型');
    const c = {id, name: String(v.name ?? id), kind};
    for (const [key, value, min, max] of [
        // 每个节点的质量。0.02 大约是间距 14 的网格按密度 1 算的一格，和刚体默认 1 千克同一量级；
        // 原来默认 1，一块七十多个节点的果冻有七十多千克，角色撞上去纹丝不动、自己被弹飞
        ['mass', 0.02, 1e-6, 1e6],
        ['radius', 2, 0.001, 2000],
        ['gravityScale', 1, -100, 100],
        ['damping', 0.2, 0, 100],
        ['stretchCompliance', 0, 0, 1e6],
        ['bendCompliance', 0.000001, 0, 1e6],
        ['areaCompliance', kind === 'soft' ? 0.001 : 0, 0, 1e6],
        ['friction', 0.3, 0, 10],
        ['restitution', 0, 0, 1],
        ['restitutionThreshold', 10, 0, 1e6],
        // 形状保持：每一步把整块网格往原来的形状拉回多少（0 不拉，1 立刻复原）。弹性软体靠它
        // 压扁了能弹回来；布料、绳子本来就该随便弯，默认 0
        ['shapeStiffness', kind === 'soft' ? 0.15 : 0, 0, 1]
    ])
        c[key] = finite(v[key] ?? value, key, min, max);
    c.iterations = integer(v.iterations ?? 8, 'iterations', 1, 16);
    c.layer = integer(v.layer ?? 1, 'layer', 1, 16);
    c.collidesWith = copy(v.collidesWith ?? 'all');
    if (
        c.collidesWith !== 'all' &&
        (!Array.isArray(c.collidesWith) || c.collidesWith.some(n => !Number.isInteger(n) || n < 1 || n > 16))
    )
        throw Error('软体碰撞图层无效');
    // 撞哪些物体：all 全部；dynamic 只撞会动的刚体（吊桥：两端钉住就够了，不撞岸和池底，
    // 也不去推站在上面的角色——角色靠脚下支撑站着）
    c.collideBodies = v.collideBodies ?? 'all';
    if (!['all', 'dynamic'].includes(c.collideBodies)) throw Error('软体碰撞对象无效');
    for (const [key, defaultValue] of [
        ['enabled', true],
        ['selfCollision', false],
        ['bidirectional', true],
        ['preserveArea', kind === 'soft'],
        ['inheritClones', true],
        ['tearEnabled', false]
    ]) {
        c[key] = v[key] ?? defaultValue;
        if (typeof c[key] !== 'boolean') throw Error('软体开关无效：' + key);
    }
    c.tearThreshold = finite(v.tearThreshold ?? 1.5, 'tearThreshold', 1.000001, 1e6);
    if (kind === 'rope') {
        c.appearance = ropeAppearance(v.appearance);
        c.lighting = ropeLighting(v.lighting);
    }
    if (c.name.length > 160) throw Error('软体名称过长');
    return c;
}

export function validateSoftMesh(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.nodes))
        throw Error('软体需要节点网格');
    const count = input.nodes.length;
    if (count < 2 || count > SOFT_LIMITS.nodes) throw Error('软体节点数量超出预算');
    const nodes = input.nodes.map((node, i) => {
        if (!node || typeof node !== 'object' || Array.isArray(node)) throw Error('软体节点必须为对象');
        const result = {x: finite(node.x, 'node.x'), y: finite(node.y, 'node.y')};
        for (const key of ['vx', 'vy']) result[key] = finite(node[key] ?? 0, key);
        for (const key of ['mass', 'radius'])
            if (node[key] !== undefined) result[key] = finite(node[key], key, 1e-6, key === 'radius' ? 2000 : 1e6);
        if (node.uv !== undefined) {
            if (!Array.isArray(node.uv) || node.uv.length !== 2) throw Error('软体 UV 无效');
            result.uv = node.uv.map(v => finite(v, 'uv'));
        }
        return result;
    });
    const index = value => integer(value, 'node index', 0, count - 1),
        edges = new Map(),
        triangles = [],
        bends = [],
        faces = new Set(),
        bendKeys = new Set();
    const edge = (a, b) => {
        index(a);
        index(b);
        const dx = nodes[a].x - nodes[b].x,
            dy = nodes[a].y - nodes[b].y;
        if (a === b || Math.hypot(dx, dy) < 1e-7) throw Error('软体连接不能为零长度');
        const pair = a < b ? [a, b] : [b, a];
        edges.set(pair.join(':'), pair);
    };
    const list = (key, width) => {
        const value = input[key] ?? [];
        if (
            !Array.isArray(value) ||
            value.length > SOFT_LIMITS.constraints ||
            value.some(v => !Array.isArray(v) || v.length !== width)
        )
            throw Error('软体拓扑无效：' + key);
        return value;
    };
    for (const [a, b] of list('edges', 2)) edge(a, b);
    for (const tri of list('triangles', 3)) {
        let [a, b, c] = tri.map(index);
        const key = [a, b, c].sort((a, b) => a - b).join(':');
        if (faces.has(key)) throw Error('软体三角形重复');
        faces.add(key);
        const area =
            ((nodes[b].x - nodes[a].x) * (nodes[c].y - nodes[a].y) -
                (nodes[b].y - nodes[a].y) * (nodes[c].x - nodes[a].x)) /
            2;
        if (Math.abs(area) < 1e-7) throw Error('软体三角形没有面积');
        if (area < 0) [b, c] = [c, b];
        triangles.push([a, b, c]);
        edge(a, b);
        edge(b, c);
        edge(c, a);
    }
    for (const bend of list('bends', 3)) {
        const [a, b, c] = bend.map(index);
        if (new Set(bend).size !== 3) throw Error('软体弯曲节点重复');
        edge(a, b);
        edge(b, c);
        const key = b + ':' + Math.min(a, c) + ':' + Math.max(a, c);
        if (bendKeys.has(key)) throw Error('软体弯曲约束重复');
        bendKeys.add(key);
        bends.push([a, b, c]);
    }
    if (
        (!edges.size && input.detached !== true) ||
        edges.size + triangles.length + bends.length > SOFT_LIMITS.constraints
    )
        throw Error('软体连接数量无效或超出预算');
    const incidence = new Map();
    for (const [a, b, c] of triangles)
        for (const [i, j] of [
            [a, b],
            [b, c],
            [c, a]
        ]) {
            const key = Math.min(i, j) + ':' + Math.max(i, j),
                n = (incidence.get(key) || 0) + 1;
            if (n > 2) throw Error('软体三角形边最多只能连接两张面');
            incidence.set(key, n);
        }
    const seams = [],
        seenSeams = new Set();
    for (const [a, b] of list('seams', 2)) {
        index(a);
        index(b);
        const key = Math.min(a, b) + ':' + Math.max(a, b);
        if (incidence.get(key) !== 2 || seenSeams.has(key)) throw Error('软体裂缝必须是未重复的内部边');
        seenSeams.add(key);
        seams.push(a < b ? [a, b] : [b, a]);
    }
    return {
        nodes,
        edges: [...edges.values()],
        triangles,
        bends,
        ...(seams.length ? {seams} : {}),
        ...(!edges.size ? {detached: true} : {})
    };
}

export function normalizeSoftPins(input, nodes, world) {
    if (!Array.isArray(input) || input.length > nodes.length) throw Error('软体固定节点数据无效');
    const used = new Set();
    return input.map(v => {
        if (!v || typeof v !== 'object') throw Error('软体固定节点无效');
        const node = integer(v.node, 'pin node', 0, nodes.length - 1);
        if (used.has(node)) throw Error('软体节点重复固定');
        used.add(node);
        const body = String(v.body ?? '@world');
        if (body !== '@world' && world && !world.bodies.has(body)) throw Error('软体固定对象不存在');
        if (body !== '@world' && (v.x === undefined || v.y === undefined)) throw Error('刚体固定点需要明确的局部坐标');
        return {node, body, x: finite(v.x ?? nodes[node].x, 'pin x'), y: finite(v.y ?? nodes[node].y, 'pin y')};
    });
}

export const softPointConfig = c => ({
    id: 'soft:' + c.id,
    name: c.name,
    mode: 'granular',
    maximum: SOFT_LIMITS.nodes,
    iterations: c.iterations,
    enabled: c.enabled,
    mass: c.mass,
    radius: c.radius,
    gravityScale: c.gravityScale,
    damping: c.damping,
    restitution: c.restitution,
    restitutionThreshold: c.restitutionThreshold,
    friction: c.friction,
    layer: c.layer,
    collidesWith: c.collidesWith,
    collideBodies: c.collideBodies,
    bidirectional: c.bidirectional,
    selfCollision: true,
    collisionScope: 'layers'
});

// sag：中间往下垂多少（舞台单位）。节点沿抛物线排，静止长度就是这段弧长，两端钉住后正好垂成这样
export function ropeMesh({x1 = 0, y1 = 0, x2 = 100, y2 = 0, segments = 16, sag = 0} = {}) {
    for (const v of [x1, y1, x2, y2, sag]) finite(v, 'rope endpoint');
    integer(segments, 'rope segments', 1, SOFT_LIMITS.nodes - 1);
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) throw Error('绳索端点不能重合');
    return {
        nodes: Array.from({length: segments + 1}, (_, i) => ({
            x: x1 + ((x2 - x1) * i) / segments,
            y: y1 + ((y2 - y1) * i) / segments - sag * 4 * (i / segments) * (1 - i / segments),
            uv: [i / segments, 0.5]
        })),
        edges: Array.from({length: segments}, (_, i) => [i, i + 1]),
        bends: Array.from({length: segments - 1}, (_, i) => [i, i + 1, i + 2]),
        triangles: []
    };
}

export function gridMesh({x = 0, y = 0, width = 100, height = 100, columns = 8, rows = 8} = {}) {
    finite(x, 'grid x');
    finite(y, 'grid y');
    finite(width, 'grid width', 0.001);
    finite(height, 'grid height', 0.001);
    integer(columns, 'grid columns', 1, 128);
    integer(rows, 'grid rows', 1, 128);
    if ((columns + 1) * (rows + 1) > SOFT_LIMITS.nodes) throw Error('软体网格节点超出预算');
    const nodes = [],
        triangles = [],
        bends = [],
        at = (col, row) => row * (columns + 1) + col;
    for (let row = 0; row <= rows; row++)
        for (let col = 0; col <= columns; col++) {
            nodes.push({
                x: x - width / 2 + (width * col) / columns,
                y: y + height / 2 - (height * row) / rows,
                uv: [col / columns, row / rows]
            });
            if (col < columns && row < rows) {
                const a = at(col, row),
                    b = at(col + 1, row),
                    c = at(col, row + 1),
                    d = at(col + 1, row + 1);
                triangles.push(
                    ...((col + row) % 2
                        ? [
                              [a, c, b],
                              [b, c, d]
                          ]
                        : [
                              [a, c, d],
                              [a, d, b]
                          ])
                );
            }
            if (col < columns - 1) bends.push([at(col, row), at(col + 1, row), at(col + 2, row)]);
            if (row < rows - 1) bends.push([at(col, row), at(col, row + 1), at(col, row + 2)]);
        }
    return {nodes, triangles, bends};
}
