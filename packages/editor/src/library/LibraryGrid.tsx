import {createParticles} from '@/particles/store';
import React, {
    forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo,
    useRef, useState
} from 'react';
import {EntryArt, icons, subtitleOf} from './bits';
import {
    hasAssetType, hasLibraryType, readAssetDrop, readLibraryDrop, readLibraryIds,
    startLibraryDrag, type AssetDragPayload
} from './dnd';
import {folderBase, folderParent} from './folders';
import type {EntryType, EntryView} from './useLibrary';
import type {LibraryView} from './prefs';
import {t} from '@/i18n';

/**
 * 网格 / 列表视图：瓦片、文件夹分段、分批挂载、FLIP、进视口才要缩略图、拖放。
 *
 * 千级条目的对策不是虚拟列表，是**别一次挂一千个**：首屏 40 张，滚到离底 900px 再补
 * 24 张（扩展库那一页的做法），换筛选退回第一批。瓦片定尺寸，列数由 CSS 的
 * `repeat(auto-fill, 104px)` 自己算，键盘导航从计算样式里读实际列数。
 *
 * **分段**：`entries` 是展平排好的一串，`sections` 只说每段占哪一截（`[start, end)`）。
 * 分批仍然只按展平下标算，所以「一千条」和「一千条分在五十个文件夹里」的首屏成本一样；
 * 折叠掉的段调用方压根不往展平数组里放，折叠因此是省钱的。段头很便宜，但也只画到分批
 * 边界为止 —— 否则几十个空段头会先把滚动条撑长，`onScroll` 里「离底 900px」那个补批
 * 判据永远不成立，分批就卡死在第一批。
 *
 * 给了 `sectionOn` 就是资源面板那套：段头能折叠、能改名、能当落点、能整段拖走。没给
 * （PickDialog）走老样子，段头只有名字和计数。
 *
 * **多选**同样是可选的：给了 `selection` 就按集合画选中态、listbox 报
 * `aria-multiselectable`，`selectedId` 退成锚点；不给就还是从前的单选。选中集合本身由
 * 调用方（`library/session.ts`）拿着 —— 这里只画，规则（Ctrl 加减、Shift 区间、平点一个
 * 已选中的要等松手才收拢）全在 LibraryPanel。
 *
 * FLIP 只在**id 顺序串变化**时量（排序、筛选、折叠、删除），且只量 IntersectionObserver
 * 记录的可见瓦片，超过 200 张直接换位不动画。「之前的位置」在渲染阶段量 —— 那时旧
 * DOM 还在，位置是新鲜的，又不用每次渲染都去碰布局。
 */

export const FIRST_BATCH = 40;
export const NEXT_BATCH = 24;
/** 距底多少像素就补下一批。 */
const MORE_AT_PX = 900;
/** 超过这么多可见瓦片就不做 FLIP。 */
const FLIP_MAX = 200;
const FLIP_MS = 220;
/** 进场错开：只给前 14 张，每张 18ms。 */
const STAGGER_MAX = 14;
const STAGGER_MS = 18;
/** 一行瓦片多高（含间距），恢复滚动位置时估算要挂几批。 */
const ROW_PITCH = 132;
/** 要滚过去的那一段还没挂出来时，最多再等几次渲染。 */
const JUMP_TRIES = 8;
/** 子段每层缩进多少像素。 */
const INDENT_PX = 14;

/** 文件 / 代码片段在分段视图里各归到这么一个假文件夹下。 */
export const FILE_GROUP = '\u0000file';
export const SCRIPT_GROUP = '\u0000script';
export const PARTICLE_GROUP = '\u0000particle';

/** 假文件夹：只是把只读投影拢成一段，接不住任何拖放。 */
export const isPseudoGroup = (key: string): boolean =>
    key === FILE_GROUP || key === SCRIPT_GROUP || key === PARTICLE_GROUP;

/**
 * 拖一整段（= 一整个文件夹）时的载荷：路径本身就够，不用 JSON 外壳。
 *
 * 本该和别的载荷一起住在 `dnd.ts`，那个文件这轮不归我改，先放这儿；左树也从这里取。
 */
export const FOLDER_MIME = 'application/x-gandi-library-folder';

/**
 * 正在被拖的那个文件夹，全局一份。
 *
 * dragover 期间浏览器只给 `types` 不给内容，落点判断「这一下合不合法」只能靠自己记着。
 * 左树和网格段头**都能起拖、也都是落点**，各记各的 state 就等于跨组件拖不动：从段头
 * 拖起来落到树上时树的那份是 null，`canMoveFolder` 根本没机会被问到。这是「子文件夹
 * 拖不出父文件夹」的真正原因。
 */
let folderInFlight: string | null = null;

export const folderDragInFlight = (): string | null => folderInFlight;

/**
 * 顶行 /「全部资源」那一行 =「移到根」这个落点。
 *
 * 它只是个高亮用的键，不是路径：得和「未归类」段分开（那一段的 key 也是 `''`），否则
 * 拖到顶行会把下面那一段一起点亮。
 */
export const ROOT_DROP = '\u0000root';

/** 段：展平 `entries` 里的一截，加上画段头要知道的事。 */
export interface GridSection {
    /** 文件夹路径；`''` = 未归类，FILE_GROUP / SCRIPT_GROUP = 文件 / 片段。 */
    key: string;
    title: string;
    /** 缩进层级，顶层 0。 */
    depth: number;
    /** 在展平 `entries` 里的起止下标 `[start, end)`；折叠的段是空的一截。 */
    start: number;
    end: number;
    /** 段头上那个数：含子段在内、当前显示中的条数。 */
    count: number;
    collapsed: boolean;
    /** 真文件夹才能改名 / 删 / 拖走；未归类、文件、片段不行。 */
    isFolder: boolean;
    /** 左树 / 下拉正选着这一段。 */
    current: boolean;
}

/** 段头上的动作；给了这个才是「可管理」的分段。 */
export interface SectionHandlers {
    onToggle: (key: string) => void;
    onSelect: (key: string) => void;
    onMenu: (e: React.MouseEvent, key: string) => void;
    onNewChild: (key: string) => void;
    onRenameCommit: (key: string, name: string) => void;
    onRenameCancel: () => void;
    /** 瓦片落到某一段 = 移动条目（多选就是一串）；`folder` 为 `''` 就是移出文件夹。 */
    onDropEntry: (entryIds: string[], folder: string) => void;
    /** 造型条 / 角色列表拖来的用法落到某一段 = 移动它背后的条目。 */
    onDropUsage: (payload: AssetDragPayload, folder: string) => void;
    /** 段落到段 = 整个文件夹搬家。 */
    onDropFolder: (from: string, into: string) => void;
    /**
     * 这个文件夹里（含子文件夹）有哪些条目。
     *
     * 拖文件夹时一并写进载荷，好让资源库外面的落点（造型条、声音列表、角色列表）
     * 能一次收下整个文件夹。折叠着的文件夹也要给全 —— 网格里那份 `entries` 只有
     * 展开着的，不能拿它算。
     */
    folderEntries?: (path: string) => {
        id: string; type: EntryType; name: string; assetId?: string; dataFormat?: string;
    }[];
    onToggleAll: () => void;
    /** 顶行那个按钮该说「全部展开」还是「全部折叠」。 */
    allCollapsed: boolean;
}

export interface GridHandle {
    /** 网格现在实际几列（列表视图 1）。 */
    columns: () => number;
    /** 让第 index 个瓦片挂出来（键盘往下走到还没挂的那批时）。 */
    ensureShown: (index: number) => void;
    /**
     * 滚到某一段：没挂出来就先补批次，挂出来再滚。`top` 把段头顶到最上面（人去选的那一段）；
     * `nearest` 只在段头不在眼前时滚到刚好看得见（新建、改名、移动带出来的）。
     */
    scrollToSection: (key: string, align?: 'top' | 'nearest') => void;
    tileElement: (id: string) => HTMLElement | null;
    element: () => HTMLDivElement | null;
}

export interface LibraryGridProps {
    /** 显示顺序（已筛选、排序、分段排好，折叠掉的已经不在里面）。 */
    entries: EntryView[];
    /** 分段表；不给就按下面的 `grouped` 从 `entries` 里推。 */
    sections?: GridSection[];
    sectionOn?: SectionHandlers;
    /** 正在改名的那个文件夹段。 */
    renamingFolder?: string | null;
    /** 没给 `sections` 时：按文件夹分段画标题。 */
    grouped?: boolean;
    /** 没给 `sections` 时每段几项，键是 folder 或 FILE_GROUP。 */
    groupCounts?: Map<string, number>;
    /** 可管理时是顶行的名字；不分组时是唯一那个标题。 */
    scopeTitle: string;
    /** 顶行那个数：筛选后的总条数（折叠不该让它变小）。 */
    scopeCount?: number;
    view: LibraryView;
    sortLabel: string;
    onSortMenu: (e: React.MouseEvent) => void;
    /** 筛选 / 排序 / 搜索的合成键，变了就退回第一批。 */
    filterKey: string;
    selectedId: string | null;
    /**
     * 多选集合。给了就按它画选中态（`selectedId` 退成锚点，只用来定 Shift 区间和
     * `aria-activedescendant`）；不给（PickDialog）还是老样子的单选。
     */
    selection?: ReadonlySet<string>;
    renamingId: string | null;
    leaving: Set<string>;
    dragId: string | null;
    /** 正被拖走的那一批（多选拖动）；不给就只看 `dragId`。 */
    dragIds?: ReadonlySet<string>;
    playingId: string | null;
    /** `mods` 说的是按住了什么：Ctrl / ⌘ 加减一个，Shift 从锚点连选到这里。 */
    onSelect: (id: string, mods?: TileMods) => void;
    /** 松手那一下（没起拖）：多选里平点一个要等到这里才收拢成单选。 */
    onClick?: (id: string, mods: TileMods) => void;
    /** 点在空白处：清空选中。 */
    onBlankClick?: () => void;
    onOpen: (entry: EntryView) => void;
    onRenameStart: (id: string) => void;
    onRenameCommit: (id: string, name: string) => void;
    onRenameCancel: () => void;
    onMenu: (e: React.MouseEvent, entry: EntryView) => void;
    onMore: (e: React.MouseEvent, entry: EntryView) => void;
    onBlankMenu: (e: React.MouseEvent) => void;
    onDragStart: (e: React.DragEvent, entry: EntryView) => void;
    onDragEnd: () => void;
    /** 桌面文件拖进来；`folder` 是松手时压着的那一段。 */
    onDropFiles: (files: File[], folder?: string) => void;
    onScroll: (top: number) => void;
    initialScrollTop: number;
    empty: React.ReactNode;
}

/** 瓦片挂上来后向网格登记：进视口时告诉我一声（要缩略图），FLIP 只量登记过且可见的。 */
interface Viewport {
    observe: (el: HTMLElement, id: string, reveal: () => void) => void;
    unobserve: (el: HTMLElement) => void;
}

/** 点瓦片时按住了什么。 */
export interface TileMods {
    /** Ctrl（Windows）或 ⌘（macOS）：加减一个。 */
    ctrl: boolean;
    /** Shift：从锚点连选到这里。 */
    shift: boolean;
    /** 右键：菜单要对着整个选中集，所以点在已选中项上时**不**收拢成单选。 */
    right: boolean;
}

const modsOf = (e: React.MouseEvent): TileMods =>
    ({ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, right: e.button === 2});

interface TileHandlers {
    select: (id: string, mods: TileMods) => void;
    click: (id: string, mods: TileMods) => void;
    open: (entry: EntryView) => void;
    renameStart: (id: string) => void;
    renameCommit: (id: string, name: string) => void;
    renameCancel: () => void;
    menu: (e: React.MouseEvent, entry: EntryView) => void;
    more: (e: React.MouseEvent, entry: EntryView) => void;
    dragStart: (e: React.DragEvent, entry: EntryView) => void;
    dragEnd: () => void;
}

type DragKind = 'entry' | 'folder' | 'file' | null;

const isFileDrag = (e: React.DragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files');

/** 拖着的是哪一路东西。dragover 期间只读得到 `types`，读不到内容。 */
const dragKindOf = (e: React.DragEvent): DragKind => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    if (types.includes(FOLDER_MIME)) {
        return 'folder';
    }
    if (hasAssetType(e) || hasLibraryType(e, 'image') || hasLibraryType(e, 'sound')) {
        return 'entry';
    }
    return types.includes('Files') ? 'file' : null;
};

/**
 * 拖一整个文件夹。
 *
 * 放两份东西：
 *
 * - **路径**（`FOLDER_MIME`），资源库自己用 —— 文件夹拖到另一个文件夹上是搬家。
 * - **里面每一条**（走 `startLibraryDrag`），给资源库**外面**的落点用。造型条、
 *   声音列表、角色列表读的都是条目载荷，只给一个路径它们什么也认不出来，于是
 *   「把一个文件夹整个拖到造型条上」以前是拖不动的。
 *
 * 资源库内部不会因此认错：落点先看 `FOLDER_MIME`（见 dragKindOf / onDrop），有路径
 * 就按搬家处理，根本走不到条目那一支。
 *
 * @param e 拖动事件。
 * @param path 文件夹路径。
 * @param inside 这个文件夹里（含子文件夹）的所有条目；空表就只放路径。
 */
export const startFolderDrag = (
    e: React.DragEvent,
    path: string,
    inside: {id: string; type: EntryType; name: string; assetId?: string; dataFormat?: string}[] = []
): void => {
    e.dataTransfer.setData(FOLDER_MIME, path);
    if (inside.length) {
        startLibraryDrag(e, inside[0], inside.map(x => x.id));
    }
    // startLibraryDrag 写的是 copyMove；文件夹拖到库外面是复制，所以别改回 move
    e.dataTransfer.effectAllowed = inside.length ? 'copyMove' : 'move';
    folderInFlight = path;
    // dragend 从源元素冒到 window；源行中途被拆掉的话就等下一次拖动开始时覆盖。
    window.addEventListener('dragend', () => {
        if (folderInFlight === path) {
            folderInFlight = null;
        }
    }, {once: true});
};

export const readFolderDrop = (e: {dataTransfer: DataTransfer | null}): string | null =>
    e.dataTransfer?.getData(FOLDER_MIME) || null;

/**
 * `from` 这个文件夹能不能搬进 `into`。
 *
 * 放回原来的爹、放进自己、放进自己的子孙，都不算搬家。文件段不是文件夹，接不住。
 * **`into` 是根（`''`）时这四条一条都不该误伤**：`''` 不是假文件夹、不等于任何路径、
 * 也不以任何路径开头，只有本来就在顶层的（`folderParent(from) === ''`）会被挡掉 ——
 * 那一条挡得对，它已经在根上了。
 */
export const canMoveFolder = (from: string, into: string): boolean =>
    !!from && !isPseudoGroup(into) && into !== from && folderParent(from) !== into &&
    !into.startsWith(`${from}/`);

/* ---- 瓦片 ------------------------------------------------------------------ */

const Tile = memo<{
    entry: EntryView;
    selected: boolean;
    renaming: boolean;
    leaving: boolean;
    dragging: boolean;
    playing: boolean;
    /** 进场错开的延迟；0 不写样式。 */
    delay: number;
    viewport: Viewport;
    on: TileHandlers;
}>(({entry, selected, renaming, leaving, dragging, playing, delay, viewport, on}) => {
    const el = useRef<HTMLDivElement>(null);
    /*
     * 进过视口几次：进过才去要缩略图，而且要过就不再收回（免得来回闪）。
     * 每次再进视口都加一，好让 EntryArt 重新向 thumbs 要一次 URL —— 滚过五百多张图之后
     * 最早那批的 objectURL 已经被 LRU 吊销，不重算的话回头看到的是裂图。
     */
    const [seen, setSeen] = useState(0);
    /*
     * 进场延迟只取挂载那一刻的值：面板紧接着还会重画（尺寸观察、选中），父组件那时
     * 已经不再错开，若跟着 prop 改成 0，正在放的动画会被截断重来。
     */
    const [delay0] = useState(delay);

    useEffect(() => {
        const node = el.current;
        if (!node) {
            return undefined;
        }
        viewport.observe(node, entry.id, () => setSeen(n => n + 1));
        return () => viewport.unobserve(node);
    }, [viewport, entry.id]);

    const sub = subtitleOf(entry);
    const unused = entry.type !== 'file' && entry.uses === 0;
    return (
        <div
            ref={el}
            role="option"
            id={`lib-tile-${entry.id}`}
            data-entry-id={entry.id}
            aria-selected={selected}
            tabIndex={-1}
            draggable={!renaming}
            title={`${entry.name}\n${sub}`}
            className={`lib-tile lib-tile-in${selected ? ' is-selected' : ''}${
                unused ? ' is-unused' : ''}${leaving ? ' is-leaving' : ''}${
                dragging ? ' is-dragging' : ''}${playing ? ' is-playing' : ''}`}
            style={delay0 > 0 ? {animationDelay: `${delay0}ms`} : undefined}
            onMouseDown={e => {
                // 左键和右键都先选中：右键菜单要对着它；拖动一个没选中的也该选中它。
                if (e.button === 0 || e.button === 2) {
                    on.select(entry.id, modsOf(e));
                }
            }}
            onClick={e => on.click(entry.id, modsOf(e))}
            onDoubleClick={() => on.open(entry)}
            onContextMenu={e => on.menu(e, entry)}
            onDragStart={e => on.dragStart(e, entry)}
            onDragEnd={on.dragEnd}
        >
            <div className={`lib-thumb is-${entry.type}`}>
                <EntryArt entry={entry} seen={seen > 0} />
                {entry.type === 'particle' ? (
                    <button
                        type="button"
                        className="lib-edit"
                        tabIndex={-1}
                        draggable={false}
                        onMouseDown={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                        onClick={e => {
                            e.stopPropagation();
                            on.open(entry);
                        }}
                    >{t('编辑')}</button>
                ) : null}
            </div>
            <div className="lib-text">
                {renaming ? (
                    <input
                        className="lib-rename"
                        defaultValue={entry.name}
                        autoFocus
                        aria-label={t('名字')}
                        onFocus={e => e.target.select()}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                        onBlur={e => {
                            const next = e.target.value.trim();
                            if (next && next !== entry.name) {
                                on.renameCommit(entry.id, next);
                            } else {
                                on.renameCancel();
                            }
                        }}
                        onKeyDown={e => {
                            // 面板根的键盘表不该看见这些。
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                                (e.target as HTMLInputElement).blur();
                            } else if (e.key === 'Escape') {
                                e.preventDefault();
                                on.renameCancel();
                            }
                        }}
                    />
                ) : (
                    <div
                        className="lib-name"
                        onDoubleClick={e => {
                            // 双击名字是改名，不是打开。
                            e.stopPropagation();
                            on.renameStart(entry.id);
                        }}
                    >{entry.name}</div>
                )}
                <div className="lib-sub">{sub}</div>
            </div>
            {entry.type !== 'file' ? (
                <span
                    className={`lib-uses${entry.uses === 0 ? ' is-zero' : ''}`}
                    aria-label={t('被 {p} 处使用', {p: entry.uses ?? 0})}
                >{entry.uses ?? 0}</span>
            ) : null}
            <button
                type="button"
                className="lib-more"
                title={t('更多')}
                aria-label={t('更多')}
                tabIndex={-1}
                draggable={false}
                onMouseDown={e => e.stopPropagation()}
                onDoubleClick={e => e.stopPropagation()}
                onClick={e => {
                    e.stopPropagation();
                    // 已经在选中集里就别收拢：这个菜单说的是整个选中集。
                    if (!selected) {
                        on.select(entry.id, {ctrl: false, shift: false, right: true});
                    }
                    on.more(e, entry);
                }}
            >{icons.more}</button>
        </div>
    );
});
Tile.displayName = 'LibraryTile';

const groupTitle = (key: string): string => {
    if (key === FILE_GROUP) {
        return t('文件');
    }
    if (key === SCRIPT_GROUP) {
        return t('片段');
    }
    if (key === PARTICLE_GROUP) {
        return t('粒子');
    }
    return key === '' ? t('未归类') : folderBase(key);
};

/* ---- 网格 ------------------------------------------------------------------ */

const LibraryGrid = forwardRef<GridHandle, LibraryGridProps>(({
    entries, sections, sectionOn, renamingFolder, grouped, groupCounts, scopeTitle, scopeCount,
    view, sortLabel, onSortMenu, filterKey,
    selectedId, selection, renamingId, leaving, dragId, dragIds, playingId,
    onSelect, onClick, onBlankClick, onOpen, onRenameStart, onRenameCommit, onRenameCancel,
    onMenu, onMore, onBlankMenu,
    onDragStart, onDragEnd, onDropFiles, onScroll, initialScrollTop, empty
}, ref) => {
    const host = useRef<HTMLDivElement>(null);
    const gridEl = useRef<HTMLDivElement>(null);
    const [batch, setBatch] = useState(FIRST_BATCH);
    const [fileOver, setFileOver] = useState(false);
    /** 拖着东西正压在哪一段上（库条目、文件夹、桌面文件共用这一个高亮）。 */
    const [dropKey, setDropKey] = useState<string | null>(null);
    /** 正在被拖走的那一段：dragover 期间读不到载荷内容，只能自己记着。 */
    const [dragFolder, setDragFolder] = useState<string | null>(null);
    /** 只为了让「跳到某一段」在下一次渲染里再试一遍。 */
    const [, bumpJump] = useState(0);
    /** 第一次挂载：进场错开只给这一次的前 14 张，之后补的批次不错开。 */
    const firstPaint = useRef(true);
    /** 恢复滚动位置：等内容够高了再设。 */
    const pendingScroll = useRef(initialScrollTop > 0 ? initialScrollTop : null);

    /* ---- 分段 ---- */

    const secs = useMemo<GridSection[]>(() => {
        if (sections) {
            return sections;
        }
        if (!entries.length) {
            return [];
        }
        const one = (key: string, title: string, start: number, end: number): GridSection => ({
            key,
            title,
            depth: 0,
            start,
            end,
            count: groupCounts?.get(key) ?? (end - start),
            collapsed: false,
            isFolder: false,
            current: false
        });
        if (!grouped) {
            return [one('*', scopeTitle, 0, entries.length)];
        }
        const keyOf = (e: EntryView): string => {
            if (e.type === 'file') {
                return FILE_GROUP;
            }
            if (e.type === 'particle') {
                return PARTICLE_GROUP;
            }
            return e.type === 'script' ? SCRIPT_GROUP : e.folder;
        };
        const out: GridSection[] = [];
        let cursor = 0;
        while (cursor < entries.length) {
            const key = keyOf(entries[cursor]);
            let end = cursor;
            while (end < entries.length && keyOf(entries[end]) === key) {
                end += 1;
            }
            out.push(one(key, groupTitle(key), cursor, end));
            cursor = end;
        }
        return out;
    }, [sections, entries, grouped, groupCounts, scopeTitle]);

    /* ---- 分批 ---- */

    // 换筛选 / 排序 / 搜索：退回第一批，滚回顶。
    const lastFilterKey = useRef(filterKey);
    useEffect(() => {
        if (lastFilterKey.current === filterKey) {
            return;
        }
        lastFilterKey.current = filterKey;
        setBatch(FIRST_BATCH);
        if (host.current) {
            host.current.scrollTop = 0;
        }
    }, [filterKey]);

    // 要恢复的滚动位置在第一批之外：先把够用的批次挂出来。
    useLayoutEffect(() => {
        const top = pendingScroll.current;
        const el = host.current;
        if (top === null || !el) {
            return;
        }
        const cols = view === 'list' ? 1 : Math.max(1, Math.floor((el.clientWidth - 24 + 10) / 114));
        const rowsNeeded = Math.ceil((top + el.clientHeight) / (view === 'list' ? 36 : ROW_PITCH)) + 1;
        setBatch(n => Math.max(n, (rowsNeeded * cols) + NEXT_BATCH));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useLayoutEffect(() => {
        const top = pendingScroll.current;
        const el = host.current;
        if (top === null || !el) {
            return;
        }
        if (el.scrollHeight - el.clientHeight >= top || batch >= entries.length) {
            el.scrollTop = Math.min(top, Math.max(0, el.scrollHeight - el.clientHeight));
            pendingScroll.current = null;
        }
    });

    const onHostScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        const el = e.currentTarget;
        onScroll(el.scrollTop);
        if (el.scrollHeight - el.scrollTop - el.clientHeight < MORE_AT_PX) {
            setBatch(n => (n >= entries.length ? n : n + NEXT_BATCH));
        }
    }, [entries.length, onScroll]);

    /*
     * 第一批就没填满一屏（宽面板、大屏）时滚不动，滚动事件永远不来，主动补。
     * 只补到「能滚了」为止，不用 900px 那个提前量 —— 首屏就该是四十张。
     */
    const mounted = Math.min(batch, entries.length);
    useEffect(() => {
        const el = host.current;
        if (!el || mounted >= entries.length) {
            return;
        }
        if (el.scrollHeight <= el.clientHeight + 4) {
            setBatch(n => n + NEXT_BATCH);
        }
    }, [mounted, entries.length]);

    /* ---- 跳到某一段 ---- */

    const jumpTo = useRef<{key: string; tries: number; align: 'top' | 'nearest'} | null>(null);

    useLayoutEffect(() => {
        const want = jumpTo.current;
        const el = host.current;
        if (!want || !el) {
            return;
        }
        const node = el.querySelector<HTMLElement>(`[data-section-key="${CSS.escape(want.key)}"]`);
        if (!node) {
            // 还没挂出来（批次不够、刚展开）：再等几次渲染，别赖在这儿每帧查 DOM。
            want.tries += 1;
            if (want.tries > JUMP_TRIES) {
                jumpTo.current = null;
            }
            return;
        }
        jumpTo.current = null;
        // 「恢复上次滚动位置」作废：人刚点了要去别处。
        pendingScroll.current = null;
        const box = el.getBoundingClientRect();
        const head = (node.querySelector<HTMLElement>(':scope > .lib-sec') ?? node).getBoundingClientRect();
        if (want.align === 'top') {
            el.scrollTop += head.top - box.top - 8;
            return;
        }
        // 段头已经在眼前就不动：改名框就在原地，滚一下反而像是它瞬移了。
        if (head.top < box.top + 8) {
            el.scrollTop += head.top - box.top - 8;
        } else if (head.bottom > box.bottom - 8) {
            el.scrollTop += head.bottom - box.bottom + 8;
        }
    });

    /* ---- 进视口才要缩略图；FLIP 只量可见的 ---- */

    const visible = useRef(new Set<string>());
    const io = useRef<IntersectionObserver | null>(null);
    const records = useRef(new Map<Element, {id: string; reveal: () => void}>());

    const viewport = useMemo<Viewport>(() => ({
        observe: (el, id, reveal) => {
            records.current.set(el, {id, reveal});
            // 子组件的 effect 先于父组件跑，观察者只能在这儿按需建。
            if (!io.current && typeof IntersectionObserver !== 'undefined') {
                io.current = new IntersectionObserver(list => {
                    for (const item of list) {
                        const rec = records.current.get(item.target);
                        if (!rec) {
                            continue;
                        }
                        if (item.isIntersecting) {
                            visible.current.add(rec.id);
                            rec.reveal();
                        } else {
                            visible.current.delete(rec.id);
                        }
                    }
                }, {root: host.current, rootMargin: '160px 0px'});
            }
            if (io.current) {
                io.current.observe(el);
            } else {
                // 没有 IntersectionObserver 的环境：一律当作看得见。
                visible.current.add(id);
                reveal();
            }
        },
        unobserve: el => {
            const rec = records.current.get(el);
            if (rec) {
                visible.current.delete(rec.id);
            }
            records.current.delete(el);
            io.current?.unobserve(el);
        }
    }), []);

    useEffect(() => () => {
        io.current?.disconnect();
        io.current = null;
    }, []);

    /* ---- FLIP ---- */

    const orderKey = useMemo(
        () => entries.slice(0, batch).map(e => e.id).join('\n'),
        [entries, batch]
    );
    const lastOrderKey = useRef(orderKey);
    const before = useRef<Map<string, DOMRect> | null>(null);

    const measure = (): Map<string, DOMRect> => {
        const out = new Map<string, DOMRect>();
        const root = host.current;
        if (!root) {
            return out;
        }
        const vis = visible.current;
        root.querySelectorAll<HTMLElement>('[data-entry-id]').forEach(el => {
            const id = el.dataset.entryId as string;
            if (vis.has(id)) {
                out.set(id, el.getBoundingClientRect());
            }
        });
        return out;
    };

    /*
     * 渲染阶段量「之前」：这时旧 DOM 还在，位置是新鲜的；而且只有顺序串真变了才量，
     * 平时的重画和滚动一个 rect 都不碰。可见瓦片超过上限就干脆不做。
     */
    if (orderKey !== lastOrderKey.current) {
        before.current = visible.current.size > FLIP_MAX ? null : measure();
    }

    useLayoutEffect(() => {
        if (orderKey === lastOrderKey.current) {
            return;
        }
        lastOrderKey.current = orderKey;
        const from = before.current;
        before.current = null;
        if (!from || from.size === 0) {
            return;
        }
        const after = measure();
        after.forEach((to, id) => {
            const start = from.get(id);
            if (!start) {
                return;
            }
            const dx = start.left - to.left;
            const dy = start.top - to.top;
            if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
                return;
            }
            const el = host.current?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(id)}"]`);
            // translate 通道、叠加在悬停抬起之上：hover 的 -2px 不会被动画顶掉。
            el?.animate(
                [{translate: `${dx}px ${dy}px`}, {translate: '0 0'}],
                {duration: FLIP_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)', composite: 'add'}
            );
        });
    });

    /* ---- 对外 ---- */

    useImperativeHandle(ref, () => ({
        columns: () => {
            if (view === 'list' || !gridEl.current) {
                return 1;
            }
            const cols = getComputedStyle(gridEl.current).gridTemplateColumns.split(' ').length;
            return Math.max(1, cols);
        },
        ensureShown: index => {
            if (index >= batch) {
                setBatch(n => Math.max(n, Math.min(entries.length, index + NEXT_BATCH)));
            }
        },
        scrollToSection: (key, align = 'top') => {
            jumpTo.current = {key, tries: 0, align};
            const sec = secs.find(s => s.key === key);
            if (sec && sec.start > batch) {
                setBatch(n => Math.max(n, sec.start + NEXT_BATCH));
            }
            // 真正的滚动统一在布局 effect 里做：那一段可能还没挂出来。
            bumpJump(n => n + 1);
        },
        tileElement: id =>
            host.current?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(id)}"]`) ?? null,
        element: () => host.current
    }), [view, batch, entries.length, secs]);

    /* ---- 桌面文件拖进来 ---- */

    const dragDepth = useRef(0);
    const dropProps = {
        onDragEnter: (e: React.DragEvent) => {
            if (!isFileDrag(e)) {
                return;
            }
            dragDepth.current += 1;
            setFileOver(true);
        },
        onDragOver: (e: React.DragEvent) => {
            if (!isFileDrag(e)) {
                return;
            }
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
        },
        onDragLeave: (e: React.DragEvent) => {
            if (!isFileDrag(e)) {
                return;
            }
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (dragDepth.current === 0) {
                setFileOver(false);
                setDropKey(null);
            }
        },
        onDrop: (e: React.DragEvent) => {
            dragDepth.current = 0;
            setFileOver(false);
            const over = dropKey;
            setDropKey(null);
            if (!isFileDrag(e)) {
                return;
            }
            e.preventDefault();
            const files = Array.from(e.dataTransfer.files ?? []);
            if (files.length) {
                /*
                 * 压在某一段上松手 = 导进那个文件夹；文件段不是文件夹，按缺省来。顶行那个
                 * 落点的键不是路径（见 ROOT_DROP），得翻回根，不然会建出一个名字见不得人的
                 * 文件夹。
                 */
                const folder = over === ROOT_DROP ? '' : over;
                onDropFiles(files,
                    folder !== null && !isPseudoGroup(folder) ? folder : undefined);
            }
        }
    };

    /* ---- 段的落点 ---- */

    /**
     * `key` 是高亮用的键，`folder` 是真要落进去的路径 —— 顶行那个落点两者不一样
     * （`ROOT_DROP` / `''`）。拖着的文件夹是谁读全局那份，见 `folderDragInFlight`：
     * 起拖的可能是左树，那份 state 在另一个组件里。
     */
    const canDrop = (folder: string, kind: DragKind): boolean => {
        if (!sectionOn || kind === null || isPseudoGroup(folder)) {
            return false;
        }
        if (kind !== 'folder') {
            return true;
        }
        const from = folderDragInFlight();
        return !!from && canMoveFolder(from, folder);
    };

    const sectionDropProps = (key: string, folder = key): Pick<React.HTMLAttributes<HTMLElement>,
        'onDragOver' | 'onDragLeave' | 'onDrop'> => ({
        onDragOver: e => {
            const kind = dragKindOf(e);
            if (!canDrop(folder, kind)) {
                return;
            }
            if (kind !== 'file') {
                // 桌面文件那条路归 `.lib-main`：它要数 dragenter / dragleave 才画得对整块虚线。
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
            }
            if (dropKey !== key) {
                setDropKey(key);
            }
        },
        onDragLeave: e => {
            // 从段头挪到段里的瓦片上也会来一次 dragleave，那不算离开。
            const to = e.relatedTarget as Node | null;
            if (to && e.currentTarget.contains(to)) {
                return;
            }
            setDropKey(prev => (prev === key ? null : prev));
        },
        onDrop: e => {
            const kind = dragKindOf(e);
            if (!sectionOn || kind === 'file' || !canDrop(folder, kind)) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            setDropKey(null);
            if (kind === 'folder') {
                const from = readFolderDrop(e);
                if (from) {
                    sectionOn.onDropFolder(from, folder);
                }
                return;
            }
            const lib = readLibraryDrop(e);
            if (lib) {
                // 文件和片段是只读投影，没有文件夹。
                if (lib.type !== 'file' && lib.type !== 'script' && lib.type !== 'particle') {
                    sectionOn.onDropEntry(readLibraryIds(e), folder);
                }
                return;
            }
            const usage = readAssetDrop(e);
            if (usage) {
                sectionOn.onDropUsage(usage, folder);
            }
        }
    });

    /* ---- 画 ---- */

    const noClick = useCallback(() => undefined, []);
    const handlers = useMemo<TileHandlers>(() => ({
        select: onSelect,
        click: onClick ?? noClick,
        open: onOpen,
        renameStart: onRenameStart,
        renameCommit: onRenameCommit,
        renameCancel: onRenameCancel,
        menu: onMenu,
        more: onMore,
        dragStart: onDragStart,
        dragEnd: onDragEnd
    }), [onSelect, onClick, noClick, onOpen, onRenameStart, onRenameCommit, onRenameCancel,
        onMenu, onMore, onDragStart, onDragEnd]);

    const stagger = firstPaint.current;
    useEffect(() => {
        firstPaint.current = false;
    }, []);

    const sortButton = (
        <button type="button" className="lib-sort" onClick={onSortMenu} title={t('排序')}>
            {sortLabel}{icons.caret}
        </button>
    );

    const renameFolderInput = (sec: GridSection): React.ReactNode => (
        <input
            className="lib-sec-rename"
            defaultValue={sec.title}
            autoFocus
            aria-label={t('文件夹名')}
            draggable={false}
            onClick={e => e.stopPropagation()}
            onMouseDown={e => e.stopPropagation()}
            onFocus={e => e.target.select()}
            onBlur={e => {
                const next = e.target.value.trim();
                if (next && next !== sec.title) {
                    sectionOn?.onRenameCommit(sec.key, next);
                } else {
                    sectionOn?.onRenameCancel();
                }
            }}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    (e.target as HTMLInputElement).blur();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    sectionOn?.onRenameCancel();
                }
            }}
        />
    );

    const sectionHead = (sec: GridSection, first: boolean): React.ReactNode => {
        if (!sectionOn) {
            return (
                <div className="lib-sec">
                    <b>{sec.title}</b><span>·</span><span>{t('{count} 项', {count: sec.count})}</span>
                    {sec.key === PARTICLE_GROUP ? (
                    <button
                        type="button"
                        className="lib-sec-new"
                        tabIndex={-1}
                        draggable={false}
                        onClick={e => {
                            e.stopPropagation();
                            createParticles();
                        }}
                    >{icons.plus}{t('新建粒子效果')}</button>
                ) : null}
                    {first ? sortButton : null}
                </div>
            );
        }
        const renaming = renamingFolder === sec.key && sec.isFolder;
        return (
            <div
                className="lib-sec is-head"
                draggable={sec.isFolder && !renaming}
                title={sec.isFolder ? sec.key : undefined}
                onClick={() => sectionOn.onSelect(sec.key)}
                onContextMenu={e => sectionOn.onMenu(e, sec.key)}
                onDragStart={e => {
                    if (!sec.isFolder) {
                        return;
                    }
                    startFolderDrag(e, sec.key, sectionOn.folderEntries?.(sec.key) ?? []);
                    setDragFolder(sec.key);
                }}
                onDragEnd={() => setDragFolder(null)}
            >
                <button
                    type="button"
                    className={`lib-arrow${sec.collapsed ? '' : ' is-open'}`}
                    aria-label={sec.collapsed ? t('展开') : t('折叠')}
                    aria-expanded={!sec.collapsed}
                    tabIndex={-1}
                    draggable={false}
                    onClick={e => {
                        e.stopPropagation();
                        sectionOn.onToggle(sec.key);
                    }}
                >{icons.chevron}</button>
                {renaming ? renameFolderInput(sec) : <b>{sec.title}</b>}
                <span>·</span><span>{t('{count} 项', {count: sec.count})}</span>
                {sec.key === PARTICLE_GROUP ? (
                    <button
                        type="button"
                        className="lib-sec-new"
                        tabIndex={-1}
                        draggable={false}
                        onClick={e => {
                            e.stopPropagation();
                            createParticles();
                        }}
                    >{icons.plus}{t('新建粒子效果')}</button>
                ) : null}
                {sec.isFolder ? (
                    <span className="lib-sec-acts">
                        <button
                            type="button"
                            className="lib-sec-act"
                            title={t('新建子文件夹')}
                            aria-label={t('新建子文件夹')}
                            tabIndex={-1}
                            draggable={false}
                            onClick={e => {
                                e.stopPropagation();
                                sectionOn.onNewChild(sec.key);
                            }}
                        >{icons.plus}</button>
                        <button
                            type="button"
                            className="lib-sec-act"
                            title={t('文件夹操作')}
                            aria-label={t('文件夹操作')}
                            tabIndex={-1}
                            draggable={false}
                            onClick={e => {
                                e.stopPropagation();
                                sectionOn.onMenu(e, sec.key);
                            }}
                        >{icons.more}</button>
                    </span>
                ) : null}
            </div>
        );
    };

    const blocks: React.ReactNode[] = [];
    let firstHead = true;
    let gridTaken = false;
    for (const sec of secs) {
        const end = Math.min(sec.end, batch);
        // 段头也只画到分批边界为止，见文件头那段说明。
        if (sec.start > batch || (sec.end > sec.start && end <= sec.start)) {
            break;
        }
        const slice = entries.slice(sec.start, end);
        const takeGrid = !gridTaken && slice.length > 0;
        if (takeGrid) {
            gridTaken = true;
        }
        const body = sec.collapsed ? null : (slice.length ? (
            <div
                className={`lib-grid${view === 'list' ? ' is-list' : ''}`}
                ref={takeGrid ? gridEl : undefined}
            >
                {slice.map((entry, i) => {
                    const at = sec.start + i;
                    return (
                        <Tile
                            key={entry.id}
                            entry={entry}
                            selected={selection ? selection.has(entry.id) : entry.id === selectedId}
                            renaming={entry.id === renamingId}
                            leaving={leaving.has(entry.id)}
                            dragging={dragIds ? dragIds.has(entry.id) : entry.id === dragId}
                            playing={entry.id === playingId}
                            delay={stagger && at < STAGGER_MAX ? at * STAGGER_MS : 0}
                            viewport={viewport}
                            on={handlers}
                        />
                    );
                })}
            </div>
        ) : (sectionOn ? <div className="lib-sec-slot">{t('拖到这里')}</div> : null));
        blocks.push(
            <div
                key={sec.key}
                role="group"
                aria-label={sec.title}
                data-section-key={sec.key}
                className={`lib-sec-wrap${dropKey === sec.key ? ' is-drop' : ''}${
                    sec.current ? ' is-current' : ''}${
                    dragFolder === sec.key ? ' is-dragging' : ''}`}
                style={sec.depth > 0 ? {marginLeft: sec.depth * INDENT_PX} : undefined}
                {...(sectionOn ? sectionDropProps(sec.key) : {})}
            >
                {sectionHead(sec, firstHead)}
                {body}
            </div>
        );
        firstHead = false;
    }

    return (
        <div
            ref={host}
            className={`lib-main${fileOver ? ' is-drop' : ''}`}
            onScroll={onHostScroll}
            onMouseDown={e => {
                /*
                 * 点空白 = 清空选中，跟文件管理器一样。
                 *
                 * 瓦片自己会 select，段头 / 按钮 / 输入框各有各的事 —— 它们冒上来的那一下
                 * 不算「点空白」，否则点一下「全部折叠」就把选中清了。
                 */
                if (e.button !== 0) {
                    return;
                }
                const el = e.target as HTMLElement;
                if (el.closest('[data-entry-id], button, input, .lib-sec')) {
                    return;
                }
                onBlankClick?.();
            }}
            onContextMenu={e => {
                // 瓦片和段头自己接住的不会到这儿；到这儿的是空白处和顶行。
                if ((e.target as HTMLElement).closest('[data-entry-id],.lib-sec.is-head')) {
                    return;
                }
                onBlankMenu(e);
            }}
            {...dropProps}
        >
            {sectionOn && secs.length ? (
                /* 顶行也是落点：把一个子文件夹拖到这儿 = 移回根，跟左树的「全部资源」一样。 */
                <div
                    className={`lib-sec lib-sec-top${dropKey === ROOT_DROP ? ' is-drop' : ''}`}
                    {...sectionDropProps(ROOT_DROP, '')}
                >
                    <b>{scopeTitle}</b><span>·</span><span>{t('{p} 项', {p: scopeCount ?? entries.length})}</span>
                    <button
                        type="button"
                        className="lib-sort"
                        onClick={sectionOn.onToggleAll}
                    >{sectionOn.allCollapsed ? t('全部展开') : t('全部折叠')}</button>
                    {sortButton}
                </div>
            ) : null}
            {/* listbox 只装选项；每一段是它里面的一个 group，段头不是选项 */}
            <div
                className="lib-list"
                role="listbox"
                aria-label={t('资源')}
                aria-multiselectable={!!selection}
            >
                {blocks}
            </div>
            {entries.length === 0 && secs.length === 0 ? empty : null}
        </div>
    );
});
LibraryGrid.displayName = 'LibraryGrid';

export default LibraryGrid;
