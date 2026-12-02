import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Doc, docBounds} from '../model/doc';
import {rectTransform, rectUnion} from '../model/geom';
import {stageRect} from '../model/snap';
import {Viewport, pan} from '../render/viewport';

/**
 * 画布的两条滚动条（反馈 #70）。
 *
 * 画布是无限的，视口只是一个矩阵（见 render/viewport），本来没有「滚动范围」可言。
 * 这里给它定一个：内容和舞台框的并集，四周各放出半屏 —— 这样能把东西滚到屏幕正中
 * 以外，又不会一拖就飞到天边；指针已经平移到这片范围外面时，范围跟着把当前视口
 * 包进去（滑块顶到头、变短），跟 Figma、Illustrator 一个手感。
 *
 * 覆盖在画布上，不让位：两条细条贴在可用区域（左边图层卡片、右边属性栏、底下造型
 * 条之间）的右沿和下沿，只有细条本身接指针，画布别处照常画。拖滑块平移视口；点
 * 轨道空白处翻一屏。滚动条跟着视口走：缩放、平移、换造型都在下一次渲染里对上。
 */

/** 滑块最短多长，CSS 像素：内容再大，滑块也得能按得住。 */
const MIN_THUMB = 24;

interface Span {
    /** 可见区在这条轴上的起止，画布局部的 CSS 像素。 */
    from: number;
    to: number;
}

interface Bar {
    /** 滑块在轨道里的起点和长度，CSS 像素。 */
    start: number;
    size: number;
    /** 滑块挪一个像素，画面要平移多少屏幕像素。 */
    scale: number;
}

/** 一条轴上：可见区 [v0, v1]，内容 [c0, c1]（屏幕坐标），算滑块。没得滚就是 null。 */
const barFor = (visible: Span, c0: number, c1: number): Bar | null => {
    const length = visible.to - visible.from;
    if (length < MIN_THUMB * 2) {
        return null;
    }
    const pad = length / 2;
    const r0 = Math.min(c0 - pad, visible.from);
    const r1 = Math.max(c1 + pad, visible.to);
    const scale = (r1 - r0) / length;
    let size = length / scale;
    let start = (visible.from - r0) / scale;
    if (size >= length - 0.5) {
        return null;
    }
    if (size < MIN_THUMB) {
        // 滑块被撑到最短：剩下那段轨道按比例摊开，拖起来照样一一对应。
        const free = length - MIN_THUMB;
        start = free * (start / Math.max(1e-9, length - size));
        size = MIN_THUMB;
        return {start, size, scale: (r1 - r0 - length) / Math.max(1, free)};
    }
    return {start, size, scale};
};

export interface ScrollbarsProps {
    doc: Doc;
    view: Viewport;
    onView: (next: Viewport) => void;
    on: boolean;
}

const Scrollbars: React.FC<ScrollbarsProps> = ({doc, view, onView, on}) => {
    const across = useRef<HTMLDivElement>(null);
    const down = useRef<HTMLDivElement>(null);
    /** 两条轨道在画布局部坐标里占的那一段；画布、面板一变就重量。 */
    const [spans, setSpans] = useState<{x: Span; y: Span} | null>(null);
    const [held, setHeld] = useState<'x' | 'y' | null>(null);

    useLayoutEffect(() => {
        const h = across.current;
        const v = down.current;
        const canvas = h?.parentElement?.querySelector<HTMLElement>('.p2-canvas');
        if (!h || !v || !canvas) {
            return undefined;
        }
        const measure = (): void => {
            const c = canvas.getBoundingClientRect();
            const a = h.getBoundingClientRect();
            const b = v.getBoundingClientRect();
            const next = {
                x: {from: a.left - c.left, to: a.right - c.left},
                y: {from: b.top - c.top, to: b.bottom - c.top}
            };
            setSpans(was => (was &&
                was.x.from === next.x.from && was.x.to === next.x.to &&
                was.y.from === next.y.from && was.y.to === next.y.to ? was : next));
        };
        measure();
        // 轨道的位置跟着 CSS 变量走（属性栏收起、造型条折叠），画布尺寸也会变：都盯着。
        const ro = new ResizeObserver(measure);
        ro.observe(canvas);
        ro.observe(h);
        ro.observe(v);
        return () => ro.disconnect();
    }, [on]);

    /** 内容 + 舞台框，文档坐标。只随文档变，平移缩放时不用重算。 */
    const content = useMemo(() => rectUnion(docBounds(doc), stageRect(doc)), [doc]);

    let bx: Bar | null = null;
    let by: Bar | null = null;
    if (on && spans && content) {
        const onScreen = rectTransform(view.matrix, content);
        bx = barFor(spans.x, onScreen.x, onScreen.x + onScreen.width);
        by = barFor(spans.y, onScreen.y, onScreen.y + onScreen.height);
    }

    /** 拖滑块：比例按按下那一刻冻住，拖的途中范围变了滑块也不会跟指针脱节。 */
    const grab = (axis: 'x' | 'y', bar: Bar) => (e: React.PointerEvent<HTMLDivElement>): void => {
        if (e.button > 0) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        const el = e.currentTarget;
        const start = axis === 'x' ? e.clientX : e.clientY;
        const from = view;
        const {scale} = bar;
        try {
            el.setPointerCapture(e.pointerId);
        } catch {
            /* 有的输入源不给捕获，下面的监听器挂在 window 上照样能拖。 */
        }
        setHeld(axis);
        const move = (ev: PointerEvent): void => {
            const d = ((axis === 'x' ? ev.clientX : ev.clientY) - start) * scale;
            // 滑块往右（下）走，画面往左（上）挪。
            onView(axis === 'x' ? pan(from, -d, 0) : pan(from, 0, -d));
        };
        const stop = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('pointercancel', stop);
            setHeld(null);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
    };

    /** 点轨道空白处：往那边翻九成屏，跟系统滚动条一样。 */
    const page = (axis: 'x' | 'y', bar: Bar | null) => (e: React.PointerEvent<HTMLDivElement>): void => {
        e.stopPropagation();
        if (!bar || e.button > 0 || e.target !== e.currentTarget || !spans) {
            return;
        }
        e.preventDefault();
        const box = e.currentTarget.getBoundingClientRect();
        const at = axis === 'x' ? e.clientX - box.left : e.clientY - box.top;
        const span = axis === 'x' ? spans.x : spans.y;
        const step = (span.to - span.from) * 0.9 * (at < bar.start ? 1 : -1);
        onView(axis === 'x' ? pan(view, step, 0) : pan(view, 0, step));
    };

    const thumb = (axis: 'x' | 'y', bar: Bar | null): React.ReactNode => (bar ? (
        <div
            className="p2-scroll-thumb"
            style={axis === 'x'
                ? {left: bar.start, width: bar.size}
                : {top: bar.start, height: bar.size}}
            onPointerDown={grab(axis, bar)}
        />
    ) : null);

    return (
        <>
            <div
                ref={across}
                className={`p2-scroll p2-scroll-x${bx ? '' : ' is-idle'}${held === 'x' ? ' is-held' : ''}`}
                aria-hidden="true"
                onPointerDown={page('x', bx)}
            >
                {thumb('x', bx)}
            </div>
            <div
                ref={down}
                className={`p2-scroll p2-scroll-y${by ? '' : ' is-idle'}${held === 'y' ? ' is-held' : ''}`}
                aria-hidden="true"
                onPointerDown={page('y', by)}
            >
                {thumb('y', by)}
            </div>
        </>
    );
};

export default Scrollbars;
