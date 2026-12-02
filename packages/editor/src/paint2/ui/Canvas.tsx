import React, {useCallback, useEffect, useReducer, useRef} from 'react';
import {Doc, clearTextCache} from '../model/doc';
import {onFontsChanged} from '../model/fonts';
import {Rect, rectTransform, vec} from '../model/geom';
import {useThemeRevision} from '@/theme';
import {DrawOptions, draw, drawSlice, paintTheme, readsBackdrop} from '../render/render';
import {Viewport, pan, zoomBy} from '../render/viewport';
import {stageRect} from '../model/snap';
import {useCanvasTheme, useStageFrame} from './canvasPrefs';
import {advanceMedia, keepMedia, mediaIn, mediaRevision} from '../media/live';

/**
 * The canvas itself: draws the document, and moves the camera.
 *
 * Nothing here knows about tools or selection -- it takes a document and a
 * viewport and paints them, and reports pointer events in document
 * coordinates. Everything else is layered on top, so that panning and zooming
 * keep working whatever tool is in hand, which is what makes an infinite
 * canvas feel like one.
 */

export interface CanvasProps {
    doc: Doc;
    view: Viewport;
    onView: (view: Viewport) => void;
    /** Drawn over the document, in screen space: selection, handles, guides. */
    overlay?: (ctx: CanvasRenderingContext2D, view: Viewport) => void;
    onPointerDown?: (e: React.PointerEvent) => void;
    onPointerMove?: (e: React.PointerEvent) => void;
    onPointerUp?: (e: React.PointerEvent) => void;
    /** 笔画被打断（第二根手指落下、系统接管），要把半截的操作丢掉。 */
    onPointerCancel?: (e: React.PointerEvent) => void;
    cursor?: string;
    /** Called with the canvas' CSS size once it has one, and on every change. */
    /**
     * 画布量到尺寸了。回 true 表示「我把视口改了」—— 这一帧就不画了，等改完的视口
     * 渲染下来再画；不然会先按旧视口画一帧（文档缩在左上角），下一帧才跳到位。
     */
    onReady?: (width: number, height: number) => boolean | void;
    /**
     * 先别画。
     *
     * 视图还没算准之前（画布尺寸没到位、文档没读完），按当前视口画出来的必然是错
     * 的一帧 —— 文档缩在左上角、缩放写着 100%。空白是安静的，错帧不是，所以这段
     * 时间什么都不画。外面把它接到「相机摆好了没有」上，见 CostumeEditor 的 posed。
     */
    hold?: boolean;
    /**
     * 把画好的那张 canvas 递出去。
     *
     * 取色器要读的是屏幕上最终的颜色，只有这张 canvas 上有 —— 文档里存的是一
     * 层层填充和混合模式，不是结果。
     *
     * 第二个参数是烤好的文档层：同样大小，只是没叠选框、悬停描边这些覆盖层。取色
     * 读它，指针正压在选框线上时取到的才是底下的颜色。
     */
    onCanvas?: (canvas: HTMLCanvasElement | null, layer: () => HTMLCanvasElement | null) => void;
    /**
     * 覆盖层里有在动的东西（位图选框的蚂蚁线）：开着时每隔一会儿只重画覆盖层。
     * 文档层是烤好的，贴一次 drawImage 就行，所以这个循环很便宜；没有选区就不要开。
     */
    animate?: boolean;
    /** 叠在画布上的东西，比如改字的输入框。 */
    children?: React.ReactNode;
    /** 右键点在哪儿，页面坐标。 */
    onMenu?: (at: {x: number; y: number}) => void;
    /** 画不画背景网格。位图模式有像素网格,就把背景网格关掉,免得两层叠着看不清。 */
    showGrid?: boolean;
    /**
     * 局部重画的入口，画布装好之后填进去。
     *
     * 像素模式里一笔要来几百个指针事件，每个都走 React 换文档再整张重烤，一张
     * 两千像素见方的图就跟不上手了。这个函数只重画文档坐标里那一小块：烤好的那层
     * 就地改那一块，屏幕上再把那一块贴过去。传进来的 doc 是「像素已经换成正在画的
     * 那张 canvas」的文档，烤层的缓存键不动 —— 等抬手时 React 那份文档换过来，
     * 再整张重烤一次。
     */
    patchRef?: React.MutableRefObject<((doc: Doc, area: Rect) => void) | null>;
}

/** 拆层画过之后，停手多久补一张整画。 */
const SETTLE_MS = 150;

/** 顶层节点的一段，`[from, to)`。 */
interface Range {
    from: number;
    to: number;
}

/** 拆好的两张层，以及它们是按什么画的；见 Canvas 里的 split。 */
interface Split extends Range {
    frame: unknown[];
    children: Doc['children'];
    below: HTMLCanvasElement;
    above: HTMLCanvasElement | null;
}

const sameList = (a: unknown[] | null, b: unknown[]): boolean =>
    !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 两份文档之间换掉的是哪一段顶层节点。
 *
 * 文档不可变、改动结构共享：拖组里的一条路径，换掉的只是它所在的那个顶层节点。增删了节点、
 * 动了旋转中心（网格、原点、舞台框都跟着它）就说不清了，返回 null，整张重画。
 */
const changedRange = (before: Doc, after: Doc): Range | null => {
    const a = before.children;
    const b = after.children;
    if (a.length !== b.length || before.rotationCentre !== after.rotationCentre ||
        before.bitmapResolution !== after.bitmapResolution) {
        return null;
    }
    let from = -1;
    let to = -1;
    for (let i = 0; i < b.length; i++) {
        if (a[i] !== b[i]) {
            if (from < 0) {
                from = i;
            }
            to = i + 1;
        }
    }
    return from < 0 ? null : {from, to};
};

const layerLike = (size: {width: number; height: number}, reuse: HTMLCanvasElement | null | undefined): HTMLCanvasElement => {
    const out = reuse ?? document.createElement('canvas');
    if (out.width !== size.width || out.height !== size.height) {
        out.width = size.width;
        out.height = size.height;
    }
    return out;
};

/**
 * 按拆好的三段画进 `into`；拆不了或不值得拆时返回 false，由调用方整张重画。
 *
 * 已经有一份拆好的、而且这次变的那段落在它中间那段里、两头一个节点都没变：直接用。没有的话，
 * 只有这一段和上一次变的是同一段（多半是拖动）才去拆 —— 偶尔改一下就拆，等于白多画两遍。
 */
const drawLayered = (
    into: CanvasRenderingContext2D, o: DrawOptions, frame: unknown[], range: Range,
    split: React.MutableRefObject<Split | null>, previous: Range | null
): boolean => {
    const {children} = o.doc;
    let s = split.current;
    const fits = s !== null && sameList(s.frame, frame) && s.children.length === children.length &&
        s.from <= range.from && range.to <= s.to &&
        children.every((node, i) => (i >= s!.from && i < s!.to) || node === s!.children[i]);
    if (!fits) {
        const repeated = previous !== null && previous.from === range.from && previous.to === range.to;
        if (!repeated || children.slice(range.to).some(readsBackdrop)) {
            return false;
        }
        const below = layerLike(o, s?.below);
        const b = below.getContext('2d');
        const aboveCanvas = range.to < children.length ? layerLike(o, s?.above) : null;
        const a = aboveCanvas?.getContext('2d') ?? null;
        if (!b || (aboveCanvas && !a)) {
            return false;
        }
        b.setTransform(1, 0, 0, 1, 0, 0);
        b.clearRect(0, 0, below.width, below.height);
        drawSlice(b, o, 0, range.from, {base: true, top: false});
        if (a && aboveCanvas) {
            a.setTransform(1, 0, 0, 1, 0, 0);
            a.clearRect(0, 0, aboveCanvas.width, aboveCanvas.height);
            drawSlice(a, o, range.to, children.length, {base: false, top: true});
        }
        s = {frame, children, from: range.from, to: range.to, below, above: aboveCanvas};
        split.current = s;
    }
    into.clearRect(0, 0, o.width, o.height);
    into.drawImage(s!.below, 0, 0);
    drawSlice(into, o, s!.from, s!.to, {base: false, top: false});
    if (s!.above) {
        into.drawImage(s!.above, 0, 0);
    } else {
        // 上面一个节点都没有：只差原点十字，直接画，不必为它占一张图。
        drawSlice(into, o, children.length, children.length, {base: false, top: true});
    }
    return true;
};

const Canvas: React.FC<CanvasProps> = ({
    doc, view, onView, overlay, onPointerDown, onPointerMove, onPointerUp,
    onPointerCancel, cursor,
    onReady, onCanvas, children, onMenu, showGrid = true, hold = false, patchRef, animate = false
}) => {
    const host = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement | null>(null);
    // 画布底色是画布自己的事，不跟应用主题：白图形配深底看不见，反过来也一样。
    const {theme: canvasTheme} = useCanvasTheme();
    const {shown: stageShown} = useStageFrame();
    /*
     * The latest of everything, for the handlers installed once per gesture.
     * A wheel or a middle-drag must not tear down and re-install its listeners
     * every time the view changes, or a fast gesture loses events between
     * renders.
     */
    const latest = useRef({view, onView});
    latest.current = {view, onView};

    /*
     * 上一帧的文档层，连同它是按什么画出来的。
     *
     * 画文档是这里最贵的一件事 —— 一份两三千条路径的稿子，光 canvas 的 fill/stroke
     * 就要七八十毫秒，代码层面省不掉（实测遍历本身是 0ms，钱全花在填充上）。可是鼠标
     * 划过去让边框亮一下、框选拖出一个方框，文档一个像素都没变，却每帧重画一遍。
     *
     * 所以把文档层单独烤在一张离屏画布上：doc 和 view 没变就直接贴过来，只重画覆盖层。
     * hover、框选、拖控制点这些从「每帧七八十毫秒」变成「一次 drawImage」。
     */
    const baked = useRef<{
        canvas: HTMLCanvasElement;
        doc: unknown;
        view: unknown;
        theme: string;
        width: number;
        height: number;
        grid: boolean;
        stage: boolean;
    } | null>(null);

    /*
     * 拖动时分层烤。
     *
     * 拖一个点、一个图形，文档每帧都换，上面那张烤层就每帧整张重画 —— 一千条路径的造型一次
     * 两三毫秒，几千条就是几十毫秒，可真正在动的只有一个顶层节点。所以同一段顶层节点连着两次
     * 都在变时，把它下面的（连同底色、网格）和上面的（连同原点）各烤一张，之后每帧只画中间这段，
     * 再三张叠起来。上面那段只要有读底下像素的（混合模式、背景模糊）就不拆：分开叠出来不一样。
     */
    const split = useRef<Split | null>(null);
    /** 上一次换文档时变的是哪一段顶层节点；连着两次一样才值得拆层。 */
    const lastRange = useRef<Range | null>(null);
    /** 上一次烤层时，文档以外决定画面的那些东西；见 repaint。 */
    const splitFrame = useRef<unknown[] | null>(null);
    /** 拆层画过之后、停手补一张整画的计时器；`exact` 为真时下一次必须整张画。 */
    const settle = useRef(0);
    const exact = useRef(false);
    useEffect(() => () => window.clearTimeout(settle.current), []);

    /** onReady 改视口那一刻的旧 view；新的没渲染下来之前一律不画。见 repaint。 */
    const staleView = useRef<unknown>(null);
    /** 上一次烤层用的参数，局部重画照着它画同样的东西。 */
    const lastDraw = useRef<{
        view: Viewport; theme: 'light' | 'dark'; ratio: number; showGrid: boolean; stage: boolean;
    } | null>(null);
    const latestOverlay = useRef(overlay);
    latestOverlay.current = overlay;

    const rev = useThemeRevision();
    // 烤好的那层是按哪个主题版本画的：版本变了就重画一层。
    const bakedRev = useRef(-1);
    /* 字体到位也得重烤一层，理由同上 —— 见下面那个 onFontsChanged。 */
    const [fontRev, bumpFonts] = useReducer((n: number) => n + 1, 0);
    const bakedFonts = useRef(-1);
    /*
     * 文档里有动图 / 视频时，它们换一帧文档层就得重烤一次（doc 没变，画出来却不一样了）。
     *
     * 只有这种文档才起这个逐帧的循环；别的文档照旧是「变了才画」。循环里只做两件事：
     * 让播放器按时间换帧（advanceMedia），换过就 +1 让下面的 repaint 认出来。
     */
    const [mediaRev, bumpMedia] = useReducer((n: number) => n + 1, 0);
    /* 蚂蚁线的节拍：只让覆盖层重画（见 animate），烤好的文档层不动。 */
    const [antsRev, bumpAnts] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        if (!animate) {
            return undefined;
        }
        let reduced = false;
        try {
            reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch {
            // 查不到就当没开
        }
        if (reduced) {
            return undefined;
        }
        const id = window.setInterval(bumpAnts, 90);
        return () => window.clearInterval(id);
    }, [animate]);
    const bakedMedia = useRef(-1);
    const media = mediaIn(doc);
    useEffect(() => {
        if (media.length === 0) {
            return undefined;
        }
        let seen = mediaRevision();
        let id = 0;
        const loop = (now: number): void => {
            id = requestAnimationFrame(loop);
            keepMedia(media);
            advanceMedia(now);
            const at = mediaRevision();
            if (at !== seen) {
                seen = at;
                bumpMedia();
            }
        };
        id = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(id);
    }, [media]);
    /*
     * 画布多大，由 ResizeObserver 记着。
     *
     * 每帧重画前问一次 getBoundingClientRect，会逼浏览器把刚改过的 DOM 立刻重排一遍
     * —— 装配编辑器在一个角色上挂几百件时，这一句就占掉整帧的一大块。尺寸只有改了才
     * 会变，观察者会告诉我们。
     */
    const boxRef = useRef<{width: number; height: number} | null>(null);
    const repaint = useCallback(() => {
        const el = canvas.current;
        const box = boxRef.current ?? host.current?.getBoundingClientRect();
        if (!el || !box || box.width < 1 || box.height < 1) {
            return;
        }
        /*
         * 第一次量到尺寸，外面会趁这一下把视口对准内容（自适应）。那是个状态更新，
         * 这一帧闭包里的 view 还是旧的 —— 接着画就是把文档按默认视口画在左上角，
         * 下一帧才跳到位。所以它说改了，这帧就到此为止：什么都不动（画布上还是
         * 上一帧的东西，首次打开就是空白），重渲染下来再按新视口画。
         *
         * 光看返回值还不够。同一帧里这个函数会被叫两次 —— rAF 一次，ResizeObserver
         * 的回调一次（它在 rAF 之后、绘制之前跑）。第二次进来外面已经记着「fit 过了」，
         * 返回 false，可新视口还没渲染下来，闭包里的 view 仍是旧的，照样画错一帧。
         * 所以记住是哪个 view 该跳过：它没换成新的，就一直不画。
         */
        if (onReady?.(box.width, box.height)) {
            staleView.current = view;
            return;
        }
        /*
         * 相机还没摆好：一笔都不画。
         *
         * 注意要在 onReady 之后判断 —— 正是这一下量尺寸让外面把相机摆好、把 hold
         * 放开的；先返回就永远等不到尺寸了。
         */
        if (hold) {
            return;
        }
        if (staleView.current === view) {
            return;
        }
        staleView.current = null;
        /*
         * 画布至少按 2 倍画，哪怕屏幕本身是 1 倍。
         *
         * Canvas 的抗锯齿只有一档，边缘那条过渡带就是一个设备像素宽。DPR 为 1 时
         * 一个设备像素正好是一个 CSS 像素，斜边看着就是硬台阶 —— 而舞台是 WebGL、
         * 又总在缩小显示，天生带了超采样，两边摆一起画板就显得毛。
         *
         * 多画一倍再让浏览器缩回去，等于给每个 CSS 像素四个采样点。代价是显存和填
         * 充率翻四倍，对这种以路径为主、每帧重画的画布可以接受；真按 2 倍屏来算，
         * 那就是它本来的负担。
         */
        const ratio = Math.max(2, window.devicePixelRatio || 1);
        const width = Math.round(box.width * ratio);
        const height = Math.round(box.height * ratio);
        if (el.width !== width || el.height !== height) {
            el.width = width;
            el.height = height;
        }
        const ctx = el.getContext('2d');
        if (!ctx) {
            return;
        }

        /*
         * 文档层：能复用就贴，不能就重烤一张。
         *
         * 判据是「画出来会不会不一样」—— doc 和 view 是不可变的，比引用就够；主题、
         * 尺寸、网格、舞台框也都会改变画面，一并记下。
         */
        const had = baked.current;
        const same = had && !exact.current && bakedRev.current === rev && bakedFonts.current === fontRev &&
            bakedMedia.current === mediaRev &&
            had.doc === doc && had.view === view &&
            had.theme === canvasTheme &&
            had.width === width && had.height === height &&
            had.grid === showGrid && had.stage === stageShown;

        if (!same) {
            const layer = had?.canvas ?? document.createElement('canvas');
            if (layer.width !== width || layer.height !== height) {
                layer.width = width;
                layer.height = height;
            }
            const into = layer.getContext('2d');
            if (!into) {
                return;
            }
            const options: DrawOptions = {
                doc, view, theme: paintTheme(canvasTheme),
                width, height, ratio, showGrid,
                stage: stageShown ? stageRect(doc) : null
            };
            // 除了文档以外，画出来的样子由这些决定；有一样变了，拆好的层就作废。
            const frame = [view, canvasTheme, width, height, showGrid, stageShown, rev, fontRev, mediaRev,
                options.stage?.x, options.stage?.y, options.stage?.width, options.stage?.height];
            const range = had && had.doc !== doc && sameList(splitFrame.current, frame)
                ? changedRange(had.doc as Doc, doc) : null;
            splitFrame.current = frame;
            into.setTransform(1, 0, 0, 1, 0, 0);
            /*
             * 拆层叠出来的和整张画的，在上层节点的抗锯齿边上会有零星几个像素深浅不同（透明图
             * 上画再叠，和直接画在底图上，Skia 算出来不完全一样）。动着的时候看不出来，停下来
             * 就整张补画一遍，静止的画面和以前一个像素都不差。补画不算文档变了：拆好的层和
             * 上一段范围都留着，停一下接着拖还能直接用。
             */
            const settling = exact.current;
            exact.current = false;
            const layered = !settling && range !== null &&
                drawLayered(into, options, frame, range, split, lastRange.current);
            if (!layered) {
                if (!settling) {
                    split.current = null;
                }
                into.clearRect(0, 0, width, height);
                draw(into, options);
            }
            if (!settling) {
                lastRange.current = range;
            }
            window.clearTimeout(settle.current);
            if (layered) {
                settle.current = window.setTimeout(() => {
                    exact.current = true;
                    repaintNow.current();
                }, SETTLE_MS);
            }
            bakedRev.current = rev;
            bakedFonts.current = fontRev;
            bakedMedia.current = mediaRev;
            lastDraw.current = {view, theme: canvasTheme, ratio, showGrid, stage: stageShown};
            baked.current = {
                canvas: layer, doc, view, theme: canvasTheme,
                width, height, grid: showGrid, stage: stageShown
            };
        }

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        const layer = baked.current?.canvas;
        if (layer) {
            ctx.drawImage(layer, 0, 0);
        }

        if (overlay) {
            ctx.save();
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            overlay(ctx, view);
            ctx.restore();
        }
    }, [doc, view, canvasTheme, stageShown, overlay, onReady, showGrid, rev, fontRev, mediaRev, antsRev, hold]);

    // Painted after layout rather than in an effect body, so the first frame
    // is not a flash of an unsized canvas.
    useEffect(() => {
        const id = requestAnimationFrame(repaint);
        return () => cancelAnimationFrame(id);
    }, [repaint]);

    useEffect(() => {
        if (!patchRef) {
            return undefined;
        }
        patchRef.current = (patched: Doc, area: Rect): void => {
            // 停手补画按的是 React 那份旧文档，会把这一笔正在画的像素抹掉；笔画进行中不补。
            window.clearTimeout(settle.current);
            const el = canvas.current;
            const layer = baked.current?.canvas;
            const last = lastDraw.current;
            if (!el || !layer || !last) {
                return;
            }
            const {ratio} = last;
            // 文档矩形 → 屏幕 → 设备像素，四边各放一像素，抗锯齿的边不留缝。
            const on = rectTransform(last.view.matrix, area);
            const x0 = Math.max(0, Math.floor((on.x - 1) * ratio));
            const y0 = Math.max(0, Math.floor((on.y - 1) * ratio));
            const x1 = Math.min(layer.width, Math.ceil((on.x + on.width + 1) * ratio));
            const y1 = Math.min(layer.height, Math.ceil((on.y + on.height + 1) * ratio));
            if (x1 <= x0 || y1 <= y0) {
                return;
            }
            const into = layer.getContext('2d');
            const ctx = el.getContext('2d');
            if (!into || !ctx) {
                return;
            }
            into.save();
            into.setTransform(1, 0, 0, 1, 0, 0);
            into.beginPath();
            into.rect(x0, y0, x1 - x0, y1 - y0);
            into.clip();
            into.clearRect(x0, y0, x1 - x0, y1 - y0);
            draw(into, {
                doc: patched, view: last.view, theme: paintTheme(last.theme),
                width: layer.width, height: layer.height, ratio, showGrid: last.showGrid,
                stage: last.stage ? stageRect(patched) : null
            });
            into.restore();

            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.beginPath();
            ctx.rect(x0, y0, x1 - x0, y1 - y0);
            ctx.clip();
            ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
            ctx.drawImage(layer, 0, 0);
            const over = latestOverlay.current;
            if (over) {
                ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
                over(ctx, last.view);
            }
            ctx.restore();
        };
        return () => {
            patchRef.current = null;
        };
    }, [patchRef]);

    /*
     * 观察者只建一次，回调里叫最新的 repaint。
     *
     * repaint 每次渲染都是新的（overlay 每次都换），以前这个 effect 跟着它重建观察者 ——
     * 新的观察者一 observe 就回调一次，于是拖动时每动一下都多量一次外框（强制布局）、
     * 再整张重画一遍，画布一帧画两次。
     */
    const repaintNow = useRef(repaint);
    repaintNow.current = repaint;
    useEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        const observer = new ResizeObserver(() => {
            // 边框和内边距也要算进去，所以这里仍量外框（一次，不在每帧路径上）
            const r = el.getBoundingClientRect();
            boxRef.current = {width: r.width, height: r.height};
            repaintNow.current();
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    /*
     * 字体是异步到位的。
     *
     * 几兆的中文字体只在选中时才去取，取回来的时候这一帧早画完了 —— 没有这一
     * 下重画，选了字体画布上要等下一次别的操作才变样，看起来就是没生效。顺手
     * 把量好的文字尺寸作废：之前量的是回退字体的宽度和基线。
     *
     * 注意这里必须**动版本号**，不能只叫一次 repaint：上面那张烤好的文档层是按
     * 「画出来会不会不一样」判定复用的，而字体到位时 doc、视口、主题、尺寸一个
     * 都没变 —— 光重画一遍只会把同一张旧位图再贴一次，字还是回退字体。这正是
     * 「下完了画面不变、随便挪一下文字才变」的来由：挪一下换了新的 doc 对象。
     */
    useEffect(() => onFontsChanged(() => {
        clearTextCache();
        bumpFonts();
    }), []);

    /*
     * Wheel: zoom with ctrl or a pinch, pan otherwise.
     *
     * That is the convention every canvas app has settled on, and a trackpad
     * pinch arrives as a wheel event with ctrlKey set whether or not any key
     * is down. Non-passive because a zoom must not also scroll the page.
     */
    useEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const box = el.getBoundingClientRect();
            const at = vec(e.clientX - box.left, e.clientY - box.top);
            const {view: now, onView: set} = latest.current;
            if (e.ctrlKey || e.metaKey) {
                // The exponent keeps a notch feeling the same at every zoom;
                // the divisor is what makes a trackpad pinch not fly off.
                set(zoomBy(now, Math.exp(-e.deltaY / 240), at));
                return;
            }
            /*
             * Shift+滚轮是横向滚动。
             *
             * Figma、Illustrator、浏览器本身都是这个约定。有些平台会自己把
             * Shift+滚轮翻译成 deltaX，有些不会 —— 所以两边都认：谁有值用谁，
             * 都没有就把 deltaY 挪到横轴上。
             */
            if (e.shiftKey) {
                const along = e.deltaX !== 0 ? e.deltaX : e.deltaY;
                set(pan(now, -along, 0));
                return;
            }
            set(pan(now, -e.deltaX, -e.deltaY));
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, []);

    /*
     * Space-drag and middle-drag pan, whatever tool is selected.
     *
     * Held on the window rather than the canvas: a pan that leaves the canvas
     * should keep panning, and letting go outside should still end it.
     */
    const panning = useRef<{from: {x: number; y: number}} | null>(null);
    const space = useRef(false);
    useEffect(() => {
        const down = (e: KeyboardEvent): void => {
            if (e.code === 'Space' && !e.repeat) {
                space.current = true;
            }
        };
        const up = (e: KeyboardEvent): void => {
            if (e.code === 'Space') {
                space.current = false;
            }
        };
        window.addEventListener('keydown', down);
        window.addEventListener('keyup', up);
        return () => {
            window.removeEventListener('keydown', down);
            window.removeEventListener('keyup', up);
        };
    }, []);

    /*
     * 双指缩放和平移。
     *
     * 手机上没有滚轮、没有空格、没有中键 —— 上面那三条平移缩放的路一条都走不通，
     * 画布只能停在初始位置。两根手指是触屏上通用的「看这块」手势。
     *
     * 记着每根手指最后的位置：两根都在时，中点的位移是平移量、间距的比值是缩放
     * 倍数，两件事同时做，就跟捏着一张纸一样。第二根手指按下时要把第一根可能已经
     * 开始的笔画取消掉（`onPointerCancel`），否则会在图上留下一道。
     */
    const touches = useRef(new Map<number, {x: number; y: number}>());
    const gesture = useRef<{centre: {x: number; y: number}; span: number} | null>(null);
    /** 手势期间攒下的下一帧视口，rAF 里统一提交。 */
    const pending = useRef<Viewport | null>(null);
    const frame = useRef(0);

    const twoFingers = (): {centre: {x: number; y: number}; span: number} | null => {
        const pts = [...touches.current.values()];
        if (pts.length < 2) {
            return null;
        }
        const [a, b] = pts;
        return {
            centre: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2},
            span: Math.hypot(b.x - a.x, b.y - a.y)
        };
    };

    /*
     * 视口更新按帧提交。
     *
     * 手指划动一次能来十几个 pointermove，每个都 setState 会在一帧里重渲染十几次；
     * 而重渲染本身又可能同步派发事件，一来一回把主线程占满，页面就没响应了。
     */
    const queueView = (next: Viewport): void => {
        pending.current = next;
        if (frame.current) {
            return;
        }
        frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            const v = pending.current;
            pending.current = null;
            if (v) {
                latest.current.onView(v);
            }
        });
    };
    useEffect(() => () => {
        if (frame.current) {
            cancelAnimationFrame(frame.current);
        }
    }, []);

    const handleDown = (e: React.PointerEvent): void => {
        if (e.pointerType === 'touch') {
            touches.current.set(e.pointerId, {x: e.clientX, y: e.clientY});
            if (touches.current.size === 2) {
                // 第二根手指落下：这不是画画，是要看画。把第一根已经起头的笔画撤掉。
                gesture.current = twoFingers();
                /*
                 * 只递必要的几个字段，不要 `{...e}`。
                 *
                 * React 的合成事件是池化对象，展开它会把每一个 getter 都读一遍，
                 * 其中一些在事件已经交还之后访问会抛错 —— 抛在 pointerdown 里，
                 * 整条手势链就断在那里，表现是页面像卡死了一样。
                 */
                onPointerCancel?.({
                    currentTarget: e.currentTarget,
                    target: e.target,
                    pointerId: e.pointerId,
                    pointerType: e.pointerType,
                    preventDefault: () => {},
                    stopPropagation: () => {}
                } as unknown as React.PointerEvent);
                return;
            }
            if (touches.current.size > 2) {
                /*
                 * 三根以上不是画布的事。
                 *
                 * 把两指手势清掉再走，别让它悬着 —— 手指抬完之后会拿着过期的中心点
                 * 再算一次，画面跳一下。
                 */
                gesture.current = null;
                panning.current = null;
                return;
            }
        }
        if (e.button === 1 || (e.button === 0 && space.current)) {
            e.preventDefault();
            panning.current = {from: {x: e.clientX, y: e.clientY}};
            (e.target as Element).setPointerCapture?.(e.pointerId);
            return;
        }
        onPointerDown?.(e);
    };
    const handleMove = (e: React.PointerEvent): void => {
        if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) {
            touches.current.set(e.pointerId, {x: e.clientX, y: e.clientY});
            const now = twoFingers();
            const was = gesture.current;
            /*
             * 只有两根手指都在时才接管；一根手指要照常落到 onPointerMove 去画画。
             *
             * 这里最初写成「是 touch 就拦下」，于是单指绘制的移动全被吃掉 ——
             * 按得下、抬得起，中间一动不动，画不出任何东西。
             */
            if (now && was) {
                const box = host.current?.getBoundingClientRect();
                // 从还没提交的那份接着算，否则一帧里的几次移动只有最后一次算数。
                const base = pending.current ?? latest.current.view;
                // 先按中点的位移平移，再以中点为锚缩放 —— 顺序反了会绕着旧位置转。
                let next = pan(base, now.centre.x - was.centre.x, now.centre.y - was.centre.y);
                if (was.span > 8 && now.span > 8) {
                    const at = vec(
                        now.centre.x - (box?.left ?? 0),
                        now.centre.y - (box?.top ?? 0)
                    );
                    next = zoomBy(next, now.span / was.span, at);
                }
                queueView(next);
                gesture.current = now;
                return;
            }
            if (now) {
                gesture.current = now;
                return;
            }
        }
        const drag = panning.current;
        if (drag) {
            const {view: now, onView: set} = latest.current;
            set(pan(now, e.clientX - drag.from.x, e.clientY - drag.from.y));
            drag.from = {x: e.clientX, y: e.clientY};
            return;
        }
        onPointerMove?.(e);
    };
    const handleUp = (e: React.PointerEvent): void => {
        if (e.pointerType === 'touch') {
            const wasGesture = touches.current.size >= 2;
            touches.current.delete(e.pointerId);
            if (touches.current.size < 2) {
                gesture.current = null;
            }
            if (wasGesture) {
                // 手势收尾，不该被当成一次点击或一笔的结束。
                return;
            }
        }
        if (panning.current) {
            panning.current = null;
            (e.target as Element).releasePointerCapture?.(e.pointerId);
            return;
        }
        onPointerUp?.(e);
    };

    return (
        <div
            className="p2-canvas"
            ref={host}
            style={{cursor: cursor ?? 'default'}}
            onPointerDown={handleDown}
            onPointerMove={handleMove}
            onPointerUp={handleUp}
            onPointerCancel={e => {
                // 手指从手势里退出时不该再当成「抬笔」，交给同一条收尾逻辑。
                if (e.pointerType === 'touch') {
                    touches.current.delete(e.pointerId);
                    if (touches.current.size < 2) {
                        gesture.current = null;
                    }
                }
                onPointerCancel?.(e);
            }}
            onContextMenu={e => {
                e.preventDefault();
                onMenu?.({x: e.clientX, y: e.clientY});
            }}
        >
            <canvas
                ref={el => {
                    canvas.current = el;
                    onCanvas?.(el, () => baked.current?.canvas ?? null);
                }}
            />
            {children}
        </div>
    );
};

export default Canvas;
