import {engine} from '@/vm/engine';
import {storeAsset} from '@/vm/upload';
import {t} from '@/i18n';
import {addMapSprite, manager, type TileInfo} from './api';

/**
 * 导入 RPG Maker 的自动图块：A1（会动的水面）、A2（地面）、A3（建筑）、A4（墙）。
 *
 * RPG Maker 把一种地面的所有边角压在几格里，画的时候把每格切成四个小块现拼。这边的地形要的是
 * 拼好的整块，所以导入时把每种地面展开成一套模板，顺手建好地形。展开以后就是普通的图块，
 * 能在造型编辑器里接着改。
 *
 * 两种压法：
 *   2×3 格（A2、A1 的每一帧、A4 的墙顶）—— 上面一行两格，左边是预览用的单块，右边四个小块是
 *     四个内角；下面两行四格是一整片带外边的地面。展开成 47 块的「整套」模板（7×7）。
 *   2×2 格（A3、A4 的墙面）—— 只有外边，没有内角。展开成 16 块的「四边」模板（4×4）。
 *
 * 四种图怎么摆（单位是格）：
 *   A1  16×12。四行，每行左右各一组：6×3 是一种水面的三帧（横着排），旁边 2×3 是瀑布，
 *       只有左上那两组旁边的是不动的装饰地面。水面展开成三套并排的模板，动画的帧距是 7。
 *       瀑布是只管左右的另一种拼法，不导入。
 *   A2  每种地面一个 2×3。
 *   A3  16×8，每种一个 2×2。
 *   A4  16×15，三段，每段上面一排 2×3 的墙顶、下面一排 2×2 的墙面。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type AutotileKind = 'A1' | 'A2' | 'A3' | 'A4';

/** 和 VM 里 terrain.js 的整套模板同一张表。位：上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128。 */
const BLOB_MASKS = [
    0, 4, 92, 124, 116, 80, -1,
    16, 20, 87, 223, 241, 21, 64,
    29, 117, 85, 71, 221, 125, 112,
    31, 253, 113, 28, 127, 247, 209,
    23, 199, 213, 95, 255, 245, 81,
    5, 84, 93, 119, 215, 193, 17,
    -1, 1, 7, 197, 69, 68, 65
];

/** 和 terrain.js 的四边模板同一张表。位：上 1、右 2、下 4、左 8。 */
const EDGE_MASKS: number[] = [];
for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
        EDGE_MASKS.push(
            (y === 2 || y === 3 ? 1 : 0) | (x === 1 || x === 2 ? 2 : 0) |
            (y === 1 || y === 2 ? 4 : 0) | (x === 2 || x === 3 ? 8 : 0));
    }
}

/** 展开后的图一行最多几格：一种会动的水面（三套 7 格）加一种不动的，或者四种地面，或者七种墙面。 */
const SHEET_COLUMNS = 28;
/** 水面一帧多少毫秒。 */
const WATER_MS = 320;

/**
 * 2×3 的压法：输出瓦片的一个角（qx、qy 是 0 或 1）该取哪个小块。
 * @param v 竖直方向那一侧连不连。
 * @param h 水平方向那一侧连不连。
 * @param d 斜对角连不连。
 * @returns [小块列, 小块行]。
 */
const miniFor = (qx: number, qy: number, v: boolean, h: boolean, d: boolean): [number, number] => {
    if (!v && !h) {
        return [qx ? 3 : 0, qy ? 5 : 2];
    }
    if (!v) {
        return [qx ? 1 : 2, qy ? 5 : 2];
    }
    if (!h) {
        return [qx ? 3 : 0, qy ? 3 : 4];
    }
    if (!d) {
        return [2 + qx, qy];
    }
    return [qx ? 1 : 2, qy ? 3 : 4];
};

/** 2×2 的压法：四列小块是「左边、中间两列、右边」，行也一样。 */
const wallMini = (q: number, joined: boolean): number => (q === 0 ? (joined ? 2 : 0) : (joined ? 1 : 3));

const SIZES = [48, 32, 24, 16];

/**
 * 从图的尺寸猜一格多大（A2 以及不是整张的图）。图里没写，只能猜：整张标准的（16×12 格）优先，
 * 其次是摆得下整数个 2×3 的最大的常见格子，最后当它是单独一种地面。
 */
const tileSizeOf = (w: number, h: number): number => {
    if (w % 16 === 0 && h === (w / 16) * 12 && SIZES.includes(w / 16)) {
        return w / 16;
    }
    for (const size of SIZES) {
        if (w % (size * 2) === 0 && h % (size * 3) === 0) {
            return size;
        }
    }
    if (w % 4 === 0 && h === (w / 2) * 3) {
        return w / 2;
    }
    return 0;
};

const decode = (file: File): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
    };
    image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(t('无法读取 {f}', {f: file.name})));
    };
    image.src = url;
});

/** 一种地面在原图上的样子。 */
interface Piece {
    mode: 'blob' | 'edge';
    /** 每一帧那一组的左上角，单位是格。不动的只有一帧。 */
    frames: Array<[number, number]>;
}

/** 展开后的一种地面。 */
export interface Expanded {
    mode: 'blob' | 'edge';
    /** 模板左上角在展开后的图上第几列第几行。 */
    col: number;
    row: number;
    frames: number;
}

const blank = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): boolean => {
    const data = c.getImageData(x, y, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] !== 0) {
            return false;
        }
    }
    return true;
};

/** 一块地方的平均颜色（算上透明度）。 */
const average = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): number[] => {
    const data = c.getImageData(x, y, w, h).data;
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
        for (let k = 0; k < 4; k++) {
            sum[k] += data[i + k];
        }
    }
    return sum.map(v => v / (data.length / 4));
};

/**
 * 16×12 格的图是 A1 还是 A2：尺寸一样，看内容。A1 左上那 6×3 是同一种水面的三帧，三组的颜色
 * 几乎一样；A2 那里是三种不同的地面。
 */
const looksAnimated = (c: CanvasRenderingContext2D, tile: number): boolean => {
    for (const x0 of [0, 8]) {
        const cores = [0, 2, 4].map(dx => average(c, (x0 + dx) * tile, tile, tile * 2, tile * 2));
        if (cores[0][3] < 8) {
            continue;
        }
        const far = Math.max(...[1, 2].map(i => Math.max(...cores[i].map((v, k) => Math.abs(v - cores[0][k])))));
        return far < 10;
    }
    return false;
};

/**
 * 这张图是哪一种。文件名里带 A1–A4 的听文件名（RPG Maker 自己的图都这么起名）；不然看尺寸，
 * 16×12 的再看内容。
 */
export const kindOf = (name: string, c: CanvasRenderingContext2D, w: number, h: number): AutotileKind => {
    const named = /(?:^|[^a-z0-9])A([1-4])(?:[^0-9]|$)/i.exec(name);
    if (named) {
        return `A${named[1]}` as AutotileKind;
    }
    if (w % 16 === 0) {
        const unit = w / 16;
        if (h === unit * 8) {
            return 'A3';
        }
        if (h === unit * 15) {
            return 'A4';
        }
        if (h === unit * 12 && looksAnimated(c, unit)) {
            return 'A1';
        }
    }
    return 'A2';
};

/**
 * 把一张自动图块展开成模板。
 * @param name 文件名（认种类用）。
 * @param kind 指定是哪一种；不给就自己认。
 * @returns 展开后的图、一格多大（像素）、一行几格、每种地面、没导入的瀑布有几组。
 */
export const expandAutotiles = (image: CanvasImageSource, w: number, h: number, name = '', kind?: AutotileKind): {
    canvas: HTMLCanvasElement; tile: number; columns: number; kind: AutotileKind; pieces: Expanded[]; skipped: number;
} => {
    const source = document.createElement('canvas');
    source.width = w;
    source.height = h;
    const sc = source.getContext('2d', {willReadFrequently: true}) as CanvasRenderingContext2D;
    sc.drawImage(image, 0, 0);
    const what = kind ?? kindOf(name, sc, w, h);
    let tile = 0;
    if (what === 'A2') {
        tile = tileSizeOf(w, h);
        if (!tile || tile % 2 !== 0) {
            throw new Error(t('此图片不是 RPG Maker 自动图块：每种地面占 2×3 格（标准 A2 为 16×12 格）'));
        }
    } else {
        const rows = what === 'A1' ? 12 : what === 'A3' ? 8 : 15;
        tile = w / 16;
        if (w % 32 !== 0 || h !== tile * rows) {
            throw new Error(t('图片尺寸不正确：{k} 应为 16×{rows} 格', {k: what, rows}));
        }
    }
    const half = tile / 2;

    // 原图上有哪几种地面
    const found: Piece[] = [];
    let skipped = 0;
    const add = (mode: 'blob' | 'edge', frames: Array<[number, number]>): void => {
        const [x, y] = frames[0];
        if (!blank(sc, x * tile, y * tile, tile * 2, tile * (mode === 'blob' ? 3 : 2))) {
            found.push({mode, frames});
        }
    };
    if (what === 'A1') {
        for (let band = 0; band < 4; band++) {
            for (const x0 of [0, 8]) {
                const y = band * 3;
                add('blob', [[x0, y], [x0 + 2, y], [x0 + 4, y]]);
                if (x0 === 0 && band < 2) {
                    add('blob', [[6, y]]);
                } else if (!blank(sc, (x0 + 6) * tile, y * tile, tile * 2, tile * 3)) {
                    skipped++;
                }
            }
        }
    } else if (what === 'A2') {
        for (let by = 0; by < h / (tile * 3); by++) {
            for (let bx = 0; bx < w / (tile * 2); bx++) {
                add('blob', [[bx * 2, by * 3]]);
            }
        }
    } else if (what === 'A3') {
        for (let by = 0; by < 4; by++) {
            for (let bx = 0; bx < 8; bx++) {
                add('edge', [[bx * 2, by * 2]]);
            }
        }
    } else {
        for (let band = 0; band < 3; band++) {
            for (let bx = 0; bx < 8; bx++) {
                add('blob', [[bx * 2, band * 5]]);
            }
            for (let bx = 0; bx < 8; bx++) {
                add('edge', [[bx * 2, (band * 5) + 3]]);
            }
        }
    }
    if (found.length === 0) {
        throw new Error(skipped ? t('此图片只含瀑布，无法导入瀑布') : t('此图片为空'));
    }

    // 摆到新图上：一排一排放，放不下换一排
    const pieces: Expanded[] = [];
    let x = 0;
    let y = 0;
    let shelf = 0;
    let widest = 0;
    for (const piece of found) {
        const side = piece.mode === 'blob' ? 7 : 4;
        const wide = side * piece.frames.length;
        if (x + wide > SHEET_COLUMNS) {
            x = 0;
            y += shelf;
            shelf = 0;
        }
        pieces.push({mode: piece.mode, col: x, row: y, frames: piece.frames.length});
        x += wide;
        shelf = Math.max(shelf, side);
        widest = Math.max(widest, x);
    }
    const canvas = document.createElement('canvas');
    canvas.width = widest * tile;
    canvas.height = (y + shelf) * tile;
    const c = canvas.getContext('2d') as CanvasRenderingContext2D;
    c.imageSmoothingEnabled = false;
    found.forEach((piece, n) => {
        const side = piece.mode === 'blob' ? 7 : 4;
        const masks = piece.mode === 'blob' ? BLOB_MASKS : EDGE_MASKS;
        piece.frames.forEach(([fx, fy], frame) => {
            const sx0 = fx * tile;
            const sy0 = fy * tile;
            masks.forEach((mask, i) => {
                if (mask < 0) {
                    return;
                }
                const dx = (pieces[n].col + (frame * side) + (i % side)) * tile;
                const dy = (pieces[n].row + Math.floor(i / side)) * tile;
                for (let qy = 0; qy < 2; qy++) {
                    for (let qx = 0; qx < 2; qx++) {
                        let mx = 0;
                        let my = 0;
                        if (piece.mode === 'blob') {
                            const v = (mask & (qy ? 16 : 1)) !== 0;
                            const hh = (mask & (qx ? 4 : 64)) !== 0;
                            const d = (mask & (qy ? (qx ? 8 : 32) : (qx ? 2 : 128))) !== 0;
                            [mx, my] = miniFor(qx, qy, v, hh, d);
                        } else {
                            mx = wallMini(qx, (mask & (qx ? 2 : 8)) !== 0);
                            my = wallMini(qy, (mask & (qy ? 4 : 1)) !== 0);
                        }
                        c.drawImage(source, sx0 + (mx * half), sy0 + (my * half), half, half,
                            dx + (qx * half), dy + (qy * half), half, half);
                    }
                }
            });
        });
    });
    return {canvas, tile, columns: widest, kind: what, pieces, skipped};
};

/**
 * 导入一张自动图块：新建一个地图角色，图块集是展开后的图，每种地面一种地形。
 * @returns 新角色的 id、地形有几种、哪一种图、没导入的瀑布有几组。
 */
export const importAutotiles = async (file: File, kind?: AutotileKind): Promise<{
    targetId: string; terrains: number; kind: AutotileKind; skipped: number;
}> => {
    const image = await decode(file);
    const {canvas: expanded, tile, columns, pieces, kind: what, skipped} =
        expandAutotiles(image, image.naturalWidth, image.naturalHeight, file.name, kind);
    // 造型按两个像素一个单位存。32 以上的格子直接用（48 的图在舞台上是 24 一格）；更小的是像素画，
    // 每个点放大成 2×2，舞台上还是原来那么大
    const size = tile >= 32 ? tile / 2 : tile;
    let canvas = expanded;
    if (tile < 32) {
        canvas = document.createElement('canvas');
        canvas.width = expanded.width * 2;
        canvas.height = expanded.height * 2;
        const c = canvas.getContext('2d') as CanvasRenderingContext2D;
        c.imageSmoothingEnabled = false;
        c.drawImage(expanded, 0, 0, canvas.width, canvas.height);
    }
    const blob: Blob = await new Promise((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error(t('无法绘制图片')))), 'image/png'));
    const costume: Any = storeAsset(engine.storage.AssetType.ImageBitmap, 'png', new Uint8Array(await blob.arrayBuffer()));
    costume.bitmapResolution = 2;
    costume.rotationCenterX = 0;
    costume.rotationCenterY = 0;
    const name = file.name.replace(/\.[^.]+$/, '');
    const target = await addMapSprite([{costume, name}], name);
    const tm = manager();
    // 会动的：模板里每一块都是三帧，下一帧在右边那套模板的同一个位置（隔 7 块）
    const tiles: Record<number, TileInfo> = {};
    for (const piece of pieces) {
        if (piece.frames > 1) {
            BLOB_MASKS.forEach((mask, i) => {
                if (mask >= 0) {
                    const index = ((piece.row + Math.floor(i / 7)) * columns) + piece.col + (i % 7) + 1;
                    tiles[index] = {frames: piece.frames, step: 7, duration: WATER_MS};
                }
            });
        }
    }
    let water = 0;
    let other = 0;
    tm.addTileset(target, {
        name, costumeName: target.sprite.costumes[0].name, tileWidth: size, tileHeight: size, tiles,
        terrains: pieces.map(piece => ({
            name: piece.frames > 1 ? t('水面 {n}', {n: ++water}) : t('地形 {n}', {n: ++other}),
            mode: piece.mode, at: (piece.row * columns) + piece.col + 1, outside: 'same'
        }))
    });
    const cols = Math.ceil(engine.stageWidth / size);
    const rows = Math.ceil(engine.stageHeight / size);
    tm.addMap(target, {name: t('地图 1'), tileWidth: size, tileHeight: size, cols, rows, layers: [t('图层 1')]});
    target.goToBack();
    engine.vm.setEditingTarget(target.id);
    return {targetId: target.id, terrains: pieces.length, kind: what, skipped};
};
