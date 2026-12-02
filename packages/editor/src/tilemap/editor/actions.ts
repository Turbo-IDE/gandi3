import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {FLIP_H, FLIP_V, type Pattern, type Tilemap, type TileLayer, type TilemapStore} from '../api';
import {hasLdtk, importLdtk} from '../ldtk';
import {importTiled} from '../tiled';
import {Stroke, stampFromCells} from '../edit';
import {addPatternOp} from '../ops';
import {sessionOf, update, type Stamp} from '../session';
import {setUi} from './state';

/**
 * 选区和印章上的几个动作：选项条上的按钮、键盘、右键菜单都叫这里的同一份。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 这一层此刻能不能手画：有层、没锁、不是规则层。 */
export const paintable = (layer: TileLayer | null): layer is TileLayer => Boolean(layer && !layer.locked && !layer.auto);

/** 把选区里的格子拿起来当印章，工具换回画笔（Ctrl+C）。 */
export const liftSelection = (spriteId: string, map: Tilemap, layer: TileLayer | null): boolean => {
    const sel = sessionOf(spriteId).selection;
    if (!sel || !layer) {
        return false;
    }
    const got = stampFromCells(map, layer, sel.c0, sel.r0, sel.c1, sel.r1);
    if (!got) {
        return false;
    }
    update(spriteId, {stamp: got.stamp, flip: 0, tilesetId: got.stamp.tilesetId, selection: null});
    setUi(spriteId, {tool: 'brush', content: 'tiles'});
    return true;
};

/** 清空选区（Delete）。 */
export const clearSelection = (spriteId: string, target: Any, map: Tilemap, layer: TileLayer | null): void => {
    const sel = sessionOf(spriteId).selection;
    if (!sel || !paintable(layer)) {
        return;
    }
    const stroke = new Stroke(spriteId, target, map, layer);
    const cells: Array<[number, number, number]> = [];
    for (let r = sel.r0; r <= sel.r1; r++) {
        for (let c = sel.c0; c <= sel.c1; c++) {
            cells.push([c, r, 0]);
        }
    }
    stroke.apply(cells);
    stroke.refreshTerrain();
    stroke.commit();
};

/** 把选区里的格子原地左右（或上下）翻过来：位置对调，每一块自己也翻。 */
export const flipSelection = (spriteId: string, target: Any, map: Tilemap, layer: TileLayer | null, axis: 'h' | 'v'): void => {
    const sel = sessionOf(spriteId).selection;
    if (!sel || !paintable(layer)) {
        return;
    }
    const data = layer.data();
    const bit = axis === 'h' ? FLIP_H : FLIP_V;
    const cells: Array<[number, number, number]> = [];
    for (let r = sel.r0; r <= sel.r1; r++) {
        for (let c = sel.c0; c <= sel.c1; c++) {
            const from = axis === 'h' ? data.get(sel.c0 + sel.c1 - c, r) : data.get(c, sel.r0 + sel.r1 - r);
            cells.push([c, r, from === 0 ? 0 : (from ^ bit) >>> 0]);
        }
    }
    const stroke = new Stroke(spriteId, target, map, layer);
    stroke.apply(cells);
    stroke.commit();
};

/** 此刻能存成图案的东西：地图上框着的一片；没有框，就是手上不止一格的印章。 */
export const patternSource = (spriteId: string, map: Tilemap, layer: TileLayer | null): Stamp | null => {
    const session = sessionOf(spriteId);
    const sel = session.selection;
    const picked = sel && layer ? stampFromCells(map, layer, sel.c0, sel.r0, sel.c1, sel.r1)?.stamp ?? null : null;
    const source = picked ?? (session.stamp && session.stamp.tiles.length > 1 ? session.stamp : null);
    return source && source.tiles.some(index => index > 0) ? source : null;
};

/** 存成一枚图案，并把左卡片翻到「图案」页签。 */
export const savePattern = (
    spriteId: string, target: Any, store: TilemapStore, map: Tilemap, layer: TileLayer | null
): Pattern | null => {
    const source = patternSource(spriteId, map, layer);
    if (!source) {
        return null;
    }
    const made = addPatternOp(spriteId, target, {
        name: t('图案 {n}', {n: (store.patterns ?? []).length + 1}),
        width: source.width, height: source.height, tiles: source.tiles.slice(), tilesetId: source.tilesetId
    });
    setUi(spriteId, {content: 'pattern'});
    return made;
};

/** 拿起一枚图案当印章。 */
export const pickPattern = (spriteId: string, pattern: Pattern): void => {
    const session = sessionOf(spriteId);
    update(spriteId, {
        stamp: {width: pattern.width, height: pattern.height, tiles: pattern.tiles.slice(), tilesetId: pattern.tilesetId ?? ''},
        tilesetId: pattern.tilesetId ?? session.tilesetId, flip: 0, random: false, selection: null
    });
};

/** 手上的印章是不是正好就是这枚图案。 */
export const holding = (stamp: Stamp | null, pattern: Pattern): boolean => Boolean(stamp &&
    pattern.tilesetId === stamp.tilesetId && pattern.width === stamp.width && pattern.height === stamp.height &&
    pattern.tiles.every((value, i) => value === stamp.tiles[i]));


/**
 * 导入一张 Tiled / LDtk 地图（连同它用到的瓦片集文件和图片一起选上），建成一个新的地图角色。
 * 没导进来的东西（图片层、不连着的动画……）转换器会列出来，用一条提示说一遍。
 */
export const importMapFiles = async (files: File[]): Promise<void> => {
    const {notes} = await (hasLdtk(files) ? importLdtk(files) : importTiled(files));
    if (notes.length) {
        toast.warn(notes.join('\n'), {life: 12000});
    }
};

/** 选 Tiled / LDtk 文件时文件框里认的类型。 */
export const MAP_FILE_TYPES = '.tmj,.tsj,.json,.ldtk,.ldtkl,image/png,image/jpeg,image/gif,image/bmp';
