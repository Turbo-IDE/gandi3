/**
 * 位图造型的字符画视图：一格一个像素，一个字符一种颜色。只给像素画用 ——
 * 颜色超过 {@link MAX_COLOURS} 种（照片、抗锯齿的图）就不出字符画，文件只读，改用 .png 整体替换。
 *
 *   # 16×16 pixels; scale 2; rotation center 8,16
 *   palette:
 *     . = transparent
 *     K = #1d1428
 *     a = #ff000080
 *   ---
 *   .....KKKKK......
 *   ....KRRRRRKK....
 *
 * - 每行等长 = 宽，行数 = 高；色板以外的字符报错。
 * - `.` 固定是全透明；别的字符随意，色板里写明就行。颜色写 #rrggbb 或 #rrggbbaa。
 * - 头一行的 scale（一格占几个舞台单位）和 rotation center（按格子计）可以改；不写 scale 就是 1，\n *   不写旋转中心就按原来的，新建时按底边中点。
 *
 * 纯函数，不依赖浏览器：编码 PNG 自己写（zlib 的 stored 块 + CRC），测试在 Node 里跑。
 */

export const MAX_COLOURS = 60;

/** 调色板用的字符：先常用字母、数字，再符号；`.` 留给透明 */
const SYMBOLS = 'KRGBYWOPNMSCDEFHIJLQTUVXZabcdefghijklmnopqrstuvwxyz0123456789ACDF#@$%&*+=?~<>^'
    .split('').filter((ch, index, all) => all.indexOf(ch) === index);

export interface PixelImage {
    width: number;
    height: number;
    /** RGBA，逐行 */
    data: Uint8ClampedArray;
}

export interface PixelMeta {
    /** 以格子计 */
    rotationCenter?: [number, number];
    /** 一格占几个舞台单位 */
    scale?: number;
    /** 上次写的色板（颜色 → 字符）：读回时照用，AI 改完再读，同一个颜色还是同一个字符 */
    palette?: Map<string, string>;
}

const hex2 = (n: number): string => n.toString(16).padStart(2, '0');

const colourKey = (data: Uint8ClampedArray, i: number): string =>
    data[i + 3] === 0 ? 'transparent' :
        `#${hex2(data[i])}${hex2(data[i + 1])}${hex2(data[i + 2])}${data[i + 3] === 255 ? '' : hex2(data[i + 3])}`;

/** 位图 → 字符画；颜色太多返回 null（调用方把文件标成只读并说明原因） */
export const toPixelText = (image: PixelImage, meta: PixelMeta = {}): {text: string; colours: number} | {text: null; colours: number} => {
    const {width, height, data} = image;
    const counts = new Map<string, number>();
    for (let i = 0; i < data.length; i += 4) {
        const key = colourKey(data, i);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const colours = [...counts.keys()].filter(key => key !== 'transparent');
    if (colours.length > MAX_COLOURS) return {text: null, colours: colours.length};
    // 用得多的颜色分到靠前（好认）的字符
    colours.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
    const symbolOf = new Map<string, string>([['transparent', '.']]);
    const used = new Set(['.']);
    for (const colour of colours) {
        const kept = meta.palette?.get(colour);
        if (kept && !used.has(kept)) { symbolOf.set(colour, kept); used.add(kept); }
    }
    const free = SYMBOLS.filter(symbol => !used.has(symbol));
    for (const colour of colours) if (!symbolOf.has(colour)) symbolOf.set(colour, free.shift()!);
    const rows: string[] = [];
    for (let y = 0; y < height; y++) {
        let row = '';
        for (let x = 0; x < width; x++) row += symbolOf.get(colourKey(data, (y * width + x) * 4));
        rows.push(row);
    }
    const [cx, cy] = meta.rotationCenter ?? [width / 2, height];
    const text = [
        `# ${width}×${height} pixels; scale ${meta.scale ?? 1}; rotation center ${round(cx)},${round(cy)}`,
        'palette:',
        '  . = transparent',
        ...colours.map(colour => `  ${symbolOf.get(colour)} = ${colour}`),
        '---',
        ...rows
    ].join('\n') + '\n';
    return {text, colours: colours.length};
};

const round = (n: number): number => Math.round(n * 100) / 100;

export class PixelSyntaxError extends Error {
    constructor(message: string, readonly line: number) {
        super(`line ${line}: ${message}`);
    }
}

/** 字符画 → 位图 + 头一行里的旋转中心 */
export const parsePixelText = (text: string): {image: PixelImage; meta: PixelMeta} => {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const meta: PixelMeta = {};
    const palette = new Map<string, [number, number, number, number]>([['.', [0, 0, 0, 0]]]);
    const symbols = new Map<string, string>();
    let index = 0;
    let inPalette = false;
    for (; index < lines.length; index++) {
        const line = lines[index];
        const trimmed = line.trim();
        if (trimmed === '---') { index++; break; }
        if (!trimmed) continue;
        if (trimmed.startsWith('#')) {
            const centre = /rotation center\s+(-?[\d.]+)\s*,\s*(-?[\d.]+)/i.exec(trimmed);
            if (centre) meta.rotationCenter = [Number(centre[1]), Number(centre[2])];
            const scale = /\bscale\s+([\d.]+)/i.exec(trimmed);
            if (scale) meta.scale = Number(scale[1]);
            continue;
        }
        if (/^palette\s*:?$/i.test(trimmed)) { inPalette = true; continue; }
        const entry = /^(\S)\s*[=:]\s*(\S+)\s*(#.*)?$/.exec(trimmed);
        if (!inPalette || !entry) throw new PixelSyntaxError('expected "palette:", "<char> = <colour>" or "---"', index + 1);
        const [, symbol, colour] = entry;
        if (symbol === '.' && colour !== 'transparent') throw new PixelSyntaxError('"." is always transparent', index + 1);
        const rgba = parseColour(colour, index + 1);
        palette.set(symbol, rgba);
        if (rgba[3] > 0) symbols.set(`#${rgba.slice(0, 3).map(hex2).join('')}${rgba[3] === 255 ? '' : hex2(rgba[3])}`, symbol);
    }
    const rows = lines.slice(index).filter((line, i, all) => line.length || all.slice(i).some(Boolean)).map(line => line.replace(/\s+$/, ''));
    while (rows.length && !rows[rows.length - 1]) rows.pop();
    if (!rows.length) throw new PixelSyntaxError('no pixel rows after "---"', index + 1);
    if (symbols.size > MAX_COLOURS) throw new PixelSyntaxError(`palette is limited to ${MAX_COLOURS} colours`, 1);
    if (meta.rotationCenter?.some(n => !Number.isFinite(n))) throw new PixelSyntaxError('rotation center must be finite', 1);
    if (meta.scale !== undefined && (!Number.isFinite(meta.scale) || meta.scale <= 0)) {
        throw new PixelSyntaxError('scale must be positive and finite', 1);
    }
    const width = [...rows[0]].length;
    if (!width) throw new PixelSyntaxError('pixel rows must not be empty', index + 1);
    const height = rows.length;
    if (width > 1024 || height > 1024) throw new PixelSyntaxError('pixel art is limited to 1024×1024', index + 1);
    const data = new Uint8ClampedArray(width * height * 4);
    rows.forEach((row, y) => {
        const chars = [...row];
        if (chars.length !== width) {
            throw new PixelSyntaxError(`row has ${chars.length} pixels, expected ${width} (every row must be the same width)`, index + y + 1);
        }
        chars.forEach((ch, x) => {
            const colour = palette.get(ch);
            if (!colour) throw new PixelSyntaxError(`"${ch}" is not in the palette`, index + y + 1);
            data.set(colour, (y * width + x) * 4);
        });
    });
    meta.palette = symbols;
    return {image: {width, height, data}, meta};
};

const parseColour = (value: string, line: number): [number, number, number, number] => {
    if (value === 'transparent') return [0, 0, 0, 0];
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
    if (!match) throw new PixelSyntaxError(`bad colour ${value}; use #rrggbb or #rrggbbaa`, line);
    let hex = match[1];
    if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('');
    const n = (i: number): number => parseInt(hex.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), hex.length === 8 ? n(6) : 255];
};

/* ---------------- 放大存储 ---------------- */
/*
 * 一个字符画格子在舞台上占 scale 个单位。存成位图时按 VM 的习惯用分辨率 2（和上传、新建一样），
 * 所以一格是 2 × scale 个图像像素。读回来时找出「几个像素一格」（整张图按 f×f 的块同色），
 * 还原成一格一个字符，免得写一次就放大一次。
 */

/** 整张图是不是由 f×f 的同色块拼成的；取最大的那个 f（没有就是 1） */
export const blockFactor = (image: PixelImage): number => {
    const {width, height, data} = image;
    for (const f of [16, 12, 10, 8, 6, 5, 4, 3, 2]) {
        if (width % f || height % f) continue;
        let uniform = true;
        for (let y = 0; y < height && uniform; y++) {
            for (let x = 0; x < width; x++) {
                const a = (y * width + x) * 4;
                const b = ((y - y % f) * width + (x - x % f)) * 4;
                if (data[a] !== data[b] || data[a + 1] !== data[b + 1] || data[a + 2] !== data[b + 2] || data[a + 3] !== data[b + 3]) {
                    uniform = false;
                    break;
                }
            }
        }
        if (uniform) return f;
    }
    return 1;
};

export const shrink = (image: PixelImage, f: number): PixelImage => {
    if (f === 1) return image;
    const width = image.width / f, height = image.height / f;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const from = (y * f * image.width + x * f) * 4;
            data.set(image.data.subarray(from, from + 4), (y * width + x) * 4);
        }
    }
    return {width, height, data};
};

export const grow = (image: PixelImage, f: number): PixelImage => {
    if (f === 1) return image;
    const width = image.width * f, height = image.height * f;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const from = (Math.floor(y / f) * image.width + Math.floor(x / f)) * 4;
            data.set(image.data.subarray(from, from + 4), (y * width + x) * 4);
        }
    }
    return {width, height, data};
};

/** 存储用的分辨率（和 VM 新建、上传位图时一样） */
export const STORED_RESOLUTION = 2;

/** 存着的位图 → 字符画的格子、每格占几个舞台单位、以格子计的旋转中心 */
export const fromStored = (stored: PixelImage, resolution: number, centre: [number, number]):
    {image: PixelImage; scale: number; rotationCenter: [number, number]} => {
    // 只能用实际验证过的同色块因子；把 5 擅自减成 4 会改变像素且可能产生非整数宽高。
    // 半单位刻度是合法的（例如分辨率 2、块因子 3 对应 scale 1.5）。
    const f = blockFactor(stored);
    return {image: shrink(stored, f), scale: f / resolution, rotationCenter: [centre[0] / f, centre[1] / f]};
};

/** 字符画 → 要存的位图（分辨率 2）和按图像像素计的旋转中心 */
export const toStored = (image: PixelImage, scale: number, centre: [number, number]):
    {image: PixelImage; resolution: number; rotationCenter: [number, number]} => {
    const f = scale * STORED_RESOLUTION;
    if (!Number.isInteger(f) || f < 1 || f > 32) throw new PixelSyntaxError(`scale ${scale} is not supported (use 0.5, 1, 1.5, 2, …)`, 1);
    if (image.width * f > 8192 || image.height * f > 8192) {
        throw new PixelSyntaxError('scaled bitmap is limited to 8192×8192', 1);
    }
    return {image: grow(image, f), resolution: STORED_RESOLUTION, rotationCenter: [centre[0] * f, centre[1] * f]};
};
/* ---------------- PNG ---------------- */

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

const crc32 = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

const adler32 = (bytes: Uint8Array): number => {
    let a = 1, b = 0;
    for (const byte of bytes) {
        a = (a + byte) % 65521;
        b = (b + a) % 65521;
    }
    return ((b << 16) | a) >>> 0;
};

/** zlib 流，只用 stored 块（像素画很小，不压也就几 KB；省掉一个压缩器） */
const zlibStore = (raw: Uint8Array): Uint8Array => {
    const blocks = Math.max(1, Math.ceil(raw.length / 65535));
    const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
    out[0] = 0x78; out[1] = 0x01;
    let at = 2;
    for (let i = 0; i < blocks; i++) {
        const chunk = raw.subarray(i * 65535, Math.min(raw.length, (i + 1) * 65535));
        out[at++] = i === blocks - 1 ? 1 : 0;
        out[at++] = chunk.length & 255; out[at++] = chunk.length >>> 8;
        out[at++] = ~chunk.length & 255; out[at++] = (~chunk.length >>> 8) & 255;
        out.set(chunk, at);
        at += chunk.length;
    }
    const sum = adler32(raw);
    out[at++] = sum >>> 24; out[at++] = (sum >>> 16) & 255; out[at++] = (sum >>> 8) & 255; out[at++] = sum & 255;
    return out;
};

const chunk = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
};

export const encodePng = (image: PixelImage): Uint8Array => {
    const {width, height, data} = image;
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header[8] = 8; header[9] = 6; // 8 位 RGBA
    const raw = new Uint8Array(height * (width * 4 + 1));
    for (let y = 0; y < height; y++) {
        raw[y * (width * 4 + 1)] = 0;
        raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
    }
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
        chunk('IDAT', zlibStore(raw)), chunk('IEND', new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
};
