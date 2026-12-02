/**
 * 多场景下的「读哪一边」：把 VM 的场景进程表（getScenes / getSceneStates）整理成一份状态表，
 * 并给运行器的读状态、断言、setup 提供按场景定域的查找（舞台、角色、变量）。
 *
 * - 缺省 = 前台场景；明确给了 scene 就读那个场景（休眠场景的角色在 SceneManager 里，不在 runtime.targets 里）。
 * - 已卸载 / 加载中的场景没有 target 可读：E_SCENE_UNLOADED / E_SCENE_LOADING，提示先 load。
 * - 跨场景角色（sceneId '*'，全局单例）不属于任何单场景，单列为 shared。
 * - 同名角色（VM 允许跨场景同名）不指定场景、而它出现在不止一个场景里 → E_AMBIGUOUS_SPRITE，不取第一个。
 * - VM 不支持场景（旧 VM / 测试里的假 VM）时整套退回旧行为：前台舞台 + runtime.targets。
 */
import {FileError} from './virtualFiles';
import {MIN_SCENE_ID_PREFIX, assertionSceneRef, resolveSceneRef, shortSceneId, type SceneListItem} from './sceneRef';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface SceneInfo extends SceneListItem {
    isEntry: boolean;
    state: string;
    foreground: boolean;
    paused: boolean;
    receivesInput: boolean;
    threadCount: number;
    cloneCount: number;
    spriteCount: number;
    editing: boolean;
}

export const scenesSupported = (vm: Any): boolean => typeof vm?.getScenes === 'function' &&
    typeof vm?.getSceneStates === 'function' && !!vm?.runtime?.scenes;

/** getScenes() 与 getSceneStates() 按 id 合并后的场景表（不支持场景的 VM 返回 []）。 */
export const sceneInfos = (vm: Any): SceneInfo[] => {
    if (!scenesSupported(vm)) return [];
    const list: Any[] = vm.getScenes() ?? [];
    const states = new Map<string, Any>((vm.getSceneStates() ?? []).map((item: Any) => [item.id, item]));
    return list.map(item => {
        const state = states.get(item.id) ?? {};
        return {id: item.id, name: item.name, isEntry: !!item.isEntry, state: String(state.state ?? (item.loaded ? 'dormant' : 'unloaded')),
            foreground: state.foreground ?? !!item.isCurrent, paused: !!state.paused,
            receivesInput: state.receivesInput ?? !!item.isCurrent, threadCount: state.threadCount ?? 0,
            cloneCount: state.cloneCount ?? 0, spriteCount: state.spriteCount ?? item.spriteCount ?? 0,
            editing: !!(state.editing ?? item.isEditing)};
    });
};

/** 给结果里放的状态表：scenes:[{id,name,state,isEntry,foreground,paused,receivesInput,threadCount,cloneCount}] */
export const sceneTable = (vm: Any) => sceneInfos(vm).map((info, _at, all) => ({id: info.id, name: info.name, ref: assertionSceneRef(info, all), state: info.state,
    isEntry: info.isEntry, foreground: info.foreground, paused: info.paused, receivesInput: info.receivesInput,
    threadCount: info.threadCount, cloneCount: info.cloneCount}));

export const foregroundScene = (vm: Any): SceneInfo | null => sceneInfos(vm).find(info => info.foreground) ?? null;

export const sceneBrief = (info: SceneInfo | null) => info ? {id: info.id, name: info.name} : null;

export const hasMultipleScenes = (vm: Any): boolean => scenesSupported(vm) && (vm.getScenes()?.length ?? 0) > 1;

/** 解析 vm 里的场景引用（id / 名字 / id 前缀）。 */
export const resolveScene = (vm: Any, ref: unknown): SceneInfo => {
    const infos = sceneInfos(vm);
    if (!infos.length) throw new FileError('E_UNKNOWN_SCENE', 'This runner has no scene support', undefined, {ref});
    return resolveSceneRef(infos, ref);
};

export interface Scope {
    scene: SceneInfo | null;
    stage: Any;
    /** 本场景的原始角色（不含舞台、克隆体、跨场景角色） */
    originals: Any[];
    /** 全部跨场景角色 */
    shared: Any[];
    /** 是不是调用方明确指定的场景 */
    explicit: boolean;
}

const requireLoaded = (info: SceneInfo): void => {
    if (info.state === 'unloaded') throw new FileError('E_SCENE_UNLOADED', `Scene ${JSON.stringify(info.name)} is unloaded; ` +
        'load it first (scene_runtime action "load", gandi scene load NAME) before reading it',
    undefined, {scene: {id: info.id, name: info.name, state: info.state}, hint: 'scene_runtime load'});
    if (info.state === 'loading') throw new FileError('E_SCENE_LOADING', `Scene ${JSON.stringify(info.name)} is still loading; ` +
        'retry in a moment', undefined, {scene: {id: info.id, name: info.name, state: info.state}});
};

export const sharedTargets = (vm: Any): Any[] => scenesSupported(vm) ? vm.runtime.scenes.sharedTargets?.() ?? [] : [];

const scopeOfInfo = (vm: Any, info: SceneInfo, explicit: boolean): Scope => {
    requireLoaded(info);
    const scenes = vm.runtime.scenes;
    const record = scenes.get(info.id);
    const stage = scenes.stageOfScene(record) ?? vm.runtime.getTargetForStage?.();
    const originals = (scenes.targetsOfScene(record) as Any[]).filter(target => target.isOriginal !== false && !target.isStage);
    return {scene: info, stage, originals, shared: sharedTargets(vm), explicit};
};

/** 读哪一边：ref 缺省 = 前台场景。VM 不支持场景时退回旧行为（scene 为 null）。 */
export const scopeFor = (vm: Any, ref?: unknown): Scope => {
    if (!scenesSupported(vm) || !sceneInfos(vm).length) {
        if (ref !== undefined && ref !== null) throw new FileError('E_UNKNOWN_SCENE', 'This runner has no scene support', undefined, {ref});
        return {scene: null, stage: vm.runtime.getTargetForStage?.(), explicit: false, shared: [],
            originals: ((vm.runtime.targets ?? []) as Any[]).filter(target => target.isOriginal && !target.isStage)};
    }
    if (ref !== undefined && ref !== null) return scopeOfInfo(vm, resolveScene(vm, ref), true);
    const foreground = foregroundScene(vm);
    if (!foreground) return {scene: null, stage: vm.runtime.getTargetForStage?.(), explicit: false, shared: sharedTargets(vm),
        originals: ((vm.runtime.targets ?? []) as Any[]).filter(target => target.isOriginal && !target.isStage)};
    return scopeOfInfo(vm, foreground, false);
};

export interface SpriteHit {
    target: Any;
    scene: SceneInfo | null;
    shared: boolean;
}

/**
 * 按名字找角色。指定了场景：只在那个场景（和它里面的跨场景角色）里找；没指定：全作品里找，
 * 只在一个场景里有就用那个，在多个场景里都有 → E_AMBIGUOUS_SPRITE。找不到返回 null。
 */
export const lookupSprite = (vm: Any, name: string, sceneRef?: unknown): SpriteHit | null => {
    if (!scenesSupported(vm) || !sceneInfos(vm).length) {
        const target = vm.runtime.getSpriteTargetByName(name);
        return target ? {target, scene: null, shared: false} : null;
    }
    const sharedHit = (): SpriteHit | null => {
        const target = sharedTargets(vm).find(item => item.getName?.() === name);
        return target ? {target, scene: null, shared: true} : null;
    };
    if (sceneRef !== undefined && sceneRef !== null) {
        const scope = scopeFor(vm, sceneRef);
        const target = scope.originals.find(item => item.getName() === name);
        if (target) return {target, scene: scope.scene, shared: false};
        const shared = sharedHit();
        return shared && vm.runtime.scenes.isInScene(shared.target, scope.scene!.id) ? shared : null;
    }
    const infos = sceneInfos(vm);
    const listed: Any[] = vm.getScenes() ?? [];
    const candidates = infos.filter(info => (listed.find(item => item.id === info.id)?.targets ?? [])
        .some((item: Any) => !item.isStage && item.name === name));
    if (candidates.length > 1) {
        throw new FileError('E_AMBIGUOUS_SPRITE', `Sprite ${JSON.stringify(name)} exists in ${candidates.length} scenes ` +
            `(${candidates.map(info => JSON.stringify(info.name)).join(', ')}); qualify it with a scene: ` +
            `scene:"…" in the query, or Scene:${name}.x in an assertion`, undefined,
        {sprite: name, scenes: candidates.map(info => ({id: info.id, shortId: shortSceneId(info.id), name: info.name, state: info.state,
            ref: assertionSceneRef(info, infos)})),
            hint: 'pass scene (read_state/run read) or write Scene:Sprite.prop in assertions/setup'});
    }
    if (candidates.length === 1) {
        const scope = scopeOfInfo(vm, candidates[0], false);
        const target = scope.originals.find(item => item.getName() === name);
        return target ? {target, scene: candidates[0], shared: false} : null;
    }
    return sharedHit();
};

/** 保证场景装载着（已卸载的装回来，加载中的等它）；装不回来抛 E_SCENE_LOAD_FAILED。 */
export const ensureSceneLoaded = async (vm: Any, info: SceneListItem): Promise<void> => {
    const now = sceneInfos(vm).find(item => item.id === info.id);
    if (now && now.state !== 'unloaded' && now.state !== 'loading') return;
    let ok: unknown;
    try { ok = await vm.loadScene(info.id); } catch (error) {
        throw new FileError('E_SCENE_LOAD_FAILED', `Scene ${JSON.stringify(info.name)} could not be loaded: ` +
            String((error as Error)?.message ?? error), undefined, {scene: {id: info.id, name: info.name}});
    }
    if (ok === false) throw new FileError('E_SCENE_LOAD_FAILED', `Scene ${JSON.stringify(info.name)} could not be loaded`,
        undefined, {scene: {id: info.id, name: info.name}});
};

/** 角色的克隆体（同一个 sprite 的非原始 target）。休眠 / 后台没有克隆体时是空表。 */
export const clonesOf = (vm: Any, original: Any): Any[] =>
    (vm.runtime.targets as Any[]).filter(target => !target.isOriginal && target.sprite === original.sprite);

/**
 * 一个名字（变量 / 列表 / 角色 / 广播）带场景限定时的拆分：冒号前的文字对得上某个场景才算限定（带引号的一律算限定）；
 * 对不上就整串当旧写法的名字（名字里本来就有冒号的变量），unmatched 记下那段没对上的文字，找不到名字时拿来提示。
 * 冒号前的文字同时对上多个场景 → E_SCENE_AMBIGUOUS（不猜）。
 */
export const qualify = (vm: Any, text: string, fallbackScene?: string | null,
    splitter?: (text: string) => {scene: string | null; name: string; quoted: boolean}):
    {scene: string | null; name: string; unmatched: string | null} => {
    if (splitter) {
        const parts = splitter(text);
        if (parts.scene !== null && !parts.quoted) {
            // 场景 id 里可以有冒号（ab:cdef）：不加引号时，第一个冒号之后的某个冒号之前的整段恰好是某个场景的 id 前缀，就按场景解析
            const infos = sceneInfos(vm);
            const raw = text.trim();
            const first = raw.indexOf(':');
            for (let at = raw.lastIndexOf(':'); at > first && infos.length; at = raw.lastIndexOf(':', at - 1)) {
                const prefix = raw.slice(0, at).trim();
                const rest = raw.slice(at + 1).trim();
                if (prefix.length >= MIN_SCENE_ID_PREFIX && rest && infos.filter(info => info.id.startsWith(prefix)).length === 1)
                    return {scene: prefix, name: rest, unmatched: null};
            }
        }
        if (parts.scene !== null && sceneInfos(vm).length) {
            if (parts.quoted) return {scene: parts.scene, name: parts.name, unmatched: null};
            try { resolveSceneRef(sceneInfos(vm), parts.scene); return {scene: parts.scene, name: parts.name, unmatched: null}; } catch (error) {
                if ((error as {code?: string}).code === 'E_SCENE_AMBIGUOUS') throw error;
                return {scene: fallbackScene ?? null, name: text, unmatched: parts.scene};
            }
        }
    }
    return {scene: fallbackScene ?? null, name: text, unmatched: null};
};
