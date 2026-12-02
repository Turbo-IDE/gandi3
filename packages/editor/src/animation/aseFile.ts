/**
 * 直接读 Aseprite 的工程文件（.aseprite / .ase），不用先在 Aseprite 里「导出精灵图」。
 *
 * 格式见 https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md 。读出来的是每一帧要叠的格子
 * （cel，已解压成 RGBA），再由 `renderAseSheet` 按图层顺序、不透明度、混合模式合成一张精灵图，
 * 拼成和「JSON + 图片」那条路一样的 `AseDoc`，后面的切帧、建片段完全共用。
 *
 * 前半截（解析）不碰 DOM，`__tests__/importers.test.mjs` 在 Node 里测；合成要画布。
 * 不认的：外部链接的瓦片集（画成空）、像素宽高比不是 1:1（照 1:1 画）。组的混合模式不单独合成，
 * 组的可见性和不透明度会乘到里面每一层上。
 */

import {t} from '@/i18n';
import type {AseDoc, AseFrame, AseTag} from './importers';

export interface AseCel {
    layer: number;
    x: number;
    y: number;
    w: number;
    h: number;
    opacity: number;
    z: number;
    /** w × h × 4 的 RGBA（没有预乘）。 */
    rgba: Uint8ClampedArray;
}

export interface AseLayer {
    name: string;
    /** 合成时用：自己和所有上级组都看得见、且不是参考层。 */
    visible: boolean;
    /** 0–1，已乘上上级组的不透明度。 */
    opacity: number;
    blend: number;
    group: boolean;
}

export interface AseFile {
    width: number;
    height: number;
    layers: AseLayer[];
    frames: Array<{duration: number; cels: AseCel[]}>;
    tags: AseTag[];
}

const DIRECTIONS = ['forward', 'reverse', 'pingpong', 'pingpong_reverse'];

/** zlib 解压。浏览器和 Node 18+ 都有 DecompressionStream（'deflate' 就是带 zlib 头的那种）。 */
const inflate = async (data: Uint8Array): Promise<Uint8Array> => {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
};

class Reader {
    view: DataView;
    pos = 0;
    constructor (public bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    need (n: number): void {
        if (this.pos + n > this.bytes.length) {
            throw new Error(t('Aseprite 文件不完整'));
        }
    }
    byte (): number {
        this.need(1);
        return this.view.getUint8(this.pos++);
    }
    word (): number {
        this.need(2);
        const v = this.view.getUint16(this.pos, true);
        this.pos += 2;
        return v;
    }
    short (): number {
        this.need(2);
        const v = this.view.getInt16(this.pos, true);
        this.pos += 2;
        return v;
    }
    dword (): number {
        this.need(4);
        const v = this.view.getUint32(this.pos, true);
        this.pos += 4;
        return v;
    }
    skip (n: number): void {
        this.need(n);
        this.pos += n;
    }
    take (n: number): Uint8Array {
        this.need(n);
        const out = this.bytes.subarray(this.pos, this.pos + n);
        this.pos += n;
        return out;
    }
    string (): string {
        return new TextDecoder().decode(this.take(this.word()));
    }
}

interface RawLayer {
    name: string;
    flags: number;
    type: number;
    level: number;
    blend: number;
    opacity: number;
    tileset: number;
}

interface RawCel {
    layer: number;
    x: number;
    y: number;
    opacity: number;
    z: number;
    /** 链接格：照抄第几帧同一层的格子。 */
    link?: number;
    image?: {w: number; h: number; pixels: Uint8Array};
    tiles?: {w: number; h: number; bits: number; mask: number; xflip: number; yflip: number; dflip: number; data: Uint8Array};
}

interface Tileset {
    tw: number;
    th: number;
    count: number;
    /** 所有瓦片竖着排成一列的像素（原始色深）。 */
    pixels: Uint8Array | null;
}

/** 一段原始像素（32 位 RGBA / 16 位灰度 / 8 位索引）换成 RGBA。 */
const toRgba = (src: Uint8Array, n: number, depth: number, palette: Uint8ClampedArray, transparent: number, keepIndex: boolean): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(n * 4);
    if (depth === 32) {
        out.set(src.subarray(0, n * 4));
    } else if (depth === 16) {
        for (let i = 0; i < n; i++) {
            const v = src[i * 2];
            out[i * 4] = v;
            out[(i * 4) + 1] = v;
            out[(i * 4) + 2] = v;
            out[(i * 4) + 3] = src[(i * 2) + 1];
        }
    } else {
        for (let i = 0; i < n; i++) {
            const k = src[i];
            if (k === transparent && !keepIndex) {
                continue;
            }
            out.set(palette.subarray(k * 4, (k * 4) + 4), i * 4);
        }
    }
    return out;
};

/** 读 .aseprite 文件。不是这种文件、或文件坏了就报错。 */
export const parseAseFile = async (input: Uint8Array | ArrayBuffer): Promise<AseFile> => {
    const r = new Reader(input instanceof Uint8Array ? input : new Uint8Array(input));
    if (r.bytes.length < 128) {
        throw new Error(t('这不是 Aseprite 文件'));
    }
    r.skip(4);
    if (r.word() !== 0xA5E0) {
        throw new Error(t('这不是 Aseprite 文件'));
    }
    const frameCount = r.word();
    const width = r.word();
    const height = r.word();
    const depth = r.word();
    const flags = r.dword();
    r.skip(2 + 4 + 4);
    const transparent = r.byte();
    r.pos = 128;
    if (![8, 16, 32].includes(depth) || width < 1 || height < 1) {
        throw new Error(t('不支持这种 Aseprite 文件（色深 {depth}）', {depth}));
    }
    const layerOpacityValid = (flags & 1) !== 0;
    // 组的不透明度只在这一位开着时有效，否则文件里组那一格常是 0
    const groupOpacityValid = (flags & 2) !== 0;

    const palette = new Uint8ClampedArray(256 * 4);
    let newPalette = false;
    const layers: RawLayer[] = [];
    const tilesets = new Map<number, Tileset>();
    const tags: AseTag[] = [];
    const rawFrames: Array<{duration: number; cels: RawCel[]}> = [];

    for (let f = 0; f < frameCount; f++) {
        const start = r.pos;
        const size = r.dword();
        if (r.word() !== 0xF1FA) {
            throw new Error(t('Aseprite 文件已损坏（第 {n} 帧）', {n: f + 1}));
        }
        const oldCount = r.word();
        const duration = r.word();
        r.skip(2);
        const newCount = r.dword();
        const chunks = newCount === 0 ? oldCount : newCount;
        const cels: RawCel[] = [];
        for (let c = 0; c < chunks; c++) {
            const chunkStart = r.pos;
            const chunkSize = r.dword();
            const type = r.word();
            const end = chunkStart + chunkSize;
            if (chunkSize < 6 || end > r.bytes.length) {
                throw new Error(t('Aseprite 文件已损坏（第 {n} 帧）', {n: f + 1}));
            }
            if ((type === 0x0004 || type === 0x0011) && !newPalette) {
                // 老调色板：新调色板块（0x2019）在的话以新的为准
                const scale = type === 0x0011 ? 255 / 63 : 1;
                let k = 0;
                const packets = r.word();
                for (let p = 0; p < packets; p++) {
                    k += r.byte();
                    const n = r.byte() || 256;
                    for (let i = 0; i < n && k < 256; i++, k++) {
                        palette[k * 4] = Math.round(r.byte() * scale);
                        palette[(k * 4) + 1] = Math.round(r.byte() * scale);
                        palette[(k * 4) + 2] = Math.round(r.byte() * scale);
                        palette[(k * 4) + 3] = 255;
                    }
                }
            } else if (type === 0x2019) {
                newPalette = true;
                r.skip(4);
                const first = r.dword();
                const last = r.dword();
                r.skip(8);
                for (let k = first; k <= last; k++) {
                    const entryFlags = r.word();
                    const rgba = [r.byte(), r.byte(), r.byte(), r.byte()];
                    if (k < 256) {
                        palette.set(rgba, k * 4);
                    }
                    if (entryFlags & 1) {
                        r.string();
                    }
                }
            } else if (type === 0x2004) {
                const layerFlags = r.word();
                const layerType = r.word();
                const level = r.word();
                r.skip(4);
                const blend = r.word();
                const opacity = r.byte();
                r.skip(3);
                const name = r.string();
                const tileset = layerType === 2 ? r.dword() : -1;
                // 有 UUID 的话跟在后面，下面 r.pos = end 一并跳过
                const valid = layerType === 1 ? layerOpacityValid && groupOpacityValid : layerOpacityValid;
                layers.push({name, flags: layerFlags, type: layerType, level, blend, opacity: valid ? opacity : 255, tileset});
            } else if (type === 0x2005) {
                const cel: RawCel = {layer: r.word(), x: r.short(), y: r.short(), opacity: r.byte(), z: 0};
                const celType = r.word();
                cel.z = r.short();
                r.skip(5);
                if (celType === 0) {
                    const w = r.word();
                    const h = r.word();
                    cel.image = {w, h, pixels: r.take(end - r.pos)};
                } else if (celType === 1) {
                    cel.link = r.word();
                } else if (celType === 2) {
                    const w = r.word();
                    const h = r.word();
                    cel.image = {w, h, pixels: await inflate(r.take(end - r.pos))};
                } else if (celType === 3) {
                    const w = r.word();
                    const h = r.word();
                    const bits = r.word();
                    const mask = r.dword();
                    const xflip = r.dword();
                    const yflip = r.dword();
                    const dflip = r.dword();
                    r.skip(10);
                    cel.tiles = {w, h, bits, mask, xflip, yflip, dflip, data: await inflate(r.take(end - r.pos))};
                }
                cels.push(cel);
            } else if (type === 0x2018) {
                const n = r.word();
                r.skip(8);
                for (let i = 0; i < n; i++) {
                    const from = r.word();
                    const to = r.word();
                    const dir = r.byte();
                    const repeat = r.word();
                    r.skip(6 + 3 + 1);
                    tags.push({name: r.string(), from, to, direction: DIRECTIONS[dir] ?? 'forward', repeat});
                }
            } else if (type === 0x2023) {
                const id = r.dword();
                const tsFlags = r.dword();
                const count = r.dword();
                const tw = r.word();
                const th = r.word();
                r.skip(2 + 14);
                r.string();
                if (tsFlags & 1) {
                    r.skip(8);
                }
                let pixels: Uint8Array | null = null;
                if (tsFlags & 2) {
                    pixels = await inflate(r.take(r.dword()));
                }
                tilesets.set(id, {tw, th, count, pixels});
            }
            r.pos = end;
        }
        rawFrames.push({duration: duration > 0 ? duration : 100, cels});
        r.pos = start + size;
    }

    if (rawFrames.length === 0) {
        throw new Error(t('这个 Aseprite 文件里没有帧'));
    }

    // 图层：可见性、不透明度沿组往下乘（子层的 level 比所在组大 1）
    const out: AseLayer[] = [];
    const stack: AseLayer[] = [];
    for (const l of layers) {
        stack.length = Math.min(stack.length, l.level);
        const parent = stack[l.level - 1];
        const self: AseLayer = {
            name: l.name,
            visible: (l.flags & 1) !== 0 && (l.flags & 64) === 0 && (parent ? parent.visible : true),
            opacity: (l.opacity / 255) * (parent ? parent.opacity : 1),
            blend: l.blend,
            group: l.type === 1
        };
        out.push(self);
        stack[l.level] = self;
    }

    const bpp = depth / 8;
    const decode = (raw: RawCel): AseCel | null => {
        const layer = layers[raw.layer];
        if (!layer) {
            return null;
        }
        const keepIndex = (layer.flags & 8) !== 0;
        if (raw.image) {
            const {w, h, pixels} = raw.image;
            if (pixels.length < w * h * bpp) {
                return null;
            }
            return {layer: raw.layer, x: raw.x, y: raw.y, w, h, opacity: raw.opacity / 255, z: raw.z,
                rgba: toRgba(pixels, w * h, depth, palette, transparent, keepIndex)};
        }
        if (raw.tiles) {
            const ts = tilesets.get(layer.tileset);
            if (!ts || !ts.pixels) {
                return null;
            }
            const {w, h, bits, mask, xflip, yflip, dflip, data} = raw.tiles;
            const sheet = toRgba(ts.pixels, ts.tw * ts.th * ts.count, depth, palette, transparent, keepIndex);
            const pw = w * ts.tw;
            const ph = h * ts.th;
            const rgba = new Uint8ClampedArray(pw * ph * 4);
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const step = bits / 8;
            for (let ty = 0; ty < h; ty++) {
                for (let tx = 0; tx < w; tx++) {
                    const at = ((ty * w) + tx) * step;
                    if (at + step > data.length) {
                        continue;
                    }
                    const v = step === 4 ? view.getUint32(at, true) : step === 2 ? view.getUint16(at, true) : data[at];
                    const id = (v & mask) >>> 0;
                    if (id === 0 || id >= ts.count) {
                        continue;
                    }
                    const fx = (v & xflip) !== 0;
                    const fy = (v & yflip) !== 0;
                    const fd = (v & dflip) !== 0;
                    for (let y = 0; y < ts.th; y++) {
                        for (let x = 0; x < ts.tw; x++) {
                            let sx = fd ? y : x;
                            let sy = fd ? x : y;
                            if (fx) {
                                sx = ts.tw - 1 - sx;
                            }
                            if (fy) {
                                sy = ts.th - 1 - sy;
                            }
                            const s = (((id * ts.th) + sy) * ts.tw + sx) * 4;
                            const d = ((((ty * ts.th) + y) * pw) + (tx * ts.tw) + x) * 4;
                            rgba.set(sheet.subarray(s, s + 4), d);
                        }
                    }
                }
            }
            return {layer: raw.layer, x: raw.x, y: raw.y, w: pw, h: ph, opacity: raw.opacity / 255, z: raw.z, rgba};
        }
        return null;
    };

    const frames: AseFile['frames'] = [];
    for (const raw of rawFrames) {
        const cels: AseCel[] = [];
        for (const c of raw.cels) {
            let src: RawCel | undefined = c;
            if (c.link !== undefined) {
                // 链接格和被链接的格子共用位置、不透明度和图
                src = rawFrames[c.link]?.cels.find(x => x.layer === c.layer && x.link === undefined);
            }
            const cel = src ? decode(src) : null;
            if (cel) {
                cels.push(cel);
            }
        }
        // 叠放顺序：图层号 + z；相等时 z 大的在上
        cels.sort((a, b) => ((a.layer + a.z) - (b.layer + b.z)) || (a.z - b.z));
        frames.push({duration: raw.duration, cels});
    }
    return {width, height, layers: out, frames, tags};
};

/** 精灵图怎么排：尽量方，宽不超过画布上限。 */
export const aseSheetLayout = (count: number, w: number, h: number): {cols: number; rows: number} => {
    const limit = Math.max(1, Math.floor(16384 / w));
    const cols = Math.max(1, Math.min(count, limit, Math.ceil(Math.sqrt((count * h) / w))));
    return {cols, rows: Math.ceil(count / cols)};
};

/** 拼成 JSON 那条路用的 AseDoc：帧在精灵图里按 aseSheetLayout 排，每帧都是整张画布大小。 */
export const aseDocOf = (file: AseFile, image: string): AseDoc => {
    const {cols} = aseSheetLayout(file.frames.length, file.width, file.height);
    const w = file.width;
    const h = file.height;
    const frames: AseFrame[] = file.frames.map((f, i) => ({
        name: String(i),
        frame: {x: (i % cols) * w, y: Math.floor(i / cols) * h, w, h},
        rotated: false,
        trimmed: false,
        spriteSourceSize: {x: 0, y: 0, w, h},
        sourceSize: {w, h},
        duration: f.duration
    }));
    return {image, frames, tags: file.tags};
};

/** Aseprite 的混合模式编号 → 画布的合成方式；画布没有的（相加、相减、相除）照「正常」画。 */
const BLEND = [
    'source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
    'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'lighter'
] as const;

/** 把每一帧合成出来，排成一张精灵图（排法同 aseDocOf）。 */
export const renderAseSheet = (file: AseFile): HTMLCanvasElement => {
    const {width: w, height: h} = file;
    const {cols, rows} = aseSheetLayout(file.frames.length, w, h);
    const sheet = document.createElement('canvas');
    sheet.width = cols * w;
    sheet.height = rows * h;
    const ctx = sheet.getContext('2d');
    if (!ctx) {
        throw new Error(t('浏览器无法提供画布'));
    }
    ctx.imageSmoothingEnabled = false;
    const tmp = document.createElement('canvas');
    const tctx = tmp.getContext('2d');
    if (!tctx) {
        throw new Error(t('浏览器无法提供画布'));
    }
    file.frames.forEach((frame, i) => {
        const ox = (i % cols) * w;
        const oy = Math.floor(i / cols) * h;
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, oy, w, h);
        ctx.clip();
        for (const cel of frame.cels) {
            const layer = file.layers[cel.layer];
            if (!layer || !layer.visible || layer.group || cel.w < 1 || cel.h < 1) {
                continue;
            }
            tmp.width = cel.w;
            tmp.height = cel.h;
            tctx.putImageData(new ImageData(cel.rgba as Uint8ClampedArray<ArrayBuffer>, cel.w, cel.h), 0, 0);
            ctx.globalAlpha = layer.opacity * cel.opacity;
            ctx.globalCompositeOperation = BLEND[layer.blend] ?? 'source-over';
            ctx.drawImage(tmp, ox + cel.x, oy + cel.y);
        }
        ctx.restore();
    });
    return sheet;
};
