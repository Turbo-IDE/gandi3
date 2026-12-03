/**
 * 生成 Gandi 3 桌面版应用图标（32x32.png、128x128.png、128x128@2x.png、icon.ico）。
 * 图案与 packages/editor/index.html 中的品牌圆标一致：深色圆角底 + 黄色外弧 + 青色内环。
 * 纯 Node 内置 zlib 实现，无第三方原生图像依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(here, '..', 'src-tauri', 'icons');
fs.mkdirSync(iconsDir, {recursive: true});

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
}
const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
};

const encodePng = (width, height, rgba) => {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowStart = y * (width * 4 + 1);
        raw[rowStart] = 0;
        rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
    }
    const idat = zlib.deflateSync(raw, {level: 9});
    return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
};

const smoothstep = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
};

const blendOver = (dst, r, g, b, a) => {
    const srcA = a;
    const dstA = dst[3];
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    dst[0] = (r * srcA + dst[0] * dstA * (1 - srcA)) / outA;
    dst[1] = (g * srcA + dst[1] * dstA * (1 - srcA)) / outA;
    dst[2] = (b * srcA + dst[2] * dstA * (1 - srcA)) / outA;
    dst[3] = outA;
};

/** 4x4 超采样光栅化 Gandi 3 品牌图标（坐标系 0..32）。 */
const renderIcon = size => {
    const rgba = Buffer.alloc(size * size * 4);
    const samples = 4;
    const inv = 1 / samples;
    // 外弧：圆心 (16,16), 半径 10.5, 线宽 4.2, 底部留约 90° 开口（45°..135°）
    const outerR = 10.5;
    const outerHalf = 2.1;
    const gapHalfAngle = Math.PI * 0.25; // bottom opening: PI/2 +/- gapHalfAngle
    const capAngleL = Math.PI * 0.5 + gapHalfAngle;
    const capAngleR = Math.PI * 0.5 - gapHalfAngle;
    const capLX = 16 + outerR * Math.cos(capAngleL);
    const capLY = 16 + outerR * Math.sin(capAngleL);
    const capRX = 16 + outerR * Math.cos(capAngleR);
    const capRY = 16 + outerR * Math.sin(capAngleR);
    // 内环：圆心 (16,16), 半径 3.5, 线宽 3.2
    const innerR = 3.5;
    const innerHalf = 1.6;
    const aa = 32 / size * 0.6;

    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            let accR = 0, accG = 0, accB = 0, accA = 0;
            for (let sy = 0; sy < samples; sy++) {
                for (let sx = 0; sx < samples; sx++) {
                    const x = ((px + (sx + 0.5) * inv) / size) * 32;
                    const y = ((py + (sy + 0.5) * inv) / size) * 32;
                    const col = [0, 0, 0, 0];

                    // 圆角矩形底色 #0F1014, rx=9
                    const qx = Math.abs(x - 16) - (16 - 9);
                    const qy = Math.abs(y - 16) - (16 - 9);
                    const sdRect = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 9;
                    const bgA = 1 - smoothstep(-aa, aa, sdRect);
                    if (bgA > 0) blendOver(col, 15, 16, 20, bgA);

                    const dx = x - 16;
                    const dy = y - 16;
                    const dist = Math.hypot(dx, dy);
                    const ang = Math.atan2(dy, dx); // -PI..PI, bottom is +PI/2

                    // 黄色外弧 #FFE600
                    const inGap = ang > capAngleR && ang < capAngleL;
                    let sdArc;
                    if (!inGap) {
                        sdArc = Math.abs(dist - outerR) - outerHalf;
                    } else {
                        sdArc = Math.min(Math.hypot(x - capLX, y - capLY), Math.hypot(x - capRX, y - capRY)) - outerHalf;
                    }
                    const arcA = 1 - smoothstep(-aa, aa, sdArc);
                    if (arcA > 0) blendOver(col, 255, 230, 0, arcA);

                    // 青色内环 #12E8E0
                    const sdInner = Math.abs(dist - innerR) - innerHalf;
                    const innerA = 1 - smoothstep(-aa, aa, sdInner);
                    if (innerA > 0) blendOver(col, 18, 232, 224, innerA);

                    accR += col[0] * col[3];
                    accG += col[1] * col[3];
                    accB += col[2] * col[3];
                    accA += col[3];
                }
            }
            const n = samples * samples;
            const outA = accA / n;
            const idx = (py * size + px) * 4;
            if (outA > 0) {
                rgba[idx] = Math.round(accR / accA);
                rgba[idx + 1] = Math.round(accG / accA);
                rgba[idx + 2] = Math.round(accB / accA);
                rgba[idx + 3] = Math.round(outA * 255);
            }
        }
    }
    return encodePng(size, size, rgba);
};

const encodeIco = pngEntries => {
    const count = pngEntries.length;
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(count, 4);

    let offset = 6 + count * 16;
    const dirs = [];
    for (const {size, data} of pngEntries) {
        const dir = Buffer.alloc(16);
        dir[0] = size >= 256 ? 0 : size;
        dir[1] = size >= 256 ? 0 : size;
        dir[2] = 0;
        dir[3] = 0;
        dir.writeUInt16LE(1, 4);
        dir.writeUInt16LE(32, 6);
        dir.writeUInt32LE(data.length, 8);
        dir.writeUInt32LE(offset, 12);
        dirs.push(dir);
        offset += data.length;
    }
    return Buffer.concat([header, ...dirs, ...pngEntries.map(e => e.data)]);
};

const png16 = renderIcon(16);
const png32 = renderIcon(32);
const png48 = renderIcon(48);
const png128 = renderIcon(128);
const png256 = renderIcon(256);

fs.writeFileSync(path.join(iconsDir, '32x32.png'), png32);
fs.writeFileSync(path.join(iconsDir, '128x128.png'), png128);
fs.writeFileSync(path.join(iconsDir, '128x128@2x.png'), png256);
fs.writeFileSync(path.join(iconsDir, 'icon.png'), png256);
fs.writeFileSync(
    path.join(iconsDir, 'icon.ico'),
    encodeIco([
        {size: 16, data: png16},
        {size: 32, data: png32},
        {size: 48, data: png48},
        {size: 128, data: png128},
        {size: 256, data: png256}
    ])
);

console.log(`generated desktop icons in ${iconsDir}`);
