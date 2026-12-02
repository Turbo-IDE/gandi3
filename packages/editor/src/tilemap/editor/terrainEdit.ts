import {getSettings, setSetting, type SavedTerrainLayout} from '@/settings';
import {tm as mark} from '@/i18n';
import {builtinTerrainLayouts, reduceBlobMask, type Terrain, type TerrainLayout, type TerrainMode, type Tileset} from '../api';

/**
 * 地形的排法和「点连接」：瓦片集设置里地形工具用的那几样。
 *
 * 连接记在每块瓦片上（terrain.tiles，见 scratch-vm 的 terrain.js）。排法只是一键把一片瓦片的连接填好：
 * 内置的几种在 VM 里，作者自己存的在设置里（跟着账号走），id 带 `user:` 前缀。
 */

/** 内置排法在界面上怎么叫。id 和 scratch-vm 的 terrain.js 的 TEMPLATES 一一对应。 */
export const LAYOUT_LABELS: Record<string, {label: string; hint: string}> = {
    nine: {label: mark('九宫格'), hint: mark('四角、四边、中间。最常见的素材排法；内角使用中间瓦片代替')},
    'nine-inner': {label: mark('九宫格加内角'), hint: mark('左侧 3×3 为九宫格，右上 2×2 为四个内角，缺口朝向 2×2 的中心')},
    'strip-h': {label: mark('横条'), hint: mark('左端、中段、右端。横版的平台')},
    'strip-h4': {label: mark('横条加单块'), hint: mark('左端、中段、右端，另加一块单独瓦片')},
    'strip-v': {label: mark('竖条'), hint: mark('上端、中段、下端。柱子、梯子、藤蔓')},
    corner: {label: mark('四角 15 块'), hint: mark('4×4，右下角一格留空。成片地面：草地、水岸、雪地')},
    edge: {label: mark('四边 16 块'), hint: mark('4×4。线状物体：道路、管道')},
    blob: {label: mark('整套 47 块'), hint: mark('7×7。带内角的墙体、土块')}
};

/** 三种匹配方式在界面上怎么叫。 */
export const MODE_LABELS: Array<{mode: TerrainMode; label: string; hint: string}> = [
    {mode: 'corner', label: mark('按角'), hint: mark('每块检查四个角是否在地形内。成片地面，边缘圆滑')},
    {mode: 'edge', label: mark('按边'), hint: mark('每块检查上下左右是否相连。道路、管道、平台')},
    {mode: 'blob', label: mark('按边和角'), hint: mark('检查八个方向，仅当角的两侧都相连时才算连接。带内角的墙体、土块')}
];

export const USER_PREFIX = 'user:';

/** 全部排法：内置的在前，作者存的在后。 */
export const allLayouts = (): TerrainLayout[] => [
    ...builtinTerrainLayouts(),
    ...getSettings().tilemapTerrainLayouts.map(item => ({...item, id: USER_PREFIX + item.id}))
];

export const layoutById = (id: string | null | undefined): TerrainLayout | null =>
    (id ? allLayouts().find(item => item.id === id) ?? null : null);

/** 框出来 w × h 的一片，能套哪几种排法：大小正好一样的。 */
export const layoutsSized = (w: number, h: number): TerrainLayout[] =>
    allLayouts().filter(item => item.width === w && item.height === h);

/**
 * 点在一块瓦片的哪儿：把一格分成 3 × 3，中间是这块瓦片本身（加进来 / 拿掉），周围八格是它的邻接位。
 * 返回掩码里的那一位；'center' 是中间；这种匹配方式不认的那几格（看边时的四个角、看角时的四条边）是 null。
 */
export const zoneAt = (mode: TerrainMode, fx: number, fy: number): number | 'center' | null => {
    const zx = fx < 1 / 3 ? 0 : fx < 2 / 3 ? 1 : 2;
    const zy = fy < 1 / 3 ? 0 : fy < 2 / 3 ? 1 : 2;
    if (zx === 1 && zy === 1) {
        return 'center';
    }
    if (mode === 'blob') {
        // 上 1、右上 2、右 4、右下 8、下 16、左下 32、左 64、左上 128
        const bits = [[128, 1, 2], [64, 0, 4], [32, 16, 8]];
        return bits[zy][zx];
    }
    if (mode === 'edge') {
        // 上 1、右 2、下 4、左 8
        if (zx === 1) {
            return zy === 0 ? 1 : 4;
        }
        if (zy === 1) {
            return zx === 0 ? 8 : 2;
        }
        return null;
    }
    // 看角：左上 1、右上 2、左下 4、右下 8
    if (zx !== 1 && zy !== 1) {
        return (zy === 0 ? 1 : 4) * (zx === 0 ? 1 : 2);
    }
    return null;
};

/** 刚加进来的一块瓦片默认是哪种连接：看角的是四个角都在（0 在看角里是空）；另外两种是谁都不连的单块。 */
export const freshMask = (mode: TerrainMode): number => (mode === 'corner' ? 15 : 0);

/** 这种地形用了几种连接（整套的角按查表的规矩收过），一共该有几种。 */
export const coverageOf = (terrain: Terrain, tiles: Record<string, number>): {kinds: number; total: number} => {
    const seen = new Set<number>();
    for (const key of Object.keys(tiles)) {
        const mask = terrain.mode === 'blob' ? reduceBlobMask(tiles[key]) : tiles[key];
        if (!(terrain.mode === 'corner' && mask === 0)) {
            seen.add(mask);
        }
    }
    return {kinds: seen.size, total: terrain.mode === 'blob' ? 47 : terrain.mode === 'edge' ? 16 : 15};
};

/** 把这种地形现在的连接存成一种排法：用到的瓦片的外框里的相对位置。 */
export const saveLayout = (name: string, tileset: Tileset, terrain: Terrain, tiles: Record<string, number>): SavedTerrainLayout | null => {
    const columns = Math.max(1, tileset.columns);
    const keys = Object.keys(tiles).map(Number);
    if (!keys.length) {
        return null;
    }
    const c0 = Math.min(...keys.map(index => (index - 1) % columns));
    const r0 = Math.min(...keys.map(index => Math.floor((index - 1) / columns)));
    const cells: Array<[number, number, number]> = keys.sort((a, b) => a - b)
        .map(index => [((index - 1) % columns) - c0, Math.floor((index - 1) / columns) - r0, tiles[index]]);
    const layout: SavedTerrainLayout = {
        id: Math.random().toString(36).slice(2, 10),
        name: name.trim().slice(0, 40) || terrain.name,
        mode: terrain.mode,
        width: Math.max(...cells.map(cell => cell[0])) + 1,
        height: Math.max(...cells.map(cell => cell[1])) + 1,
        cells
    };
    setSetting('tilemapTerrainLayouts', [...getSettings().tilemapTerrainLayouts, layout]);
    return layout;
};

export const removeSavedLayout = (id: string): void => {
    const own = id.startsWith(USER_PREFIX) ? id.slice(USER_PREFIX.length) : id;
    setSetting('tilemapTerrainLayouts', getSettings().tilemapTerrainLayouts.filter(item => item.id !== own));
};
