/**
 * 数据面板的「有哪些东西可看」：编辑场景里的舞台变量、场景变量、每个角色的私有变量，加几样传感值。
 *
 * 这一层只管**名单**，不管值。名单只在变量增删改名、换编辑场景、角色进出时才变，而值每帧都在变；
 * 两者分开，名单才能「内容没变就不换对象」——`targetsUpdate` 作品一跑起来每帧来一次，名单要是
 * 每次都换新的，面板就跟着每帧整个重画（见 CLAUDE.md「targetsUpdate 每帧来一次」那条）。
 */
import {engine} from '@/vm/engine';
import {displayName} from '@/vm/displayName';
import {categoryOfName, shortNameOf} from '@/blocks/variables';
import {allProviders, subscribeProviders, valuesOf} from './providers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type EntryKind = 'var' | 'list' | 'sensor';
export type EntryScope = 'global' | 'scene' | 'local' | 'sensor';
export type SensorId = 'timer' | 'mouse' | 'answer';

export interface Entry {
    /**
     * 跨重开作品也认得出来的键：钉住存的就是它。变量 id 随作品存，角色按名字认（target id
     * 不一定跟着存档走）。
     */
    key: string;
    kind: EntryKind;
    /** 变量 id；传感值是 SensorId。 */
    varId: string;
    /** 运行名，原样（可能带 `分类//`）。 */
    name: string;
    /** `分类//名字` 的分类，没有是空串。 */
    category: string;
    /** 去掉分类的名字。 */
    short: string;
    scope: EntryScope;
    /** 私有变量所在角色（本体）的 target id；舞台 / 场景变量是编辑场景舞台的 id；传感值 null。 */
    ownerId: string | null;
    /** 角色的显示名；舞台、传感值是空串。 */
    ownerName: string;
    cloud: boolean;
}

export type GroupKind = 'stage' | 'scene' | 'sprite' | 'sensor' | 'ext';

export interface Group {
    key: string;
    kind: GroupKind;
    /** 角色组：角色显示名；场景组：场景名；其余空串（标题在画的地方翻）。 */
    label: string;
    targetId: string | null;
    entries: Entry[];
}

export interface Structure {
    groups: Group[];
    /** 内容签名：一样就是同一份名单。 */
    sig: string;
    /** key → entry，钉住那一组和右栏按键找。 */
    byKey: Map<string, Entry>;
}

const runtime = (): Any => engine.vm?.runtime;
const scenesOf = (): Any => runtime()?.scenes ?? null;

/** 编辑场景的舞台：休眠的也算（积木把舞台切走了，用户仍在这一场里查）。 */
export const editingStage = (): Any => {
    const rt = runtime();
    return rt?.getEditingStage?.() ?? rt?.getTargetForStage?.() ?? null;
};

/**
 * 角色面板列的那一批：编辑场景自己的原始 target 加出现在它里面的跨场景角色。不用
 * `runtime.targets`——后台在跑的场景的角色也在里面，而编辑场景可能一个都不在（休眠）。
 */
export const editingTargets = (): Any[] => {
    const scenes = scenesOf();
    if (scenes && typeof scenes.editingPanelTargets === 'function') {
        try {
            return scenes.editingPanelTargets() ?? [];
        } catch {
            // 装载中场景记录还没建好：退回在场的
        }
    }
    return (runtime()?.targets ?? []).filter((t: Any) => t.isOriginal);
};

const sceneVarIds = (): Set<string> | null => {
    const ids = scenesOf()?.sceneVarIds;
    return ids instanceof Set ? ids : null;
};

const editingSceneName = (): string => {
    const scenes = scenesOf();
    try {
        return String(scenes?.editingScene?.()?.name ?? '');
    } catch {
        return '';
    }
};

const sceneCount = (): number => {
    const list = scenesOf()?.scenes;
    return Array.isArray(list) ? list.length : 1;
};

const SENSOR_IDS: SensorId[] = ['timer', 'mouse', 'answer'];

/** 传感值在名单里的样子；名字在画的地方翻（见 DataPanel 的 SENSOR_TITLES）。 */
const sensorEntry = (id: SensorId): Entry => ({
    key: `sensor:${id}`, kind: 'sensor', varId: id, name: id, category: '', short: id,
    scope: 'sensor', ownerId: null, ownerName: '', cloud: false
});

const entryOf = (variable: Any, scope: EntryScope, ownerId: string, ownerName: string): Entry | null => {
    if (!variable || variable.type === 'broadcast_msg') {
        return null;
    }
    const name = String(variable.name ?? '');
    const kind: EntryKind = variable.type === 'list' ? 'list' : 'var';
    return {
        key: `${kind}:${scope === 'local' ? ownerName : '_stage_'}:${variable.id}`,
        kind,
        varId: String(variable.id),
        name,
        category: categoryOfName(name),
        short: shortNameOf(name),
        scope,
        ownerId,
        ownerName,
        cloud: !!variable.isCloud
    };
};

/** 同一个分类里按名字排：变量在前、列表在后，和积木栏一样。 */
const byName = (a: Entry, b: Entry): number => {
    if (a.kind !== b.kind) {
        return a.kind === 'var' ? -1 : 1;
    }
    return a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric: true});
};

/**
 * 现算一份名单。只遍历原始 target 的变量表：几百个变量也就零点几毫秒。克隆体不进名单
 * ——它们的私有变量是本体那一项下面的「N 个值」，数量在取值时现数。
 */
export const buildStructure = (): Structure => {
    const groups: Group[] = [];
    const stage = editingStage();
    const sceneIds = sceneVarIds();
    const multi = sceneCount() > 1;
    if (stage) {
        const global: Entry[] = [];
        const scene: Entry[] = [];
        // 只取可枚举的键：场景变量在别的场景的占位实例是不可枚举的，见 VM variable.js
        for (const id of Object.keys(stage.variables ?? {})) {
            const isScene = !!sceneIds?.has(id);
            const entry = entryOf(stage.variables[id], isScene ? 'scene' : 'global', stage.id, '');
            if (entry) {
                (isScene ? scene : global).push(entry);
            }
        }
        groups.push({key: 'g:stage', kind: 'stage', label: '', targetId: stage.id, entries: global.sort(byName)});
        if (scene.length > 0 || (multi && sceneIds && sceneIds.size > 0)) {
            groups.push({
                key: 'g:scene', kind: 'scene', label: editingSceneName(), targetId: stage.id,
                entries: scene.sort(byName)
            });
        }
    }
    const seen = new Set<string>();
    for (const target of editingTargets()) {
        if (!target || target.isStage || seen.has(target.id)) {
            continue;
        }
        seen.add(target.id);
        const ownerName = displayName(target.sprite?.name ?? target.getName?.() ?? '', true);
        const entries: Entry[] = [];
        for (const id of Object.keys(target.variables ?? {})) {
            const entry = entryOf(target.variables[id], 'local', target.id, ownerName);
            if (entry) {
                entries.push(entry);
            }
        }
        if (entries.length > 0) {
            groups.push({key: `g:sprite:${target.id}`, kind: 'sprite', label: ownerName, targetId: target.id, entries: entries.sort(byName)});
        }
    }
    groups.push({key: 'g:sensor', kind: 'sensor', label: '', targetId: null, entries: SENSOR_IDS.map(sensorEntry)});

    // 扩展通过 Scratch.gandi.data.registerProvider 给的全局数据：一个扩展一组，只读，当传感值那样读
    for (const p of allProviders()) {
        const values = valuesOf(p);
        if (values.length === 0) {
            continue;
        }
        groups.push({
            key: `g:ext:${p.id}`, kind: 'ext', label: p.name, targetId: null,
            entries: values.map(v => ({
                key: `ext:${p.id}:${v.id}`, kind: 'sensor', varId: `ext:${p.id}:${v.id}`, name: String(v.label ?? v.id),
                category: '', short: String(v.label ?? v.id), scope: 'sensor', ownerId: null, ownerName: '', cloud: false
            }))
        });
    }

    const byKey = new Map<string, Entry>();
    const parts: string[] = [];
    for (const g of groups) {
        parts.push(`${g.key}\u0001${g.label}`);
        for (const e of g.entries) {
            byKey.set(e.key, e);
            parts.push(`${e.key}\u0002${e.name}\u0002${e.cloud ? 1 : 0}\u0002${e.ownerId ?? ''}`);
        }
    }
    return {groups, sig: parts.join('\u0003'), byKey};
};

/* ---- 名单的订阅：只在真变了的时候换对象 ---------------------------------------- */

const EMPTY: Structure = {groups: [], sig: '', byKey: new Map()};
let current: Structure = EMPTY;
const subs = new Set<() => void>();
let detach: (() => void) | null = null;
let timer = 0;
let lastRun = 0;

/**
 * 最多每 250ms 重算一次。`targetsUpdate` 每帧都来，重算本身很便宜（只遍历原始 target 的变量表），
 * 但没必要一帧算一次；签名一样就到此为止，不通知任何人。
 */
const THROTTLE_MS = 250;

const recompute = (): void => {
    timer = 0;
    lastRun = performance.now();
    const next = buildStructure();
    if (next.sig === current.sig) {
        return;
    }
    current = next;
    for (const fn of [...subs]) {
        fn();
    }
};

const schedule = (): void => {
    if (timer) {
        return;
    }
    const wait = Math.max(0, THROTTLE_MS - (performance.now() - lastRun));
    timer = window.setTimeout(recompute, wait);
};

const VM_EVENTS = ['targetsUpdate', 'workspaceUpdate', 'SCENES_UPDATE', 'SCENE_SWITCHED'];
const RUNTIME_EVENTS = ['PROJECT_LOADED', 'PROJECT_CHANGED', 'SCENES_UPDATE', 'SCENE_SWITCHED'];

const attach = (): void => {
    const vm = engine.vm as Any;
    const rt = vm?.runtime;
    VM_EVENTS.forEach(ev => vm?.on?.(ev, schedule));
    RUNTIME_EVENTS.forEach(ev => rt?.on?.(ev, schedule));
    // 扩展的数据项可能随时增减（注册、撤销，或者 values() 返回的条数变了）：每秒对一次名单
    const offProviders = subscribeProviders(schedule);
    const poll = window.setInterval(() => {
        if (allProviders().some(p => p.values)) {
            schedule();
        }
    }, 1000);
    detach = () => {
        offProviders();
        window.clearInterval(poll);
        VM_EVENTS.forEach(ev => vm?.off?.(ev, schedule));
        RUNTIME_EVENTS.forEach(ev => rt?.off?.(ev, schedule));
        if (timer) {
            window.clearTimeout(timer);
            timer = 0;
        }
    };
};

/** 面板挂着才挂监听；最后一个订阅者走了就全部摘掉，面板关着零开销。 */
export const subscribeStructure = (fn: () => void): (() => void) => {
    if (subs.size === 0) {
        attach();
        current = buildStructure();
    }
    subs.add(fn);
    return () => {
        subs.delete(fn);
        if (subs.size === 0) {
            detach?.();
            detach = null;
        }
    };
};

export const structureSnapshot = (): Structure => current;

/** 立刻重算一次（自己刚改了名单之类）。 */
export const refreshStructure = (): void => {
    if (subs.size > 0) {
        recompute();
    }
};
