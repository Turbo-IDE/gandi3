import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {ancestorsOf} from './folders';

/**
 * 资源面板这一轮编辑里的临时状态：选中（单选锚点 + 多选集合）、滚动位置、当前文件夹、
 * 折叠集合、搜索词。
 *
 * 放模块级而不放组件里：面板不是 keepMounted 的，点到「造型」再点回「资源」组件
 * 整个重建，选中和滚动位置不能跟着丢。但它们是「这个作品的这一轮」的事，不是用户
 * 习惯 —— 换作品（`PROJECT_LOADED`）就清空，也不进 localStorage（折叠集合指向的
 * 文件夹在别的作品里根本不存在）。用户习惯类的（筛选 / 排序 / 视图）在 prefs.ts。
 *
 * `presetShare`：面板「在画板中打开」时把「这次别问，全部更新」预置在这里，画板装载
 * 那张造型时 `take` 走 —— 画板和面板是两个组件，没有别的通道。读即删，免得留到
 * 下一次从造型条打开时还生效。
 */

export type FolderScope = 'all' | string;

export interface LibrarySession {
    selectedId: string | null;
    /**
     * 多选集合（文件管理器那套：Ctrl 加减、Shift 区间、Ctrl+A 全选）。
     *
     * `selectedId` 没有被它取代，而是降级成**锚点**：Shift 区间从它量起，详情栏在只选
     * 一项时画的也是它。不变式是「集合非空 ⟺ 锚点在集合里」，所以 `selection.size === 1`
     * 就是从前的单选，旧代码一行都不用改。
     */
    selection: Set<string>;
    /**
     * 当前选中的那一段：`'all'` = 没有特别选中，`''` = 未归类，其余是文件夹路径。
     *
     * 它**不再是筛选**：网格永远按文件夹分段全部铺出来，这个值只决定高亮哪一段、
     * 滚到哪一段、导入落到哪个文件夹，以及筛选时哪个空段照样留着。
     */
    folder: FolderScope;
    /**
     * 折叠起来的文件夹（`''` = 未归类段，FILE_GROUP = 文件段）。
     *
     * 记的是「折叠了哪些」而不是「展开了哪些」：默认要求全展开，空集合正好就是全展开，
     * 新建出来的文件夹一出现就是开着的，不用谁再去补一条。
     */
    collapsed: Set<string>;
    query: string;
    /** 正在替换文件的条目：按钮要灰掉，别让人连点两次。 */
    replacing: Set<string>;
}

const fresh = (): LibrarySession => ({
    selectedId: null,
    selection: new Set(),
    folder: 'all',
    collapsed: new Set(),
    query: '',
    replacing: new Set()
});

let session: LibrarySession = fresh();
/*
 * 滚动位置不进快照：每滚一下就换对象会让面板每帧重画。只在挂载时读一次、
 * 滚动时写。
 */
let scrollTop = 0;
const shareDecisions = new Map<string, {decision: 'all'; at: number}>();
const shareListeners = new Set<(itemId: string) => void>();
/**
 * 预置只活这么久。面板开了、编辑器却没接到（切场景被拒……）的那次不能留着，否则
 * 下回从造型条正常打开这张时被 take 走，第一笔改动不问就传播到别的角色。
 */
const PRESET_TTL_MS = 10000;

const freshDecision = (itemId: string): 'all' | null => {
    const got = shareDecisions.get(itemId);
    if (!got) {
        return null;
    }
    if (Date.now() - got.at > PRESET_TTL_MS) {
        shareDecisions.delete(itemId);
        return null;
    }
    return got.decision;
};
const listeners = new Set<() => void>();
let wired = false;

const publish = (next: LibrarySession): void => {
    session = next;
    for (const fn of listeners) {
        fn();
    }
};

const wire = (): void => {
    if (wired) {
        return;
    }
    wired = true;
    try {
        engine.vm.runtime?.on?.('PROJECT_LOADED', () => {
            scrollTop = 0;
            shareDecisions.clear();
            publish(fresh());
        });
    } catch {
        // VM 还没起来：等第一次真用到时再接。
        wired = false;
    }
};

export const getLibrarySession = (): LibrarySession => {
    wire();
    return session;
};

const subscribe = (fn: () => void): (() => void) => {
    wire();
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const useLibrarySession = (): LibrarySession =>
    useSyncExternalStore(subscribe, getLibrarySession);

const sameIds = (a: Set<string>, b: Set<string>): boolean => {
    if (a.size !== b.size) {
        return false;
    }
    for (const id of a) {
        if (!b.has(id)) {
            return false;
        }
    }
    return true;
};

/** 单选：锚点和集合一起换成这一个（`null` 就是全清）。 */
export const setSelectedId = (id: string | null): void => {
    const next = id ? new Set([id]) : new Set<string>();
    if (session.selectedId === id && sameIds(session.selection, next)) {
        return;
    }
    publish({...session, selectedId: id, selection: next});
};

/**
 * 整个集合一起换（Shift 区间、Ctrl+A、筛选后剪枝）。
 *
 * 锚点不在新集合里就让给集合里的第一个 —— 不变式是「集合非空 ⟺ 锚点在集合里」，
 * 否则详情栏会去画一个已经没选中的条目。
 */
export const setSelection = (anchor: string | null, ids: Iterable<string>): void => {
    const next = new Set(ids);
    const lead = anchor && next.has(anchor) ? anchor : (next.values().next().value ?? null);
    if (session.selectedId === lead && sameIds(session.selection, next)) {
        return;
    }
    publish({...session, selectedId: lead, selection: next});
};

/** Ctrl / ⌘ 点一下：加减这一个，锚点跟着走。 */
export const toggleSelected = (id: string): void => {
    const next = new Set(session.selection);
    if (next.delete(id)) {
        // 取消的正好是锚点：让给剩下的第一个，空了就没有锚点。
        const lead = session.selectedId === id ?
            (next.values().next().value ?? null) : session.selectedId;
        publish({...session, selectedId: lead, selection: next});
        return;
    }
    next.add(id);
    publish({...session, selectedId: id, selection: next});
};

export const setFolder = (folder: FolderScope): void => {
    if (session.folder === folder) {
        return;
    }
    publish({...session, folder});
};

/** `open` 说的是展开；内部存的是反面，所以这里做一次翻译。 */
export const setExpanded = (path: string, open: boolean): void => {
    if (!session.collapsed.has(path) === open) {
        return;
    }
    const collapsed = new Set(session.collapsed);
    if (open) {
        collapsed.delete(path);
    } else {
        collapsed.add(path);
    }
    publish({...session, collapsed});
};

export const toggleExpanded = (path: string): void =>
    setExpanded(path, session.collapsed.has(path));

/** 展开一条路径上的每一级：跳过去 / 拖进去之后那一段得真看得见。 */
export const expandPath = (path: string): void => {
    if (!path || path === 'all') {
        return;
    }
    const collapsed = new Set(session.collapsed);
    let changed = collapsed.delete(path);
    for (const ancestor of ancestorsOf(path)) {
        changed = collapsed.delete(ancestor) || changed;
    }
    if (changed) {
        publish({...session, collapsed});
    }
};

/** 全部折叠：把要折的段一次列全，省得逐个 publish 让面板重画十几遍。 */
export const collapseFolders = (paths: Iterable<string>): void => {
    const collapsed = new Set(session.collapsed);
    const before = collapsed.size;
    for (const path of paths) {
        collapsed.add(path);
    }
    if (collapsed.size !== before) {
        publish({...session, collapsed});
    }
};

export const expandAllFolders = (): void => {
    if (session.collapsed.size === 0) {
        return;
    }
    publish({...session, collapsed: new Set()});
};

/** 文件夹改名 / 移动后，折叠集合与当前文件夹里指向它和它子孙的路径跟着改。 */
export const replaceExpandedPrefix = (from: string, to: string): void => {
    const rewrite = (p: string): string =>
        (p === from ? to : (p.startsWith(`${from}/`) ? `${to}${p.slice(from.length)}` : p));
    const collapsed = new Set([...session.collapsed].map(rewrite));
    const folder = session.folder === 'all' ? 'all' : rewrite(session.folder);
    publish({...session, collapsed, folder});
};

export const setQuery = (query: string): void => {
    if (session.query === query) {
        return;
    }
    publish({...session, query});
};

export const setReplacing = (id: string, on: boolean): void => {
    if (session.replacing.has(id) === on) {
        return;
    }
    const replacing = new Set(session.replacing);
    if (on) {
        replacing.add(id);
    } else {
        replacing.delete(id);
    }
    publish({...session, replacing});
};

export const saveScrollTop = (top: number): void => {
    scrollTop = top;
};

export const savedScrollTop = (): number => scrollTop;

/** 「这张造型 / 这段声音下次在编辑器里变脏时别问，直接全部更新」。 */
export const presetShare = {
    set: (itemId: string, decision: 'all'): void => {
        shareDecisions.set(itemId, {decision, at: Date.now()});
        for (const fn of shareListeners) {
            fn(itemId);
        }
    },
    /** 读即删。 */
    take: (itemId: string): 'all' | null => {
        const got = freshDecision(itemId);
        shareDecisions.delete(itemId);
        return got;
    },
    has: (itemId: string): boolean => freshDecision(itemId) !== null,
    /**
     * 编辑器正开着这张时才用得上：装载 effect 不会重跑，`take` 就轮不到，得在 `set`
     * 的当口直接把预置递过去。
     */
    subscribe: (fn: (itemId: string) => void): (() => void) => {
        shareListeners.add(fn);
        return () => {
            shareListeners.delete(fn);
        };
    }
};
