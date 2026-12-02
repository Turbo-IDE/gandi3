import React from 'react';
import {tm as mark} from '@/i18n';
import {manager} from './api';

/**
 * 瓦片的碰撞形状：名字、界面上怎么叫、画成什么样。
 *
 * 形状本身的定义在 VM 里（scratch-vm 的 engine/tilemap/shapes.js），这里只取来画：图块集页上的
 * 小图标、往图块上刷时的覆盖、地图上「碰撞」那一层。
 */

export interface ShapeDef {
    name: string;
    label: string;
}

/** 第一个是整格（带「实心」标志的瓦片默认就是它）。 */
export const SHAPE_LIST: ShapeDef[] = [
    {name: 'full', label: mark('整格')},
    {name: 'half-b', label: mark('下半格')},
    {name: 'half-t', label: mark('上半格')},
    {name: 'half-l', label: mark('左半格')},
    {name: 'half-r', label: mark('右半格')},
    {name: 'slope-r', label: mark('往右上的坡')},
    {name: 'slope-l', label: mark('往左上的坡')},
    {name: 'slope-r-low', label: mark('往右上的缓坡，低的一半')},
    {name: 'slope-r-high', label: mark('往右上的缓坡，高的一半')},
    {name: 'slope-l-high', label: mark('往左上的缓坡，高的一半')},
    {name: 'slope-l-low', label: mark('往左上的缓坡，低的一半')},
    {name: 'ceil-r', label: mark('倒过来的坡，右边厚')},
    {name: 'ceil-l', label: mark('倒过来的坡，左边厚')}
];

interface Resolved {
    /** 自己画的多边形的顶点（kind 是 3 时）。 */
    points?: number[] | null;
    kind: number;
    a: number;
    b: number;
    c: number;
    d: number;
}

/** 翻好的形状 → 格子内 0–1 的多边形（y 向下）。 */
export const polygonOf = (shape: Resolved): Array<[number, number]> => {
    if (shape.kind === 3 && shape.points) {
        const out: Array<[number, number]> = [];
        for (let i = 0; i < shape.points.length; i += 2) {
            out.push([shape.points[i], shape.points[i + 1]]);
        }
        return out;
    }
    if (shape.kind === 0) {
        return [[shape.a, shape.b], [shape.c, shape.b], [shape.c, shape.d], [shape.a, shape.d]];
    }
    if (shape.kind === 1) {
        return [[0, 1 - shape.a], [1, 1 - shape.b], [1, 1], [0, 1]];
    }
    return [[0, 0], [1, 0], [1, shape.b], [0, shape.a]];
};

const scratch: Resolved = {kind: 0, a: 0, b: 0, c: 1, d: 1};

/** 一个形状名（加上格子的翻转位）的多边形。名字为空是整格。 */
export const shapePolygon = (
    name: string | undefined | null, flip = 0, poly?: number[] | null
): Array<[number, number]> => {
    const shapes = manager().constructor.shapes;
    return polygonOf(shapes.resolve(shapes.codeOf(name || 'full'), flip, scratch, poly));
};

/** 往画布上描一个多边形的路径（不填、不描边）。 */
export const tracePolygon = (
    c: CanvasRenderingContext2D, points: Array<[number, number]>, x: number, y: number, w: number, h: number
): void => {
    c.beginPath();
    points.forEach(([px, py], i) => {
        if (i === 0) {
            c.moveTo(x + (px * w), y + (py * h));
        } else {
            c.lineTo(x + (px * w), y + (py * h));
        }
    });
    c.closePath();
};

export const ShapeIcon: React.FC<{name: string}> = ({name}) => {
    const points = shapePolygon(name).map(([x, y]) => `${2 + (x * 16)},${2 + (y * 16)}`).join(' ');
    return (
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
            <rect x="2" y="2" width="16" height="16" fill="none" stroke="currentColor" strokeOpacity="0.28" strokeDasharray="2 2" />
            <polygon points={points} fill="currentColor" fillOpacity="0.82" stroke="currentColor" strokeLinejoin="round" />
        </svg>
    );
};
