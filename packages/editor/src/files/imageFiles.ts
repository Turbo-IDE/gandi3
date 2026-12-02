import type {Doc} from '@/paint2/model/doc';
import {writeSVG} from '@/paint2/io/svgOut';
import {plainBitmap} from '@/paint2/io/bitmapOut';
import {mimeOf} from './mediaTypes';
import {t} from '@/i18n';

export const blobBytes = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());
const blobOf = (canvas: HTMLCanvasElement, mime: string): Promise<Blob> => new Promise((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(t('浏览器不支持编码此图片格式'))), mime, 0.92));

/** Render mixed vector/raster documents into their original pixel-size canvas. */
export const rasterizeImageDoc = async (doc: Doc, width: number, height: number): Promise<ImageData> => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (!context) throw new Error(t('画布无法读取'));
    const plain = plainBitmap(doc);
    if (plain && plain.canvas.width === width && plain.canvas.height === height) {
        context.drawImage(plain.canvas, 0, 0);
    } else {
        const written = writeSVG(doc);
        const url = URL.createObjectURL(new Blob([written.svg], {type: 'image/svg+xml'}));
        try {
            const image = new Image();
            await new Promise<void>((resolve, reject) => {
                image.onload = () => resolve();
                image.onerror = () => reject(new Error(t('无法将图层栅格化')));
                image.src = url;
            });
            context.drawImage(image, 0, 0, width, height);
        } finally {
            URL.revokeObjectURL(url);
        }
    }
    return context.getImageData(0, 0, width, height);
};

export const encodeImageDoc = async (doc: Doc, ext: string, width: number, height: number): Promise<Uint8Array> => {
    if (ext === 'svg') return new TextEncoder().encode(writeSVG(doc).svg);
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) throw new Error(t('没有可靠的原格式编码器'));
    const data = await rasterizeImageDoc(doc, width, height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')?.putImageData(data, 0, 0);
    const expected = mimeOf(ext);
    const blob = await blobOf(canvas, expected);
    if (blob.type !== expected) throw new Error(t('浏览器没有 {format} 编码器，不能覆盖原文件', {format: ext.toUpperCase()}));
    return blobBytes(blob);
};

export const hasExtraLayers = (doc: Doc): boolean => !plainBitmap(doc);
