import {useEffect, useState} from 'react';
import {engine} from '@/vm/engine';
import {spriteTemplate, freeSpriteName, type SpriteCostumeSpec} from '@/vm/sprites';
import {storeAsset, parseCostumeFile} from '@/vm/upload';
import {t, tm as mark} from '@/i18n';
import sampleSpec from './sample.json';
import platformSpec from './sample-platform.json';
import isoSpec from './sample-iso.json';
import hexSpec from './sample-hex.json';
import {assetUrl} from '@/embed/assetBase';

/**
 * 地图页和 VM 之间的那一层。
 *
 * 地图本身在 VM 里（scratch-vm 的 engine/tilemap：`runtime.tilemaps` 是管理器，角色名下的
 * 地图挂在 `sprite.tilemap`），画在渲染器里（scratch-render 的 tilemap/）。这里只是把编辑器
 * 要用的那几样包一层、补上类型，再提供「VM 里的地图变了就重画」的订阅。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface TileInfo {
    name?: string;
    /** 碰撞：实心、平台（只挡从上面落下来的）；不写是不挡。 */
    collide?: 'solid' | 'platform' | null;
    /** 带着哪几枚标签（标签的 id）。界面按掩码读写，走 `tileBits` / `bitsPatch`。 */
    tags?: string[];
    /** 寻路时走进这一格算几步；不写是 1。 */
    cost?: number;
    /** 碰撞形状的名字（scratch-vm 的 engine/tilemap/shapes.js）；没有就是整格。 */
    shape?: string;
    /** 自己画的碰撞多边形（shape 是 'poly' 时）：[x, y, …]，格内 0–1。 */
    poly?: number[] | null;
    frames?: number;
    duration?: number;
    /** 动画的帧距：下一帧是往后数第几块（不写是 1，连着的）。1×1 的瓦片用；大瓦片按下面两项排。 */
    step?: number;
    /** 动画按二维排（照 Godot）：每行几帧，满了换到下一排；不写是一行放完，1 是竖排。 */
    animColumns?: number;
    /** 动画的帧和帧之间隔几格 [横, 竖]。 */
    animGap?: [number, number] | null;
    /** 'random' 每格错开起始帧（树、火把）；不写是同步（水面要拼成一片）。 */
    phase?: 'random' | null;
    /** 挡光：不写是自动（实心的算墙体、不实心的不挡）。 */
    cast?: 'wall' | 'object' | 'none';
    /** 挡光算物体时有多高（像素）；不写按它的图有多高算。 */
    castHeight?: number;
    span?: [number, number];
    origin?: [number, number];
    props?: Record<string, string | number>;
}

export type TerrainMode = 'edge' | 'corner' | 'blob';

/** 地形（自动拼接），定义在 scratch-vm 的 engine/tilemap/terrain.js。 */
export interface Terrain {
    id: string;
    name: string;
    /** 匹配方式：看四个角、看四条边、看边和角。 */
    mode: TerrainMode;
    /** 老作品的模板左上角那一块的瓦片号；有 tiles 时只给没更新的播放器看。 */
    at: number;
    /** 逐块的连接 {瓦片号: 掩码}；null 是老作品，按 at 和固定排法推（见 terrainTilesOf）。 */
    tiles: Record<string, number> | null;
    outside: 'same' | 'empty';
    /** 也算这种地形的瓦片：旁边的地形不朝它们画边（斜坡接地面）。 */
    joins: number[];
}

export interface TerrainTemplate {
    width: number;
    height: number;
    masks: number[];
    full: number;
    count: number;
}

export const terrainModes = (): Record<TerrainMode, TerrainTemplate> => manager().constructor.terrain.MODES;

/** 一种排法：一片瓦片的相对位置 → 掩码。内置的在 scratch-vm 的 terrain.js（TEMPLATES），作者自己存的在设置里。 */
export interface TerrainLayout {
    id: string;
    /** 作者存的才有；内置的名字在编辑器里按 id 翻译。 */
    name?: string;
    mode: TerrainMode;
    width: number;
    height: number;
    cells: Array<[number, number, number]>;
}

const terrainLib = (): Any => manager().constructor.terrain;

export const builtinTerrainLayouts = (): TerrainLayout[] => terrainLib().TEMPLATES;

/** 这种地形实际用的 {瓦片号: 掩码}：老作品按 at 推出来。 */
export const terrainTilesOf = (tileset: Tileset, terrain: Terrain): Record<string, number> =>
    terrainLib().tilesOfTerrain(terrain, tileset.columns, tileset.count);

/** 把一种排法放在第 at 块（左上角）上，得到 {瓦片号: 掩码}。 */
export const placeTerrainLayout = (tileset: Tileset, layout: TerrainLayout, at: number): Record<string, number> =>
    terrainLib().placeTemplate(layout, at, tileset.columns, tileset.count);

/** 四面都连着的那块（大片填充整片铺它）；一块都没有是 0。 */
export const terrainFullTile = (tileset: Tileset, terrain: Terrain, c = 0, r = 0): number =>
    terrainLib().fullTileOf(tileset, terrain, c, r);

/** 整套模式的掩码收成查表认的样子（角只在两条邻边都连着时才算）。 */
export const reduceBlobMask = (mask: number): number => terrainLib().reduceBlob(mask);

/** 这种地形在图上占的范围（缩略图用）：用到的瓦片的外框。 */
export const terrainBounds = (tileset: Tileset, terrain: Terrain): {col: number; row: number; w: number; h: number} => {
    const columns = Math.max(1, tileset.columns);
    const keys = Object.keys(terrainTilesOf(tileset, terrain)).map(Number);
    if (!keys.length) {
        return {col: (terrain.at - 1) % columns, row: Math.floor((terrain.at - 1) / columns), w: 1, h: 1};
    }
    let c0 = Infinity;
    let r0 = Infinity;
    let c1 = -Infinity;
    let r1 = -Infinity;
    for (const index of keys) {
        const c = (index - 1) % columns;
        const r = Math.floor((index - 1) / columns);
        c0 = Math.min(c0, c);
        r0 = Math.min(r0, r);
        c1 = Math.max(c1, c);
        r1 = Math.max(r1, r);
    }
    return {col: c0, row: r0, w: c1 - c0 + 1, h: r1 - r0 + 1};
};

/** 换匹配方式时把掩码换过去：边对边、角对角（整套的角只在两条邻边都连着时才有）。 */
export const convertTerrainMask = (from: TerrainMode, to: TerrainMode, mask: number): number => {
    if (from === to) {
        return mask;
    }
    // 先都换成整套的八位：上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128
    let blob = mask;
    if (from === 'edge') {
        blob = (mask & 1 ? 1 : 0) | (mask & 2 ? 4 : 0) | (mask & 4 ? 16 : 0) | (mask & 8 ? 64 : 0);
        blob = reduceBlobMask(blob | 2 | 8 | 32 | 128);
    } else if (from === 'corner') {
        // 四角：左上 1、右上 2、左下 4、右下 8。两个角都在的那条边算连着
        const tl = mask & 1;
        const tr = mask & 2;
        const bl = mask & 4;
        const br = mask & 8;
        blob = (tl && tr ? 1 : 0) | (tr && br ? 4 : 0) | (bl && br ? 16 : 0) | (tl && bl ? 64 : 0) |
            (tr ? 2 : 0) | (br ? 8 : 0) | (bl ? 32 : 0) | (tl ? 128 : 0);
        blob = reduceBlobMask(blob);
    }
    if (to === 'blob') {
        return blob;
    }
    if (to === 'edge') {
        return (blob & 1 ? 1 : 0) | (blob & 4 ? 2 : 0) | (blob & 16 ? 4 : 0) | (blob & 64 ? 8 : 0);
    }
    // 到四角：一个角在不在 = 它两边和对角都连着（整套里收过的角位就是这个意思）
    const corners = (blob & 128 ? 1 : 0) | (blob & 2 ? 2 : 0) | (blob & 32 ? 4 : 0) | (blob & 8 ? 8 : 0);
    return corners || 15;
};

/** 地形模板里缺了哪几种邻接（那几格是全透明的，或者伸出了图块集）。 */
export const missingOf = (tileset: Tileset, terrain: Terrain): number[] =>
    manager().constructor.terrain.tableOf(tileset).missing.get(terrain.id) ?? [];

export interface Tileset {
    id: string;
    name: string;
    costumeId: string | null;
    costumeName: string | null;
    tileWidth: number;
    tileHeight: number;
    margin: number;
    spacing: number;
    smooth: boolean;
    tiles: Record<string, TileInfo>;
    terrains: Terrain[];
    /** 解出来的图；没解出来之前是 undefined。 */
    image?: CanvasImageSource & {width: number; height: number};
    /** 图上一个单位几个像素。 */
    resolution?: number;
    columns: number;
    rows: number;
    count: number;
    atlas: Any;
    /** 这一块的标签编成的掩码：第 0 位实心、第 1 位平台、第 i + 2 位是名单里的第 i 枚。 */
    tagsOf(index: number): number;
    shapeOf(index: number): number;
    nameOf(index: number): string;
    /** 动画的每一帧（每帧左上角那一格的瓦片号），第 0 帧是它自己。规则在 scratch-vm 的 engine/tilemap/frames.js。 */
    frameTilesOf(index: number, info?: TileInfo | null): number[];
    /** 照这样的信息（不给就是现在的）这一块最多能有几帧。 */
    frameRoomOf(index: number, info?: TileInfo | null): number;
}

export interface TileLayer {
    id: string;
    name: string;
    visible: boolean;
    opacity: number;
    collide: boolean;
    /** 和角色怎么互相遮挡：整层，或者按行（按脚底的位置穿插）。 */
    sort: 'layer' | 'row';
    /** 开着光照时这一层受多少光：0–100。 */
    receive: number;
    /** 开着光照时这一层的实心瓦片挡不挡光。 */
    cast: boolean;
    locked: boolean;
    /** 这一层是照着别的层按规则生成的：源层和规则集的 id。手画的层是 null。 */
    auto: {source: string; rules: string} | null;
    parallax: [number, number];
    /** 整层乘上的颜色 [r, g, b, a]，各 0–1；没有就是不染。 */
    tint?: number[] | null;
    above: string | null;
    count: number;
    version: number;
    get(c: number, r: number): number;
    data(): TileLayer;
    bounds(): {c0: number; r0: number; c1: number; r1: number} | null;
    forEach(fn: (c: number, r: number, value: number) => void): void;
}

/** 物件：地图上的一个标记。位置是地图坐标（单位，y 向下）；宽高都是 0 就是一个点。 */
export interface MapObject {
    id: string;
    type: string;
    name: string;
    x: number;
    y: number;
    w: number;
    h: number;
    props: Record<string, string | number | boolean>;
    /** 「摆角色」：带着它的标记，运行时在这儿出现这个角色的一个克隆体。 */
    sprite?: string;
}

/** 格子的摆法：正交、等距（菱形）、交错等距、六边形。 */
export type Orientation = 'ortho' | 'iso' | 'stagger' | 'hex';

/** 正交和等距的格子在一个平面上（列行和坐标是线性关系）；另两种的行是错开的。 */
export const isFlat = (map: {orientation: Orientation}): boolean => map.orientation === 'ortho' || map.orientation === 'iso';

export interface Tilemap {
    /** 格子怎么摆：正交，或者等距（菱形）。 */
    orientation: Orientation;
    id: string;
    name: string;
    tileWidth: number;
    tileHeight: number;
    cols: number;
    rows: number;
    tilesets: Array<string | null>;
    layers: TileLayer[];
    markers: MapObject[];
    /** 寻路和「走一格」能不能斜着走。 */
    diagonal?: boolean;
    revision: number;
    getLayer(key: string): TileLayer | null;
    slotOf(tilesetId: string): number;
    originPoint(): [number, number];
}

/** 图案：存下来的印章。 */
export interface Pattern {
    id: string;
    name: string;
    width: number;
    height: number;
    tiles: number[];
    tilesetId: string | null;
}

/**
 * 规则式地形的一条规则（scratch-vm 的 engine/tilemap/rules.js）。cells 是 size × size 个条件：
 * 0 不管、1 有东西、2 空的、3 + 2k 正好是第 k 号瓦片、4 + 2k 不是第 k 号瓦片。
 */
export interface Rule {
    id: string;
    size: number;
    cells: number[];
    /** 铺哪一块；写了几块就按位置随机挑。 */
    out: number[];
    /** 对上以后有百分之几铺。 */
    chance: number;
    flipX: boolean;
    flipY: boolean;
}

export interface Ruleset {
    id: string;
    name: string;
    tilesetId: string | null;
    rules: Rule[];
}

export interface TilemapStore {
    rulesets: Ruleset[];
    patterns: Pattern[];
    /** 逐格染色的调色板：[r, g, b, a] 各 0–1。格子里的染色号 n 指第 n - 1 个。 */
    tints: number[][];
    tilesets: Tileset[];
    maps: Tilemap[];
    /** 自己加的标签（实心、平台是内置的，不在这里）。瓦片上记的是 id。 */
    tags: Array<{id: string; name: string}>;
    getTileset(id: string): Tileset | null;
}

export interface StackRow {
    kind: 'layer' | 'sprite';
    layer: TileLayer | null;
    target: Any | null;
}

/** 格子的位，和 scratch-vm 的 engine/tilemap/tile-layer.js 一致。 */
export const INDEX_MASK = 0xFFFF;
export const SLOT_SHIFT = 16;
export const SLOT_MASK = 0x3F;
export const FLIP_H = 1 << 22;
export const FLIP_V = 1 << 23;
export const TRANSPOSE = 1 << 24;
/** 「实心」是第 0 位，碰撞看它。 */
export const SOLID = 1;

export const makeCell = (index: number, slot = 0, flip = 0): number =>
    (index > 0 ? ((index & INDEX_MASK) | ((slot & SLOT_MASK) << SLOT_SHIFT) | ((flip & 7) << 22)) >>> 0 : 0);

export const indexOfCell = (cell: number): number => cell & INDEX_MASK;
export const slotOfCell = (cell: number): number => (cell >>> SLOT_SHIFT) & SLOT_MASK;
export const flipOfCell = (cell: number): number => (cell >>> 22) & 7;

/** VM 里的管理器。 */
export const manager = (): Any => engine.vm.runtime.tilemaps;

export const targetOf = (targetId: string | null): Any | null =>
    (targetId ? engine.vm.runtime.getTargetById(targetId) ?? null : null);

export const storeOf = (target: Any | null): TilemapStore | null =>
    (target ? manager().storeOf(target) : null);

export const mapOf = (target: Any | null): Tilemap | null =>
    (target ? manager().mapOf(target) : null);

/** 场上带地图的角色。 */
export const mapTargets = (): Any[] =>
    engine.vm.runtime.targets.filter((x: Any) => x.isOriginal && !x.isStage && manager().mapOf(x));

/**
 * VM 里的地图一变（画了格子、加了层、图块集的图解出来了……）就加一，拿它当依赖重画。
 * 角色列表变了也算：层列表里列着别的角色。
 */
export const useTilemapRevision = (): number => {
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        const runtime = engine.vm.runtime;
        let queued = false;
        const bump = (): void => {
            // 画一笔会连着来几十次，合成一帧一次
            if (queued) {
                return;
            }
            queued = true;
            requestAnimationFrame(() => {
                queued = false;
                setRevision(n => n + 1);
            });
        };
        runtime.on('TILEMAP_CHANGED', bump);
        engine.vm.on('targetsUpdate', bump);
        return () => {
            runtime.off('TILEMAP_CHANGED', bump);
            engine.vm.off('targetsUpdate', bump);
        };
    }, []);
    return revision;
};

/* ---- 新建地图角色 ------------------------------------------------------------- */

const SAMPLE_BASE = assetUrl('tilemap/');

/**
 * 示例瓦片集里每一块的名字、碰撞、标签、大小、动画，和几种地形。和那张图一起由
 * gandi-engine 的 tools/tilemap/*.mjs 生成（写法见同目录的 spec.mjs），别手改。
 */
interface SampleSpec {
    tile: number;
    /** 瓦片的一格比宽高时（等距示例：立起来的东西要地方）。 */
    tileHeight?: number;
    /** 地图不是「方格、格子和瓦片一样大、铺满舞台」时写在这里。 */
    map?: {orientation: Orientation; tileWidth: number; tileHeight: number; cols: number; rows: number};
    /** 引擎先给的三枚标签之外，这套示例另加的标签名。 */
    tags?: string[];
    /** 和作品里的瓦片信息一样，只是标签写的是名字（id 要建进作品里才有）。 */
    tiles: Record<string, Omit<TileInfo, 'tags'> & {tags?: string[]}>;
    terrains: Array<{name: string; mode: TerrainMode; at: number; outside?: 'same' | 'empty'; joins?: number[]}>;
}

/** 四套示例：俯视的农场、横版的关卡、等距的小院、六边形的大地图。 */
const SAMPLES: Record<'sample' | 'platform' | 'iso' | 'hex', {spec: SampleSpec; file: string}> = {
    hex: {spec: hexSpec as unknown as SampleSpec, file: 'sample-hex.png'},
    sample: {spec: sampleSpec as unknown as SampleSpec, file: 'sample-farm.png'},
    platform: {spec: platformSpec as unknown as SampleSpec, file: 'sample-platform.png'},
    iso: {spec: isoSpec as unknown as SampleSpec, file: 'sample-iso.png'}
};

/** 示例图块里出现的名字：登记成界面文案，新建时按当时的语言落进作品。 */
const SAMPLE_NAMES = [
    mark('泥土'), mark('水'), mark('石板路'), mark('篱笆'), mark('树篱'), mark('草地'), mark('花草地'), mark('石头'),
    mark('树桩'), mark('杂草'), mark('篝火'), mark('橡树'), mark('松树'), mark('灌木'), mark('大石头'), mark('信箱'),
    mark('地面'), mark('土'), mark('木平台'), mark('砖墙'), mark('砖'), mark('右上坡'), mark('左上坡'), mark('右缓坡 1'),
    mark('右缓坡 2'), mark('左缓坡 2'), mark('左缓坡 1'), mark('尖刺'), mark('箱子'), mark('金币'), mark('草丛'), mark('旗子'),
    mark('云'), mark('天空'), mark('花地'), mark('石板'), mark('沙地'), mark('木板'), mark('深草'), mark('石块'), mark('石墙'),
    mark('木箱'), mark('圆树'), mark('浅滩'), mark('雪地'), mark('石地'), mark('树林'), mark('松林'), mark('山'), mark('丘陵'),
    mark('村庄'), mark('麦田'), mark('沼泽')
];
void SAMPLE_NAMES;

/** 新建地图角色时引擎先给的三枚标签（引擎里写的是中文）。 */
const DEFAULT_TAGS = [mark('梯子'), mark('水'), mark('危险')];
/** 示例另加的标签名。 */
void [mark('金币')];

const pngBytes = (canvas: HTMLCanvasElement): Promise<Uint8Array> => new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
        if (!blob) {
            reject(new Error('toBlob'));
            return;
        }
        blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject);
    }, 'image/png');
});

/** 一张全透明的图：给「画一套新图块」当画布。 */
const blankSheet = async (tile: number, columns: number, rows: number): Promise<Uint8Array> => {
    const canvas = document.createElement('canvas');
    // 位图造型一个单位是两个像素
    canvas.width = tile * columns * 2;
    canvas.height = tile * rows * 2;
    return pngBytes(canvas);
};

/**
 * 新建一个空的地图角色，带着给定的几张造型（图块集的图）。地图和图块集由调用方接着建。
 * @param costumes 造型（storeAsset / parseCostumeFile 的结果）和各自的名字，至少一张。
 * @param spriteName 角色叫什么，重名会自动加序号；不给就叫「地图」。
 * @returns 新角色。
 */
export const addMapSprite = async (costumes: Array<{costume: Any; name: string}>, spriteName?: string): Promise<Any> => {
    const storage = engine.storage;
    const first = costumes[0];
    const spec: SpriteCostumeSpec = {
        name: first.name,
        dataFormat: first.costume.dataFormat,
        assetId: first.costume.assetId,
        md5ext: first.costume.md5,
        rotationCenterX: first.costume.rotationCenterX ?? 0,
        rotationCenterY: first.costume.rotationCenterY ?? 0,
        bitmapResolution: first.costume.bitmapResolution ?? 1
    };
    // 角色是按一段 JSON 装进去的，里面只有资源的 id；字节得先放进 storage 的内置缓存，VM 才取得到
    const stored = first.costume.asset;
    storage.builtinHelper._store(stored.assetType, stored.dataFormat, stored.data, stored.assetId);
    const name = freeSpriteName(spriteName || t('地图'));
    await engine.vm.addSprite(JSON.stringify(spriteTemplate(name, spec)), false, {defaultFolders: true});
    const target = engine.vm.runtime.getSpriteTargetByName(name);
    if (!target) {
        throw new Error(t('无法创建地图角色'));
    }
    for (const extra of costumes.slice(1)) {
        await engine.vm.addCostume(extra.costume.md5, {...extra.costume, name: extra.name}, target.id);
    }
    // 地图垫在所有角色下面：先有角色、后加地图时，角色不该被地图盖住
    target.goToBack();
    return target;
};

export type NewMapSource =
    | {kind: 'blank'}
    | {kind: 'sample'}
    | {kind: 'platform'}
    | {kind: 'iso'}
    | {kind: 'hex'}
    | {kind: 'file'; file: File};

export interface NewMapOptions {
    source: NewMapSource;
    tileSize: number;
    /** 格子怎么摆；不给是方格。示例自带摆法，不看这一项。 */
    orientation?: Orientation;
    /** 上传的图怎么切（「切成瓦片」那一步定的）；不给就按 tileSize 切成方的。 */
    slice?: Slice;
}

/** 换一种摆法时，格子的高按那种摆法常见的比例来：等距、交错是半高的菱形，六边形比宽略高。 */
export const tileHeightFor = (orientation: Orientation, tileWidth: number, tilesetHeight: number): number => {
    if (orientation === 'iso' || orientation === 'stagger') {
        return tileWidth / 2;
    }
    if (orientation === 'hex') {
        return Math.max(tileWidth, Math.min(tilesetHeight, Math.round(tileWidth * 1.25)));
    }
    return tileWidth;
};

/**
 * 示例建出来不是一张白纸：地面铺好，上面摆一小块样子，照着改就行。
 * 每一步是「在第几层、用哪种地形 / 哪块瓦片、画哪一片」，名字是示例瓦片集里的原名（建的时候再翻）。
 */
type SceneStep =
    | {layer: 0 | 1; fill: string}
    | {layer: 0 | 1; terrain: string; rect: [number, number, number, number]}
    | {layer: 0 | 1; tile: string; at: Array<[number, number]>};

const SCENES: Partial<Record<'sample' | 'platform' | 'iso' | 'hex', SceneStep[]>> = {
    sample: [
        {layer: 0, fill: mark('草地')},
        {layer: 0, terrain: mark('水'), rect: [20, 5, 25, 9]},
        {layer: 0, terrain: mark('泥土'), rect: [4, 15, 11, 19]},
        {layer: 0, terrain: mark('石板路'), rect: [0, 12, 16, 12]},
        {layer: 0, terrain: mark('石板路'), rect: [16, 12, 16, 22]},
        {layer: 1, terrain: mark('篱笆'), rect: [3, 3, 10, 3]},
        {layer: 1, terrain: mark('篱笆'), rect: [3, 3, 3, 8]},
        {layer: 1, terrain: mark('篱笆'), rect: [10, 3, 10, 8]},
        {layer: 1, tile: mark('橡树'), at: [[14, 7], [26, 15], [7, 18]]},
        {layer: 1, tile: mark('松树'), at: [[18, 4], [27, 3]]},
        {layer: 1, tile: mark('灌木'), at: [[5, 6]]},
        {layer: 1, tile: mark('篝火'), at: [[22, 13]]},
        {layer: 1, tile: mark('信箱'), at: [[9, 11]]}
    ],
    platform: [
        {layer: 0, terrain: mark('地面'), rect: [0, 19, 29, 22]},
        {layer: 0, terrain: mark('地面'), rect: [12, 16, 17, 18]},
        {layer: 0, terrain: mark('木平台'), rect: [4, 14, 8, 14]},
        {layer: 0, terrain: mark('木平台'), rect: [20, 12, 25, 12]},
        {layer: 1, tile: mark('金币'), at: [[5, 12], [6, 12], [7, 12], [22, 10], [23, 10]]},
        {layer: 1, tile: mark('箱子'), at: [[14, 15]]},
        {layer: 1, tile: mark('尖刺'), at: [[9, 18], [10, 18]]},
        {layer: 1, tile: mark('旗子'), at: [[27, 18]]}
    ],
    iso: [{layer: 0, fill: mark('草地')}],
    hex: [{layer: 0, fill: mark('草地')}]
};

/** 等一套瓦片集的图解出来（最多等几秒；等不到就算了，调用方照样往下走）。 */
export const tilesetReady = (tileset: Tileset, ms = 4000): Promise<void> => new Promise(resolve => {
    const start = Date.now();
    const check = (): void => {
        if (tileset.count > 0 || Date.now() - start > ms) {
            resolve();
        } else {
            window.setTimeout(check, 30);
        }
    };
    check();
});

/** 把示例的那一小块画上去。瓦片、地形按名字找，找不到的那一步跳过。 */
const paintScene = (target: Any, tileset: Tileset, map: Tilemap, steps: SceneStep[]): void => {
    const tm = manager();
    const slot = map.slotOf(tileset.id);
    if (slot < 0) {
        return;
    }
    const tileNamed = (name: string): number => {
        const shown = t(name);
        for (const key of Object.keys(tileset.tiles)) {
            if (tileset.tiles[key].name === shown) {
                return Number(key);
            }
        }
        return 0;
    };
    for (const step of steps) {
        const layer = map.layers[step.layer];
        if (!layer) {
            continue;
        }
        if ('fill' in step) {
            const index = tileNamed(step.fill);
            if (index) {
                const cells: Array<[number, number, number]> = [];
                for (let r = 0; r < map.rows; r++) {
                    for (let c = 0; c < map.cols; c++) {
                        cells.push([c, r, makeCell(index, slot)]);
                    }
                }
                tm.paint(target, layer, cells);
            }
        } else if ('terrain' in step) {
            const terrain = tileset.terrains.find(item => item.name === t(step.terrain));
            if (terrain) {
                const [c0, r0, c1, r1] = step.rect;
                const points: Array<[number, number]> = [];
                // 四角地形按角刷：一片格子要整块都是它，角要多刷一圈
                const extra = terrain.mode === 'corner' ? 1 : 0;
                for (let r = r0; r <= r1 + extra; r++) {
                    for (let c = c0; c <= c1 + extra; c++) {
                        points.push([c, r]);
                    }
                }
                tm.paint(target, layer, tm.terrainEdits(target, map, layer, tileset, terrain, points, true, terrain.mode === 'corner'));
            }
        } else {
            const index = tileNamed(step.tile);
            if (index) {
                tm.paint(target, layer, step.at.map(([c, r]) => [c, r, makeCell(index, slot)] as [number, number, number]));
            }
        }
    }
    tm.refreshSprite(target.sprite);
};

/**
 * 新建一个地图角色：一张图块造型、一套图块集、一张铺满舞台的空地图。
 *
 * 地图角色显示的是地图不是造型，所以不往已有的角色上加 —— 那会让那个角色的造型凭空消失。
 * @returns 新角色的 id。
 */
export const createMapSprite = async (options: NewMapOptions): Promise<string> => {
    const {source} = options;
    // 示例图块是按 16 一格画的
    const sample = source.kind === 'sample' || source.kind === 'platform' || source.kind === 'iso' || source.kind === 'hex' ?
        SAMPLES[source.kind] : null;
    const slice = source.kind === 'file' ? options.slice : undefined;
    const tile = sample ? sample.spec.tile : (slice?.tileWidth ?? Math.max(1, Math.round(options.tileSize)));
    const storage = engine.storage;
    let costume: Any;
    const tiles: Record<string, TileInfo> = {};
    let terrains: SampleSpec['terrains'] = [];
    if (source.kind === 'file') {
        costume = await parseCostumeFile(source.file);
    } else {
        let bytes: Uint8Array;
        if (sample) {
            const response = await fetch(SAMPLE_BASE + sample.file);
            if (!response.ok) {
                throw new Error(t('无法获取示例图块'));
            }
            bytes = new Uint8Array(await response.arrayBuffer());
            // 瓦片的名字按新建时的语言定下来，之后就是作品里的数据了。碰撞和标签等角色建出来再填（见下面）
            for (const key of Object.keys(sample.spec.tiles)) {
                const {tags: _tags, collide: _collide, ...info} = sample.spec.tiles[key];
                tiles[key] = info.name ? {...info, name: t(info.name)} : info;
            }
            terrains = sample.spec.terrains.map(terrain => ({...terrain, name: t(terrain.name)}));
        } else {
            bytes = await blankSheet(tile, 8, 8);
        }
        costume = storeAsset(storage.AssetType.ImageBitmap, 'png', bytes);
        // 示例图是一个像素一个单位；空白图按位图造型的惯例两个像素一个单位
        costume.bitmapResolution = sample ? 1 : 2;
        costume.rotationCenterX = 0;
        costume.rotationCenterY = 0;
    }
    const costumeName = source.kind === 'file' ? costume.name : t('瓦片');
    const target = await addMapSprite([{costume, name: costumeName}]);
    const tm = manager();
    // 标签名单先备好：引擎给的三枚按当时的语言改名，示例另带的接在后面
    const store: TilemapStore = tm.ensureStore(target);
    const tagAt = new Map<string, number>();
    for (const name of [...DEFAULT_TAGS, ...(sample?.spec.tags ?? [])]) {
        tagAt.set(name, ensureTag(target, store, name));
    }
    // 示例瓦片的碰撞和标签：说明文件里标签写的是名字，这里对到这只角色的名单上
    for (const key of Object.keys(sample?.spec.tiles ?? {})) {
        const info = sample?.spec.tiles[key];
        let bits = info?.collide === 'solid' ? SOLID : (info?.collide === 'platform' ? PLATFORM : 0);
        for (const name of info?.tags ?? []) {
            const at = tagAt.get(name) ?? -1;
            if (at >= 0) {
                bits |= 1 << (at + TAG_BASE);
            }
        }
        if (bits) {
            tiles[key] = {...tiles[key], ...bitsPatch(store, bits)} as TileInfo;
        }
    }
    const tileset: Tileset = tm.addTileset(target, {
        name: costumeName, costumeName: target.sprite.costumes[0].name, tileWidth: tile,
        tileHeight: sample?.spec.tileHeight ?? slice?.tileHeight ?? tile,
        spacing: slice?.spacing ?? 0, margin: slice?.margin ?? 0, tiles, terrains
    });
    // 新地图自带两层：地面铺在下面，树、篱笆这类摆设画在上面一层，不会把地面抠出洞
    const layers = [t('地面'), t('摆设')];
    const shape = sample?.spec.map;
    let map: Tilemap;
    if (shape) {
        map = tm.addMap(target, {name: t('地图 1'), ...shape, layers});
    } else {
        const orientation: Orientation = sample ? 'ortho' : (options.orientation ?? 'ortho');
        const tileHeight = tileHeightFor(orientation, tile, slice?.tileHeight ?? tile);
        const cols = Math.ceil(engine.stageWidth / tile);
        // 等距的地图是个菱形，行错开的两种一行只占半格高：行数按格子的高算，铺满舞台
        const rows = orientation === 'ortho' ? Math.ceil(engine.stageHeight / tileHeight) :
            orientation === 'iso' ? cols : Math.ceil(engine.stageHeight / (orientation === 'hex' ? tileHeight * 0.75 : tileHeight / 2));
        map = tm.addMap(target, {name: t('地图 1'), orientation, tileWidth: tile, tileHeight, cols, rows, layers});
    }
    if (source.kind !== 'file' && source.kind !== 'blank') {
        // 地形要等瓦片集的图解出来才拼得了（哪块是哪种边角是照着图排的）
        tm.refreshSprite(target.sprite);
        await tilesetReady(tileset);
        paintScene(target, tileset, map, SCENES[source.kind] ?? []);
    }
    // 地图垫在所有角色下面：先有角色、后加地图时，角色不该被地图盖住
    target.goToBack();
    engine.vm.setEditingTarget(target.id);
    return target.id;
};

/* ---- 标签、标记：读写都走这里 ------------------------------------------------------ */

/*
 * VM 里这几样的写法（scratch-vm 的 engine/tilemap/tilemap.js）：
 *   标签名单  store.tags = [{id, name}]，只有自己加的；实心、平台是内置的两位
 *   瓦片      tile.collide = 'solid' / 'platform'，tile.tags = [标签 id]
 *   掩码      tileset.tagsOf(n)：第 0 位实心、第 1 位平台、第 i + 2 位是名单里的第 i 枚（读的时候现编的）
 * 界面上「刷标签」「碰撞三选一」按掩码想最顺手，所以这里给掩码 ↔ 存档写法的两个函数。
 * 掩码只在当下有效（删一枚标签，后面的位就变了）：只拿来算，不要记下来。
 */

/** 内置的两枚标签占第 0、1 位：实心、平台。自己加的从第 2 位起。 */
export const TAG_BASE = 2;
/** 「平台」是第 1 位：只挡从上面落下来的。 */
export const PLATFORM = 2;
/** 自己加的标签最多几枚。 */
export const MAX_TAGS = 30;

/** 自己加的标签的名字（不含实心、平台），下标 i 对应瓦片掩码的第 i + 2 位。 */
export const tagNames = (store: TilemapStore): string[] => (store.tags ?? []).map(tag => tag.name);

/** 第 i 枚标签的 id（管理器按它认标签）；没有这一枚是空串。 */
const tagId = (store: TilemapStore, index: number): string => (store.tags ?? [])[index]?.id ?? '';

/** 一块瓦片的标签掩码（第 0 位实心、第 1 位平台、其余是自己加的）。 */
export const tileBits = (tileset: Tileset, index: number): number => tileset.tagsOf(index) >>> 0;

/** 把一块瓦片的掩码改成 `bits`，要传给 `setTile` 的那一截（碰撞和标签两项）。 */
export const bitsPatch = (store: TilemapStore, bits: number): {collide: 'solid' | 'platform' | null; tags: string[]} => {
    bits >>>= 0;
    const ids: string[] = [];
    (store.tags ?? []).forEach((tag, i) => {
        if ((bits & (1 << (i + TAG_BASE))) !== 0) {
            ids.push(tag.id);
        }
    });
    return {collide: bits & SOLID ? 'solid' : (bits & PLATFORM ? 'platform' : null), tags: ids};
};

/** 加一枚标签。返回它在 `tagNames` 里的下标，加不上（重名、满了、名字不能用）是 -1。 */
export const addTag = (target: Any, store: TilemapStore, name: string): number => {
    const made = manager().addTag(target, name);
    return made ? (store.tags ?? []).findIndex(tag => tag.id === made.id) : -1;
};

/**
 * 要一枚叫这个名字的标签（`name` 是中文原文，落进作品的是当时语言的名字）：有就用，
 * 引擎先给的那几枚还是中文原文就改成当时的语言，都没有就加。返回它的下标，加不上是 -1。
 */
const ensureTag = (target: Any, store: TilemapStore, name: string): number => {
    const shown = t(name);
    const names = tagNames(store);
    let at = names.indexOf(shown);
    if (at < 0 && shown !== name) {
        at = names.indexOf(name);
        if (at >= 0) {
            renameTag(target, store, at, shown);
        }
    }
    return at >= 0 ? at : addTag(target, store, shown);
};

/** 给第 i 枚标签改名。瓦片上记的是标签的 id，不用动；积木下拉里记的是名字，用旧名字的积木要作者自己改。 */
export const renameTag = (target: Any, store: TilemapStore, index: number, name: string): boolean =>
    Boolean(manager().renameTag(target, tagId(store, index), name));

/** 这个角色的瓦片集里有几块瓦片带着第 i 枚标签。 */
export const tagUsage = (target: Any, store: TilemapStore, index: number): number =>
    manager().tagUsage(target, tagId(store, index)) || 0;

/**
 * 删第 i 枚标签（带着它的瓦片上也拿掉）。
 * @returns 原样放回去的办法（撤销用）；没有这一枚是 null。
 */
export const removeTag = (target: Any, store: TilemapStore, index: number): (() => void) | null => {
    const tm = manager();
    const record = tm.removeTag(target, tagId(store, index));
    return record ? () => { tm.restoreTag(target, record); } : null;
};

/** 一块瓦片的寻路代价，缺省 1。 */
export const costOf = (info: TileInfo | undefined): number => {
    const cost = Number(info?.cost);
    return cost > 0 ? cost : 1;
};

/** 这张地图上的标记。 */
export const markersOf = (map: Tilemap): MapObject[] => map.markers ?? [];

export const addMarker = (target: Any, map: Tilemap, options: Partial<MapObject>, index?: number): MapObject =>
    manager().addMarker(target, map, options, index);

export const updateMarker = (target: Any, map: Tilemap, marker: MapObject, patch: Partial<MapObject>): void => {
    manager().updateMarker(target, map, marker, patch);
};

export const removeMarker = (target: Any, map: Tilemap, marker: MapObject): void => {
    manager().removeMarker(target, map, marker);
};

/**
 * 标记能不能直接带一个角色（「摆角色」）：要 VM 在运行时照着 `sprite` 出克隆体才有意义。
 * VM 做完那一段会在管理器类上挂 `MARKER_SPRITES`；没挂时界面上不露这个入口。
 */
export const canPlaceSprites = (): boolean => Boolean((manager().constructor as Any).MARKER_SPRITES);

/** 一套瓦片集有几格在用。 */
export const tilesetUsage = (target: Any, tileset: Tileset): number => manager().tilesetUsage(target, tileset) || 0;

/* ---- 给已有的地图角色加一套瓦片集 ---------------------------------------------- */

/** 切法：一格多大、格子之间和四周留多少空（单位，不是图的像素）。 */
export interface Slice {
    tileWidth: number;
    tileHeight: number;
    spacing: number;
    margin: number;
}

/** 用这个角色已有的一张造型当瓦片集。 */
export const addTilesetFromCostume = (target: Any, costumeName: string, slice: Slice, name?: string): Tileset =>
    manager().addTileset(target, {name: name || costumeName, costumeName, ...slice});

/** 把一张造型加到地图角色上，返回它最后叫什么（重名会被 VM 改名）。 */
const addSheetCostume = async (target: Any, costume: Any, name: string): Promise<string> => {
    const before = new Set<string>(target.sprite.costumes.map((c: Any) => c.name));
    const shown = target.currentCostume;
    await engine.vm.addCostume(costume.md5, {...costume, name}, target.id);
    // 地图角色显示的是地图不是造型：加造型不该让「当前造型」跑掉
    target.setCostume(shown);
    const made = target.sprite.costumes.find((c: Any) => !before.has(c.name));
    return made ? made.name : name;
};

/** 从一张图片文件加一套瓦片集（图先变成这个角色的一张造型）。 */
export const addTilesetFromFile = async (target: Any, file: File, slice: Slice): Promise<Tileset> => {
    const costume: Any = await parseCostumeFile(file);
    const costumeName = await addSheetCostume(target, costume, costume.name || t('瓦片'));
    return addTilesetFromCostume(target, costumeName, slice);
};

/** 加一套空白的瓦片集（一张 8 × 8 格的透明图，去画板里画）。 */
export const addBlankTileset = async (target: Any, tile: number): Promise<Tileset> => {
    const bytes = await blankSheet(tile, 8, 8);
    const costume: Any = storeAsset(engine.storage.AssetType.ImageBitmap, 'png', bytes);
    costume.bitmapResolution = 2;
    costume.rotationCenterX = 0;
    costume.rotationCenterY = 0;
    const costumeName = await addSheetCostume(target, costume, t('瓦片'));
    return addTilesetFromCostume(target, costumeName, {tileWidth: tile, tileHeight: tile, spacing: 0, margin: 0});
};

/** 给一套瓦片集换一张图：新图加成这个角色的一张造型，瓦片集改指向它（旧造型留着，不替作者删）。 */
export const replaceTilesetImage = async (target: Any, tileset: Tileset, file: File): Promise<void> => {
    const costume: Any = await parseCostumeFile(file);
    const costumeName = await addSheetCostume(target, costume, costume.name || tileset.name);
    manager().updateTileset(target, tileset, {costumeId: null, costumeName});
};
