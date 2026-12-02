/*
 * 画波形。
 *
 * 只画，不认识 React，也不接 DOM 事件 —— 一进来就是一个 2D context 和一堆
 * 参数，出去什么都不留。UI 那边（`ui/WaveView.tsx`）负责鼠标、状态和重画时机。
 *
 * 采样从 `peaks.ts` 的金字塔里读，绝不自己扫原始数据（设计文档 §11）。
 *
 * 命中测试要的坐标换算（`frameAtX` / `xAtFrame` / `gainAtY`）从这里导出给 UI 用。
 * UI **不要**自己再算一遍：同一个换算写两份，缩放一改就是两份各错一半，而且
 * 错法还不一样 —— 画出来的选区和鼠标选中的范围差几个像素，是最难查的那种 bug。
 *
 * 颜色一个字面量都没有，全部从传进来的 `Palette` 取（见 render/palette.ts）。
 */

import type {Envelope, Frame, Palette, PeakCache, TimeViewport} from '../model/types';
import {fitCanvas} from './palette';

export interface WaveformOpts {
    peaks: PeakCache;
    view: TimeViewport;
    palette: Palette;
    selection: {from: Frame; to: Frame} | null;
    playhead: Frame | null;
    envelope?: Envelope;
    markers?: {at: Frame; label: string}[];
}

/** 包络节点圆点的半径。UI 拿它做命中测试，别自己写一个 4。 */
export const ENVELOPE_DOT_R = 4;

/** 包络画到离顶边这么远就顶住了，圆点不会被画布边缘切掉一半。 */
const ENVELOPE_PAD = ENVELOPE_DOT_R + 2;

/** 标记三角的半宽和高。 */
const MARKER_W = 5;
const MARKER_H = 8;

/**
 * 标签字体。
 *
 * 这里只能给个字符串常量 —— canvas 不认 CSS 变量，而 tokens.css 里也没有字体族
 * 这一档（字体是从页面继承的）。跟 tokens.css 里的字号（11px）对齐。
 */
const LABEL_FONT = '11px system-ui, -apple-system, "Segoe UI", sans-serif';

/* 每列的 [min,max]，复用一条，别每帧 new 一个几千个元素的数组。 */
let columnScratch = new Float32Array(0);
/* 每列的包络增益，同上。 */
let gainScratch = new Float32Array(0);

/**
 * 把整个波形画一遍。
 *
 * `ctx` 必须已经被 `fitCanvas()` 处理过 —— 坐标是 **CSS 像素**，dpr 由那个
 * 变换负责。宽度取 `o.view.width`，高度由参数给（画布可能只用了一部分高度）。
 *
 * **不填背景**，只 `clearRect`：波形常常叠在别的层上面（频谱描图纸、选区层），
 * 底色交给 CSS。
 *
 * 多声道纵向平分，各画各的；包络和标记是整段的属性，画在整块画布的坐标里，
 * 不跟着声道分。
 */
export const drawWaveform = (
    ctx: CanvasRenderingContext2D, height: number, o: WaveformOpts
): void => {
    const {peaks, view, palette: p} = o;
    const width = Math.max(1, view.width);

    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;

    const lanes = Math.max(1, peaks.channels);
    const laneH = height / lanes;

    selectionFill(ctx, height, o);
    guides(ctx, width, lanes, laneH, p);
    bars(ctx, lanes, laneH, o);
    selectionEdges(ctx, height, o);
    envelope(ctx, height, o);
    playhead(ctx, height, o);
    markers(ctx, width, o);
};

/**
 * 便利入口：自己调 `fitCanvas()` 处理 dpr，再画。
 *
 * 返回补全了 `width` / `dpr` 的视口 —— UI 拿它喂 `frameAtX`，就不用自己去问
 * 画布多宽、dpr 多少了。拿不到 2D context 时返回 null。
 */
export const drawWaveformOn = (
    canvas: HTMLCanvasElement,
    o: Omit<WaveformOpts, 'view'> & {view: {from: Frame; to: Frame}}
): TimeViewport | null => {
    const fit = fitCanvas(canvas);
    if (!fit) {
        return null;
    }
    const view: TimeViewport = {
        from: o.view.from, to: o.view.to, width: fit.width, dpr: fit.dpr
    };
    drawWaveform(fit.ctx, fit.height, {...o, view});
    return view;
};

/* ======================================================================
 * 坐标换算 —— UI 的命中测试也用这几个
 * ==================================================================== */

/** 画布上第 x 个 CSS 像素是第几个采样。可以越界（视口比音频长时）。 */
export const frameAtX = (x: number, view: TimeViewport): Frame =>
    view.from + ((x / Math.max(1, view.width)) * (view.to - view.from));

/** 第 frame 个采样画在第几个 CSS 像素上。 */
export const xAtFrame = (frame: Frame, view: TimeViewport): number => {
    const span = view.to - view.from;
    if (!(span > 0)) {
        return 0;
    }
    return ((frame - view.from) / span) * view.width;
};

/**
 * 增益 v（1 = 原样）画在第几个 CSS 像素高上。
 *
 * 包络占的是上半幅：v=0 在正中间，v=1 在顶上。大于 1 的增益（提升）画到顶就
 * 不再往上走了 —— 值还是那个值，只是画不出去。
 */
export const yAtGain = (v: number, height: number): number => {
    const mid = height / 2;
    const clamped = Math.min(1, Math.max(0, v));
    return mid - (clamped * (mid - ENVELOPE_PAD));
};

/** `yAtGain` 的反函数，拖包络节点用。 */
export const gainAtY = (y: number, height: number): number => {
    const mid = height / 2;
    const reach = mid - ENVELOPE_PAD;
    if (reach <= 0) {
        return 1;
    }
    return Math.min(1, Math.max(0, (mid - y) / reach));
};

/**
 * 折线在 t（0~1，整段的百分之几）处的增益。
 *
 * 和 `model/clip.ts` 的 `envelopeAt` 是同一套语义 —— 那个文件还没写，这里先
 * 自带一份，整合时应该只留一份（见交付说明）。所见即所得的前提是画的时候和
 * 播放的时候用的是同一条曲线。
 */
export const envelopeGain = (env: Envelope | undefined, t: number): number => {
    const points = env?.points;
    if (!points || !points.length) {
        return 1;
    }
    if (t <= points[0].t) {
        return points[0].v;
    }
    const last = points[points.length - 1];
    if (t >= last.t) {
        return last.v;
    }
    for (let i = 1; i < points.length; i++) {
        const b = points[i];
        if (t <= b.t) {
            const a = points[i - 1];
            const span = b.t - a.t;
            return span > 0 ? a.v + (((t - a.t) / span) * (b.v - a.v)) : b.v;
        }
    }
    return last.v;
};

/* ======================================================================
 * 各层
 * ==================================================================== */

const guides = (
    ctx: CanvasRenderingContext2D, width: number, lanes: number, laneH: number, p: Palette
): void => {
    // 中线和声道分隔线是同一条路径的两组线段：一次 stroke，不是每条一次。
    ctx.strokeStyle = p.grid;
    ctx.beginPath();
    for (let i = 0; i < lanes; i++) {
        const mid = Math.round((i + 0.5) * laneH) + 0.5;
        ctx.moveTo(0, mid);
        ctx.lineTo(width, mid);
    }
    ctx.stroke();

    if (lanes > 1) {
        ctx.strokeStyle = p.line;
        ctx.beginPath();
        for (let i = 1; i < lanes; i++) {
            const y = Math.round(i * laneH) + 0.5;
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
        }
        ctx.stroke();
    }
};

const bars = (
    ctx: CanvasRenderingContext2D, lanes: number, laneH: number, o: WaveformOpts
): void => {
    const {peaks, view} = o;
    const columns = Math.max(1, Math.floor(view.width));
    if (columnScratch.length < columns * 2) {
        columnScratch = new Float32Array(columns * 2);
    }
    const cols = columnScratch;
    const gains = gainColumns(o, columns);
    const amp = Math.max(1, (laneH / 2) - 1);

    // 所有声道的所有竖线收进**一条**路径，最后 stroke 一次。每列一次 stroke
    // 是一千多次状态切换加一千多次光栅化提交，这是这张图最贵的地方。
    ctx.strokeStyle = o.palette.accent;
    ctx.beginPath();
    for (let ch = 0; ch < lanes; ch++) {
        peaks.read(ch, view.from, view.to, columns, cols);
        const mid = ((ch + 0.5) * laneH);
        for (let c = 0; c < columns; c++) {
            const g = gains ? gains[c] : 1;
            const hi = cols[(c * 2) + 1] * g;
            const lo = cols[c * 2] * g;
            let y0 = mid - (hi * amp);
            let y1 = mid - (lo * amp);
            // 静音段两头一样高，什么都画不出来。给它半个像素，让静音看得见。
            if (y1 - y0 < 1) {
                const centre = (y0 + y1) / 2;
                y0 = centre - 0.5;
                y1 = centre + 0.5;
            }
            // +0.5 落在像素中心：不加的话 1px 的线跨两列，糊成 2px 的灰带。
            const x = c + 0.5;
            ctx.moveTo(x, y0);
            ctx.lineTo(x, y1);
        }
    }
    ctx.stroke();
};

/**
 * 每列的包络增益，算一次给所有声道用。
 *
 * 列是按时间单调走的，所以折线段的游标只往前推，不用每列从头找一遍。
 */
const gainColumns = (o: WaveformOpts, columns: number): Float32Array | null => {
    const points = o.envelope?.points;
    if (!points || !points.length) {
        return null;
    }
    if (gainScratch.length < columns) {
        gainScratch = new Float32Array(columns);
    }
    const out = gainScratch;
    const total = Math.max(1, o.peaks.length);
    const per = (o.view.to - o.view.from) / columns;
    for (let c = 0; c < columns; c++) {
        const frame = o.view.from + ((c + 0.5) * per);
        out[c] = envelopeGain(o.envelope, frame / total);
    }
    return out;
};

const selectionFill = (ctx: CanvasRenderingContext2D, height: number, o: WaveformOpts): void => {
    const box = selectionBox(o);
    if (!box) {
        return;
    }
    ctx.fillStyle = o.palette.selection;
    ctx.fillRect(box.a, 0, box.b - box.a, height);
};

const selectionEdges = (ctx: CanvasRenderingContext2D, height: number, o: WaveformOpts): void => {
    const box = selectionBox(o);
    if (!box) {
        return;
    }
    ctx.strokeStyle = o.palette.accent;
    ctx.beginPath();
    for (const x of [box.a, box.b]) {
        // 两条边界线各自贴到像素中心，拖选时才不会一条实一条虚。
        const at = Math.round(x) + 0.5;
        ctx.moveTo(at, 0);
        ctx.lineTo(at, height);
    }
    ctx.stroke();
};

const selectionBox = (o: WaveformOpts): {a: number; b: number} | null => {
    const sel = o.selection;
    if (!sel || sel.from === sel.to) {
        return null;
    }
    const width = Math.max(1, o.view.width);
    const from = Math.min(sel.from, sel.to);
    const to = Math.max(sel.from, sel.to);
    const a = Math.max(0, Math.min(width, xAtFrame(from, o.view)));
    const b = Math.max(0, Math.min(width, xAtFrame(to, o.view)));
    return b > a ? {a, b} : null;
};

const playhead = (ctx: CanvasRenderingContext2D, height: number, o: WaveformOpts): void => {
    if (o.playhead === null) {
        return;
    }
    const x = xAtFrame(o.playhead, o.view);
    if (x < 0 || x > Math.max(1, o.view.width)) {
        return;
    }
    ctx.strokeStyle = o.palette.playhead;
    ctx.beginPath();
    // 播放头必须**锐利**：取整再 +0.5。半个像素的偏移会让它变成两列半亮的
    // 灰线，播放时看起来像在抖。
    const at = Math.round(x) + 0.5;
    ctx.moveTo(at, 0);
    ctx.lineTo(at, height);
    ctx.stroke();
};

const envelope = (ctx: CanvasRenderingContext2D, height: number, o: WaveformOpts): void => {
    const points = o.envelope?.points;
    if (!points || !points.length) {
        return;
    }
    const total = Math.max(1, o.peaks.length);
    const width = Math.max(1, o.view.width);

    ctx.strokeStyle = o.palette.accent;
    ctx.beginPath();
    // 两端各接一段水平线到画布边缘 —— 折线在首末点之外是恒定的（见
    // envelopeGain），画面上也该这么表现，不然看着像"这里没有包络"。
    ctx.moveTo(0, yAtGain(points[0].v, height));
    for (const point of points) {
        ctx.lineTo(xAtFrame(point.t * total, o.view), yAtGain(point.v, height));
    }
    ctx.lineTo(width, yAtGain(points[points.length - 1].v, height));
    ctx.stroke();

    ctx.fillStyle = o.palette.accent;
    for (const point of points) {
        const x = xAtFrame(point.t * total, o.view);
        if (x < -ENVELOPE_DOT_R || x > width + ENVELOPE_DOT_R) {
            continue;
        }
        // 圆点一个一个 fill：节点是个位数，凑一条路径省不下什么，反而看不懂。
        ctx.beginPath();
        ctx.arc(x, yAtGain(point.v, height), ENVELOPE_DOT_R, 0, Math.PI * 2);
        ctx.fill();
    }
};

const markers = (ctx: CanvasRenderingContext2D, width: number, o: WaveformOpts): void => {
    const list = o.markers;
    if (!list || !list.length) {
        return;
    }
    const visible = list.filter(m => {
        const x = xAtFrame(m.at, o.view);
        return x >= -MARKER_W && x <= width + MARKER_W;
    });
    if (!visible.length) {
        return;
    }

    ctx.fillStyle = o.palette.accent;
    ctx.beginPath();
    for (const marker of visible) {
        const x = Math.round(xAtFrame(marker.at, o.view));
        ctx.moveTo(x - MARKER_W, 0);
        ctx.lineTo(x + MARKER_W, 0);
        ctx.lineTo(x, MARKER_H);
        ctx.closePath();
    }
    ctx.fill();

    ctx.fillStyle = o.palette.textDim;
    ctx.font = LABEL_FONT;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    for (const marker of visible) {
        if (!marker.label) {
            continue;
        }
        ctx.fillText(marker.label, Math.round(xAtFrame(marker.at, o.view)) + MARKER_W + 2, 0);
    }
};
