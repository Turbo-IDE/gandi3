import {engine} from '@/vm/engine';
import {parseCostumeFile} from '@/vm/upload';
import {t} from '@/i18n';
import {addMapSprite, addMarker, makeCell, manager, type TileInfo} from './api';

/**
 * 导入 LDtk 的工程（.ldtk）。
 *
 * 一次选中工程文件和它用到的图片（关卡分开存的，把 .ldtkl 也选上），按文件名对上。
 * 一个关卡是一张地图，都在同一个地图角色上。认得的东西：
 *
 * - 瓦片层、自动层：一格里叠了好几块的（自动层常这样），多出来的拆到紧挨着的另一层；
 * - 数值层（IntGrid）：每种值变成一块半透明的色块瓦片，放在一个隐藏的层里。只有一种值、
 *   或者名字像墙的，当成实心；
 * - 实体：变成物件。能拉大小的是区域，不能的是一个点（落在它的轴心上）；字段跟着过来；
 * - 图块的枚举标签变成标志，自定义数据变成属性。
 *
 * 认不了的东西不拦着导入，最后列出来告诉作者。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const baseName = (path: string): string => path.replace(/\\/g, '/').split('/').pop() ?? path;
const stem = (name: string): string => name.replace(/\.[^.]+$/, '');

const WALL = /wall|solid|ground|collision|collide|block|墙|实心|地面/i;

interface TilesetSpec {
    uid: number;
    name: string;
    image: File;
    grid: number;
    margin: number;
    spacing: number;
    imageWidth: number;
    columns: number;
    tiles: Record<string, TileInfo>;
    /** 图块 → 它带的枚举标签。 */
    tags: Map<number, string[]>;
}

/** 数值层的色块图：一种值一格，排成一行。 */
const intGridSheet = async (values: Array<{color: string}>, grid: number): Promise<File> => {
    const canvas = document.createElement('canvas');
    canvas.width = grid * values.length;
    canvas.height = grid;
    const c = canvas.getContext('2d') as CanvasRenderingContext2D;
    values.forEach((value, i) => {
        c.globalAlpha = 0.55;
        c.fillStyle = value.color || '#888888';
        c.fillRect(i * grid, 0, grid, grid);
        c.globalAlpha = 1;
        c.strokeStyle = value.color || '#888888';
        c.lineWidth = Math.max(1, grid / 16);
        c.strokeRect((i * grid) + (c.lineWidth / 2), c.lineWidth / 2, grid - c.lineWidth, grid - c.lineWidth);
    });
    const blob: Blob = await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('canvas'))), 'image/png'));
    return new File([blob], 'intgrid.png', {type: 'image/png'});
};

const fieldValue = (value: Any): string | number | boolean | undefined => {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    if (value && typeof value === 'object') {
        // 点：{cx, cy}；实体引用：{entityIid}；数组
        if (typeof value.cx === 'number' && typeof value.cy === 'number') {
            return `${value.cx},${value.cy}`;
        }
        if (Array.isArray(value)) {
            return value.map(item => fieldValue(item) ?? '').join(',');
        }
        if (typeof value.entityIid === 'string') {
            return value.entityIid;
        }
    }
    return undefined;
};

/** 这些文件里有没有 LDtk 的工程。 */
export const hasLdtk = (files: File[]): boolean => files.some(f => /\.ldtk$/i.test(f.name));

/**
 * @param files 一起选中的文件：一个 .ldtk，加上它用到的图片（和分开存的 .ldtkl）。
 * @returns 新地图角色的 id，和没能照搬的东西。
 */
export const importLdtk = async (files: File[]): Promise<{targetId: string; notes: string[]}> => {
    const byName = new Map<string, File>();
    for (const file of files) {
        byName.set(file.name.toLowerCase(), file);
    }
    const find = (path: string): File | undefined => byName.get(baseName(path).toLowerCase());
    const projectFile = files.find(f => /\.ldtk$/i.test(f.name));
    if (!projectFile) {
        throw new Error(t('未找到 LDtk 工程文件（.ldtk）'));
    }
    let project: Any;
    try {
        project = JSON.parse(await projectFile.text());
    } catch {
        throw new Error(t('无法读取 {f}', {f: projectFile.name}));
    }
    if (!project || !project.defs || !Array.isArray(project.levels)) {
        throw new Error(t('{f} 不是 LDtk 工程', {f: projectFile.name}));
    }
    const notes: string[] = [];
    const noted = new Set<string>();
    const note = (text: string): void => {
        if (!noted.has(text)) {
            noted.add(text);
            notes.push(text);
        }
    };

    /* ---- 关卡：分开存的要从 .ldtkl 里读 ---- */
    const levels: Any[] = [];
    for (const level of project.levels) {
        if (Array.isArray(level.layerInstances)) {
            levels.push(level);
        } else if (level.externalRelPath) {
            const file = find(level.externalRelPath);
            if (!file) {
                throw new Error(t('关卡「{name}」存储于 {f}，请一并选择该文件', {name: level.identifier, f: baseName(level.externalRelPath)}));
            }
            levels.push(JSON.parse(await file.text()));
        }
    }
    if (levels.length === 0) {
        throw new Error(t('此工程中没有关卡'));
    }

    /* ---- 用到的图块集 ---- */
    const usedTilesets = new Set<number>();
    const gridCount = new Map<number, number>();
    for (const level of levels) {
        for (const inst of level.layerInstances) {
            const tiles = (inst.gridTiles?.length ?? 0) + (inst.autoLayerTiles?.length ?? 0);
            if (tiles > 0 && typeof inst.__tilesetDefUid === 'number') {
                usedTilesets.add(inst.__tilesetDefUid);
            }
            if (inst.__type !== 'Entities') {
                gridCount.set(inst.__gridSize, (gridCount.get(inst.__gridSize) ?? 0) + 1);
            }
        }
    }
    // 地图的格子大小：用得最多的那种
    let grid: number = project.defaultGridSize || 16;
    let most = 0;
    for (const [size, count] of gridCount) {
        if (count > most) {
            most = count;
            grid = size;
        }
    }

    const specs: TilesetSpec[] = [];
    for (const def of project.defs.tilesets ?? []) {
        if (!usedTilesets.has(def.uid)) {
            continue;
        }
        if (!def.relPath) {
            note(t('瓦片集「{name}」是 LDtk 内置图标集，未导入', {name: def.identifier}));
            continue;
        }
        const image = find(def.relPath);
        if (!image) {
            throw new Error(t('瓦片集「{name}」使用的图片 {f} 未选择', {name: def.identifier, f: baseName(def.relPath)}));
        }
        const size: number = def.tileGridSize;
        const margin: number = def.padding || 0;
        const spacing: number = def.spacing || 0;
        const columns = def.__cWid || Math.floor((def.pxWid - (2 * margin) + spacing) / (size + spacing));
        const tiles: Record<string, TileInfo> = {};
        const tags = new Map<number, string[]>();
        for (const tag of def.enumTags ?? []) {
            for (const id of tag.tileIds ?? []) {
                const list = tags.get(id) ?? [];
                list.push(String(tag.enumValueId));
                tags.set(id, list);
            }
        }
        for (const item of def.customData ?? []) {
            if (typeof item.data === 'string' && item.data) {
                tiles[String(item.tileId + 1)] = {props: {data: item.data}};
            }
        }
        if (size !== grid) {
            note(t('瓦片集「{name}」的格子（{w}×{h}）与地图的大小不同，显示时将拉伸为地图的格子大小', {name: def.identifier, w: size, h: size}));
        }
        specs.push({uid: def.uid, name: def.identifier, image, grid: size, margin, spacing, imageWidth: def.pxWid, columns, tiles, tags});
    }

    /* ---- 数值层：有哪些值 ---- */
    const layerDefs = new Map<number, Any>();
    for (const def of project.defs.layers ?? []) {
        layerDefs.set(def.uid, def);
    }
    // 每个数值层定义占色块图里连着的一段
    const intValues: Array<{layerUid: number; value: number; name: string; color: string; solid: boolean}> = [];
    const intStart = new Map<number, Map<number, number>>();
    for (const level of levels) {
        for (const inst of level.layerInstances) {
            if (inst.__type !== 'IntGrid' || !Array.isArray(inst.intGridCsv) || intStart.has(inst.layerDefUid)) {
                continue;
            }
            if (!levels.some(lv => lv.layerInstances.some((x: Any) => x.layerDefUid === inst.layerDefUid &&
                x.intGridCsv?.some((v: number) => v !== 0)))) {
                continue;
            }
            const def = layerDefs.get(inst.layerDefUid);
            const values: Any[] = def?.intGridValues ?? [];
            const at = new Map<number, number>();
            for (const value of values) {
                at.set(value.value, intValues.length);
                const name = value.identifier || `${inst.__identifier} ${value.value}`;
                intValues.push({
                    layerUid: inst.layerDefUid, value: value.value, name, color: value.color,
                    solid: values.length === 1 || WALL.test(name) || (values.length > 0 && WALL.test(inst.__identifier) && value === values[0])
                });
            }
            intStart.set(inst.layerDefUid, at);
        }
    }
    if (specs.length === 0 && intValues.length === 0) {
        throw new Error(t('此工程没有可导入的瓦片集'));
    }

    /* ---- 建角色：每套图块集的图是一张造型 ---- */
    const costumes: Array<{costume: Any; name: string}> = [];
    for (const spec of specs) {
        const costume = await parseCostumeFile(spec.image);
        costume.rotationCenterX = 0;
        costume.rotationCenterY = 0;
        costumes.push({costume, name: spec.name});
    }
    const INT_NAME = t('数值');
    if (intValues.length) {
        const costume = await parseCostumeFile(await intGridSheet(intValues, grid));
        costume.rotationCenterX = 0;
        costume.rotationCenterY = 0;
        costumes.push({costume, name: INT_NAME});
    }
    const target = await addMapSprite(costumes, stem(projectFile.name));
    const tm = manager();
    const store = tm.ensureStore(target);
    // 原图一个像素在舞台上是几个单位：上传的位图会按编辑器的规矩重新采样
    const scaleOf = async (index: number, width: number): Promise<number> => {
        const costume = target.sprite.costumes[index];
        const bitmap = await createImageBitmap(new Blob([costume.asset.data as BlobPart]));
        const stored = bitmap.width;
        bitmap.close();
        return stored / (costume.bitmapResolution || 1) / width;
    };
    const k = await scaleOf(0, specs.length ? specs[0].imageWidth : grid * intValues.length);

    // 枚举标签 → 碰撞或标签。叫 solid / platform 的是瓦片的碰撞（实心、平台），别的按名字找标签，没有就加一枚
    const COLLIDE: Record<string, 'solid' | 'platform'> = {
        'solid': 'solid', 'platform': 'platform', 'oneway': 'platform', 'one-way': 'platform', '实心': 'solid', '平台': 'platform'
    };
    const tagIds = new Map<string, string | null>();
    const tagIdOf = (tag: string): string | null => {
        let id = tagIds.get(tag);
        if (typeof id === 'undefined') {
            const lower = tag.toLowerCase();
            const existing = (store.tags ?? []).find((item: Any) => String(item.name).toLowerCase() === lower);
            const made = existing ?? tm.addTag(target, tag);
            id = made ? String(made.id) : null;
            tagIds.set(tag, id);
        }
        return id;
    };

    const slotOf = new Map<number, number>();
    const tilesets: Any[] = [];
    for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        for (const [id, tags] of spec.tags) {
            const info: TileInfo = {};
            const ids: string[] = [];
            for (const tag of tags) {
                const collide = COLLIDE[tag.toLowerCase()];
                if (collide) {
                    // 两个都写了：实心压过平台
                    if (collide === 'solid' || !info.collide) {
                        info.collide = collide;
                    }
                    continue;
                }
                const tagId = tagIdOf(tag);
                if (!tagId) {
                    note(t('标签最多 30 个，「{name}」未导入', {name: tag}));
                } else if (!ids.includes(tagId)) {
                    ids.push(tagId);
                }
            }
            if (ids.length) {
                info.tags = ids;
            }
            if (info.collide || ids.length) {
                const key = String(id + 1);
                spec.tiles[key] = {...(spec.tiles[key] ?? {}), ...info};
            }
        }
        const own = i === 0 ? k : await scaleOf(i, spec.imageWidth);
        slotOf.set(spec.uid, i);
        tilesets.push(tm.addTileset(target, {
            name: spec.name, costumeName: target.sprite.costumes[i].name,
            tileWidth: spec.grid * own, tileHeight: spec.grid * own,
            margin: spec.margin * own, spacing: spec.spacing * own, tiles: spec.tiles
        }));
    }
    let intSlot = -1;
    if (intValues.length) {
        const index = specs.length;
        const own = specs.length ? await scaleOf(index, grid * intValues.length) : k;
        const tiles: Record<string, TileInfo> = {};
        intValues.forEach((value, i) => {
            tiles[String(i + 1)] = value.solid ? {name: value.name, collide: 'solid'} : {name: value.name};
        });
        intSlot = index;
        tilesets.push(tm.addTileset(target, {
            name: INT_NAME, costumeName: target.sprite.costumes[index].name,
            tileWidth: grid * own, tileHeight: grid * own, tiles
        }));
        const solid = intValues.filter(x => x.solid).map(x => x.name);
        note(solid.length ?
            t('数值层已导入为隐藏层，每种值对应「{set}」瓦片集中的一块。已视为实心：{names}；其他值如需阻挡通行，请在瓦片集中将其标记为「实心」',
                {set: INT_NAME, names: solid.join('、')}) :
            t('数值层已导入为隐藏层，每种值对应「{set}」瓦片集中的一块。需阻挡通行的值，请在瓦片集中将其标记为「实心」', {set: INT_NAME}));
    }

    const entityDefs = new Map<number, Any>();
    for (const def of project.defs.entities ?? []) {
        entityDefs.set(def.uid, def);
    }

    /* ---- 关卡 → 地图 ---- */
    let firstMap: Any = null;
    for (const level of levels) {
        const cols = Math.max(1, Math.ceil(level.pxWid / grid));
        const rows = Math.max(1, Math.ceil(level.pxHei / grid));
        const map = tm.addMap(target, {
            name: level.identifier, tileWidth: grid * k, tileHeight: grid * k, cols, rows, layers: [t('图层 1')]
        });
        firstMap = firstMap ?? map;
        const placeholder = map.layers[0];
        map.tilesets = tilesets.map(x => x.id);
        let made = 0;
        // LDtk 里第一个是最上面的；这边从下往上加
        const instances: Any[] = level.layerInstances.slice().reverse();
        for (const inst of instances) {
            const name: string = inst.__identifier;
            const size: number = inst.__gridSize;
            const opacity = typeof inst.__opacity === 'number' ? inst.__opacity : 1;
            if (inst.__pxTotalOffsetX || inst.__pxTotalOffsetY) {
                note(t('层「{name}」的偏移未导入', {name}));
            }
            if (inst.__type === 'Entities') {
                for (const entity of inst.entityInstances ?? []) {
                    const def = entityDefs.get(entity.defUid);
                    const region = Boolean(def && (def.resizableX || def.resizableY));
                    const pivot: number[] = entity.__pivot ?? [0, 0];
                    const props: Record<string, string | number | boolean> = {};
                    for (const field of entity.fieldInstances ?? []) {
                        const value = fieldValue(field.__value);
                        if (typeof value !== 'undefined') {
                            props[field.__identifier] = value;
                        }
                    }
                    addMarker(target, map, region ? {
                        type: entity.__identifier, name: '',
                        x: (entity.px[0] - (pivot[0] * entity.width)) * k, y: (entity.px[1] - (pivot[1] * entity.height)) * k,
                        w: entity.width * k, h: entity.height * k, props
                    } : {
                        type: entity.__identifier, name: '', x: entity.px[0] * k, y: entity.px[1] * k, w: 0, h: 0, props
                    });
                }
                continue;
            }
            // 数值：自己一个隐藏的层，排在它的瓦片下面
            const at = intStart.get(inst.layerDefUid);
            if (inst.__type === 'IntGrid' && at && intSlot >= 0 && Array.isArray(inst.intGridCsv)) {
                const cells: Array<[number, number, number]> = [];
                const width: number = inst.__cWid;
                inst.intGridCsv.forEach((value: number, i: number) => {
                    const index = at.get(value);
                    if (value !== 0 && typeof index === 'number') {
                        const c = Math.floor(((i % width) * size) / grid);
                        const r = Math.floor((Math.floor(i / width) * size) / grid);
                        cells.push([c, r, makeCell(index + 1, intSlot, 0)]);
                    }
                });
                if (cells.length) {
                    const hasTiles = (inst.autoLayerTiles?.length ?? 0) > 0;
                    const layer = tm.addLayer(target, map, {
                        name: hasTiles ? t('{name}（数值）', {name}) : name, visible: false, opacity: 1
                    });
                    made++;
                    tm.paint(target, layer, cells);
                }
            }
            const tiles: Any[] = [...(inst.autoLayerTiles ?? []), ...(inst.gridTiles ?? [])];
            const slot = slotOf.get(inst.__tilesetDefUid);
            if (tiles.length === 0 || typeof slot === 'undefined') {
                continue;
            }
            // 一格里叠着好几块的，一层放一块：第 n 块放进第 n 层
            const stacks: Array<Array<[number, number, number]>> = [];
            const depth = new Map<number, number>();
            for (const tile of tiles) {
                const c = Math.round(tile.px[0] / size);
                const r = Math.round(tile.px[1] / size);
                if (tile.px[0] % size !== 0 || tile.px[1] % size !== 0) {
                    note(t('层「{name}」中有未对齐格子的瓦片，已移至最近的格子', {name}));
                }
                if (size !== grid) {
                    note(t('层「{name}」的格子（{s}）与地图的（{g}）大小不同，位置按格子数保留', {name, s: size, g: grid}));
                }
                const key = (r * 65536) + c;
                const level0 = depth.get(key) ?? 0;
                depth.set(key, level0 + 1);
                (stacks[level0] = stacks[level0] ?? []).push([c, r, makeCell(tile.t + 1, slot, tile.f & 3)]);
            }
            stacks.forEach((cells, i) => {
                const layer = tm.addLayer(target, map, {
                    name: i === 0 ? name : `${name} ${i + 1}`, visible: inst.visible !== false, opacity,
                    // 实心的事交给数值层：瓦片自己带标志的照样算
                    collide: true
                });
                made++;
                tm.paint(target, layer, cells);
            });
        }
        if (made > 0) {
            tm.removeLayer(target, map, placeholder);
        }
        if (level.bgRelPath) {
            note(t('关卡「{name}」的背景图未导入', {name: level.identifier}));
        }
    }
    if (firstMap) {
        tm.switchMap(target, firstMap.id);
    }
    engine.vm.setEditingTarget(target.id);
    return {targetId: target.id, notes};
};
