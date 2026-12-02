/**
 * 插件注册进来的东西都存在这儿。
 *
 * 顶栏、设置对话框各自订阅自己关心的那一份 —— 它们只读，不关心插件是谁、怎么来的。
 * 存成模块级的单例而不是 React state，因为插件是在 React 之外装载的（一个 script
 * 标签），装载的时机跟渲染没有关系。
 */

import {PluginEntry, PluginSetting} from './types';

export interface SettingGroup {
    /** 哪个插件注册的。 */
    pluginId: string;
    title: string;
    settings: PluginSetting[];
}

export interface PanelDef {
    pluginId: string;
    id: string;
    title: string;
    render: (host: HTMLElement) => (() => void) | void;
}

const entries: Array<PluginEntry & {pluginId: string}> = [];
const groups: SettingGroup[] = [];
const panels = new Map<string, PanelDef>();
const listeners = new Set<() => void>();

const announce = (): void => {
    for (const fn of [...listeners]) {
        fn();
    }
};

/** 注册的东西变了要说一声：顶栏和设置都靠它重画。 */
export const onRegistryChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const listEntries = (): Array<PluginEntry & {pluginId: string}> => entries;
export const listSettingGroups = (): SettingGroup[] => groups;
export const getPanel = (id: string): PanelDef | undefined => panels.get(id);
export const listPanels = (): PanelDef[] => [...panels.values()];

export const addEntry = (
    pluginId: string, entry: PluginEntry
): (() => void) => {
    const row = {...entry, pluginId};
    entries.push(row);
    announce();
    return () => {
        const i = entries.indexOf(row);
        if (i >= 0) {
            entries.splice(i, 1);
            announce();
        }
    };
};

export const addSettings = (
    pluginId: string, title: string, settings: PluginSetting[]
): (() => void) => {
    const group: SettingGroup = {pluginId, title, settings};
    groups.push(group);
    announce();
    return () => {
        const i = groups.indexOf(group);
        if (i >= 0) {
            groups.splice(i, 1);
            announce();
        }
    };
};

export const addPanel = (def: PanelDef): (() => void) => {
    /*
     * 面板 id 带上插件 id 做前缀，见 pluginPanelId。
     *
     * 两个插件都叫 `main` 的面板不是稀奇事，不加前缀后来的会把先来的顶掉。
     */
    panels.set(def.id, def);
    announce();
    return () => {
        panels.delete(def.id);
        announce();
    };
};

/**
 * 插件面板在 dock 里的 id。
 *
 * `plugin:<插件>/<面板>`。前面那个冒号是给 dock 看的记号 —— 它照 id 找渲染器时
 * 认出这是插件的，转到这里来要。
 */
export const pluginPanelId = (pluginId: string, panelId: string): string =>
    `plugin:${pluginId}/${panelId}`;

/** 把上面那个 id 拆回来；不是插件面板就返回 null。 */
export const parsePluginPanelId = (
    id: string
): {pluginId: string; panelId: string} | null => {
    if (!id.startsWith('plugin:')) {
        return null;
    }
    const rest = id.slice('plugin:'.length);
    const cut = rest.indexOf('/');
    if (cut < 0) {
        return null;
    }
    return {pluginId: rest.slice(0, cut), panelId: rest.slice(cut + 1)};
};

/** 一个插件卸载时，把它注册过的东西一并清掉。 */
export const dropPlugin = (pluginId: string): void => {
    let changed = false;
    for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].pluginId === pluginId) {
            entries.splice(i, 1);
            changed = true;
        }
    }
    for (let i = groups.length - 1; i >= 0; i--) {
        if (groups[i].pluginId === pluginId) {
            groups.splice(i, 1);
            changed = true;
        }
    }
    for (const [id, def] of [...panels]) {
        if (def.pluginId === pluginId) {
            panels.delete(id);
            changed = true;
        }
    }
    if (changed) {
        announce();
    }
};
