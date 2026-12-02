import type {Doc} from '@/paint2/model/doc';
import {vec} from '@/paint2/model/geom';
import {readSVG} from '@/paint2/io/svgIn';
import {t} from '@/i18n';

/** File image becomes a paint document, never a temporary role costume. */
export const imageToDoc = (image: HTMLImageElement, uri: string): Doc => ({
    rotationCentre: vec(image.naturalWidth / 2, image.naturalHeight / 2),
    bitmapResolution: 1,
    children: [{
        id: 'file-bitmap', kind: 'raster',
        transform: {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0},
        image, width: image.naturalWidth, height: image.naturalHeight,
        source: {dataURI: uri}
    }]
} as Doc);

export const loadImageDoc = async (bytes: Uint8Array, mime: string): Promise<Doc> => {
    if (mime === 'image/svg+xml') return readSVG(new TextDecoder().decode(bytes), vec(0, 0));
    const blob = new Blob([bytes as BlobPart], {type: mime});
    const uri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error(t('无法读取图片文件')));
        reader.readAsDataURL(blob);
    });
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error(t('当前浏览器无法解码这张图片')));
        image.src = uri;
    });
    return imageToDoc(image, uri);
};
