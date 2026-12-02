import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {ancestorsOf, compareFolders, foldersFromEntries, normalizeFolder} from './folders';
import {asScriptEntry, isSnippetName} from './snippets';
import {particleEntries} from './particleEntries';
import {subscribeParticles} from '@/particles/store';

/**
 * 作品级资源库的快照：`vm.library.list()` 的结果，加上面板要用的索引与计数。
 *
 * 模块级、只订阅一次 VM，谁来问都给同一个对象（照 `scenes/useScenes.ts`）。面板不是
 * keepMounted 的，切标签就卸载；数据放这里才不会每次重挂都从零来。造型条 / 声音条 /
 * 角色列表的角标也从这里读 `usesOf`，**别在格子里直接调 VM** —— 一千个格子一千次
 * `usages()` 是灾难。
 *
 * VM 的事件是成串来的（一次操作能连发好几个 `targetsUpdate`），所以四个来源合并到
 * 一个 rAF 里，一帧只 `list()` 一次；结果没变（按签名比较）就不换对象，React 靠引用
 * 相等判断要不要重画。
 *
 * VM 侧的库还在另一位实现者手里：这里对 `engine.vm.library` 的每次访问都带守卫，
 * 缺方法时退化成空面板，不能让编辑器崩。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * `script`（代码片段）不是库里的条目，是 Gandi 的 JSON 资源投影过来的，跟 `file` 同源
 * —— 只是名字带着约定前缀的那些被摘出来另算一类。见 `library/snippets.ts`。
 */
export type EntryType = 'image' | 'sound' | 'file' | 'script' | 'particle';
export type UsageKind = 'costume' | 'sound';

/** 某个 target 里指着一个条目的一个造型 / 声音（ASSETS-DESIGN §2.1 Usage）。 */
export interface Usage {
    targetId: string;
    targetName: string;
    isStage: boolean;
    sceneId: string | null;
    sceneName: string | null;
    kind: UsageKind;
    index: number;
    /** 造型 / 声音自己的 id，增删重排后仍能定位。 */
    itemId: string;
    /** 用法自己的名字（可能含 `//` 文件夹前缀）。 */
    name: string;
}

export interface EntryMeta {
    width?: number;
    height?: number;
    sampleCount?: number;
    rate?: number;
    /** file 投影：字节数。 */
    size?: number;
    /** script 投影：这段有几块积木。 */
    blocks?: number;
    /** script 投影：首块的人话，缩略图画不出来时顶上。 */
    label?: string;
    /** particle 投影：几个发射器。 */
    emitters?: number;
    /** particle 投影：资源的版本号，缩略图按它重画。 */
    rev?: number;
}

/** 条目在面板眼里的样子（ASSETS-DESIGN §2.1 EntryView）。 */
export interface EntryView {
    id: string;
    name: string;
    /** `''` 为根。 */
    folder: string;
    type: EntryType;
    assetId: string;
    dataFormat: string;
    md5ext: string;
    meta: EntryMeta | null;
    /** 被几处造型 / 声音引用；file / script 投影是 null（它们没有引用统计）。 */
    uses: number | null;
    /** 字节数。 */
    size: number;
    /** 未引用且字节还没拿到（从服务器打开的作品，后台在拉）。 */
    pending: boolean;
    /** 字节拿不到了。 */
    broken: boolean;
}

export interface LibraryCounts {
    all: number;
    image: number;
    sound: number;
    file: number;
    script: number;
    particle: number;
    /** image + sound 且 uses 为 0；file 不算。 */
    unused: number;
    /** 每个文件夹里有多少条（含子文件夹）；根按 `''` 记。 */
    byFolder: Map<string, number>;
}

export interface LibrarySnapshot {
    /** 每次真有变化 +1。 */
    version: number;
    entries: EntryView[];
    byId: Map<string, EntryView>;
    /** 树上要画的全部文件夹（含空的和祖先），已排序，不含根。 */
    folders: string[];
    usesOf: (id: string | null | undefined) => number;
    counts: LibraryCounts;
    /** VM 没有库（还没接上、打包模式）时为 false，面板据此显示提示。 */
    available: boolean;
}

const EMPTY_COUNTS: LibraryCounts = {
    all: 0, image: 0, sound: 0, file: 0, script: 0, particle: 0, unused: 0, byFolder: new Map()
};

const EMPTY: LibrarySnapshot = {
    version: 0,
    entries: [],
    byId: new Map(),
    folders: [],
    usesOf: () => 0,
    counts: EMPTY_COUNTS,
    available: false
};

/** `vm.library`，拿不到就 null。A1 的库还没接上时整个面板都要能活。 */
export const libraryOf = (): Any | null => {
    try {
        const vm = engine.vm;
        return vm?.library ?? vm?.runtime?.library ?? null;
    } catch {
        return null;
    }
};

const TYPES: EntryType[] = ['image', 'sound', 'file', 'script', 'particle'];

/** 不进文件夹树、也没有引用数的那几类：Gandi 文件、代码片段、粒子资源。 */
const isProjection = (type: EntryType): boolean => type === 'file' || type === 'script' || type === 'particle';

const normaliseEntry = (raw: Any): EntryView | null => {
    if (!raw || typeof raw.id !== 'string') {
        return null;
    }
    const type = TYPES.includes(raw.type) ? raw.type as EntryType : null;
    if (!type) {
        return null;
    }
    const assetId = String(raw.assetId ?? '');
    const dataFormat = String(raw.dataFormat ?? '');
    const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta as EntryMeta : null;
    const usesRaw = raw.uses;
    return {
        id: raw.id,
        name: String(raw.name ?? ''),
        folder: isProjection(type) ? '' : normalizeFolder(String(raw.folder ?? '')),
        type,
        assetId,
        dataFormat,
        md5ext: String(raw.md5ext ?? (assetId && dataFormat ? `${assetId}.${dataFormat}` : '')),
        meta,
        uses: isProjection(type) || usesRaw === null || usesRaw === undefined ?
            null : (Number(usesRaw) || 0),
        size: Number(raw.size) || Number(meta?.size) || 0,
        pending: !!raw.pending,
        broken: !!raw.broken
    };
};

/** 一个 Usage 的规范化；VM 给的字段缺了就补空。 */
export const normaliseUsage = (raw: Any): Usage | null => {
    if (!raw || typeof raw.targetId !== 'string') {
        return null;
    }
    return {
        targetId: raw.targetId,
        targetName: String(raw.targetName ?? ''),
        isStage: !!raw.isStage,
        sceneId: typeof raw.sceneId === 'string' ? raw.sceneId : null,
        sceneName: typeof raw.sceneName === 'string' ? raw.sceneName : null,
        kind: raw.kind === 'sound' ? 'sound' : 'costume',
        index: Number(raw.index) || 0,
        itemId: String(raw.itemId ?? ''),
        name: String(raw.name ?? '')
    };
};

/**
 * 变没变的签名：条目的 id / 内容 / 名字 / 文件夹 / 引用数 / 状态，再加文件夹表。
 *
 * `targetsUpdate` 拖角色时每帧都来，每帧都换快照会让一千个瓦片一帧重画一次；
 * 拼一个字符串比一次重画便宜得多。
 */
const signatureOf = (entries: EntryView[], folders: string[]): string => {
    let s = '';
    for (const e of entries) {
        s += `${e.id}${e.assetId}${e.name}${e.folder}${e.uses}${
            e.pending ? 1 : 0}${e.broken ? 1 : 0}${e.size}\u0001${e.meta?.rev ?? ''}\n`;
    }
    return `${s}${folders.join('')}`;
};

const build = (entries: EntryView[], folders: string[], available: boolean,
    version: number): LibrarySnapshot => {
    const byId = new Map<string, EntryView>();
    const byFolder = new Map<string, number>();
    const counts: LibraryCounts = {
        all: 0, image: 0, sound: 0, file: 0, script: 0, particle: 0, unused: 0, byFolder
    };
    for (const e of entries) {
        byId.set(e.id, e);
        counts.all += 1;
        counts[e.type] += 1;
        if (!isProjection(e.type) && e.uses === 0) {
            counts.unused += 1;
        }
        // 文件和代码片段没有文件夹，也不算进「未归类」：它们是只读投影，不进树。
        if (isProjection(e.type)) {
            continue;
        }
        byFolder.set(e.folder, (byFolder.get(e.folder) ?? 0) + 1);
        if (e.folder) {
            for (const ancestor of ancestorsOf(e.folder)) {
                byFolder.set(ancestor, (byFolder.get(ancestor) ?? 0) + 1);
            }
        }
    }
    return {
        version,
        entries,
        byId,
        folders,
        usesOf: id => (id ? (byId.get(id)?.uses ?? 0) : 0),
        counts,
        available
    };
};

let snapshot: LibrarySnapshot = EMPTY;
let signature = '';
let version = 0;
let installed = false;
let primed = false;
let queued = false;
const listeners = new Set<() => void>();

const read = (): {entries: EntryView[]; folders: string[]; available: boolean} => {
    const lib = libraryOf();
    if (!lib || typeof lib.list !== 'function') {
        return {entries: [], folders: [], available: false};
    }
    let raw: Any[] = [];
    try {
        raw = lib.list() ?? [];
    } catch (err) {
        console.warn('[library] list() 失败', err);
        return {entries: [], folders: [], available: true};
    }
    const entries: EntryView[] = [];
    for (const item of raw) {
        const view = normaliseEntry(item);
        if (!view) {
            continue;
        }
        /*
         * 代码片段是「文件」投影里名字带 `snippets/` 前缀的那些。
         *
         * 在这里改类型而不是在 VM 里加一类：片段本来就是普通的 Gandi JSON 资源，VM 一行
         * 都不用改，作品照旧存得下、老编辑器照旧打得开。
         */
        entries.push(
            view.type === 'file' && isSnippetName(view.name, view.dataFormat) ?
                asScriptEntry(view) : view
        );
    }
    // 粒子资源不在 VM 的库里，在粒子扩展的作品配置里，投影成一类（见 particleEntries.ts）
    entries.push(...particleEntries());
    // 空文件夹只在 `library.folders` 里（有条目的从条目推导）。Set 或数组都接。
    let empty: string[] = [];
    try {
        const f = lib.folders;
        empty = f instanceof Set ? [...f] : (Array.isArray(f) ? f : []);
    } catch {
        empty = [];
    }
    return {entries, folders: foldersFromEntries(entries, empty).sort(compareFolders), available: true};
};

/**
 * 事件来的时候没人订阅：只记一笔，等下一次有人读快照（getLibrarySnapshot）再重读。
 *
 * 监听只装一次、从不摘，造型条和资源库面板关掉之后它照样挂在 VM 上。重读一次不便宜：
 * `list()` 之外，每个粒子效果的引用数要把全部积木扫一遍（particleUseCount）。台风模拟器
 * （三万多积木、八个粒子效果）每次二十多毫秒，作品跑起来 targetsUpdate 每帧一次，打开过一次
 * 造型页之后编辑器就一直卡在每秒七八百毫秒上（#349）。
 */
let stale = false;

/** 重读一次；内容没变（签名相同）就留着原来的快照对象。 */
const reread = (notify: boolean): void => {
    const {entries, folders, available} = read();
    const next = signatureOf(entries, folders);
    if (next === signature && snapshot.available === available && snapshot !== EMPTY) {
        return;
    }
    signature = next;
    version += 1;
    snapshot = build(entries, folders, available, version);
    if (notify) {
        for (const fn of listeners) {
            fn();
        }
    }
};

const refresh = (): void => reread(true);

/** 合并到下一帧：一次操作 VM 会连发好几个事件。 */
const schedule = (): void => {
    if (listeners.size === 0) {
        stale = true;
        return;
    }
    if (queued) {
        return;
    }
    queued = true;
    const run = (): void => {
        queued = false;
        refresh();
    };
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(run);
    } else {
        setTimeout(run, 0);
    }
};

/**
 * targetsUpdate 引起的重读最多一秒一次：**先读，再限速**。
 *
 * 用法的增删改 VM 自己会发 LIBRARY_UPDATE（那一路照旧下一帧就读），这里只是兜底；可
 * targetsUpdate 在作品运行、拖角色的时候每帧都来，九成九只是有人挪了一步。距上次够久（多半是
 * 用户刚做了什么）当场读，紧跟着再来的攒到一秒后读一次。和 vm/useTargets 的「长相限速」同一个做法。
 */
const TARGETS_MS = 1000;
let targetsAt = 0;
let targetsTimer: ReturnType<typeof setTimeout> | null = null;

const onTargetsUpdate = (): void => {
    if (listeners.size === 0) {
        stale = true;
        return;
    }
    if (targetsTimer !== null) {
        return;
    }
    const wait = targetsAt + TARGETS_MS - Date.now();
    if (wait <= 0) {
        targetsAt = Date.now();
        schedule();
        return;
    }
    targetsTimer = setTimeout(() => {
        targetsTimer = null;
        targetsAt = Date.now();
        schedule();
    }, wait);
};

const install = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    const vm = engine.vm;
    try {
        // 库自己的变化：增删改名、移动、引用数重算，VM 合并成一次发。
        vm.on?.('LIBRARY_UPDATE', schedule);
        // 引用数靠用法扫描；用法的增删改都会发这个。限速见 onTargetsUpdate。
        vm.on?.('targetsUpdate', onTargetsUpdate);
        // 换作品：库整份换掉。
        vm.runtime?.on?.('PROJECT_LOADED', schedule);
        // 切场景：用法的 sceneName / 活动场景变了，详情里「非当前场景」的标注要换。
        vm.on?.('SCENE_SWITCHED', schedule);
        // Gandi 的散装文件（含代码片段）增删改名都只发这一个，库自己的事件不管它们。
        vm.runtime?.on?.('GANDI_ASSET_UPDATE', schedule);
        // 粒子资源增删改名（粒子编辑器、积木）
        subscribeParticles(schedule);
    } catch (err) {
        console.warn('[library] 订阅 VM 事件失败', err);
    }
};

/**
 * 同步读当前快照，给不在 React 里的代码用（拖放落点、动作层）。
 *
 * 第一次读、以及没人订阅期间有过变化（stale）时，顺手从 VM 取一份但不通知 —— 这会在别的
 * 组件渲染途中被调，那时候 setState 会被 React 警告。
 */
export const getLibrarySnapshot = (): LibrarySnapshot => {
    install();
    if (!primed || stale) {
        primed = true;
        stale = false;
        reread(false);
    }
    return snapshot;
};

/** 马上重新 `list()` 一次（动作之后不想等事件时用）。 */
export const refreshLibrary = (): void => {
    install();
    primed = true;
    refresh();
};

const subscribe = (fn: () => void): (() => void) => {
    install();
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const useLibrary = (): LibrarySnapshot => useSyncExternalStore(subscribe, getLibrarySnapshot);

/**
 * 某个 `libraryId` 被几处使用。给造型条 / 声音条 / 角色列表的角标用。
 *
 * 没有 id（老作品还没建库、非阻塞装载的占位造型）按 0 算 —— 角标不画。
 */
export const useUsesOf = (libraryId: string | null | undefined): number =>
    useLibrary().usesOf(libraryId);

/**
 * 一个条目的全部用法，直接问 VM（同步、只读）。
 *
 * 不进快照：一千个条目每个都带用法数组太重，而只有详情面板和删除确认框要看它。
 */
export const usagesOf = (id: string): Usage[] => {
    const lib = libraryOf();
    if (!lib || typeof lib.usages !== 'function') {
        return [];
    }
    try {
        const raw: Any[] = lib.usages(id) ?? [];
        const out: Usage[] = [];
        for (const item of raw) {
            const u = normaliseUsage(item);
            if (u) {
                out.push(u);
            }
        }
        return out;
    } catch {
        return [];
    }
};
