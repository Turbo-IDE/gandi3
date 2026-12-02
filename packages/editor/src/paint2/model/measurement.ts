import type {Doc, NodeId, SceneNode} from './doc';
import {drawnAs} from './doc';
import type {Cubic, Mat, Vec} from './geom';
import {
    IDENTITY, apply, applyVector, compose, cubicAt, cubicNearest, cubicSplit, distance
} from './geom';
import {segments} from './path';

export interface SegmentMeasurementOptions {
    /** 文档单位下的绝对误差目标；不是局部坐标或屏幕像素。 */
    tolerance?: number;
    /** 防止极端坐标或精度要求无限细分；未收敛时仍返回当前上下界。 */
    maxDepth?: number;
    maxSubdivisions?: number;
}

export interface SegmentMeasurement {
    start: Vec;
    end: Vec;
    chordDistance: number;
    arcLength: number;
    arcLengthLower: number;
    arcLengthUpper: number;
    /** 上下界中点的绝对误差上界，不含浮点舍入误差。 */
    errorBound: number;
    tolerance: number;
    converged: boolean;
}

export interface NearestMeasurementOptions extends SegmentMeasurementOptions {
    /** drawn 的段索引属于求值后的路径，不可拿来修改源锚点。 */
    geometry?: 'drawn' | 'source';
}

export interface MeasuredSegment extends SegmentMeasurement {
    id: NodeId;
    sub: number;
    index: number;
    t: number;
    at: Vec;
    /** 指针到曲线的近似距离，与两端之间的 chordDistance 不同。 */
    distance: number;
    geometry: 'drawn' | 'source';
}

const finitePoint = (p: Vec): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);
const finiteMatrix = (m: Mat): boolean =>
    [m.a, m.b, m.c, m.d, m.e, m.f].every(Number.isFinite);
const finiteCubic = (c: Cubic): boolean => [c.p0, c.c0, c.c1, c.p1].every(finitePoint);
const transformCubic = (c: Cubic, m: Mat): Cubic => ({
    p0: apply(m, c.p0), c0: apply(m, c.c0), c1: apply(m, c.c1), p1: apply(m, c.p1)
});

const limits = (options: SegmentMeasurementOptions) => {
    const tolerance = options.tolerance ?? 1e-4;
    const maxDepth = options.maxDepth ?? 32;
    const maxSubdivisions = options.maxSubdivisions ?? 65536;
    if (!Number.isFinite(tolerance) || tolerance <= 0 ||
        !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 48 ||
        !Number.isInteger(maxSubdivisions) || maxSubdivisions < 0 ||
        maxSubdivisions > 1048576) {
        throw new RangeError('Invalid measurement precision or subdivision limit');
    }
    return {tolerance, maxDepth, maxSubdivisions};
};

/**
 * 先变换全部控制点再量长度：非等比缩放、剪切不能用一个局部长度比例代替。
 * 每段的弦长 <= 真弧长 <= 控制多边形长度；二分并平分误差预算使总界收敛。
 * 返回上下界中点，预算耗尽时 converged=false；圆的三次曲线近似不等于解析圆弧。
 * 非有限输入或不可表示的长度抛 RangeError；完全退化为点的曲线长度为零。
 */
export const segmentMeasurement = (
    cubic: Cubic, matrix: Mat = IDENTITY, options: SegmentMeasurementOptions = {}
): SegmentMeasurement => {
    const {tolerance, maxDepth, maxSubdivisions} = limits(options);
    if (!finiteCubic(cubic) || !finiteMatrix(matrix)) {
        throw new RangeError('Measurement coordinates must be finite');
    }
    const world = transformCubic(cubic, matrix);
    if (!finiteCubic(world)) throw new RangeError('Measurement transform exceeds numeric range');
    const stack = [{cubic: world, depth: 0, budget: tolerance}];
    let lower = 0;
    let upper = 0;
    let subdivisions = 0;
    while (stack.length) {
        const item = stack.pop()!;
        const c = item.cubic;
        const chord = distance(c.p0, c.p1);
        const polygon = Math.max(chord,
            distance(c.p0, c.c0) + distance(c.c0, c.c1) + distance(c.c1, c.p1));
        if (!Number.isFinite(polygon)) throw new RangeError('Measurement length exceeds numeric range');
        if ((polygon - chord) / 2 <= item.budget || item.depth >= maxDepth ||
            subdivisions >= maxSubdivisions) {
            lower += chord;
            upper += polygon;
        } else {
            const [left, right] = cubicSplit(c, 0.5);
            const depth = item.depth + 1;
            const budget = item.budget / 2;
            stack.push({cubic: right, depth, budget}, {cubic: left, depth, budget});
            subdivisions++;
        }
    }
    if (!Number.isFinite(upper)) throw new RangeError('Measurement length exceeds numeric range');
    const errorBound = Math.max(0, (upper - lower) / 2);
    return {
        start: world.p0,
        end: world.p1,
        chordDistance: distance(world.p0, world.p1),
        arcLength: lower + errorBound,
        arcLengthLower: lower,
        arcLengthUpper: upper,
        errorBound,
        tolerance,
        converged: errorBound <= tolerance
    };
};

/**
 * 相邻三个源锚点在 at 处的无符号夹角（度，0..180），不是曲线切线角或反角。
 * 只变换两条方向向量，避免大平移抵消有效位；任意一边退化时没有角，返回 null。
 * 选择哪些相邻锚点由调用方决定；本函数不读写选择或文档状态。
 */
export const vertexAngle = (
    prev: Vec, at: Vec, next: Vec, matrix: Mat = IDENTITY
): number | null => {
    if (![prev, at, next].every(finitePoint) || !finiteMatrix(matrix)) {
        throw new RangeError('Measurement coordinates must be finite');
    }
    const u = applyVector(matrix, {x: prev.x - at.x, y: prev.y - at.y});
    const v = applyVector(matrix, {x: next.x - at.x, y: next.y - at.y});
    const a = Math.hypot(u.x, u.y);
    const b = Math.hypot(v.x, v.y);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
        throw new RangeError('Measurement direction exceeds numeric range');
    }
    if (a === 0 || b === 0) return null;
    const ux = u.x / a;
    const uy = u.y / a;
    const vx = v.x / b;
    const vy = v.y / b;
    return Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy) * 180 / Math.PI;
};

/**
 * 全文档最近的路径段，输入/输出均为文档坐标；等距时前景节点优先。
 * 递归累积矩阵与 matrixTo 等价，避免每条路径重扫整棵树。不可逆矩阵也能测量。
 * 隐藏/锁定节点及其后代不参与；不改变选择，不自动限制到当前选择或隔离范围。
 * 默认测 drawnAs 的求值轮廓（含圆角/轮廓化）；source 明确测原始锚点路径。
 * 沿用 cubicNearest 的采样近似；不判断遮挡、剪切、透明颜料或描边宽度。
 */
export const findNearestMeasuredSegment = (
    doc: Doc, point: Vec, maxDistance: number, options: NearestMeasurementOptions = {}
): MeasuredSegment | null => {
    limits(options);
    if (!finitePoint(point) || Number.isNaN(maxDistance) || maxDistance < 0) {
        throw new RangeError('Invalid measurement hit range');
    }
    const geometry = options.geometry ?? 'drawn';
    let best: {
        id: NodeId; sub: number; index: number; cubic: Cubic; t: number; distance: number;
    } | null = null;
    const visit = (nodes: SceneNode[], parent: Mat): void => {
        for (let n = nodes.length - 1; n >= 0; n--) {
            const node = nodes[n];
            if (node.hidden || node.locked || !finiteMatrix(node.transform)) continue;
            const matrix = compose(parent, node.transform);
            if (!finiteMatrix(matrix)) continue;
            if (node.kind === 'group') {
                visit(node.children, matrix);
            } else if (node.kind === 'path') {
                const path = geometry === 'source' ? node.path : drawnAs(node).path;
                for (let sub = 0; sub < path.subPaths.length; sub++) {
                    for (const {cubic, index} of segments(path.subPaths[sub])) {
                        const world = transformCubic(cubic, matrix);
                        if (!finiteCubic(world)) continue;
                        const near = cubicNearest(world, point);
                        if (near.distance <= maxDistance && (!best || near.distance < best.distance)) {
                            best = {id: node.id, sub, index, cubic: world, ...near};
                        }
                    }
                }
            }
        }
    };
    visit(doc.children, IDENTITY);
    // TypeScript 不跟踪递归闭包对 best 的赋值。
    const found = best as {
        id: NodeId; sub: number; index: number; cubic: Cubic; t: number; distance: number;
    } | null;
    if (!found) return null;
    return {
        ...segmentMeasurement(found.cubic, IDENTITY, options),
        id: found.id, sub: found.sub, index: found.index,
        t: found.t, at: cubicAt(found.cubic, found.t), distance: found.distance, geometry
    };
};
