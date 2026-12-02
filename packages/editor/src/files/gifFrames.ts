import {decompressFrames, parseGIF} from 'gifuct-js';
import {GIFEncoder, quantize, applyPalette} from 'gifenc';
import {t} from '@/i18n';

export interface GifFrame {
    image: ImageData;
    delayMs: number;
}
export interface GifDocument {
    frames: GifFrame[];
    width: number;
    height: number;
    /** 0 loops forever, -1 plays once, positive repeats that many times. */
    repeat: number;
}

/** Compose partial GIF patches onto full canvases, respecting disposal method 2/3. */
export const decodeGif = (bytes: Uint8Array): GifDocument => {
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const parsed = parseGIF(copy);
    const width = parsed.lsd.width;
    const height = parsed.lsd.height;
    if (!width || !height || width * height > 16_000_000) throw new Error(t('GIF 尺寸过大'));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) throw new Error(t('无法读取 GIF 画布'));
    const frames: GifFrame[] = [];
    const frameCount = parsed.frames.filter(frame => 'image' in frame).length;
    if (frameCount > 1000 || frameCount * width * height > 160_000_000) {
        throw new Error(t('GIF 帧数或解码后的内存占用过大'));
    }
    const patches = decompressFrames(parsed, true);
    if (patches.length > 1000 || patches.length * width * height > 160_000_000) {
        throw new Error(t('GIF 帧数或解码后的内存占用过大'));
    }
    for (const frame of patches) {
        const before = frame.disposalType === 3 ? ctx.getImageData(0, 0, width, height) : null;
        const {left, top, width: w, height: h} = frame.dims;
        if (!w || !h || w * h > 16_000_000) throw new Error(t('GIF 帧尺寸无效'));
        const patch = new ImageData(new Uint8ClampedArray(frame.patch), w, h);
        // putImageData replaces transparent pixels; GIF transparency means "leave previous frame visible".
        const layer = document.createElement('canvas');
        layer.width = w;
        layer.height = h;
        layer.getContext('2d')?.putImageData(patch, 0, 0);
        ctx.drawImage(layer, left, top);
        frames.push({image: ctx.getImageData(0, 0, width, height), delayMs: Math.max(10, frame.delay || 100)});
        if (frame.disposalType === 2) ctx.clearRect(left, top, w, h);
        else if (before) ctx.putImageData(before, 0, 0);
    }
    if (!frames.length) throw new Error(t('GIF 没有可用的帧'));
    const repeatBlock = parsed.frames.find(frame => 'application' in frame && /NETSCAPE/i.test(frame.application.id));
    const codes = repeatBlock && 'application' in repeatBlock ? repeatBlock.application.blocks : [];
    const repeat = codes.length >= 3 && codes[0] === 1 ? codes[1] + 256 * codes[2] : -1;
    return {frames, width, height, repeat};
};

/**
 * Cross-fade two full-frame images in pixel space.
 *
 * GIF frames are stored composited (see decodeGif), so every frame already covers the
 * whole canvas -- a straight per-pixel lerp *is* the dissolve users expect between two
 * frames, and unlike tweening two paint documents there is no layer pairing to get wrong.
 * Sizes only differ if a caller mixed GIFs, in which case nearest-half is still readable.
 */
export const lerpGifFrame = (a: ImageData, b: ImageData, t: number): ImageData => {
    const k = Math.max(0, Math.min(1, t));
    if (a.width !== b.width || a.height !== b.height) {
        const pick = k < 0.5 ? a : b;
        return new ImageData(new Uint8ClampedArray(pick.data), pick.width, pick.height);
    }
    const out = new ImageData(a.width, a.height);
    const src = a.data;
    const dst = b.data;
    const to = out.data;
    for (let i = 0; i < to.length; i++) to[i] = src[i] + (dst[i] - src[i]) * k;
    return out;
};

/** GIF's palette has at most 256 colors and one-bit alpha; all frames retain their individual delays. */
export const encodeGif = (doc: GifDocument): Uint8Array => {
    const gif = GIFEncoder();
    for (const frame of doc.frames) {
        if (frame.image.width !== doc.width || frame.image.height !== doc.height) {
            throw new Error(t('GIF 帧尺寸不一致'));
        }
        const palette = quantize(frame.image.data, 256, {format: 'rgba4444', oneBitAlpha: true});
        const pixels = applyPalette(frame.image.data, palette, 'rgba4444');
        const transparentIndex = palette.findIndex((color: number[]) => color[3] === 0);
        gif.writeFrame(pixels, doc.width, doc.height, {
            palette, delay: Math.max(10, frame.delayMs), repeat: doc.repeat, dispose: 2,
            transparent: transparentIndex >= 0, transparentIndex: Math.max(0, transparentIndex)
        });
    }
    gif.finish();
    return gif.bytes();
};
