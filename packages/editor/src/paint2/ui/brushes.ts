import React from 'react';
import {Fill, OutlineStyle, PathNode, pathNode} from '../model/doc';
import {Vec, vec} from '../model/geom';
import {anchor} from '../model/path';
import {freehandPath} from '../model/freehand';
import {icons} from './icons';
import {tm} from '@/i18n';

/**
 * 画笔的几种笔型。
 *
 * 以前铅笔和画笔是两个工具，画出来却差不多：铅笔调不了粗细，画笔画出来是一块填充，画完
 * 就改不了粗细。现在只有一个画笔，笔型决定抬手之后变成什么：
 *
 * - 线（铅笔、毛笔、马克笔）：一条描边路径，粗细就是描边的宽，画完选中它在属性栏里还能
 *   改。毛笔「两头尖、中间鼓」是路径的 outline 样式（PathNode.outline，非破坏），也跟着
 *   粗细走；马克笔是颜色半透明，叠两遍更深。线不做布尔运算，抬手不卡。
 * - 色块：一块填了当前颜色的形状，碰到同色的连成一块 —— Scratch 旧编辑器的画笔。
 */
export type BrushKind = 'pencil' | 'calligraphy' | 'marker' | 'blob';

export interface BrushSpec {
    kind: BrushKind;
    /** 选项栏上的名字，tm() 标的原文。 */
    name: string;
    icon: React.ReactNode;
    /** 出厂粗细，文档单位。 */
    size: number;
    /** 抬手之后变成一条线（能改粗细），还是一块色块（同色连成一块）。 */
    shape: 'line' | 'blob';
    /** 线画成什么样子，见 PathNode.outline；不给就是等宽描边。 */
    outline?: OutlineStyle;
    /** 颜色再乘上的不透明度。 */
    alpha?: number;
    /** 抽稀容差，屏幕像素：越小越跟手，越大线越顺。 */
    smooth: number;
}

export const BRUSHES: BrushSpec[] = [
    {kind: 'pencil', name: tm('铅笔'), icon: icons.pencil, size: 4, shape: 'line', smooth: 1.2},
    {kind: 'calligraphy', name: tm('毛笔'), icon: icons.brush, size: 14, shape: 'line', outline: 'leaf', smooth: 2},
    {kind: 'marker', name: tm('马克笔'), icon: icons.marker, size: 20, shape: 'line', alpha: 0.6, smooth: 2},
    {kind: 'blob', name: tm('色块'), icon: icons.roller, size: 10, shape: 'blob', smooth: 0}
];

export const brushSpec = (kind: BrushKind): BrushSpec =>
    BRUSHES.find(b => b.kind === kind) ?? BRUSHES[0];

export const isBrushKind = (value: unknown): value is BrushKind =>
    BRUSHES.some(b => b.kind === value);

/** 这一笔用的颜色：马克笔在当前颜色上再乘它自己的透明度。 */
export const brushPaint = (spec: BrushSpec, paint: Fill): Fill =>
    (spec.alpha === undefined ? paint : {...paint, opacity: (paint.opacity ?? 1) * spec.alpha});

const lengthOf = (points: Vec[]): number => {
    let sum = 0;
    for (let i = 1; i < points.length; i++) {
        sum += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return sum;
};

/**
 * 线类笔型抬手之后的那条路径；什么都没画出来就是 null。
 *
 * 点一下没拖画的是一个圆点：一小段几乎零长的线，圆头描边就是一个圆。不能真的零长 ——
 * canvas 描边时会把零长的子路径整个扔掉，画板里看不见，舞台上（SVG）却有一个点。
 * 短到还不够一个笔宽的一笔也不套毛笔的样子，两头尖要有地方尖。
 * @param points 这一笔的轨迹，文档坐标。
 * @param spec 笔型。
 * @param width 粗细，文档单位。
 * @param zoom 画布缩放，抽稀容差按它折算。
 * @param paint 当前颜色。
 * @param simplifyStrength 平滑与节点精简强度，0..100（默认 50 = 笔型默认平滑度）。
 */
export const brushLine = (
    points: Vec[], spec: BrushSpec, width: number, zoom: number, paint: Fill, simplifyStrength = 50
): PathNode | null => {
    if (!points.length) {
        return null;
    }
    const clamped = Math.max(0, Math.min(100, simplifyStrength));
    const smoothFactor = clamped <= 50
        ? 0.2 + (0.8 * (clamped / 50))
        : 1 + (1.5 * ((clamped - 50) / 50));
    const tol = clamped === 0
        ? Math.min(0.25, spec.smooth * 0.2) / zoom
        : (spec.smooth * smoothFactor) / zoom;
    const length = lengthOf(points);
    const dot = length < Math.max(0.5, 1 / zoom);
    const path = dot
        ? {subPaths: [{closed: false, anchors: [anchor(points[0]), anchor(vec(points[0].x + 0.01, points[0].y))]}]}
        : freehandPath(points, tol);
    if (!path.subPaths.length) {
        return null;
    }
    const node = pathNode(path, [], [{
        fill: brushPaint(spec, paint), width, cap: 'round', join: 'round'
    }]);
    return spec.outline && !dot && length > width ? {...node, outline: spec.outline} : node;
};
