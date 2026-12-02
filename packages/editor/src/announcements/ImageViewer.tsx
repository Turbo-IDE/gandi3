import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import {useExit} from './useExit';

/**
 * 公告里的看图：点正文里的图打开，铺满窗口看。
 *
 * 滚轮按指针所在的点缩放，放大后拖着看；双击在「适应窗口」和 2 倍之间切；←/→ 换同一条公告里
 * 的上一张、下一张；Esc 或点空白处关掉。Esc 在捕获阶段接住，不让底下的公告框跟着关。
 *
 * 长图（海报那种，比窗口细长得多）整张塞进窗口就成了一条缝：这种图一打开就按窗口宽度摆、从顶上
 * 开始看，滚轮改成上下滚，Ctrl + 滚轮才缩放。
 *
 * 层级 320：压在公告框（300）上面。
 */

export interface ViewerImage {
    src: string;
    alt: string;
}

const MIN = 1;
const MAX = 8;

interface View {
    scale: number;
    x: number;
    y: number;
}

const FIT: View = {scale: 1, x: 0, y: 0};

/** 长图打开时按原图的多少倍显示。 */
const LONG_ZOOM = 0.67;

const ImageViewer: React.FC<{
    images: ViewerImage[];
    index: number;
    onIndex: (index: number) => void;
    onClose: () => void;
}> = ({images, index, onIndex, onClose: closed}) => {
    const [closing, onClose] = useExit(closed, 180);
    const [view, setView] = useState<View>(FIT);
    // 这张图的「适应窗口」：普通图是整张放下，长图是按宽度摆、顶对齐
    const [base, setBase] = useState<View>(FIT);
    const [long, setLong] = useState(false);
    // 「整张放下」时的显示尺寸和原图宽度：百分比按原图算，长图的放大上限按它的起点算
    const fitted = useRef({w: 0, h: 0, natural: 0});
    const maxScale = useRef(MAX);
    const drag = useRef<{x: number; y: number; vx: number; vy: number; moved: boolean} | null>(null);
    const stage = useRef<HTMLDivElement>(null);
    const image = images[index];
    const many = images.length > 1;

    useEffect(() => {
        setView(FIT);
        setBase(FIT);
        setLong(false);
        maxScale.current = MAX;
    }, [index]);

    /** 长图上下不许拖出头：图的上下沿最多到窗口边上。 */
    const clampY = useCallback((v: View): View => {
        const box = stage.current?.getBoundingClientRect();
        if (!box) {
            return v;
        }
        const half = (fitted.current.h * v.scale - box.height) / 2;
        if (half <= 0) {
            return {...v, y: 0};
        }
        return {...v, y: Math.min(half, Math.max(-half, v.y))};
    }, []);

    const onLoad = (e: React.SyntheticEvent<HTMLImageElement>): void => {
        const img = e.currentTarget;
        const box = stage.current?.getBoundingClientRect();
        // transform 还是 scale(1) 的时候量，量到的就是「整张放下」时的尺寸
        const rect = img.getBoundingClientRect();
        fitted.current = {w: rect.width, h: rect.height, natural: img.naturalWidth};
        if (!box || !rect.width) {
            return;
        }
        const tall = img.naturalHeight / img.naturalWidth > (box.height / box.width) * 1.8;
        if (!tall) {
            return;
        }
        // 原图（海报是 1920 宽）照 100% 摆太大，默认按原图的 67%，窗口窄了再按窗口宽
        const width = Math.min(box.width - 144, img.naturalWidth * LONG_ZOOM);
        const scale = width / rect.width;
        maxScale.current = Math.max(MAX, scale * 4);
        const start = clampY({scale, x: 0, y: Number.MAX_SAFE_INTEGER});
        setLong(true);
        setBase(start);
        setView(start);
    };

    /** 以屏幕上 (cx, cy) 这一点为中心缩放到 next 倍：那一点下面的像素不动。 */
    const zoomAt = useCallback((next: number, cx?: number, cy?: number) => {
        setView(prev => {
            const scale = Math.min(maxScale.current, Math.max(MIN, next));
            if (scale === MIN) {
                return FIT;
            }
            const box = stage.current?.getBoundingClientRect();
            const ox = box && cx !== undefined ? cx - (box.left + box.width / 2) : 0;
            const oy = box && cy !== undefined ? cy - (box.top + box.height / 2) : 0;
            const k = scale / prev.scale;
            return {scale, x: ox - (ox - prev.x) * k, y: oy - (oy - prev.y) * k};
        });
    }, []);

    const step = useCallback((delta: number) => {
        if (many) {
            onIndex((index + delta + images.length) % images.length);
        }
    }, [many, index, images.length, onIndex]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            } else if (e.key === 'ArrowLeft') {
                step(-1);
            } else if (e.key === 'ArrowRight') {
                step(1);
            } else if (e.key === '+' || e.key === '=') {
                zoomAt(view.scale * 1.5);
            } else if (e.key === '-') {
                zoomAt(view.scale / 1.5);
            } else if (e.key === '0') {
                setView(base);
            } else {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose, step, zoomAt, view.scale, base]);

    // React 的 onWheel 是被动监听，preventDefault 不管用，所以自己挂
    useEffect(() => {
        const el = stage.current;
        if (!el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            if (long && !e.ctrlKey && !e.metaKey) {
                setView(v => clampY({...v, y: v.y - e.deltaY}));
                return;
            }
            zoomAt(view.scale * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [zoomAt, view.scale, long, clampY]);

    if (!image) {
        return null;
    }

    const onPointerDown = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        drag.current = {x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false};
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: React.PointerEvent): void => {
        const d = drag.current;
        if (!d) {
            return;
        }
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) {
            d.moved = true;
        }
        if (view.scale > MIN) {
            setView(v => (long ? clampY({...v, y: d.vy + dy}) : {...v, x: d.vx + dx, y: d.vy + dy}));
        }
    };
    const onPointerUp = (e: React.PointerEvent): void => {
        const d = drag.current;
        drag.current = null;
        // 没拖动、按在图外面：等于点了空白处
        if (d && !d.moved && e.target === e.currentTarget) {
            onClose();
        }
    };

    // onMouseDown 拦一下：React 的事件顺着组件树冒泡（不管 portal），不拦的话按一下就把底下的公告框也关了
    return createPortal(
        <div
            className={`viewer${closing ? ' is-closing' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-label={image.alt || t('图片')}
            onMouseDown={e => e.stopPropagation()}
        >
            <div
                ref={stage}
                className={`viewer-stage${view.scale > MIN ? ' is-zoomed' : ''}`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onDoubleClick={e => zoomAt(view.scale > MIN ? MIN : 2, e.clientX, e.clientY)}
            >
                <img
                    key={image.src}
                    className="viewer-img"
                    src={image.src}
                    alt={image.alt}
                    draggable={false}
                    onLoad={onLoad}
                    style={{transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`}}
                />
            </div>
            {/* 长图铺满整个窗口高度，说明压在图上反而挡着，不画 */}
            {image.alt && !long ? <div className="viewer-caption">{image.alt}</div> : null}
            {many ? (
                <>
                    <button type="button" className="viewer-nav is-prev" aria-label={t('上一张')} onClick={() => step(-1)}>
                        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3L5 8l5 5" /></svg>
                    </button>
                    <button type="button" className="viewer-nav is-next" aria-label={t('下一张')} onClick={() => step(1)}>
                        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 3l5 5-5 5" /></svg>
                    </button>
                </>
            ) : null}
            <div className="viewer-bar">
                {many ? <span className="viewer-count">{index + 1} / {images.length}</span> : null}
                <button type="button" aria-label={t('缩小')} disabled={view.scale <= MIN}
                    onClick={() => zoomAt(view.scale / 1.5)}>
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 8h9" /></svg>
                </button>
                <button type="button" className="viewer-zoom" aria-label={t('适应窗口')} onClick={() => setView(base)}>
                    {Math.round(fitted.current.natural ?
                        (fitted.current.w * view.scale / fitted.current.natural) * 100 : view.scale * 100)}%
                </button>
                <button type="button" aria-label={t('放大')} disabled={view.scale >= maxScale.current}
                    onClick={() => zoomAt(view.scale * 1.5)}>
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 8h9M8 3.5v9" /></svg>
                </button>
                <span className="viewer-sep" />
                <a href={image.src} target="_blank" rel="noopener noreferrer" aria-label={t('在新窗口打开原图')}
                    title={t('在新窗口打开原图')}>
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                        <path d="M9 2.8h4.2V7M13.2 2.8L7.6 8.4M11.6 9.6v3.6H2.8V4.4h3.6" />
                    </svg>
                </a>
                <button type="button" aria-label={t('关闭')} onClick={onClose}>
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
                </button>
            </div>
        </div>,
        document.body
    );
};

export default ImageViewer;
