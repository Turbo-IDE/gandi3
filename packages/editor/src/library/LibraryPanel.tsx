import {duplicateParticleEntry, particleUseCount} from './particleEntries';
import {openParticleStart} from '@/particles/store';
import React, {
    useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState
} from 'react';
import {createPortal} from 'react-dom';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import ConfirmDialog, {type ConfirmRow} from '@/ui/ConfirmDialog';
import FileIcon from '@/files/FileIcon';
import {toast} from '@/ui/toast';
import {isDeleteKey, isRenameKey} from '@/ui/listKeys';
import {useDock} from '@/dock/DockContext';
import {useScenes} from '@/scenes/useScenes';
import LibraryPicker from '@/libraries/LibraryPicker';
import {BACKDROPS, COSTUMES, SOUNDS, type LibraryItem} from '@/libraries';
import {playPreview, stopPreview} from '@/libraries/preview';
import {icons} from './bits';
import {startLibraryDrag} from './dnd';
import {folderBase, folderDepth, folderParent} from './folders';
import LibraryGrid, {
    FILE_GROUP, PARTICLE_GROUP, SCRIPT_GROUP, canMoveFolder, isPseudoGroup,
    type GridHandle, type GridSection, type SectionHandlers, type TileMods
} from './LibraryGrid';
import LibraryTree, {folderMenuItems, type AssetDragPayload} from './LibraryTree';
import LibraryDetails, {LibraryMulti} from './LibraryDetails';
import {exportAll, exportEntries, exportEntry, exportFolder} from './exportAssets';
import {
    bindDock, createFolder, currentTargetId, deleteEntry, dissolveFolder, entriesInFolder,
    importCatalogueItem, importFiles, libraryIdOfUsage, locateUsage, moveEntries, moveEntry,
    moveFolderInto, openInEditor, removeFolder, removeFolderDeep, renameEntry, renameFolder,
    replaceEntryFile, subfoldersOf, targetChoices, usageBaseName, useEntriesIn, useInTarget
} from './library';
import {
    setLibraryPref, useLibraryPrefs, type LibraryFilter, type LibrarySort, type LibraryView
} from './prefs';
import {
    collapseFolders, expandAllFolders, expandPath, saveScrollTop, savedScrollTop, setFolder,
    setQuery, setSelectedId, setSelection, toggleExpanded, toggleSelected,
    useLibrarySession, type FolderScope
} from './session';
import {onSnippetDropHover} from './snippets';
import {assetOf, thumbUrl} from './thumbs';
import {useLibrary, usagesOf, type EntryView} from './useLibrary';
import './library.css';
import {t as i18nT, tm} from '@/i18n';

/**
 * 「资源」面板：作品级的造型 / 声音 / 文件一张表。
 *
 * 数据在 useLibrary（VM 快照）、临时状态在 session、习惯在 prefs —— 面板本身不是
 * keepMounted 的，切标签就卸载，组件里只留真正一次性的东西（菜单、对话框、退场集合）。
 *
 * 键盘表挂在面板根（tabIndex=0）的 onKeyDown 上，不挂 window：Ctrl+F 不能抢画板和
 * 浏览器的查找，Esc 消费掉才不会让 DockRoot 退出最大化。输入框内的按键一律放行。
 *
 * ```
 * ←→↑↓ / Home / End   挪锚点        Shift+同键     从锚点扩选到这里
 * Ctrl/⌘+点            加减一个       Shift+点        从锚点连选到这里
 * Ctrl/⌘+A            全选当前视图   Esc            清搜索 → 清选中
 * Enter 打开   Ctrl+Enter 用到当前角色   空格 大预览 / 试听
 * F2 重命名    Delete 删除（多选就是整批；Mac 上 Backspace 也算）   Ctrl+F 搜索   ContextMenu / Shift+F10 菜单
 * 焦点在左边文件夹树的一行上时，F2 / Delete 改的是那个文件夹（和右键菜单同一条路）
 * ```
 */

const LEAVE_MS = 180;

const IMAGE_ACCEPT = 'image/svg+xml,image/png,image/jpeg,image/bmp,image/gif,.svg,.png,.jpg,.jpeg,.bmp,.gif';
const SOUND_ACCEPT = 'audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/wave,.mp3,.wav';

const SORT_LABEL: Record<LibrarySort, string> = {name: tm('按名称'), type: tm('按类型'), uses: tm('按引用')};
const FILTER_LABEL: Record<LibraryFilter, string> = {
    all: tm('全部'), image: tm('图片'), sound: tm('声音'), script: tm('片段'), particle: tm('粒子'), file: tm('文件')
};
const FILTERS: LibraryFilter[] = ['all', 'image', 'sound', 'script', 'particle', 'file'];

/**
 * 详情贴右边的门槛，和 library.css 里的容器查询对齐；JS 只用它决定「详情走弹层还是贴
 * 右边」。两个数是一条**迟滞带**：宽到 900 才进，窄到 890 以下才出。
 */
const DETAILS_INLINE_IN = 900;
const DETAILS_INLINE_OUT = 890;

/** 多选时确认框里列几条；再多只报总数。 */
const CONFIRM_ROWS = 8;

/** 没在拖时的空集合，identity 固定 —— 每次给一个新的空 Set 等于让全部瓦片重画。 */
const NO_IDS: ReadonlySet<string> = new Set<string>();

const TYPE_ORDER: Record<EntryView['type'], number> = {image: 0, sound: 1, file: 2, script: 3, particle: 4};

/** 只读投影（Gandi 文件、代码片段）：没有用法，也不能替换文件或「用到角色」。 */
const isProjection = (e: EntryView): boolean => e.type === 'file' || e.type === 'script' || e.type === 'particle';

const byName = (a: EntryView, b: EntryView): number =>
    a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric: true, sensitivity: 'base'});

const sortEntries = (list: EntryView[], sort: LibrarySort): EntryView[] => {
    const out = list.slice();
    if (sort === 'type') {
        out.sort((a, b) => (TYPE_ORDER[a.type] - TYPE_ORDER[b.type]) || byName(a, b));
    } else if (sort === 'uses') {
        // 引用多的在前；文件没有引用数，排最后。
        out.sort((a, b) => ((b.uses ?? -1) - (a.uses ?? -1)) || byName(a, b));
    } else {
        out.sort(byName);
    }
    return out;
};

/**
 * 分段的顺序：文件夹按树序，然后未归类，最后是文件和片段。
 *
 * 后两个不是文件夹，是只读投影，进不了文件夹也接不住拖放，所以排在真文件夹后面。
 */
const groupKeyOf = (e: EntryView): string => {
    if (e.type === 'file') {
        return FILE_GROUP;
    }
    if (e.type === 'particle') {
        return PARTICLE_GROUP;
    }
    return e.type === 'script' ? SCRIPT_GROUP : e.folder;
};

/** 删粒子时说一句还有几处在用它：删掉之后那些地方不再出粒子。 */
const particleDeleteNote = (entryId: string): string => {
    const n = particleUseCount(entryId);
    return n ?
        i18nT('仍有 {n} 处在使用，删除后这些位置将不再发射粒子', {n}) :
        i18nT('粒子将从作品中移除');
};

const wait = (ms: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, ms));

/**
 * 多选拖动的浮影：一摞卡片加「N 项」。
 *
 * 和 `dnd.ts` 里那张单条的一个道理 —— 浏览器拍的是元素**现在的样子**，所以它得真在
 * 文档里、真渲染出来（摆在视口外），拍完下一个 tick 摘掉。
 */
const setManyGhost = (e: React.DragEvent, n: number): void => {
    try {
        const ghost = document.createElement('div');
        ghost.className = 'lib-ghost is-many';
        const count = document.createElement('div');
        count.className = 'lib-ghost-count';
        count.textContent = String(n);
        const name = document.createElement('div');
        name.className = 'lib-ghost-name';
        name.textContent = i18nT('{n} 项', {n});
        ghost.append(count, name);
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, 42, 30);
        window.setTimeout(() => ghost.remove(), 0);
    } catch {
        // 造不出浮影就用浏览器默认的，拖动本身不受影响。
    }
};

/* ---- 大预览（空格） ---------------------------------------------------------- */

const Lightbox: React.FC<{entry: EntryView; url: string; onClose: () => void}> = ({entry, url, onClose}) => {
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose]);
    return createPortal(
        <div className="lib-lightbox" onClick={onClose} role="presentation">
            <img src={url} alt={entry.name} />
            <div className="lib-lightbox-name">{entry.name}</div>
        </div>,
        document.body
    );
};

/* ---- 紧凑模式的详情弹层 ---------------------------------------------------------- */

/**
 * 面板窄于 900 时详情走这里。portal 到 body（container-type 会把 fixed 关进面板），
 * 但 React 事件仍沿组件树冒泡：Esc 由面板根的键盘表接住。挂上来先拿焦点，键盘才
 * 落在弹层里而不是后面的网格上。
 */
const DetailsPop: React.FC<{label: string; onClose: () => void; children: React.ReactNode}> =
    ({label, onClose, children}) => {
        const box = useRef<HTMLDivElement>(null);
        useEffect(() => {
            box.current?.focus({preventScroll: true});
        }, []);
        return createPortal(
            <div className="lib-pop-backdrop" onMouseDown={onClose} role="presentation">
                <div
                    ref={box}
                    className="lib-pop"
                    role="dialog"
                    aria-label={label}
                    tabIndex={-1}
                    onMouseDown={e => e.stopPropagation()}
                >{children}</div>
            </div>,
            document.body
        );
    };

/* ---- 面板 ------------------------------------------------------------------ */

const LibraryPanel: React.FC = () => {
    const dock = useDock();
    const snapshot = useLibrary();
    const session = useLibrarySession();
    const prefs = useLibraryPrefs();
    const {currentId: currentSceneId} = useScenes();
    const deferredQuery = useDeferredValue(session.query);

    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    /*
     * 改名的文件夹，外加「在哪儿改」：树和网格段头都能开输入框，两个同时挂就是两个
     * autoFocus 抢焦点。
     */
    const [renamingFolder, setRenamingFolder] =
        useState<{path: string; at: 'tree' | 'grid'} | null>(null);
    const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
    const [dragIds, setDragIds] = useState<ReadonlySet<string>>(NO_IDS);
    const [playingId, setPlayingId] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<React.ComponentProps<typeof ConfirmDialog> | null>(null);
    const [picker, setPicker] = useState<'costume' | 'backdrop' | 'sound' | null>(null);
    const [lightbox, setLightbox] = useState<EntryView | null>(null);
    const [detailsPop, setDetailsPop] = useState<string | null>(null);
    const [flashUses, setFlashUses] = useState(0);
    const [detailsInline, setDetailsInline] = useState(false);
    /** 正在问「这个非空文件夹怎么删」。 */
    const [folderDel, setFolderDel] = useState<{path: string; mode: 'lift' | 'purge'} | null>(null);

    const root = useRef<HTMLDivElement>(null);
    const grid = useRef<GridHandle>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const importInput = useRef<HTMLInputElement>(null);
    const replaceInput = useRef<HTMLInputElement>(null);
    const replaceFor = useRef<string | null>(null);

    // 动作层不在 React 里，开面板要借 dock。
    useEffect(() => {
        bindDock(dock);
        return () => bindDock(null);
    }, [dock]);

    /*
     * 宽度：只用来决定详情走弹层还是贴右边，样式本身由容器查询管。
     *
     * **存的是结论不是像素**，而且取整加迟滞。从前这里 `setWidth(contentRect.width)` 再
     * 拿 `width > 900` 去判断，两处都要命：`contentRect.width` 是分数，浮窗里指针一动
     * dock 就重排，量到的宽度每帧差那么零点几像素 —— 于是面板宽度正好在 900 附近时
     * `detailsInline` 每帧翻一次，右边整列挂了又卸，那 120ms 的进场淡入每帧
     * 重放一遍，看上去就是「鼠标一动详情栏狂闪」；就算没跨界，分数变化本身也让整个面板
     * （树 + 网格 + 详情）每帧重渲染一次。取整把抖动吃掉，10px 的迟滞带让跨界必须是
     * 真的拖动了窗口。
     */
    useLayoutEffect(() => {
        const el = root.current;
        if (!el || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        let raf = 0;
        const apply = (w: number): void => {
            const px = Math.round(w);
            setDetailsInline(on => (on ? px >= DETAILS_INLINE_OUT : px >= DETAILS_INLINE_IN));
        };
        const ro = new ResizeObserver(entries => {
            const w = entries[0]?.contentRect.width ?? el.clientWidth;
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => apply(w));
        });
        ro.observe(el);
        apply(el.clientWidth);
        return () => {
            ro.disconnect();
            cancelAnimationFrame(raf);
        };
    }, []);

    /*
     * 拖着一段积木悬在面板上。那是 Blockly 的指针手势，收不到 dragover / drop，所以位置由
     * library/snippets 跟着指针自己算，这里只管亮不亮。
     */
    const [snipOver, setSnipOver] = useState(false);
    useEffect(() => onSnippetDropHover(setSnipOver), []);

    /* ---- 列表 ---- */

    /** 有没有在筛：筛的时候空段自动藏起来（除非正选着它）。 */
    const filtering = prefs.filter !== 'all' || prefs.unusedOnly || !!deferredQuery.trim();

    const filtered = useMemo(() => {
        const q = deferredQuery.trim().toLowerCase();
        return snapshot.entries.filter(e => {
            if (prefs.filter !== 'all' && e.type !== prefs.filter) {
                return false;
            }
            if (prefs.unusedOnly && (isProjection(e) || e.uses !== 0)) {
                return false;
            }
            if (q && !e.name.toLowerCase().includes(q) && !e.folder.toLowerCase().includes(q)) {
                return false;
            }
            return true;
        });
    }, [snapshot.entries, prefs.filter, prefs.unusedOnly, deferredQuery]);

    /**
     * 分段：所有文件夹（含空的、含子文件夹）各一段，然后未归类，最后文件。
     *
     * `ordered` 是展平的显示顺序，`sections` 只标每段占哪一截 —— 网格照展平下标分批，
     * 所以分多少段都不影响首屏成本。**折叠的段不往展平数组里放**：不挂就是不花钱，
     * 键盘导航也就自然跳过它。
     */
    const {ordered, sections} = useMemo(() => {
        const sorted = sortEntries(filtered, prefs.sort);
        const own = new Map<string, EntryView[]>();
        for (const e of sorted) {
            const key = groupKeyOf(e);
            const list = own.get(key);
            if (list) {
                list.push(e);
            } else {
                own.set(key, [e]);
            }
        }
        const flat: EntryView[] = [];
        const out: GridSection[] = [];
        // 整个库都空（连文件夹都没有）：什么段都不画，让网格去说「还没有资源」。
        const bare = snapshot.entries.length === 0 && snapshot.folders.length === 0;
        if (!snapshot.available || bare) {
            return {ordered: flat, sections: out};
        }
        const {folders} = snapshot;
        // 含子孙在内、显示中的条数。folders 是父在前的树序，倒着走一遍就能往上加。
        const total = new Map<string, number>();
        for (const path of folders) {
            total.set(path, own.get(path)?.length ?? 0);
        }
        for (let i = folders.length - 1; i >= 0; i--) {
            const parent = folderParent(folders[i]);
            if (parent) {
                total.set(parent, (total.get(parent) ?? 0) + (total.get(folders[i]) ?? 0));
            }
        }
        const push = (key: string, title: string, depth: number, count: number,
            isFolder: boolean): void => {
            const collapsed = session.collapsed.has(key);
            const start = flat.length;
            if (!collapsed) {
                flat.push(...(own.get(key) ?? []));
            }
            out.push({
                key,
                title,
                depth,
                start,
                end: flat.length,
                count,
                collapsed,
                isFolder,
                current: session.folder === key
            });
        };
        // 折叠一段就连它的子段一起收起来，跟左树一个意思。
        let skip: string | null = null;
        for (const path of folders) {
            if (skip !== null) {
                if (path.startsWith(`${skip}/`)) {
                    continue;
                }
                skip = null;
            }
            const count = total.get(path) ?? 0;
            if (filtering && count === 0 && session.folder !== path) {
                continue;
            }
            if (session.collapsed.has(path)) {
                skip = path;
            }
            push(path, folderBase(path), folderDepth(path) - 1, count, true);
        }
        const loose = own.get('')?.length ?? 0;
        if (!filtering || loose > 0 || session.folder === '') {
            push('', i18nT('未归类'), 0, loose, false);
        }
        const files = own.get(FILE_GROUP)?.length ?? 0;
        if (snapshot.counts.file > 0 && (!filtering || files > 0)) {
            push(FILE_GROUP, i18nT('文件'), 0, files, false);
        }
        const scripts = own.get(SCRIPT_GROUP)?.length ?? 0;
        if (snapshot.counts.script > 0 && (!filtering || scripts > 0)) {
            push(SCRIPT_GROUP, i18nT('片段'), 0, scripts, false);
        }
        const particles = own.get(PARTICLE_GROUP)?.length ?? 0;
        if (snapshot.counts.particle > 0 && (!filtering || particles > 0)) {
            push(PARTICLE_GROUP, i18nT('粒子'), 0, particles, false);
        }
        return {ordered: flat, sections: out};
    }, [filtered, filtering, prefs.sort, snapshot, session.collapsed, session.folder]);

    /*
     * 折叠和选中不进这个键：它们只该换内容，不该把滚动位置甩回顶上 —— 「点左树跳到
     * 那一段」正是靠滚动位置活着的。
     */
    const filterKey = `${prefs.filter}|${prefs.unusedOnly ? 1 : 0}|${prefs.sort}|${prefs.view}|${
        deferredQuery.trim().toLowerCase()}`;

    const selected = session.selectedId ? snapshot.byId.get(session.selectedId) ?? null : null;
    const selectedUsages = useMemo(
        () => (selected && !isProjection(selected) ? usagesOf(selected.id) : []),
        // 快照版本变了用法才可能变。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [selected?.id, snapshot.version]
    );

    /** 选中的那些，按当前显示顺序 —— 批量动作、详情栏、拖动都照这个顺序来。 */
    const chosen = useMemo(
        () => ordered.filter(e => session.selection.has(e.id)),
        [ordered, session.selection]
    );
    const multi = chosen.length > 1;

    /*
     * 选中集合只装**当前看得见的**：条目被别处删了、换了筛选、折叠了一段，选中里那些
     * 就该掉出去 —— 否则「删除选中」会连着看不见的一起删，键盘也会从看不见的地方出发。
     */
    useEffect(() => {
        if (!snapshot.available || session.selection.size === 0) {
            return;
        }
        const visible = new Set(ordered.map(e => e.id));
        let stale = false;
        for (const id of session.selection) {
            if (!visible.has(id)) {
                stale = true;
                break;
            }
        }
        if (stale) {
            setSelection(session.selectedId, [...session.selection].filter(id => visible.has(id)));
        }
    }, [ordered, snapshot, session.selection, session.selectedId]);

    // 退场集合里已经不在的就清掉。
    useEffect(() => {
        setLeaving(prev => {
            const next = new Set([...prev].filter(id => snapshot.byId.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, [snapshot]);

    /*
     * 选中一个文件夹 = 跳过去：展开它并把那一段滚到眼前，而**不是**把网格切成只看
     * 一层。
     *
     * 直接点段头的那次不跳：那一段本来就在指针底下，再滚一下只会让人晕。记的是「刚点
     * 的是哪一段」而不是一个布尔 —— 点了一段已经选中的会走不到这个 effect（folder 没
     * 变），布尔就会一直亮着，把下一次真正的跳转吃掉。
     */
    const clickedSection = useRef<string | null>(null);
    const lastJump = useRef<FolderScope>(session.folder);
    /*
     * 这一次 folder 变是新建、改名、移动顺带的，不是人去选的：只保证那一段看得见，
     * 不把它顶到最上面 —— 改名框就在原地，整片一滚像是文件夹瞬移到了顶部（#525）。
     * 由 `softly` 在同一个事件里设上，下面那条每次提交都清的 effect 收尾，不会留到下一次。
     */
    const softJump = useRef(false);
    const softly = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
        softJump.current = true;
        return fn(...args);
    };
    useEffect(() => {
        if (lastJump.current === session.folder) {
            return;
        }
        lastJump.current = session.folder;
        if (clickedSection.current === session.folder) {
            clickedSection.current = null;
            return;
        }
        if (session.folder === 'all') {
            grid.current?.element()?.scrollTo({top: 0});
            return;
        }
        expandPath(session.folder);
        grid.current?.scrollToSection(session.folder, softJump.current ? 'nearest' : 'top');
    }, [session.folder]);
    useEffect(() => {
        softJump.current = false;
    });

    /* ---- 选中（文件管理器那套） ---- */

    /**
     * Shift 扩选的另一端。
     *
     * 锚点（`session.selectedId`）在扩选期间不动，动的是这一头 —— 一路 Shift+↓ 之后再
     * Shift+↑ 要能把区间收回来，只有锚点一个位置是记不住的。
     */
    const leadId = useRef<string | null>(null);
    /**
     * 平点一个**已经在选中集里**的瓦片：先不收拢，等松手（`onClick`）再说。
     *
     * 按下去就收拢的话，拖一组东西的第一下就把这一组拆散了 —— 文件管理器都是等松手。
     */
    const collapseTo = useRef<string | null>(null);

    const idsOf = (list: EntryView[]): string[] => list.map(e => e.id);

    /** 从锚点到 `id` 的连续一段，按当前展平顺序（跨段也算）。 */
    const selectRange = (id: string): void => {
        const to = ordered.findIndex(e => e.id === id);
        if (to < 0) {
            return;
        }
        const anchorAt = session.selectedId ?
            ordered.findIndex(e => e.id === session.selectedId) : -1;
        const from = anchorAt < 0 ? to : anchorAt;
        const [lo, hi] = from <= to ? [from, to] : [to, from];
        leadId.current = id;
        setSelection(ordered[from].id, idsOf(ordered.slice(lo, hi + 1)));
    };

    const selectTile = (id: string, mods?: TileMods): void => {
        collapseTo.current = null;
        leadId.current = id;
        if (mods?.ctrl) {
            toggleSelected(id);
            return;
        }
        if (mods?.shift) {
            selectRange(id);
            return;
        }
        if (session.selection.has(id) && session.selection.size > 1) {
            // 右键要对着整个选中集，所以它连「等松手再收拢」都不排。
            collapseTo.current = mods?.right ? null : id;
            return;
        }
        setSelectedId(id);
    };

    const clickTile = (id: string, mods: TileMods): void => {
        if (collapseTo.current === id && !mods.ctrl && !mods.shift) {
            setSelectedId(id);
        }
        collapseTo.current = null;
    };

    /* ---- 试听 ---- */

    const stopSound = useCallback(() => {
        stopPreview();
        setPlayingId(null);
    }, []);

    /*
     * 试听走 `libraries/preview`，**不是 `<audio>`**。
     *
     * 作品里的 wav 有相当一部分是 ADPCM（从内置声音库加进来的就有近一半是），浏览器
     * 认不出来，`<audio>` 只会静悄悄地 `error` —— 看上去就是「点了没反应」。那边先试
     * 浏览器原生解码，失败再走 VM 自带的 ADPCM 解码器，顺便跟内置素材库那边共用
     * 「同时只响一个」。
     */
    const togglePlay = useCallback((entry: EntryView) => {
        if (playingId === entry.id) {
            stopSound();
            return;
        }
        stopSound();
        const bytes: Uint8Array | null = assetOf(entry)?.data ?? null;
        if (!entry.assetId || !bytes || !bytes.length) {
            toast.warn(entry.pending ? i18nT('素材尚未下载') : i18nT('素材文件缺失'));
            return;
        }
        setPlayingId(entry.id);
        void playPreview(entry.assetId, () => bytes, () => setPlayingId(now =>
            (now === entry.id ? null : now))).then(result => {
            if (result === 'fail') {
                setPlayingId(now => (now === entry.id ? null : now));
                toast.warn('这个声音放不出来');
            }
        });
    }, [playingId, stopSound]);

    useEffect(() => () => stopPreview(), []);

    /* ---- 菜单 ---- */

    /*
     * 菜单上一次开在哪。
     *
     * ContextMenu 选中一项时先 onClose 再 onClick，所以二级菜单要打开的那一刻，
     * state 里的一级菜单已经是 null 了 —— 位置记在这里，二级菜单才不会掉到左上角。
     */
    const lastMenuAt = useRef({x: 16, y: 16});
    const openMenuAt = useCallback((x: number, y: number, items: ContextMenuItem[]) => {
        lastMenuAt.current = {x, y};
        setMenu({x, y, items, scope: 'library'});
    }, []);

    const openMenuUnder = useCallback((el: HTMLElement | null, items: ContextMenuItem[]) => {
        const box = el?.getBoundingClientRect();
        openMenuAt(box ? box.left : 16, box ? box.bottom + 2 : 16, items);
    }, [openMenuAt]);

    const openMenu = useCallback((e: React.MouseEvent, items: ContextMenuItem[]) => {
        e.preventDefault();
        e.stopPropagation();
        // 触屏长按派发的 contextmenu 也带坐标；只有真正的键盘触发才是 0,0。
        if (e.clientX === 0 && e.clientY === 0 && e.currentTarget) {
            openMenuUnder(e.currentTarget as HTMLElement, items);
            return;
        }
        openMenuAt(e.clientX, e.clientY, items);
    }, [openMenuAt, openMenuUnder]);

    /** 原地换成二级菜单：位置不动，项换掉。 */
    const swapMenu = (items: ContextMenuItem[]): void => {
        setMenu({...lastMenuAt.current, items, scope: 'library'});
    };

    /** 「用到角色…」的二级菜单。`ids` 是一条或一整批（多选）。 */
    const useInMenuItems = (ids: string[]): ContextMenuItem[] => {
        const choices = targetChoices();
        if (!choices.length) {
            return [{label: i18nT('没有角色'), disabled: true, onClick: () => undefined}];
        }
        return choices.map(t => ({
            label: t.label,
            onClick: () => {
                if (ids.length === 1) {
                    void useInTarget(ids[0], t.id);
                    return;
                }
                void useEntriesIn(ids, t.id).then(n => {
                    if (n) {
                        toast.success(i18nT('已添加 {n} 项到「{label}」', {label: t.label, n}));
                    }
                });
            }
        }));
    };

    /** 「移到文件夹…」的二级菜单。都已经在某个文件夹里的那一项会灰掉。 */
    const moveMenuItems = (ids: string[]): ContextMenuItem[] => {
        const here = (folder: string): boolean =>
            ids.every(id => snapshot.byId.get(id)?.folder === folder);
        const move = (folder: string): void => {
            if (ids.length === 1) {
                moveEntry(ids[0], folder);
            } else {
                moveEntries(ids, folder);
            }
            expandPath(folder);
        };
        const items: ContextMenuItem[] = [{
            label: i18nT('未归类'),
            disabled: here(''),
            onClick: () => move('')
        }];
        for (const path of snapshot.folders) {
            const depth = folderDepth(path) - 1;
            items.push({
                label: `${'　'.repeat(depth)}${folderBase(path)}`,
                disabled: here(path),
                onClick: () => move(path)
            });
        }
        items.push({
            label: i18nT('新建文件夹并移入'),
            border: true,
            onClick: () => {
                const made = createFolder('');
                if (made) {
                    move(made);
                    setFolder(made);
                }
            }
        });
        return items;
    };

    const showUsages = (entry: EntryView): void => {
        setSelectedId(entry.id);
        if (detailsInline) {
            setFlashUses(n => n + 1);
        } else {
            setDetailsPop(entry.id);
        }
    };

    /** 选中集里的哪些能进文件夹 / 能加到角色（只读投影不能）。 */
    const movableChosen = (): EntryView[] => chosen.filter(e => !isProjection(e));

    /** 右键落在选中集里的任一项：菜单说的是整批。 */
    const multiMenu = (): ContextMenuItem[] => {
        const movable = idsOf(movableChosen());
        return [
            {
                label: i18nT('应用到角色…'),
                disabled: !movable.length,
                onClick: () => swapMenu(useInMenuItems(movable))
            },
            {
                label: i18nT('移动到文件夹…'),
                disabled: !movable.length,
                onClick: () => swapMenu(moveMenuItems(movable))
            },
            {
                label: i18nT('导出'),
                hint: i18nT('{length} 项', {length: chosen.length}),
                onClick: () => void exportEntries(chosen)
            },
            {
                label: i18nT('删除'),
                dangerous: true,
                border: true,
                hint: i18nT('{length} 项', {length: chosen.length}),
                onClick: () => askDeleteMany(chosen)
            }
        ];
    };

    const entryMenu = (entry: EntryView): ContextMenuItem[] => {
        // 右键一个已经选中的 = 对整个选中集；右键没选中的那次 mousedown 已经把集合换成它了。
        if (multi && session.selection.has(entry.id)) {
            return multiMenu();
        }
        if (entry.type === 'script') {
            return [
                {label: i18nT('放进工作区'), onClick: () => void openInEditor(entry)},
                ...(!detailsInline ? [{label: i18nT('详情'), onClick: () => setDetailsPop(entry.id)}] : []),
                {label: i18nT('重命名'), border: true, hint: 'F2', onClick: () => setRenamingId(entry.id)},
                {label: i18nT('导出'), onClick: () => exportEntry(entry)},
                {label: i18nT('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => askDelete(entry)}
            ];
        }
        if (entry.type === 'particle') {
            return [
                {label: i18nT('在粒子编辑器中打开'), onClick: () => void openInEditor(entry)},
                ...(!detailsInline ? [{label: i18nT('详情'), onClick: () => setDetailsPop(entry.id)}] : []),
                {label: i18nT('重命名'), border: true, hint: 'F2', onClick: () => setRenamingId(entry.id)},
                {label: i18nT('创建副本'), onClick: () => {
                    const made = duplicateParticleEntry(entry.id);
                    if (made) {
                        setSelectedId(`particle:${made}`);
                    }
                }},
                {label: i18nT('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => askDelete(entry)}
            ];
        }
        if (entry.type === 'file') {
            return [
                {label: i18nT('在文件编辑器中打开'), onClick: () => void openInEditor(entry)},
                ...(!detailsInline ? [{label: i18nT('详情'), onClick: () => setDetailsPop(entry.id)}] : []),
                {label: i18nT('重命名'), border: true, hint: 'F2', onClick: () => setRenamingId(entry.id)},
                {label: i18nT('导出'), onClick: () => exportEntry(entry)},
                {label: i18nT('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => askDelete(entry)}
            ];
        }
        const uses = entry.uses ?? 0;
        return [
            {label: i18nT('应用到角色…'), onClick: () => swapMenu(useInMenuItems([entry.id]))},
            {label: i18nT('查看引用'), hint: i18nT('{uses} 处', {uses}), onClick: () => showUsages(entry)},
            ...(!detailsInline ? [{label: i18nT('详情'), onClick: () => setDetailsPop(entry.id)}] : []),
            {label: i18nT('重命名'), border: true, hint: 'F2', onClick: () => setRenamingId(entry.id)},
            {label: i18nT('移动到文件夹…'), onClick: () => swapMenu(moveMenuItems([entry.id]))},
            {label: i18nT('替换文件…'), disabled: session.replacing.has(entry.id), onClick: () => askReplace(entry)},
            {
                label: i18nT('导出'),
                disabled: entry.broken || entry.pending,
                onClick: () => exportEntry(entry)
            },
            {
                label: entry.type === 'image' ? i18nT('在画板中打开') : i18nT('在声音编辑器中打开'),
                disabled: entry.broken || entry.pending,
                onClick: () => void openInEditor(entry)
            },
            {label: i18nT('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => askDelete(entry)}
        ];
    };

    const newChildFolder = (parent: string, at: 'tree' | 'grid'): void => {
        const made = createFolder(parent);
        if (made) {
            expandPath(parent);
            // 选中它就会跳过去；只滚到看得见为止，已经在眼前就不动。
            softly(setFolder)(made);
            setRenamingFolder({path: made, at});
        }
    };

    /** 文件夹里有多少东西（含子孙的条目 + 子文件夹）。 */
    const folderLoad = (path: string): {entries: number; folders: number} => ({
        entries: snapshot.counts.byFolder.get(path) ?? 0,
        folders: snapshot.folders.filter(f => f.startsWith(`${path}/`)).length
    });

    /** 删一个文件夹（右键「删除」和 Delete 键共用）：空的直接删；不空的问一句「里面的怎么办」，绝不闷头连内容一起删。 */
    const deleteFolder = (path: string): void => {
        const load = folderLoad(path);
        if (load.entries + load.folders === 0) {
            removeFolder(path);
            return;
        }
        setFolderDel({path, mode: 'lift'});
    };

    const folderMenu = (path: string, at: 'tree' | 'grid'): ContextMenuItem[] => {
        const load = folderLoad(path);
        const n = load.entries + load.folders;
        return [
            {label: i18nT('新建子文件夹'), onClick: () => newChildFolder(path, at)},
            {label: i18nT('重命名'), hint: 'F2', onClick: () => setRenamingFolder({path, at})},
            {
                label: i18nT('移动到文件夹…'),
                onClick: () => swapMenu(moveFolderMenuItems(path))
            },
            {
                // 连子文件夹一起，zip 里保留这一层层的结构。
                label: i18nT('导出文件夹'),
                hint: load.entries ? i18nT('{entries} 项', {entries: load.entries}) : undefined,
                disabled: !load.entries,
                onClick: () => void exportFolder(path)
            },
            {
                label: i18nT('删除'),
                dangerous: true,
                border: true,
                hint: n ? i18nT('{n} 项', {n}) : 'Delete',
                onClick: () => deleteFolder(path)
            }
        ];
    };

    const moveFolderMenuItems = (path: string): ContextMenuItem[] => {
        const items: ContextMenuItem[] = [{
            label: i18nT('未归类'),
            disabled: !canMoveFolder(path, ''),
            onClick: () => softly(moveFolderInto)(path, '')
        }];
        for (const target of snapshot.folders) {
            items.push({
                label: `${'　'.repeat(folderDepth(target) - 1)}${folderBase(target)}`,
                disabled: !canMoveFolder(path, target),
                onClick: () => softly(moveFolderInto)(path, target)
            });
        }
        return items;
    };

    const blankMenu = (): ContextMenuItem[] => [
        {label: i18nT('导入本地文件'), onClick: () => importInput.current?.click()},
        {label: i18nT('Scratch 素材库'), onClick: () => swapMenu(pickerMenuItems())},
        {
            label: i18nT('导出全部'),
            border: true,
            hint: snapshot.entries.length ? i18nT('{length} 项', {length: snapshot.entries.length}) : undefined,
            disabled: !snapshot.entries.length,
            onClick: () => void exportAll()
        },
        {
            label: i18nT('新建文件夹'),
            border: true,
            onClick: () => {
                const parent = session.folder === 'all' || isPseudoGroup(session.folder) ?
                    '' : session.folder;
                newChildFolder(parent, 'grid');
            }
        },
        {
            // 打开粒子编辑器的起始页：从预设或空白新建
            label: i18nT('新建粒子…'),
            onClick: () => openParticleStart(dock)
        }
    ];

    const pickerMenuItems = (): ContextMenuItem[] => [
        {label: i18nT('造型'), onClick: () => setPicker('costume')},
        {label: i18nT('背景'), onClick: () => setPicker('backdrop')},
        {label: i18nT('声音'), onClick: () => setPicker('sound')}
    ];

    const importMenu = (): ContextMenuItem[] => [
        {label: i18nT('本地文件'), onClick: () => importInput.current?.click()},
        {label: i18nT('Scratch 素材库'), onClick: () => swapMenu(pickerMenuItems())}
    ];

    const sortMenu = (): ContextMenuItem[] => (['name', 'type', 'uses'] as LibrarySort[]).map(s => ({
        label: i18nT(SORT_LABEL[s]),
        hint: prefs.sort === s ? i18nT('当前') : undefined,
        disabled: prefs.sort === s,
        onClick: () => setLibraryPref('sort', s)
    }));

    /** 全展开时按钮说「全部折叠」，反之说「全部展开」；有一段开着就还算展开。 */
    const allCollapsed = sections.length > 0 && sections.every(s => s.collapsed);

    const toggleAllSections = (): void => {
        if (allCollapsed) {
            expandAllFolders();
            return;
        }
        collapseFolders([...snapshot.folders, '', FILE_GROUP, SCRIPT_GROUP, PARTICLE_GROUP]);
    };

    /** 矮条模式：chips 和视图收进这个菜单。 */
    const moreMenu = (): ContextMenuItem[] => [
        {
            label: allCollapsed ? i18nT('全部展开') : i18nT('全部折叠'),
            onClick: toggleAllSections
        },
        ...FILTERS.map(f => ({
            border: f === 'all',
            label: FILTER_LABEL[f],
            hint: prefs.filter === f ? i18nT('当前') : undefined,
            disabled: prefs.filter === f,
            onClick: () => setLibraryPref('filter', f)
        })),
        {
            label: i18nT('未使用 · {unused}', {unused: snapshot.counts.unused}),
            border: true,
            hint: prefs.unusedOnly ? i18nT('开') : undefined,
            onClick: () => setLibraryPref('unusedOnly', !prefs.unusedOnly)
        },
        {
            label: i18nT('网格'),
            border: true,
            hint: prefs.view === 'grid' ? i18nT('当前') : undefined,
            disabled: prefs.view === 'grid',
            onClick: () => setLibraryPref('view', 'grid')
        },
        {
            label: i18nT('列表'),
            hint: prefs.view === 'list' ? i18nT('当前') : undefined,
            disabled: prefs.view === 'list',
            onClick: () => setLibraryPref('view', 'list')
        }
    ];

    /* ---- 删除 / 替换 ---- */

    /** 「前 8 条 + 等 N 项」，删除确认里到处都是这个形状。 */
    const listRows = (rows: ConfirmRow[], total: number, unit: string): ConfirmRow[] => {
        const out = rows.slice(0, CONFIRM_ROWS);
        if (total > CONFIRM_ROWS) {
            out.push({label: i18nT('等 {total} {unit}', {total, unit})});
        }
        return out;
    };

    const askDelete = (entry: EntryView): void => {
        const usages = isProjection(entry) ? [] : usagesOf(entry.id);
        const rows = listRows(usages.map(u => ({
            label: `${u.isStage ? i18nT('舞台') : u.targetName} · ${usageBaseName(u.name)}`,
            hint: u.sceneId && currentSceneId && u.sceneId !== currentSceneId ?
                (u.sceneName ?? undefined) : undefined
        })), usages.length, i18nT('处'));
        setConfirm({
            title: i18nT('删除「{name}」？', {name: entry.name}),
            body: usages.length ? undefined :
                (isProjection(entry)
                    ? (entry.type === 'script' ? i18nT('片段将从作品中移除') :
                        (entry.type === 'particle' ? particleDeleteNote(entry.id) : i18nT('文件将从作品中移除')))
                    : undefined),
            list: rows.length ? rows : undefined,
            check: usages.length ? {label: i18nT('同时从这些角色移除'), defaultChecked: true, required: true} : undefined,
            okLabel: i18nT('删除'),
            danger: true,
            onOk: checked => {
                setConfirm(null);
                void performDelete(entry, checked);
            },
            onCancel: () => setConfirm(null)
        });
    };

    /** 先放退场动画再叫 VM；VM 拒绝（还有用法、只剩一个造型）就把瓦片放回来。 */
    const performDelete = async (entry: EntryView, detach: boolean): Promise<void> => {
        // 删之前先把选中挪到邻居，删完焦点和详情才有地方去。
        const at = ordered.findIndex(e => e.id === entry.id);
        const neighbour = at >= 0 ? (ordered[at + 1] ?? ordered[at - 1] ?? null) : null;
        if (playingId === entry.id) {
            stopSound();
        }
        setLeaving(prev => new Set(prev).add(entry.id));
        await wait(LEAVE_MS);
        const result = await deleteEntry(entry.id, detach);
        if (!result || !result.removed) {
            setLeaving(prev => {
                const next = new Set(prev);
                next.delete(entry.id);
                return next;
            });
            return;
        }
        if (session.selectedId === entry.id) {
            setSelectedId(neighbour ? neighbour.id : null);
        }
        if (detailsPop === entry.id) {
            setDetailsPop(null);
        }
        refocus();
    };

    /** 瓦片卸掉之后焦点会掉到 body 上，下一下键盘就没地方去了。 */
    const refocus = (): void => {
        window.setTimeout(() => {
            const active = document.activeElement;
            if (active === document.body || (root.current?.contains(active) ?? false)) {
                root.current?.focus({preventScroll: true});
            }
        }, 0);
    };

    /* ---- 批量删除 ---- */

    const askDeleteMany = (list: EntryView[]): void => {
        if (list.length === 0) {
            return;
        }
        if (list.length === 1) {
            askDelete(list[0]);
            return;
        }
        const used = list.filter(e => !isProjection(e) && (e.uses ?? 0) > 0);
        setConfirm({
            title: i18nT('删除这 {length} 项？', {length: list.length}),
            body: used.length ? i18nT('其中 {length} 项仍被角色使用', {length: used.length}) : undefined,
            list: listRows(list.map(e => ({
                label: e.name,
                hint: e.folder ? folderBase(e.folder) : undefined
            })), list.length, i18nT('项')),
            check: used.length ?
                {label: i18nT('同时从角色移除'), defaultChecked: true, required: true} : undefined,
            okLabel: i18nT('删除 {length} 项', {length: list.length}),
            danger: true,
            onOk: checked => {
                setConfirm(null);
                void performDeleteMany(list, checked);
            },
            onCancel: () => setConfirm(null)
        });
    };

    /** 一批一起退场，再逐条叫 VM（`remove` 是异步的，没有批量接口）。 */
    const performDeleteMany = async (list: EntryView[], detach: boolean): Promise<void> => {
        const ids = new Set(list.map(e => e.id));
        // 删完选中落到这一批后面第一个还活着的条目上，后面没有了就往前找。
        const lastAt = ordered.findIndex(e => e.id === list[list.length - 1].id);
        const after = ordered.slice(lastAt + 1).find(e => !ids.has(e.id)) ??
            ordered.slice(0, Math.max(0, lastAt)).reverse().find(e => !ids.has(e.id)) ?? null;
        if (playingId && ids.has(playingId)) {
            stopSound();
        }
        setLeaving(prev => new Set([...prev, ...ids]));
        await wait(LEAVE_MS);
        const stuck: string[] = [];
        for (const entry of list) {
            const result = await deleteEntry(entry.id, detach);
            if (!result || !result.removed) {
                stuck.push(entry.id);
            }
        }
        if (stuck.length) {
            setLeaving(prev => {
                const next = new Set(prev);
                for (const id of stuck) {
                    next.delete(id);
                }
                return next;
            });
        }
        setSelection(after ? after.id : null, after ? [after.id] : []);
        if (detailsPop && ids.has(detailsPop)) {
            setDetailsPop(null);
        }
        refocus();
    };

    /* ---- 删文件夹（非空的要先问怎么处置里面的） ---- */

    const folderDelInfo = useMemo(() => {
        if (!folderDel) {
            return null;
        }
        const inside = entriesInFolder(folderDel.path);
        const subs = subfoldersOf(folderDel.path);
        const rows: ConfirmRow[] = [
            ...subs.map(f => ({label: folderBase(f), hint: i18nT('文件夹')})),
            ...inside.map(e => ({label: e.name, hint: e.type === 'sound' ? i18nT('声音') : i18nT('图片')}))
        ];
        return {
            inside,
            subs,
            total: rows.length,
            rows: listRows(rows, rows.length, i18nT('项')),
            used: inside.some(e => (e.uses ?? 0) > 0)
        };
        // 快照变了里面的东西才可能变。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [folderDel?.path, snapshot.version]);

    const runFolderDelete = (checked: boolean): void => {
        if (!folderDel) {
            return;
        }
        const {path, mode} = folderDel;
        setFolderDel(null);
        if (mode === 'lift') {
            dissolveFolder(path);
            return;
        }
        void removeFolderDeep(path, checked).then(() => refocus());
    };

    const askReplace = (entry: EntryView): void => {
        const input = replaceInput.current;
        if (!input || isProjection(entry)) {
            return;
        }
        replaceFor.current = entry.id;
        input.accept = entry.type === 'image' ? IMAGE_ACCEPT : SOUND_ACCEPT;
        input.click();
    };

    const onReplaceFile = (file: File): void => {
        const id = replaceFor.current;
        replaceFor.current = null;
        const entry = id ? snapshot.byId.get(id) : null;
        if (!entry) {
            return;
        }
        const n = usagesOf(entry.id).length;
        setConfirm({
            title: i18nT('替换「{name}」？', {name: entry.name}),
            body: n
                ? (entry.type === 'image'
                    ? i18nT('{n} 处引用将同步更新，旋转中心按比例换算', {n})
                    : i18nT('{n} 处引用将同步更新', {n}))
                : i18nT('替换后原文件不再保留'),
            okLabel: i18nT('替换'),
            onOk: () => {
                setConfirm(null);
                void replaceEntryFile(entry.id, file);
            },
            onCancel: () => setConfirm(null)
        });
    };

    /* ---- 打开 / 用到 ---- */

    const openEntry = useCallback((entry: EntryView) => {
        if (entry.type === 'sound') {
            togglePlay(entry);
            return;
        }
        void openInEditor(entry);
    }, [togglePlay]);

    /** 双击瓦片：宽面板直接打开；窄面板开详情弹层（那里才有全部动作）。 */
    const onTileOpen = useCallback((entry: EntryView) => {
        if (detailsInline) {
            openEntry(entry);
        } else {
            setSelectedId(entry.id);
            setDetailsPop(entry.id);
        }
    }, [detailsInline, openEntry]);

    /** Ctrl+Enter：把选中的加到当前角色（多选就是一整批）。 */
    const useInCurrent = (list: EntryView[]): void => {
        const ids = idsOf(list.filter(e => !isProjection(e)));
        if (!ids.length) {
            return;
        }
        const targetId = currentTargetId();
        if (!targetId) {
            toast.warn('先选一个角色');
            return;
        }
        if (ids.length === 1) {
            void useInTarget(ids[0], targetId);
            return;
        }
        void useEntriesIn(ids, targetId).then(n => {
            if (n) {
                toast.success(i18nT('已添加 {n} 项到当前角色', {n}));
            }
        });
    };

    /* ---- 键盘 ---- */

    // 键盘挪选中：把它滚进来（瓦片可能刚挂出来，等一帧）。
    const scrollPending = useRef<string | null>(null);

    /**
     * 挪锚点（`extend` = Shift：锚点不动，动的是另一头，选中的是两头之间那一段）。
     */
    const moveSelection = (delta: number, absolute?: number, extend?: boolean): void => {
        if (!ordered.length) {
            return;
        }
        const anchorAt = session.selectedId ?
            ordered.findIndex(e => e.id === session.selectedId) : -1;
        const leadAt = leadId.current ? ordered.findIndex(e => e.id === leadId.current) : -1;
        const from = extend ? (leadAt < 0 ? anchorAt : leadAt) : anchorAt;
        let next: number;
        if (absolute !== undefined) {
            next = absolute;
        } else if (from < 0) {
            next = 0;
        } else {
            next = from + delta;
        }
        next = Math.max(0, Math.min(ordered.length - 1, next));
        grid.current?.ensureShown(next);
        scrollPending.current = ordered[next].id;
        leadId.current = ordered[next].id;
        if (!extend) {
            setSelectedId(ordered[next].id);
            return;
        }
        const a = anchorAt < 0 ? next : anchorAt;
        const [lo, hi] = a <= next ? [a, next] : [next, a];
        setSelection(ordered[a].id, idsOf(ordered.slice(lo, hi + 1)));
    };
    /*
     * 滚到刚挪过去的那一个。不比对 `selectedId` —— Shift 扩选时锚点根本不动，动的是
     * 另一头。瓦片还没挂出来（刚补的批次）就等下一次渲染再试。
     */
    useEffect(() => {
        const id = scrollPending.current;
        if (!id) {
            return;
        }
        const el = grid.current?.tileElement(id);
        if (!el) {
            return;
        }
        scrollPending.current = null;
        el.scrollIntoView({block: 'nearest', inline: 'nearest'});
    });

    const onKeyDown = (e: React.KeyboardEvent): void => {
        const target = e.target as HTMLElement;
        // 详情弹层开着：只收 Esc（关它），别的键归弹层自己。
        if (detailsPop) {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDetailsPop(null);
                root.current?.focus({preventScroll: true});
            }
            return;
        }
        const inInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
        // 焦点在工具条 / 树 / 详情的按钮上：Enter 和空格是它自己的，不能变成「打开选中项」。
        if (!inInput && (target.tagName === 'BUTTON' || target.tagName === 'SELECT')) {
            return;
        }
        if (inInput) {
            // 搜索框里的 Esc：有字清字，没字把焦点还给面板。其余一律放行。
            if (e.key === 'Escape' && target === searchInput.current) {
                e.preventDefault();
                e.stopPropagation();
                if (session.query) {
                    setQuery('');
                } else {
                    target.blur();
                    root.current?.focus({preventScroll: true});
                }
            }
            return;
        }
        // 菜单开着时键盘归它（它自己收 Esc）。
        if (menu) {
            return;
        }
        // 焦点在文件夹树的一行上：F2 / Delete 是对这个文件夹的。
        const folderRow = target.closest<HTMLElement>('[data-lib-folder]');
        if (folderRow && (isRenameKey(e) || isDeleteKey(e))) {
            const path = folderRow.dataset.libFolder ?? '';
            if (isRenameKey(e)) {
                setRenamingFolder({path, at: 'tree'});
            } else {
                deleteFolder(path);
            }
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        const cols = grid.current?.columns() ?? 1;
        const sel = selected;
        const ext = e.shiftKey;
        switch (e.key) {
        case 'ArrowRight':
            moveSelection(1, undefined, ext);
            break;
        case 'ArrowLeft':
            moveSelection(-1, undefined, ext);
            break;
        case 'ArrowDown':
            moveSelection(cols, undefined, ext);
            break;
        case 'ArrowUp':
            moveSelection(-cols, undefined, ext);
            break;
        case 'Home':
            moveSelection(0, 0, ext);
            break;
        case 'End':
            moveSelection(0, ordered.length - 1, ext);
            break;
        case 'Enter':
            if (!sel) {
                return;
            }
            if (e.ctrlKey || e.metaKey) {
                useInCurrent(multi ? chosen : [sel]);
            } else {
                openEntry(sel);
            }
            break;
        case ' ':
            if (!sel) {
                return;
            }
            if (sel.type === 'sound') {
                togglePlay(sel);
            } else if (sel.type === 'image' && !sel.broken && !sel.pending) {
                setLightbox(sel);
            } else {
                return;
            }
            break;
        case 'F2':
            // 改名一次只能改一个：多选时改锚点那一个，选中集不动。
            if (!sel) {
                return;
            }
            setRenamingId(sel.id);
            break;
        case 'Delete':
        case 'Backspace':
            // Backspace 只在 Mac 上算删除（规矩见 ui/listKeys.ts）
            if (!isDeleteKey(e)) {
                return;
            }
            if (multi) {
                askDeleteMany(chosen);
            } else if (sel) {
                askDelete(sel);
            } else {
                return;
            }
            break;
        case 'Escape':
            // 先清搜索，再清选中 —— 两件事都没有就放行，让 Esc 归 DockRoot。
            if (session.query) {
                setQuery('');
            } else if (session.selection.size) {
                setSelectedId(null);
            } else {
                return;
            }
            break;
        case 'a':
        case 'A':
            if (!(e.ctrlKey || e.metaKey) || !ordered.length) {
                return;
            }
            setSelection(session.selectedId ?? ordered[0].id, idsOf(ordered));
            break;
        case 'f':
        case 'F':
            if (!(e.ctrlKey || e.metaKey)) {
                return;
            }
            searchInput.current?.focus();
            searchInput.current?.select();
            break;
        case 'ContextMenu':
            if (!sel) {
                return;
            }
            openMenuUnder(grid.current?.tileElement(sel.id) ?? null, entryMenu(sel));
            break;
        case 'F10':
            if (!e.shiftKey || !sel) {
                return;
            }
            openMenuUnder(grid.current?.tileElement(sel.id) ?? null, entryMenu(sel));
            break;
        default:
            return;
        }
        // 消费掉：否则 DockRoot 会把 Esc 当成「退出最大化」。
        e.preventDefault();
        e.stopPropagation();
    };

    /* ---- 拖放 ---- */

    /**
     * 拖一个已经选中的瓦片 = 拖整个选中集。
     *
     * 载荷、每一类的空标记都由 `startLibraryDrag` 写（手上按住的那条排在 `entryId`
     * 上，整批在 `entryIds` 里）；这里只把浮影换成一摞卡片 —— 单条那张浮影是
     * `dnd.ts` 造的，多选时最后一次 `setDragImage` 说了算。
     */
    const startDrag = (e: React.DragEvent, entry: EntryView): void => {
        collapseTo.current = null;
        const many = session.selection.has(entry.id) && multi ? chosen : [entry];
        const ids = idsOf(many);
        startLibraryDrag(e, entry, ids);
        setDragIds(new Set(ids));
        if (many.length > 1) {
            setManyGhost(e, many.length);
        }
    };

    const onDragStart = useCallback((e: React.DragEvent, entry: EntryView) => {
        latest.current?.startDrag(e, entry);
    }, []);

    const onDragEnd = useCallback(() => setDragIds(NO_IDS), []);

    const onDropUsageOnFolder = (payload: AssetDragPayload, folder: string): void => {
        const id = libraryIdOfUsage(payload.fromTargetId, payload.kind, payload.index);
        if (!id) {
            toast.info('这个造型还没进库');
            return;
        }
        moveEntry(id, folder);
        expandPath(folder);
    };

    /** 导入落到哪里：选中的那一段；文件 / 片段段不是文件夹，按根算。 */
    const currentFolder = session.folder === 'all' || isPseudoGroup(session.folder) ?
        '' : session.folder;

    const onDropFiles = useCallback((files: File[], folder?: string) => {
        void importFiles(files, folder ?? currentFolder);
    }, [currentFolder]);

    /** 瓦片 / 用法落到某一段：移进那个文件夹，并把它展开好让人看见结果。 */
    const onDropEntryInFolder = (ids: string[], folder: string): void => {
        if (ids.length === 1) {
            moveEntry(ids[0], folder);
        } else if (ids.length) {
            moveEntries(ids, folder);
        }
        expandPath(folder);
    };

    /**
     * 一个文件夹里（含子文件夹）的所有条目。
     *
     * 拖文件夹的时候要把它们一起写进载荷，好让资源库外面的落点一次收下整个文件夹。
     * 读的是**整份快照**而不是网格里那份 entries：网格里只有展开着的，而人多半是
     * 拖一个折叠着的文件夹。文件和片段是只读投影，没有文件夹，天然不会被选上。
     */
    const folderEntries = useCallback((path: string) => {
        const prefix = path + '/';
        return snapshot.entries.filter(e =>
            e.folder === path || e.folder.startsWith(prefix));
    }, [snapshot.entries]);

    const sectionOn: SectionHandlers = {
        onToggle: toggleExpanded,
        onSelect: key => {
            clickedSection.current = key;
            setFolder(key);
        },
        onMenu: (e, key) => {
            if (!key || isPseudoGroup(key)) {
                // 未归类 / 文件 / 片段不是文件夹，没有改名删除那一套，给空白处那份菜单。
                openMenu(e, blankMenu());
                return;
            }
            clickedSection.current = key;
            setFolder(key);
            openMenu(e, folderMenu(key, 'grid'));
        },
        onNewChild: key => newChildFolder(key, 'grid'),
        onRenameCommit: (key, name) => {
            setRenamingFolder(null);
            softly(renameFolder)(key, name);
        },
        onRenameCancel: () => setRenamingFolder(null),
        onDropEntry: onDropEntryInFolder,
        onDropUsage: onDropUsageOnFolder,
        onDropFolder: softly(moveFolderInto),
        folderEntries,
        onToggleAll: toggleAllSections,
        allCollapsed
    };

    /*
     * 给瓦片的回调要稳定：菜单内容依赖当前状态，闭包每次渲染都是新的，直接传下去会让
     * 六十个 memo 过的瓦片在每次选中变化时全部重画。事件触发时再从 latest 里取最新的。
     */
    const latest = useRef<{
        entryMenu: (entry: EntryView) => ContextMenuItem[];
        blankMenu: () => ContextMenuItem[];
        sortMenu: () => ContextMenuItem[];
        useInMenuItems: (ids: string[]) => ContextMenuItem[];
        moveMenuItems: (ids: string[]) => ContextMenuItem[];
        selectTile: (id: string, mods?: TileMods) => void;
        clickTile: (id: string, mods: TileMods) => void;
        startDrag: (e: React.DragEvent, entry: EntryView) => void;
        askDelete: (entry: EntryView) => void;
        askDeleteMany: (list: EntryView[]) => void;
        askReplace: (entry: EntryView) => void;
        togglePlay: (entry: EntryView) => void;
        movableChosen: () => EntryView[];
        chosen: EntryView[];
    } | null>(null);
    latest.current = {
        entryMenu, blankMenu, sortMenu, useInMenuItems, moveMenuItems,
        selectTile, clickTile, startDrag,
        askDelete, askDeleteMany, askReplace, togglePlay, movableChosen, chosen
    };

    const onTileSelect = useCallback((id: string, mods?: TileMods) => {
        latest.current?.selectTile(id, mods);
    }, []);
    const onTileClick = useCallback((id: string, mods: TileMods) => {
        latest.current?.clickTile(id, mods);
    }, []);
    const onBlankClick = useCallback(() => setSelectedId(null), []);

    const onTileMenu = useCallback((e: React.MouseEvent, entry: EntryView) => {
        openMenu(e, latest.current?.entryMenu(entry) ?? []);
    }, [openMenu]);
    const onTileMore = useCallback((e: React.MouseEvent, entry: EntryView) => {
        openMenuUnder(e.currentTarget as HTMLElement, latest.current?.entryMenu(entry) ?? []);
    }, [openMenuUnder]);
    const onBlankMenu = useCallback((e: React.MouseEvent) => {
        openMenu(e, latest.current?.blankMenu() ?? []);
    }, [openMenu]);
    const onSortMenu = useCallback((e: React.MouseEvent) => {
        openMenuUnder(e.currentTarget as HTMLElement, latest.current?.sortMenu() ?? []);
    }, [openMenuUnder]);
    const onRenameCommit = useCallback((id: string, name: string) => {
        setRenamingId(null);
        renameEntry(id, name);
        root.current?.focus({preventScroll: true});
    }, []);
    const onRenameCancel = useCallback(() => {
        setRenamingId(null);
        root.current?.focus({preventScroll: true});
    }, []);

    /* ---- 详情 ---- */

    const popEntry = detailsPop ? snapshot.byId.get(detailsPop) ?? null : null;
    const popUsages = useMemo(
        () => (popEntry && !isProjection(popEntry) ? usagesOf(popEntry.id) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [popEntry?.id, snapshot.version]
    );

    /*
     * 详情栏正在画的是谁。
     *
     * 贴右边那份和窄面板的弹层那份**永远只有一个开着**（弹层只在 !detailsInline 时出现），
     * 所以「当前详情条目」就是一个。记在 ref 里是为了让下面那一排回调**引用稳定** ——
     * 每次渲染现造闭包的话，`LibraryDetails` 外面那层 memo 一次也不会命中，等于白包。
     */
    const shown = useRef<EntryView | null>(null);
    shown.current = detailsInline ? selected : popEntry;

    const onDetailsRename = useCallback((name: string) => {
        const entry = shown.current;
        if (entry) {
            renameEntry(entry.id, name);
        }
    }, []);
    const onDetailsLocate = useCallback((u: Parameters<typeof locateUsage>[0]) => {
        setDetailsPop(null);
        locateUsage(u);
    }, []);
    const onDetailsUseIn = useCallback((e: React.MouseEvent) => {
        const entry = shown.current;
        if (entry) {
            openMenuUnder(e.currentTarget as HTMLElement, latest.current?.useInMenuItems([entry.id]) ?? []);
        }
    }, [openMenuUnder]);
    const onDetailsReplace = useCallback(() => {
        const entry = shown.current;
        if (entry) {
            latest.current?.askReplace(entry);
        }
    }, []);
    const onDetailsExport = useCallback(() => {
        const entry = shown.current;
        if (entry) {
            exportEntry(entry);
        }
    }, []);
    const onDetailsOpen = useCallback(() => {
        const entry = shown.current;
        setDetailsPop(null);
        if (entry) {
            void openInEditor(entry);
        }
    }, []);
    const onDetailsDelete = useCallback(() => {
        const entry = shown.current;
        if (entry) {
            latest.current?.askDelete(entry);
        }
    }, []);
    const onDetailsPlay = useCallback(() => {
        const entry = shown.current;
        if (entry) {
            latest.current?.togglePlay(entry);
        }
    }, []);

    const detailsFor = (entry: EntryView, usages: typeof selectedUsages): React.ReactNode => (
        <LibraryDetails
            entry={entry}
            usages={usages}
            currentSceneId={currentSceneId}
            replacing={session.replacing.has(entry.id)}
            flash={flashUses}
            playing={playingId === entry.id}
            onRename={onDetailsRename}
            onLocate={onDetailsLocate}
            onUseInMenu={onDetailsUseIn}
            onReplace={onDetailsReplace}
            onExport={onDetailsExport}
            onOpen={onDetailsOpen}
            onDelete={onDetailsDelete}
            onTogglePlay={onDetailsPlay}
        />
    );

    /* 多选那一份同理：三个入口都从 latest 取当下的选中集。 */
    const onMultiUseIn = useCallback((e: React.MouseEvent) => {
        const items = latest.current?.useInMenuItems(idsOf(latest.current.movableChosen())) ?? [];
        openMenuUnder(e.currentTarget as HTMLElement, items);
    }, [openMenuUnder]);
    const onMultiMove = useCallback((e: React.MouseEvent) => {
        const items = latest.current?.moveMenuItems(idsOf(latest.current.movableChosen())) ?? [];
        openMenuUnder(e.currentTarget as HTMLElement, items);
    }, [openMenuUnder]);
    const onMultiExport = useCallback(() => {
        void exportEntries(latest.current?.chosen ?? []);
    }, []);
    const onMultiDelete = useCallback(() => {
        latest.current?.askDeleteMany(latest.current.chosen);
    }, []);

    /* ---- 文案 ---- */

    /** 工具条左端那个下拉说的是「跳到哪一段」，不再是「只看哪一层」。 */
    const scopeTitle = session.folder === 'all' ? i18nT('全部资源') :
        (session.folder === '' ? i18nT('未归类') :
            (session.folder === FILE_GROUP ? i18nT('文件') :
                (session.folder === SCRIPT_GROUP ? i18nT('片段') :
                    (session.folder === PARTICLE_GROUP ? i18nT('粒子') : folderBase(session.folder)))));
    const scopeCount = session.folder === 'all' ?
        snapshot.counts.image + snapshot.counts.sound :
        (snapshot.counts.byFolder.get(session.folder) ?? 0);

    const emptyNode = (
        <div className="lib-empty">
            {!snapshot.available ? (
                <>
                    <div>{i18nT('资源库尚未就绪')}</div>
                    <div className="lib-empty-note">{i18nT('打开作品后，此处将列出全部造型、声音和文件')}</div>
                </>
            ) : snapshot.entries.length === 0 ? (
                <>
                    <div>{i18nT('暂无资源')}</div>
                    <div className="lib-empty-note">{i18nT('把图片或声音拖到这里，或点右上角「导入」')}</div>
                </>
            ) : (
                <div>{i18nT('没有符合条件的资源')}</div>
            )}
        </div>
    );

    const pickerItems: LibraryItem[] = picker === 'sound' ? SOUNDS : (picker === 'backdrop' ? BACKDROPS : COSTUMES);
    // 大预览和瓦片同一个 objectURL。
    const lightboxUrl = lightbox ? thumbUrl(lightbox) : null;

    return (
        <div
            ref={root}
            className={`lib${snipOver ? ' is-snippet-drop' : ''}`}
            data-snippet-drop=""
            tabIndex={0}
            aria-label={i18nT('资源')}
            aria-activedescendant={selected ? `lib-tile-${selected.id}` : undefined}
            onKeyDown={onKeyDown}
        >
            <div className="lib-bar">
                <div className="lib-bar-a">
                    <button
                        type="button"
                        className="lib-folder-dd"
                        title={i18nT('文件夹')}
                        onClick={e => openMenuUnder(
                            e.currentTarget,
                            folderMenuItems(snapshot, session.folder, setFolder, () => {
                                const made = createFolder('');
                                if (made) {
                                    setFolder(made);
                                }
                            })
                        )}
                    >
                        <FileIcon folder="closed" size={14} />
                        <span className="lib-folder-dd-name">{scopeTitle}</span>
                        <span className="lib-folder-dd-n">{scopeCount}</span>
                        {icons.caret}
                    </button>
                    <label className="lib-search">
                        {icons.search}
                        <input
                            ref={searchInput}
                            value={session.query}
                            placeholder={i18nT('搜索资源…')}
                            aria-label={i18nT('搜索资源')}
                            spellCheck={false}
                            onChange={e => setQuery(e.target.value)}
                        />
                        {session.query ? (
                            <button
                                type="button"
                                className="lib-search-clear"
                                aria-label={i18nT('清空')}
                                onClick={() => {
                                    setQuery('');
                                    searchInput.current?.focus();
                                }}
                            >{icons.close}</button>
                        ) : null}
                    </label>
                    <div className="lib-bar-spacer" />
                    <div className="lib-import">
                        <button type="button" title={i18nT('导入本地文件')} onClick={() => importInput.current?.click()}>
                            {icons.import}{i18nT('导入')}
                        </button>
                        <button
                            type="button"
                            className="lib-import-caret"
                            title={i18nT('导入…')}
                            aria-label={i18nT('导入菜单')}
                            onClick={e => openMenuUnder(e.currentTarget.parentElement, importMenu())}
                        >{icons.caret}</button>
                    </div>
                    <button
                        type="button"
                        className="lib-tool lib-more-btn"
                        title={i18nT('筛选和视图')}
                        aria-label={i18nT('筛选和视图')}
                        onClick={e => openMenuUnder(e.currentTarget, moreMenu())}
                    >{icons.more}</button>
                </div>
                <div className="lib-bar-b">
                    <div className="lib-chips" role="radiogroup" aria-label={i18nT('类型')}>
                        {FILTERS.map(f => (
                            <button
                                key={f}
                                type="button"
                                role="radio"
                                aria-checked={prefs.filter === f}
                                className={`lib-chip${prefs.filter === f ? ' is-on' : ''}`}
                                onClick={() => setLibraryPref('filter', f)}
                            >{FILTER_LABEL[f]}</button>
                        ))}
                    </div>
                    <span className="lib-sep" />
                    <button
                        type="button"
                        className={`lib-chip lib-chip-unused${prefs.unusedOnly ? ' is-on' : ''}`}
                        aria-pressed={prefs.unusedOnly}
                        title={i18nT('仅显示未被任何角色使用的')}
                        onClick={() => setLibraryPref('unusedOnly', !prefs.unusedOnly)}
                    >{i18nT('未使用 · {unused}', {unused: snapshot.counts.unused})}</button>
                    <div className="lib-bar-spacer" />
                    <div className="lib-views" role="radiogroup" aria-label={i18nT('视图')}>
                        {(['grid', 'list'] as LibraryView[]).map(v => (
                            <button
                                key={v}
                                type="button"
                                role="radio"
                                aria-checked={prefs.view === v}
                                className={`lib-tool${prefs.view === v ? ' is-on' : ''}`}
                                title={v === 'grid' ? i18nT('网格') : i18nT('列表')}
                                aria-label={v === 'grid' ? i18nT('网格') : i18nT('列表')}
                                onClick={() => setLibraryPref('view', v)}
                            >{v === 'grid' ? icons.grid : icons.list}</button>
                        ))}
                    </div>
                </div>
            </div>

            <div className="lib-body">
                <LibraryTree
                    snapshot={snapshot}
                    folder={session.folder}
                    collapsed={session.collapsed}
                    renamingPath={renamingFolder?.at === 'tree' ? renamingFolder.path : null}
                    onSelect={setFolder}
                    onToggle={toggleExpanded}
                    onNewFolder={() => newChildFolder('', 'tree')}
                    onFolderMenu={(e, path) => openMenu(e, folderMenu(path, 'tree'))}
                    onRenameCommit={(path, name) => {
                        setRenamingFolder(null);
                        softly(renameFolder)(path, name);
                    }}
                    onRenameCancel={() => setRenamingFolder(null)}
                    onDropEntry={onDropEntryInFolder}
                    onDropUsage={onDropUsageOnFolder}
                    onDropFolder={softly(moveFolderInto)}
                    folderEntries={folderEntries}
                />
                <LibraryGrid
                    ref={grid}
                    entries={ordered}
                    sections={sections}
                    sectionOn={sectionOn}
                    renamingFolder={renamingFolder?.at === 'grid' ? renamingFolder.path : null}
                    scopeTitle={i18nT('全部资源')}
                    scopeCount={filtered.length}
                    view={prefs.view}
                    sortLabel={i18nT(SORT_LABEL[prefs.sort])}
                    onSortMenu={onSortMenu}
                    filterKey={filterKey}
                    selectedId={session.selectedId}
                    selection={session.selection}
                    renamingId={renamingId}
                    leaving={leaving}
                    dragId={null}
                    dragIds={dragIds}
                    playingId={playingId}
                    onSelect={onTileSelect}
                    onClick={onTileClick}
                    onBlankClick={onBlankClick}
                    onOpen={onTileOpen}
                    onRenameStart={setRenamingId}
                    onRenameCommit={onRenameCommit}
                    onRenameCancel={onRenameCancel}
                    onMenu={onTileMenu}
                    onMore={onTileMore}
                    onBlankMenu={onBlankMenu}
                    onDragStart={onDragStart}
                    onDragEnd={onDragEnd}
                    onDropFiles={onDropFiles}
                    onScroll={saveScrollTop}
                    initialScrollTop={savedScrollTop()}
                    empty={emptyNode}
                />
                {detailsInline && multi ? (
                    <LibraryMulti
                        entries={chosen}
                        onUseInMenu={onMultiUseIn}
                        onMoveMenu={onMultiMove}
                        onExport={onMultiExport}
                        onDelete={onMultiDelete}
                    />
                ) : null}
                {detailsInline && !multi && selected ? detailsFor(selected, selectedUsages) : null}
                {detailsInline && !multi && !selected ? (
                    <div className="lib-side">
                        <div className="lib-empty">
                            <div className="lib-empty-note">{i18nT('选择一项以查看详情')}</div>
                        </div>
                    </div>
                ) : null}
            </div>

            <input
                ref={importInput}
                type="file"
                multiple
                accept={`${IMAGE_ACCEPT},${SOUND_ACCEPT}`}
                hidden
                onChange={e => {
                    const files = Array.from(e.target.files ?? []);
                    // 清掉，同一个文件再选一次也能触发。
                    e.target.value = '';
                    if (files.length) {
                        void importFiles(files, currentFolder);
                    }
                }}
            />
            <input
                ref={replaceInput}
                type="file"
                hidden
                onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                        onReplaceFile(file);
                    }
                }}
            />

            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            {confirm ? <ConfirmDialog {...confirm} /> : null}
            {folderDel && folderDelInfo ? (
                /*
                 * 非空文件夹要两个明确的出口，默认那个不丢东西。
                 *
                 * 换出口时**不**给 ConfirmDialog 换 key：重挂一次会把焦点从单选钮抢到
                 * 「确定」上，方向键就走不动了。代价是勾选框的初值只在挂载那一刻定 ——
                 * 所以它写的是 `defaultChecked: false` + `required`：危险那条出口必须
                 * 亲手勾一下才点得下去，这正合适。
                 */
                <ConfirmDialog
                    title={i18nT('删除文件夹「{p}」？', {p: folderBase(folderDel.path)})}
                    body={
                        <div className="lib-choice" role="radiogroup" aria-label={i18nT('文件夹内容的处理方式')}>
                            <label className="lib-choice-row">
                                <input
                                    type="radio"
                                    name="lib-folder-del"
                                    checked={folderDel.mode === 'lift'}
                                    onChange={() => setFolderDel(f => (f && {...f, mode: 'lift'}))}
                                />
                                <span>{i18nT('将内容移至上一层')}</span>
                            </label>
                            <label className="lib-choice-row is-danger">
                                <input
                                    type="radio"
                                    name="lib-folder-del"
                                    checked={folderDel.mode === 'purge'}
                                    onChange={() => setFolderDel(f => (f && {...f, mode: 'purge'}))}
                                />
                                <span>{i18nT('同时删除其中的 {total} 项', {total: folderDelInfo.total})}</span>
                            </label>
                        </div>
                    }
                    list={folderDelInfo.rows}
                    check={folderDel.mode === 'purge' && folderDelInfo.used ?
                        {label: i18nT('同时从角色移除'), defaultChecked: false, required: true} : undefined}
                    okLabel={folderDel.mode === 'purge' ?
                        i18nT('删除 {total} 项', {total: folderDelInfo.total}) : i18nT('移出并删除文件夹')}
                    danger={folderDel.mode === 'purge'}
                    onOk={runFolderDelete}
                    onCancel={() => setFolderDel(null)}
                />
            ) : null}
            {lightbox && lightboxUrl ? (
                <Lightbox entry={lightbox} url={lightboxUrl} onClose={() => setLightbox(null)} />
            ) : null}
            {popEntry && !detailsInline ? (
                <DetailsPop label={popEntry.name} onClose={() => setDetailsPop(null)}>
                    {detailsFor(popEntry, popUsages)}
                </DetailsPop>
            ) : null}
            {picker ? (
                <LibraryPicker
                    title={picker === 'sound' ? i18nT('声音') : (picker === 'backdrop' ? i18nT('背景') : i18nT('造型'))}
                    items={pickerItems}
                    showThumbnails={picker !== 'sound'}
                    keepOpen
                    // 返回 Promise：picker 等它落地再说「已加入资源库」，null 就不说（错误这边已 toast）。
                    onPick={item => importCatalogueItem(item, currentFolder)}
                    onClose={() => setPicker(null)}
                />
            ) : null}
        </div>
    );
};

export default LibraryPanel;
