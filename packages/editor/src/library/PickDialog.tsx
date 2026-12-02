import React, {
    useCallback, useDeferredValue, useEffect, useMemo, useRef, useState
} from 'react';
import {createPortal} from 'react-dom';
import {useDock} from '@/dock/DockContext';
import {moveAsset} from '@/files/assets';
import {icons} from './bits';
import {compareFolders} from './folders';
import LibraryGrid, {type GridHandle, type TileMods} from './LibraryGrid';
import {importFiles, indexOfItem, kindOfFile, useInTarget} from './library';
import {getLibrarySession, setSelectedId as selectInPanel} from './session';
import {getLibrarySnapshot, useLibrary, type EntryView} from './useLibrary';
import './library.css';
import {t, tm} from '@/i18n';

/**
 * 「从资源库选一项加到这个角色」的弹框。
 *
 * 造型条和声音条的「添加」菜单里各有一条通向这里。它和 `libraries/LibraryPicker`
 * （Scratch 官方素材库）是两码事：那边是从网上的目录里下一份新素材，这边是把**这个
 * 作品里已经有的**一条拿来再用一次 —— 加进来的是一个引用，改一处两边都变。
 *
 * 网格整个借 `LibraryGrid`（资源面板用的同一个）：分批挂载、进视口才要缩略图、FLIP、
 * 按文件夹分组的标题、瓦片样式全都现成。这里只把它用不上的两个入口（排序、瓦片上的
 * 「更多」）用 CSS 收起来 —— 另写一套瓦片就等于让两处的缩略图、角标、空态各活各的。
 *
 * portal 到 body：调用它的面板根上有 `container-type`，留在子树里 `position: fixed`
 * 会被关进面板的盒子。
 */

export interface LibraryPickProps {
    type: 'image' | 'sound';
    targetId: string;
    /** 加进哪个文件夹（造型条的当前文件夹）；缺省根目录 */
    folder?: string;
    onClose: () => void;
    /** 加进角色之后回调（一次加了几个时是最后那个），调用方可以选中新来的那一个 */
    onPicked?: (r: {entryId: string; itemId: string; index: number}) => void;
}

const WORD: Record<LibraryPickProps['type'], string> = {image: tm('造型'), sound: tm('声音')};
const SCOPE: Record<LibraryPickProps['type'], string> = {image: tm('全部图片'), sound: tm('全部声音')};

const ACCEPT: Record<LibraryPickProps['type'], string> = {
    image: 'image/svg+xml,image/png,image/jpeg,image/bmp,image/gif,.svg,.png,.jpg,.jpeg,.bmp,.gif',
    sound: 'audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/wave,.mp3,.wav'
};

/*
 * 网格要的几个「这里用不上」的口子。放模块级而不是每次渲染现写：LibraryGrid 把它们
 * 拼成一个对象喂给 memo 过的瓦片，换一个新函数就是让全部瓦片重画一次。
 */
const NOOP = (): void => undefined;
const NO_DEFAULT = (e: React.SyntheticEvent): void => e.preventDefault();
const NONE = new Set<string>();

const byName = (a: EntryView, b: EntryView): number =>
    a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric: true, sensitivity: 'base'});

/** 分组顺序：文件夹按树序，「未归类」排最后。 */
const compareGroups = (a: string, b: string): number => {
    if (a === b) {
        return 0;
    }
    if (a === '' || b === '') {
        return a === '' ? 1 : -1;
    }
    return compareFolders(a, b);
};

const LibraryPick: React.FC<LibraryPickProps> = ({type, targetId, folder, onClose, onPicked}) => {
    const dock = useDock();
    const snapshot = useLibrary();
    const [query, setQuery] = useState('');
    const deferredQuery = useDeferredValue(query);
    /** 锚点：键盘走到哪、Shift 连选从哪起。 */
    const [chosenId, setChosenId] = useState<string | null>(null);
    /** Ctrl / Shift 点出来的一批；空的时候就是只选着锚点那一个。 */
    const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
    /** 正在加：按钮灰掉，别让人连点两次加进来两份。 */
    const [busy, setBusy] = useState(false);
    /* 拦连点要在同一个 tick 里生效，state 那份要等下一次渲染才看得见。 */
    const adding = useRef(false);

    const grid = useRef<GridHandle>(null);
    const search = useRef<HTMLInputElement>(null);
    const filePick = useRef<HTMLInputElement>(null);

    const {ordered, grouped, groupCounts} = useMemo(() => {
        const needle = deferredQuery.trim().toLowerCase();
        const list = snapshot.entries.filter(e =>
            e.type === type && (!needle || e.name.toLowerCase().includes(needle)));
        list.sort(byName);
        const counts = new Map<string, number>();
        // 全在根目录时不画分组标题：一条「未归类 · 12 项」是白占一行。
        if (!list.some(e => e.folder)) {
            return {ordered: list, grouped: false, groupCounts: counts};
        }
        const buckets = new Map<string, EntryView[]>();
        for (const e of list) {
            const got = buckets.get(e.folder);
            if (got) {
                got.push(e);
            } else {
                buckets.set(e.folder, [e]);
            }
        }
        const flat: EntryView[] = [];
        for (const key of [...buckets.keys()].sort(compareGroups)) {
            const items = buckets.get(key) as EntryView[];
            counts.set(key, items.length);
            flat.push(...items);
        }
        return {ordered: flat, grouped: true, groupCounts: counts};
    }, [snapshot.entries, type, deferredQuery]);

    const chosen = chosenId ? ordered.find(e => e.id === chosenId) ?? null : null;
    /** 要加进去的那几个，按网格里的顺序。 */
    const toAdd = useMemo(() => {
        const many = ordered.filter(e => picked.has(e.id));
        return many.length ? many : chosen ? [chosen] : [];
    }, [ordered, picked, chosen]);
    const selection = useMemo(() => new Set(toAdd.map(e => e.id)), [toAdd]);

    const onSelect = useCallback((id: string, mods?: TileMods): void => {
        if (mods?.shift && chosenId) {
            const a = ordered.findIndex(e => e.id === chosenId);
            const b = ordered.findIndex(e => e.id === id);
            if (a >= 0 && b >= 0) {
                setPicked(new Set(ordered.slice(Math.min(a, b), Math.max(a, b) + 1).map(e => e.id)));
                // 锚点不动，再 Shift 点一下是从同一处重新连
                return;
            }
        }
        if (mods?.ctrl) {
            const next = new Set(selection);
            if (next.has(id) && next.size > 1) {
                next.delete(id);
            } else {
                next.add(id);
            }
            setPicked(next);
            setChosenId(id);
            return;
        }
        setPicked(new Set());
        setChosenId(id);
    }, [chosenId, ordered, selection]);

    /*
     * 总有一项选着。弹框一开、搜索一变就落到第一条上，于是「打字 → 回车」就是一次
     * 完整的挑选，手不用离开键盘。
     */
    useEffect(() => {
        if (!ordered.length) {
            setChosenId(null);
        } else if (!ordered.some(e => e.id === chosenId)) {
            setChosenId(ordered[0].id);
        }
        // 搜索把选着的几个筛掉了：它们不在眼前，就不该被一起加进去
        if (picked.size && [...picked].some(id => !ordered.some(e => e.id === id))) {
            setPicked(new Set([...picked].filter(id => ordered.some(e => e.id === id))));
        }
    }, [ordered, chosenId, picked]);

    /* ---- 加进角色 ---- */

    /** 按顺序一个个加进角色（造型条里的先后就是网格里的先后）。 */
    const addAll = useCallback(async (entries: EntryView[]): Promise<void> => {
        if (adding.current || entries.length === 0) {
            return;
        }
        adding.current = true;
        setBusy(true);
        const kind = type === 'image' ? 'costume' : 'sound';
        let last: {entryId: string; itemId: string; index: number} | null = null;
        for (const entry of entries) {
            const made = await useInTarget(entry.id, targetId);
            if (!made) {
                // 失败 library.ts 已经 toast 过了，接着加下一个
                continue;
            }
            /*
             * 下标按 itemId 重新解析：`useIn` 给的是它加进去那一刻的位置，而按下标改名
             * （`moveAsset` 就是改名）改错的是别人的造型。
             */
            const at = indexOfItem(targetId, kind, made.itemId);
            const index = at >= 0 ? at : made.index;
            if (folder) {
                moveAsset(targetId, kind, index, folder);
            }
            last = {entryId: entry.id, itemId: made.itemId, index};
        }
        adding.current = false;
        setBusy(false);
        if (!last) {
            // 一个都没加上：弹框留着让人再挑
            return;
        }
        onPicked?.(last);
        onClose();
    }, [targetId, type, folder, onPicked, onClose]);
    const add = useCallback((entry: EntryView): Promise<void> => addAll([entry]), [addAll]);

    /* ---- 键盘 ---- */

    // 瓦片可能还没挂出来，滚进视野要等它上墙那一帧。
    const scrollPending = useRef<string | null>(null);

    const step = useCallback((delta: number): void => {
        if (!ordered.length) {
            return;
        }
        const at = chosenId ? ordered.findIndex(e => e.id === chosenId) : -1;
        const next = Math.max(0, Math.min(ordered.length - 1, at < 0 ? 0 : at + delta));
        grid.current?.ensureShown(next);
        scrollPending.current = ordered[next].id;
        setPicked(new Set());
        setChosenId(ordered[next].id);
    }, [ordered, chosenId]);

    useEffect(() => {
        const id = scrollPending.current;
        if (!id || id !== chosenId) {
            return;
        }
        scrollPending.current = null;
        grid.current?.tileElement(id)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    });

    /*
     * 捕获阶段挂在 window 上：Esc 得先于 DockRoot 的「退出最大化」和声音列表的
     * 「退回上一层文件夹」被吃掉 —— 弹框开着的时候 Esc 只该关弹框。
     */
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            const inInput = (e.target as HTMLElement | null)?.tagName === 'INPUT';
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (inInput && query) {
                    setQuery('');
                } else {
                    onClose();
                }
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void addAll(toAdd);
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !inInput) {
                e.preventDefault();
                e.stopPropagation();
                setPicked(new Set(ordered.map(item => item.id)));
                return;
            }
            // 搜索框里左右键归光标，上下键仍然是挑格子。
            const cols = grid.current?.columns() ?? 1;
            let delta: number;
            switch (e.key) {
            case 'ArrowRight':
                if (inInput) {
                    return;
                }
                delta = 1;
                break;
            case 'ArrowLeft':
                if (inInput) {
                    return;
                }
                delta = -1;
                break;
            case 'ArrowDown':
                delta = cols;
                break;
            case 'ArrowUp':
                delta = -cols;
                break;
            default:
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            step(delta);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [toAdd, ordered, query, addAll, step, onClose]);

    /* ---- 导入本地文件 ---- */

    const importInto = useCallback(async (files: File[]): Promise<void> => {
        // `folder` 说的是角色造型条里的文件夹，和资源库的文件夹不是一套；导进库落根目录。
        await importFiles(files, '');
        // importFiles 把最后导进来的那个选在库的 session 里，顺手拿来当这儿的选中。
        const id = getLibrarySession().selectedId;
        if (id && getLibrarySnapshot().byId.get(id)?.type === type) {
            setChosenId(id);
        }
    }, [type]);

    const onDropFiles = useCallback((files: File[]): void => {
        const mine = files.filter(f => kindOfFile(f) === type);
        if (mine.length) {
            void importInto(mine);
        }
    }, [type, importInto]);

    /* ---- 画 ---- */

    const onOpen = useCallback((entry: EntryView) => void add(entry), [add]);
    /* 弹框里改不了名字，双击名字和双击瓦片是同一件事。 */
    const onRenameStart = useCallback((id: string) => {
        const entry = snapshot.byId.get(id);
        if (entry) {
            void add(entry);
        }
    }, [snapshot, add]);

    const openPanel = (): void => {
        // 面板打开时正好停在刚才看的那一项上。
        if (chosenId) {
            selectInPanel(chosenId);
        }
        dock.open('library');
        onClose();
    };

    const hasAny = snapshot.entries.some(e => e.type === type);
    const emptyNode = (
        <div className="lib-empty">
            {!snapshot.available ? (
                <div>{t('资源库尚未就绪')}</div>
            ) : hasAny ? (
                <div>{t('没有名称含「{p}」的{p2}', {p: query.trim(), p2: t(WORD[type])})}</div>
            ) : (
                <>
                    <div>{t('资源库中尚无{p}', {p: t(WORD[type])})}</div>
                    <button
                        type="button"
                        className="lib-pick-btn"
                        onClick={() => filePick.current?.click()}
                    >{icons.import}{t('导入本地文件')}</button>
                </>
            )}
        </div>
    );

    return createPortal(
        <div className="lib-pop-backdrop" onMouseDown={onClose} role="presentation">
            <div
                className="lib-pick"
                role="dialog"
                aria-modal="true"
                aria-label={t('从资源库选择{p}', {p: t(WORD[type])})}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="lib-pick-head">
                    <span className="lib-pick-title">{t('从资源库选择{p}', {p: t(WORD[type])})}</span>
                    <label className="lib-search">
                        {icons.search}
                        <input
                            ref={search}
                            value={query}
                            placeholder={t('搜索')}
                            aria-label={t('搜索{p}', {p: t(WORD[type])})}
                            spellCheck={false}
                            autoFocus
                            onChange={e => setQuery(e.target.value)}
                        />
                        {query ? (
                            <button
                                type="button"
                                className="lib-search-clear"
                                aria-label={t('清空')}
                                onClick={() => {
                                    setQuery('');
                                    search.current?.focus();
                                }}
                            >{icons.close}</button>
                        ) : null}
                    </label>
                    <button
                        type="button"
                        className="lib-pick-close"
                        aria-label={t('关闭')}
                        onClick={onClose}
                    >{icons.close}</button>
                </div>

                <LibraryGrid
                    ref={grid}
                    entries={ordered}
                    grouped={grouped}
                    groupCounts={groupCounts}
                    scopeTitle={t(SCOPE[type])}
                    view="grid"
                    sortLabel=""
                    onSortMenu={NOOP}
                    filterKey={`${type}|${deferredQuery.trim().toLowerCase()}`}
                    selectedId={chosenId}
                    selection={selection}
                    renamingId={null}
                    leaving={NONE}
                    dragId={null}
                    playingId={null}
                    onSelect={onSelect}
                    onOpen={onOpen}
                    onRenameStart={onRenameStart}
                    onRenameCommit={NOOP}
                    onRenameCancel={NOOP}
                    onMenu={NO_DEFAULT}
                    onMore={NOOP}
                    onBlankMenu={NO_DEFAULT}
                    onDragStart={NO_DEFAULT}
                    onDragEnd={NOOP}
                    onDropFiles={onDropFiles}
                    onScroll={NOOP}
                    initialScrollTop={0}
                    empty={emptyNode}
                />

                <div className="lib-pick-foot">
                    <button type="button" className="lib-pick-btn" onClick={openPanel}>{t('打开资源库')}</button>
                    <span className="lib-pick-hint">{t('按住 Ctrl 或 Shift 点，一次选好几个')}</span>
                    <button type="button" className="lib-pick-btn is-end" onClick={onClose}>{t('取消')}</button>
                    <button
                        type="button"
                        className="lib-pick-btn is-primary"
                        disabled={toAdd.length === 0 || busy}
                        onClick={() => void addAll(toAdd)}
                    >{toAdd.length > 1 ? t('加入 {n} 个', {n: toAdd.length}) : t('加入')}</button>
                </div>

                <input
                    ref={filePick}
                    type="file"
                    multiple
                    accept={ACCEPT[type]}
                    hidden
                    onChange={e => {
                        const files = Array.from(e.target.files ?? []);
                        // 清掉，同一个文件再选一次也能触发。
                        e.target.value = '';
                        if (files.length) {
                            void importInto(files);
                        }
                    }}
                />
            </div>
        </div>,
        document.body
    );
};

export {LibraryPick};
export default LibraryPick;
