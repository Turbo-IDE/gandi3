import {RasterNode} from '../model/doc';
import {PathData} from '../model/path';
import {simplifyPath} from '../model/pathFx';
import {ColourLayer, TraceOptions, traceColours, traceImageData} from '../model/trace';

/** 取一个位图节点的像素;取不到(跨源污染)返回 null。 */
const rasterImageData = (node: RasterNode): ImageData | null => {
    const {width, height, image} = node;
    if (!width || !height) {
        return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    ctx.drawImage(image as CanvasImageSource, 0, 0, width, height);
    try {
        return ctx.getImageData(0, 0, width, height);
    } catch {
        return null;
    }
};

/** 多色描摹:把位图分成 count 种色,每种一层路径(已按面积大在下排好)。 */
export const traceRasterColours = (
    node: RasterNode, count: number, smooth: boolean
): ColourLayer[] | null => {
    const data = rasterImageData(node);
    if (!data) {
        return null;
    }
    const layers = traceColours(data, count);
    return smooth
        ? layers.map(l => ({...l, path: simplifyPath(l.path, 1.6)}))
        : layers;
};

/**
 * 把一个位图节点描成矢量:取像素、追踪轮廓、算个代表色。
 *
 * 位图在渲染里就画在本地 [0,0,width,height] 上,所以追踪出来的像素坐标路径配上位
 * 图原来的 transform 正好对齐。smooth 就对结果再抽一次稀,把阶梯边磨顺一点。
 */
export const traceRaster = (
    node: RasterNode, opts: TraceOptions & {smooth?: boolean}
): {path: PathData; colour: string} | null => {
    const data = rasterImageData(node);
    if (!data) {
        return null;
    }

    let path = traceImageData(data, opts);
    if (opts.smooth) {
        path = simplifyPath(path, 1.6);
    }

    // 代表色:所有不透明像素的加权平均,描出来的形就用它填。
    const px = data.data;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let i = 0; i < px.length; i += 4) {
        const alpha = px[i + 3];
        if (alpha > 8) {
            r += px[i] * alpha;
            g += px[i + 1] * alpha;
            b += px[i + 2] * alpha;
            a += alpha;
        }
    }
    const colour = a > 0
        ? `rgb(${Math.round(r / a)}, ${Math.round(g / a)}, ${Math.round(b / a)})`
        : '#000000';

    return {path, colour};
};
