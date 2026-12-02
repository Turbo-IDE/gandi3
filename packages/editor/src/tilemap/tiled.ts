import {engine} from '@/vm/engine';
import {parseCostumeFile} from '@/vm/upload';
import {t} from '@/i18n';
import {addMapSprite, addMarker, makeCell, manager, type TileInfo} from './api';

/**
 * 导入 Tiled 的地图（.tmj / .json）。
 *
 * 一次选中地图文件、它引用的图块集文件（.tsj）和图块集的图片，按文件名对上。支持的范围：
 * 正交和等距（isometric）的地图；瓦片层（数组或者 base64，可以带 zlib / gzip 压缩，无限地图的分块也认）和对象层；
 * 翻转；每套图块集一张图；图块的动画（帧是连着的几块、每帧一样长的才认）、自定义属性、碰撞。
 * 认不了的东西不拦着导入，最后列出来告诉作者。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;
const GID_MASK = 0x1FFFFFFF;

const baseName = (path: string): string => path.replace(/\\/g, '/').split('/').pop() ?? path;
const stem = (name: string): string => name.replace(/\.[^.]+$/, '');

const readText = (file: File): Promise<string> => file.text();

/** 瓦片层的数据 → gid 数组。 */
const decodeData = async (layer: Any, data: Any): Promise<Uint32Array> => {
    if (Array.isArray(data)) {
        return Uint32Array.from(data, (v: number) => v >>> 0);
    }
    if (typeof data !== 'string') {
        return new Uint32Array(0);
    }
    if (layer.encoding && layer.encoding !== 'base64') {
        throw new Error(t('瓦片层「{name}」的编码 {e} 无法识别', {name: layer.name, e: layer.encoding}));
    }
    const binary = atob(data.trim());
    let bytes: Uint8Array = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const compression = layer.compression;
    if (compression === 'zlib' || compression === 'gzip') {
        const stream = new Blob([bytes as BlobPart]).stream()
            .pipeThrough(new DecompressionStream(compression === 'zlib' ? 'deflate' : 'gzip'));
        bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } else if (compression) {
        throw new Error(t('瓦片层「{name}」使用的压缩方式 {c} 不受支持，请在 Tiled 中改用 zlib 或不压缩', {name: layer.name, c: compression}));
    }
    const out = new Uint32Array(Math.floor(bytes.length / 4));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < out.length; i++) {
        out[i] = view.getUint32(i * 4, true);
    }
    return out;
};

const propsOf = (list: Any): Record<string, string | number | boolean> => {
    const props: Record<string, string | number | boolean> = {};
    if (Array.isArray(list)) {
        for (const item of list) {
            if (item && typeof item.name === 'string' &&
                (typeof item.value === 'string' || typeof item.value === 'number' || typeof item.value === 'boolean')) {
                props[item.name] = item.value;
            }
        }
    }
    return props;
};

interface TilesetSpec {
    firstgid: number;
    name: string;
    image: File;
    tileWidth: number;
    tileHeight: number;
    margin: number;
    spacing: number;
    imageWidth: number;
    tiles: Record<string, TileInfo>;
}

/**
 * @param files 一起选中的文件：一张 .tmj / .json 地图，加上它用到的 .tsj 和图片。
 * @returns 新地图角色的 id，和没能照搬的东西。
 */
export const importTiled = async (files: File[]): Promise<{targetId: string; notes: string[]}> => {
    const byName = new Map<string, File>();
    for (const file of files) {
        byName.set(file.name.toLowerCase(), file);
    }
    const find = (path: string): File | undefined => byName.get(baseName(path).toLowerCase());
    const jsonFiles = files.filter(f => /\.(tmj|json)$/i.test(f.name));
    let mapFile: File | null = null;
    let tiled: Any = null;
    for (const file of jsonFiles) {
        try {
            const parsed = JSON.parse(await readText(file));
            if (parsed && Array.isArray(parsed.layers) && (parsed.type === 'map' || parsed.tilewidth)) {
                mapFile = file;
                tiled = parsed;
                break;
            }
        } catch {
            // 不是 JSON：往下看别的文件
        }
    }
    const notes: string[] = [];
    if (!tiled || !mapFile) {
        if (files.some(f => /\.tmx$/i.test(f.name))) {
            throw new Error(t('无法读取 .tmx：请在 Tiled 中用「另存为」保存为 .tmj（JSON）后再导入'));
        }
        throw new Error(t('未找到 Tiled 地图文件（.tmj）'));
    }
    const kinds: Record<string, 'ortho' | 'iso' | 'stagger' | 'hex'> = {
        orthogonal: 'ortho', isometric: 'iso', staggered: 'stagger', hexagonal: 'hex'
    };
    const orientation = kinds[tiled.orientation ?? 'orthogonal'];
    if (!orientation) {
        throw new Error(t('不支持此类地图（{o}）', {o: tiled.orientation}));
    }
    if (orientation === 'stagger' || orientation === 'hex') {
        // 这边只有一种错法：一行一行横着排，奇数行往右错半格
        if ((tiled.staggeraxis ?? 'y') !== 'y' || (tiled.staggerindex ?? 'odd') !== 'odd') {
            throw new Error(t('交错地图仅支持「按行错开、奇数行右移」：请在 Tiled 的地图属性中将 Stagger Axis 设为 Y、Stagger Index 设为 Odd'));
        }
        if (orientation === 'hex' && tiled.hexsidelength && Math.abs(tiled.hexsidelength - (tiled.tileheight / 2)) > 1) {
            notes.unshift(t('六边形的边长按格高的一半计算，此地图不符，行距可能有偏差'));
        }
    }
    const iso = orientation !== 'ortho';
    const mapTileW: number = tiled.tilewidth;
    const mapTileH: number = tiled.tileheight;

    /* ---- 图块集 ---- */
    const specs: TilesetSpec[] = [];
    for (const ref of tiled.tilesets ?? []) {
        let def: Any = ref;
        if (ref.source) {
            if (/\.tsx$/i.test(ref.source)) {
                throw new Error(t('瓦片集 {f} 为 .tsx 格式，无法读取：请在 Tiled 中导出为 .tsj 后一并选择', {f: baseName(ref.source)}));
            }
            const file = find(ref.source);
            if (!file) {
                throw new Error(t('地图使用了瓦片集 {f}，请一并选择', {f: baseName(ref.source)}));
            }
            def = JSON.parse(await readText(file));
        }
        if (!def.image) {
            notes.push(t('瓦片集「{name}」为单图集合类型，未导入', {name: def.name ?? ''}));
            continue;
        }
        const image = find(def.image);
        if (!image) {
            throw new Error(t('瓦片集「{name}」使用的图片 {f} 未选择', {name: def.name ?? '', f: baseName(def.image)}));
        }
        // 等距地图的图块本来就比格子高（立起来的东西），不算不一致
        if (!iso && (def.tilewidth !== mapTileW || def.tileheight !== mapTileH)) {
            notes.push(t('瓦片集「{name}」的格子（{w}×{h}）与地图的大小不同，显示时将拉伸为地图的格子大小',
                {name: def.name ?? '', w: def.tilewidth, h: def.tileheight}));
        }
        const columns: number = def.columns || Math.floor((def.imagewidth - (2 * (def.margin || 0)) + (def.spacing || 0)) /
            (def.tilewidth + (def.spacing || 0)));
        const tiles: Record<string, TileInfo> = {};
        for (const tile of def.tiles ?? []) {
            const info: TileInfo = {};
            const props = propsOf(tile.properties);
            const kind = tile.type ?? tile.class;
            if (typeof kind === 'string' && kind) {
                info.name = kind;
            }
            if (typeof props.name === 'string' && props.name) {
                info.name = props.name;
                delete props.name;
            }
            // 画了碰撞形状，或者有个叫 solid / collides 的真值属性：实心
            const shapes = tile.objectgroup?.objects;
            if ((Array.isArray(shapes) && shapes.length > 0) || props.solid === true || props.collides === true) {
                info.collide = 'solid';
                delete props.solid;
                delete props.collides;
            }
            // 名叫「代价」或 cost 的数：寻路代价是瓦片正式的一项，不留在自定义属性里
            for (const key of ['代价', 'cost']) { // @i18n-ignore Tiled 文件里的属性名，不是界面上的字
                const cost = Number(props[key]);
                if (key in props && cost > 0) {
                    if (cost > 1) {
                        info.cost = cost;
                    }
                    delete props[key];
                }
            }
            if (Array.isArray(tile.animation) && tile.animation.length > 1) {
                const frames: Any[] = tile.animation;
                // 帧隔得一样远（连着的是隔 1）就收：隔 n 块就是帧距 n
                const stride = frames.length > 1 ? frames[1].tileid - frames[0].tileid : 1;
                const spaced = frames[0].tileid === tile.id && stride >= 1 && stride <= 255 &&
                    frames.every((f, i) => f.tileid === tile.id + (i * stride));
                const even = frames.every(f => f.duration === frames[0].duration);
                if (spaced && even) {
                    info.frames = frames.length;
                    info.duration = frames[0].duration;
                    if (stride > 1) {
                        info.step = stride;
                    }
                } else {
                    notes.push(t('瓦片集「{name}」第 {n} 块的动画未导入：帧须从该块起、间隔相等且时长相同', {name: def.name ?? '', n: tile.id + 1}));
                }
            }
            if (Object.keys(props).length) {
                info.props = props as Record<string, string | number>;
            }
            if (Object.keys(info).length) {
                tiles[String(tile.id + 1)] = info;
            }
        }
        void columns;
        specs.push({
            firstgid: ref.firstgid, name: def.name || stem(image.name), image,
            tileWidth: def.tilewidth, tileHeight: def.tileheight,
            margin: def.margin || 0, spacing: def.spacing || 0, imageWidth: def.imagewidth, tiles
        });
    }
    if (specs.length === 0) {
        throw new Error(t('此地图没有可导入的瓦片集'));
    }
    specs.sort((a, b) => a.firstgid - b.firstgid);

    /* ---- 建角色：每套图块集的图是一张造型 ---- */
    const costumes: Array<{costume: Any; name: string}> = [];
    for (const spec of specs) {
        const costume = await parseCostumeFile(spec.image);
        costume.rotationCenterX = 0;
        costume.rotationCenterY = 0;
        costumes.push({costume, name: spec.name});
    }
    const target = await addMapSprite(costumes, stem(mapFile.name));
    const tm = manager();
    // 原图一个像素在舞台上是几个单位：上传的位图会按编辑器的规矩重新采样
    const scaleOf = async (index: number): Promise<number> => {
        const costume = target.sprite.costumes[index];
        const bitmap = await createImageBitmap(new Blob([costume.asset.data as BlobPart]));
        const stored = bitmap.width;
        bitmap.close();
        return stored / (costume.bitmapResolution || 1) / specs[index].imageWidth;
    };
    const k = await scaleOf(0);
    const tilesets: Any[] = [];
    for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        const own = i === 0 ? k : await scaleOf(i);
        tilesets.push(tm.addTileset(target, {
            name: spec.name, costumeName: target.sprite.costumes[i].name,
            tileWidth: spec.tileWidth * own, tileHeight: spec.tileHeight * own,
            margin: spec.margin * own, spacing: spec.spacing * own, tiles: spec.tiles
        }));
    }
    const infinite = Boolean(tiled.infinite);
    const map = tm.addMap(target, {
        name: stem(mapFile.name), tileWidth: mapTileW * k, tileHeight: mapTileH * k,
        cols: Math.max(1, tiled.width || 1), rows: Math.max(1, tiled.height || 1), layers: [t('图层 1')],
        orientation
    });
    // addMap 自带的那一层留到最后删：先把真的层建出来
    const placeholder = map.layers[0];
    map.tilesets = tilesets.map(x => x.id);

    const cellOf = (gid: number): number => {
        const raw = gid & GID_MASK;
        if (raw === 0) {
            return 0;
        }
        let slot = -1;
        for (let i = specs.length - 1; i >= 0; i--) {
            if (raw >= specs[i].firstgid) {
                slot = i;
                break;
            }
        }
        if (slot < 0) {
            return 0;
        }
        const h = (gid & FLIP_H) !== 0;
        const v = (gid & FLIP_V) !== 0;
        const d = (gid & FLIP_D) !== 0;
        // Tiled 是先沿对角线翻、再左右、上下翻；这边是先转置再翻转去取像素，带对角翻转时左右、上下要对调
        const flip = d ? (v ? 1 : 0) | (h ? 2 : 0) | 4 : (h ? 1 : 0) | (v ? 2 : 0);
        return makeCell(raw - specs[slot].firstgid + 1, slot, flip);
    };

    let made = 0;
    const walk = async (layers: Any[], prefix: string): Promise<void> => {
        for (const item of layers) {
            const name = prefix + (item.name || t('图层'));
            if (item.type === 'group') {
                await walk(item.layers ?? [], `${name} / `);
            } else if (item.type === 'tilelayer') {
                const layer = tm.addLayer(target, map, {
                    name, visible: item.visible !== false,
                    opacity: typeof item.opacity === 'number' ? item.opacity : 1,
                    parallax: [item.parallaxx ?? 1, item.parallaxy ?? 1]
                });
                made++;
                const cells: Array<[number, number, number]> = [];
                const put = (data: Uint32Array, x0: number, y0: number, width: number): void => {
                    for (let i = 0; i < data.length; i++) {
                        const value = cellOf(data[i]);
                        if (value !== 0) {
                            cells.push([x0 + (i % width), y0 + Math.floor(i / width), value]);
                        }
                    }
                };
                if (Array.isArray(item.chunks)) {
                    for (const chunk of item.chunks) {
                        put(await decodeData(item, chunk.data), chunk.x, chunk.y, chunk.width);
                    }
                } else {
                    put(await decodeData(item, item.data), item.x || 0, item.y || 0, item.width || tiled.width);
                }
                tm.paint(target, layer, cells);
                if (item.offsetx || item.offsety) {
                    notes.push(t('层「{name}」的偏移未导入', {name}));
                }
            } else if (item.type === 'objectgroup') {
                for (const object of item.objects ?? []) {
                    const isTile = typeof object.gid === 'number';
                    const point = Boolean(object.point) || (!object.width && !object.height);
                    let w = point ? 0 : (object.width || 0);
                    let h = point ? 0 : (object.height || 0);
                    let x = object.x || 0;
                    let y = object.y || 0;
                    if (Array.isArray(object.polygon) || Array.isArray(object.polyline)) {
                        // 多边形取外接的方框
                        const points: Any[] = object.polygon ?? object.polyline;
                        const xs = points.map(p => p.x);
                        const ys = points.map(p => p.y);
                        x += Math.min(...xs);
                        y += Math.min(...ys);
                        w = Math.max(...xs) - Math.min(...xs);
                        h = Math.max(...ys) - Math.min(...ys);
                    } else if (isTile) {
                        // 瓦片对象的 y 是底边
                        y -= h;
                    }
                    // Tiled 的等距地图里，物件的 x、y 都按格子的高来量；这边 x 按格子的宽
                    const kx = orientation === 'iso' ? mapTileW / mapTileH : 1;
                    addMarker(target, map, {
                        type: object.type || object.class || item.name || t('标记'),
                        name: object.name || '',
                        x: x * kx * k, y: y * k, w: w * kx * k, h: h * k,
                        props: propsOf(object.properties)
                    });
                }
            } else if (item.type === 'imagelayer') {
                notes.push(t('图片层「{name}」未导入', {name}));
            }
        }
    };
    await walk(tiled.layers, '');
    if (made > 0) {
        tm.removeLayer(target, map, placeholder);
    }
    if (infinite) {
        // 无限地图没有固定大小：名义大小取画了东西的范围
        let c1 = 1;
        let r1 = 1;
        for (const layer of map.layers) {
            const used = layer.bounds();
            if (used) {
                c1 = Math.max(c1, used.c1);
                r1 = Math.max(r1, used.r1);
            }
        }
        tm.updateMap(target, map, {cols: c1, rows: r1});
    }
    engine.vm.setEditingTarget(target.id);
    return {targetId: target.id, notes};
};
