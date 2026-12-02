import {Rect, Vec} from './geom';
import {Region, regionPath} from './raster';

/**
 * 画笔引擎：一笔从按下到抬起的整个过程。
 *
 * 老写法是每来一个指针事件就在画布上画一条圆头线段。看着能用，问题一堆：快划
 * 时相邻两段的接头有台阶；半透明的笔每段各自叠一层，接头处颜色深一圈；橡皮
 * 也是一段一段擦，边缘同理。市面上的画图软件都是「沿着路径按间距盖印章」，
 * 而且整笔当一层再按不透明度合上去 —— 这里照着做。
 *
 * 三张画布：`base` 是落笔前的样子，`layer` 是这一笔自己（不透明度 1、软边照
 * 画），每次只把脏矩形那一块「base + layer × 不透明度」合回目标画布。橡皮同一
 * 套，只是合上去时用 destination-out。这样每个事件只碰脏矩形，不碰整张图。
 */

export interface StrokeOptions {
    size: number;
    colour: string;
    mode: 'paint' | 'erase';
    /** 像素画：坐标取整、方头、不抗锯齿。 */
    hard: boolean;
    /** 0..1，笔尖从中心到边缘的实心比例；1 是硬边圆。 */
    hardness: number;
    /** 0..1，整笔的不透明度。 */
    opacity: number;
    /** 0..1，稳定器强度：越大越跟不上手，线越顺。 */
    smoothing: number;
    /** 压感笔的压力是否影响粗细。 */
    pressure: boolean;
    clip: Region | null;
    /** 铅笔：一像素对齐的线，没有软边和间距那一套。 */
    pencil?: boolean;
}

export interface StrokePoint {
    x: number;
    y: number;
    /** 0..1；鼠标没有压感时给 1。 */
    pressure: number;
}

/**
 * 笔尖印章，按（大小、软硬、颜色）缓存。
 *
 * 一笔里要盖成百上千个印章，每个都现画一个径向渐变太浪费；缓存的键里带颜色，
 * 是因为印章直接就是带色的 —— 合成时只按 alpha 合，颜色不用再乘一遍。
 */
const stamps = new Map<string, HTMLCanvasElement>();

const stampFor = (size: number, hardness: number, colour: string): HTMLCanvasElement => {
    const d = Math.max(1, Math.ceil(size));
    const key = `${d}|${hardness.toFixed(2)}|${colour}`;
    const had = stamps.get(key);
    if (had) {
        return had;
    }
    const c = document.createElement('canvas');
    // 留一圈余量：渐变的最外一环要有地方落，否则边缘被裁成硬的。
    c.width = d + 2;
    c.height = d + 2;
    const ctx = c.getContext('2d');
    if (ctx) {
        const r = d / 2;
        const cx = r + 1;
        const cy = r + 1;
        if (hardness >= 0.99) {
            ctx.fillStyle = colour;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
        } else {
            /*
             * 从实心半径到边缘按平方衰减，不是线性：线性衰减的笔看着像一团雾，
             * 平方衰减中间厚、边上薄得快，才像画笔而不是喷枪。
             */
            const g = ctx.createRadialGradient(cx, cy, r * hardness, cx, cy, r);
            g.addColorStop(0, colour);
            const rgba = withAlpha(colour);
            g.addColorStop(0.5, rgba(0.35));
            g.addColorStop(1, rgba(0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
        }
    }
    if (stamps.size > 48) {
        const first = stamps.keys().next().value;
        if (first !== undefined) {
            stamps.delete(first);
        }
    }
    stamps.set(key, c);
    return c;
};

/** 把一个 CSS 颜色变成能改 alpha 的函数。 */
const withAlpha = (colour: string): ((a: number) => string) => {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    const ctx = probe.getContext('2d');
    let rgb = [0, 0, 0];
    if (ctx) {
        ctx.fillStyle = colour;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        rgb = [d[0], d[1], d[2]];
    }
    return a => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
};

const unionRect = (a: Rect | null, b: Rect): Rect => {
    if (!a) {
        return b;
    }
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
        x, y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) - y
    };
};

export class StrokeSession {
    private readonly canvas: HTMLCanvasElement;
    private readonly opts: StrokeOptions;
    private readonly base: HTMLCanvasElement;
    private readonly layer: HTMLCanvasElement;
    private readonly into: CanvasRenderingContext2D;
    /** 稳定器滤过之后的位置。 */
    private smooth: Vec | null = null;
    /** 上一个印章落在哪、上次那段没走完的距离。 */
    private last: (Vec & {pressure: number}) | null = null;
    private carry = 0;
    /** 手最后真正在哪，抬手时要补到这儿。 */
    private raw: StrokePoint | null = null;
    /** 这次 add 累出来的脏矩形（画布像素）。 */
    private dirty: Rect | null = null;
    /** 整笔累计的脏矩形，给调用方在抬手时做一次整体刷新用。 */
    public total: Rect | null = null;

    constructor (canvas: HTMLCanvasElement, opts: StrokeOptions) {
        this.canvas = canvas;
        this.opts = opts;
        this.base = document.createElement('canvas');
        this.base.width = canvas.width;
        this.base.height = canvas.height;
        this.base.getContext('2d')?.drawImage(canvas, 0, 0);
        this.layer = document.createElement('canvas');
        this.layer.width = canvas.width;
        this.layer.height = canvas.height;
        const into = this.layer.getContext('2d');
        if (!into) {
            throw new Error('canvas 2d unavailable');
        }
        this.into = into;
    }

    /** 又来了几个点。返回这次改到的画布矩形，没画到东西是 null。 */
    add (points: StrokePoint[]): Rect | null {
        this.dirty = null;
        for (const p of points) {
            this.feed(p);
        }
        return this.flush();
    }

    /** 抬手：稳定器欠下的那一截补上，返回最后一块脏矩形。 */
    finish (): Rect | null {
        this.dirty = null;
        if (this.raw && this.opts.smoothing > 0 && this.smooth) {
            // 直接走到手的位置，别让线停在稳定器落后的地方。
            this.smooth = {x: this.raw.x, y: this.raw.y};
            this.walkTo(this.smooth, this.raw.pressure);
        }
        return this.flush();
    }

    private feed (p: StrokePoint): void {
        this.raw = p;
        if (!this.smooth) {
            this.smooth = {x: p.x, y: p.y};
            this.last = {x: p.x, y: p.y, pressure: p.pressure};
            this.dab(p.x, p.y, p.pressure);
            return;
        }
        /*
         * 指数平滑：位置只朝手的方向走一部分。强度 1 时 k 取 0.08 而不是 0，
         * 否则线永远不动。
         */
        const k = 1 - Math.min(0.92, Math.max(0, this.opts.smoothing));
        this.smooth = {
            x: this.smooth.x + ((p.x - this.smooth.x) * k),
            y: this.smooth.y + ((p.y - this.smooth.y) * k)
        };
        this.walkTo(this.smooth, p.pressure);
    }

    /** 从上一个印章沿直线走到 to，每隔一个间距盖一个。 */
    private walkTo (to: Vec, pressure: number): void {
        const from = this.last;
        if (!from) {
            this.last = {x: to.x, y: to.y, pressure};
            this.dab(to.x, to.y, pressure);
            return;
        }
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.hypot(dx, dy);
        if (length < 1e-6) {
            return;
        }
        if (this.opts.pencil || this.opts.hard) {
            // 像素笔：一格一格走，间距永远是 1，不然斜线上会漏格。
            const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
            for (let i = 1; i <= steps; i++) {
                const t = i / steps;
                this.dab(from.x + (dx * t), from.y + (dy * t), pressure);
            }
            this.last = {x: to.x, y: to.y, pressure};
            return;
        }
        const spacing = Math.max(0.75, this.diameter(pressure) / 4);
        let travelled = this.carry;
        while (travelled + spacing <= length) {
            travelled += spacing;
            const t = travelled / length;
            const p = from.pressure + ((pressure - from.pressure) * t);
            this.dab(from.x + (dx * t), from.y + (dy * t), p);
        }
        // 没走完的那一截留到下一段，不然每个事件的起点都会多盖一个印章。
        this.carry = travelled - length;
        this.last = {x: to.x, y: to.y, pressure};
    }

    private diameter (pressure: number): number {
        const {size} = this.opts;
        if (!this.opts.pressure) {
            return size;
        }
        // 轻轻碰到也得有四分之一粗，否则起笔那一下什么都看不见。
        return size * (0.25 + (0.75 * Math.max(0, Math.min(1, pressure))));
    }

    private dab (x: number, y: number, pressure: number): void {
        const ctx = this.into;
        const d = this.opts.pencil ? this.opts.size : this.diameter(pressure);
        const colour = this.opts.mode === 'erase' ? '#000' : this.opts.colour;
        if (this.opts.pencil || this.opts.hard) {
            /*
             * 先定指针在哪一格，再从那一格往外摊（偶数宽时指针格放左上）——
             * 不管笔尖多大，指针指着的那一格一定被盖住，这是像素画唯一不能破的。
             */
            const s = Math.max(1, Math.round(d));
            const back = Math.floor((s - 1) / 2);
            const px = Math.floor(x) - back;
            const py = Math.floor(y) - back;
            ctx.fillStyle = colour;
            ctx.fillRect(px, py, s, s);
            this.dirty = unionRect(this.dirty, {x: px, y: py, width: s, height: s});
            return;
        }
        const stamp = stampFor(this.opts.size, this.opts.hardness, colour);
        const w = (stamp.width / this.opts.size) * d;
        const px = x - (w / 2);
        const py = y - (w / 2);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(stamp, px, py, w, w);
        this.dirty = unionRect(this.dirty, {
            x: Math.floor(px) - 1, y: Math.floor(py) - 1,
            width: Math.ceil(w) + 3, height: Math.ceil(w) + 3
        });
    }

    /** 把脏矩形那一块合回目标画布。 */
    private flush (): Rect | null {
        const dirty = this.dirty;
        if (!dirty) {
            return null;
        }
        // 夹到画布里；整数边界，不然 drawImage 的源矩形会取到半个像素。
        const x0 = Math.max(0, Math.floor(dirty.x));
        const y0 = Math.max(0, Math.floor(dirty.y));
        const x1 = Math.min(this.canvas.width, Math.ceil(dirty.x + dirty.width));
        const y1 = Math.min(this.canvas.height, Math.ceil(dirty.y + dirty.height));
        if (x1 <= x0 || y1 <= y0) {
            return null;
        }
        const w = x1 - x0;
        const h = y1 - y0;
        const ctx = this.canvas.getContext('2d');
        if (!ctx) {
            return null;
        }
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.clearRect(x0, y0, w, h);
        ctx.drawImage(this.base, x0, y0, w, h, x0, y0, w, h);
        if (this.opts.clip) {
            ctx.clip(regionPath(this.opts.clip));
        }
        ctx.globalAlpha = this.opts.opacity;
        ctx.globalCompositeOperation = this.opts.mode === 'erase' ? 'destination-out' : 'source-over';
        ctx.drawImage(this.layer, x0, y0, w, h, x0, y0, w, h);
        ctx.restore();
        const out = {x: x0, y: y0, width: w, height: h};
        this.total = unionRect(this.total, out);
        return out;
    }
}
