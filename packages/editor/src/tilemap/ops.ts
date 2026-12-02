import {
    addMarker, manager, markersOf, removeMarker, removeTag, renameTag, tagNames, updateMarker,
    type MapObject, type Pattern, type TileInfo, type Tilemap, type TileLayer, type TilemapStore, type Tileset
} from './api';
import {pushUndo, sessionOf, update, type OpEntry} from './session';

/**
 * 地图页里格子以外的改动：加删图层、加删地图、加删改标记，图层 / 瓦片 / 地图的设置，图案，瓦片集，标签。
 * 每一样做完都往撤销栈里记一条，带着怎么退回去、怎么再做一遍。
 *
 * 删掉的层、地图是整个对象留在这条记录里的，退回去放的还是原来那个（上面画的格子都在）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const copyOf = (object: MapObject): MapObject => ({...object, props: {...object.props}});
const clone = <T, >(value: T): T => (value === null || typeof value !== 'object' ? value : JSON.parse(JSON.stringify(value)) as T);

/** 同一个 tag 的两条隔了不到这么久就并成一条（横拖数值框一路在改）。 */
const MERGE_MS = 900;

/**
 * 记一条「设置类」的改动。`tag` 相同、又紧挨着上一条时并进去：退回去的是最早那次改之前的样子。
 */
const pushOp = (spriteId: string, entry: OpEntry, tag?: string): void => {
    const now = Date.now();
    if (tag) {
        const stack = sessionOf(spriteId).undo;
        const last = stack[stack.length - 1];
        if (last && last.kind === 'op' && last.tag === tag && now - (last.at ?? 0) < MERGE_MS) {
            const merged: OpEntry = {kind: 'op', undo: last.undo, redo: entry.redo, tag, at: now};
            update(spriteId, {undo: [...stack.slice(0, -1), merged], redo: []});
            return;
        }
    }
    pushUndo(spriteId, {...entry, tag, at: now});
};

/* ---- 地形 ---- */

/**
 * 改一种地形的设置（连接、匹配方式、模板……），记一条撤销。`tag` 相同、紧挨着的几次并成一条
 * （在图上一笔拖过好几块瓦片的连接）。
 */
export const updateTerrainOp = (
    spriteId: string, target: Any, tileset: Tileset, terrain: Any, patch: Record<string, unknown>, tag?: string
): void => {
    const tm = manager();
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
        before[key] = clone(terrain[key]);
    }
    const after = clone(patch);
    tm.updateTerrain(target, tileset, terrain, clone(after));
    pushOp(spriteId, {
        kind: 'op',
        undo: () => tm.updateTerrain(target, tileset, terrain, clone(before)),
        redo: () => tm.updateTerrain(target, tileset, terrain, clone(after))
    }, tag);
};

/** 已经边拖边改好了的地形（在图上一笔点了好几块的连接）：只记撤销，不再改一次。 */
export const recordTerrainOp = (
    spriteId: string, target: Any, tileset: Tileset, terrain: Any, before: Record<string, unknown>, after: Record<string, unknown>
): void => {
    const tm = manager();
    const was = clone(before);
    const now = clone(after);
    pushOp(spriteId, {
        kind: 'op',
        undo: () => tm.updateTerrain(target, tileset, terrain, clone(was)),
        redo: () => tm.updateTerrain(target, tileset, terrain, clone(now))
    });
};

/* ---- 图层 ---- */

/** 加一个图层。 */
export const addLayerOp = (spriteId: string, target: Any, map: Tilemap, name: string): TileLayer => {
    const tm = manager();
    const layer: TileLayer = tm.addLayer(target, map, {name});
    const index = map.layers.indexOf(layer);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => tm.removeLayer(target, map, layer),
        redo: () => tm.restoreLayer(target, map, layer, index)
    });
    return layer;
};

/** 删一个图层。 */
export const removeLayerOp = (spriteId: string, target: Any, map: Tilemap, layer: TileLayer): void => {
    const tm = manager();
    const index = map.layers.indexOf(layer);
    if (index < 0) {
        return;
    }
    tm.removeLayer(target, map, layer);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => {
            tm.restoreLayer(target, map, layer, index);
            update(spriteId, {layerId: layer.id});
        },
        redo: () => tm.removeLayer(target, map, layer)
    });
};

/**
 * 改图层的设置（名字、不透明度、染色、碰撞……），并记一条。
 * @param merge 这是「拖着改」的一下（数值框横拖、拾色器）：紧挨着的同一项并成一步。
 */
export const updateLayerOp = (
    spriteId: string, target: Any, map: Tilemap, layer: TileLayer, patch: Record<string, unknown>, merge = false
): void => {
    const tm = manager();
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
        before[key] = clone((layer as Any)[key]);
    }
    tm.updateLayer(target, map, layer, patch);
    const after = clone(patch);
    pushOp(spriteId, {
        kind: 'op',
        undo: () => tm.updateLayer(target, map, layer, before),
        redo: () => tm.updateLayer(target, map, layer, after)
    }, merge ? `layer:${layer.id}:${Object.keys(patch).join(',')}` : undefined);
};

/** 复制一层：新的一层叠在它上面，格子一样、设置一样。 */
export const duplicateLayerOp = (spriteId: string, target: Any, map: Tilemap, layer: TileLayer, name: string): TileLayer => {
    const tm = manager();
    const made: TileLayer = tm.addLayer(target, map, {name});
    const cells: Array<[number, number, number]> = [];
    (layer.data() as Any).forEach((c: number, r: number, value: number) => {
        cells.push([c, r, value]);
    });
    tm.paint(target, made, cells);
    tm.updateLayer(target, map, made, {
        opacity: layer.opacity, collide: layer.collide, sort: layer.sort, receive: layer.receive, cast: layer.cast,
        tint: clone(layer.tint ?? null), parallax: clone(layer.parallax)
    });
    // 新层加在最上面：挪到原来那层的正上方
    const from = map.layers.indexOf(made);
    const to = map.layers.indexOf(layer) + 1;
    if (from !== to) {
        tm.reorderLayer(target, map, from, to);
    }
    const index = map.layers.indexOf(made);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => tm.removeLayer(target, map, made),
        redo: () => tm.restoreLayer(target, map, made, index)
    });
    return made;
};

/* ---- 地图 ---- */

/** 调换同一角色内多张地图的先后顺序（#662）。 */
export const reorderMapOp = (spriteId: string, target: Any, from: number, to: number): void => {
    const tm = manager();
    const store = tm.storeOf(target);
    if (!store || from === to || from < 0 || from >= store.maps.length) {
        return;
    }
    const clamped = Math.max(0, Math.min(store.maps.length - 1, to));
    if (from === clamped) {
        return;
    }
    tm.reorderMap(target, from, clamped);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => tm.reorderMap(target, clamped, from),
        redo: () => tm.reorderMap(target, from, clamped)
    });
};

/** 加一张地图，并切过去。 */
export const addMapOp = (spriteId: string, target: Any, options: Any): Tilemap => {
    const tm = manager();
    const store = tm.storeOf(target);
    const before = tm.mapOf(target);
    const made: Tilemap = tm.addMap(target, options);
    const index = store.maps.indexOf(made);
    tm.switchMap(target, made.id);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => {
            tm.removeMap(target, made);
            if (before) {
                tm.switchMap(target, before.id);
            }
            update(spriteId, {layerId: null, zoom: 0, selection: null});
        },
        redo: () => {
            tm.restoreMap(target, made, index);
            tm.switchMap(target, made.id);
            update(spriteId, {layerId: null, zoom: 0, selection: null});
        }
    });
    return made;
};

/** 删一张地图。 */
export const removeMapOp = (spriteId: string, target: Any, map: Tilemap): void => {
    const tm = manager();
    const store = tm.storeOf(target);
    const index = store.maps.indexOf(map);
    if (index < 0) {
        return;
    }
    tm.removeMap(target, map);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => {
            tm.restoreMap(target, map, index);
            tm.switchMap(target, map.id);
            update(spriteId, {layerId: null, zoom: 0, selection: null});
        },
        redo: () => {
            tm.removeMap(target, map);
            update(spriteId, {layerId: null, zoom: 0, selection: null});
        }
    });
};

/** 改地图的设置（名字、大小、一格多大、格子形状、能不能斜着走），并记一条。 */
export const updateMapOp = (spriteId: string, target: Any, map: Tilemap, patch: Record<string, unknown>, merge = false): void => {
    const tm = manager();
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
        before[key] = clone((map as Any)[key]);
    }
    tm.updateMap(target, map, patch);
    const after = clone(patch);
    // 改了大小、格子：镜头要重新对一次
    const refit = Object.keys(patch).some(key => key !== 'name' && key !== 'diagonal');
    const view = refit ? {zoom: 0, selection: null} : {};
    update(spriteId, view);
    pushOp(spriteId, {
        kind: 'op',
        undo: () => {
            tm.updateMap(target, map, before);
            update(spriteId, view);
        },
        redo: () => {
            tm.updateMap(target, map, after);
            update(spriteId, view);
        }
    }, merge ? `map:${map.id}:${Object.keys(patch).join(',')}` : undefined);
};

/** 复制一张地图（层、格子、标记都带着），并切过去。 */
export const duplicateMapOp = (spriteId: string, target: Any, map: Tilemap, name: string): Tilemap => {
    const tm = manager();
    const made = addMapOp(spriteId, target, {
        name, tileWidth: map.tileWidth, tileHeight: map.tileHeight, cols: map.cols, rows: map.rows,
        orientation: map.orientation, layers: map.layers.map(layer => layer.name)
    });
    map.tilesets.forEach(id => {
        if (id) {
            made.slotOf(id);
        }
    });
    map.layers.forEach((layer, i) => {
        const target2 = made.layers[i];
        if (!target2 || layer.auto) {
            return;
        }
        const cells: Array<[number, number, number]> = [];
        (layer.data() as Any).forEach((c: number, r: number, value: number) => {
            // 格子里记的是「这张地图的第几套瓦片集」：两张地图的次序可能不一样，换算过去
            const id = map.tilesets[(value >>> 16) & 0x3F];
            const slot = id ? made.slotOf(id) : -1;
            if (slot >= 0) {
                cells.push([c, r, ((value & ~(0x3F << 16)) | (slot << 16)) >>> 0]);
            }
        });
        tm.paint(target, target2, cells);
        tm.updateLayer(target, made, target2, {
            visible: layer.visible, opacity: layer.opacity, collide: layer.collide, sort: layer.sort,
            receive: layer.receive, cast: layer.cast, locked: layer.locked, tint: clone(layer.tint ?? null),
            parallax: clone(layer.parallax)
        });
    });
    for (const marker of markersOf(map)) {
        const copy: Any = copyOf(marker);
        delete copy.id;
        addMarker(target, made, copy);
    }
    tm.refreshSprite(target.sprite);
    return made;
};

/* ---- 标记 ---- */

/** 放一个标记。 */
export const addObjectOp = (spriteId: string, target: Any, map: Tilemap, options: Partial<MapObject>): MapObject => {
    const made: MapObject = addMarker(target, map, options);
    const snapshot = copyOf(made);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => {
            const now = markersOf(map).find(x => x.id === snapshot.id);
            if (now) {
                removeMarker(target, map, now);
            }
            update(spriteId, {objectId: null});
        },
        redo: () => {
            addMarker(target, map, snapshot);
            update(spriteId, {objectId: snapshot.id});
        }
    });
    return made;
};

/** 删一个标记。 */
export const removeObjectOp = (spriteId: string, target: Any, map: Tilemap, object: MapObject): void => {
    const snapshot = copyOf(object);
    const index = markersOf(map).indexOf(object);
    removeMarker(target, map, object);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => {
            // 放回原来的次序：后放的在上面，点选时先选到它
            addMarker(target, map, snapshot, index);
            update(spriteId, {objectId: snapshot.id});
        },
        redo: () => {
            const now = markersOf(map).find(x => x.id === snapshot.id);
            if (now) {
                removeMarker(target, map, now);
            }
            update(spriteId, {objectId: null});
        }
    });
};

/**
 * 标记改过了（挪了位置、改了属性）：记一条。`before` 是改之前拍下来的样子。
 * 改动本身已经做完了，这里只管记。
 */
export const objectChangedOp = (
    spriteId: string, target: Any, map: Tilemap, before: MapObject, object: MapObject, tag?: string
): void => {
    const after = copyOf(object);
    if (JSON.stringify(before) === JSON.stringify(after)) {
        return;
    }
    const apply = (state: MapObject) => (): void => {
        const now = markersOf(map).find(x => x.id === state.id);
        if (now) {
            updateMarker(target, map, now, copyOf(state));
        }
    };
    pushOp(spriteId, {kind: 'op', undo: apply(before), redo: apply(after)}, tag);
};

/** 改标记，并记一条。 */
export const updateObjectOp = (
    spriteId: string, target: Any, map: Tilemap, object: MapObject, patch: Partial<MapObject>, merge = false
): void => {
    const before = copyOf(object);
    updateMarker(target, map, object, patch);
    objectChangedOp(spriteId, target, map, before, object, merge ? `marker:${object.id}:${Object.keys(patch).join(',')}` : undefined);
};

export const snapshotObject = copyOf;

/* ---- 瓦片 ---- */

/** 一块瓦片的设置里，`patch` 提到的那几项现在是什么（没有的记成 null，`setTile` 认 null 是删掉）。 */
const tileBefore = (tileset: Tileset, index: number, patch: Record<string, unknown>): Record<string, unknown> => {
    const info = (tileset.tiles[index] ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
        out[key] = key in info ? clone(info[key]) : null;
    }
    return out;
};

/**
 * 改几块瓦片的设置，并记成一条（瓦片集设置里拖一笔刷过好几块，是一步）。
 * @param edits [[瓦片号, 要改的项], …]。
 * @param tag 给了就和紧挨着的上一条同 tag 的并成一步。
 */
export const setTilesOp = (
    spriteId: string, target: Any, tileset: Tileset, edits: Array<[number, Partial<TileInfo> & Record<string, unknown>]>, tag?: string
): void => {
    const tm = manager();
    const before: Array<[number, Record<string, unknown>]> = edits.map(([index, patch]) => [index, tileBefore(tileset, index, patch)]);
    const after: Array<[number, Record<string, unknown>]> = edits.map(([index, patch]) => [index, clone(patch)]);
    for (const [index, patch] of edits) {
        tm.setTile(target, tileset, index, patch);
    }
    const apply = (list: Array<[number, Record<string, unknown>]>) => (): void => {
        for (const [index, patch] of list) {
            tm.setTile(target, tileset, index, patch);
        }
    };
    pushOp(spriteId, {kind: 'op', undo: apply(before.slice().reverse()), redo: apply(after)}, tag);
};

/**
 * 瓦片集设置里拖着刷的一笔：格子是边拖边改的（要立刻看到），松手时把这一笔记成一条。
 * 这里只管记，不动数据。
 * @param before 每块瓦片这一笔之前的样子 [[瓦片号, 改到的那几项原来的值], …]。
 * @param after 这一笔写上去的值。
 */
export const recordTilesOp = (
    spriteId: string, target: Any, tileset: Tileset,
    before: Array<[number, Record<string, unknown>]>, after: Array<[number, Record<string, unknown>]>
): void => {
    if (!after.length) {
        return;
    }
    const tm = manager();
    const apply = (list: Array<[number, Record<string, unknown>]>) => (): void => {
        for (const [index, patch] of list) {
            tm.setTile(target, tileset, index, patch);
        }
    };
    pushUndo(spriteId, {kind: 'op', undo: apply(before.slice().reverse()), redo: apply(after)});
};

/** `setTile` 的一截改动之前，这块瓦片上那几项是什么（给 `recordTilesOp` 用）。 */
export const tileSnapshot = (tileset: Tileset, index: number, patch: Record<string, unknown>): Record<string, unknown> =>
    tileBefore(tileset, index, patch);

/** 改一块瓦片的设置，并记一条。`merge`：这是「拖着改」的一下，紧挨着的同一项并成一步。 */
export const setTileOp = (
    spriteId: string, target: Any, tileset: Tileset, index: number, patch: Partial<TileInfo> & Record<string, unknown>, merge = false
): void => setTilesOp(spriteId, target, tileset, [[index, patch]],
    merge ? `tile:${tileset.id}:${index}:${Object.keys(patch).join(',')}` : undefined);

/* ---- 图案 ---- */

/** 存一枚图案。 */
export const addPatternOp = (spriteId: string, target: Any, options: Omit<Pattern, 'id'>): Pattern => {
    const tm = manager();
    let made: Pattern = tm.addPattern(target, options);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => tm.removePattern(target, made),
        redo: () => {
            made = tm.addPattern(target, {...options, id: made.id, name: made.name});
        }
    });
    return made;
};

/** 删一枚图案。 */
export const removePatternOp = (spriteId: string, target: Any, pattern: Pattern): void => {
    const tm = manager();
    const copy = clone(pattern);
    let now = pattern;
    tm.removePattern(target, pattern);
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => {
            now = tm.addPattern(target, copy);
        },
        redo: () => tm.removePattern(target, now)
    });
};

/* ---- 瓦片集 ---- */

/**
 * 删一套瓦片集。用着它的格子一起清掉。
 * VM 给得出「原样放回」的记录时这一步能撤销；给不出（旧接口）就撤不了，之前画它的记录也一并作废。
 */
export const removeTilesetOp = (spriteId: string, target: Any, tileset: Tileset): void => {
    const tm = manager();
    const record: Any = tm.removeTileset(target, tileset);
    if (record && typeof tm.restoreTileset === 'function') {
        pushUndo(spriteId, {
            kind: 'op',
            undo: () => tm.restoreTileset(target, record),
            redo: () => {
                const now = tm.storeOf(target)?.getTileset(tileset.id);
                if (now) {
                    tm.removeTileset(target, now);
                }
            }
        });
    } else {
        update(spriteId, {undo: [], redo: []});
    }
    update(spriteId, {tilesetId: null, stamp: null});
};

/* ---- 标签 ---- */

/**
 * 给第 i 枚标签改名，并记一条。
 * @returns 改成了没有（重名、和「实心」「平台」撞了是 false）。
 */
export const renameTagOp = (spriteId: string, target: Any, store: TilemapStore, index: number, name: string): boolean => {
    const before = tagNames(store)[index];
    const next = name.trim();
    if (typeof before === 'undefined' || !renameTag(target, store, index, next)) {
        return false;
    }
    // 退回去时按名字找：中间删过别的标签，下标就不是原来那个了
    const apply = (from: string, to: string) => (): void => {
        const at = tagNames(store).indexOf(from);
        if (at >= 0) {
            renameTag(target, store, at, to);
        }
    };
    pushUndo(spriteId, {kind: 'op', undo: apply(next, before), redo: apply(before, next)});
    return true;
};

/** 删第 i 枚标签（带着它的瓦片上一起拿掉），并记一条。 */
export const removeTagOp = (spriteId: string, target: Any, store: TilemapStore, index: number): void => {
    const name = tagNames(store)[index];
    let restore = removeTag(target, store, index);
    if (!restore) {
        return;
    }
    pushUndo(spriteId, {
        kind: 'op',
        undo: () => restore?.(),
        redo: () => {
            const at = tagNames(store).indexOf(name);
            if (at >= 0) {
                restore = removeTag(target, store, at);
            }
        }
    });
};
