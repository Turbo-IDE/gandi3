import {
    FLIP_H, FLIP_V, TRANSPOSE, makeCell, manager,
    type Tilemap, type TileLayer, type Tileset
} from './api';
import {pushUndo, sessionOf, update, type CellEdit, type Stamp} from './session';

/**
 * 往地图上画：把「印章 + 翻转 + 随机」算成一格格的值，交给 VM，顺带攒撤销。
 *
 * 一次按下到松开是一笔（Stroke）：同一个格子在一笔里只改一次（拖过去再拖回来不会反复盖），
 * 松手时整笔记成一条撤销。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 按位置算的随机：同一格永远挑同一块，不用存种子，撤销重做、重画都不变。 */
const hash = (c: number, r: number): number => {
    let h = Math.imul(c, 73856093) ^ Math.imul(r, 19349663);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
};

export interface Brush {
    stamp: Stamp | null;
    flip: number;
    random: boolean;
    /** 这枚印章的图块集在这张地图里是第几个槽。 */
    slot: number;
}

/** 拿着的印章要画的时候在这张地图里占哪个槽；图块集第一次用到就给它分一个。 */
export const brushFor = (target: Any, map: Tilemap, spriteId: string): Brush => {
    const session = sessionOf(spriteId);
    const stamp = session.stamp;
    let slot = 0;
    if (stamp) {
        const before = map.revision;
        slot = map.slotOf(stamp.tilesetId);
        if (map.revision !== before) {
            manager().refreshSprite(target.sprite);
        }
    }
    return {stamp, flip: session.flip, random: session.random, slot};
};

/**
 * 印章盖在 (c, r) 这一格时，这一格该是什么值。印章从 (c0, r0) 起平铺。
 * 返回 -1 表示印章在这一格是空的（不画）。
 */
export const stampCell = (brush: Brush, c: number, r: number, c0: number, r0: number): number => {
    const stamp = brush.stamp;
    if (!stamp || brush.slot < 0) {
        return -1;
    }
    let index: number;
    if (brush.random && stamp.tiles.length > 1) {
        const filled = stamp.tiles.filter(x => x > 0);
        if (filled.length === 0) {
            return -1;
        }
        index = filled[hash(c, r) % filled.length];
    } else {
        // 翻转过的印章：整枚印章的排列跟着翻，每一块自己也翻
        const transposed = (brush.flip & 4) !== 0;
        const w = transposed ? stamp.height : stamp.width;
        const h = transposed ? stamp.width : stamp.height;
        let x = (((c - c0) % w) + w) % w;
        let y = (((r - r0) % h) + h) % h;
        if (brush.flip & 1) {
            x = w - 1 - x;
        }
        if (brush.flip & 2) {
            y = h - 1 - y;
        }
        if (transposed) {
            const t = x;
            x = y;
            y = t;
        }
        index = stamp.tiles[(y * stamp.width) + x];
    }
    return index > 0 ? makeCell(index, brush.slot, brush.flip) : -1;
};

export class Stroke {
    private readonly seen = new Map<string, CellEdit>();

    constructor (
        private readonly spriteId: string,
        private readonly target: Any,
        private readonly map: Tilemap,
        private readonly layer: TileLayer
    ) {}

    /** 改一批格子。同一笔里已经改过的格子不再动。 */
    apply (cells: Array<[number, number, number]>): void {
        const todo = cells.filter(([c, r]) => !this.seen.has(`${c},${r}`));
        if (todo.length === 0) {
            return;
        }
        // 先占位：没真的变的格子这一笔里也不用再试
        for (const [c, r, value] of todo) {
            this.seen.set(`${c},${r}`, {c, r, before: value, after: value});
        }
        const undone: Array<[number, number, number]> = manager().paint(this.target, this.layer, todo);
        for (const [c, r, before] of undone) {
            const edit = this.seen.get(`${c},${r}`);
            if (edit) {
                edit.before = before;
            }
        }
    }

    /**
     * 改一批格子，同一笔里改过的也照改（地形工具：画到旁边时前面拼好的边角要跟着变）。
     * 撤销记的仍然是这一笔开始之前的值。
     */
    overwrite (cells: Array<[number, number, number]>): void {
        if (cells.length === 0) {
            return;
        }
        const undone: Array<[number, number, number]> = manager().paint(this.target, this.layer, cells);
        const after = new Map<string, number>();
        for (const [c, r, value] of cells) {
            after.set(`${c},${r}`, value);
        }
        for (const [c, r, before] of undone) {
            const key = `${c},${r}`;
            const edit = this.seen.get(key);
            if (edit) {
                edit.after = after.get(key) ?? edit.after;
            } else {
                this.seen.set(key, {c, r, before, after: after.get(key) ?? 0});
            }
        }
    }

    /**
     * 画笔、橡皮这一笔改过的格子旁边要是有四边 / 整套的地形，让它们照着重拼。松手前叫。
     */
    refreshTerrain (): void {
        const changed = [...this.seen.values()].filter(edit => edit.before !== edit.after);
        if (changed.length === 0 || changed.length > 20000) {
            return;
        }
        const edits: Array<[number, number, number]> = manager().terrainRefresh(
            this.target, this.map, this.layer, changed.map(edit => [edit.c, edit.r]));
        this.overwrite(edits);
    }

    /** 松手：记一条撤销。 */
    commit (): void {
        const cells = [...this.seen.values()].filter(edit => edit.before !== edit.after);
        pushUndo(this.spriteId, {mapId: this.map.id, layerId: this.layer.id, cells});
    }
}

/** 两格之间的直线（含两端），拖得快时把落下的格子补上。 */
export const lineCells = (c0: number, r0: number, c1: number, r1: number): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    let x = c0;
    let y = r0;
    const dx = Math.abs(c1 - c0);
    const dy = -Math.abs(r1 - r0);
    const sx = c0 < c1 ? 1 : -1;
    const sy = r0 < r1 ? 1 : -1;
    let err = dx + dy;
    for (let guard = 0; guard < 100000; guard++) {
        out.push([x, y]);
        if (x === c1 && y === r1) {
            break;
        }
        const e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y += sy;
        }
    }
    return out;
};

/** 油漆桶一次最多填这么多格：点在一大片空地上不能把页面卡住。 */
const FLOOD_LIMIT = 250000;

/**
 * 从 (c, r) 起，连着的、和它同一个值的格子。空格子只在地图范围（加上已经画出去的部分）里蔓延。
 * `all` 为真时不看连不连着，整层同值的都算。
 */
export const floodCells = (
    map: Tilemap, layer: TileLayer, c: number, r: number, all: boolean
): Array<[number, number]> => {
    const data = layer.data();
    const want = data.get(c, r);
    const used = data.bounds();
    const c0 = Math.min(0, used ? used.c0 : 0);
    const r0 = Math.min(0, used ? used.r0 : 0);
    const c1 = Math.max(map.cols, used ? used.c1 : 0);
    const r1 = Math.max(map.rows, used ? used.r1 : 0);
    if (c < c0 || c >= c1 || r < r0 || r >= r1) {
        return [];
    }
    const out: Array<[number, number]> = [];
    if (all) {
        for (let y = r0; y < r1 && out.length < FLOOD_LIMIT; y++) {
            for (let x = c0; x < c1; x++) {
                if (data.get(x, y) === want) {
                    out.push([x, y]);
                }
            }
        }
        return out;
    }
    const near: (c: number, r: number) => number[][] = manager().constructor.grid.neighboursOf(map, false);
    const width = c1 - c0;
    const visited = new Uint8Array(width * (r1 - r0));
    const stack: Array<[number, number]> = [[c, r]];
    visited[((r - r0) * width) + (c - c0)] = 1;
    while (stack.length && out.length < FLOOD_LIMIT) {
        const [x, y] = stack.pop() as [number, number];
        out.push([x, y]);
        // 一格挨着哪几格看地图的摆法（六边形是六个，交错等距的四个跟着行的奇偶变）
        for (const [dx, dy] of near(x, y)) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < c0 || nx >= c1 || ny < r0 || ny >= r1) {
                continue;
            }
            const i = ((ny - r0) * width) + (nx - c0);
            if (visited[i] || data.get(nx, ny) !== want) {
                continue;
            }
            visited[i] = 1;
            stack.push([nx, ny]);
        }
    }
    return out;
};

const replay = (spriteId: string, target: Any, forward: boolean): boolean => {
    const session = sessionOf(spriteId);
    const from = forward ? session.redo : session.undo;
    const entry = from[from.length - 1];
    if (!entry) {
        return false;
    }
    if (entry.kind === 'op') {
        try {
            if (forward) {
                entry.redo();
            } else {
                entry.undo();
            }
        } catch {
            // 它依赖的东西已经没了（比如那张地图被删了）：这一条作废，不卡住后面的
        }
        // 这一步本身可能又改了会话（选中的物件）：重新取
        const now = sessionOf(spriteId);
        update(spriteId, forward ?
            {redo: now.redo.slice(0, -1), undo: [...now.undo, entry]} :
            {undo: now.undo.slice(0, -1), redo: [...now.redo, entry]});
        return true;
    }
    const store = manager().storeOf(target);
    const map = store?.maps.find((m: Tilemap) => m.id === entry.mapId);
    const layer = map?.layers.find((l: TileLayer) => l.id === entry.layerId);
    if (layer) {
        manager().paint(target, layer, entry.cells.map(edit =>
            [edit.c, edit.r, forward ? edit.after : edit.before] as [number, number, number]));
    }
    // 层已经被删了：这一条没法再放，丢掉它，不卡住后面的
    update(spriteId, forward ?
        {redo: session.redo.slice(0, -1), undo: layer ? [...session.undo, entry] : session.undo} :
        {undo: session.undo.slice(0, -1), redo: layer ? [...session.redo, entry] : session.redo});
    return Boolean(layer);
};

export const undo = (spriteId: string, target: Any): boolean => replay(spriteId, target, false);
export const redo = (spriteId: string, target: Any): boolean => replay(spriteId, target, true);

/** 从地图上取一块区域当印章（吸管、复制选区）。只能取同一套图块集的格子，别的当空。 */
export const stampFromCells = (
    map: Tilemap, layer: TileLayer, c0: number, r0: number, c1: number, r1: number
): {stamp: Stamp; flip: number} | null => {
    const data = layer.data();
    const width = c1 - c0 + 1;
    const height = r1 - r0 + 1;
    let slot = -1;
    let flip = 0;
    const tiles: number[] = [];
    for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
            const cell = data.get(c, r);
            if (cell === 0) {
                tiles.push(0);
                continue;
            }
            const cellSlot = (cell >>> 16) & 0x3F;
            if (slot < 0) {
                slot = cellSlot;
                // 单格取色时把翻转也取下来
                flip = width === 1 && height === 1 ?
                    ((cell & FLIP_H ? 1 : 0) | (cell & FLIP_V ? 2 : 0) | (cell & TRANSPOSE ? 4 : 0)) : 0;
            }
            tiles.push(cellSlot === slot ? cell & 0xFFFF : 0);
        }
    }
    const tilesetId = slot >= 0 ? map.tilesets[slot] : null;
    if (!tilesetId) {
        return null;
    }
    return {stamp: {width, height, tiles, tilesetId}, flip};
};

/** 一套图块集里从 (c0, r0) 到 (c1, r1) 的那几块，当印章。全透明的块算空。 */
export const stampFromPalette = (
    tileset: Tileset, c0: number, r0: number, c1: number, r1: number
): Stamp => {
    const tiles: number[] = [];
    for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
            const index = (r * tileset.columns) + c + 1;
            const blank = tileset.atlas?.blank?.[index] === 1;
            tiles.push(index <= tileset.count && !blank ? index : 0);
        }
    }
    return {width: c1 - c0 + 1, height: r1 - r0 + 1, tiles, tilesetId: tileset.id};
};
