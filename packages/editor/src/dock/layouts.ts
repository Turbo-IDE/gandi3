import {DockLayout} from './model';
import {looksLikeLayout, pruneLayout} from './persist';
import {isPortablePanel, unportablePanels} from './presets';
import {looksLikeToolboxState, type ToolboxState} from './toolboxState';
import {t} from '@/i18n';

/**
 * Named layouts.
 *
 * The 2024 Gandi 3.0 design keeps a bar of them -- a workspace for building, a
 * workspace for drawing, one per person on a shared machine -- with copy,
 * rename, delete and restore, and a ceiling of ten so the bar stays a bar.
 *
 * They are stored whole rather than as a diff against the default: a layout is
 * small, and reading one back has to work even when the default has changed
 * under it.
 */

export interface NamedLayout {
    id: string;
    name: string;
    layout: DockLayout;
    /** 积木栏状态。老的存档没有这一项，切过去时积木栏保持原样。 */
    toolbox?: ToolboxState;
}

const KEY = 'gandi3.layouts';
const VERSION = 1;

export const MAX_LAYOUTS = 10;

interface Stored {
    version: number;
    layouts: NamedLayout[];
    current: string | null;
}

const read = (): Stored => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Stored;
            if (parsed.version === VERSION && Array.isArray(parsed.layouts)) {
                return parsed;
            }
        }
    } catch {
        // Unreadable storage is the same as none.
    }
    return {version: VERSION, layouts: [], current: null};
};

const write = (state: Stored): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
        // A layout that does not persist is a much smaller problem than an
        // editor that will not start.
    }
};

/** An id that does not collide, without needing a clock or a random source. */
const nextId = (taken: NamedLayout[]): string => {
    let n = taken.length + 1;
    while (taken.some(l => l.id === `layout-${n}`)) {
        n++;
    }
    return `layout-${n}`;
};

/** A name no existing layout has: 布局 1, 布局 2, … */
export const freeName = (taken: NamedLayout[], stem = t('布局')): string => {
    const names = new Set(taken.map(l => l.name));
    for (let n = 1; ; n++) {
        const name = `${stem} ${n}`;
        if (!names.has(name)) {
            return name;
        }
    }
};

export const loadLayouts = (): Stored => read();

/**
 * 存的布局变了要说一声。
 *
 * 这份东西有两个使用者：顶栏的布局菜单，和盲切（dock/layoutSwitch：Ctrl + ← / →、触屏滑动）。谁改了
 * 另一边都得跟上 —— 盲切切了布局而顶栏还显示着上一套的名字，看着就是坏的。
 */
const listeners = new Set<() => void>();

export const onLayoutsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const saveAll = (layouts: NamedLayout[], current: string | null): void => {
    write({version: VERSION, layouts, current});
    for (const fn of [...listeners]) {
        fn();
    }
};

export const addLayout = (
    layouts: NamedLayout[],
    name: string,
    layout: DockLayout,
    toolbox?: ToolboxState
): NamedLayout[] => {
    if (layouts.length >= MAX_LAYOUTS) {
        throw new Error(t('最多可保存 {MAX_LAYOUTS} 套布局', {MAX_LAYOUTS}));
    }
    return [...layouts, {id: nextId(layouts), name, layout, ...(toolbox ? {toolbox} : {})}];
};

export const renameLayout = (
    layouts: NamedLayout[],
    id: string,
    name: string
): NamedLayout[] => layouts.map(l => (l.id === id ? {...l, name} : l));

export const removeLayout = (layouts: NamedLayout[], id: string): NamedLayout[] =>
    layouts.filter(l => l.id !== id);

/** 把一套挪到另一套的位置上（菜单里拖动排序）。 */
export const moveLayout = (layouts: NamedLayout[], id: string, onto: string): NamedLayout[] => {
    const from = layouts.findIndex(l => l.id === id);
    const to = layouts.findIndex(l => l.id === onto);
    if (from < 0 || to < 0 || from === to) {
        return layouts;
    }
    const next = layouts.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
};

export const replaceLayout = (
    layouts: NamedLayout[],
    id: string,
    layout: DockLayout,
    toolbox?: ToolboxState
): NamedLayout[] => layouts.map(l => (l.id === id ? {...l, layout, ...(toolbox ? {toolbox} : {})} : l));

/* --- carrying a layout out of this browser ------------------------------- */

/** What an exported layout file holds. */
export interface LayoutFile {
    kind: 'gandi-layout';
    version: number;
    name: string;
    layout: DockLayout;
    toolbox?: ToolboxState;
}

/**
 * A layout written out to be read somewhere else.
 *
 * The panels tied to this project's sprites are dropped: `costumes@f3k2` names
 * one sprite of one project, and in anybody else's it is a panel that cannot
 * be drawn.  What is left is the arrangement itself, which is the part worth
 * sharing.  How many were dropped is returned so it can be said out loud
 * rather than quietly happening.
 */
export const exportLayout = (
    layout: DockLayout, name: string, toolbox?: ToolboxState
): {text: string; dropped: string[]} => {
    const dropped = unportablePanels(layout);
    const portable = pruneLayout(layout, isPortablePanel);
    if (!portable) {
        throw new Error(t('此布局中没有可分享的面板'));
    }
    const file: LayoutFile = {
        kind: 'gandi-layout',
        version: VERSION,
        name,
        layout: portable,
        ...(toolbox ? {toolbox} : {})
    };
    return {text: `${JSON.stringify(file, null, 4)}\n`, dropped};
};

/** Read one back, from a file or from pasted text. */
export const parseLayoutFile = (text: string): {name: string; layout: DockLayout; toolbox?: ToolboxState} => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error(t('文本不是有效布局：无法解析 JSON'));
    }
    // Either the whole file as exported, or just the layout inside it.
    const file = parsed as Partial<LayoutFile>;
    const layout = (file && file.kind === 'gandi-layout' ? file.layout : parsed) as unknown;
    if (!looksLikeLayout(layout)) {
        throw new Error(t('文本不是有效布局：缺少面板树'));
    }
    const toolbox = looksLikeToolboxState(file?.toolbox) ? file.toolbox : undefined;
    return {
        name: typeof file?.name === 'string' && file.name ? file.name : t('导入的布局'),
        ...(toolbox ? {toolbox} : {}),
        layout: {
            root: layout.root,
            floating: layout.floating ?? [],
            hidden: layout.hidden ?? [],
            maximised: layout.maximised ?? null,
            // 老文件没有这一项，就是没锁
            ...(layout.locked === true ? {locked: true} : {})
        }
    };
};

/* --- 锁定状态记回「当前这一套」 ------------------------------------------ */

const PRESET_LOCKS_KEY = 'gandi3.presetLocks';

/**
 * 预设锁没锁。预设写在源码里改不了，锁定状态按预设 id 单独记在这台浏览器上。
 * @param id 预设 id。
 * @return 锁了就是 true。
 */
export const presetLocked = (id: string): boolean => {
    try {
        const map = JSON.parse(window.localStorage.getItem(PRESET_LOCKS_KEY) ?? '{}') as Record<string, boolean>;
        return map[id] === true;
    } catch {
        return false;
    }
};

const writePresetLock = (id: string, locked: boolean): void => {
    try {
        const map = JSON.parse(window.localStorage.getItem(PRESET_LOCKS_KEY) ?? '{}') as Record<string, boolean>;
        if (locked) {
            map[id] = true;
        } else {
            delete map[id];
        }
        window.localStorage.setItem(PRESET_LOCKS_KEY, JSON.stringify(map));
    } catch {
        // 记不住只是下次切回来没锁，不碍事
    }
};

/**
 * 锁 / 解锁之后把状态写回正在用的那一套：自己存的改那一条的 `locked`（只改这一项，
 * 摆法不动 —— 摆法要「保存」才算数），预设记到 presetLocks。切走再切回来还是这个状态。
 * @param locked 新状态。
 * @param defaultPresetId 什么都没选时算哪一套（第一个预设）。
 */
export const rememberLock = (locked: boolean, defaultPresetId: string): void => {
    const {layouts, current} = read();
    const saved = layouts.find(l => l.id === current);
    if (saved) {
        const layout = {...saved.layout};
        if (locked) {
            layout.locked = true;
        } else {
            delete layout.locked;
        }
        saveAll(layouts.map(l => (l === saved ? {...l, layout} : l)), current);
        return;
    }
    writePresetLock(current ?? defaultPresetId, locked);
};
