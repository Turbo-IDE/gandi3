import type {Point} from './types';

/**
 * 物体本地坐标 ↔ 舞台坐标。纯函数，没有副作用，谁都能调。
 *
 * 和引擎运行时（gandi-engine/packages/fx-core/src/host.js 的 localOnStage）是**同一个公式**
 * —— 三个扩展在舞台叠加层上画灯圈、碰撞体，宿主在舞台上点选，运行时把灯挂到角色身上，
 * 用的都得是这一套，差一点就是「编辑器里在这儿、跑起来在那儿」。改这里必须同步改
 * host.js，探针 stage-math.mjs 拿 200 组随机输入对两边。
 *
 * 约定：
 * - 本地坐标 y 向下（造型编辑器 / 装配画布的习惯），舞台 y 向上；
 * - size 是百分比，100 = 原大；
 * - direction 是 Scratch 的朝向，90 朝右，顺时针增大；
 * - rotationStyle：'all around' 按 direction 旋转；'left-right' 不转，direction < 0 时
 *   左右翻（x 取反）；'don't rotate' 既不转也不翻。
 * - 字段缺省按 Scratch 的默认：x/y 0、direction 90、size 100、rotationStyle 视作不转不翻。
 */

export interface StageTarget {
    x?: number;
    y?: number;
    direction?: number;
    size?: number;
    /** 非等比缩放 [宽%, 高%]。给了就按它，两个方向各缩各的；没给退回 size。 */
    size2d?: readonly number[];
    rotationStyle?: string;
}

/**
 * 两个方向各自的缩放。
 *
 * 角色可以被非等比拉伸（size2d，比如 200% 宽 50% 高），渲染器就是按 [宽, 高] 两个
 * 数各缩各的；只读 size 的话，挂件和碰撞体在拉伸过的角色上会跑偏。
 */
const scaleOf = (target: StageTarget | null | undefined): [number, number] => {
    const two = target?.size2d;
    if (Array.isArray(two) && two.length === 2 && Number.isFinite(two[0]) && Number.isFinite(two[1]) && (two[0] || two[1])) {
        return [two[0] / 100, two[1] / 100];
    }
    const one = (target?.size ?? 100) / 100;
    return [one, one];
};

const params = (target: StageTarget | null | undefined): {
    tx: number; ty: number; sx: number; sy: number; rad: number; rotate: boolean; flip: number;
} => {
    const direction = target?.direction ?? 90;
    const [sx, sy] = scaleOf(target);
    return {
        tx: target?.x ?? 0,
        ty: target?.y ?? 0,
        sx,
        sy,
        rad: ((90 - direction) * Math.PI) / 180,
        rotate: target?.rotationStyle === 'all around',
        flip: target?.rotationStyle === 'left-right' && direction < 0 ? -1 : 1
    };
};

/** 物体本地坐标的一点在舞台上的位置。 */
export const localOnStage = (target: StageTarget | null | undefined, p: Point): Point => {
    const {tx, ty, sx, sy, rad, rotate, flip} = params(target);
    const x = p.x * sx;
    const y = -p.y * sy;
    if (!rotate) {
        return {x: tx + x * flip, y: ty + y};
    }
    return {
        x: tx + x * Math.cos(rad) - y * Math.sin(rad),
        y: ty + x * Math.sin(rad) + y * Math.cos(rad)
    };
};

/**
 * 舞台上的一点换算回物体本地坐标：localOnStage 的逆。
 *
 * 某一个方向缩到 0 时那一轴没有逆（整个物体压成一条线），给 0。
 */
export const stageToLocal = (target: StageTarget | null | undefined, p: Point): Point => {
    const {tx, ty, sx, sy, rad, rotate, flip} = params(target);
    if (!sx || !sy) {
        return {x: 0, y: 0};
    }
    const dx = p.x - tx;
    const dy = p.y - ty;
    if (!rotate) {
        // flip 是 ±1，自己就是自己的逆。
        return {x: (dx * flip) / sx, y: -dy / sy};
    }
    // 先把旋转转回去，再各按各的轴还原缩放
    const x = dx * Math.cos(rad) + dy * Math.sin(rad);
    const y = -dx * Math.sin(rad) + dy * Math.cos(rad);
    return {x: x / sx, y: -y / sy};
};
