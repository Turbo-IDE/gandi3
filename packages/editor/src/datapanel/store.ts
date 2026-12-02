/**
 * 面板自己的状态：选中哪一项、钉住哪些、哪些组收起、搜索框里写着什么、列表看哪种视图。
 *
 * 放在模块里而不是组件里：面板不是 keepMounted，跳到积木时它所在的那组换了页签，组件整个卸下，
 * 回来时这些都要还在。
 *
 * 钉住存在本机、按作品记（localStorage `gandi3.datapanel.pins`），作品用版本历史的编号认，
 * 还没有编号的按作品名认 —— 不为了钉住往作品里写编号。
 */
import {useSyncExternalStore} from 'react';
import {projectKey} from '@/history/local';
import {currentProjectName} from '@/restore/store';
import type {DebugOverlaySource} from './bus';

export type ListView = 'text' | 'table' | 'tree';

interface State {
    selected: string | null;
    query: string;
    collapsed: Set<string>;
    pins: string[];
    listView: Map<string, ListView>;
    /** 作品变了，钉住要换一份。 */
    project: string;
}

const PIN_KEY = 'gandi3.datapanel.pins';
const PIN_PROJECTS_MAX = 60;

const projectId = (): string => {
    try {
        const key = projectKey();
        return key ? `id:${key}` : `name:${currentProjectName()}`;
    } catch {
        return 'name:';
    }
};

const readPins = (project: string): string[] => {
    try {
        const all = JSON.parse(localStorage.getItem(PIN_KEY) || '{}');
        const list = all?.[project]?.keys;
        return Array.isArray(list) ? list.filter((k: unknown) => typeof k === 'string') : [];
    } catch {
        return [];
    }
};

const writePins = (project: string, keys: string[]): void => {
    try {
        const all = JSON.parse(localStorage.getItem(PIN_KEY) || '{}') as Record<string, {keys: string[]; at: number}>;
        if (keys.length === 0) {
            delete all[project];
        } else {
            all[project] = {keys, at: Date.now()};
        }
        // 只留最近用过的那些作品，别让这一条越长越大
        const names = Object.keys(all).sort((a, b) => (all[b].at ?? 0) - (all[a].at ?? 0));
        for (const name of names.slice(PIN_PROJECTS_MAX)) {
            delete all[name];
        }
        localStorage.setItem(PIN_KEY, JSON.stringify(all));
    } catch {
        // 记不住而已
    }
};

let state: State = {
    selected: null, query: '', collapsed: new Set(), pins: [], listView: new Map(), project: ''
};
const subs = new Set<() => void>();

const set = (patch: Partial<State>): void => {
    state = {...state, ...patch};
    for (const fn of [...subs]) {
        fn();
    }
};

const subscribe = (fn: () => void): (() => void) => {
    subs.add(fn);
    return () => {
        subs.delete(fn);
    };
};

export const useDataPanelState = (): State => useSyncExternalStore(subscribe, () => state, () => state);

export const getDataPanelState = (): State => state;

/** 面板挂上 / 作品换了时调：钉住换成这个作品的那一份。 */
export const syncProject = (): void => {
    const project = projectId();
    if (project !== state.project) {
        set({project, pins: readPins(project)});
    }
};

export const select = (key: string | null): void => {
    if (key !== state.selected) {
        set({selected: key});
    }
};

export const setQuery = (query: string): void => set({query});

export const toggleCollapsed = (key: string): void => {
    const collapsed = new Set(state.collapsed);
    if (collapsed.has(key)) {
        collapsed.delete(key);
    } else {
        collapsed.add(key);
    }
    set({collapsed});
};

export const togglePin = (key: string): void => {
    const pins = state.pins.includes(key) ? state.pins.filter(k => k !== key) : [...state.pins, key];
    writePins(state.project, pins);
    set({pins});
};

export const setListView = (key: string, view: ListView): void => {
    const listView = new Map(state.listView);
    listView.set(key, view);
    set({listView});
};

/* ---- 别处要求「在数据面板中查看」 ------------------------------------------- */

let reveal: DebugOverlaySource | null = null;
const revealSubs = new Set<() => void>();

/** 记下要看哪一项；面板挂着就当场选中，没挂着等它挂上（顶栏负责把面板打开）。 */
export const requestReveal = (source: DebugOverlaySource): void => {
    reveal = source;
    for (const fn of [...revealSubs]) {
        fn();
    }
};

export const takeReveal = (): DebugOverlaySource | null => {
    const r = reveal;
    reveal = null;
    return r;
};

export const onRevealRequest = (fn: () => void): (() => void) => {
    revealSubs.add(fn);
    return () => {
        revealSubs.delete(fn);
    };
};
