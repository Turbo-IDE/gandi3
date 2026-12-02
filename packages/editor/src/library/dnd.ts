import type React from 'react';
import {getLibrarySnapshot, type EntryType} from './useLibrary';
import {thumbUrl} from './thumbs';
import {t as i18nT} from '@/i18n';

/**
 * 从资源面板拖出去的东西长什么样。
 *
 * 载荷是 JSON `{entryId, entryIds, type, name}`，放在 `application/x-gandi-library` 下；
 * 另外每种类型再放一个**空标记**类型 `application/x-gandi-library-image|-sound|-file`
 * —— dragover 期间浏览器只让读 `types` 不让读内容，落点得靠类型判断「这是不是我能
 * 接的」，否则一个声音拖过舞台时舞台也会亮起来、然后拒绝。角色面板的
 * `application/x-gandi-asset-costume` 是同一个办法。
 *
 * 浏览器会把类型名小写，所以这里全小写。
 */

export const LIB_MIME = 'application/x-gandi-library';

export const libType = (t: EntryType): string => `${LIB_MIME}-${t}`;

export interface LibPayload {
    entryId: string;
    /**
     * 这次拖动带走的全部条目，`entryId` 排在最前面。
     *
     * 单选就是一条，落点因此不用分两条路写：一律照着数组循环。多选可能混着图片和
     * 声音，所以 `type` 只说得了领头那条是什么，落点要按条目自己的类型分派。
     */
    entryIds: string[];
    type: EntryType;
    name: string;
}

/** 两边的事件都带 dataTransfer；只用到这一个字段。 */
type AnyDragEvent = {dataTransfer: DataTransfer | null};

/*
 * 在途的条目。dragover 期间浏览器只给 types 不给内容，落点的浮标写不出条目名；
 * 拖动是我们自己起的，记一份在这儿，dragend 时清掉。
 */
let inFlight: LibPayload | null = null;

/** 正在拖的条目；没在拖（或不是库起的拖动）是 null。 */
export const libraryDragInFlight = (): LibPayload | null => inFlight;

/**
 * 舞台 / 角色列表空白处的浮标：说清楚用哪张图新建角色。
 *
 * 一张图一个角色，所以多选时报的是**图片那几条**的数量 —— 选中集里混着的声音
 * 建不出角色，数进去就是说谎。
 */
export const newSpriteHint = (): string => {
    if (!inFlight) {
        return i18nT('新建角色');
    }
    const images = libEntryIdsOf(inFlight, 'image');
    if (images.length > 1) {
        return i18nT('用 {length} 张图新建角色', {length: images.length});
    }
    return inFlight.name ? i18nT('用「{name}」新建角色', {name: inFlight.name}) : i18nT('新建角色');
};

/**
 * 造型条 / 声音列表 / 角色列表拖一个**用法**时的载荷：三处一个形状。
 * 左树按它把用法所属的条目挪进文件夹，角色列表按它把造型 / 声音复制给别的角色。
 */
export const ASSET_MIME = 'application/x-gandi-asset';

export interface AssetDragPayload {
    kind: 'costume' | 'sound';
    fromTargetId: string;
    index: number;
    name: string;
}

/** 种类写进类型名：dragover 期间只能读 types。 */
export const assetMime = (kind: 'costume' | 'sound'): string => `${ASSET_MIME}-${kind}`;

/** 在途的用法。和上面的条目同一个道理：dragover 期间读不到载荷。 */
let assetInFlight: {kind: 'costume' | 'sound'; fromTargetId: string} | null = null;

/** 正在拖的用法是谁的哪一类；没在拖（或不是用法拖动）是 null。 */
export const assetDragInFlight = (): {kind: 'costume' | 'sound'; fromTargetId: string} | null =>
    assetInFlight;

export const startAssetDrag = (e: React.DragEvent, payload: AssetDragPayload): void => {
    e.dataTransfer.setData(ASSET_MIME, JSON.stringify(payload));
    e.dataTransfer.setData(assetMime(payload.kind), '1');
    const record = {kind: payload.kind, fromTargetId: payload.fromTargetId};
    assetInFlight = record;
    // 源卡片中途被拆掉的话这次 dragend 收不到，就等下一次拖动开始时覆盖。
    window.addEventListener('dragend', () => {
        if (assetInFlight === record) {
            assetInFlight = null;
        }
    }, {once: true});
};

/** dragover 期间判断：拖的是不是一个用法（可选：某一类）。只看 `types`。 */
export const hasAssetType = (e: AnyDragEvent, kind?: 'costume' | 'sound'): boolean => {
    const types = e.dataTransfer?.types;
    if (!types) {
        return false;
    }
    return Array.from(types).includes(kind ? assetMime(kind) : ASSET_MIME);
};

/** 落下时读用法载荷；不是拖用法返回 null。 */
export const readAssetDrop = (e: AnyDragEvent): AssetDragPayload | null => {
    const raw = e.dataTransfer?.getData(ASSET_MIME);
    if (!raw) {
        return null;
    }
    try {
        const got = JSON.parse(raw) as Partial<AssetDragPayload>;
        if (typeof got.fromTargetId !== 'string' || typeof got.index !== 'number') {
            return null;
        }
        if (got.kind !== 'costume' && got.kind !== 'sound') {
            return null;
        }
        return {
            kind: got.kind,
            fromTargetId: got.fromTargetId,
            index: got.index,
            name: String(got.name ?? '')
        };
    } catch {
        return null;
    }
};

/** 拖动浮影的尺寸：84 宽，缩略图 4:3，一行名字。 */
const GHOST_WIDTH = 84;

/**
 * 给 setDragImage 造一张离屏的浮影。
 *
 * 浏览器拍的是**元素现在的样子**，所以它得真在文档里、真渲染出来 —— 放在视口外
 * 就行，拍完下一个 tick 摘掉。`rotate: -3deg` 用独立属性写在 CSS 里，Chrome 不吃就
 * 退回不旋转，无伤。
 *
 * 多选时角上压一个数字：走的不止手上这一张。
 */
const makeGhost = (entry: {id: string; type: EntryType; name: string; assetId: string;
    dataFormat: string}, count: number): HTMLElement => {
    const ghost = document.createElement('div');
    ghost.className = `lib-ghost is-${entry.type}`;
    const thumb = document.createElement('div');
    thumb.className = 'lib-ghost-thumb';
    const url = entry.type === 'image' ? thumbUrl(entry) : null;
    if (url) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        thumb.appendChild(img);
    } else {
        thumb.textContent = entry.type === 'sound' ? '♪' : '{ }';
    }
    const name = document.createElement('div');
    name.className = 'lib-ghost-name';
    name.textContent = entry.name;
    ghost.appendChild(thumb);
    ghost.appendChild(name);
    if (count > 1) {
        const badge = document.createElement('div');
        // 样式写在这儿而不是 library.css：浮影只有这一处造，样式表里再多一条规则
        // 反而要两头对着看。颜色仍然只用 theme.css 的令牌。
        badge.style.cssText = 'position:absolute;top:-6px;right:-6px;min-width:16px;' +
            'padding:0 4px;font-size:10px;font-weight:600;line-height:16px;text-align:center;' +
            'color:var(--g-on-accent);background:var(--g-accent);border-radius:100px;';
        badge.textContent = String(count);
        ghost.appendChild(badge);
    }
    document.body.appendChild(ghost);
    return ghost;
};

/**
 * 开始拖一个条目。
 *
 * `effectAllowed = 'copyMove'`：落到角色 / 造型条是加引用（copy），落到左树文件夹是
 * 移动（move），由落点各自定 dropEffect。
 *
 * `entryIds` 是多选：手上按住的那条是 `entry`，其余的跟着一起走。
 */
export const startLibraryDrag = (
    e: React.DragEvent,
    entry: {id: string; type: EntryType; name: string; assetId?: string; dataFormat?: string},
    entryIds?: string[]
): void => {
    const rest = (entryIds ?? []).filter(id => id && id !== entry.id);
    const payload: LibPayload = {
        entryId: entry.id,
        entryIds: [entry.id, ...rest],
        type: entry.type,
        name: entry.name
    };
    const dt = e.dataTransfer;
    // 不放 text/plain：Monaco（文件编辑器）会把落上去的纯文本插进代码里。
    // Firefox 只要有任意一种数据就肯启动拖动，JSON 载荷够了。
    dt.setData(LIB_MIME, JSON.stringify(payload));
    // 每一类各放一个空标记。多选可以混着图片和声音，而落点在 dragover 期间只读得到
    // types：只放领头那条的类型，一批「声音 + 图片」拖过造型条时就整批不亮了。
    for (const type of new Set(payload.entryIds.map(id => typeOf(id) ?? entry.type))) {
        dt.setData(libType(type), '1');
    }
    dt.effectAllowed = 'copyMove';
    inFlight = payload;
    // dragend 从源元素冒到 window；源瓦片中途被拆掉的话就等下一次拖动开始时覆盖。
    window.addEventListener('dragend', () => {
        if (inFlight === payload) {
            inFlight = null;
        }
    }, {once: true});
    try {
        const ghost = makeGhost({
            id: entry.id,
            type: entry.type,
            name: entry.name,
            assetId: entry.assetId ?? '',
            dataFormat: entry.dataFormat ?? ''
        }, payload.entryIds.length);
        dt.setDragImage(ghost, GHOST_WIDTH / 2, 30);
        window.setTimeout(() => ghost.remove(), 0);
    } catch {
        // 造不出浮影就用浏览器默认的，拖动本身不受影响。
    }
};

/** 落下时读载荷；不是库里拖来的返回 null。 */
export const readLibraryDrop = (e: AnyDragEvent): LibPayload | null => {
    const raw = e.dataTransfer?.getData(LIB_MIME);
    if (!raw) {
        return null;
    }
    try {
        const got = JSON.parse(raw) as Partial<LibPayload>;
        if (typeof got.entryId !== 'string' || typeof got.type !== 'string') {
            return null;
        }
        // 没有 entryIds 的载荷（单选、或者别处写的）补成一条，落点只有一条路要走。
        const many = Array.isArray(got.entryIds)
            ? got.entryIds.filter((id): id is string => typeof id === 'string' && id !== '')
            : [];
        const ids = many.includes(got.entryId) ? many : [got.entryId, ...many];
        return {
            entryId: got.entryId,
            entryIds: ids,
            type: got.type as EntryType,
            name: String(got.name ?? '')
        };
    } catch {
        return null;
    }
};

/**
 * dragover 期间判断：拖的是不是库条目（可选：某一类）。只看 `types`，读不到内容。
 */
export const hasLibraryType = (e: AnyDragEvent, type?: EntryType): boolean => {
    const types = e.dataTransfer?.types;
    if (!types) {
        return false;
    }
    const list = Array.from(types);
    return list.includes(type ? libType(type) : LIB_MIME);
};

/**
 * 落下的是哪些条目。
 *
 * 只要 id 不要别的字段时用它；`readLibraryDrop` 已经把老载荷（没有 `entryIds` 的）
 * 补成一条了，所以这里不用再分两条路写。
 */
export const readLibraryIds = (e: AnyDragEvent): string[] => readLibraryDrop(e)?.entryIds ?? [];

/**
 * 载荷里的某一条是什么类型。
 *
 * 多选可以混着图片和声音，载荷里的 `type` 只说得了领头那条；条目自己的类型在快照
 * 里，快照里没有（刚被删掉之类）就退回载荷说的那个。
 */
export const libEntryType = (lib: LibPayload, id: string): EntryType | null =>
    typeOf(id) ?? (id === lib.entryId ? lib.type : null);

/** 快照里这条是什么类型；不认识返回 null。 */
const typeOf = (id: string): EntryType | null => getLibrarySnapshot().byId.get(id)?.type ?? null;

/**
 * 载荷里属于某一类的那几条，顺序照旧。
 *
 * 造型条只收图片、声音列表只收声音，而一次拖动可能两样都有：落点按这个筛一遍，
 * 不属于自己那类的静静丢掉，而不是整批拒收。
 */
export const libEntryIdsOf = (lib: LibPayload, type: EntryType): string[] =>
    lib.entryIds.filter(id => libEntryType(lib, id) === type);
