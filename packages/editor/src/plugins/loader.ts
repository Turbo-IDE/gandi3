/**
 * 装外部插件。
 *
 * 插件包是一个挂全局的脚本（跟 Gandi 2.0 的 libraryTarget: "window" 一样）：加载
 * 之后 window 上多出一个对象，里面是 id/name/setup。这里把它接过来，配好上下文，
 * 调 setup，并记住它注册了什么，好在卸载时收干净。
 *
 * 为什么用脚本标签而不是 import()：插件是用户自己填的地址，多半跨域，动态 import
 * 要求对方发 CORS 头；script 不要求。代价是拿不到模块导出，所以约定挂全局。
 */

import {engine} from '@/vm/engine';
import {loadBlockly} from '@/blocks/loadBlockly';
import * as reg from './registry';
import {BUILTIN_PLUGINS} from './builtin';
import {PluginContext, PluginModule, PluginSetting} from './types';
import {dropEnginePlugin, engineContextFor} from '@/engine/context';
import {t} from '@/i18n';
import {clientBridge} from '@/client/mode';
import {deletePluginFile, getPluginFile, putPluginFile} from './fileStore';
import {PluginScope} from './lifecycle';
import {editorContextFor} from './editorContext';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const KEY = 'gandi3.plugins';

export interface InstalledPlugin {
    id: string;
    name: string;
    description?: string;
    url: string;
    dispose: () => void;
}

const installed = new Map<string, InstalledPlugin>();
const listeners = new Set<() => void>();

const announce = (): void => {
    for (const fn of [...listeners]) {
        fn();
    }
};

export const onPluginsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const listPlugins = (): InstalledPlugin[] => [...installed.values()];

/* --- 记住装过哪些，下次开编辑器自动装回来 -------------------------------- */

/*
 * 本机的插件列表：一条一个来源。地址装的记地址；文件装的记 `file:<key>`，源码在
 * IndexedDB（见 ./fileStore）。id 和名字是装上那一刻记下的，下次没装上时列表上也认得出
 * 是谁，同一个插件换个来源再装一次也能把旧的那条换掉，不会两份都留着。
 * 老版本存的是一串地址字符串，读的时候照样认。
 */
export interface SavedPlugin {
    url: string;
    id?: string;
    name?: string;
    /** 文件装的：当时选的文件名。 */
    fileName?: string;
}

const FILE = 'file:';

export const isFileSource = (url: string): boolean => url.startsWith(FILE);

const readSaved = (): SavedPlugin[] => {
    try {
        const raw = window.localStorage.getItem(KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed
            .map(x => (typeof x === 'string' ? {url: x} : x))
            .filter((x): x is SavedPlugin => Boolean(x) && typeof x.url === 'string');
    } catch {
        return [];
    }
};

const writeSaved = (list: SavedPlugin[]): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
        // 存不下就下次重开要重装一遍，比开不了编辑器强。
    }
};

/** 列表里拿掉一条；文件装的连源码一起删。 */
const dropSaved = (keep: (entry: SavedPlugin) => boolean): void => {
    const list = readSaved();
    for (const entry of list) {
        if (!keep(entry) && isFileSource(entry.url)) {
            void deletePluginFile(entry.url.slice(FILE.length)).catch(() => undefined);
        }
    }
    writeSaved(list.filter(keep));
};

/** 这次打开时没装上的那些：来源 → 原因。列表上照样列出来，能看到为什么、能移除。 */
const failures = new Map<string, string>();

/** 本机列表里的每一条，和它这次装上没有。 */
export const savedPlugins = (): Array<SavedPlugin & {error?: string}> =>
    readSaved().map(entry => ({...entry, error: failures.get(entry.url)}));

/** 从本机列表里移除一条（装着的话也卸掉）。 */
export const forgetPlugin = (url: string): void => {
    const row = [...installed.values()].find(p => p.url === url);
    if (row) {
        uninstallPlugin(row.id);
        return;
    }
    failures.delete(url);
    dropSaved(entry => entry.url !== url);
    announce();
};

/* --- 插件自己的设置 ------------------------------------------------------- */

const settingsKey = (pluginId: string): string => `gandi3.plugin.${pluginId}`;

const readSettings = (pluginId: string): Record<string, unknown> => {
    try {
        const raw = window.localStorage.getItem(settingsKey(pluginId));
        return raw ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
};

const writeSettings = (pluginId: string, data: Record<string, unknown>): void => {
    try {
        window.localStorage.setItem(settingsKey(pluginId), JSON.stringify(data));
    } catch {
        // 同上。
    }
};

/* --- 加载 ----------------------------------------------------------------- */

/**
 * 把脚本请进来，并说出它挂了哪个全局。
 *
 * 加载前先记下 window 上有什么，加载后再看多了谁 —— 这样插件不必声明自己叫什么，
 * 也就不会因为名字撞车而互相覆盖。找不到新全局时退回按 id 猜（有的打包器会把
 * 名字固定成包名）。
 */
const looksLikePlugin = (value: Any): value is PluginModule =>
    Boolean(value) && typeof value.setup === 'function' && typeof value.id === 'string';

const loadScript = (url: string): Promise<PluginModule> => new Promise(
    (resolve, reject) => {
        const before = new Set(Object.keys(window));
        const el = document.createElement('script');
        el.src = url;
        el.async = true;
        el.onload = () => {
            const w = window as unknown as Record<string, Any>;
            /*
             * 先看新冒出来的全局，再退回扫一遍所有的。
             *
             * 只看新的在装第一次时够用，可同一个插件装第二次（改一版重装是开发时的
             * 常事）那个全局已经在了，"新出现的"就是空 —— 于是报「没有导出插件」，
             * 其实它好端端地挂在那儿。
             */
            const fresh = Object.keys(w).filter(k => !before.has(k));
            for (const k of fresh) {
                const mod = w[k];
                const real = mod && mod.default ? mod.default : mod;
                if (looksLikePlugin(real)) {
                    resolve(real);
                    return;
                }
            }
            for (const k of Object.keys(w)) {
                // 只碰自己的属性，别去读那些一访问就有副作用的宿主 getter。
                if (!Object.prototype.hasOwnProperty.call(w, k)) {
                    continue;
                }
                let mod: Any;
                try {
                    mod = w[k];
                } catch {
                    continue;
                }
                const real = mod && mod.default ? mod.default : mod;
                if (looksLikePlugin(real)) {
                    resolve(real);
                    return;
                }
            }
            reject(new Error(t('该地址已加载，但未导出插件（需定义带 id 和 setup 的全局对象）')));
        };
        el.onerror = () => reject(new Error(t('无法加载：{url}', {url})));
        document.head.appendChild(el);
    }
);

/** 给插件配一套上下文。 */
const makeContext = (mod: PluginModule, undo: Array<() => void>, scope: PluginScope): PluginContext => {
    const rawEngineApi = engineContextFor(mod, undo, scope);
    // Guard callable namespaces, but never proxy React/component implementations.
    const guardNamespace = <T extends object>(value: T): T => new Proxy(value, {
        get(target, key, receiver) {
            const item = Reflect.get(target, key, receiver);
            return typeof item === 'function' ? (...args: unknown[]) => { scope.assertActive(); return item.apply(target, args); } : item;
        }
    });
    const engineApi = {...guardNamespace(rawEngineApi),
        objects: guardNamespace(rawEngineApi.objects), runtime: guardNamespace(rawEngineApi.runtime), slots: guardNamespace(rawEngineApi.slots)};
    return {
        editor: editorContextFor(mod.id, scope),
        engine: engineApi,
        // Keep legacy top-level engine fields for existing extensions.
        ...engineApi,
        vm: engine.vm,
        blockly: (window as unknown as {Blockly?: Any}).Blockly ?? null,
        get workspace() {
            /*
             * 每次现问，不要在装载时抓一份。
             *
             * 工作区是跟着面板走的：换个角色、开一个新页，它就是另一个对象了。存
             * 一份的话插件手里那个很快就是过期的。
             */
            const B = (window as unknown as {Blockly?: Any}).Blockly;
            const all = B?.Workspace?.WorkspaceDB_ ?? {};
            for (const k of Object.keys(all)) {
                const w = all[k];
                const div = w.getInjectionDiv?.();
                if (!w.isFlyout && div?.closest('.blocks-host')) {
                    return w;
                }
            }
            return null;
        },
        msg: key => key,
        registerEntry: entry => {
            scope.assertActive();
            const off = reg.addEntry(mod.id, entry);
            undo.push(off);
            return {dispose: off};
        },
        registerSettings: (title, settings: PluginSetting[]) => {
            scope.assertActive();
            const off = reg.addSettings(mod.id, title, settings);
            undo.push(off);
            return {dispose: off};
        },
        registerPanel: (id, title, render) => {
            scope.assertActive();
            const off = reg.addPanel({
                pluginId: mod.id,
                id: reg.pluginPanelId(mod.id, id),
                title,
                render
            });
            undo.push(off);
            return {dispose: off};
        },
        openPanel: (id, floating = false) => {
            scope.assertActive();
            const full = reg.pluginPanelId(mod.id, id);
            const open = (window as unknown as {
                __gandi3OpenPluginPanel?: (panel: string, float: boolean) => void;
            }).__gandi3OpenPluginPanel;
            open?.(full, floating);
        },
        settings: {
            // 每次现读：「插件选项」页改设置是直接写 localStorage 的，装载时那份早过期了
            get: <T,>(key: string, fallback: T): T => {
                const store = readSettings(mod.id);
                return key in store ? store[key] as T : fallback;
            },
            set: (key, value) => {
                writeSettings(mod.id, {...readSettings(mod.id), [key]: value});
            }
        }
    };
};

/**
 * 把一个已经拿到手的插件对象装上。
 *
 * 外部插件先下脚本再走这儿，内置插件直接走这儿 —— 从「有了 mod 之后」开始两者
 * 完全一样，所以抽出来共用：注册什么、怎么收回去，只有一套逻辑。
 *
 * url 只是个来源标记，内置插件传 `builtin:<id>`，它不会被拿去发请求。
 */
export const installModule = (
    mod: PluginModule, url: string, remember = true
): InstalledPlugin => {
    if (installed.has(mod.id)) {
        uninstallPlugin(mod.id, false);
    }
    const undo: Array<() => void> = [];
    const scope = new PluginScope();
    const cleanup = (): void => {
        scope.dispose();
        for (const fn of undo.splice(0).reverse()) {
            try { fn(); } catch (error) { console.error('[plugins] Cleanup failed', error); }
        }
        reg.dropPlugin(mod.id);
        dropEnginePlugin(mod.id);
    };
    const ctx = makeContext(mod, undo, scope);
    let teardown: (() => void) | void;
    try {
        teardown = mod.setup(ctx);
    } catch (err) {
        // 装到一半崩了，把已经注册的收回去，别留半拉子。
        cleanup();
        throw new Error(t('{p} 加载失败：{message}', {p: mod.name || mod.id, message: (err as Error).message}));
    }
    const row: InstalledPlugin = {
        id: mod.id,
        name: mod.name || mod.id,
        description: mod.description,
        url,
        dispose: () => {
            try {
                teardown?.();
            } catch {
                // 插件自己收尾出错，不影响我们把它的注册清掉。
            }
            cleanup();
        }
    };
    installed.set(mod.id, row);
    failures.delete(url);
    if (remember) {
        // 同一个来源、或者同一个插件换了来源：旧的那条换成这条
        const prev = readSaved().find(entry => entry.url === url);
        dropSaved(entry => entry.url !== url && entry.id !== mod.id);
        writeSaved([...readSaved(), {...prev, url, id: mod.id, name: row.name}]);
    }
    announce();
    return row;
};

/**
 * 装一个外部插件。
 *
 * 装过了就先卸掉再装 —— 开发时改一版重装一次是常事，不该越装越多。
 */
export const installPlugin = async (
    url: string, remember = true
): Promise<InstalledPlugin> => {
    if (!isFileSource(url)) {
        return installModule(await loadScript(url), url, remember);
    }
    const stored = await getPluginFile(url.slice(FILE.length));
    if (!stored) {
        throw new Error(t('本机保存的插件文件已丢失，请重新选择文件安装'));
    }
    return installFromCode(stored.code, url, remember);
};

/** 一段源码当插件装：和宿主插件同一个办法，转成 blob 地址走脚本标签。 */
const installFromCode = async (code: string, url: string, remember: boolean): Promise<InstalledPlugin> => {
    const blob = URL.createObjectURL(new Blob([code], {type: 'text/javascript'}));
    try {
        return installModule(await loadScript(blob), url, remember);
    } finally {
        URL.revokeObjectURL(blob);
    }
};

/**
 * 从本机选一个 .js 文件装。
 *
 * 源码先存进 IndexedDB 再装：装上了就记进列表，下次打开从存的那份装；没装上就把存的删掉。
 */
export const installPluginFile = async (file: File): Promise<InstalledPlugin> => {
    const code = await file.text();
    const key = typeof crypto.randomUUID === 'function' ?
        crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const url = `${FILE}${key}`;
    await putPluginFile(key, {name: file.name, code});
    try {
        const row = await installFromCode(code, url, false);
        dropSaved(entry => entry.url !== url && entry.id !== row.id);
        writeSaved([...readSaved(), {url, id: row.id, name: row.name, fileName: file.name}]);
        announce();
        return row;
    } catch (err) {
        await deletePluginFile(key).catch(() => undefined);
        throw err;
    }
};

/**
 * 宿主程序管理的插件：宿主只给源码，装法和外部插件一样，但不记进
 * localStorage —— 开关和来源都归宿主管，宿主列表变了就整批重来。
 */
const hostInstalled = new Set<string>();

const syncHostPlugins = async (): Promise<void> => {
    const host = clientBridge();
    if (!host?.getHostPlugins) return;
    const wanted = await host.getHostPlugins();
    for (const id of [...hostInstalled]) {
        uninstallPlugin(id, false);
        hostInstalled.delete(id);
    }
    for (const plugin of wanted) {
        // 宿主插件 id 是宿主的文件标识；插件自己的 id 由 setup 那个对象说了算。
        const url = URL.createObjectURL(new Blob([plugin.code], {type: 'text/javascript'}));
        try {
            const row = installModule(await loadScript(url), `host:${plugin.id}`, false);
            hostInstalled.add(row.id);
        } catch (err) {
            console.warn('[plugins] 宿主插件装不上', plugin.name || plugin.id, err);
        } finally {
            URL.revokeObjectURL(url);
        }
    }
};

export const restoreHostPlugins = (): (() => void) => {
    const host = clientBridge();
    if (!host?.getHostPlugins) return () => undefined;
    let queue = Promise.resolve();
    const run = (): void => { queue = queue.then(syncHostPlugins).catch(err => console.warn('[plugins]', err)); };
    run();
    return host.onHostPluginsChanged?.(run) || (() => undefined);
};

export const uninstallPlugin = (id: string, forget = true): void => {
    const row = installed.get(id);
    if (!row) {
        return;
    }
    /*
     * 先把它开着的面板从布局里收走。
     *
     * 不收的话面板 id 还留在布局里，dock 会画一句「这个插件不在了」—— 那句话是给
     * 「上次装过、这次没装上」准备的，主动卸载还留着一块占位就是没收干净。
     */
    (window as unknown as {__gandi3ClosePluginPanels?: (prefix: string) => void})
        .__gandi3ClosePluginPanels?.(`plugin:${id}/`);
    row.dispose();
    installed.delete(id);
    if (forget) {
        failures.delete(row.url);
        dropSaved(entry => entry.url !== row.url);
    }
    announce();
};

/* --- 内置插件 ------------------------------------------------------------ */

/*
 * 哪些内置插件是开着的。
 *
 * 单独一个键，不跟外部插件那份地址表混在一起：外部插件记的是「从哪儿下」，内置的
 * 记的是「开没开」，混在一起的话内置插件改了 id 就会变成一条下不动的地址。
 */
const ON_KEY = 'gandi3.builtinPlugins';

/**
 * 开着的那些 id；从没管过时返回 null。
 *
 * null 和空数组必须分清：**没管过是默认全开**，而空数组是「他一个个都关掉了」。
 * 混成一个的话，用户全部关掉、刷新一下又全回来了。
 */
const readOn = (): string[] | null => {
    try {
        const raw = window.localStorage.getItem(ON_KEY);
        if (raw === null) {
            return null;
        }
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string') : null;
    } catch {
        return null;
    }
};

/**
 * 这一轮该开哪些：没管过就是全部。
 *
 * 标了 core 的那几个不在「该开哪些」的范围内 —— 它们是编辑器本身，连同一份旧的、
 * 存着它们被关掉的名单，也一样开。
 */
const wantedOn = (): Set<string> => {
    const saved = readOn();
    const on = new Set(saved ?? BUILTIN_PLUGINS.map(p => p.id));
    for (const p of BUILTIN_PLUGINS) {
        if (p.core) {
            on.add(p.id);
        }
    }
    return on;
};

const writeOn = (ids: string[]): void => {
    try {
        window.localStorage.setItem(ON_KEY, JSON.stringify(ids));
    } catch {
        // 记不住而已，这一次还是能用。
    }
};

/** 这个内置插件现在开着没有。 */
export const isBuiltinOn = (id: string): boolean => installed.has(id);

/**
 * 开或关一个内置插件。
 *
 * 默认全开：这几个是编辑器该有的样子（框选、跳定义、下拉搜索），没理由让每个人
 * 进来先自己打开一遍。谁不需要就关掉，关掉的选择会记住。
 */
export const setBuiltinOn = (id: string, on: boolean): void => {
    const mod = BUILTIN_PLUGINS.find(p => p.id === id);
    if (!mod || mod.core) {
        // 核心功能没有开关；设置里也不画它们。
        return;
    }
    // 从「没管过」变成「管过了」的那一刻，得先把当前状态落成一份完整的名单。
    const now = wantedOn();
    if (on) {
        if (!installed.has(id)) {
            try {
                installModule(mod, `builtin:${id}`, false);
            } catch (err) {
                console.warn('[plugins] 内置插件装不上', id, err);
                return;
            }
        }
        now.add(id);
    } else {
        uninstallPlugin(id, false);
        now.delete(id);
    }
    // 按名册顺序存，读的时候好比对
    writeOn(BUILTIN_PLUGINS.filter(p => now.has(p.id)).map(p => p.id));
};

/**
 * 把上次开着的都装回来 —— 内置的和外部的。
 *
 * 一个装不上不该拦住别的：外部插件的地址会失效、作者会改包名，内置插件也可能因为
 * 积木库换了版本而在 setup 里抛。
 */
export const restorePlugins = async (): Promise<void> => {
    /*
     * 先等积木库到位。
     *
     * 插件多半上来就动 window.Blockly（翻个开关、猴补丁一个方法），而积木库是异步
     * 加载的 —— 不等的话它们跑在库之前，setup 里那句 `if (!blockly) return` 一挡，
     * 插件看着装上了却什么都没做（刷新之后功能不见了，就是这么来的）。
     */
    try {
        await loadBlockly();
    } catch {
        // 库都没起来的话插件多半也没意义，但别拦着，让它们自己判断。
    }
    // 内置的先来：外部插件可能想在它们之上再改点什么。
    const on = wantedOn();
    for (const mod of BUILTIN_PLUGINS) {
        if (!on.has(mod.id)) {
            continue;
        }
        try {
            installModule(mod, `builtin:${mod.id}`, false);
        } catch (err) {
            console.warn('[plugins] 内置插件装不上', mod.id, err);
        }
    }
    for (const {url} of readSaved()) {
        try {
            await installPlugin(url, false);
        } catch (err) {
            failures.set(url, (err as Error).message);
            console.warn('[plugins] 这个插件没装上', url, err);
        }
    }
    announce();
};

/**
 * 给插件开发用的两个口子。
 *
 * 插件仓库（gandi3-plugin）的调试台把这个编辑器装进 iframe，改一版就送一次进来 ——
 * 跟 Gandi 2.0 的插件开发是一个路子。同源时它直接调 __gandi3InstallPlugin，跨域时
 * 只能 postMessage。
 *
 * 收消息这件事只在地址里带了 ?pluginDev=1 时才开：这条消息能让页面装载任意一段
 * 代码，默认开着的话，任何一个把 gandi3 嵌进 iframe 的网页都能往里塞东西。带上
 * 参数意味着是用户自己开的这个地址，那一下就算是同意了。
 *
 * 装进来的不记到 localStorage —— 调试用的东西不该在下次打开编辑器时自己冒出来。
 */
export const installDevBridge = (): (() => void) => {
    const w = window as unknown as {
        __gandi3InstallPlugin?: (url: string) => Promise<InstalledPlugin>;
    };
    w.__gandi3InstallPlugin = url => installPlugin(url, false);

    const params = new URLSearchParams(window.location.search);
    if (params.get('pluginDev') !== '1') {
        return () => {
            delete w.__gandi3InstallPlugin;
        };
    }

    const onMessage = (e: MessageEvent): void => {
        const data = e.data as {type?: string; url?: string} | null;
        if (!data || data.type !== 'gandi3-plugin-dev:install' || !data.url) {
            return;
        }
        const reply = (payload: Record<string, unknown>): void => {
            // 回给发消息的那个窗口，不广播。
            (e.source as Window | null)?.postMessage(payload, '*');
        };
        installPlugin(data.url, false).then(
            p => reply({type: 'gandi3-plugin-dev:installed', name: p.name, id: p.id}),
            err => reply({
                type: 'gandi3-plugin-dev:failed',
                error: (err as Error).message
            })
        );
    };
    window.addEventListener('message', onMessage);
    // 告诉调试台可以开始了，省得它盲等。
    window.parent?.postMessage({type: 'gandi3-plugin-dev:ready'}, '*');

    return () => {
        window.removeEventListener('message', onMessage);
        delete w.__gandi3InstallPlugin;
    };
};
