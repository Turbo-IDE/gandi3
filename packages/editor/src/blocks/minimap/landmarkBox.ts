import {boxOf, type Box} from './geometry';

/** 异常扩展的坐标或尺寸不能把整张地图的边界和点击目标一起污染。 */
export const landmarkBox = (
    xy: {x: number; y: number} | null | undefined,
    width: number,
    height: number,
    rtl: boolean
): Box | null => {
    if (!xy || !Number.isFinite(xy.x) || !Number.isFinite(xy.y) ||
        !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return null;
    }
    const left = rtl ? xy.x - width : xy.x;
    const right = rtl ? xy.x : xy.x + width;
    const bottom = xy.y + height;
    if (!Number.isFinite(left) || !Number.isFinite(right) || !Number.isFinite(bottom)) {
        return null;
    }
    return boxOf({left, top: xy.y, width, height});
};
