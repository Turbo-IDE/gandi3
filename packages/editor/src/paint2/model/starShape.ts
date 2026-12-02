import {apply, applyVector, compose} from './geom';
import type {Mat, Rect} from './geom';
import {starPath} from './path';
import type {PathData} from './path';

/** 半径是拉伸前的设计单位；frame 保留中心、椭圆比例及已经烘进路径的仿射变换。 */
export interface StarSpec {
    version: 1;
    points: number;
    innerRadius: number;
    outerRadius: number;
    frame: Mat;
}

export interface StarSpecPatch {
    points?: number;
    innerRadius?: number;
    outerRadius?: number;
}

export const DEFAULT_STAR_INNER_RATIO = 0.382;

const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);
const finiteMat = (value: unknown): value is Mat => record(value) &&
    finite(value.a) && finite(value.b) && finite(value.c) &&
    finite(value.d) && finite(value.e) && finite(value.f);
const validPoints = (value: unknown): value is number =>
    finite(value) && Number.isInteger(value) && value >= 3 && value <= 60;
const copyFrame = ({a, b, c, d, e, f}: Mat): Mat => ({a, b, c, d, e, f});

/** 只验证显式元数据，不从任意闭合多边形猜测星形。奇异 frame 允许零尺寸拖拽预览。 */
export const isStarSpec = (value: unknown): value is StarSpec => record(value) &&
    value.version === 1 && validPoints(value.points) &&
    finite(value.innerRadius) && finite(value.outerRadius) &&
    value.outerRadius > 0 && value.innerRadius >= 0 && value.innerRadius <= value.outerRadius &&
    finiteMat(value.frame);

const requireSpec = (value: unknown): StarSpec => {
    if (!isStarSpec(value)) throw new RangeError('Invalid StarSpec');
    return value;
};

/**
 * 使用拖拽外接椭圆而非实际顶点包围盒，保证沿用 starPath 的朝向和默认比例。
 * 零尺寸开始预览用 R=1、零 frame，下一次拖拽必须从新矩形重新创建 spec。
 * 负的宽高按反向拖拽归一化，不额外翻转星形。
 */
export const createStarSpec = (
    box: Rect, points = 5, innerRatio = DEFAULT_STAR_INNER_RATIO
): StarSpec => {
    if (!record(box) || !finite(box.x) || !finite(box.y) ||
        !finite(box.width) || !finite(box.height) || !validPoints(points) ||
        !finite(innerRatio) || innerRatio < 0 || innerRatio > 1) {
        throw new RangeError('Invalid star rectangle, points or inner ratio');
    }
    const rx = Math.abs(box.width) / 2;
    const ry = Math.abs(box.height) / 2;
    const outerRadius = Math.max(rx, ry) || 1;
    return requireSpec({
        version: 1,
        points,
        innerRadius: outerRadius * innerRatio,
        outerRadius,
        frame: {
            a: rx / outerRadius, b: 0, c: 0, d: ry / outerRadius,
            e: box.x + (box.width / 2), f: box.y + (box.height / 2)
        }
    });
};

/**
 * 两个半径独立：未传入的绝对半径不变，不做隐式比例锁定，也不移动中心或重置 frame。
 * 越界输入抛 RangeError 而不是连带修改另一个半径；UI 应设置边界或在提交前显式钳制。
 * undefined 表示不修改。返回独立的 spec/frame，适合不可变文档和撤销快照。
 */
export const updateStarSpec = (spec: StarSpec, patch: StarSpecPatch): StarSpec => {
    requireSpec(spec);
    if (!record(patch)) throw new RangeError('Invalid StarSpec patch');
    return requireSpec({
        version: 1,
        points: patch.points === undefined ? spec.points : patch.points,
        innerRadius: patch.innerRadius === undefined ? spec.innerRadius : patch.innerRadius,
        outerRadius: patch.outerRadius === undefined ? spec.outerRadius : patch.outerRadius,
        frame: copyFrame(spec.frame)
    });
};

/**
 * 元数据和 path 必须在同一次文档提交中更新；渲染、命中和导出仍读取正常的 path。
 * 导入时还需将再生路径与保存的几何比较，合法但过期的元数据不能覆盖外部编辑结果。
 */
export const starGeometry = (spec: StarSpec): PathData => {
    requireSpec(spec);
    const path = starPath(
        0, 0, spec.outerRadius, spec.outerRadius, spec.points,
        spec.innerRadius / spec.outerRadius
    );
    return {
        subPaths: path.subPaths.map(sub => ({
            ...sub,
            anchors: sub.anchors.map(here => {
                const at = apply(spec.frame, here.at);
                const inHandle = applyVector(spec.frame, here.in);
                const outHandle = applyVector(spec.frame, here.out);
                // 有限输入相乘也可能溢出，不能让 Infinity 进入路径和包围盒。
                if (![at.x, at.y, inHandle.x, inHandle.y, outHandle.x, outHandle.y].every(finite)) {
                    throw new RangeError('Star geometry exceeds finite coordinates');
                }
                return {...here, at, in: inHandle, out: outHandle};
            })
        }))
    };
};

/**
 * 仅用于真正烘进局部路径点的变换：新 frame = local * 原 frame。
 * 只改 node.transform 的平移、旋转、组变换不能再调用此函数，否则会变换两次。
 * 节点/钢笔编辑、布尔、橡皮、简化、扭曲、轮廓化、补间等非参数化改形必须清掉星形
 * 元数据；填充、描边、效果及非破坏式圆角可保留。不能从改过的多边形重新推断参数。
 */
/** Reject metadata after manual geometry edits, without inferring a star. */
export const starMatchesPath = (spec: unknown, path: PathData): spec is StarSpec => {
    if (!isStarSpec(spec)) return false;
    try {
        const made = starGeometry(spec);
        const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-7;
        return made.subPaths.length === path.subPaths.length && made.subPaths.every((sub, s) => {
            const other = path.subPaths[s];
            return sub.closed === other.closed && sub.anchors.length === other.anchors.length &&
                sub.anchors.every((a, i) => ['at', 'in', 'out'].every(key => {
                    const k = key as 'at' | 'in' | 'out';
                    return near(a[k].x, other.anchors[i][k].x) && near(a[k].y, other.anchors[i][k].y);
                }));
        });
    } catch { return false; }
};

export const transformStarSpec = (spec: StarSpec, local: Mat): StarSpec => {
    requireSpec(spec);
    if (!finiteMat(local)) throw new RangeError('Invalid star frame transform');
    return requireSpec({
        version: 1,
        points: spec.points,
        innerRadius: spec.innerRadius,
        outerRadius: spec.outerRadius,
        frame: compose(local, spec.frame)
    });
};
