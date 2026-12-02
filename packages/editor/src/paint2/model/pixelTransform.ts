import {Mat, Rect, Vec, apply, compose, invert, rotation, scaling, translation, vec} from './geom';
import {MaskRegion, Region, isMaskRegion, regionBounds} from './raster';
import {HandleId} from './transform';

/**
 * 位图的自由变换：一块像素的移动、缩放、旋转。
 *
 * 整次变换只记「原始那块像素」和「现在的框」两样。框用中心、两个方向的倍数、角度
 * 四个量表示，拖手柄改的是这几个数；画面和最后落下的像素都是拿原始那块按此刻的框
 * **重新采样一遍**。所以来回拖多少次都只损失一次 —— 在上一帧的结果上再变换的话，
 * 每拖一下糊一层。
 *
 * 这里只有几何和采样，不碰编辑器状态（那一半在 ui/useEditor.ts）。
 */

/** 变换框。`w` `h` 是原始那块的像素尺寸；倍数为负就是翻过去了。 */
export interface PixelFrame {
    w: number;
    h: number;
    cx: number;
    cy: number;
    sx: number;
    sy: number;
    /** 弧度，顺时针为正（y 轴朝下）。 */
    angle: number;
}

export type ScaleHandle = Exclude<HandleId, 'rotate'>;

export const frameOf = (x: number, y: number, w: number, h: number): PixelFrame => ({
    w, h, cx: x + (w / 2), cy: y + (h / 2), sx: 1, sy: 1, angle: 0
});

/** 原始那块自己的坐标（0..w, 0..h）到位图像素坐标。 */
export const frameMatrix = (f: PixelFrame): Mat => compose(
    translation(f.cx, f.cy),
    compose(rotation(f.angle), compose(scaling(f.sx, f.sy), translation(-f.w / 2, -f.h / 2)))
);

export const sameFrame = (a: PixelFrame, b: PixelFrame): boolean =>
    a.cx === b.cx && a.cy === b.cy && a.sx === b.sx && a.sy === b.sy && a.angle === b.angle;

/** 每个手柄在框里的位置，单位是半个框：(-1,-1) 是左上角。 */
const UNIT: Record<ScaleHandle, Vec> = {
    nw: vec(-1, -1), n: vec(0, -1), ne: vec(1, -1), e: vec(1, 0),
    se: vec(1, 1), s: vec(0, 1), sw: vec(-1, 1), w: vec(-1, 0)
};

/** 八个手柄在位图像素坐标里的位置。 */
export const frameHandles = (f: PixelFrame): Record<ScaleHandle, Vec> => {
    const m = frameMatrix(f);
    const out = {} as Record<ScaleHandle, Vec>;
    for (const key of Object.keys(UNIT) as ScaleHandle[]) {
        const u = UNIT[key];
        out[key] = apply(m, vec((u.x + 1) * f.w / 2, (u.y + 1) * f.h / 2));
    }
    return out;
};

/** 位图上的一点在不在框里。 */
export const frameHas = (f: PixelFrame, p: Vec): boolean => {
    const inverse = invert(frameMatrix(f));
    if (!inverse) {
        return false;
    }
    const q = apply(inverse, p);
    return q.x >= 0 && q.y >= 0 && q.x <= f.w && q.y <= f.h;
};

/** 框现在是不是正着或者转了整 90°：这时候四条边都能落在像素格线上。 */
const squareOn = (angle: number): boolean => {
    const quarter = angle / (Math.PI / 2);
    return Math.abs(quarter - Math.round(quarter)) < 1e-6;
};

/**
 * 拖一个缩放手柄到 `to`（位图像素坐标）。
 *
 * 跟矢量选择工具同一套规矩（见 transform.ts 的 scaleMatrix）：对面那个手柄不动，
 * `fromCentre` 时中心不动；`uniform` 只对四个角生效。算在框自己没转过的坐标里，
 * 所以转过的框也是沿它自己的边拉，不是沿屏幕的横竖。
 *
 * `whole` 是像素画用的：框没斜着的时候把新尺寸取成整数像素，放大出来每一格一样大。
 */
export const scaleFrame = (
    start: PixelFrame, handle: ScaleHandle, to: Vec,
    opts: {uniform?: boolean; fromCentre?: boolean; whole?: boolean} = {}
): PixelFrame => {
    const u = UNIT[handle];
    const unturn = rotation(-start.angle);
    const p = apply(unturn, vec(to.x - start.cx, to.y - start.cy));
    const hx = (start.w / 2) * start.sx;
    const hy = (start.h / 2) * start.sy;
    const anchor = opts.fromCentre ? vec(0, 0) : vec(-u.x * hx, -u.y * hy);
    const spanX = (u.x * hx) - anchor.x;
    const spanY = (u.y * hy) - anchor.y;
    const freeX = u.x !== 0;
    const freeY = u.y !== 0;

    let fx = freeX && Math.abs(spanX) > 1e-9 ? (p.x - anchor.x) / spanX : 1;
    let fy = freeY && Math.abs(spanY) > 1e-9 ? (p.y - anchor.y) / spanY : 1;
    if (opts.uniform && freeX && freeY) {
        const s = Math.max(Math.abs(fx), Math.abs(fy));
        fx = s * Math.sign(fx || 1);
        fy = s * Math.sign(fy || 1);
    }

    /*
     * 压到零就拉不回来了（框没有宽度可量），也采不出像素。留一点点：至少一个像素宽，
     * 可以再拉开，也可以穿过去翻面。
     */
    const fit = (factor: number, size: number, scale: number): number => {
        const now = size * scale * factor;
        const sign = Math.sign(now || 1);
        const least = opts.whole && squareOn(start.angle) ? Math.max(1, Math.round(Math.abs(now)))
            : Math.max(1, Math.abs(now));
        return (sign * least) / (size * scale);
    };
    if (freeX) {
        fx = fit(fx, start.w, start.sx);
    }
    if (freeY) {
        fy = fit(fy, start.h, start.sy);
    }

    // 不动的那个点还在原处，中心就跟着挪了这么多。
    const shift = apply(rotation(start.angle), vec(anchor.x * (1 - fx), anchor.y * (1 - fy)));
    /*
     * 尺寸和位置都收到 1/64 像素上。拖了很多下和一下拖到位，算出来的框只差浮点的
     * 最后几位，可采样时那几位能让个别像素的取整偏一级 —— 收一下，同一个框就是同一
     * 张图。
     */
    const grid = (n: number): number => Math.round(n * 64) / 64;
    return {
        ...start,
        sx: grid(start.w * start.sx * fx) / start.w,
        sy: grid(start.h * start.sy * fy) / start.h,
        cx: grid(start.cx + shift.x),
        cy: grid(start.cy + shift.y)
    };
};

/** 绕框的中心转：从 `from` 拖到 `to`。`snap` 把角度卡在 15° 的整数倍上。 */
export const rotateFrame = (
    start: PixelFrame, from: Vec, to: Vec, snap = false
): PixelFrame => {
    const a0 = Math.atan2(from.y - start.cy, from.x - start.cx);
    const a1 = Math.atan2(to.y - start.cy, to.x - start.cx);
    let angle = start.angle + (a1 - a0);
    if (snap) {
        const step = Math.PI / 12;
        angle = Math.round(angle / step) * step;
    }
    return {...start, angle};
};

/** 一张图里不透明像素的包围盒；整张都是透明的返回 null。 */
export const opaqueBounds = (canvas: HTMLCanvasElement): Rect | null => {
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return null;
    }
    const {width, height} = canvas;
    const d = ctx.getImageData(0, 0, width, height).data;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        const row = y * width * 4;
        for (let x = 0; x < width; x++) {
            if (d[row + (x * 4) + 3] !== 0) {
                if (x < minX) {
                    minX = x;
                }
                if (x > maxX) {
                    maxX = x;
                }
                if (y < minY) {
                    minY = y;
                }
                if (y > maxY) {
                    maxY = y;
                }
            }
        }
    }
    return maxX < 0 ? null : {x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1};
};

/** 矩形经过矩阵之后占了目标里的哪几格，夹在 0..clip 之内；一格都不占返回 null。 */
const coveredCells = (
    m: Mat, w: number, h: number, clipW: number, clipH: number
): {x0: number; y0: number; x1: number; y1: number} | null => {
    const corners = [vec(0, 0), vec(w, 0), vec(w, h), vec(0, h)].map(p => apply(m, p));
    const xs = corners.map(p => p.x);
    const ys = corners.map(p => p.y);
    // 浮点尾巴：正好落在格线上的边算出来可能多出 1e-12，别为它多扫一行。
    const x0 = Math.max(0, Math.floor(Math.min(...xs) + 1e-6));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) + 1e-6));
    const x1 = Math.min(clipW, Math.ceil(Math.max(...xs) - 1e-6));
    const y1 = Math.min(clipH, Math.ceil(Math.max(...ys) - 1e-6));
    return x1 > x0 && y1 > y0 ? {x0, y0, x1, y1} : null;
};

/**
 * 把一块像素按矩阵采样到目标位图里。
 *
 * `m` 是「这块自己的坐标 → 目标像素坐标」。只算落在 0..clipW × 0..clipH 里的部分：
 * 位图就这么大，画到外面的本来也留不下。
 *
 * 自己逐像素算，不用 `drawImage` 带变换去画：那样画出来的斜边一定抗锯齿，像素画的
 * 硬边会多出一圈半透明的杂色，关掉 imageSmoothing 也只管得了图里面、管不了图的边。
 *
 * `smooth` 为假是最近邻：每个目标像素取它中心落在的那个源像素，颜色一个都不会多。
 * 为真是双线性，在预乘过透明度的颜色上插值（不预乘的话，透明像素里没意义的颜色会
 * 渗进边缘，出黑边）；缩小时一个目标像素里多采几个点取平均，不然细线会断。
 */
export const resamplePiece = (
    src: ImageData, m: Mat, smooth: boolean, clipW: number, clipH: number
): {image: ImageData; x: number; y: number} | null => {
    const inverse = invert(m);
    const cells = coveredCells(m, src.width, src.height, clipW, clipH);
    if (!inverse || !cells) {
        return null;
    }
    const {x0, y0, x1, y1} = cells;
    const outW = x1 - x0;
    const outH = y1 - y0;
    const out = new ImageData(outW, outH);
    const from = src.data;
    const into = out.data;
    const sw = src.width;
    const sh = src.height;

    if (!smooth) {
        for (let y = 0; y < outH; y++) {
            const py = y0 + y + 0.5;
            let u = (inverse.a * (x0 + 0.5)) + (inverse.c * py) + inverse.e;
            let v = (inverse.b * (x0 + 0.5)) + (inverse.d * py) + inverse.f;
            let o = y * outW * 4;
            for (let x = 0; x < outW; x++, o += 4, u += inverse.a, v += inverse.b) {
                // 加一点点再取整：整数倍放大时中心正好压在源像素的边上，浮点误差别让它偏到隔壁去。
                const ix = Math.floor(u + 1e-7);
                const iy = Math.floor(v + 1e-7);
                if (ix < 0 || iy < 0 || ix >= sw || iy >= sh) {
                    continue;
                }
                const i = ((iy * sw) + ix) * 4;
                into[o] = from[i];
                into[o + 1] = from[i + 1];
                into[o + 2] = from[i + 2];
                into[o + 3] = from[i + 3];
            }
        }
        return {image: out, x: x0, y: y0};
    }

    // 一个目标像素在源里跨多少格，决定要不要多采几个点。最多 3×3，再多不值那个时间。
    const stretch = Math.max(Math.hypot(inverse.a, inverse.b), Math.hypot(inverse.c, inverse.d));
    const taps = Math.max(1, Math.min(3, Math.ceil(stretch - 0.01)));
    const acc = [0, 0, 0, 0];
    const tap = (u: number, v: number): void => {
        const fx = u - 0.5;
        const fy = v - 0.5;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const tx = fx - ix;
        const ty = fy - iy;
        for (let k = 0; k < 4; k++) {
            const px = ix + (k & 1);
            const py = iy + (k >> 1);
            if (px < 0 || py < 0 || px >= sw || py >= sh) {
                continue;
            }
            const weight = ((k & 1) ? tx : 1 - tx) * ((k >> 1) ? ty : 1 - ty);
            if (weight <= 0) {
                continue;
            }
            const i = ((py * sw) + px) * 4;
            const alpha = from[i + 3] * weight;
            acc[0] += from[i] * alpha;
            acc[1] += from[i + 1] * alpha;
            acc[2] += from[i + 2] * alpha;
            acc[3] += alpha;
        }
    };
    for (let y = 0; y < outH; y++) {
        let o = y * outW * 4;
        for (let x = 0; x < outW; x++, o += 4) {
            acc[0] = 0;
            acc[1] = 0;
            acc[2] = 0;
            acc[3] = 0;
            for (let ty = 0; ty < taps; ty++) {
                const py = y0 + y + ((ty + 0.5) / taps);
                for (let tx = 0; tx < taps; tx++) {
                    const px = x0 + x + ((tx + 0.5) / taps);
                    tap(
                        (inverse.a * px) + (inverse.c * py) + inverse.e,
                        (inverse.b * px) + (inverse.d * py) + inverse.f
                    );
                }
            }
            if (acc[3] <= 0) {
                continue;
            }
            into[o] = Math.round(acc[0] / acc[3]);
            into[o + 1] = Math.round(acc[1] / acc[3]);
            into[o + 2] = Math.round(acc[2] / acc[3]);
            into[o + 3] = Math.round(acc[3] / (taps * taps));
        }
    }
    return {image: out, x: x0, y: y0};
};

/**
 * 选区跟着像素一起变换。`m` 是「变换前的位图坐标 → 变换后的位图坐标」。
 *
 * 一圈点的把每个点搬过去就行，转过之后还是一圈点。遮罩（魔棒、反选）没有点可搬，
 * 按最近邻重新采一张：遮罩只有选中 / 没选中两种值，不存在插值。落到位图外面的部分
 * 不要了；整块都出去了返回 null。
 */
export const transformRegion = (
    region: Region, m: Mat, clipW: number, clipH: number
): Region | null => {
    if (!isMaskRegion(region)) {
        return region.map(p => apply(m, p));
    }
    // 遮罩的格子 (i, j) 在位图里是 (i + x, j + y)。
    const local = compose(m, translation(region.x, region.y));
    const inverse = invert(local);
    // 只扫选中的那些格子变过去之后占的范围：魔棒的遮罩跟整张位图一样大，选中的常常只是一小块。
    const box = regionBounds(region);
    const cells = coveredCells(
        compose(m, translation(box.x, box.y)), box.width, box.height, clipW, clipH);
    if (!inverse || !cells) {
        return null;
    }
    const {x0, y0, x1, y1} = cells;
    const width = x1 - x0;
    const height = y1 - y0;
    const mask = new Uint8Array(width * height);
    let any = false;
    for (let y = 0; y < height; y++) {
        const py = y0 + y + 0.5;
        let u = (inverse.a * (x0 + 0.5)) + (inverse.c * py) + inverse.e;
        let v = (inverse.b * (x0 + 0.5)) + (inverse.d * py) + inverse.f;
        for (let x = 0; x < width; x++, u += inverse.a, v += inverse.b) {
            const ix = Math.floor(u + 1e-7);
            const iy = Math.floor(v + 1e-7);
            if (ix < 0 || iy < 0 || ix >= region.width || iy >= region.height) {
                continue;
            }
            if (region.mask[(iy * region.width) + ix]) {
                mask[(y * width) + x] = 1;
                any = true;
            }
        }
    }
    if (!any) {
        return null;
    }
    const out: MaskRegion = {kind: 'mask', width, height, mask, x: x0, y: y0};
    return out;
};
