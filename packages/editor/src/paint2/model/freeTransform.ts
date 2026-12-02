import type {Mat, Rect, Vec} from './geom';
import type {Anchor, PathData} from './path';

/** 行优先的齐次矩阵；不要当作 Canvas 的六元仿射矩阵使用。 */
export type Homography = readonly [number, number, number, number, number, number,
    number, number, number];
export interface Projective { readonly matrix: Homography }
export interface ProjectPathOptions {
    /** 目标文档坐标的几何误差，不是屏幕像素。默认 0.25。 */
    tolerance?: number;
    /** 默认 20，硬上限 24；达到上限仍不能证明误差时返回 null。 */
    maxDepth?: number;
    /** 整条路径的输出线段/锚点预算，默认 16384，硬上限 65536。 */
    maxSegments?: number;
}

const EPS = 1e-12;
const finitePoint = (p: Vec): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);
const finiteMatrix = (h: Projective): boolean => h.matrix.length === 9 &&
    h.matrix.every(Number.isFinite) && h.matrix.some(n => n !== 0);
const asMatrix = (values: number[]): Homography | null => {
    if (!values.every(Number.isFinite)) return null;
    const scale = Math.max(...values.map(Math.abs));
    return scale > 0 ? values.map(n => n / scale) as unknown as Homography : null;
};

/** 轴经过 center，与文档 +X 轴夹 angleDegrees；Y 向下时正角为顺时针。 */
export const reflectionMatrix = (angleDegrees: number, center: Vec): Mat | null => {
    if (!Number.isFinite(angleDegrees) || !finitePoint(center)) return null;
    const angle = (angleDegrees % 180) * Math.PI / 90;
    const a = Math.cos(angle);
    const b = Math.sin(angle);
    const e = center.x - a * center.x - b * center.y;
    const f = center.y - b * center.x + a * center.y;
    return Number.isFinite(e) && Number.isFinite(f) ? {a, b, c: b, d: -a, e, f} : null;
};

/**
 * 四角依次对应源矩形 TL、TR、BR、BL。目标可反向绕行，但必须严格凸。
 * 拒绝交叉、共线、凹四边形及数值上接近塌缩/极点的映射，不静默夹紧角点。
 * 输入矩形宽高必须为正；极端坐标导致 IEEE-754 丢失尺寸或溢出也拒绝。
 */
export const makeProjective = (source: Rect, quad: readonly Vec[]): Projective | null => {
    const {x, y, width, height} = source;
    if (![x, y, width, height, x + width, y + height].every(Number.isFinite) ||
        width <= 0 || height <= 0 || x + width === x || y + height === y ||
        quad.length !== 4 || !quad.every(finitePoint)) return null;
    // 在目标局部尺度求解，避免绝对坐标大小决定凸性阈值。
    const origin = quad[0];
    const scale = Math.max(...quad.flatMap(p => [Math.abs(p.x - origin.x),
        Math.abs(p.y - origin.y)]));
    if (!Number.isFinite(scale) || scale === 0) return null;
    const q = quad.map(p => ({x: (p.x - origin.x) / scale, y: (p.y - origin.y) / scale}));
    let winding = 0;
    for (let i = 0; i < 4; i++) {
        const a = q[i]; const b = q[(i + 1) % 4]; const c = q[(i + 2) % 4];
        const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        if (Math.abs(cross) <= EPS || (winding && Math.sign(cross) !== winding)) return null;
        winding = Math.sign(cross);
    }
    const dx1 = q[1].x - q[2].x; const dx2 = q[3].x - q[2].x;
    const dy1 = q[1].y - q[2].y; const dy2 = q[3].y - q[2].y;
    const dx3 = q[0].x - q[1].x + q[2].x - q[3].x;
    const dy3 = q[0].y - q[1].y + q[2].y - q[3].y;
    const det = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(det) <= EPS) return null;
    const g = (dx3 * dy2 - dx2 * dy3) / det;
    const h = (dx1 * dy3 - dx3 * dy1) / det;
    const weights = [1, 1 + g, 1 + g + h, 1 + h];
    if (Math.min(...weights) <= EPS * Math.max(...weights.map(Math.abs))) return null;
    const a = scale * (q[1].x * (1 + g) - q[0].x) + origin.x * g;
    const b = scale * (q[3].x * (1 + h) - q[0].x) + origin.x * h;
    const d = scale * (q[1].y * (1 + g) - q[0].y) + origin.y * g;
    const e = scale * (q[3].y * (1 + h) - q[0].y) + origin.y * h;
    const matrix = asMatrix([a / width, b / height, origin.x - a * x / width - b * y / height,
        d / width, e / height, origin.y - d * x / width - e * y / height,
        g / width, h / height, 1 - g * x / width - h * y / height]);
    if (!matrix) return null;
    const result = {matrix};
    const corners = [{x, y}, {x: x + width, y}, {x: x + width, y: y + height},
        {x, y: y + height}];
    // 合成归一化矩阵时可能出现灾难性消减；不向 UI 交付失真的角点。
    for (let i = 0; i < 4; i++) {
        const p = projectPoint(result, corners[i]);
        const rounding = 64 * Number.EPSILON * Math.max(Math.abs(quad[i].x), Math.abs(quad[i].y));
        if (!p || Math.hypot(p.x - quad[i].x, p.y - quad[i].y) > scale * 1e-8 + rounding) return null;
    }
    return invertProjective(result) ? result : null;
};

type HPoint = readonly [number, number, number];
const homogeneous = (h: Projective, p: Vec): HPoint => {
    const m = h.matrix;
    return [m[0] * p.x + m[1] * p.y + m[2],
        m[3] * p.x + m[4] * p.y + m[5], m[6] * p.x + m[7] * p.y + m[8]];
};
const weightScale = (h: Projective, p: Vec): number =>
    Math.abs(h.matrix[6] * p.x) + Math.abs(h.matrix[7] * p.y) + Math.abs(h.matrix[8]);
const divide = (p: HPoint): Vec | null => {
    const result = {x: p[0] / p[2], y: p[1] / p[2]};
    return finitePoint(result) ? result : null;
};

/** 极点、近极点、非有限坐标返回 null；允许源矩形外的正常点。 */
export const projectPoint = (h: Projective, p: Vec): Vec | null => {
    if (!finiteMatrix(h) || !finitePoint(p)) return null;
    const hp = homogeneous(h, p);
    if (!hp.every(Number.isFinite) || Math.abs(hp[2]) <= EPS * weightScale(h, p)) return null;
    return divide(hp);
};

/** 逆变换仍使用 projectPoint；逆矩阵的极点检查不因求逆而省略。 */
export const invertProjective = (h: Projective): Projective | null => {
    if (!finiteMatrix(h)) return null;
    const [a, b, c, d, e, f, g, j, k] = h.matrix;
    const adj = [e * k - f * j, c * j - b * k, b * f - c * e,
        f * g - d * k, a * k - c * g, c * d - a * f,
        d * j - e * g, b * g - a * j, a * e - b * d];
    const det = a * adj[0] + b * adj[3] + c * adj[6];
    if (!Number.isFinite(det) || det === 0) return null;
    const matrix = asMatrix(adj);
    return matrix ? {matrix} : null;
};

const midpoint = (a: HPoint, b: HPoint): HPoint =>
    [a[0] / 2 + b[0] / 2, a[1] / 2 + b[1] / 2, a[2] / 2 + b[2] / 2];
const split = (p: readonly HPoint[]): [HPoint[], HPoint[]] => {
    const a = midpoint(p[0], p[1]); const b = midpoint(p[1], p[2]);
    const c = midpoint(p[2], p[3]); const d = midpoint(a, b); const e = midpoint(b, c);
    const f = midpoint(d, e);
    return [[p[0], a, d, f], [f, e, c, p[3]]];
};
const chordDistance = (p: Vec, a: Vec, b: Vec): number => {
    const dx = b.x - a.x; const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    const ux = dx / length; const uy = dy / length;
    const along = Math.max(0, Math.min(length, (p.x - a.x) * ux + (p.y - a.y) * uy));
    return Math.hypot(p.x - (a.x + along * ux), p.y - (a.y + along * uy));
};
const straightAnchor = (at: Vec): Anchor => ({at, in: {x: 0, y: 0}, out: {x: 0, y: 0}, join: 'sharp'});

/**
 * 输入和输出均为文档坐标。调用方先 roundCorners(path, node.cornerRadius)，再烘入
 * matrixTo；输出节点须清除 cornerRadius/star 等生成器元数据，并正确换回父坐标。
 * 本函数拒绝仍有非零锚点圆角的输入，但看不到节点继承的圆角；那是调用方的责任。
 *
 * 透视下三次 Bézier 是有理曲线，不能投影四个控制点后冒充普通三次曲线。这里在齐次
 * 空间 de Casteljau 二分。所有权重同号且远离零时，有理曲线在除权控制点的凸包中。
 * 四点到端点线段的最大距离是整段曲线到弦的上界；连续端点连接也给出反向 Hausdorff
 * 上界。因此每个通过检查的折线段在精确算术下误差 <= tolerance，而非采样猜测。
 * 实际为双精度，检查额外留 64 ulp 坐标量级余量，不承诺区间算术级的舍入证明。
 * 近极点、超预算、过小容差/极大坐标、无法证明安全的权重一律 null，不返回残缺路径。
 *
 * 曲线输出为折线（零手柄）；直边保持单一直边。误差只约束路径中心线，不约束描边、
 * 填充拓扑、渐变、文字或位图；描边投影/节点类型转换由上层决定。
 */
export const projectPath = (
    h: Projective, path: PathData, options: ProjectPathOptions = {}
): PathData | null => {
    const tolerance = options.tolerance ?? 0.25;
    const maxDepth = options.maxDepth ?? 20;
    const maxSegments = options.maxSegments ?? 16384;
    if (!finiteMatrix(h) || !Number.isFinite(tolerance) || tolerance <= 0 ||
        !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 24 ||
        !Number.isInteger(maxSegments) || maxSegments < 1 || maxSegments > 65536 ||
        path.subPaths.length > maxSegments) return null;
    let inputCount = 0;
    for (const sub of path.subPaths) {
        inputCount += sub.anchors.length;
        if (inputCount > maxSegments) return null;
        for (const a of sub.anchors) {
            if (!finitePoint(a.at) || !finitePoint(a.in) || !finitePoint(a.out) ||
                (a.cornerRadius !== undefined && a.cornerRadius !== 0)) return null;
        }
    }
    const result: PathData = {subPaths: []};
    let emitted = 0; let visited = 0;
    for (const sub of path.subPaths) {
        const output: Anchor[] = [];
        result.subPaths.push({anchors: output, closed: sub.closed});
        if (!sub.anchors.length) continue;
        const first = projectPoint(h, sub.anchors[0].at);
        if (!first || ++emitted > maxSegments) return null;
        output.push(straightAnchor(first));
        const count = sub.anchors.length;
        const edges = count > 1 ? count - 1 + (sub.closed ? 1 : 0) : 0;
        for (let i = 0; i < edges; i++) {
            const a = sub.anchors[i]; const b = sub.anchors[(i + 1) % count];
            const points = [a.at, {x: a.at.x + a.out.x, y: a.at.y + a.out.y},
                {x: b.at.x + b.in.x, y: b.at.y + b.in.y}, b.at];
            if (!points.every(finitePoint)) return null;
            const controls = points.map(p => homogeneous(h, p));
            if (!controls.every(p => p.every(Number.isFinite))) return null;
            const margin = EPS * Math.max(...points.map(p => weightScale(h, p)));
            if (!Number.isFinite(margin)) return null;
            const stack = [{controls, depth: 0}];
            while (stack.length) {
                if (++visited > maxSegments * 4 + 64) return null;
                const current = stack.pop()!;
                const ps = current.controls;
                const w0 = ps[0][2]; const w1 = ps[3][2];
                if (Math.abs(w0) <= margin || Math.abs(w1) <= margin ||
                    Math.sign(w0) !== Math.sign(w1)) return null;
                const safe = ps.every(p => Math.sign(p[2]) === Math.sign(w0) && Math.abs(p[2]) > margin);
                if (safe) {
                    const projected = ps.map(divide);
                    if (projected.some(p => !p)) return null;
                    const qs = projected as Vec[];
                    const error = Math.max(...qs.map(p => chordDistance(p, qs[0], qs[3])));
                    const rounding = 64 * Number.EPSILON * Math.max(...qs.flatMap(p => [Math.abs(p.x), Math.abs(p.y)]));
                    if (Number.isFinite(error) && error + rounding <= tolerance) {
                        if (++emitted > maxSegments) return null;
                        output.push(straightAnchor(qs[3]));
                        continue;
                    }
                }
                if (current.depth >= maxDepth) return null;
                const [left, right] = split(ps);
                stack.push({controls: right, depth: current.depth + 1},
                    {controls: left, depth: current.depth + 1});
            }
        }
        // 闭合边已经投影并检查过，PathData 用 closed 表示最终回到首点。
        if (sub.closed && count > 1) output.pop();
    }
    return result;
};
