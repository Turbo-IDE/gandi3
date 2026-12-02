import {Doc, RasterMedia, RasterNode} from '../model/doc';
import {Vec} from '../model/geom';

/** 原位、没缩没转、什么效果都没套：这种节点的像素（或者字节）可以原样存回去。纯平移不算动过。 */
const untouched = (node: RasterNode): boolean => {
    const m = node.transform;
    if (m.a !== 1 || m.d !== 1 || m.b !== 0 || m.c !== 0) {
        return false;
    }
    return !((node.opacity !== undefined && node.opacity < 1) || node.blend ||
        (node.effects && node.effects.length > 0) || node.cornerRadius);
};

/**
 * 这份文档是不是「就一段动图 / 视频」，能原样当一张会动的造型存。
 *
 * 和 plainBitmap 一个意思：会动的造型打开之后是「一个带 media 的位图节点、原位、什么都没套」，
 * 这种存回去还是那个 gif / mp4 / webm 文件，舞台上照常播放。多了别的节点、缩过转过、套了效果，
 * 就不再是一个单独的文件能说清的了，照旧走 SVG（媒体原样嵌在里面）。
 */
export const plainMedia = (doc: Doc): {
    media: RasterMedia;
    rotationCentre: Vec;
    resolution: number;
} | null => {
    if (doc.children.length !== 1) {
        return null;
    }
    const node = doc.children[0];
    if (node.kind !== 'raster' || !node.media || node.hidden || !untouched(node)) {
        return null;
    }
    return {
        media: node.media,
        rotationCentre: {x: doc.rotationCentre.x - node.transform.e, y: doc.rotationCentre.y - node.transform.f},
        resolution: doc.bitmapResolution ?? 1
    };
};

/**
 * 这份文档能不能原样当一张位图存。
 *
 * 位图造型打开之后是「一个位图节点、原位、什么都没套」的文档；这种存回去就该
 * 还是 PNG，走 VM 的 updateBitmapById —— 转成带内嵌图的 SVG 也能显示，但造型
 * 的格式就悄悄从 png 变成了 svg，bitmapResolution 也丢了，舞台上的大小随之变。
 * 只要多了别的节点、挪过缩过、加了阴影，就不再是一张位图，照旧走 SVG。
 *
 * 允许纯平移：旋转中心跟着减掉就行，像素一个都不用动。
 */
export const plainBitmap = (doc: Doc): {
    canvas: HTMLCanvasElement;
    rotationCentre: Vec;
    resolution: number;
} | null => {
    if (doc.children.length !== 1) {
        return null;
    }
    const node = doc.children[0];
    // 动图 / 视频不是一张位图：压成 PNG 就只剩第一帧了。见 plainMedia。
    if (node.kind !== 'raster' || !node.image || node.hidden || node.media) {
        return null;
    }
    if (!untouched(node)) {
        return null;
    }
    const m = node.transform;
    const width = Math.max(1, Math.round(node.width));
    const height = Math.max(1, Math.round(node.height));
    let canvas: HTMLCanvasElement;
    if (node.image instanceof HTMLCanvasElement &&
        node.image.width === width && node.image.height === height) {
        canvas = node.image;
    } else {
        canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            return null;
        }
        ctx.drawImage(node.image, 0, 0, width, height);
    }
    return {
        canvas,
        rotationCentre: {x: doc.rotationCentre.x - m.e, y: doc.rotationCentre.y - m.f},
        resolution: doc.bitmapResolution ?? 1
    };
};

/** 画布的像素，给 VM。 */
export const imageDataOf = (canvas: HTMLCanvasElement): ImageData | null => {
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    return ctx ? ctx.getImageData(0, 0, canvas.width, canvas.height) : null;
};
