import {padBox, type Box, type Rect} from './geometry';

/** 低于一个地图像素的积木仍留一个位置标记，不改变内容边界或导航坐标。 */
export const rasterMarker = (rect: Rect, box: Box, scale: number, minimum: number): Rect => {
    const width = Math.max(minimum, rect.width * scale);
    const height = Math.max(minimum, rect.height * scale);
    return {
        left: ((rect.left - box.left) * scale) + ((rect.width * scale - width) / 2),
        top: ((rect.top - box.top) * scale) + ((rect.height * scale - height) / 2),
        width,
        height
    };
};

/** 栅格边缘给最小标记留位置，首尾脚本不能因为标记变粗被裁掉。 */
export const rasterBox = (content: Box, scale: number, minimum: number): Box =>
    padBox(content, minimum / scale);
