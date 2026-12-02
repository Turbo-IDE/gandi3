import React, {useEffect, useRef} from 'react';
import {INDEX_MASK, SLOT_MASK, SLOT_SHIFT, type Pattern, type Tilemap, type TilemapStore, type Tileset} from '../api';

/**
 * 缩略图：一块瓦片、瓦片集上的一片、一枚图案、一整张地图。都是从瓦片集那张图上现抠现画的小画布，
 * 放进卡片（.p2-card-art）里由样式铺满，所以这里只管画对、画清楚。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const dprOf = (): number => Math.min(3, Math.max(1, window.devicePixelRatio || 1));

/** 一块瓦片在图上的位置和大小（图的像素）。大瓦片是它整块的范围。 */
export const tileRect = (tileset: Tileset, index: number): [number, number, number, number] => {
    const rects: Uint16Array | undefined = tileset.atlas?.rects;
    if (rects) {
        return [rects[index * 4], rects[(index * 4) + 1], rects[(index * 4) + 2], rects[(index * 4) + 3]];
    }
    const res = tileset.resolution || 1;
    const tw = tileset.tileWidth * res;
    const th = tileset.tileHeight * res;
    const margin = (tileset.margin || 0) * res;
    const spacing = (tileset.spacing || 0) * res;
    const columns = Math.max(1, tileset.columns);
    return [margin + (((index - 1) % columns) * (tw + spacing)), margin + (Math.floor((index - 1) / columns) * (th + spacing)), tw, th];
};

/** 把画布定成 size 见方（按屏幕像素密度），返回已经缩放好的上下文。 */
const prepare = (canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null => {
    const dpr = dprOf();
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const c = canvas.getContext('2d');
    if (!c) {
        return null;
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    c.imageSmoothingEnabled = false;
    return c;
};

/** 把图上的一块按比例放进 size 见方的格子正中。 */
const drawFit = (
    c: CanvasRenderingContext2D, image: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, size: number
): void => {
    if (sw <= 0 || sh <= 0) {
        return;
    }
    const k = Math.min(size / sw, size / sh);
    const w = sw * k;
    const h = sh * k;
    c.drawImage(image, sx, sy, sw, sh, (size - w) / 2, (size - h) / 2, w, h);
};

/** 一块瓦片。 */
export const TileThumb: React.FC<{
    tileset: Tileset | null;
    index: number;
    size: number;
    className?: string;
    revision?: number;
}> = ({tileset, index, size, className, revision}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const image = tileset?.image;
    useEffect(() => {
        const canvas = ref.current;
        const c = canvas ? prepare(canvas, size, size) : null;
        if (!c || !tileset || !image || !(index >= 1 && index <= tileset.count)) {
            return;
        }
        drawFit(c, image, ...tileRect(tileset, index), size);
    }, [tileset, image, index, size, revision, tileset?.count, tileset?.atlas]);
    return <canvas ref={ref} className={className} style={{width: size, height: size}} />;
};

/** 瓦片集上从 (col, row) 起 w × h 格的一片（地形的模板）。 */
export const RegionThumb: React.FC<{
    tileset: Tileset | null;
    col: number;
    row: number;
    w: number;
    h: number;
    size: number;
    revision?: number;
}> = ({tileset, col, row, w, h, size, revision}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const image = tileset?.image;
    useEffect(() => {
        const canvas = ref.current;
        const c = canvas ? prepare(canvas, size, size) : null;
        if (!c || !tileset || !image) {
            return;
        }
        const res = tileset.resolution || 1;
        const tw = tileset.tileWidth * res;
        const th = tileset.tileHeight * res;
        const margin = (tileset.margin || 0) * res;
        const spacing = (tileset.spacing || 0) * res;
        // 模板伸出图外的部分不画
        const cols = Math.max(1, Math.min(w, tileset.columns - col));
        const rows = Math.max(1, Math.min(h, tileset.rows - row));
        drawFit(c, image, margin + (col * (tw + spacing)), margin + (row * (th + spacing)),
            (cols * tw) + ((cols - 1) * spacing), (rows * th) + ((rows - 1) * spacing), size);
    }, [tileset, image, col, row, w, h, size, revision, tileset?.columns, tileset?.rows]);
    return <canvas ref={ref} style={{width: size, height: size}} />;
};

/** 一枚图案（或者手上的一枚印章）。大瓦片会伸出自己那一格，先量出一共占多大再整个缩进去。 */
export const PatternThumb: React.FC<{
    pattern: Pick<Pattern, 'width' | 'height' | 'tiles'>;
    tileset: Tileset | null;
    size: number;
    className?: string;
    revision?: number;
}> = ({pattern, tileset, size, className, revision}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const image = tileset?.image;
    useEffect(() => {
        const canvas = ref.current;
        const c = canvas ? prepare(canvas, size, size) : null;
        if (!c || !tileset || !image) {
            return;
        }
        const res = tileset.resolution || 1;
        const parts: number[][] = [];
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        pattern.tiles.forEach((index, i) => {
            if (!index || index > tileset.count) {
                return;
            }
            const [sx, sy, sw, sh] = tileRect(tileset, index);
            const origin = tileset.tiles[index]?.origin;
            const x = ((i % pattern.width) * tileset.tileWidth) + (origin ? origin[0] : 0);
            const y = (Math.floor(i / pattern.width) * tileset.tileHeight) + (origin ? origin[1] : 0);
            parts.push([sx, sy, sw, sh, x, y, sw / res, sh / res]);
            x0 = Math.min(x0, x);
            y0 = Math.min(y0, y);
            x1 = Math.max(x1, x + (sw / res));
            y1 = Math.max(y1, y + (sh / res));
        });
        if (!parts.length) {
            return;
        }
        const k = Math.min(size / (x1 - x0), size / (y1 - y0));
        const ox = (size - ((x1 - x0) * k)) / 2;
        const oy = (size - ((y1 - y0) * k)) / 2;
        for (const [sx, sy, sw, sh, x, y, w, h] of parts) {
            // 多画半个像素：缩小以后相邻两块之间不留缝
            c.drawImage(image, sx, sy, sw, sh, ox + ((x - x0) * k), oy + ((y - y0) * k), (w * k) + 0.5, (h * k) + 0.5);
        }
    }, [pattern, pattern.tiles, pattern.width, tileset, image, size, revision, tileset?.count, tileset?.atlas]);
    return <canvas ref={ref} className={className} style={{width: size, height: size}} />;
};

/**
 * 一整张地图的缩略图：按层把格子画一遍。只在地图条展开时才画，几千格一张图是瞬间的事。
 * 行错开的摆法（交错、六边形）这里按方格近似，缩到这么小看不出差别。
 */
export const MapThumb: React.FC<{
    store: TilemapStore;
    map: Tilemap;
    width: number;
    height: number;
    revision?: number;
}> = ({store, map, width, height, revision}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const c = canvas ? prepare(canvas, width, height) : null;
        if (!c) {
            return;
        }
        const iso = map.orientation === 'iso';
        const fullW = iso ? (map.cols + map.rows) * map.tileWidth / 2 : map.cols * map.tileWidth;
        const fullH = iso ? (map.cols + map.rows) * map.tileHeight / 2 : map.rows * map.tileHeight;
        const k = Math.min(width / fullW, height / fullH);
        const ox = (width - (fullW * k)) / 2;
        const oy = (height - (fullH * k)) / 2;
        let budget = 60000;
        for (const layer of map.layers) {
            if (!layer.visible) {
                continue;
            }
            (layer.data() as Any).forEach((col: number, r: number, value: number) => {
                if (budget-- <= 0) {
                    return;
                }
                const index = value & INDEX_MASK;
                const tileset = store.getTileset(map.tilesets[(value >>> SLOT_SHIFT) & SLOT_MASK] ?? '');
                if (!tileset || !tileset.image || !index || index > tileset.count) {
                    return;
                }
                const [sx, sy, sw, sh] = tileRect(tileset, index);
                const res = tileset.resolution || 1;
                const origin = tileset.tiles[index]?.origin;
                const mx = iso ? ((col - r) * map.tileWidth / 2) + (map.rows * map.tileWidth / 2) - (map.tileWidth / 2) : col * map.tileWidth;
                const my = iso ? (col + r) * map.tileHeight / 2 : r * map.tileHeight;
                c.drawImage(tileset.image, sx, sy, sw, sh,
                    ox + ((mx + (origin ? origin[0] : 0)) * k), oy + ((my + (origin ? origin[1] : 0)) * k),
                    (sw / res * k) + 0.5, (sh / res * k) + 0.5);
            });
        }
    }, [store, map, width, height, revision, map.revision]);
    return <canvas ref={ref} style={{width, height}} />;
};

/** 一个角色现在穿着的造型。 */
export const SpriteThumb: React.FC<{target: Any}> = ({target}) => {
    let uri = '';
    try {
        uri = target.sprite.costumes[target.currentCostume]?.asset?.encodeDataURI() ?? '';
    } catch {
        uri = '';
    }
    return uri ? <img src={uri} alt="" draggable={false} /> : null;
};

const MARK_COLOURS = ['#ffb454', '#5cd6e0', '#ff6b9a', '#b58cff', '#3ecf8e', '#f2d544', '#2d8cff', '#fa594c'];

/** 一种标记在地图上用什么颜色：按名字定，同一种永远同一个颜色。 */
export const markColour = (type: string): string => {
    let h = 0;
    for (let i = 0; i < type.length; i++) {
        h = (Math.imul(h, 31) + type.charCodeAt(i)) >>> 0;
    }
    return MARK_COLOURS[h % MARK_COLOURS.length];
};
