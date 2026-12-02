import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {EFFECTS_PAGE, openRigPage} from '@/engine/rigSession';

/**
 * 粒子扩展的控制器，和作品里的粒子效果。
 *
 * 控制器在粒子扩展的包里（gandi-engine/packages/particles），它把自己登记在 runtime 上的
 * 特效注册表里（`Symbol.for('gandi.fx.v1')`，能力名 particles）。扩展没装时拿到 null，
 * 编辑器和资源库据此显示「装上粒子扩展」。
 *
 * 效果的真相在控制器里（跟着作品存），这里只是订阅它、给 React 一个快照。快照里的每一个是效果文档
 * （形状见 model.ts；控制器的 listEffects / builtinEffects / exampleEffects 给的）。
 * 注册表的 notify 很频繁（发射器每次变都发），所以按「控制器、state 对象、效果版本号」
 * 三样比较，没变就不换快照。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const REGISTRY = Symbol.for('gandi.fx.v1');

export interface ParticleEmitter {
    id: string;
    name: string;
    [key: string]: Any;
}

/** 一个效果（效果文档）。名字沿用旧的：资源库、页签标题都按这个名字引用。 */
export interface ParticleAsset {
    id: string;
    name: string;
    folder?: string;
    /** 定位用的那一层。 */
    main: string;
    layers: ParticleEmitter[];
    /** 效果参数（放到角色上之后还能调、积木能改的旋钮）。 */
    params?: Any[];
    rev: number;
    builtin?: boolean;
    [key: string]: Any;
}

export interface ParticleSnapshot {
    controller: Any | null;
    /** 作品里的，按名字排。 */
    assets: ParticleAsset[];
    /** 内置预设，只读。 */
    builtin: ParticleAsset[];
    /** 示例（新建页「看示例」）：每个演示一种玩法，新建出来是普通效果。 */
    examples: ParticleAsset[];
    version: number;
}

const EMPTY: ParticleSnapshot = {controller: null, assets: [], builtin: [], examples: [], version: 0};

export const particleController = (): Any | null => {
    try {
        return (engine.vm?.runtime as Any)?.[REGISTRY]?.getCapability?.('particles') ?? null;
    } catch {
        return null;
    }
};

let snapshot = EMPTY;
let signature: unknown[] = [];
let version = 0;
let installed = false;
let unsubscribeRegistry: (() => void) | null = null;
let hookedRegistry: Any = null;
let hookedController: Any = null;
const listeners = new Set<() => void>();

const onAssets = (): void => refresh();

const refresh = (): void => {
    const runtime = engine.vm?.runtime as Any;
    const registry = runtime?.[REGISTRY];
    if (registry && registry !== hookedRegistry) {
        unsubscribeRegistry?.();
        hookedRegistry = registry;
        unsubscribeRegistry = registry.subscribe(() => refresh());
    }
    const c = particleController();
    if (c !== hookedController) {
        hookedController?.assetListeners?.delete(onAssets);
        hookedController = c;
        c?.assetListeners?.add(onAssets);
    }
    const next = [c, c?.state, c?.state?.assets, c?.assetVersion ?? 0];
    if (next.length === signature.length && next.every((v, i) => v === signature[i]) && snapshot !== EMPTY) {
        return;
    }
    signature = next;
    version += 1;
    let assets: ParticleAsset[] = [];
    let builtin: ParticleAsset[] = [];
    let examples: ParticleAsset[] = [];
    try {
        assets = c?.listEffects?.() ?? [];
        builtin = c?.builtinEffects?.() ?? [];
        examples = c?.exampleEffects?.() ?? [];
    } catch (err) {
        console.warn('[particles] 读效果失败', err);
    }
    snapshot = {controller: c, assets, builtin, examples, version};
    for (const fn of listeners) {
        fn();
    }
};

const install = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    installEntry();
    const vm = engine.vm as Any;
    // 扩展装上、换作品：控制器可能换了一个（或者第一次出现）
    vm?.on?.('EXTENSION_ADDED', refresh);
    vm?.runtime?.on?.('PROJECT_LOADED', refresh);
    refresh();
};

const subscribe = (fn: () => void): (() => void) => {
    install();
    listeners.add(fn);
    return () => listeners.delete(fn);
};

/** 资源库也要跟着粒子资源变（它把粒子投影成一类条目）。 */
export const subscribeParticles = subscribe;

export const getParticleSnapshot = (): ParticleSnapshot => {
    install();
    return snapshot;
};

export const useParticles = (): ParticleSnapshot => useSyncExternalStore(subscribe, getParticleSnapshot);

/** id → 资源（作品里的优先，其次预设、示例）。 */
export const findAsset = (s: ParticleSnapshot, id: string | null): ParticleAsset | null =>
    (id ? s.assets.find(a => a.id === id) ?? s.builtin.find(a => a.id === id) ?? s.examples.find(a => a.id === id) ?? null : null);

/* ---- 编辑器正在编辑哪一个 -------------------------------------------------- */

/*
 * 粒子编辑器是一个页签，编辑「当前资源」。当前资源存在这里（不进作品），资源库双击、
 * 装配台「编辑」都是先设它再把页签打开。
 */
let current: string | null = null;
const currentListeners = new Set<() => void>();

export const currentParticleAsset = (): string | null => current;

export const setCurrentParticleAsset = (id: string | null): void => {
    if (current === id) {
        return;
    }
    current = id;
    for (const fn of currentListeners) {
        fn();
    }
};

export const useCurrentParticleAsset = (): string | null => useSyncExternalStore(
    fn => {
        currentListeners.add(fn);
        return () => currentListeners.delete(fn);
    },
    currentParticleAsset
);

/** 页签标题里的资源名：「粒子 · 篝火」。 */
export const currentParticleName = (): string | null => {
    const s = getParticleSnapshot();
    return findAsset(s, current)?.name ?? null;
};

interface DockLike {
    openBeside: (panel: string, beside: string, opts?: {activate?: boolean}) => void;
}

/*
 * 粒子编辑器在装配编辑器的「粒子效果」页里（particles/rigPage.tsx）：打开它就是打开装配、翻到那一页。
 * `dock` 参数留着是老调用方的签名，不再用它开页签。
 */
const openPage = (): void => {
    openRigPage(EFFECTS_PAGE);
};

/** 打开粒子编辑器的起始页（从预设或空白新建）。 */
export const openParticleStart = (_dock?: DockLike | null): void => {
    setCurrentParticleAsset(null);
    openPage();
};

/** 在粒子编辑器里打开一个资源。 */
export const openParticleEditor = (id: string, _dock?: DockLike | null): void => {
    setCurrentParticleAsset(id);
    openPage();
};

/*
 * 打开一个内置模板去编辑时，编辑器会在第一次改动时另存一份。打开它的地方（角色栏那一件、放置页）
 * 想让自己跟着改挂那份，就留一个回调：模板 id → 另存出来的 id。
 */
const forkHooks = new Map<string, (id: string) => void>();
export const takeForkHook = (from: string): ((id: string) => void) | undefined => {
    const fn = forkHooks.get(from);
    forkHooks.delete(from);
    return fn;
};

/** 打开粒子编辑器：给了 id 就编辑它，不给就打开上次那个（没有就是新建页）。 */
export const openParticles = (id?: string | null, opts?: {onFork?: (id: string) => void}): void => {
    if (id) {
        setCurrentParticleAsset(id);
        if (opts?.onFork) {
            forkHooks.set(id, opts.onFork);
        }
    }
    openPage();
};

/* 新建页一打开落在哪一栏（首次提示的「看示例」要直接落在示例那一栏） */
let startTab: 'templates' | 'examples' = 'templates';
export const takeStartTab = (): 'templates' | 'examples' => {
    const tab = startTab;
    startTab = 'templates';
    return tab;
};

/** 新建粒子效果：打开编辑器的新建页。 */
export const createParticles = (tab: 'templates' | 'examples' = 'templates'): void => {
    startTab = tab;
    openParticleStart();
};

function installEntry (): void {
    (window as Any).__gandi3Particles = {open: openParticles, create: createParticles};
}

// 模块一加载就挂上：积木栏按钮可能在任何订阅之前就被点
installEntry();
