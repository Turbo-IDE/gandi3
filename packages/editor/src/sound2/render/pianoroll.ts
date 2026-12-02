/*
 * 钢琴卷帘的绘制与命中测试（设计文档 §7.1、§7.5、§6.6）。
 *
 * 卷帘编的是**一个片段**（`Region`），不是整条轨道（ARRANGE-SPEC §2.2）。所以
 * 本文件里横轴的 0 是**片段的开头**，`Note.start` 也是相对片段开头的。要绝对
 * 时间的只有调号高亮和频谱描图纸两处，它们各自加 `PianoRollOpts.regionAt`；
 * 别处一律相对，混着用就会出现"第二个片段里网格和音符差一截"这种 bug。
 *
 * 编谱形态的主编辑面：横向是拍、纵向是半音，音符是圆角矩形。这里只管**画**和
 * **把像素换算回乐谱坐标**，不碰 DOM 事件、不引 React —— 手势由 ui/PianoRoll.tsx
 * 处理，但它必须用本文件导出的 `noteAt` / `beatAtX` / `pitchAtY` 做换算，不要
 * 自己再算一遍：两份坐标换算迟早会走散，而且走散的表现是"点不中音符"这种最
 * 难查的 bug。
 *
 * 性能纪律（设计文档 §11 那张表里"卷帘绘制"和"播放头"两行）：
 *   - 视口剔除。一首曲子几千个音符，全画每帧都要卡；只画视口内的。
 *   - 同色的音符批一次 `fill()`，网格线一次 `beginPath()` 收完再一次 `stroke()`。
 *     canvas 的开销大头是状态切换和路径提交次数，不是矩形个数。
 *   - 播放头最后画，且不传 `playhead` 就跳过 —— UI 会把播放头放在叠在上面的
 *     第二张 canvas 上，动播放头时不该重画整个卷帘。
 *   - `PianoRollOpts.layer` 把画面切成"不动的 grid"和"每帧都动的 notes"两层，
 *     拖音符时只重画后者。描图纸重算一次十几毫秒，不分层就得每帧付一遍。
 *
 * 颜色**一个字面量都没有**，全部从传进来的 `Palette` 取（见 palette.ts 开头）。
 */

import {sampleToFrame} from '../model/dsp/stft';
import {inScale, keyAt} from '../model/scale';
import {barsInRange, beatsToSeconds, tempoSegments} from '../model/time';
import {fade, trackColour} from './palette';

import type {
    Beats, Midi, Note, Palette, PitchViewport, Score, Spectrogram, TimeViewport, Unit
} from '../model/types';

/* ======================================================================
 * 参数
 * ==================================================================== */

/**
 * 频谱描图纸这一层的整体透明度的**默认值**，由 `PianoRollOpts.backgroundAlpha`
 * 覆盖（顶栏"背景 ▾"旁边那个滑块，设计文档 §6.6）。
 *
 * 别在 UI 那边用 `ctx.globalAlpha` 包一层来调 —— 那样会把音符和网格一起调淡。
 */
const BACKGROUND_ALPHA = 0.35;

/** 音符右边缘"可抓来改时值"的宽度，CSS 像素。 */
const EDGE_GRIP_PX = 6;

/**
 * 拍线密到这个间距以下就不画了 —— 再画就是一片实心，反而看不清小节。
 *
 * 比第一版松（9 → 12）：卷帘上**八分线以下一条都不画**，最细的一层就是拍线，
 * 所以这一层宁可早一点消失。第一版横竖两个方向的细线一起上，整块看着像噪点。
 */
/*
 * 格子线（每半音一条横线、每量化格一条竖线）细到这个程度就不画了。
 *
 * 8px：再密下去线之间的空隙比线还窄，画出来是一整块灰，既看不出格子也把音符
 * 的颜色压掉了。
 */
const MIN_CELL_LINE_PX = 8;

const MIN_BEAT_LINE_PX = 12;

/** 小节线的下限比拍线松：小节是最后一层结构，宁可挤一点也别没有。 */
const MIN_BAR_LINE_PX = 4;

/** 力度分几档。档位越少批次越少，8 档在视觉上已经看不出台阶。 */
const VELOCITY_STEPS = 8;

/**
 * 力度最低的音符保留多少明度。
 *
 * 名字里是"明度"不是"透明度"：力度只改明度，音符**永远是实心的**（UI-SPEC §6）。
 * 第一版用 alpha 调力度，弱音符底下的黑白键条纹全透上来，一片音符看着是脏的。
 */
const VELOCITY_MIN_LIGHT = 0.45;

const NOTE_RADIUS_PX = 3;

/**
 * 影子轨道：`textDim` 掺这么多，铺在实心底色上。
 *
 * 同样不是 alpha —— 半透明的影子会把网格条纹透出来，比本轨的音符还花。
 */
const GHOST_MIX = 0.18;

/** 相邻片段的影子。比别的轨道的影子再淡一档，理由见 {@link drawShadows}。 */
const SHADOW_MIX = 0.11;

/** 黑键的音级。用查表不用 `indexOf`，这个判断每行都要做一次。 */
const BLACK_KEY = [false, true, false, true, false, false, true, false, true, false, true, false];

/* ======================================================================
 * 参数与坐标换算
 * ==================================================================== */

/**
 * 画哪一层，见 {@link drawPianoRoll}。
 *
 * `'grid'` 是不动的那半边（底色、音阶高亮、描图纸、小节线），`'notes'` 是每帧
 * 都在动的那半边（影子轨、音符、播放头）。默认 `'all'` 两层一起画。
 */
export type PianoRollLayer = 'grid' | 'notes' | 'all';

export interface PianoRollOpts {
    score: Score;
    /**
     * 正在编辑的**片段**里的音符。
     *
     * `start` 一律**相对片段开头**（ARRANGE-SPEC 铁律 1），所以本文件里的
     * `view.from / view.to` 也是相对坐标：0 就是片段的左边缘。需要绝对时间的
     * 只有两处 —— 调号高亮和频谱描图纸 —— 它们各自加 {@link regionAt}。
     */
    notes: Note[];
    /** 音符用哪一档轨道色（`Track.colour`，或片段自己的 `Region.colour`）。 */
    colour: number;
    /** 片段在轨道时间线上从第几拍开始。只用来把相对坐标换回绝对时间。 */
    regionAt: Beats;
    /**
     * 片段有多长，拍。
     *
     * 这个范围之外会盖一层暗色：超出去的音符**数据留着但不发声**
     * （`flattenTrack` 会裁掉），画面上必须看得出来这条界线在哪，否则用户会
     * 以为自己画的音符凭空不响了。
     */
    regionLength: Beats;
    view: TimeViewport;
    pitch: PitchViewport;
    palette: Palette;
    selected: Set<string>;
    /**
     * 同一轨里**相邻片段**的影子（暗、只读）。
     *
     * 每一项是一个片段摊出来的音符，`start` 已经由调用方换算成本片段的相对
     * 坐标（即 `别的片段.at - 本片段.at + note.start`）—— 换算放在 UI 那边，
     * 因为只有它知道 `repeat` 展开成了几圈。
     */
    shadows?: Note[][];
    /** 别的**轨道**的影子；同样已经换算成本片段的相对坐标。 */
    ghosts?: Note[][];
    /** 频谱描图纸，设计文档 §6.6。 */
    background?: Spectrogram | null;
    /** 描图纸的整体透明度，0~1。不给就是 0.35。 */
    backgroundAlpha?: Unit;
    scaleHighlight: boolean;
    playhead?: Beats | null;
    /**
     * 量化格，拍。给了就把格子线画出来（每格一条竖线、每个半音一条横线）。
     *
     * 这就是"一个格子一个格子"的那种手感：你点下去会落到哪一格，眼睛先看得见。
     * 0 或不给 = 自由模式，不画格线（那时候本来就没有格）。
     */
    grid?: Beats;
    /** 只画其中一层，默认 `'all'`。 */
    layer?: PianoRollLayer;
}

/**
 * 一行（一个半音）多高，CSS 像素。
 *
 * `PitchViewport` 的 lo/hi 是**闭区间**的两个可见音高，所以行数是 hi-lo+1
 * 而不是 hi-lo —— 差这一行的话最上面那个音会被切掉一半。
 */
const rowHeight = (view: PitchViewport): number =>
    view.height / Math.max(1, (view.hi - view.lo) + 1);

/**
 * 第 beat 拍在哪个 x（CSS 像素，画布左边缘为 0）。
 *
 * 视口塌成零宽时返回 0，不返回 NaN —— NaN 进了 canvas 路径会让整条路径静默
 * 消失，比画错难查得多。
 */
export const xAtBeat = (beat: Beats, view: TimeViewport): number => {
    const span = view.to - view.from;
    return span > 0 ? ((beat - view.from) / span) * view.width : 0;
};

/** x（CSS 像素）落在第几拍。不钳到视口内，允许返回视口外的拍数。 */
export const beatAtX = (x: number, view: TimeViewport): Beats => {
    const span = view.to - view.from;
    return view.width > 0 ? view.from + ((x / view.width) * span) : view.from;
};

/**
 * 音高 pitch 那一行的**下边缘** y（CSS 像素，画布上边缘为 0）。
 *
 * 约定：音高 p 的行占 [p, p+1) 这一段连续音高，所以 `yAtPitch(p)` 是它的底、
 * `yAtPitch(p + 1)` 是它的顶，行高就是两者之差。画音符矩形直接用这两个数，
 * 别再自己减一次 rowHeight。
 */
export const yAtPitch = (pitch: Midi, view: PitchViewport): number =>
    view.height - ((pitch - view.lo) * rowHeight(view));

/**
 * y（CSS 像素）落在哪个音高的行上。返回整数 MIDI 音高。
 *
 * 假定 `view.lo` 是整数（它是"最下面那个可见音高"）。
 * 加 1e-9 是因为 `yAtPitch(p)` 正好落在行的下边界上，浮点误差会把回程算成
 * p - 1；这一格容差保证 `pitchAtY(yAtPitch(p)) === p`。
 */
export const pitchAtY = (y: number, view: PitchViewport): Midi =>
    Math.floor(view.lo + (((view.height - y) / rowHeight(view)) + 1e-9));

/**
 * 连续音高坐标：不取整的 `pitchAtY`，画频谱描图纸要按像素行算频率。
 */
export const pitchValueAtY = (y: number, view: PitchViewport): number =>
    view.lo + ((view.height - y) / rowHeight(view));

/**
 * 命中测试：(x, y) 上是哪个音符。
 *
 * **从后往前找** —— 数组靠后的后画、盖在上面，所以应该先命中。
 * `edge` 为 `'right'` 表示落在右边缘那一小段（拖它是改时值），否则 `'body'`。
 * 短音符的抓手宽度会收窄到自身的三分之一，保证再短也留得下"移动"的区域。
 *
 * @param x 画布内的 CSS 像素坐标（不是 clientX，UI 自己减掉 boundingRect）。
 * @param y 同上。
 * @returns 没命中返回 null。返回的 `note` 是 `opts.notes` 里的那个对象本身。
 */
export const noteAt = (
    x: number, y: number, o: PianoRollOpts
): {note: Note; edge: 'body' | 'right'} | null => {
    if (x < 0 || x > o.view.width || y < 0 || y > o.pitch.height) {
        return null;
    }
    const row = pitchAtY(y, o.pitch);
    const notes = o.notes;
    for (let i = notes.length - 1; i >= 0; i--) {
        const note = notes[i];
        if (note.pitch !== row) {
            continue;
        }
        const x0 = xAtBeat(note.start, o.view);
        const x1 = xAtBeat(note.start + note.length, o.view);
        if (x < x0 || x > x1) {
            continue;
        }
        const grip = Math.min(EDGE_GRIP_PX, Math.max(0, (x1 - x0) / 3));
        return {note, edge: x >= x1 - grip ? 'right' : 'body'};
    }
    return null;
};

/* ======================================================================
 * 主绘制
 * ==================================================================== */

/**
 * 画一整屏卷帘。
 *
 * `ctx` 必须已经被 `palette.ts` 的 `fitCanvas()` 处理过 —— 它负责 dpr 并且
 * `setTransform` 成 CSS 像素坐标系，本函数里所有坐标都是 CSS 像素。尺寸从
 * `o.view.width` 和 `o.pitch.height` 取，不读 `ctx.canvas`（canvas 的像素尺寸
 * 是 dpr 放大过的，读它会差一个 dpr 倍）。
 *
 * 从下往上的层序：键盘行底色 → 音阶高亮 → 频谱描图纸 → 小节/拍线 → 片段外压暗
 * → 相邻片段影子 → 别的轨道影子 → 本片段音符 → 播放头。播放头是最后一笔，不传
 * `playhead`（或给 null）就整个跳过，UI 据此把它放到单独一层。
 *
 * `o.layer` 把这一串切成两半，让 UI 用两张叠起来的 canvas：
 *   - `'grid'`：底色、音阶高亮、描图纸、小节/拍线、片段外压暗。只跟视口有关，
 *     拖音符时不用重画
 *     —— 描图纸那一层重算一次十几毫秒，每帧付一遍是拖动掉帧的主要来源。
 *   - `'notes'`：影子、本片段音符、播放头。**不填任何不透明底、也不 `clearRect`**，
 *     所以叠在 grid 层上面是透的。清屏是 UI 的事：notes 层每帧自己
 *     `clearRect` 一次再调这里。不在这里清，是为了保证"同一张 canvas 上先画
 *     `'grid'` 再画 `'notes'`"和一次 `'all'` 的结果逐像素相同。
 *   - `'all'`（默认）：两半都画，和加这个参数之前的行为完全一致。
 *
 * 播放头算在 `'notes'` 这半边 —— 它必须盖在音符上面，画进 grid 层就会被音符
 * 埋掉。所以 `layer` 为 `'grid'` 时即使传了 `playhead` 也不画。
 */
export const drawPianoRoll = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    if (o.view.width <= 0 || o.pitch.height <= 0) {
        return;
    }
    const layer = o.layer ?? 'all';
    ctx.save();
    if (layer !== 'notes') {
        drawRows(ctx, o);
        if (o.background) {
            drawBackdrop(ctx, o, o.background);
        }
        drawGrid(ctx, o);
        drawOutside(ctx, o);
    }
    if (layer !== 'grid') {
        if (o.shadows && o.shadows.length) {
            drawShadows(ctx, o);
        }
        if (o.ghosts && o.ghosts.length) {
            drawGhosts(ctx, o);
        }
        drawNotes(ctx, o);
        if (o.playhead !== null && o.playhead !== undefined) {
            drawPlayhead(ctx, o, o.playhead);
        }
    }
    ctx.restore();
};

/**
 * 片段之外的地方压暗，边界上画一道竖线。
 *
 * 卷帘现在编的是**一个片段**，横向的合法范围就是 `0 ~ regionLength`
 * （ARRANGE-SPEC §2.2）。越过这条线的音符数据还在、但 `flattenTrack` 会把它们
 * 裁掉不发声 —— 界线不画出来的话，用户只会看到"我画的音符不响"。
 *
 * 压暗用底色的半透明而不是另一种颜色：这一层要能盖住网格、又不能把底下已经画
 * 好的相邻片段影子彻底吃掉（影子是画在音符层的，在这一层之上）。
 */
const drawOutside = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    const h = o.pitch.height;
    const w = o.view.width;
    const x0 = xAtBeat(0, o.view);
    const x1 = xAtBeat(o.regionLength, o.view);
    const wash = shade(o.palette.bg, 0.55);
    if (x0 > 0) {
        ctx.fillStyle = wash;
        ctx.fillRect(0, 0, Math.min(w, x0), h);
    }
    if (x1 < w) {
        ctx.fillStyle = wash;
        ctx.fillRect(Math.max(0, x1), 0, w - Math.max(0, x1), h);
    }
    ctx.beginPath();
    let any = false;
    for (const x of [x0, x1]) {
        if (x >= -1 && x <= w + 1) {
            const px = Math.round(x) + 0.5;
            ctx.moveTo(px, 0);
            ctx.lineTo(px, h);
            any = true;
        }
    }
    if (any) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = o.palette.lineStrong;
        ctx.stroke();
    }
};

/* ======================================================================
 * 1~2. 键盘行底色与音阶高亮
 * ==================================================================== */

/**
 * 黑键行比白键行暗一档，这是卷帘最基本的可读性来源：没有它，一片等宽的横条
 * 谁也数不清自己在第几个八度上。
 *
 * 深浅方向在两个主题下都成立 —— theme.css 里 `--g-bg` 都比 `--g-panel` 暗
 * （深色 #16191f / #242731，浅色 #d7dde4 / #ffffff），所以"往 bg 混"永远是
 * 变暗，"白键用 panel"永远是变亮。这就是这里不写任何色值的办法。
 */
const drawRows = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    const p = o.palette;
    const w = o.view.width;
    const rh = rowHeight(o.pitch);
    const top = pitchAtY(0, o.pitch);
    const bottom = pitchAtY(o.pitch.height, o.pitch);

    // 先擦再铺：背景图主题下 p.bg 是带 alpha 的色，直接铺会在上一遍之上叠加。
    ctx.clearRect(0, 0, w, o.pitch.height);
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, o.pitch.height);

    // 白键行一次 fillStyle、一路 fillRect；黑键行就是没被盖住的底色。
    ctx.fillStyle = p.panel;
    for (let pitch = bottom; pitch <= top; pitch++) {
        if (!BLACK_KEY[mod12(pitch)]) {
            ctx.fillRect(0, yAtPitch(pitch + 1, o.pitch), w, rh);
        }
    }

    if (!o.scaleHighlight) {
        return;
    }
    // 调号取视口起点所在小节的那一条。视口里跨了转调点的话后半屏会按前半屏的
    // 调来高亮 —— 转调本来就少见，为它按小节分段重画底色不值得。
    // `view.from` 是**片段内**的相对拍，调号表是按绝对小节存的，所以要加 `regionAt`。
    const key = keyAt(o.score, o.regionAt + o.view.from);

    /*
     * 只给调内音薄薄铺一层强调色，**不再压暗调外音**。
     *
     * 第一版两头都动，于是一屏上叠着三套横条纹：黑白键一套、调内调外一套、
     * 八度线一套 —— 加起来就是用户说的"像噪点"。黑白键那一套是可读性的全部
     * 来源（UI-SPEC §6），别的都得让路，所以这里只留最淡的一层提示。
     *
     * 用强调色而不是 text 混白：浅色主题下 text 是深的，混上去反而变暗，
     * 方向会跟着主题翻。强调色在两个主题里都读作"这一行是活的"。
     */
    ctx.fillStyle = fade(p.accent, 0.06);
    for (let pitch = bottom; pitch <= top; pitch++) {
        if (inScale(pitch, key)) {
            ctx.fillRect(0, yAtPitch(pitch + 1, o.pitch), w, rh);
        }
    }
};

const mod12 = (pitch: number): number => (((pitch % 12) + 12) % 12);

/* ======================================================================
 * 3. 频谱描图纸（设计文档 §6.6）
 * ==================================================================== */

/* 描图纸铺在一张离屏画布上缓存住，视口和数据没变就直接贴。 */
let backCanvas: HTMLCanvasElement | null = null;
let backCtx: CanvasRenderingContext2D | null = null;
let backImage: ImageData | null = null;
let backKey = '';
let backData: Spectrogram | null = null;

/**
 * 把频谱压暗铺在网格之上、音符之下。
 *
 * 这里**没有**调 `render/spectrogram.ts` 的 `drawSpectrogram`，理由有三条：
 *   1. 单位对不上。那个函数的 `TimeViewport` 是帧、`PitchViewport` 是"频率的
 *      对数"；卷帘这边是拍和半音。要复用就得每帧造两个换算过的假视口，换算
 *      逻辑仍然写在这里，没省下什么，还多一层耦合。
 *   2. 它没有"整体压暗"这个入参，而描图纸的全部要点就是压暗到能看见音符。
 *   3. 卷帘要的是**每个半音行取该行频带内的最大值**，不是等距重采样 —— 高音
 *      区一行盖着几十个频点，取最近点会漏掉亮线，描图纸就白做了。
 *
 * 逐像素算完用 `putImageData` 贴到离屏画布，再 `drawImage` 合成 —— `putImageData`
 * 是覆盖写，直接贴到主画布会把底下的键盘行底色抹掉，而且它不认 ctx 的变换。
 */
const drawBackdrop = (
    ctx: CanvasRenderingContext2D, o: PianoRollOpts, data: Spectrogram
): void => {
    // 先看透明度：滑块拉到 0 时连离屏那一层都不该算，那是全函数最贵的一步。
    const alpha = Math.min(1, Math.max(0, o.backgroundAlpha ?? BACKGROUND_ALPHA));
    if (alpha <= 0) {
        return;
    }
    const surface = backdropSurface(o, data);
    if (!surface) {
        return;
    }
    const prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * alpha;
    ctx.drawImage(surface, 0, 0, o.view.width, o.pitch.height);
    ctx.globalAlpha = prev;
};

const backdropSurface = (o: PianoRollOpts, data: Spectrogram): HTMLCanvasElement | null => {
    const w = Math.max(1, Math.floor(o.view.width));
    const h = Math.max(1, Math.floor(o.pitch.height));
    // 只按 CSS 像素铺，不乘 dpr：描图纸本来就是糊的一层，多算 dpr² 倍的像素
    // 换不来任何可读性。
    const key = [
        w, h, o.view.from, o.view.to, o.regionAt, o.pitch.lo, o.pitch.hi, o.score.bpm,
        o.score.tempoMap.map(t => `${t.bar}:${t.bpm}`).join(',')
    ].join('|');
    if (backCanvas && backData === data && backKey === key) {
        return backCanvas;
    }

    if (!backCanvas) {
        backCanvas = document.createElement('canvas');
    }
    if (backCanvas.width !== w || backCanvas.height !== h) {
        backCanvas.width = w;
        backCanvas.height = h;
        backImage = null;
    }
    if (!backCtx || backCtx.canvas !== backCanvas) {
        backCtx = backCanvas.getContext('2d', {willReadFrequently: false});
    }
    if (!backCtx) {
        return null;
    }
    if (!backImage || backImage.width !== w || backImage.height !== h) {
        backImage = backCtx.createImageData(w, h);
    }

    paintBackdrop(backImage, o, data, w, h);
    backCtx.putImageData(backImage, 0, 0);
    backKey = key;
    backData = data;
    return backCanvas;
};

const paintBackdrop = (
    image: ImageData, o: PianoRollOpts, data: Spectrogram, w: number, h: number
): void => {
    const params = {size: data.size, sampleRate: data.sampleRate} as const;
    const segments = tempoSegments(o.score);

    // 每一列对应哪一帧。`sampleToFrame` 认的是**窗中心**，开头几帧算出来是负
    // 的（半个窗在音频开始之前），所以要钳，不能直接当下标。
    const cols = new Int32Array(w);
    for (let x = 0; x < w; x++) {
        // 描图纸是整首曲子的频谱，横轴是绝对时间，所以这里要把片段内的相对拍
        // 加回 `regionAt` —— 忘了这一步，第二个片段的描图纸会整段错位。
        const seconds = beatsToSeconds(segments, o.regionAt + beatAtX(x + 0.5, o.view));
        const frame = Math.round(sampleToFrame(seconds * data.sampleRate, params));
        cols[x] = frame >= 0 && frame < data.frames ? frame : -1;
    }

    // 每一像素行盖住的频点区间。卷帘纵轴是半音、频谱纵轴是对数频率，两者天然
    // 对齐（设计文档 §6.6），换算就是一次 2^(n/12)。
    const perBin = data.size / data.sampleRate;
    const lo = new Int32Array(h);
    const hi = new Int32Array(h);
    for (let y = 0; y < h; y++) {
        const b0 = Math.floor(hzAtRow(pitchValueAtY(y + 1, o.pitch)) * perBin);
        const b1 = Math.ceil(hzAtRow(pitchValueAtY(y, o.pitch)) * perBin);
        if (b1 < 0 || b0 > data.bins - 1) {
            lo[y] = -1;   // 整行都在频谱范围外
            continue;
        }
        lo[y] = Math.max(0, b0);
        hi[y] = Math.min(data.bins - 1, b1);
    }

    // 亮度直接当不透明度：底噪透明、亮线实。这样两个主题都对 —— 深色色阶低
    // 端是近黑、浅色色阶低端是白，只要让低端透明，铺上去就都不会糊住网格。
    // 0.7 次幂把中间调抬起来一点，否则描图纸淡到看不清。
    const alpha = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
        alpha[i] = Math.round(255 * Math.pow(i / 255, 0.7));
    }

    const px = image.data;
    const ramp = o.palette.spectral;
    const db = data.db;
    const bins = data.bins;
    px.fill(0);
    for (let y = 0; y < h; y++) {
        const b0 = lo[y];
        if (b0 < 0) {
            continue;
        }
        const b1 = hi[y];
        let at = y * w * 4;
        for (let x = 0; x < w; x++) {
            const frame = cols[x];
            if (frame >= 0) {
                const base = frame * bins;
                let v = 0;
                for (let b = b0; b <= b1; b++) {
                    const d = db[base + b];
                    if (d > v) {
                        v = d;
                    }
                }
                const c = v * 4;
                px[at] = ramp[c];
                px[at + 1] = ramp[c + 1];
                px[at + 2] = ramp[c + 2];
                px[at + 3] = alpha[v];
            }
            at += 4;
        }
    }
};

/**
 * 连续音高坐标 → 频率。
 *
 * 减 0.5 是因为音高 p 的行占 [p, p+1)，它"真正的"频率在行的**正中间**。不减
 * 的话整层频谱会往上偏半行，描出来的音符全部差一点点 —— 描图纸差半行就等于
 * 没对齐。
 */
const hzAtRow = (value: number): number => 440 * Math.pow(2, ((value - 0.5) - 69) / 12);

/* ======================================================================
 * 4. 小节线与拍线
 * ==================================================================== */

/**
 * 网格线。两种颜色两条路径，各自一次 `beginPath()` 收完、一次 `stroke()`。
 *
 * 只画三种线：**八度线**（每个 C）、**拍线**（`grid`）、**小节线**（`gridStrong`）。
 * 八分线以下一条都不画 —— 量化格设成十六分音符时那是每屏几百条线，画上去只
 * 剩一片灰，格子反而看不见了。要对齐靠的是吸附，不是画满格子。
 *
 * 一条线一次 `stroke()` 是这类画布最常见的性能事故：路径提交的固定开销远大于
 * 一条线段本身。
 */
const drawGrid = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    const p = o.palette;
    const h = o.pitch.height;
    // 小节表是按**绝对**拍存的，画布是**相对**片段的，所以查询用绝对区间、
    // 落笔前一律减掉 `regionAt`。片段起点不在小节线上时这一步尤其要紧。
    const at = o.regionAt;
    const bars = barsInRange(o.score.meter, at + o.view.from, at + o.view.to);
    const pxPerBeat = xAtBeat(1, o.view) - xAtBeat(0, o.view);

    ctx.lineWidth = 1;
    const top = pitchAtY(0, o.pitch);
    const bottom = pitchAtY(h, o.pitch);

    /*
     * 最淡的一层：**格子线**（每个半音一条横线、每个量化格一条竖线）。
     *
     * 这一层是"一个格子一个格子"的手感来源 —— 没有它，卷帘是一片空地上飘着几
     * 个方块，你只能靠猜下一个音会落在哪。行太矮 / 格太窄的时候不画：线比格子
     * 还密就成了一块灰纱。
     */
    const rh = rowHeight(o.pitch);
    const cell = o.grid && o.grid > 0 ? o.grid : 0;
    const cellPx = cell * pxPerBeat;
    if (rh >= MIN_CELL_LINE_PX || cellPx >= MIN_CELL_LINE_PX) {
        ctx.beginPath();
        if (rh >= MIN_CELL_LINE_PX) {
            for (let pitch = bottom; pitch <= top; pitch++) {
                const y = Math.round(yAtPitch(pitch, o.pitch)) + 0.5;
                ctx.moveTo(0, y);
                ctx.lineTo(o.view.width, y);
            }
        }
        if (cell > 0 && cellPx >= MIN_CELL_LINE_PX) {
            // 从片段开头起算，不是从视口左边 —— 格子要和音符落点对齐。
            const first = Math.ceil(o.view.from / cell);
            const last = Math.floor(o.view.to / cell);
            for (let i = first; i <= last; i++) {
                const x = Math.round(xAtBeat(i * cell, o.view)) + 0.5;
                if (x >= 0 && x <= o.view.width) {
                    ctx.moveTo(x, 0);
                    ctx.lineTo(x, h);
                }
            }
        }
        ctx.strokeStyle = p.gridSoft;
        ctx.stroke();
    }

    // 淡的一层：八度分隔线 + 拍线。
    ctx.beginPath();
    for (let pitch = bottom; pitch <= top; pitch++) {
        if (mod12(pitch) === 0) {
            // +0.5 对齐像素中心，否则 1px 的线会被摊成两行半亮的像素。
            const y = Math.round(yAtPitch(pitch, o.pitch)) + 0.5;
            ctx.moveTo(0, y);
            ctx.lineTo(o.view.width, y);
        }
    }
    if (pxPerBeat >= MIN_BEAT_LINE_PX) {
        for (const bar of bars) {
            for (let beat = 1; beat < bar.per; beat++) {
                const x = Math.round(xAtBeat((bar.beats - at) + beat, o.view)) + 0.5;
                if (x >= 0 && x <= o.view.width) {
                    ctx.moveTo(x, 0);
                    ctx.lineTo(x, h);
                }
            }
        }
    }
    ctx.strokeStyle = p.grid;
    ctx.stroke();

    // 明显的一层：小节线，加隔一小节一层的淡底，跟编曲台同一种读法（反馈 #365）。
    if (pxPerBeat * (bars[0]?.per ?? 4) < MIN_BAR_LINE_PX) {
        return;
    }
    ctx.fillStyle = p.barBand;
    for (const bar of bars) {
        if (bar.bar % 2 === 1) {
            const a = Math.round(xAtBeat(bar.beats - at, o.view));
            const b = Math.round(xAtBeat((bar.beats - at) + bar.per, o.view));
            ctx.fillRect(a, 0, b - a, h);
        }
    }
    ctx.beginPath();
    for (const bar of bars) {
        const x = Math.round(xAtBeat(bar.beats - at, o.view)) + 0.5;
        if (x >= 0 && x <= o.view.width) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
        }
    }
    ctx.strokeStyle = p.bar;
    ctx.stroke();
};

/* ======================================================================
 * 5~6. 音符
 * ==================================================================== */

/**
 * 别的轨道的影子：让人知道别的轨在干什么，但不抢注意力。
 *
 * **不用轨道色的半透明**（UI-SPEC §6）。两个理由：一是八条轨道色各有各的
 * 明度，掺了透明度之后有的影子比本轨音符还跳；二是半透明会把黑白键条纹透
 * 上来，影子看着是花的。这一版一律是 `textDim` 掺 {@link GHOST_MIX} 的**实
 * 心**灰 —— 一个中性的、明确排在后面的颜色。
 *
 * 实心是这么来的：音符层是透明画布，所以先用底色把音符那块填实，再盖一层
 * 半透明的 textDim。两笔下来合成的仍然是不透明的一块。
 *
 * 一次 fillStyle、一条路径、两次 fill，跟轨道数无关。
 */
const drawGhosts = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    paintFlat(ctx, o, o.ghosts ?? [], GHOST_MIX);
};

/**
 * 同一轨里相邻片段的影子（ARRANGE-SPEC §2.2）。
 *
 * 比别的轨道的影子**再淡一档**：它们和本片段是同一个乐器、同一条旋律线，画得
 * 一样重的话，一眼分不清哪些音符是自己能改的。它们唯一的作用是回答"接不接得
 * 上" —— 看得见就够了。
 */
const drawShadows = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    paintFlat(ctx, o, o.shadows ?? [], SHADOW_MIX);
};

/**
 * 一批只读音符，画成实心的中性灰。
 *
 * 实心是这么来的：音符层是透明画布，所以先用底色把音符那块填实，再盖一层半透
 * 明的 textDim。两笔下来合成的仍然是不透明的一块。一组一次 fillStyle、一条
 * 路径、两次 fill，跟组数无关。
 */
const paintFlat = (
    ctx: CanvasRenderingContext2D, o: PianoRollOpts, groups: Note[][], mix: number
): void => {
    for (const notes of groups) {
        ctx.beginPath();
        let any = false;
        for (const note of notes) {
            if (!visible(note, o)) {
                continue;
            }
            addNoteRect(ctx, note, o);
            any = true;
        }
        if (any) {
            ctx.fillStyle = o.palette.bg;
            ctx.fill();
            ctx.fillStyle = shade(o.palette.textDim, mix);
            ctx.fill();
        }
    }
};

/**
 * 本轨音符：圆角矩形，颜色是轨道色，**明度**跟着力度走。
 *
 * 力度只改明度、不改透明度（UI-SPEC §6）。第一版是 alpha，弱音符底下的黑白
 * 键条纹全透上来 —— 同一个力度的两个音符，落在白键行和黑键行上颜色是不一样
 * 的，一屏音符看着就是脏的。这一版每一档先铺满不透明的轨道色，再盖一层半透明
 * 的底色把它压暗；盖在实心色上，出来的还是实心色。
 *
 * 力度先量化成 {@link VELOCITY_STEPS} 档再分组，这样最多 16 次 fillStyle 切换
 * 就画完几千个音符；不量化的话每个音符一个颜色，等于每个音符一次状态切换，
 * 那正是要避免的东西。档位之间的差在视觉上看不出来。
 *
 * 副作用：同一档里的音符按数组序画，跨档的先后由档位决定 —— 两个重叠音符
 * 力度差得远时，画的先后可能和数组序不一致。命中测试仍然严格按数组从后往前，
 * 所以"点中的"永远是"看起来在上面的那个"的概率极高；同一音高上重叠音符本来
 * 就是要被量化/合并掉的脏数据。
 */
const drawNotes = (ctx: CanvasRenderingContext2D, o: PianoRollOpts): void => {
    const base = trackColour(o.palette, o.colour);
    const buckets: Note[][] = [];
    for (let i = 0; i < VELOCITY_STEPS; i++) {
        buckets.push([]);
    }
    const onScreen: Note[] = [];
    for (const note of o.notes) {
        if (!visible(note, o)) {
            continue;
        }
        onScreen.push(note);
        buckets[velocityStep(note.velocity)].push(note);
    }
    if (!onScreen.length) {
        return;
    }

    for (let i = 0; i < VELOCITY_STEPS; i++) {
        const bucket = buckets[i];
        if (!bucket.length) {
            continue;
        }
        ctx.beginPath();
        for (const note of bucket) {
            addNoteRect(ctx, note, o);
        }
        ctx.fillStyle = base;
        ctx.fill();
        // 往底色上压：深色主题里是变暗，浅色主题里是变淡，两个方向都读作"更弱"。
        const t = VELOCITY_STEPS > 1 ? i / (VELOCITY_STEPS - 1) : 1;
        const wash = (1 - VELOCITY_MIN_LIGHT) * (1 - t);
        if (wash > 0.01) {
            ctx.fillStyle = shade(o.palette.bg, wash);
            ctx.fill();
        }
    }

    // 右边缘那道"可以抓这里改时值"的提示。往底色混 = 两个主题下都变深。
    ctx.beginPath();
    let anyGrip = false;
    for (const note of onScreen) {
        const x0 = xAtBeat(note.start, o.view);
        const x1 = xAtBeat(note.start + note.length, o.view);
        if (x1 - x0 < EDGE_GRIP_PX * 1.5) {
            continue;   // 太短，画上去就只剩这道线了
        }
        const x = Math.round(x1 - (EDGE_GRIP_PX / 2)) + 0.5;
        ctx.moveTo(x, yAtPitch(note.pitch + 1, o.pitch) + 1);
        ctx.lineTo(x, yAtPitch(note.pitch, o.pitch) - 1);
        anyGrip = true;
    }
    if (anyGrip) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = shade(o.palette.bg, 0.45);
        ctx.stroke();
    }

    // 选中描边。用 text 不用 accent：accent 和 track-1 几乎同色，选中一号轨的
    // 音符会看不出描边。text 在两个主题下都跟八个轨道色对比强烈。
    ctx.beginPath();
    let anySelected = false;
    for (const note of onScreen) {
        if (!o.selected.has(note.id)) {
            continue;
        }
        addNoteRect(ctx, note, o, 1);
        anySelected = true;
    }
    if (anySelected) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = o.palette.text;
        ctx.stroke();
    }
};

/** 视口剔除：时间上出了 [from, to]、音高上出了 [lo, hi] 的音符一律不画。 */
const visible = (note: Note, o: PianoRollOpts): boolean =>
    note.start + note.length >= o.view.from && note.start <= o.view.to &&
    note.pitch >= o.pitch.lo - 1 && note.pitch <= o.pitch.hi + 1;

/** 力度 0~127 量化成档号。超范围的钳住，别让脏数据把下标算飞。 */
const velocityStep = (velocity: number): number => {
    const unit = Math.min(1, Math.max(0, velocity / 127));
    return Math.min(VELOCITY_STEPS - 1, Math.floor(unit * VELOCITY_STEPS));
};

/**
 * 把一个音符的圆角矩形加进当前路径（不 fill 也不 stroke，批量画的关键）。
 *
 * `inset` 给描边用：描边的线宽会往矩形外面长一半，不缩进去的话相邻两行的选中
 * 描边会粘在一起。
 */
const addNoteRect = (
    ctx: CanvasRenderingContext2D, note: Note, o: PianoRollOpts, inset = 0
): void => {
    const rh = rowHeight(o.pitch);
    // 高 = 行高 − 2px（UI-SPEC §6）：上下各留 1px 的缝。贴死的话一串同音高的
    // 十六分音符会连成一根长条，数不清是几个音。行太矮时按比例收，别把音符
    // 收成负高。
    const gap = Math.min(1, rh / 6);
    const x0 = xAtBeat(note.start, o.view) + inset;
    const x1 = xAtBeat(note.start + note.length, o.view) - inset;
    const y0 = yAtPitch(note.pitch + 1, o.pitch) + gap + inset;
    const y1 = yAtPitch(note.pitch, o.pitch) - gap - inset;
    // 缩放到极限时音符会窄到 0，留一像素让它仍然看得见。
    roundRect(ctx, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
};

/**
 * 圆角矩形。自己画不用 `ctx.roundRect` —— 那是较新的 API，这个仓库的 TS lib
 * 目标是 ES2020 + DOM，编译期未必有它的声明，运行期在老 WebView 上也未必有。
 */
const roundRect = (
    ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number
): void => {
    const r = Math.min(NOTE_RADIUS_PX, w / 2, h / 2);
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
};

/* ======================================================================
 * 7. 播放头
 * ==================================================================== */

const drawPlayhead = (
    ctx: CanvasRenderingContext2D, o: PianoRollOpts, beat: Beats
): void => {
    const x = Math.round(xAtBeat(beat, o.view));
    if (x < -1 || x > o.view.width + 1) {
        return;
    }
    // 线宽是偶数，所以坐标取整数才落在像素边界上（+0.5 是奇数线宽才用的）。
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, o.pitch.height);
    ctx.lineWidth = 2;
    ctx.strokeStyle = o.palette.playhead;
    ctx.stroke();
};

/* ======================================================================
 * 小工具
 * ==================================================================== */

/*
 * `fade()` 每次都要走一遍 canvas 的颜色解析（一次 1x1 的 getImageData），一帧
 * 里按力度分档要调好几次、每帧都调 —— 结果只跟 (颜色, 透明度) 有关，缓存住。
 * 键的数量是"八个轨道色 × 十来个透明度"，不会长。
 */
const shades = new Map<string, string>();

const shade = (colour: string, alpha: number): string => {
    const key = `${colour}@${alpha.toFixed(3)}`;
    let hit = shades.get(key);
    if (!hit) {
        hit = fade(colour, alpha);
        shades.set(key, hit);
    }
    return hit;
};
