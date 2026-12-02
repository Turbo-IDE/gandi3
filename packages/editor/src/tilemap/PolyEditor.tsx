import React, {useEffect, useRef} from 'react';
import type {Tileset} from './api';

/**
 * 自己画一块瓦片的碰撞形状：一个凸多边形。
 *
 * 画布上是这块瓦片放大的样子。拖顶点改位置；点空白处、点边上加一个顶点；右键点顶点删掉它
 * （至少留三个）。顶点对齐到八分之一格，按住 Shift 对齐到这块瓦片自己的像素（贴着图的边缘摆）。
 * 画成凹的会自动补成凸的 —— 引擎只认凸多边形。
 */

interface Props {
    tileset: Tileset;
    index: number;
    /** 现在的顶点 [x, y, …]，格内 0–1。 */
    poly: number[];
    onChange: (poly: number[]) => void;
}

const SIZE = 200;
const PAD = 12;
const STEP = 8;
const GRAB = 9;

const PolyEditor: React.FC<Props> = ({tileset, index, poly, onChange}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    /** 正拖着的那个顶点现在在哪儿（引擎会把顶点重排成凸包，下标靠不住，按位置认）。 */
    const dragging = useRef<[number, number] | null>(null);
    const points = useRef<number[]>(poly);
    points.current = poly;
    const inner = SIZE - (PAD * 2);
    const toView = (v: number): number => PAD + (v * inner);
    // 细的一档：瓦片本身一像素一格（太大的瓦片封顶 64 份，再细在这块画布上点不准）
    const fine = Math.max(STEP, Math.min(64, Math.round(tileset.tileWidth) || STEP));
    const snap = (v: number, precise = false): number => {
        const step = precise ? fine : STEP;
        return Math.max(0, Math.min(1, Math.round(((v - PAD) / inner) * step) / step));
    };
    const image = tileset.image;

    const draw = (): void => {
        const canvas = ref.current;
        if (!canvas) {
            return;
        }
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(SIZE * dpr);
        canvas.height = Math.round(SIZE * dpr);
        const c = canvas.getContext('2d');
        if (!c) {
            return;
        }
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.clearRect(0, 0, SIZE, SIZE);
        c.imageSmoothingEnabled = false;
        // 这一格的图
        const rects: Uint16Array | undefined = tileset.atlas?.rects;
        const res = tileset.resolution || 1;
        if (image && rects) {
            const tw = tileset.tileWidth * res;
            const th = tileset.tileHeight * res;
            c.globalAlpha = 0.9;
            c.drawImage(image, rects[index * 4], rects[(index * 4) + 1], tw, th, PAD, PAD, inner, inner);
            c.globalAlpha = 1;
        }
        // 八分之一格的网格
        c.strokeStyle = 'rgba(255,255,255,0.14)';
        c.lineWidth = 1;
        c.beginPath();
        for (let i = 0; i <= STEP; i++) {
            const at = Math.round(toView(i / STEP)) + 0.5;
            c.moveTo(at, PAD);
            c.lineTo(at, PAD + inner);
            c.moveTo(PAD, at);
            c.lineTo(PAD + inner, at);
        }
        c.stroke();
        c.strokeStyle = 'rgba(255,255,255,0.5)';
        c.strokeRect(PAD + 0.5, PAD + 0.5, inner, inner);
        // 多边形
        const p = points.current;
        c.beginPath();
        for (let i = 0; i < p.length; i += 2) {
            if (i === 0) {
                c.moveTo(toView(p[i]), toView(p[i + 1]));
            } else {
                c.lineTo(toView(p[i]), toView(p[i + 1]));
            }
        }
        c.closePath();
        c.fillStyle = 'rgba(250, 89, 76, 0.38)';
        c.fill();
        c.strokeStyle = 'rgba(250, 89, 76, 0.95)';
        c.lineWidth = 1.5;
        c.stroke();
        for (let i = 0; i < p.length; i += 2) {
            c.beginPath();
            c.arc(toView(p[i]), toView(p[i + 1]), 4.5, 0, Math.PI * 2);
            c.fillStyle = '#fff';
            c.fill();
            c.strokeStyle = 'rgba(0,0,0,0.75)';
            c.lineWidth = 1.5;
            c.stroke();
        }
    };
    useEffect(draw);

    const local = (e: React.PointerEvent | React.MouseEvent): [number, number] => {
        const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
        return [e.clientX - box.left, e.clientY - box.top];
    };
    const vertexAt = (x: number, y: number): number => {
        const p = points.current;
        let best = -1;
        let gap = GRAB;
        for (let i = 0; i < p.length; i += 2) {
            const d = Math.hypot(toView(p[i]) - x, toView(p[i + 1]) - y);
            if (d <= gap) {
                gap = d;
                best = i;
            }
        }
        return best;
    };

    return (
        <canvas
            ref={ref}
            className="tmx-poly"
            style={{width: SIZE, height: SIZE}}
            onContextMenu={e => {
                e.preventDefault();
                const [x, y] = local(e);
                const hit = vertexAt(x, y);
                const p = points.current;
                if (hit >= 0 && p.length > 6) {
                    onChange(p.filter((_, i) => i !== hit && i !== hit + 1));
                }
            }}
            onPointerDown={e => {
                if (e.button !== 0) {
                    return;
                }
                const [x, y] = local(e);
                const hit = vertexAt(x, y);
                if (hit < 0) {
                    // 加一个顶点，接着就拖着它
                    const p = points.current.slice();
                    const nx = snap(x, e.shiftKey);
                    const ny = snap(y, e.shiftKey);
                    p.push(nx, ny);
                    dragging.current = [nx, ny];
                    onChange(p);
                } else {
                    dragging.current = [points.current[hit], points.current[hit + 1]];
                }
                e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
                const held = dragging.current;
                if (!held) {
                    return;
                }
                const [x, y] = local(e);
                const nx = snap(x, e.shiftKey);
                const ny = snap(y, e.shiftKey);
                if (held[0] === nx && held[1] === ny) {
                    return;
                }
                const p = points.current;
                const next = p.slice();
                let at = -1;
                for (let i = 0; i < p.length; i += 2) {
                    if (p[i] === held[0] && p[i + 1] === held[1]) {
                        at = i;
                        break;
                    }
                }
                if (at < 0) {
                    // 上一步它被拖进了多边形里面，凸包把它去掉了：重新加回来
                    next.push(nx, ny);
                } else {
                    next[at] = nx;
                    next[at + 1] = ny;
                }
                dragging.current = [nx, ny];
                onChange(next);
            }}
            onPointerUp={e => {
                dragging.current = null;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                }
            }}
        />
    );
};

export default PolyEditor;
