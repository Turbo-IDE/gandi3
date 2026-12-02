import {RasterNode} from './doc';
import {Rect, Vec} from './geom';

/**
 * 位图那一半。
 *
 * 造型里的位图不是另一个编辑器，就是无限画布上的一个节点 —— 双击它进入像素模
 * 式，画笔和橡皮直接落在它自己的像素上，其余一切（位置、缩放、阴影、混合模
 * 式）还是矢量那套。这是这个编辑器和原版 Scratch 最不一样的地方：原版要你先
 * 选「位图模式」还是「矢量模式」，两边的东西不能放在一起。
 *
 * 节点的局部坐标恰好就是像素坐标 —— 位图是从 (0,0) 画到 (width,height) 的，
 * 所以文档点换算到节点局部之后不用再折算一次比例。
 *
 * 画笔那一套（印章、稳定器、压感）在 brush.ts；这里是像素的读写、选区、油漆桶
 * 和形状。
 */

/** 把节点的像素抄进一张可以画的画布。 */
export const toCanvas = (node: RasterNode): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(node.width));
    canvas.height = Math.max(1, Math.round(node.height));
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (ctx) {
        ctx.drawImage(node.image, 0, 0, canvas.width, canvas.height);
    }
    return canvas;
};

/**
 * 换掉一个位图节点的像素。
 *
 * `source` 一并清掉：它记的是「这张图原封不动来自哪个文件」，用来在存回去的时
 * 候原样搬运而不重新编码。像素动过之后那份来源就是假的了，留着会把改动丢掉。
 */
export const withPixels = (
    node: RasterNode, canvas: HTMLCanvasElement
): RasterNode => ({
    ...node,
    image: canvas,
    width: canvas.width,
    height: canvas.height,
    source: undefined,
    // 像素动过就不再是那段动图 / 视频了，见 RasterNode.media
    media: undefined
});

/**
 * 把一张位图重采样成低分辨率的像素画布。
 *
 * 保持长边等于 `size`(短边按比例),用最近邻缩小 —— 每个新像素就是一个大色块,
 * 这才是像素画的画布。画笔在这张小画布上一笔一格,放大到屏幕上就是马赛克风。
 */
export const pixelate = (canvas: HTMLCanvasElement, size: number): HTMLCanvasElement => {
    const long = Math.max(canvas.width, canvas.height);
    const scale = size / Math.max(1, long);
    const w = Math.max(1, Math.round(canvas.width * scale));
    const h = Math.max(1, Math.round(canvas.height * scale));
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d', {willReadFrequently: true});
    if (ctx) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(canvas, 0, 0, w, h);
    }
    return out;
};

/** 空的像素画布:透明的 w×h。 */
export const blankPixels = (w: number, h: number): HTMLCanvasElement => {
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(w));
    out.height = Math.max(1, Math.round(h));
    return out;
};

export type BrushMode = 'paint' | 'erase';

/** 一笔的样子:大小、颜色、软/硬边、不透明度。 */
export interface BrushStyle {
    size: number;
    colour: string;
    mode: BrushMode;
    /** true = 硬边、方头、坐标取整,给像素画用;false = 圆头抗锯齿。 */
    hard?: boolean;
    /** 0..1,整笔的不透明度。 */
    opacity?: number;
}

/* 选区 -------------------------------------------------------------------- */

/**
 * 一块选中的像素范围，两种形状。
 *
 * 选框和套索圈出来的是一圈点（矩形就是四个点），剪、移、删走同一套代码。魔棒
 * 选出来的是一张遮罩：按颜色选中的区域常常带洞、不连通，一圈点表示不了，硬转
 * 成多边形又要处理洞和自相交。所以两种并存，所有用到选区的地方都过下面这几个
 * 函数，不直接碰里面的结构。坐标都是位图自己的像素坐标。
 */
export interface MaskRegion {
    kind: 'mask';
    width: number;
    height: number;
    /** 一字节一像素，1 是选中。尺寸是建它时的位图尺寸。 */
    mask: Uint8Array;
    /** 整块相对位图的偏移：搬动选区时只改这两个数，不重算遮罩。 */
    x: number;
    y: number;
    /* 下面几项是按需算的缓存，改了 mask 要一并清掉；搬动只改偏移，缓存照用。 */
    bounds?: Rect;
    path?: Path2D;
    outline?: Vec[][];
}

export type Region = Vec[] | MaskRegion;

export const isMaskRegion = (region: Region): region is MaskRegion => !Array.isArray(region);

export const rectRegion = (from: Vec, to: Vec): Region => {
    const x0 = Math.min(from.x, to.x);
    const y0 = Math.min(from.y, to.y);
    const x1 = Math.max(from.x, to.x);
    const y1 = Math.max(from.y, to.y);
    return [{x: x0, y: y0}, {x: x1, y: y0}, {x: x1, y: y1}, {x: x0, y: y1}];
};

/** 由遮罩建一块选区；空遮罩返回 null，调用方直接当作「没选中」。 */
export const maskRegion = (
    mask: Uint8Array, width: number, height: number
): MaskRegion | null => {
    const region: MaskRegion = {kind: 'mask', width, height, mask, x: 0, y: 0};
    const box = regionBounds(region);
    return box.width > 0 && box.height > 0 ? region : null;
};

/** 选区是不是空的（圈不出面积）。 */
export const regionEmpty = (region: Region | null | undefined): boolean => {
    if (!region) {
        return true;
    }
    if (isMaskRegion(region)) {
        const box = regionBounds(region);
        return box.width <= 0 || box.height <= 0;
    }
    return region.length < 3;
};

export const regionBounds = (region: Region): Rect => {
    if (isMaskRegion(region)) {
        if (!region.bounds) {
            const {mask, width, height} = region;
            let minX = width;
            let minY = height;
            let maxX = -1;
            let maxY = -1;
            for (let y = 0; y < height; y++) {
                const row = y * width;
                for (let x = 0; x < width; x++) {
                    if (mask[row + x]) {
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
            region.bounds = maxX < 0
                ? {x: 0, y: 0, width: 0, height: 0}
                : {x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1};
        }
        const b = region.bounds;
        return {x: b.x + region.x, y: b.y + region.y, width: b.width, height: b.height};
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of region) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }
    if (!Number.isFinite(minX)) {
        return {x: 0, y: 0, width: 0, height: 0};
    }
    return {x: minX, y: minY, width: maxX - minX, height: maxY - minY};
};

/** 点在不在选区里：多边形用射线法，遮罩直接查表。 */
export const regionHas = (region: Region, p: Vec): boolean => {
    if (isMaskRegion(region)) {
        const x = Math.floor(p.x - region.x);
        const y = Math.floor(p.y - region.y);
        if (x < 0 || y < 0 || x >= region.width || y >= region.height) {
            return false;
        }
        return region.mask[(y * region.width) + x] === 1;
    }
    let inside = false;
    for (let i = 0, j = region.length - 1; i < region.length; j = i++) {
        const a = region[i];
        const b = region[j];
        if ((a.y > p.y) !== (b.y > p.y) &&
            p.x < (((b.x - a.x) * (p.y - a.y)) / (b.y - a.y)) + a.x) {
            inside = !inside;
        }
    }
    return inside;
};

/** 整块选区平移。遮罩只改偏移，缓存都还有效。 */
export const translateRegion = (region: Region, dx: number, dy: number): Region => {
    if (isMaskRegion(region)) {
        return {...region, x: region.x + dx, y: region.y + dy};
    }
    return region.map(q => ({x: q.x + dx, y: q.y + dy}));
};

/**
 * 选区的路径，给 clip / fill 用。
 *
 * 遮罩按行压成一段段矩形；一张大遮罩的路径可能有上万段，所以缓存在选区对象上，
 * 平移时用 Path2D 自带的变换而不是重建。
 */
export const regionPath = (region: Region): Path2D => {
    if (!isMaskRegion(region)) {
        const path = new Path2D();
        region.forEach((p, i) => {
            if (i === 0) {
                path.moveTo(p.x, p.y);
            } else {
                path.lineTo(p.x, p.y);
            }
        });
        path.closePath();
        return path;
    }
    if (!region.path) {
        const path = new Path2D();
        const {mask, width, height} = region;
        for (let y = 0; y < height; y++) {
            const row = y * width;
            let x = 0;
            while (x < width) {
                if (!mask[row + x]) {
                    x++;
                    continue;
                }
                const start = x;
                while (x < width && mask[row + x]) {
                    x++;
                }
                path.rect(start, y, x - start, 1);
            }
        }
        region.path = path;
    }
    if (region.x === 0 && region.y === 0) {
        return region.path;
    }
    const moved = new Path2D();
    moved.addPath(region.path, new DOMMatrix([1, 0, 0, 1, region.x, region.y]));
    return moved;
};

/**
 * 选区的边界线，给覆盖层画蚂蚁线。
 *
 * 多边形就是它自己那一圈。遮罩要把每个选中像素朝外的那几条边收集起来，再首尾
 * 相接连成闭合的圈（外圈和洞各是一圈），连的时候把共线的边合并 —— 不合并的话一
 * 条 500 像素长的直边是 500 段，虚线的相位每段重来一遍，看着像点阵。
 */
export const regionOutline = (region: Region): Vec[][] => {
    if (!isMaskRegion(region)) {
        return [region];
    }
    if (!region.outline) {
        region.outline = traceMask(region.mask, region.width, region.height);
    }
    if (region.x === 0 && region.y === 0) {
        return region.outline;
    }
    return region.outline.map(loop => loop.map(p => ({x: p.x + region.x, y: p.y + region.y})));
};

const traceMask = (mask: Uint8Array, width: number, height: number): Vec[][] => {
    const at = (x: number, y: number): boolean =>
        x >= 0 && y >= 0 && x < width && y < height && mask[(y * width) + x] === 1;
    // 有向边：顺时针绕着选中区域走。键是起点，值是终点（同一起点最多两条边时取任一条即可闭合）。
    const key = (x: number, y: number): number => (y * (width + 1)) + x;
    const edges = new Map<number, number[]>();
    const add = (x0: number, y0: number, x1: number, y1: number): void => {
        const k = key(x0, y0);
        const list = edges.get(k);
        if (list) {
            list.push(key(x1, y1));
        } else {
            edges.set(k, [key(x1, y1)]);
        }
    };
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (!at(x, y)) {
                continue;
            }
            if (!at(x, y - 1)) {
                add(x, y, x + 1, y);
            }
            if (!at(x + 1, y)) {
                add(x + 1, y, x + 1, y + 1);
            }
            if (!at(x, y + 1)) {
                add(x + 1, y + 1, x, y + 1);
            }
            if (!at(x - 1, y)) {
                add(x, y + 1, x, y);
            }
        }
    }
    const loops: Vec[][] = [];
    const unkey = (k: number): Vec => ({x: k % (width + 1), y: Math.floor(k / (width + 1))});
    for (const [startKey] of edges) {
        const first = edges.get(startKey);
        if (!first || first.length === 0) {
            continue;
        }
        const loop: Vec[] = [];
        let k = startKey;
        for (let guard = 0; guard < edges.size + 1; guard++) {
            const outs = edges.get(k);
            if (!outs || outs.length === 0) {
                break;
            }
            const next = outs.pop() as number;
            const p = unkey(k);
            // 共线就把上一个点顶掉：连续的横边或竖边并成一段。
            const n = loop.length;
            if (n >= 2 && ((loop[n - 1].x === loop[n - 2].x && loop[n - 1].x === p.x) ||
                (loop[n - 1].y === loop[n - 2].y && loop[n - 1].y === p.y))) {
                loop[n - 1] = p;
            } else {
                loop.push(p);
            }
            k = next;
            if (k === startKey) {
                break;
            }
        }
        if (loop.length >= 3) {
            loops.push(loop);
        }
    }
    return loops;
};

/**
 * 把选区烧成一张一字节一像素的遮罩。
 *
 * 油漆桶和魔棒是自己在 ImageData 上推进的，用不上画布的 clip —— 所以先让画布
 * 把这圈点填成白的，再读回来当作「这个像素在不在圈里」的查表。
 */
export const regionMask = (
    width: number, height: number, region: Region
): Uint8Array | null => {
    const cover = document.createElement('canvas');
    cover.width = width;
    cover.height = height;
    const ctx = cover.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return null;
    }
    ctx.fillStyle = '#fff';
    ctx.fill(regionPath(region));
    const d = ctx.getImageData(0, 0, width, height).data;
    const out = new Uint8Array(width * height);
    for (let i = 0; i < out.length; i++) {
        out[i] = d[(i * 4) + 3] > 127 ? 1 : 0;
    }
    return out;
};

/** 反选：位图范围内不在选区里的那些。 */
export const invertRegion = (
    region: Region | null, width: number, height: number
): MaskRegion | null => {
    const had = region ? regionMask(width, height, region) : null;
    const out = new Uint8Array(width * height);
    for (let i = 0; i < out.length; i++) {
        out[i] = had && had[i] ? 0 : 1;
    }
    return maskRegion(out, width, height);
};

/**
 * 把选区里的像素抠出来，原处清空。
 *
 * 返回的是一张只有那块内容的小画布，加上它原来在哪儿 —— 这就是「浮动的一块」，
 * 拖到哪儿就贴到哪儿。抠出来的同时原处清空，所以拖动看起来是在搬而不是在复
 * 制；要复制的话调用方自己先留一份。
 */
export const cutRegion = (
    canvas: HTMLCanvasElement, region: Region
): {piece: HTMLCanvasElement; x: number; y: number} | null => {
    const box = regionBounds(region);
    /*
     * 整数的左上角。套索圈出来的边界是小数，按小数平移再 drawImage 会把整块像素
     * 重采样一遍 —— 搬一下选区，里面的线条就糊了。
     */
    const x0 = Math.floor(box.x);
    const y0 = Math.floor(box.y);
    const width = Math.ceil(box.x + box.width) - x0;
    const height = Math.ceil(box.y + box.height) - y0;
    if (width < 1 || height < 1) {
        return null;
    }
    const piece = document.createElement('canvas');
    piece.width = width;
    piece.height = height;
    const into = piece.getContext('2d');
    if (!into) {
        return null;
    }
    // 先按选区形状裁，再把整张图画进来 —— 于是只有选区里的那部分留下。
    into.save();
    into.translate(-x0, -y0);
    into.clip(regionPath(region));
    into.drawImage(canvas, 0, 0);
    into.restore();

    clearRegion(canvas, region);
    return {piece, x: x0, y: y0};
};

export const clearRegion = (canvas: HTMLCanvasElement, region: Region): void => {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }
    ctx.save();
    ctx.clip(regionPath(region));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
};

export const stampPiece = (
    canvas: HTMLCanvasElement, piece: HTMLCanvasElement, x: number, y: number
): void => {
    const ctx = canvas.getContext('2d');
    if (ctx) {
        ctx.drawImage(piece, Math.round(x), Math.round(y));
    }
};

/**
 * 裁剪到选区：只留选区包围盒那一块，圈外的像素清掉。
 *
 * 返回新画布和它在原图里的左上角 —— 调用方要把节点挪过去，画布上的东西才不会
 * 跳位。
 */
export const cropToRegion = (
    canvas: HTMLCanvasElement, region: Region
): {canvas: HTMLCanvasElement; x: number; y: number} | null => {
    const box = regionBounds(region);
    const x = Math.max(0, Math.floor(box.x));
    const y = Math.max(0, Math.floor(box.y));
    const w = Math.min(canvas.width, Math.ceil(box.x + box.width)) - x;
    const h = Math.min(canvas.height, Math.ceil(box.y + box.height)) - y;
    if (w < 1 || h < 1) {
        return null;
    }
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return null;
    }
    ctx.translate(-x, -y);
    ctx.clip(regionPath(region));
    ctx.drawImage(canvas, 0, 0);
    return {canvas: out, x, y};
};

/* 形状 -------------------------------------------------------------------- */

/** 一次落笔的附加样式:软/硬边、不透明度、以及限制范围的选区。 */
export interface DabStyle {
    hard?: boolean;
    opacity?: number;
    clip?: Region | null;
}

/**
 * 硬边(像素)模式下的矩形和椭圆。
 *
 * 不能走 `ctx.rect` / `ctx.ellipse`：那两个一定会抗锯齿，画出来的边是一圈半透
 * 明的灰，在像素画里就是脏边。所以矩形拿四条 `fillRect` 拼，椭圆一行一行算跨
 * 度；描边则是「外圈减内圈」，这样任意线宽都不用去凑路径。
 */
const hardShape = (
    ctx: CanvasRenderingContext2D, kind: 'rect' | 'ellipse',
    x0: number, y0: number, x1: number, y1: number, filled: boolean, width: number
): void => {
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    const t = Math.max(1, Math.round(width));
    if (kind === 'rect') {
        if (filled) {
            ctx.fillRect(x0, y0, w, h);
            return;
        }
        const tw = Math.min(t, w);
        const th = Math.min(t, h);
        ctx.fillRect(x0, y0, w, th);
        ctx.fillRect(x0, y1 - th, w, th);
        ctx.fillRect(x0, y0, tw, h);
        ctx.fillRect(x1 - tw, y0, tw, h);
        return;
    }
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = w / 2;
    const ry = h / 2;
    const irx = rx - t;
    const iry = ry - t;
    for (let py = y0; py < y1; py++) {
        const dy = (py + 0.5 - cy) / ry;
        if (Math.abs(dy) >= 1) {
            continue;
        }
        const half = Math.sqrt(1 - (dy * dy)) * rx;
        const left = Math.round(cx - half);
        const right = Math.round(cx + half);
        const idy = iry > 0 ? (py + 0.5 - cy) / iry : 2;
        if (filled || irx <= 0 || Math.abs(idy) >= 1) {
            ctx.fillRect(left, py, Math.max(1, right - left), 1);
            continue;
        }
        const ihalf = Math.sqrt(1 - (idy * idy)) * irx;
        const ileft = Math.round(cx - ihalf);
        const iright = Math.round(cx + ihalf);
        ctx.fillRect(left, py, Math.max(1, ileft - left), 1);
        ctx.fillRect(iright, py, Math.max(1, right - iright), 1);
    }
};

/** 形状怎么画：只描边、只填充、或两样都要（填充用另一个颜色）。 */
export interface ShapeStyle extends DabStyle {
    fill: boolean;
    stroke: boolean;
    /** 描边颜色；`colour` 是填充色。 */
    strokeColour: string;
    width: number;
}

/** 画一个矩形或椭圆，位图版。 */
export const shapeOn = (
    canvas: HTMLCanvasElement, kind: 'rect' | 'ellipse',
    from: Vec, to: Vec, colour: string, style: ShapeStyle
): void => {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }
    const x = Math.min(from.x, to.x);
    const y = Math.min(from.y, to.y);
    const w = Math.abs(to.x - from.x);
    const h = Math.abs(to.y - from.y);
    ctx.save();
    if (style.clip) {
        ctx.clip(regionPath(style.clip));
    }
    ctx.globalAlpha = style.opacity ?? 1;

    if (style.hard) {
        ctx.imageSmoothingEnabled = false;
        /*
         * 像素模式下量的是「盖住了哪几格」,不是「四个角落在哪」。
         *
         * 原来把两个角各自 Math.round 到最近的格线上,于是从一格的右半边拉到旁边一格
         * 的右半边时,两个角会进到同一条格线,形状整个偏一格 —— 跟笔尖那个「差半格」是
         * 同一个毛病。改成起点那一格到终点那一格闭区间:按下的那一格和松手的那一格一定
         * 都在里面。
         */
        const cx0 = Math.floor(Math.min(from.x, to.x));
        const cy0 = Math.floor(Math.min(from.y, to.y));
        const cx1 = Math.floor(Math.max(from.x, to.x)) + 1;
        const cy1 = Math.floor(Math.max(from.y, to.y)) + 1;
        if (style.fill) {
            ctx.fillStyle = colour;
            hardShape(ctx, kind, cx0, cy0, cx1, cy1, true, style.width);
        }
        if (style.stroke) {
            ctx.fillStyle = style.strokeColour;
            hardShape(ctx, kind, cx0, cy0, cx1, cy1, false, style.width);
        }
        ctx.restore();
        return;
    }

    ctx.beginPath();
    if (kind === 'rect') {
        ctx.rect(x, y, w, h);
    } else {
        ctx.ellipse(x + (w / 2), y + (h / 2), w / 2, h / 2, 0, 0, Math.PI * 2);
    }
    if (style.fill) {
        ctx.fillStyle = colour;
        ctx.fill();
    }
    if (style.stroke) {
        ctx.strokeStyle = style.strokeColour;
        ctx.lineWidth = style.width;
        ctx.stroke();
    }
    ctx.restore();
};

/** 画一条直线，位图版。硬边走一格一格的方块，软边是圆头线段。 */
export const lineOn = (
    canvas: HTMLCanvasElement, from: Vec, to: Vec, colour: string, width: number,
    style: DabStyle
): void => {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }
    ctx.save();
    if (style.clip) {
        ctx.clip(regionPath(style.clip));
    }
    ctx.globalAlpha = style.opacity ?? 1;
    ctx.fillStyle = colour;
    ctx.strokeStyle = colour;
    if (style.hard) {
        ctx.imageSmoothingEnabled = false;
        const s = Math.max(1, Math.round(width));
        const back = Math.floor((s - 1) / 2);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            ctx.fillRect(
                Math.floor(from.x + (dx * t)) - back, Math.floor(from.y + (dy * t)) - back, s, s
            );
        }
        ctx.restore();
        return;
    }
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
};

/* 油漆桶和魔棒 -------------------------------------------------------------- */

const parseColour = (colour: string): [number, number, number, number] => {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    const ctx = probe.getContext('2d');
    if (!ctx) {
        return [0, 0, 0, 255];
    }
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
};

export interface PickOptions {
    /** 0..255，四个通道里最大那个差值不超过它就算同一片。 */
    tolerance: number;
    /** true = 只选和落点连通的那一片；false = 整张图里颜色接近的都算。 */
    contiguous: boolean;
    clip?: Region | null;
}

/**
 * 从落点起，找出「颜色接近」的那些像素，油漆桶和魔棒共用。
 *
 * 连通模式是扫描线填充，不是四方向递归 —— 递归版在一张 1000×1000 的图上会把
 * 调用栈撑爆，而扫描线一次推进一整行，快一个数量级，栈也只存行的起点。
 *
 * 容差比的是四个通道的最大差值，不是欧氏距离：一张 JPEG 的纯色块里相邻像素
 * 差一两级是常事，用最大差值来卡更符合「看起来是同一个颜色」这件事。
 */
export const pickPixels = (
    image: ImageData, at: Vec, opts: PickOptions
): {mask: Uint8Array; count: number} | null => {
    const {width, height, data} = image;
    const startX = Math.floor(at.x);
    const startY = Math.floor(at.y);
    if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
        return null;
    }
    const clip = opts.clip ? regionMask(width, height, opts.clip) : null;
    if (clip && !clip[(startY * width) + startX]) {
        return null;
    }
    const at4 = (x: number, y: number): number => ((y * width) + x) * 4;
    const start = at4(startX, startY);
    const want = [data[start], data[start + 1], data[start + 2], data[start + 3]];
    const tolerance = Math.max(0, Math.min(255, opts.tolerance));
    const same = (i: number, px: number): boolean => {
        if (clip && !clip[px]) {
            return false;
        }
        /*
         * 全透明的像素颜色通道是垃圾值：从一片透明出发，只认 alpha 都是 0 的；
         * 反过来从有色出发也不吞透明的。
         */
        if (want[3] === 0 || data[i + 3] === 0) {
            return want[3] === data[i + 3];
        }
        return Math.max(
            Math.abs(data[i] - want[0]),
            Math.abs(data[i + 1] - want[1]),
            Math.abs(data[i + 2] - want[2]),
            Math.abs(data[i + 3] - want[3])
        ) <= tolerance;
    };

    const mask = new Uint8Array(width * height);
    let count = 0;
    if (!opts.contiguous) {
        for (let px = 0; px < mask.length; px++) {
            if (same(px * 4, px)) {
                mask[px] = 1;
                count++;
            }
        }
        return {mask, count};
    }

    const stack: number[] = [startX, startY];
    while (stack.length) {
        const sy = stack.pop() as number;
        const sx = stack.pop() as number;
        if (mask[(sy * width) + sx]) {
            continue;
        }
        let left = sx;
        while (left > 0 && same(at4(left - 1, sy), (sy * width) + left - 1)) {
            left--;
        }
        let right = sx;
        while (right < width - 1 && same(at4(right + 1, sy), (sy * width) + right + 1)) {
            right++;
        }
        for (let x = left; x <= right; x++) {
            mask[(sy * width) + x] = 1;
            count++;
            // 上下两行里还没处理、颜色又对得上的，留作下一轮的种子。
            if (sy > 0 && !mask[((sy - 1) * width) + x] && same(at4(x, sy - 1), ((sy - 1) * width) + x)) {
                stack.push(x, sy - 1);
            }
            if (sy < height - 1 && !mask[((sy + 1) * width) + x] &&
                same(at4(x, sy + 1), ((sy + 1) * width) + x)) {
                stack.push(x, sy + 1);
            }
        }
    }
    return {mask, count};
};

/**
 * 油漆桶。
 *
 * 半透明的一桶要跟底下的颜色混，不是盖掉：getImageData 给的是非预乘的 rgba，
 * 所以照 source-over 的公式自己算一遍 —— 直接乘一下 alpha 会把边上的像素算出
 * 错的颜色。
 */
export const floodFill = (
    canvas: HTMLCanvasElement, at: Vec, colour: string,
    opts: PickOptions & {opacity?: number}
): boolean => {
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return false;
    }
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const picked = pickPixels(image, at, opts);
    if (!picked || picked.count === 0) {
        return false;
    }
    const data = image.data;
    const paint = parseColour(colour);
    const alpha = Math.max(0, Math.min(1, opts.opacity ?? 1));
    const sa = (paint[3] / 255) * alpha;
    const start = ((Math.floor(at.y) * canvas.width) + Math.floor(at.x)) * 4;
    if (sa >= 1 && paint.every((c, i) => c === data[start + i]) && opts.tolerance === 0) {
        return false;
    }
    const {mask} = picked;
    for (let px = 0; px < mask.length; px++) {
        if (!mask[px]) {
            continue;
        }
        const i = px * 4;
        if (sa >= 1) {
            data[i] = paint[0];
            data[i + 1] = paint[1];
            data[i + 2] = paint[2];
            data[i + 3] = paint[3];
            continue;
        }
        const da = data[i + 3] / 255;
        const oa = sa + (da * (1 - sa));
        if (oa <= 0) {
            data[i] = 0;
            data[i + 1] = 0;
            data[i + 2] = 0;
            data[i + 3] = 0;
            continue;
        }
        for (let c = 0; c < 3; c++) {
            data[i + c] = Math.round(
                ((paint[c] * sa) + (data[i + c] * da * (1 - sa))) / oa);
        }
        data[i + 3] = Math.round(oa * 255);
    }
    ctx.putImageData(image, 0, 0);
    return true;
};

/** 魔棒：按颜色圈出一块选区。 */
export const wandRegion = (
    canvas: HTMLCanvasElement, at: Vec, opts: PickOptions
): MaskRegion | null => {
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return null;
    }
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const picked = pickPixels(image, at, opts);
    if (!picked || picked.count === 0) {
        return null;
    }
    return maskRegion(picked.mask, canvas.width, canvas.height);
};

/**
 * 位图上某一点的颜色，取色器用。
 *
 * 全透明的地方返回 null 而不是 `#000000`：那儿本来就没有颜色，返回黑的话点一
 * 下空白处画笔就无声无息变成了黑色，下一笔画出来才发现。
 */
export const sampleAt = (canvas: HTMLCanvasElement, at: Vec): string | null => {
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    const x = Math.floor(at.x);
    const y = Math.floor(at.y);
    if (!ctx || x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) {
        return null;
    }
    const d = ctx.getImageData(x, y, 1, 1).data;
    if (d[3] === 0) {
        return null;
    }
    const hex = (n: number): string => n.toString(16).padStart(2, '0');
    return `#${hex(d[0])}${hex(d[1])}${hex(d[2])}`;
};
