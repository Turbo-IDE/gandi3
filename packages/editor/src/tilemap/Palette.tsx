import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {onThemeApplied} from '@/themes/apply';
import {SOLID, tileBits, type TerrainMode, type TileInfo, type Tileset} from './api';
import {shapePolygon, tracePolygon} from './shapes';

/**
 * 图块集画成一张能点的图：调色板（选瓦片当印章）和图块集页（往图块上刷标志）共用。
 *
 * 图就是图块集那张造型的原图，放大到每格 `cell` 个屏幕像素，不做平滑。格线、选中框、
 * 标志的记号、动画和大瓦片的范围都画在同一张画布上。
 */

export interface TileRange {
    c0: number;
    r0: number;
    c1: number;
    r1: number;
}

export interface TerrainGuide {
    mode: TerrainMode;
    tiles: Record<string, number>;
    joins?: number[];
    ghost?: {at: number; mode: TerrainMode; width: number; height: number; cells: Array<[number, number, number]>} | null;
}

export interface TileSheetProps {
    tileset: Tileset;
    /** 一格画多大（CSS 像素）；不给就按容器宽度铺满。 */
    cell?: number;
    /** 选中的范围，画框。 */
    selection?: TileRange | null;
    /** 这个标志位上有的图块涂上颜色；-1 不涂，只给实心的角上点一个点。 */
    highlightFlag?: number;
    highlightColour?: string;
    /**
     * 地形：tiles 是它用到的每块瓦片各是哪种连接（画在瓦片上，别的瓦片压暗）；joins 是「也算同一种」的瓦片；
     * ghost 是正要套用的排法，跟着指针画一个虚影（左上角在 ghost.at）。
     */
    guide?: TerrainGuide | null;
    /** 按下、拖动、松手：c、r 是格子，fx、fy 是在这一格里的位置（0–1）。 */
    onDown?: (c: number, r: number, e: React.PointerEvent, fx: number, fy: number) => void;
    onDrag?: (c: number, r: number, fx: number, fy: number) => void;
    onUp?: () => void;
    /** 指针在图上移动（没按下也报）；离开图是 null。 */
    onHover?: (cell: [number, number] | null) => void;
    revision: number;
}

/** 一块瓦片在图上占的范围：普通瓦片是它自己那一格，大瓦片是它跨的那几格。 */
export const rangeOfTile = (tileset: Tileset, index: number): TileRange => {
    const columns = Math.max(1, tileset.columns);
    const c = (index - 1) % columns;
    const r = Math.floor((index - 1) / columns);
    const span = tileset.tiles[index]?.span;
    const w = span ? Math.max(1, Math.min(span[0], columns - c)) : 1;
    const h = span ? Math.max(1, Math.min(span[1], Math.max(1, tileset.rows) - r)) : 1;
    return {c0: c, r0: r, c1: c + w - 1, r1: r + h - 1};
};

/** 动画按二维排（大瓦片，或写了 animColumns / animGap）。和 scratch-vm 的 frames.js 的 isGridLayout 一致。 */
export const isGridAnim = (info: TileInfo | undefined): boolean => Boolean(info && (info.frames ?? 0) > 1 && (
    (info.span && (info.span[0] > 1 || info.span[1] > 1)) ||
    (info.animColumns ?? 0) > 0 ||
    (info.animGap && (info.animGap[0] > 0 || info.animGap[1] > 0))
));

/** 二维排的动画每一帧在图上的范围（第 0 帧是首块自己）；别的瓦片返回空。 */
export const frameRangesOf = (tileset: Tileset, index: number, info?: TileInfo): TileRange[] => {
    const own = info ?? tileset.tiles[index];
    if (!isGridAnim(own)) {
        return [];
    }
    const head = rangeOfTile(tileset, index);
    const w = head.c1 - head.c0;
    const h = head.r1 - head.r0;
    const columns = Math.max(1, tileset.columns);
    return tileset.frameTilesOf(index, own).map(at => {
        const c = (at - 1) % columns;
        const r = Math.floor((at - 1) / columns);
        return {c0: c, r0: r, c1: c + w, r1: r + h};
    });
};

/**
 * 图上这一格属于哪块瓦片：落在某块大瓦片的范围里、或者它的动画的某一帧里，就是那块大瓦片；
 * 落在一段连着的动画的后几帧上就是动画的第一帧；否则是它自己。
 */
export const tileAtSheetCell = (tileset: Tileset, c: number, r: number): number => {
    const columns = Math.max(1, tileset.columns);
    const own = (r * columns) + c + 1;
    for (const key of Object.keys(tileset.tiles)) {
        const index = Number(key);
        const info = tileset.tiles[key];
        if (info.span && (info.span[0] > 1 || info.span[1] > 1)) {
            const range = rangeOfTile(tileset, index);
            if (c >= range.c0 && c <= range.c1 && r >= range.r0 && r <= range.r1) {
                return index;
            }
        }
        // 大瓦片的后几帧：点到哪一帧的哪一格都选中首块，不然会把半帧画到地图上
        if (isGridAnim(info) && frameRangesOf(tileset, index, info).some(f => c >= f.c0 && c <= f.c1 && r >= f.r0 && r <= f.r1)) {
            return index;
        }
        // 帧不挨着的（自动图块的动画，隔一整套模板）：后面的帧照常能单独点
        if (info.frames && info.frames > 1 && !(info.step && info.step > 1) && own > index && own < index + info.frames) {
            return index;
        }
    }
    return own;
};

/**
 * 一格模板的示意：这块瓦片周围哪些地方也是同一种地形。
 *   四角  四个角上各一个点，亮的是「这个角在地形里」
 *   四边  从中心伸向连着的那几条边
 *   整套  3×3 的小格，中间是自己，亮的是连着的邻居
 */
const drawMask = (
    c: CanvasRenderingContext2D, mode: TerrainMode, mask: number, x: number, y: number, w: number, h: number
): void => {
    const on = '#ffd34d';
    const off = 'rgba(0,0,0,0.45)';
    c.save();
    c.lineWidth = 1;
    if (mode === 'corner') {
        const radius = Math.max(2.5, Math.min(w, h) * 0.13);
        const inset = radius + 2;
        const spots: Array<[number, number, number]> = [
            [1, x + inset, y + inset], [2, x + w - inset, y + inset],
            [4, x + inset, y + h - inset], [8, x + w - inset, y + h - inset]
        ];
        for (const [bit, px, py] of spots) {
            c.beginPath();
            c.arc(px, py, radius, 0, Math.PI * 2);
            c.fillStyle = mask & bit ? on : off;
            c.fill();
            c.strokeStyle = mask & bit ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.35)';
            c.stroke();
        }
    } else if (mode === 'edge') {
        const cx = x + (w / 2);
        const cy = y + (h / 2);
        const arms: Array<[number, number, number]> = [[1, cx, y + 2], [2, x + w - 2, cy], [4, cx, y + h - 2], [8, x + 2, cy]];
        for (const pass of [0, 1]) {
            c.strokeStyle = pass === 0 ? 'rgba(0,0,0,0.7)' : on;
            c.lineWidth = pass === 0 ? 5 : 2.5;
            c.lineCap = 'round';
            c.beginPath();
            for (const [bit, px, py] of arms) {
                if (mask & bit) {
                    c.moveTo(cx, cy);
                    c.lineTo(px, py);
                }
            }
            c.stroke();
        }
        c.beginPath();
        c.arc(cx, cy, Math.max(2.5, Math.min(w, h) * 0.1), 0, Math.PI * 2);
        c.fillStyle = on;
        c.fill();
        c.strokeStyle = 'rgba(0,0,0,0.7)';
        c.lineWidth = 1;
        c.stroke();
    } else {
        const size = Math.max(3, Math.floor(Math.min(w, h) * 0.15));
        const gx = x + ((w - (size * 3)) / 2);
        const gy = y + ((h - (size * 3)) / 2);
        // 上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128
        const cells: Array<[number, number, number]> = [
            [128, 0, 0], [1, 1, 0], [2, 2, 0], [64, 0, 1], [0, 1, 1], [4, 2, 1], [32, 0, 2], [16, 1, 2], [8, 2, 2]
        ];
        for (const [bit, col, row] of cells) {
            c.fillStyle = bit === 0 || (mask & bit) ? on : off;
            c.fillRect(gx + (col * size), gy + (row * size), size - 1, size - 1);
        }
        c.strokeStyle = 'rgba(0,0,0,0.7)';
        c.strokeRect(gx - 0.5, gy - 0.5, size * 3, size * 3);
    }
    c.restore();
};

/** 地形示意变了没有：连接、也算同一种、虚影。 */
const guideKey = (guide: TerrainGuide | null | undefined): string => (guide ?
    `${JSON.stringify(guide.tiles)}|${(guide.joins ?? []).join(',')}|${guide.ghost ? `${guide.ghost.at}:${guide.ghost.mode}:${JSON.stringify(guide.ghost.cells)}` : ''}` :
    '');

const TileSheet: React.FC<TileSheetProps> = props => {
    const {tileset, selection, highlightFlag = -1, highlightColour = '#fa594c'} = props;
    const hostEl = useRef<HTMLDivElement>(null);
    const canvasEl = useRef<HTMLCanvasElement>(null);
    const [width, setWidth] = useState(0);
    const [theme, setTheme] = useState(0);
    const dragging = useRef(false);

    useLayoutEffect(() => {
        const el = hostEl.current;
        if (!el) {
            return undefined;
        }
        const measure = (): void => setWidth(el.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    useEffect(() => onThemeApplied(() => setTheme(n => n + 1)), []);

    const columns = Math.max(1, tileset.columns);
    const rows = Math.max(1, tileset.rows);
    const aspect = tileset.tileHeight / tileset.tileWidth;
    const cellW = props.cell ?? Math.max(6, Math.floor(width / columns));
    const cellH = cellW * aspect;

    useEffect(() => {
        const canvas = canvasEl.current;
        if (!canvas || !tileset.image || cellW <= 0) {
            return;
        }
        const dpr = window.devicePixelRatio || 1;
        const w = columns * cellW;
        const h = rows * cellH;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        const c = canvas.getContext('2d');
        if (!c) {
            return;
        }
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.clearRect(0, 0, w, h);
        c.imageSmoothingEnabled = false;
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--g-accent').trim() || '#2d8cff';
        const res = tileset.resolution || 1;
        const tw = tileset.tileWidth * res;
        const th = tileset.tileHeight * res;
        const margin = (tileset.margin || 0) * res;
        const spacing = (tileset.spacing || 0) * res;
        for (let i = 1; i <= tileset.count; i++) {
            const col = (i - 1) % columns;
            const row = Math.floor((i - 1) / columns);
            // 一格一格照原图的格子画：大瓦片在图集里的矩形是整块的，这里要的是它在原图上的那一格
            const sx = margin + (col * (tw + spacing));
            const sy = margin + (row * (th + spacing));
            c.drawImage(tileset.image, sx, sy, tw, th, col * cellW, row * cellH, cellW, cellH);
            const flags = tileBits(tileset, i);
            if (highlightFlag >= 0) {
                if (flags & (1 << highlightFlag)) {
                    // 大瓦片的标志在它的脚底那一格上：画到地图上占的就是那一格
                    const span = tileset.tiles[i]?.span;
                    const origin = span ? tileset.tiles[i]?.origin : null;
                    const x = (col + (origin ? Math.round(-origin[0] / tileset.tileWidth) : 0)) * cellW;
                    const y = (row + (origin ? Math.round(-origin[1] / tileset.tileHeight) : 0)) * cellH;
                    if (highlightFlag === 0) {
                        // 实心按碰撞形状涂：半格、斜坡一眼看得出
                        tracePolygon(c, shapePolygon(tileset.tiles[i]?.shape, 0, tileset.tiles[i]?.poly), x + 1, y + 1, cellW - 2, cellH - 2);
                        c.fillStyle = `${highlightColour}59`;
                        c.fill();
                        c.strokeStyle = highlightColour;
                        c.lineWidth = 1.5;
                        c.stroke();
                    } else {
                        c.fillStyle = `${highlightColour}40`;
                        c.fillRect(x, y, cellW, cellH);
                        c.strokeStyle = highlightColour;
                        c.lineWidth = 1.5;
                        c.strokeRect(x + 1, y + 1, cellW - 2, cellH - 2);
                    }
                }
            } else if ((flags & SOLID) && !props.guide) {
                // 调色板里：实心的块右下角一个小点，知道哪些会挡路
                c.fillStyle = '#fa594c';
                c.beginPath();
                const dot = Math.max(1.5, Math.min(2.5, cellW * 0.085));
                c.arc(((col + 1) * cellW) - dot - 2, ((row + 1) * cellH) - dot - 2, dot, 0, Math.PI * 2);
                c.fill();
                c.strokeStyle = 'rgba(0,0,0,0.5)';
                c.lineWidth = 1;
                c.stroke();
            }
        }
        // 格线
        c.beginPath();
        for (let col = 0; col <= columns; col++) {
            const x = Math.min(w - 0.5, Math.round(col * cellW) + 0.5);
            c.moveTo(x, 0);
            c.lineTo(x, h);
        }
        for (let row = 0; row <= rows; row++) {
            const y = Math.min(h - 0.5, Math.round(row * cellH) + 0.5);
            c.moveTo(0, y);
            c.lineTo(w, y);
        }
        c.strokeStyle = 'rgba(0,0,0,0.28)';
        c.lineWidth = 1;
        c.stroke();
        // 大瓦片圈出它跨的范围；动画在那几帧底下画一道，第一帧上一个小三角
        for (const key of Object.keys(tileset.tiles)) {
            const index = Number(key);
            const info = tileset.tiles[key];
            if (!(index >= 1 && index <= tileset.count)) {
                continue;
            }
            const range = rangeOfTile(tileset, index);
            if (range.c1 > range.c0 || range.r1 > range.r0) {
                const x = range.c0 * cellW;
                const y = range.r0 * cellH;
                const sw = (range.c1 - range.c0 + 1) * cellW;
                const sh = (range.r1 - range.r0 + 1) * cellH;
                c.strokeStyle = 'rgba(0,0,0,0.6)';
                c.lineWidth = 3;
                c.strokeRect(x + 1.5, y + 1.5, sw - 3, sh - 3);
                c.strokeStyle = '#ffd34d';
                c.lineWidth = 1.5;
                c.strokeRect(x + 1.5, y + 1.5, sw - 3, sh - 3);
            }
            const frames = info.frames ?? 1;
            if (isGridAnim(info)) {
                // 二维排的动画：后几帧各画一个虚线框
                c.setLineDash([4, 3]);
                for (const f of frameRangesOf(tileset, index, info).slice(1)) {
                    const fw = (f.c1 - f.c0 + 1) * cellW;
                    const fh = (f.r1 - f.r0 + 1) * cellH;
                    c.strokeStyle = 'rgba(0,0,0,0.6)';
                    c.lineWidth = 3;
                    c.strokeRect((f.c0 * cellW) + 1.5, (f.r0 * cellH) + 1.5, fw - 3, fh - 3);
                    c.strokeStyle = '#5cd6e0';
                    c.lineWidth = 1.5;
                    c.strokeRect((f.c0 * cellW) + 1.5, (f.r0 * cellH) + 1.5, fw - 3, fh - 3);
                }
                c.setLineDash([]);
            }
            // 隔着一整套模板的动画（自动图块的水面）不标：47 块每块一个三角太花
            const linear = frames > 1 && !isGridAnim(info) && !(info.step && info.step > 1);
            if (linear || isGridAnim(info)) {
                /** 底下那一道：一段连着的帧画一条。 */
                const bar = (row: number, c0: number, c1: number): void => {
                    const y = ((row + 1) * cellH) - 2.5;
                    c.strokeStyle = 'rgba(0,0,0,0.6)';
                    c.lineWidth = 4;
                    c.beginPath();
                    c.moveTo((c0 * cellW) + 3, y);
                    c.lineTo(((c1 + 1) * cellW) - 3, y);
                    c.stroke();
                    c.strokeStyle = '#5cd6e0';
                    c.lineWidth = 2;
                    c.stroke();
                };
                if (linear) {
                    bar(range.r1, range.c0, Math.min(columns - 1, range.c0 + frames - 1));
                } else {
                    // 二维排（大瓦片）：同一排里挨着的几帧连成一条，换排、隔开的各画一条
                    const runs: Array<[number, number, number]> = [];
                    for (const f of frameRangesOf(tileset, index, info)) {
                        const last = runs[runs.length - 1];
                        if (last && last[0] === f.r1 && last[2] + 1 === f.c0) {
                            last[2] = f.c1;
                        } else {
                            runs.push([f.r1, f.c0, f.c1]);
                        }
                    }
                    for (const [row, c0, c1] of runs) {
                        bar(row, c0, c1);
                    }
                }
                c.fillStyle = '#5cd6e0';
                c.strokeStyle = 'rgba(0,0,0,0.6)';
                c.lineWidth = 1;
                c.beginPath();
                const px = (range.c0 * cellW) + 3.5;
                const py = (range.r0 * cellH) + 3.5;
                c.moveTo(px, py);
                c.lineTo(px + 6, py + 3.5);
                c.lineTo(px, py + 7);
                c.closePath();
                c.fill();
                c.stroke();
            }
        }
        const guide = props.guide;
        if (guide) {
            const blank: Uint8Array | undefined = tileset.atlas?.blank;
            const members = Object.keys(guide.tiles).map(Number).filter(index => index >= 1 && index <= tileset.count);
            const joins = (guide.joins ?? []).filter(index => index >= 1 && index <= tileset.count);
            const lit = new Set([...members, ...joins]);
            // 不属于这种地形的瓦片压暗
            c.save();
            c.fillStyle = 'rgba(0,0,0,0.5)';
            for (let i = 1; i <= tileset.count; i++) {
                if (!lit.has(i)) {
                    c.fillRect(((i - 1) % columns) * cellW, Math.floor((i - 1) / columns) * cellH, cellW, cellH);
                }
            }
            c.restore();
            for (const index of members) {
                const x = ((index - 1) % columns) * cellW;
                const y = Math.floor((index - 1) / columns) * cellH;
                if (blank && blank[index] === 1) {
                    // 这一块还没画
                    c.strokeStyle = '#fa594c';
                    c.lineWidth = 1.5;
                    c.setLineDash([4, 3]);
                    c.strokeRect(x + 2, y + 2, cellW - 4, cellH - 4);
                    c.setLineDash([]);
                }
                drawMask(c, guide.mode, guide.tiles[index], x, y, cellW, cellH);
            }
            // 「也算同一种」的瓦片：框一圈虚线
            c.strokeStyle = '#ffd34d';
            c.lineWidth = 1.5;
            for (const index of joins) {
                const x = ((index - 1) % columns) * cellW;
                const y = Math.floor((index - 1) / columns) * cellH;
                c.setLineDash([3, 3]);
                c.strokeRect(x + 1.5, y + 1.5, cellW - 3, cellH - 3);
                c.setLineDash([]);
            }
            const ghost = guide.ghost;
            if (ghost && ghost.at >= 1) {
                const col0 = (ghost.at - 1) % columns;
                const row0 = Math.floor((ghost.at - 1) / columns);
                c.save();
                c.globalAlpha = 0.85;
                for (const [dx, dy, mask] of ghost.cells) {
                    if (col0 + dx >= columns || row0 + dy >= rows) {
                        continue;
                    }
                    const x = (col0 + dx) * cellW;
                    const y = (row0 + dy) * cellH;
                    c.fillStyle = 'rgba(45,140,255,0.28)';
                    c.fillRect(x, y, cellW, cellH);
                    drawMask(c, ghost.mode, mask, x, y, cellW, cellH);
                }
                c.restore();
                c.strokeStyle = '#2d8cff';
                c.lineWidth = 2;
                c.strokeRect((col0 * cellW) + 1, (row0 * cellH) + 1,
                    (Math.min(ghost.width, columns - col0) * cellW) - 2, (Math.min(ghost.height, rows - row0) * cellH) - 2);
            }
        }
        if (selection) {
            const x = selection.c0 * cellW;
            const y = selection.r0 * cellH;
            const sw = (selection.c1 - selection.c0 + 1) * cellW;
            const sh = (selection.r1 - selection.r0 + 1) * cellH;
            c.strokeStyle = '#fff';
            c.lineWidth = 3;
            c.strokeRect(x + 1.5, y + 1.5, sw - 3, sh - 3);
            c.strokeStyle = accent;
            c.lineWidth = 1.5;
            c.strokeRect(x + 1.5, y + 1.5, sw - 3, sh - 3);
        }
    }, [tileset, tileset.image, tileset.count, cellW, cellH, columns, rows, selection, highlightFlag,
        highlightColour, props.revision, theme, props.guide?.mode, guideKey(props.guide)]);

    /** 指针落在哪一格、在这一格里的哪儿（0–1）。 */
    const cellAt = (e: React.PointerEvent): [number, number, number, number] => {
        const rect = canvasEl.current?.getBoundingClientRect();
        const x = e.clientX - (rect?.left ?? 0);
        const y = e.clientY - (rect?.top ?? 0);
        const c = Math.max(0, Math.min(columns - 1, Math.floor(x / cellW)));
        const r = Math.max(0, Math.min(rows - 1, Math.floor(y / cellH)));
        return [c, r, Math.max(0, Math.min(1, (x / cellW) - c)), Math.max(0, Math.min(1, (y / cellH) - r))];
    };

    return (
        <div className="tmx-sheet" ref={hostEl}>
            <canvas
                ref={canvasEl}
                onPointerDown={e => {
                    if (e.button !== 0) {
                        return;
                    }
                    dragging.current = true;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    const [c, r, fx, fy] = cellAt(e);
                    props.onDown?.(c, r, e, fx, fy);
                }}
                onPointerMove={e => {
                    const [c, r, fx, fy] = cellAt(e);
                    if (dragging.current) {
                        props.onDrag?.(c, r, fx, fy);
                    }
                    props.onHover?.([c, r]);
                }}
                onPointerLeave={() => props.onHover?.(null)}
                onPointerUp={e => {
                    if (dragging.current) {
                        dragging.current = false;
                        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                            e.currentTarget.releasePointerCapture(e.pointerId);
                        }
                        props.onUp?.();
                    }
                }}
            />
        </div>
    );
};

export default TileSheet;
