/**
 * 作品名框的宽度：拖框的右边缘改，双击恢复，记在这台机器上（反馈 #304）。
 *
 * 宽度写成 `.app-title` 上的 CSS 变量 `--title-w`，不直接写在输入框上：顶栏挤的时候那几档
 * （app-bar.css 的 data-fit）要能照样把它收窄，写成行内宽度就把它们压住了。
 */
import React, {useCallback, useRef, useState} from 'react';
import {t} from '@/i18n';

const KEY = 'gandi3.titleWidth';
export const TITLE_WIDTH_DEFAULT = 200;
const MIN = 120;
const MAX = 480;

const clamp = (w: number): number => Math.round(Math.min(MAX, Math.max(MIN, w)));

const read = (): number => {
    try {
        const v = Number(localStorage.getItem(KEY));
        return Number.isFinite(v) && v > 0 ? clamp(v) : TITLE_WIDTH_DEFAULT;
    } catch {
        return TITLE_WIDTH_DEFAULT;
    }
};

const write = (w: number): void => {
    try {
        if (w === TITLE_WIDTH_DEFAULT) localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, String(w));
    } catch {
        // 存不下就只在这一次打开里生效
    }
};

export const useTitleWidth = (): [number, (w: number) => void] => {
    const [width, setWidth] = useState(read);
    const set = useCallback((w: number) => setWidth(clamp(w)), []);
    return [width, set];
};

/**
 * 这一刻作品名框最宽能拉到多宽，顶栏才不至于收起来。
 *
 * 顶栏只在中间那条还能对着窗口正中放下时保持原样（见 AppBar 的 solve），放不下就先把作品名
 * 收窄 —— 那样拖宽反而变窄，拖手也跟着藏了，拉不回来。所以左区最多长到
 * (可用宽度 − 中间那条 − 两道间距) ÷ 2。
 * @param handle 拖手本身，用来找到顶栏。
 * @param current 作品名框现在的宽度。
 * @returns 上限（像素）。
 */
const roomFor = (handle: HTMLElement, current: number): number => {
    const bar = handle.closest('.app-bar') as HTMLElement | null;
    const left = bar?.querySelector('.app-bar-left') as HTMLElement | null;
    const strip = bar?.querySelector('.pb') as HTMLElement | null;
    if (!bar || !left) return MAX;
    const style = getComputedStyle(bar);
    const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const gap = parseFloat(style.columnGap) || 0;
    const side = Math.floor((room - (strip?.offsetWidth ?? 0) - (2 * gap)) / 2);
    // 左区最多长到 side；右区比 side 还宽时这里本来就放不下，不让再长
    const grow = side - left.offsetWidth;
    return Math.max(current, Math.min(MAX, current + grow - 1));
};

/** 叠在作品名框右边缘的一条拖手。 */
export const TitleResizeHandle: React.FC<{width: number; onChange: (w: number) => void}> = ({width, onChange}) => {
    const drag = useRef<{x: number; w: number; last: number; max: number} | null>(null);
    return (
        <div
            className="app-title-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('拖动调整作品名宽度，双击恢复')}
            title={t('拖动调整作品名宽度，双击恢复')}
            onPointerDown={e => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {x: e.clientX, w: width, last: width, max: roomFor(e.currentTarget, width)};
            }}
            onPointerMove={e => {
                const d = drag.current;
                if (!d) return;
                d.last = Math.min(d.max, clamp(d.w + (e.clientX - d.x)));
                onChange(d.last);
            }}
            onPointerUp={e => {
                const d = drag.current;
                drag.current = null;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                if (d) write(d.last);
            }}
            onPointerCancel={() => {
                drag.current = null;
            }}
            onDoubleClick={() => {
                onChange(TITLE_WIDTH_DEFAULT);
                write(TITLE_WIDTH_DEFAULT);
            }}
        />
    );
};
