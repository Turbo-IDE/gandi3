import React from 'react';
import {ANCHOR_INSET, ANCHOR_RIGHT, DockLayout, DockNode, isGroup} from './model';
import {RETIRED_PANELS} from './persist';

/**
 * 一套布局的小示意图：按布局树实际的分栏比例画出每一格，浮窗叠在上面，面积最大的那一格（通常是编辑区）
 * 用强调色。「布局」菜单每一项前面、切布局时屏幕中间的提示卡里都是它。
 *
 * 画的是比例，不是某块屏幕：分栏本来就按比例存；浮窗存的是像素，按此刻停靠区的大小折算。
 */

export interface ThumbRect {
    /** 0–1，相对整张图 */
    x: number;
    y: number;
    w: number;
    h: number;
    accent?: boolean;
    float?: boolean;
}

/** 格与格之间留的缝（占整张图的比例） */
const GAP = 0.035;

const walk = (node: DockNode, x: number, y: number, w: number, h: number, out: ThumbRect[]): void => {
    if (isGroup(node)) {
        if (node.panels.some(p => !RETIRED_PANELS.has(p))) {
            out.push({x, y, w, h});
        }
        return;
    }
    const total = node.weights.reduce((a, b) => a + b, 0) || 1;
    const row = node.direction === 'row';
    const span = (row ? w : h) - GAP * (node.children.length - 1);
    let at = row ? x : y;
    node.children.forEach((child, i) => {
        const size = span * ((node.weights[i] ?? 1 / node.children.length) / total);
        if (row) walk(child, at, y, size, h, out);
        else walk(child, x, at, w, size, out);
        at += size + GAP;
    });
};

/** 布局树 → 示意图里的格子；ref 是折算浮窗用的停靠区大小 */
export const layoutRects = (layout: DockLayout, ref: {width: number; height: number}): ThumbRect[] => {
    const out: ThumbRect[] = [];
    walk(layout.root, 0, 0, 1, 1, out);
    let best = -1;
    out.forEach((r, i) => {
        if (best < 0 || r.w * r.h > out[best].w * out[best].h) best = i;
    });
    if (best >= 0) out[best] = {...out[best], accent: true};
    for (const win of layout.floating) {
        if (!win.panels.some(p => !RETIRED_PANELS.has(p))) continue;
        const width = Math.min(win.width, ref.width);
        const left = win.x >= ANCHOR_RIGHT ? ref.width - width - ANCHOR_INSET : win.x;
        const x = Math.max(0, Math.min(1, left / ref.width));
        const y = Math.max(0, Math.min(1, win.y / ref.height));
        out.push({
            x, y,
            w: Math.max(0.08, Math.min(1 - x, width / ref.width)),
            h: Math.max(0.08, Math.min(1 - y, win.height / ref.height)),
            float: true
        });
    }
    return out;
};

const dockSize = (): {width: number; height: number} => {
    const r = document.querySelector('.dock-root')?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? {width: r.width, height: r.height} : {width: window.innerWidth, height: window.innerHeight - 48};
};

const LayoutThumb: React.FC<{layout: DockLayout; large?: boolean}> = ({layout, large}) => {
    const rects = layoutRects(layout, dockSize());
    return (
        <span className={`layout-thumb${large ? ' is-large' : ''}`} aria-hidden="true">
            <span className="layout-thumb-in">
                {rects.map((r, i) => (
                    <i key={i} className={`${r.accent ? 'is-accent' : ''}${r.float ? ' is-float' : ''}`} style={{
                        left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%`
                    }} />
                ))}
            </span>
        </span>
    );
};

export default LayoutThumb;
