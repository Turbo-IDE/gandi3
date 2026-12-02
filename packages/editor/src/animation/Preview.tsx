import React, {useEffect, useRef} from 'react';
import {costumeKey} from '@/vm/tree';
import {clipAt, visualAt, type Frame, type LoopMode, type Track, type Visual} from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

/**
 * 动画预览：在自己的画布上按造型的旋转中心对齐画帧，不碰舞台上的角色（设计稿第 8 节「预览不碰作品」）。
 *
 * 两种用法：
 *  - 播一个片段（片段页）：`frames / fps / loop / tracks`，自己按时间推帧，属性轨道照着叠；
 *  - 画一张定格（动画机的「试一试」）：`still = {costume, vis}`，由沙盒每一下给。
 * 所有帧共用一个取景框（`frameSet`，不给就是这个片段的帧），换帧时画面不跳。
 *
 * 属性轨道在预览里能画出来的：偏移、旋转、缩放、虚像、亮度、颜色、显示。鱼眼、漩涡、像素化、马赛克要着色器，
 * 预览里不画，只在舞台上有。
 */

interface Sprite {
    img: HTMLImageElement;
    /** 真正拿去画的：一般就是 img；像素画 SVG 是先栅格化好的位图。 */
    src: CanvasImageSource;
    /** 画的那张图每舞台单位几个像素（位图分辨率；像素画 SVG 是栅格化的倍数），像素画按它取整数倍放大。 */
    res: number;
    w: number;
    h: number;
    cx: number;
    cy: number;
}

const cache = new Map<string, Sprite>();

/** 写了 crispEdges 的 SVG 造型（像素画）：返回它自己写的宽高（单位 = 舞台单位），否则 null。 */
const pixelSvgSize = (costume: Any): {w: number; h: number} | null => {
    if (costume?.dataFormat !== 'svg' || !costume.asset?.data) {
        return null;
    }
    try {
        const head = new TextDecoder().decode((costume.asset.data as Uint8Array).subarray(0, 4096));
        if (!/shape-rendering\s*=\s*["']crispEdges["']/.test(head)) {
            return null;
        }
        const tag = /<svg\b[^>]*>/.exec(head)?.[0] ?? '';
        const w = Number(/\swidth="([\d.]+)"/.exec(tag)?.[1]);
        const h = Number(/\sheight="([\d.]+)"/.exec(tag)?.[1]);
        return w > 0 && h > 0 ? {w, h} : null;
    } catch {
        return null;
    }
};

const spriteOf = (target: Any, full: string, onLoad: () => void): Sprite | null => {
    const costume = (target?.sprite?.costumes ?? []).find((c: Any) => costumeKey(c) === full);
    if (!costume) {
        return null;
    }
    const key = `${costume.assetId}:${costume.rotationCenterX}:${costume.rotationCenterY}:${costume.bitmapResolution}`;
    const hit = cache.get(key);
    if (hit) {
        return hit.img.complete && hit.w ? hit : null;
    }
    /*
     * 旋转中心和尺寸用造型自己的（造型像素 ÷ 分辨率 = 舞台单位），不问渲染器：没穿过的造型皮肤是懒加载的，
     * 问到的是还没算好的默认值（整张图的中心），帧和帧对不齐。
     */
    const res = costume.bitmapResolution || 1;
    const cx = (costume.rotationCenterX ?? 0) / res;
    const cy = (costume.rotationCenterY ?? 0) / res;
    const img = new Image();
    const s: Sprite = {img, src: img, res, w: 0, h: 0, cx, cy};
    const crisp = pixelSvgSize(costume);
    img.onload = () => {
        s.w = img.naturalWidth / res;
        s.h = img.naturalHeight / res;
        if (crisp) {
            /*
             * 像素画 SVG（写了 crispEdges，一个像素常是 1.5 个单位）当矢量放大时，像素边落在半像素上，
             * 方块之间出一道道细缝。先按 2 倍栅格化（1.5 → 3 像素，整数），之后按整数倍、关平滑画。
             */
            const k = 2;
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(crisp.w * k));
            c.height = Math.max(1, Math.round(crisp.h * k));
            const g = c.getContext('2d');
            if (g) {
                g.drawImage(img, 0, 0, crisp.w * k, crisp.h * k);
                s.src = c;
                s.res = k;
                s.w = crisp.w;
                s.h = crisp.h;
            }
        }
        onLoad();
    };
    try {
        img.src = costume.asset.encodeDataURI();
    } catch {
        return null;
    }
    cache.set(key, s);
    return null;
};

const token = (name: string, fallback: string): string =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

export interface PreviewProps {
    target: Any;
    frames?: Frame[];
    fps?: number;
    loop?: LoopMode;
    tracks?: Track[];
    playing?: boolean;
    speed?: number;
    /** 停着时看哪一帧。 */
    frame?: number;
    onion?: number;
    /** 播放中帧变了。 */
    onFrame?: (index: number) => void;
    /** 播放中拍数变了（时间轴上的播放头）。 */
    onBeat?: (beat: number) => void;
    /** 只播一次的片段播完了。 */
    onDone?: () => void;
    /** 定格一张（动画机的试一试）。 */
    still?: {costume: string | null; vis: Visual | null} | null;
    /** 右栏里的小预览：不画网格，取景更满。 */
    compact?: boolean;
    /** 取景框按这些帧算。 */
    frameSet?: string[];
    /** 停着时选中的那一拍（属性轨道按它叠；不给就是那一帧的开头）。 */
    beat?: number | null;
}

export const Preview: React.FC<PreviewProps> = props => {
    const canvas = useRef<HTMLCanvasElement>(null);
    const live = useRef(props);
    live.current = props;
    const clock = useRef({t: 0, last: 0, shown: '', done: false});
    const framesKey = (props.frames ?? []).map(f => `${f.costume}*${f.d}`).join('|');

    // 换片段从头播
    useEffect(() => {
        clock.current = {t: 0, last: 0, shown: '', done: false};
    }, [framesKey, props.loop]);

    useEffect(() => {
        let raf = 0;
        let dirty = true;
        const redraw = (): void => {
            dirty = true;
        };
        const tick = (now: number): void => {
            raf = requestAnimationFrame(tick);
            const p = live.current;
            const c = clock.current;
            const dt = c.last ? Math.min(0.1, (now - c.last) / 1000) : 0;
            c.last = now;
            let costume: string | null = null;
            let vis: Visual | null = null;
            let index = -1;
            if (p.still !== undefined && p.still !== null) {
                costume = p.still.costume;
                vis = p.still.vis;
            } else {
                const frames = p.frames ?? [];
                const fps = p.fps ?? 8;
                const loop = p.loop ?? 'loop';
                index = Math.min(p.frame ?? 0, Math.max(0, frames.length - 1));
                let beat: number;
                if (p.playing && frames.length) {
                    c.t += dt * (p.speed ?? 1);
                    const at = clipAt(frames, fps, loop, c.t);
                    index = at.index;
                    beat = at.trackPos;
                    if (at.done && !c.done) {
                        c.done = true;
                        p.onDone?.();
                    }
                } else {
                    // 停着时把时钟对到这一帧开头（或选中的那一拍），再按播放就从这里接着走
                    const before = frames.slice(0, index).reduce((s, f) => s + f.d, 0);
                    beat = typeof p.beat === 'number' ? p.beat : before;
                    c.t = beat / Math.max(1, fps);
                    c.done = false;
                }
                costume = frames[index]?.costume ?? null;
                vis = visualAt(p.tracks, beat);
                if (p.playing) {
                    p.onBeat?.(beat);
                }
            }
            const key = `${costume}|${index}|${vis ? JSON.stringify(vis) : ''}`;
            if (key !== c.shown) {
                c.shown = key;
                dirty = true;
                if (p.playing && index >= 0) {
                    p.onFrame?.(index);
                }
            }
            if (dirty) {
                dirty = false;
                draw(costume, vis, index);
            }
        };
        const draw = (costume: string | null, vis: Visual | null, index: number): void => {
            const el = canvas.current;
            if (!el) {
                return;
            }
            const p = live.current;
            const target = p.target;
            const dpr = window.devicePixelRatio || 1;
            const W = el.clientWidth;
            const H = el.clientHeight;
            if (el.width !== Math.round(W * dpr) || el.height !== Math.round(H * dpr)) {
                el.width = Math.round(W * dpr);
                el.height = Math.round(H * dpr);
            }
            const g = el.getContext('2d');
            if (!g) {
                return;
            }
            g.setTransform(dpr, 0, 0, dpr, 0, 0);
            g.clearRect(0, 0, W, H);
            // 取景框：所有帧的并集
            const names = p.frameSet ?? (p.frames ?? []).map(f => f.costume);
            let x0 = Infinity;
            let y0 = Infinity;
            let x1 = -Infinity;
            let y1 = -Infinity;
            let res = 1;
            for (const n of names.length ? names : (costume ? [costume] : [])) {
                const s = spriteOf(target, n, redraw);
                if (s) {
                    res = Math.max(res, s.res);
                    x0 = Math.min(x0, -s.cx);
                    y0 = Math.min(y0, -s.cy);
                    x1 = Math.max(x1, s.w - s.cx);
                    y1 = Math.max(y1, s.h - s.cy);
                }
            }
            if (!Number.isFinite(x0)) {
                return;
            }
            const bw = Math.max(1, x1 - x0);
            const bh = Math.max(1, y1 - y0);
            const fit = Math.min((W * (p.compact ? 0.7 : 0.4)) / bw, (H * (p.compact ? 0.7 : 0.45)) / bh);
            // 像素画放大时按造型像素取整数倍、原点落在整像素上，边缘才干净（分辨率 2 的位图按舞台单位取整会出接缝）
            const perPixel = fit / res;
            const scale = perPixel >= 1 ? Math.floor(perPixel) * res : fit;
            const ox = Math.round((W / 2) - (((x0 + x1) / 2) * scale));
            const oy = Math.round((H / 2) - (((y0 + y1) / 2) * scale));
            if (!p.compact) {
                // 一条地平线（旋转中心那一行）和原点的刻度
                g.strokeStyle = token('--g-line', '#333');
                g.lineWidth = 1;
                g.beginPath();
                g.moveTo(0, Math.round(oy) + 0.5);
                g.lineTo(W, Math.round(oy) + 0.5);
                g.moveTo(Math.round(ox) + 0.5, Math.round(oy) - 6);
                g.lineTo(Math.round(ox) + 0.5, Math.round(oy) + 6);
                g.stroke();
            }
            g.imageSmoothingEnabled = perPixel < 1;
            const paint = (full: string | null, alpha: number, v: Visual | null): void => {
                const s = full ? spriteOf(target, full, redraw) : null;
                if (!s || (v && v.hide)) {
                    return;
                }
                g.save();
                // 舞台坐标的 y 向上，画布的 y 向下
                g.translate(ox + ((v?.ox ?? 0) * scale), oy - ((v?.oy ?? 0) * scale));
                if (v) {
                    g.rotate(((v.rot ?? 0) * Math.PI) / 180);
                    g.scale(v.sx ?? 1, v.sy ?? 1);
                }
                const ghost = v?.fx?.ghost ? Math.max(0, Math.min(100, v.fx.ghost)) / 100 : 0;
                g.globalAlpha = alpha * (1 - ghost);
                const filters: string[] = [];
                if (v?.fx?.brightness) {
                    filters.push(`brightness(${Math.max(0, 1 + (v.fx.brightness / 100))})`);
                }
                if (v?.fx?.color) {
                    filters.push(`hue-rotate(${v.fx.color * 1.8}deg)`);
                }
                g.filter = filters.length ? filters.join(' ') : 'none';
                g.drawImage(s.src, -s.cx * scale, -s.cy * scale, s.w * scale, s.h * scale);
                g.restore();
            };
            const frames = p.frames ?? [];
            const onion = p.still ? 0 : (p.onion ?? 0);
            for (let k = onion; k >= 1; k--) {
                const a = 0.18 / k;
                if (index - k >= 0) {
                    paint(frames[index - k]?.costume ?? null, a, null);
                }
                if (index + k < frames.length) {
                    paint(frames[index + k]?.costume ?? null, a, null);
                }
            }
            paint(costume, 1, vis);
            g.globalAlpha = 1;
        };
        const ro = new ResizeObserver(redraw);
        if (canvas.current) {
            ro.observe(canvas.current);
        }
        raf = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
        };
    }, []);

    // 停着时换了帧、开关洋葱皮、改了轨道都要重画
    useEffect(() => {
        clock.current.shown = '';
    }, [props.frame, props.onion, framesKey, props.tracks, props.beat]);

    return <canvas ref={canvas} className="anim-preview-canvas" />;
};
