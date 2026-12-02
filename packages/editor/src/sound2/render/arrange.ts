/*
 * 编曲台的绘制与命中测试（ARRANGE-SPEC §2.1）。
 *
 * 主视图是"轨道 × 片段"：一轨一行，行里是一块块圆角的片段，块里画音符缩略图。
 * 和 `render/pianoroll.ts` 一个路子 —— 这里只管**画**和**把像素换算回乐谱坐标**，
 * 不碰 DOM 事件、不引 React。手势在 `ui/ArrangeView.tsx`，但它必须用本文件的
 * `regionAt` / `beatAtX` / `rowAtY` 做换算，不要自己再算一遍：两份坐标换算迟早
 * 会走散，走散的表现是"点不中片段"这种最难查的 bug。
 *
 * 横向的换算直接复用卷帘那两个（`xAtBeat` / `beatAtX`）。它们的入参就是
 * `TimeViewport`，语义和这里完全一样，抄一份过来等于埋一颗定时炸弹：卷帘那边
 * 改了缩放钳制，编曲台就对不上了。
 *
 * 性能纪律（这个项目在这上面栽过三次）：
 *   - **分层**。`layer` 把画面切成"网格 + 轨道底色"和"片段块"两半，UI 再叠一层
 *     播放头/框选框。播放头动的时候片段一笔都不重画。
 *   - **视口剔除**。只画横向落在视口内、纵向落在可见行内的片段。
 *   - **缩略图缓存**。块里那一堆小横线按 (片段的 notes 数组, 块宽, 行高, 墨色)
 *     缓存成一张离屏画布，拖动和滚动时直接 `drawImage`。notes 数组的引用只在
 *     真的改了音符时才变（`model/score.ts` 全是纯函数），所以 WeakMap 挂在它
 *     上面既准确又不会漏内存。
 *   - **底图按 dpr 1 画**（UI 那边 `fitCanvas(canvas, 1)`）。片段块是大面积填充，
 *     代价正比于设备像素数；波形那一层就是栽在这上面（2560×1440 缩放 150% 的屏
 *     一帧 633 ms）。
 *
 * 颜色**一个字面量都没有**，全部从传进来的 `Palette` 取（见 palette.ts 开头）。
 */

import {regionRepeat} from '../model/score';
import {barsInRange} from '../model/time';
import {beatAtX, xAtBeat} from './pianoroll';
import {blend, fade, inkOn, trackColour} from './palette';

import type {Beats, Note, Palette, Region, Score, TimeViewport, Track} from '../model/types';

/* 横向换算就是卷帘那一套，转手给 UI 用，省得它同时 import 两个模块。 */
export {beatAtX, xAtBeat};

/* ======================================================================
 * 参数
 * ==================================================================== */

/** 一轨一行有多高，CSS 像素（ARRANGE-SPEC §2.1）。 */
export const ROW_HEIGHT = 56;

/** 片段块在行内上下各留多少，留出行与行之间那道缝。 */
const ROW_PAD = 4;

/** 块顶上那条写名字的色带有多高。 */
const HEADER_H = 15;

const RADIUS = 5;

/** 块右边缘"可抓来改长度"的宽度，CSS 像素。太窄的块会按自身三分之一收。 */
const EDGE_GRIP_PX = 7;

/** 拍线密到这个间距以下就不画了，和卷帘同一个门槛。 */
const MIN_BEAT_LINE_PX = 14;

/** 小节线的下限比拍线松：小节是最后一层结构，宁可挤一点也别没有。 */
const MIN_BAR_LINE_PX = 4;

/**
 * 缩略图离屏画布的宽度上限。
 *
 * 超过它就不走缓存、直接画 —— 那种情况是"放大到一个片段占了好几屏"，此时屏上
 * 的音符本来就没几个，直接画比维护一张几万像素宽的离屏画布便宜得多。
 */
const TILE_MAX_PX = 2048;

/** 缩略图至少铺开几个半音，免得只有两三个音的片段被拉成三根巨粗的横条。 */
const THUMB_MIN_SPAN = 12;

/** 一个音符的横线最少这么宽，否则十六分音符在缩略图里会消失。 */
const MARK_MIN_W = 2;

/** 一遍重复窄到这个宽度以下就不画缩略图了 —— 画上去只是一团噪点。 */
const REPEAT_MIN_PX = 4;

/** 缩略图缓存每个片段最多留几种尺寸。缩放会连着换尺寸，留太多就是白占内存。 */
const TILE_CACHE_PER_REGION = 4;

/** 画布上的小字。和卷帘标尺同一个字号（UI-SPEC §2 的次要字号 11px）。 */
const SMALL_FONT = '11px system-ui, sans-serif';

/* ======================================================================
 * 参数与坐标换算
 * ==================================================================== */

/**
 * 画哪一层，见 {@link drawArrange}。
 *
 * `'grid'` 是不动的那半边（轨道底色、行分隔线、小节线），`'regions'` 是编辑时
 * 每帧都在动的那半边（片段块）。默认 `'all'` 两层一起画。
 */
export type ArrangeLayer = 'grid' | 'regions' | 'all';

export interface ArrangeOpts {
    score: Score;
    /** 横向视口，单位是拍。 */
    view: TimeViewport;
    palette: Palette;
    /** 画布的 CSS 像素高度。宽度从 `view.width` 取。 */
    height: number;
    /** 纵向滚动了多少 CSS 像素。0 = 第一轨贴着顶边。 */
    scrollY: number;
    /** 行高，CSS 像素。UI 传 {@link ROW_HEIGHT}，留成参数是为了以后能整体缩放。 */
    rowHeight: number;
    /** 当前轨道，那一行底色亮一档。 */
    selectedTrackId?: string | null;
    /** 选中的片段 id。片段 id 全局唯一，所以不用按轨道分组。 */
    selected: ReadonlySet<string>;
    /** 只画其中一层，默认 `'all'`。 */
    layer?: ArrangeLayer;
    /**
     * 一个片段该显示什么音色名。
     *
     * 由 UI 传进来而不是这里自己算：算这个要认 GM 表、出厂乐器表、还要查音色库
     * 里的变体名（`ui/TrackList.tsx` 的 `instrumentName`），而这个文件是**纯画布
     * 渲染器**，不该反过来 import UI 层。不给就不画音色。
     */
    instrumentLabel?: (region: Region) => string;
    /**
     * 这个片段点名要的变体，当前音色库里没有。
     *
     * 真就把那个圆点画成警示色 —— 声音照样出得来，只是不是文件本来要的那个。
     */
    instrumentFallback?: (region: Region) => boolean;
    /**
     * 音频片段的波形峰值，每列一个 0~1。
     *
     * 由 UI 算好递进来 —— 取波形要读 VM 解码出来的 AudioBuffer，而这个文件是
     * 纯画布渲染器，不该认识 VM。拿不到就返回 null，那时候画一条中线。
     */
    audioPeaks?: (region: Region, columns: number) => Float32Array | number[] | null;
    /**
     * 音频片段的淡入淡出和增益，折算成"占片段的百分之几"。
     *
     * `inAt` 是淡入在哪一比例结束、`outAt` 是淡出从哪一比例开始，都是 0~1。
     * 由 UI 算好递进来：换算要拍↔秒，那要认变速表，而这个文件只画画。
     */
    audioFade?: (region: Region) => {inAt: number; outAt: number; gain: number} | null;
}

/**
 * 一个片段在时间线上真正占多长：重复是播放时展开的，但块要画满。
 *
 * 遍数走 `model/score.ts` 的 `regionRepeat`，不在这里自己 `?? 1` —— 那条"没写
 * 就是一遍、写了也要夹成正整数"的规则只该有一处。
 */
export const regionSpan = (region: Region): Beats =>
    region.length * regionRepeat(region);

/** 第 index 轨那一行的**上边缘** y（CSS 像素，画布上边缘为 0）。可以是负的。 */
export const yAtRow = (index: number, o: ArrangeOpts): number =>
    (index * o.rowHeight) - o.scrollY;

/**
 * y（CSS 像素）落在第几轨。
 *
 * 不钳到轨道数以内 —— 调用方要能区分"落在最后一轨下面的空白上"（返回值越界）
 * 和"落在最后一轨上"，双击空白建片段就靠这个区分。
 */
export const rowAtY = (y: number, o: ArrangeOpts): number =>
    Math.floor((y + o.scrollY) / o.rowHeight);

/** 一个片段块的矩形，CSS 像素。y 用它所在轨道的行号算。 */
export const regionRect = (
    region: Region, row: number, o: ArrangeOpts
): {x0: number; x1: number; y0: number; y1: number} => {
    const top = yAtRow(row, o);
    return {
        x0: xAtBeat(region.at, o.view),
        x1: xAtBeat(region.at + regionSpan(region), o.view),
        y0: top + ROW_PAD,
        y1: (top + o.rowHeight) - ROW_PAD
    };
};

export interface RegionHit {
    trackIndex: number;
    track: Track;
    region: Region;
    /** `'right'` 是右边缘那一小段（拖它改长度，按住 Alt 改重复次数）。 */
    edge: 'body' | 'right';
}

/**
 * 命中测试：(x, y) 上是哪个片段。
 *
 * **从后往前找** —— 同一轨里靠后的片段后画、盖在上面，所以应该先命中。
 *
 * @param x 画布内的 CSS 像素坐标（不是 clientX，UI 自己减掉 boundingRect）
 * @param y 同上
 * @returns 没命中（空白、或者 y 落在最后一轨下面）返回 null
 */
export const regionAt = (x: number, y: number, o: ArrangeOpts): RegionHit | null => {
    const row = rowAtY(y, o);
    const track = o.score.tracks[row];
    if (!track || x < 0 || x > o.view.width) {
        return null;
    }
    for (let i = track.regions.length - 1; i >= 0; i--) {
        const region = track.regions[i];
        const r = regionRect(region, row, o);
        if (x < r.x0 || x > r.x1 || y < r.y0 || y > r.y1) {
            continue;
        }
        // 块太窄时抓手收到自身的三分之一，保证再窄也留得下"拖动"的区域。
        const grip = Math.min(EDGE_GRIP_PX, Math.max(0, (r.x1 - r.x0) / 3));
        return {trackIndex: row, track, region, edge: x >= r.x1 - grip ? 'right' : 'body'};
    }
    return null;
};

/**
 * 框选：矩形碰到的全部片段。
 *
 * 用"碰到"而不是"整块包住"—— 框选一长条鼓循环时没人会把框拉满整个屏幕。
 *
 * @returns 片段 id 和它所在的轨道 id，按轨道顺序、片段顺序排列
 */
export const regionsInRect = (
    x0: number, y0: number, x1: number, y1: number, o: ArrangeOpts
): {trackId: string; regionId: string}[] => {
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    const out: {trackId: string; regionId: string}[] = [];
    const first = Math.max(0, rowAtY(top, o));
    const last = Math.min(o.score.tracks.length - 1, rowAtY(bottom, o));
    for (let row = first; row <= last; row++) {
        const track = o.score.tracks[row];
        for (const region of track.regions) {
            const r = regionRect(region, row, o);
            if (r.x1 >= left && r.x0 <= right && r.y1 >= top && r.y0 <= bottom) {
                out.push({trackId: track.id, regionId: region.id});
            }
        }
    }
    return out;
};

/* ======================================================================
 * 主绘制
 * ==================================================================== */

/**
 * 画一整屏编曲台。
 *
 * `ctx` 必须已经被 `palette.ts` 的 `fitCanvas()` 处理过（它负责 dpr 并且
 * `setTransform` 成 CSS 像素坐标系），本函数里所有坐标都是 CSS 像素。尺寸从
 * `o.view.width` 和 `o.height` 取，不读 `ctx.canvas` —— 那是 dpr 放大过的。
 *
 * 从下往上的层序：轨道底色 → 行分隔线 → 小节/拍线 → 片段块。
 *
 * `o.layer` 把这一串切成两半，让 UI 用叠起来的画布：
 *   - `'grid'`：只跟视口、轨道数、当前轨有关，编辑片段时一帧都不重画；
 *   - `'regions'`：**不铺任何不透明底、也不 `clearRect`**，所以叠在 grid 层上面
 *     是透的。清屏是 UI 的事（每帧自己 `clearRect` 一次再调这里），这样"同一张
 *     画布上先画 grid 再画 regions"和一次 `'all'` 的结果逐像素相同。
 *
 * 播放头和框选框都不在这里 —— 它们在 UI 的第三层（真实 dpr），见
 * {@link drawArrangeOverlay}。
 */
export const drawArrange = (ctx: CanvasRenderingContext2D, o: ArrangeOpts): void => {
    if (o.view.width <= 0 || o.height <= 0) {
        return;
    }
    const layer = o.layer ?? 'all';
    ctx.save();
    if (layer !== 'regions') {
        drawRows(ctx, o);
        drawGrid(ctx, o);
    }
    if (layer !== 'grid') {
        drawRegions(ctx, o);
    }
    ctx.restore();
};

/* ======================================================================
 * 1. 轨道底色与网格
 * ==================================================================== */

const drawRows = (ctx: CanvasRenderingContext2D, o: ArrangeOpts): void => {
    const p = o.palette;
    const w = o.view.width;

    // 轨道用完之后下面那块是"没有内容"的凹槽，比行底色暗一档 —— 一眼看得出
    // 曲子只有三轨，而不是"下面还有很多空轨道"。
    // 先擦再铺：背景图主题下 p.bg 是带 alpha 的色，直接铺会在上一遍之上叠加，滚几次就越来越实。
    ctx.clearRect(0, 0, w, o.height);
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, o.height);

    const first = Math.max(0, rowAtY(0, o));
    const last = Math.min(o.score.tracks.length - 1, rowAtY(o.height, o));
    if (last < first) {
        return;
    }

    ctx.fillStyle = p.panel;
    for (let row = first; row <= last; row++) {
        ctx.fillRect(0, yAtRow(row, o), w, o.rowHeight);
    }

    // 当前轨薄薄铺一层强调色。用强调色不用 text 混白：浅色主题下 text 是深的，
    // 混上去反而变暗，方向会跟着主题翻。
    if (o.selectedTrackId) {
        ctx.fillStyle = fade(p.accent, 0.07);
        for (let row = first; row <= last; row++) {
            if (o.score.tracks[row].id === o.selectedTrackId) {
                ctx.fillRect(0, yAtRow(row, o), w, o.rowHeight);
            }
        }
    }

    // 行分隔线：一次 beginPath 收完，一次 stroke。一条线一次 stroke 是这类画布
    // 最常见的性能事故 —— 路径提交的固定开销远大于一条线段本身。
    ctx.beginPath();
    for (let row = first; row <= last + 1; row++) {
        const y = Math.round(yAtRow(row, o)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = p.line;
    ctx.stroke();
};

/**
 * 小节线和拍线。
 *
 * 只画这两层：编曲台上人是按小节想事情的，八分线以下画出来只是噪点，而对齐靠
 * 的是吸附，不是画满格子。
 */
const drawGrid = (ctx: CanvasRenderingContext2D, o: ArrangeOpts): void => {
    const p = o.palette;
    const h = o.height;
    const bars = barsInRange(o.score.meter, o.view.from, o.view.to);
    const pxPerBeat = xAtBeat(1, o.view) - xAtBeat(0, o.view);

    ctx.lineWidth = 1;

    if (pxPerBeat >= MIN_BEAT_LINE_PX) {
        ctx.beginPath();
        for (const bar of bars) {
            for (let beat = 1; beat < bar.per; beat++) {
                // +0.5 对齐像素中心，否则 1px 的线会被摊成两列半亮的像素。
                const x = Math.round(xAtBeat(bar.beats + beat, o.view)) + 0.5;
                if (x >= 0 && x <= o.view.width) {
                    ctx.moveTo(x, 0);
                    ctx.lineTo(x, h);
                }
            }
        }
        ctx.strokeStyle = p.grid;
        ctx.stroke();
    }

    if (pxPerBeat * (bars[0]?.per ?? 4) < MIN_BAR_LINE_PX) {
        return;
    }
    /*
     * 隔一小节铺一层极淡的底，再把小节线画得比拍线亮一档（反馈 #365）。
     *
     * 只靠一根根细线时，小节线和拍线差不多重，画面一翻页就数不清现在在第几小节；
     * 深浅相间的条带是编曲软件通用的读法，余光就数得出来。偶数小节（第 2、4…）铺，
     * 跟标尺上的小节号对得上。
     */
    ctx.fillStyle = p.barBand;
    for (const bar of bars) {
        if (bar.bar % 2 === 1) {
            const a = Math.round(xAtBeat(bar.beats, o.view));
            const b = Math.round(xAtBeat(bar.beats + bar.per, o.view));
            ctx.fillRect(a, 0, b - a, h);
        }
    }
    ctx.beginPath();
    for (const bar of bars) {
        const x = Math.round(xAtBeat(bar.beats, o.view)) + 0.5;
        if (x >= 0 && x <= o.view.width) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
        }
    }
    ctx.strokeStyle = p.bar;
    ctx.stroke();

    /*
     * 标记的分段线：从标尺一直下来贯穿整块画布。
     *
     * 没有它的话标记只是标尺上的一枚装饰 —— 编曲时你想知道的是"副歌从哪一列
     * 开始"，那条线才是答案。画得很淡（比小节线略强一点点），它是参考线不是
     * 内容，不该盖过片段。
     */
    const marks = o.score.markers;
    if (marks?.length) {
        ctx.beginPath();
        for (const mark of marks) {
            const x = Math.round(xAtBeat(mark.at, o.view)) + 0.5;
            if (x >= 0 && x <= o.view.width) {
                ctx.moveTo(x, 0);
                ctx.lineTo(x, h);
            }
        }
        ctx.strokeStyle = fade(p.accent, 0.32);
        ctx.stroke();
    }
};

/* ======================================================================
 * 2. 片段块
 * ==================================================================== */

/** 视口剔除：横向出了 [from, to] 的片段一律不画。纵向剔除在循环的边界上做。 */
const visible = (region: Region, o: ArrangeOpts): boolean =>
    region.at + regionSpan(region) >= o.view.from && region.at <= o.view.to;

const drawRegions = (ctx: CanvasRenderingContext2D, o: ArrangeOpts): void => {
    const first = Math.max(0, rowAtY(0, o));
    const last = Math.min(o.score.tracks.length - 1, rowAtY(o.height, o));
    for (let row = first; row <= last; row++) {
        const track = o.score.tracks[row];
        for (const region of track.regions) {
            if (visible(region, o)) {
                drawRegion(ctx, o, track, region, row);
            }
        }
    }
};

/**
 * 一块片段：圆角矩形，填轨道色，顶上一条写名字的色带，肚子里是音符缩略图。
 *
 * 重复的部分**不复制数据**（`Region.repeat` 是播放时展开的），所以这里把同一张
 * 缩略图贴 n 次，每一遍之间画一道虚线 —— 这就是 Ableton 那种"拉出循环"的读法。
 */
const drawRegion = (
    ctx: CanvasRenderingContext2D, o: ArrangeOpts, track: Track, region: Region, row: number
): void => {
    const p = o.palette;
    const colour = trackColour(p, region.colour ?? track.colour);
    const repeat = regionRepeat(region);
    const r = regionRect(region, row, o);
    const w = r.x1 - r.x0;
    const h = r.y1 - r.y0;
    if (w < 1 || h < 1) {
        return;
    }
    const selected = o.selected.has(region.id);

    ctx.save();
    ctx.beginPath();
    roundRect(ctx, r.x0, r.y0, w, h, RADIUS);
    ctx.clip();

    // 先铺一层不透明的面板色再上轨道色：块是半透明的话底下的小节线会透上来，
    // 一屏片段看着是花的（和卷帘上音符那条规矩同源，见 UI-SPEC §6）。
    ctx.fillStyle = p.panel;
    ctx.fillRect(r.x0, r.y0, w, h);
    ctx.fillStyle = fade(colour, 0.34);
    ctx.fillRect(r.x0, r.y0, w, h);

    const headH = Math.min(HEADER_H, h);
    ctx.fillStyle = fade(colour, 0.6);
    ctx.fillRect(r.x0, r.y0, w, headH);

    // 一遍重复占多宽。缩略图是按"一遍"画的，贴 repeat 次。
    const step = w / repeat;
    const bodyTop = r.y0 + headH;
    const bodyH = r.y1 - bodyTop;

    if (region.audio) {
        // 放音频的片段：肚子里画波形，不画音符。
        if (bodyH >= 4 && w >= 4) {
            drawWave(ctx, o, region, r.x0, bodyTop, w, bodyH);
        }
    } else if (bodyH >= 4 && step >= REPEAT_MIN_PX && region.notes.length > 0) {
        drawThumbs(ctx, o, region, r.x0, bodyTop, step, bodyH, repeat);
    }

    if (repeat > 1 && step >= REPEAT_MIN_PX) {
        // 重复的分隔线用虚线：实线会被读成"这里是两个片段"。
        ctx.beginPath();
        for (let i = 1; i < repeat; i++) {
            const x = Math.round(r.x0 + (step * i)) + 0.5;
            if (x < -1 || x > o.view.width + 1) {
                continue;
            }
            ctx.moveTo(x, r.y0);
            ctx.lineTo(x, r.y1);
        }
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = fade(p.text, 0.35);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    /*
     * 色带的底色要传给 drawLabel：它上面写的字得按底色挑黑白。
     *
     * 头部是 `panel` 上叠 34% 的轨道色再叠 60% 的轨道色，合起来约等于
     * 73% 轨道色压在 panel 上 —— 直接把这个合成色算出来给它。
     */
    drawLabel(ctx, o, region, repeat, r.x0, r.y0, w, headH, blend(p.panel, colour, 0.74));
    ctx.restore();

    // 描边在 clip 之外画，不然线宽会被裁掉一半。选中用 text 不用 accent ——
    // accent 和一号轨道色几乎同色，选中一号轨的片段会看不出描边。
    ctx.beginPath();
    if (selected) {
        roundRect(ctx, r.x0 + 1, r.y0 + 1, w - 2, h - 2, RADIUS);
        ctx.lineWidth = 2;
        ctx.strokeStyle = p.text;
    } else {
        roundRect(ctx, r.x0 + 0.5, r.y0 + 0.5, w - 1, h - 1, RADIUS);
        ctx.lineWidth = 1;
        ctx.strokeStyle = fade(colour, 0.9);
    }
    ctx.stroke();
};

/**
 * 块顶上那一行字：片段名 + 音色 + `×n`。
 *
 * ## 为什么音色要画在块上
 *
 * 音色可以是**片段级**的（`Region.instrument`），一条轨上前后两块可能是两个
 * 乐器 —— 那时候轨道头上写的那个名字只对第一块成立。而 MIDI 导进来的片段
 * 根本没有名字，块上原来是一片空白，用户完全不知道哪块是什么。
 *
 * 排版规矩：`片段名 · 音色`。片段自己指定了音色时，音色**画成强调色**，
 * 因为那才是"这块和别的不一样"的那条信息；跟着轨道走的画成暗色，只是提醒。
 *
 * **放不下就按重要性依次丢**（UI-SPEC 铁律 3：文字永远不许被截断）。丢的顺序
 * 取决于哪一条更值钱：片段自己指定了音色，就先保音色；跟着轨道的，先保名字。
 * 省略号在这么小的块上除了脏没有别的作用，全名由 UI 挂在容器的 `title` 上兜住。
 */
const drawLabel = (
    ctx: CanvasRenderingContext2D, o: ArrangeOpts, region: Region,
    repeat: number, x: number, y: number, w: number, headH: number,
    /** 头部色带的实际底色。字的黑白按它挑。 */
    band: string
): void => {
    if (headH < 10) {
        return;
    }
    ctx.font = SMALL_FONT;
    ctx.textBaseline = 'middle';
    const middle = y + (headH / 2);
    let room = w - 8;

    if (repeat > 1) {
        const tag = `×${repeat}`;
        const tagW = ctx.measureText(tag).width;
        if (tagW + 8 <= room) {
            ctx.fillStyle = fade(o.palette.text, 0.7);
            ctx.textAlign = 'right';
            ctx.fillText(tag, x + w - 4, middle);
            room -= tagW + 6;
        }
    }

    /*
     * 这一段单独指定了音色的话，名字前面点一个小点。
     *
     * 点比字先画、也比字先保：块窄到一个字都放不下时，它仍然在说"这一段和别的
     * 不一样"。
     */
    const own = !!region.instrument;
    const fellBack = o.instrumentFallback?.(region) ?? false;
    let left = x + 4;
    if ((own || fellBack) && room >= 10) {
        const r = 2.5;
        // 退回了就画成警示色：同一个圆点，不同的话。
        ctx.fillStyle = fellBack ? o.palette.danger : inkOn(band);
        ctx.beginPath();
        ctx.arc(left + r, middle, r, 0, Math.PI * 2);
        ctx.fill();
        left += (r * 2) + 4;
        room -= (r * 2) + 4;
    }

    const name = region.name?.trim() ?? '';
    const inst = o.instrumentLabel?.(region) ?? '';
    ctx.textAlign = 'left';

    /** 画一段，画得下返回它占的宽度，画不下返回 null。 */
    const put = (t: string, colour: string, at: number, budget: number): number | null => {
        const w2 = ctx.measureText(t).width;
        if (w2 > budget) {
            return null;
        }
        ctx.fillStyle = colour;
        ctx.fillText(t, at, middle);
        return w2;
    };

    /*
     * 字的黑白按**色带的底色**挑，不用调色板里那个固定的文字色。
     *
     * 色带跟着轨道色走，蓝绿橙紫亮度差很远 —— 固定文字色一定会在其中几种上
     * 糊掉。用户报的"有点看不清"就是：强调蓝的字画在蓝色块上。
     */
    const nameColour = inkOn(band);
    /*
     * 跟着轨道走的音色淡一档：它是提醒，不是这一块的新信息。
     *
     * 但**块上只有它一个字的时候不许淡**（片段没名字，MIDI 导进来的全是这样）
     * ——淡的前提是旁边有个更重要的东西衬着，只有它一个还淡，那就只是看不清。
     */
    const instColour = inkOn(band, own || !name ? 1 : 0.72);
    const sep = ' · ';

    if (name && inst) {
        const both = ctx.measureText(name + sep + inst).width;
        if (both <= room) {
            const a1 = put(name, nameColour, left, room) ?? 0;
            const a2 = put(sep, inkOn(band, 0.45), left + a1, room - a1) ?? 0;
            put(inst, instColour, left + a1 + a2, room - a1 - a2);
        } else if (own) {
            // 自己指定的音色比片段名值钱：名字是用户随手起的，音色决定它怎么响。
            put(inst, instColour, left, room);
        } else {
            put(name, nameColour, left, room);
        }
    } else if (name) {
        put(name, nameColour, left, room);
    } else if (inst) {
        put(inst, instColour, left, room);
    }
    ctx.textAlign = 'left';
};

/**
 * 音频片段肚子里那条波形。
 *
 * 峰值由 UI 递进来（`ArrangeOpts.audioPeaks`）—— 取波形要读 VM 的解码结果，
 * 而这个文件是纯画布渲染器。拿不到就画一条中线：那说明音频还没解码好，或者
 * 引用的那个声音被删了；画一条线比留一块空白诚实。
 */
const drawWave = (
    ctx: CanvasRenderingContext2D, o: ArrangeOpts, region: Region,
    x: number, y: number, w: number, h: number
): void => {
    const mid = y + (h / 2);
    const peaks = o.audioPeaks?.(region, Math.max(1, Math.round(w)));
    ctx.fillStyle = fade(o.palette.text, 0.62);
    if (!peaks || !peaks.length) {
        ctx.fillRect(x, Math.round(mid) - 0.5, w, 1);
        return;
    }
    /*
     * 一列一根竖线，高度是那一列的峰值。
     *
     * 不画包络的填充多边形：一块几十像素宽的片段上，多边形的两条边会糊成一坨，
     * 而竖线在任何宽度下都读得出"这里响那里不响"。
     *
     * **按比例取样，不是逐个取**。峰值那边为了不白算会封顶（一段三分钟的音频
     * 算两千列足够了），而块可能有好几千像素宽 —— 逐个取的话画完前两千列就
     * 没数据了，后面全是平的。用户报的"后面的频谱全是空"就是这个。
     */
    const cols = Math.max(1, Math.round(w));
    const half = (h / 2) - 1;
    /*
     * 淡入淡出**画进波形本身**，不另画一条斜线。
     *
     * 别的编曲软件是在块上叠一个三角形的遮罩，那在我们这种半透明块上会糊成
     * 一片。直接按包络缩每一列的高度，读起来就是"这一段确实是轻轻进来的"，
     * 而且和实际听到的一致。
     */
    const shape = o.audioFade?.(region);
    for (let i = 0; i < cols; i++) {
        const at = Math.min(peaks.length - 1, Math.floor((i * peaks.length) / cols));
        let v = Math.max(0, Math.min(1, peaks[at]));
        if (shape) {
            const t = i / cols;
            if (shape.inAt > 0 && t < shape.inAt) {
                v *= t / shape.inAt;
            }
            if (shape.outAt < 1 && t > shape.outAt) {
                v *= (1 - t) / (1 - shape.outAt);
            }
            v *= shape.gain;
        }
        const tall = Math.max(1, v * half);
        ctx.fillRect(x + i, mid - tall, 1, tall * 2);
    }
};

/**
 * 把一遍缩略图贴 repeat 次。
 *
 * 贴图而不是每遍重画音符：一段四小节的鼓循环拉到 64 遍，重画就是六十四倍的
 * 路径提交，而它们逐像素是同一张图。
 */
const drawThumbs = (
    ctx: CanvasRenderingContext2D, o: ArrangeOpts, region: Region,
    x: number, y: number, step: number, h: number, repeat: number
): void => {
    const mark = fade(o.palette.text, 0.78);
    const tileW = Math.min(TILE_MAX_PX, Math.round(step));
    const tileH = Math.round(h);
    const tile = tileW === Math.round(step)
        ? thumbTile(region, tileW, tileH, mark)
        : null;

    for (let i = 0; i < repeat; i++) {
        const left = x + (step * i);
        if (left > o.view.width || left + step < 0) {
            continue;   // 这一遍整个在屏幕外
        }
        if (tile) {
            ctx.drawImage(tile, Math.round(left), Math.round(y));
        } else {
            // 一遍宽到离屏画布装不下：此时屏上的音符本来就没几个，直接画更便宜。
            paintNotes(ctx, region, left, y, step, h, mark);
        }
    }
};

/* ======================================================================
 * 3. 缩略图缓存
 * ==================================================================== */

/*
 * 缓存挂在 `region.notes` 这个数组上。
 *
 * `model/score.ts` 全是纯函数，没被碰过的片段保持原来的 notes 数组 —— 于是
 * "引用没变"就等于"音符没变"，这是最准确也最便宜的失效判据。WeakMap 保证片段
 * 被删掉之后缓存跟着走，不用谁去清。
 *
 * 内层按 (宽, 高, 墨色) 分：拖动和滚动时这三样都不变，直接命中；缩放会连着换
 * 尺寸，所以留几张就淘汰最老的。
 */
const tiles = new WeakMap<Note[], Map<string, HTMLCanvasElement | null>>();

const thumbTile = (
    region: Region, w: number, h: number, mark: string
): HTMLCanvasElement | null => {
    if (w < 2 || h < 2) {
        return null;
    }
    let cache = tiles.get(region.notes);
    if (!cache) {
        cache = new Map();
        tiles.set(region.notes, cache);
    }
    // 长度也要进 key：音符的横向位置是"占片段长度的百分之几"算出来的，
    // 把片段拖短之后同一批音符在同样宽的块里分布是不一样的。
    const key = `${w}|${h}|${region.length.toFixed(4)}|${mark}`;
    const hit = cache.get(key);
    if (hit !== undefined) {
        return hit;
    }
    const made = paintTile(region, w, h, mark);
    if (cache.size >= TILE_CACHE_PER_REGION) {
        const oldest = cache.keys().next();
        if (!oldest.done) {
            cache.delete(oldest.value);
        }
    }
    cache.set(key, made);
    return made;
};

const paintTile = (
    region: Region, w: number, h: number, mark: string
): HTMLCanvasElement | null => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    // 刚建出来的离屏画布本来就是透明的，不用擦。
    return paintNotes(ctx, region, 0, 0, w, h, mark) ? canvas : null;
};

/**
 * 一遍音符的小横线。
 *
 * 纵向按这个片段**自己**的音域铺开（至少 {@link THUMB_MIN_SPAN} 个半音），不按
 * 全曲的音域 —— 一条贝斯轨和一条长笛轨如果共用一把尺子，两边的缩略图都会缩成
 * 贴边的一条线。
 *
 * @param x 画在哪张画布的什么位置；离屏贴图时是 (0, 0)
 * @param y 同上
 * @param mark 横线的颜色，调用方从 `Palette` 取好
 * @returns 有没有画出东西。全是空的时候调用方就不必留这张离屏画布了
 */
const paintNotes = (
    ctx: CanvasRenderingContext2D, region: Region,
    x: number, y: number, w: number, h: number, mark: string
): boolean => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const note of region.notes) {
        if (note.start >= region.length) {
            continue;   // 超出片段长度的音符不发声，也就不该出现在缩略图里
        }
        lo = Math.min(lo, note.pitch);
        hi = Math.max(hi, note.pitch);
    }
    if (lo === Infinity) {
        return false;
    }

    const span = Math.max(THUMB_MIN_SPAN, (hi - lo) + 1);
    const middle = (lo + hi + 1) / 2;
    const bottom = middle - (span / 2);
    const rowH = h / span;
    const barH = Math.max(1, Math.min(3, rowH));
    const scale = region.length > 0 ? w / region.length : 0;

    /*
     * 降采样：一格像素里已经画过就不再画。
     *
     * 一段密集的鼓循环缩到 40 像素宽时是几百个音符叠在同十几个像素上，画上去
     * 完全一样，代价却是几百次路径提交。只挡"窄到一像素以内"的音符，长音符
     * 照画不误。
     */
    const seen = new Set<number>();
    const cols = Math.max(1, Math.ceil(w));

    ctx.beginPath();
    let any = false;
    for (const note of region.notes) {
        if (note.start >= region.length) {
            continue;
        }
        const x0 = note.start * scale;
        const x1 = Math.min(region.length, note.start + note.length) * scale;
        const mw = Math.max(MARK_MIN_W, x1 - x0);
        if (x0 > w || x0 + mw < 0) {
            continue;
        }
        const my = h - ((note.pitch - bottom + 1) * rowH);
        if (mw <= 1.5) {
            const cell = (Math.floor(x0) * span) + Math.floor(note.pitch - bottom);
            if (seen.has(cell)) {
                continue;
            }
            if (seen.size < cols * span) {
                seen.add(cell);
            }
        }
        ctx.rect(x + x0, y + Math.max(0, Math.min(h - barH, my)), mw, barH);
        any = true;
    }
    if (!any) {
        return false;
    }
    ctx.fillStyle = mark;
    ctx.fill();
    return true;
};

/* ======================================================================
 * 4. 标尺
 * ==================================================================== */

export interface ArrangeRulerOpts {
    score: Score;
    view: TimeViewport;
    palette: Palette;
    /** 标尺画布的 CSS 像素高度。 */
    height: number;
    playhead?: Beats | null;
}

/**
 * 顶上那条小节标尺：循环区、小节线、小节号、播放头的小三角。
 *
 * 单独一个函数而不是塞进 {@link drawArrange}，因为标尺在 UI 里是**另一张画布**
 * （它不跟着纵向滚动）。
 */
export const drawArrangeRuler = (
    ctx: CanvasRenderingContext2D, o: ArrangeRulerOpts
): void => {
    const p = o.palette;
    const h = o.height;
    const w = o.view.width;
    if (w <= 0 || h <= 0) {
        return;
    }
    ctx.clearRect(0, 0, w, h);

    if (o.score.loop) {
        const a = xAtBeat(o.score.loop.from, o.view);
        const b = xAtBeat(o.score.loop.to, o.view);
        ctx.fillStyle = p.selection;
        ctx.fillRect(a, 0, b - a, h);
    }

    ctx.font = SMALL_FONT;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const bars = barsInRange(o.score.meter, o.view.from, o.view.to);
    const pxPerBar = bars.length > 1 ? xAtBeat(bars[1].beats, o.view) - xAtBeat(bars[0].beats, o.view) : w;
    // 小节挤到一起时隔几个写一个号，不然就是一堵数字墙。
    const every = pxPerBar >= 34 ? 1 : Math.ceil(34 / Math.max(1, pxPerBar));

    ctx.beginPath();
    for (const bar of bars) {
        const x = Math.round(xAtBeat(bar.beats, o.view)) + 0.5;
        if (x < 0 || x > w) {
            continue;
        }
        ctx.moveTo(x, h * 0.45);
        ctx.lineTo(x, h);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = p.bar;
    ctx.stroke();

    // 小节号用正文色：翻页之后先找的就是它（反馈 #365）。
    ctx.fillStyle = p.text;
    for (const bar of bars) {
        if (bar.bar % every !== 0) {
            continue;
        }
        const x = Math.round(xAtBeat(bar.beats, o.view));
        if (x < 0 || x > w) {
            continue;
        }
        ctx.fillText(String(bar.bar + 1), x + 4, h * 0.42);
    }

    /*
     * 标记的旗子。
     *
     * 画在小节号**之后**：两者会挤在一起，而这时候该赢的是标记 —— 小节号到处
     * 都是，标记是用户自己放的。旗子从标尺顶一直画到底，底下再由 `drawArrange`
     * 接一条淡线贯穿画布（见那边的 `markers`）。
     */
    for (const mark of o.score.markers ?? []) {
        const mx = Math.round(xAtBeat(mark.at, o.view));
        if (mx < -2 || mx > w) {
            continue;
        }
        const text = mark.name;
        const width = Math.ceil(ctx.measureText(text).width) + 10;
        ctx.fillStyle = p.accent;
        ctx.fillRect(mx, 0, width, h);
        /*
         * 旗面上的字用**和旗面对比**的墨色，不是固定的白或黑：主题色是可换的，
         * 写死一个的话浅色主题下会看不见（和片段标签同一条规矩，见 `inkOn`）。
         */
        ctx.fillStyle = inkOn(p.accent);
        ctx.fillText(text, mx + 5, h * 0.5);
    }

    if (o.playhead === null || o.playhead === undefined) {
        return;
    }
    const x = xAtBeat(o.playhead, o.view);
    if (x < -6 || x > w + 6) {
        return;
    }
    ctx.fillStyle = p.playhead;
    ctx.beginPath();
    ctx.moveTo(x - 5, 2);
    ctx.lineTo(x + 5, 2);
    ctx.lineTo(x, 10);
    ctx.closePath();
    ctx.fill();
};

/* ======================================================================
 * 5. 叠在最上面那一层：播放头、循环区、框选框
 * ==================================================================== */

export interface ArrangeOverlayOpts {
    view: TimeViewport;
    palette: Palette;
    /** 画布的 CSS 像素高度。宽度从 `view.width` 取。 */
    height: number;
    playhead?: Beats | null;
    loop?: {from: Beats; to: Beats} | null;
    marquee?: {x0: number; y0: number; x1: number; y1: number} | null;
}

/**
 * 最上面那一层。
 *
 * 它是唯一按**真实 dpr** 画的一层（细线和框选框糊了一眼就看得出），也是播放时
 * 唯一重画的一层 —— 下面两层一笔都不动。**自己擦干净**：这一层是透明的。
 */
export const drawArrangeOverlay = (
    ctx: CanvasRenderingContext2D, o: ArrangeOverlayOpts
): void => {
    const w = o.view.width;
    const h = o.height;
    if (w <= 0 || h <= 0) {
        return;
    }
    const p = o.palette;
    ctx.clearRect(0, 0, w, h);

    if (o.loop) {
        const a = xAtBeat(o.loop.from, o.view);
        const b = xAtBeat(o.loop.to, o.view);
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = p.selection;
        ctx.fillRect(a, 0, b - a, h);
        ctx.globalAlpha = 1;
    }

    if (o.marquee) {
        const x = Math.min(o.marquee.x0, o.marquee.x1);
        const y = Math.min(o.marquee.y0, o.marquee.y1);
        const mw = Math.abs(o.marquee.x1 - o.marquee.x0);
        const mh = Math.abs(o.marquee.y1 - o.marquee.y0);
        ctx.fillStyle = p.selection;
        ctx.fillRect(x, y, mw, mh);
        ctx.lineWidth = 1;
        ctx.strokeStyle = p.accent;
        // 半像素偏移，不然 1px 的线在整数坐标上会糊成 2px。
        ctx.strokeRect(x + 0.5, y + 0.5, mw, mh);
    }

    if (o.playhead === null || o.playhead === undefined) {
        return;
    }
    const x = xAtBeat(o.playhead, o.view);
    if (x >= -2 && x <= w + 2) {
        ctx.fillStyle = p.playhead;
        ctx.fillRect(Math.round(x), 0, 2, h);
    }
};

/* ======================================================================
 * 小工具
 * ==================================================================== */

/**
 * 圆角矩形。自己画不用 `ctx.roundRect` —— 那是较新的 API，这个仓库的 TS lib
 * 目标是 ES2020 + DOM，编译期未必有它的声明，运行期在老 WebView 上也未必有。
 */
const roundRect = (
    ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number
): void => {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
};
