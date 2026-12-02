import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {tm} from '@/i18n';

/**
 * 场景列表，照 VM `getScenes()` 给的样子，外加 `getSceneStates()` 的运行状态。
 *
 * 每项带 `targets`，是为了让 App 认得出休眠角色：它们不在 `runtime.targets`
 * 里，可它们的面板还留在布局里，标题得有名字、内容得知道该指向哪个场景。
 */
export interface SceneTargetSummary {
    id: string;
    name: string;
    isStage: boolean;
}

/** VM 那边机器可读的四态；对外那六种说法由它加 `paused` 加线程数推出来。 */
export type SceneState = 'unloaded' | 'loading' | 'dormant' | 'live';

/** 界面上说的六种状态，见设计文档第一节的映射表。 */
export type SceneStatus = 'unloaded' | 'loading' | 'dormant' | 'paused' | 'running' | 'ready';

export const SCENE_STATUS_TEXT: Record<SceneStatus, string> = {
    unloaded: tm('未加载'),
    loading: tm('加载中'),
    dormant: tm('休眠'),
    paused: tm('已暂停'),
    running: tm('运行中'),
    ready: tm('就绪')
};

export interface SceneSummary {
    id: string;
    name: string;
    isEntry: boolean;
    /**
     * 舞台此刻在演它。**跟「正在编辑」是两回事**：积木、绿旗、红旗切场景只动这一个，
     * 用户在编辑的那个场景原地不动。
     */
    isCurrent: boolean;
    /** 用户在改它 —— 角色列表、工作区、积木栏看的是这个场景。只有编辑器里的动作改得动。 */
    isEditing: boolean;
    /** 这个场景自己的角色数，不含跨场景角色。 */
    spriteCount: number;
    /** 另外出现在这个场景里的跨场景角色数。 */
    sharedCount: number;
    targets: SceneTargetSummary[];
    /** 装着没有；卸载态的卡片整体压暗，缩略图沿用最后一次抓的那张。 */
    loaded: boolean;
    state: SceneState;
    paused: boolean;
    /** 舞台上画的是不是它。恰有一个场景是前台，而在场的可以有好几个。 */
    foreground: boolean;
    /**
     * 它此刻有几条线程。
     *
     * **每帧都在变**，所以只在「运行中」显示：停一个场景是把线程置成 DONE，真正摘掉
     * 要等下一帧，那一瞬间读到的是旧值，别让状态点闪成「休眠 · 3 条线程」。
     */
    threadCount: number;
    cloneCount: number;
}

export interface ScenesSnapshot {
    scenes: SceneSummary[];
    /** 舞台在演哪个。 */
    currentId: string | null;
    /** 编辑器在看哪个。两个可以不是同一个 —— 那正是积木切场景时不该打断编辑的意思。 */
    editingId: string | null;
    entryId: string | null;
}

/** 六种说法由 state + paused + 线程数推出来，不单独存。 */
export const sceneStatus = (scene: SceneSummary): SceneStatus => {
    if (scene.state === 'unloaded' || scene.state === 'loading' || scene.state === 'dormant') {
        return scene.state;
    }
    if (scene.paused) {
        return 'paused';
    }
    return scene.threadCount > 0 ? 'running' : 'ready';
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/*
 * 数一数发了几次、问了几次。
 *
 * 只给控制台和浏览器里的检查看（`window.__scenesDebug`），编辑器自己一个字都不读
 * —— 「面板打开、作品在跑，重渲染次数有界」那条验证数的就是 publishes。
 */
export const scenesDebug = {publishes: 0, polls: 0};
if (typeof window !== 'undefined') {
    (window as unknown as {__scenesDebug: typeof scenesDebug}).__scenesDebug = scenesDebug;
}

const EMPTY: ScenesSnapshot = {scenes: [], currentId: null, editingId: null, entryId: null};

/** 状态还没读到时按「在场、没跑」算：老 VM 没有进程这套，卡片也不该画成未加载。 */
const DEFAULT_STATE = {
    state: 'live' as SceneState,
    paused: false,
    foreground: false,
    editing: false,
    threadCount: 0,
    cloneCount: 0
};

/*
 * 模块级，不是组件级。
 *
 * 顶栏的切换器、场景面板、App 的面板列表都要这份，而且非 React 的代码（剪贴板、
 * 舞台输入）也要能同步读到 —— 所以只订阅一次 VM，谁来问都给同一个对象。对象只在
 * 真有更新时才换，useSyncExternalStore 靠引用相等判断要不要重画。
 */
let snapshot: ScenesSnapshot = EMPTY;
/** 上一次发出去的那份长什么样；一模一样就不换对象，也就不重渲染。 */
let signature = '';
let primed = false;
let installed = false;
const listeners = new Set<() => void>();

/** `getScenes()` 那半份：增删改名入口顺序，只在真的改了的时候来。 */
let listItems: Any[] = [];
/** `getSceneStates()` 那半份，按 id 索引。 */
let stateById = new Map<string, Any>();

const readList = (): Any[] => {
    try {
        const list = engine.vm.getScenes?.();
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
};

/** 老 VM 没有这个方法；没有就当作每个场景都在场，界面退回到只认列表的样子。 */
const readStates = (): Map<string, Any> => {
    const map = new Map<string, Any>();
    try {
        const states = engine.vm.getSceneStates?.();
        if (Array.isArray(states)) {
            for (const one of states) {
                map.set(String(one?.id ?? ''), one);
            }
        }
    } catch {
        /* 读不到就留空，compose 会用 DEFAULT_STATE 顶上 */
    }
    return map;
};

const compose = (): ScenesSnapshot => {
    const scenes: SceneSummary[] = listItems.map(s => {
        const id = String(s?.id ?? '');
        const st = stateById.get(id);
        const isCurrent = !!s?.isCurrent;
        return {
            id,
            name: String(s?.name ?? ''),
            isEntry: !!s?.isEntry,
            isCurrent,
            // 老 VM 没有编辑场景这个概念，那时「正在编辑」就是「正在显示」，界面退回原样
            isEditing: s?.isEditing === undefined ? isCurrent : !!s.isEditing,
            spriteCount: Number(s?.spriteCount) || 0,
            sharedCount: Number(s?.sharedCount) || 0,
            targets: (Array.isArray(s?.targets) ? s.targets : []).map((t: Any) => ({
                id: String(t?.id ?? ''),
                name: String(t?.name ?? ''),
                isStage: !!t?.isStage
            })),
            loaded: s?.loaded === undefined ? true : !!s.loaded,
            state: (st?.state ?? DEFAULT_STATE.state) as SceneState,
            paused: !!(st?.paused ?? DEFAULT_STATE.paused),
            foreground: st ? !!st.foreground : isCurrent,
            threadCount: Number(st?.threadCount) || 0,
            cloneCount: Number(st?.cloneCount) || 0
        };
    });
    return {
        scenes,
        currentId: scenes.find(s => s.isCurrent)?.id ?? null,
        editingId: scenes.find(s => s.isEditing)?.id ?? null,
        entryId: scenes.find(s => s.isEntry)?.id ?? null
    };
};

/**
 * 换一份新的出去，但**只在内容真的变了的时候**。
 *
 * `threadCount` 每帧都在动，而下面那个轮询是 5Hz —— 不比一次的话，作品一跑起来
 * 整条订阅链每 200ms 就重渲染一次，哪怕线程数根本没变（作品停着的时候尤其）。
 */
const publish = (): void => {
    const next = compose();
    const sign = JSON.stringify(next);
    if (sign === signature) {
        return;
    }
    signature = sign;
    snapshot = next;
    scenesDebug.publishes += 1;
    for (const fn of listeners) {
        fn();
    }
};

/*
 * 线程数只能靠问。
 *
 * VM 的 SCENE_STATE_UPDATE 只在状态真的换了的时候发（进出场、暂停、卸载），**绝不
 * 每帧发** —— 但「就绪 ↔ 运行中」和线程数本身是每帧都在变的东西，没有事件。所以面
 * 板打开着的时候按 5Hz 问一次 `getSceneStates()`，页面在后台就跳过；面板一关，
 * 定时器就停掉，别的地方（顶栏胶囊、App 的面板列表）不为此付一分钱。
 */
const POLL_MS = 200;
let timer = 0;
let liveSubscribers = 0;

const startPolling = (): void => {
    if (timer) {
        return;
    }
    timer = window.setInterval(() => {
        if (document.visibilityState !== 'visible') {
            return;
        }
        scenesDebug.polls += 1;
        stateById = readStates();
        publish();
    }, POLL_MS);
};

const stopPolling = (): void => {
    if (timer) {
        window.clearInterval(timer);
        timer = 0;
    }
};

const refreshAll = (list?: Any[]): void => {
    listItems = Array.isArray(list) ? list : readList();
    stateById = readStates();
    publish();
};

const install = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    // 增删改名 / 入口 / 顺序 / 切换 / 装载完成 / 清空，VM 都发这个，带着最新列表。
    // 有社区扩展会用空参数 emit 事件，所以没带列表就自己再取一次。
    engine.vm.on('SCENES_UPDATE', (list: unknown) => {
        refreshAll(Array.isArray(list) ? (list as Any[]) : undefined);
    });
    /*
     * 进程状态。这个事件 VM 只在 runtime 上发，没有转到 vm 上，所以听 runtime。
     * 负载就是 states()，但列表那半份可能同时也变了（进出场会改 list() 里的 targets），
     * 一起重取一次，省得两个来源各说各话。
     */
    engine.vm.runtime.on('SCENE_STATE_UPDATE', () => refreshAll());
    // 换作品时 VM 会先清空再装，SCENES_UPDATE 理应到；这条是兜底，晚到总比不到好。
    engine.vm.runtime.on('PROJECT_LOADED', () => refreshAll());
};

/**
 * 同步读当前场景列表，给不在 React 里的代码用。
 *
 * 第一次读的时候顺手从 VM 取一份，但不通知订阅者 —— 这个函数会在别的组件渲染
 * 途中被调用，这时候去 setState 会被 React 警告。
 */
export const getScenesSnapshot = (): ScenesSnapshot => {
    install();
    if (!primed) {
        primed = true;
        listItems = readList();
        stateById = readStates();
        snapshot = compose();
        signature = JSON.stringify(snapshot);
    }
    return snapshot;
};

const subscribe = (fn: () => void): (() => void) => {
    install();
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 要看线程数的那一份订阅：多了一个 5Hz 轮询，最后一个走了就停。 */
const subscribeLive = (fn: () => void): (() => void) => {
    const off = subscribe(fn);
    liveSubscribers += 1;
    if (liveSubscribers === 1) {
        startPolling();
    }
    return () => {
        off();
        liveSubscribers -= 1;
        if (liveSubscribers === 0) {
            stopPolling();
        }
    };
};

/**
 * 场景列表。
 *
 * `{live: true}` 是「我要看线程数」：只有场景面板这么要，它开着的时候才有轮询。
 * 不要它的地方拿到的 `threadCount` 是上一次事件时的值，别拿去做判断。
 */
export const useScenes = (options?: {live?: boolean}): ScenesSnapshot =>
    useSyncExternalStore(options?.live ? subscribeLive : subscribe, getScenesSnapshot);

/*
 * 正在装载 / 正在卸载的场景。
 *
 * `loadScene` 可能要几秒，按钮期间得转圈且点不动；这不是 VM 的状态（VM 那边只有
 * 'loading'，而卸载是同步的），所以在这里单独记一份，面板和休眠角色的占位共用。
 */
const pendingIds = new Set<string>();
const pendingListeners = new Set<() => void>();

export const isScenePending = (id: string): boolean => pendingIds.has(id);

export const setScenePending = (id: string, on: boolean): void => {
    if (on === pendingIds.has(id)) {
        return;
    }
    if (on) {
        pendingIds.add(id);
    } else {
        pendingIds.delete(id);
    }
    for (const fn of pendingListeners) {
        fn();
    }
};

const subscribePending = (fn: () => void): (() => void) => {
    pendingListeners.add(fn);
    return () => {
        pendingListeners.delete(fn);
    };
};

/** 这个场景此刻有没有在装载 / 卸载。 */
export const useScenePending = (id: string): boolean =>
    useSyncExternalStore(subscribePending, () => pendingIds.has(id));

