/**
 * 动画页的数据：片段、动画机、参数。
 *
 * 读：VM 的 `runtime.animation.describe(target, objectId)`（按名字识别的片段和存档里的合在一起，识别规则只有
 * VM 那一份 `scratch-vm/src/engine/animation/detect.js`）。写：物体那一层的 `data.animation`，走
 * `engine/objects.ts` 的写路径（撤销、版本号、协作、碰撞索引失效都在那里）。
 *
 * 存档格式（设计稿第 11 节）：`{v: 1, clips: [只存改过的片段], machine}`。按名字识别、没改过的片段不写进作品。
 */

import {engine} from '@/vm/engine';
import * as objects from '@/engine/objects';
import {t} from '@/i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export const NS = 'animation';
export const DATA_VERSION = 1;

export type LoopMode = 'once' | 'hold' | 'loop' | 'pingpong';

export interface Frame {
    costume: string;
    d: number;
}

export interface Clip {
    id: string;
    name: string;
    fps: number;
    loop: LoopMode;
    /** 每个外观组的帧（造型全名）；没有外观组时只有 '' 一组。 */
    frames: Record<string, Frame[]>;
    events: Array<{at: number; name: string}>;
    sounds: Array<{at: number; sound: string}>;
    /** 属性轨道：只改画面（偏移、旋转、缩放、特效、显示），见 VM machine.js 的 TRACK_PROPS。 */
    tracks?: Track[];
    /** 按名字认出来的、还没改过（不在作品里）。 */
    auto: boolean;
    /** 由哪个按名字识别的片段改来的（改了名，识别出来的那份也不再冒出来）。 */
    source?: string | null;
}

export type TrackProp = 'offsetX' | 'offsetY' | 'rotation' | 'scaleX' | 'scaleY' | 'ghost' | 'brightness' | 'color' |
    'fisheye' | 'whirl' | 'pixelate' | 'mosaic' | 'visible';
export type Ease = 'step' | 'linear' | 'ease';

export interface Track {
    prop: TrackProp;
    ease: Ease;
    /** [拍, 值]，按拍排好。拍从片段开头算，可以落在两帧之间。 */
    keys: Array<[number, number]>;
}

export type ParamType = 'bool' | 'number' | 'trigger';
export type ParamSource = {kind: 'blocks'} | {kind: 'physics'; key: string} | {kind: 'var'; name: string} | {kind: 'motion'; key: string};

export interface Param {
    id: string;
    name: string;
    type: ParamType;
    source: ParamSource;
}

export type Op = '=' | '≠' | '>' | '<' | '≥' | '≤';
export interface Cond {
    param: string;
    op: Op;
    value: number | boolean;
}

/** 子动画机里的「出口」：转移的目标写它，就是走出这张图、交回外面那一层。 */
export const EXIT = '_exit_';

export interface Transition {
    id: string;
    /** null：从任意状态出发。 */
    from: string | null;
    /** 状态 id；子动画机里可以是 EXIT。 */
    to: string;
    when: Cond[];
    /** 立即 / 等这一遍播完。 */
    timing: 'now' | 'end';
    start: 'begin' | 'carry';
    interrupt: boolean;
    /** 至少播到百分之几才走（同 Unity 的 Exit Time，可以大于 100）；不写或 0 是不限。 */
    exitAt?: number;
    /** 属性轨道用几秒过渡过去（帧不过渡）。 */
    fade?: number;
    /** 任意状态出发、目标就是当前状态时也走（受伤中再受伤从头播）。 */
    self?: boolean;
}

export type StateKind = 'clip' | 'blend1d' | 'blend2d' | 'machine';

export interface BlendPoint {
    x: number;
    y: number;
    clip: string;
}

/** 一张图：动画机本身、动画层、子动画机都是这个形状。 */
export interface Graph {
    entry: string;
    states: State[];
    transitions: Transition[];
    /** 画布上「入口」「任意状态」「出口」三颗的位置。没有时按状态的范围摆，第一次改图时定下来（之后不跟着状态跑）。 */
    pins?: {entry?: [number, number]; any?: [number, number]; exit?: [number, number]};
}

export interface State {
    id: string;
    name: string;
    /** 不写是片段状态。 */
    kind?: StateKind;
    clip: string;
    x: number;
    y: number;
    /** 速度跟随一个数字参数：|参数| × speedScale %。 */
    speedParam?: string;
    speedScale?: number;
    /** 混合空间：按 x（和 y）两个数字参数挑最近的那个点的片段。 */
    blend?: {x: string; y?: string; points: BlendPoint[]};
    /** 子动画机。 */
    sub?: Graph;
}

/** 动画层：一张同样的图，只叠属性轨道、不换造型，按权重叠在第一层上。 */
export interface Layer extends Graph {
    id: string;
    name: string;
    /** 0–100。 */
    weight: number;
    on: boolean;
}

export interface Machine extends Graph {
    template: string;
    params: Param[];
    layers?: Layer[];
}

export interface AnimDoc {
    objectId: string;
    clips: Clip[];
    variants: string[];
    machine: Machine | null;
}

const runtimeAnim = (): Any => (engine.vm as Any)?.runtime?.animation ?? null;

/**
 * VM 的规则（帧怎么数、条件怎么算、轨道取值、混合空间挑哪个，`scratch-vm/src/engine/animation/machine.js`）。
 * 预览和转移列表直接用它，编辑器里不再抄一份。
 */
export const lib = (): Any => runtimeAnim()?.lib ?? null;

/** VM 的「试一试」沙盒（`runtime.animation.sandbox`）：和运行时同一套规则推一个替身。 */
export interface SandboxSnapshot {
    path: string[];
    layers: Array<{id: string; path: string[]; weight: number; lastEdge: string | null}>;
    clip: string | null;
    frame: number;
    costume: string | null;
    vis: Visual | null;
    lastEdge: string | null;
    values: Record<string, number | boolean>;
    exited: Record<string, boolean>;
}

export interface Sandbox {
    reset: () => Sandbox;
    setValue: (id: string, value: number | boolean) => void;
    trigger: (name: string) => void;
    travel: (name: string, walk: boolean) => void;
    step: (dt: number) => SandboxSnapshot;
}

export const sandboxOf = (target: Any, objectId: string): Sandbox | null => runtimeAnim()?.sandbox?.(target, objectId) ?? null;

/** 画面叠加量（VM machine.js 的 emptyVisual 那种）。 */
export interface Visual {
    ox: number;
    oy: number;
    rot: number;
    sx: number;
    sy: number;
    fx: Record<string, number>;
    hide: boolean;
}

/** 片段在 t 秒时是第几帧、这一遍里第几拍（属性轨道按它取值）。 */
export const clipAt = (frames: Frame[], fps: number, loop: LoopMode, time: number): {index: number; done: boolean; trackPos: number} => {
    const L = lib();
    if (!L || frames.length === 0) {
        return {index: 0, done: true, trackPos: 0};
    }
    const beats = L.beatsOf(frames) as number;
    const pos = Math.max(0, time * fps);
    const r = L.frameAtBeat(frames, loop, pos) as {index: number; done: boolean};
    let trackPos: number;
    if (loop === 'loop') {
        trackPos = pos % beats;
    } else if (loop === 'pingpong') {
        const p = pos % (2 * beats);
        trackPos = p > beats ? (2 * beats) - p : p;
    } else {
        trackPos = Math.min(beats, pos);
    }
    return {index: r.index, done: r.done, trackPos};
};

/** 一个片段在第 pos 拍的画面叠加量。 */
export const visualAt = (tracks: Track[] | undefined, pos: number): Visual | null => {
    const L = lib();
    if (!L || !tracks || tracks.length === 0) {
        return null;
    }
    const v = L.addTracks(L.emptyVisual(), tracks, pos, 1) as Visual;
    return L.isEmptyVisual(v) ? null : v;
};

/** 这个物体的造型全名属于哪个物体（最长的已标记文件夹前缀，和 VM / objects.ts 同一条规则）。 */
export const objectIdOfCostume = (target: Any, full: string): string => {
    const marks = objects.marksOf(target.id) ?? [];
    const at = full.lastIndexOf('//');
    const folder = at > 0 ? full.slice(0, at) : '';
    let best = '';
    for (const m of marks) {
        if ((folder === m || folder.startsWith(`${m}//`)) && m.length > best.length) {
            best = m;
        }
    }
    return best;
};

let seq = 0;
export const newId = (p: string): string => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

/** 这个角色、这个物体的动画。VM 还没有动画运行时（旧的 VM 产物）时是 null。 */
export const docFor = (target: Any, objectId: string): AnimDoc | null => {
    const anim = runtimeAnim();
    const d = anim && target ? anim.describe(target, objectId) : null;
    if (!d) {
        return null;
    }
    return {objectId: d.objectId, clips: d.clips as Clip[], variants: d.variants as string[], machine: (d.machine as Machine) ?? null};
};

const stored = (target: Any, objectId: string): {clips: Clip[]; machine: Machine | null} => {
    const raw = objects.layerData(target, objectId, NS) as {clips?: Clip[]; machine?: Machine | null};
    return {clips: Array.isArray(raw.clips) ? raw.clips : [], machine: raw.machine ?? null};
};

/** 写一份。第一次写动画数据时把积木装上（同瓦片地图：作品里有动画，积木栏里就有这一类）。 */
const write = (target: Any, objectId: string, patch: {clips?: Clip[]; machine?: Machine | null}, label: string, key?: string): void => {
    const toSave: Record<string, unknown> = {v: DATA_VERSION, ...patch};
    if (patch.clips) {
        // 存档里不带 auto 这个界面用的字段
        toSave.clips = patch.clips.map(({auto: _auto, ...rest}) => rest);
    }
    objects.setLayerData(target, objectId, NS, toSave, {label, key});
    const anim = runtimeAnim();
    anim?.invalidate?.();
    anim?.ensureBlocks?.();
};

/**
 * 改一个片段：自动片段一改就成了正式片段（设计稿 4.3），换一个新 id。
 * @returns 改完之后这个片段的 id
 */
export const updateClip = (target: Any, objectId: string, clip: Clip, patch: Partial<Clip>, key?: string): string => {
    const own = stored(target, objectId).clips;
    const id = clip.auto ? newId('c') : clip.id;
    const next: Clip = {...clip, ...(clip.auto ? {source: clip.name} : {}), ...patch, id, auto: false};
    const at = own.findIndex(c => c.id === clip.id || c.name === clip.name);
    const clips = at >= 0 ? own.map((c, i) => (i === at ? next : c)) : [...own, next];
    write(target, objectId, {clips}, t('修改动画片段「{name}」', {name: next.name}), key ?? `anim:clip:${id}`);
    return id;
};

export const addClip = (target: Any, objectId: string, name: string, frames: Record<string, Frame[]>,
    opts?: {fps?: number; loop?: LoopMode}): string => {
    const own = stored(target, objectId).clips;
    const id = newId('c');
    write(target, objectId, {clips: [...own, {id, name, fps: opts?.fps ?? 8, loop: opts?.loop ?? 'loop', frames, events: [], sounds: [],
        tracks: [], auto: false}]}, t('新建动画片段「{name}」', {name}));
    return id;
};

/** 删一个存档里的片段（按名字识别的那份删不掉：造型还在，它就还在，删掉的是改过的设置）。 */
export const removeClip = (target: Any, objectId: string, clip: Clip): void => {
    const own = stored(target, objectId).clips;
    write(target, objectId, {clips: own.filter(c => c.id !== clip.id)}, t('删除动画片段「{name}」', {name: clip.name}));
};

/** 图里用到这个片段名的地方（片段状态、混合空间的点、子动画机）换成新名字。 */
const renameInGraph = <G extends Graph>(g: G, from: string, to: string): G => ({
    ...g,
    states: g.states.map(s => ({
        ...s,
        clip: s.clip === from ? to : s.clip,
        ...(s.blend ? {blend: {...s.blend, points: s.blend.points.map(p => (p.clip === from ? {...p, clip: to} : p))}} : {}),
        ...(s.sub ? {sub: renameInGraph(s.sub, from, to)} : {})
    }))
});

/** 积木里选了这个片段的下拉（「播放动画 [跑]」这种）跟着改名，同造型改名。 */
const renameInBlocks = (target: Any, from: string, to: string): void => {
    const blocks = target?.blocks;
    const all = blocks?._blocks as Record<string, Any> | undefined;
    if (!all) {
        return;
    }
    const runtime = engine.vm?.runtime;
    const id = target.originalTargetId ?? target.id;
    let changed = false;
    for (const blockId of Object.keys(all)) {
        const b: Any = all[blockId];
        const field = b?.opcode === 'gandiAnimation_menu_clips' ? 'clips' : b?.opcode === 'gandiAnimation_menu_clipsAny' ? 'clipsAny' : null;
        if (field && b.fields?.[field]?.value === from) {
            b.fields[field].value = to;
            changed = true;
            runtime?.emitTargetBlocksChanged?.(id, ['update', {[blockId]: {[JSON.stringify(['fields', field, 'value'])]: to}}]);
        }
    }
    if (changed) {
        blocks.resetCache?.();
    }
};

/**
 * 片段改名：片段本身、动画机里引用它的状态（含各层、子动画机）一次写入，一步撤销；积木下拉里的名字也跟着改
 * （积木那部分不进撤销，和造型改名一样）。名字撞了自动加数字。
 * @returns 实际用的名字
 */
export const renameClip = (target: Any, objectId: string, clip: Clip, want: string, taken: string[]): string => {
    const name = uniqueClipName(want.trim(), taken.filter(n => n !== clip.name));
    if (!name || name === clip.name) {
        return clip.name;
    }
    const {clips: own, machine} = stored(target, objectId);
    const id = clip.auto ? newId('c') : clip.id;
    const next: Clip = {...clip, ...(clip.auto ? {source: clip.name} : {}), name, id, auto: false};
    const at = own.findIndex(c => c.id === clip.id || c.name === clip.name);
    const clips = at >= 0 ? own.map((c, i) => (i === at ? next : c)) : [...own, next];
    const patch: {clips: Clip[]; machine?: Machine | null} = {clips};
    if (machine) {
        patch.machine = {...renameInGraph(machine, clip.name, name),
            ...(machine.layers ? {layers: machine.layers.map(l => renameInGraph(l, clip.name, name))} : {})};
    }
    write(target, objectId, patch, t('重命名动画片段「{from}」为「{to}」', {from: clip.name, to: name}));
    renameInBlocks(target, clip.name, name);
    return name;
};

/** 复制一个片段（帧、事件、声音、属性轨道都带上），名字后面加数字。 @returns 新片段的名字 */
export const duplicateClip = (target: Any, objectId: string, clip: Clip, taken: string[]): string => {
    const own = stored(target, objectId).clips;
    const name = uniqueClipName(clip.name, taken);
    const {auto: _auto, source: _source, ...rest} = clip;
    write(target, objectId, {clips: [...own, {...JSON.parse(JSON.stringify(rest)), id: newId('c'), name, auto: false}]},
        t('复制动画片段「{name}」', {name: clip.name}));
    return name;
};

const uniqueClipName = (base: string, used: string[]): string => {
    if (!base || !used.includes(base)) {
        return base;
    }
    const stem = base.replace(/\d+$/, '') || base;
    for (let i = 2; ; i++) {
        if (!used.includes(`${stem}${i}`)) {
            return `${stem}${i}`;
        }
    }
};

export const setMachine = (target: Any, objectId: string, machine: Machine | null, label?: string): void =>
    write(target, objectId, {machine}, label ?? (machine ? t('修改动画机') : t('删除动画机')));

export const updateMachine = (target: Any, objectId: string, next: Machine, label?: string, key?: string): void =>
    write(target, objectId, {machine: next}, label ?? t('修改动画机'), key);

export interface LiveState {
    clip: string | null;
    frame: number;
    state: string | null;
    path: string[];
    layers: Array<{id: string; path: string[]; weight: number; lastEdge: string | null}>;
    values: Record<string, number | boolean>;
    lastEdge: string | null;
    history: Array<{from: string | null; to: string; edge: string | null; at: number}>;
    paused: boolean;
    yielded: boolean;
    stopped: boolean;
    override: boolean;
}

/** 这只角色运行时此刻的动画（运行时跟随用）；作品没在跑、这只没有播放状态是 null。 */
export const liveOf = (target: Any): LiveState | null => runtimeAnim()?.live?.(target) ?? null;

export type ParamValues = Record<string, number | boolean>;

/** 一条条件此刻满不满足（VM machine.js 的 condHolds）。 */
export const condHolds = (c: Cond, values: ParamValues, params: Param[]): boolean => Boolean(lib()?.condHolds(c, values, params));

/* ---------------- 导入（importers.ts）：一次写进好几个片段，一步撤销 ---------------- */

export interface ClipWrite {
    /** 被它顶替的片段：按名字识别出来的那份（改成正式片段、换新 id、记下 source），或存档里同名的那份；新建是 null。 */
    replaces: Clip | null;
    name: string;
    fps: number;
    loop: LoopMode;
    frames: Record<string, Frame[]>;
}

/** 写法同 updateClip / addClip，只是合成一次写入（撤销一步就把整次导入的片段设置撤掉）。返回各片段的 id。 */
export const writeClips = (target: Any, objectId: string, list: readonly ClipWrite[], label: string): string[] => {
    let own = stored(target, objectId).clips;
    const ids: string[] = [];
    for (const w of list) {
        const base = w.replaces;
        const patch = {name: w.name, fps: w.fps, loop: w.loop, frames: w.frames};
        if (base) {
            const id = base.auto ? newId('c') : base.id;
            const next: Clip = {...base, ...(base.auto ? {source: base.name} : {}), ...patch, id, auto: false};
            const at = own.findIndex(c => c.id === base.id || c.name === base.name);
            own = at >= 0 ? own.map((c, i) => (i === at ? next : c)) : [...own, next];
            ids.push(id);
        } else {
            const id = newId('c');
            own = [...own, {id, ...patch, events: [], sounds: [], tracks: [], auto: false}];
            ids.push(id);
        }
    }
    if (list.length) {
        write(target, objectId, {clips: own}, label);
    }
    return ids;
};

/**
 * 造型条「存为动画片段」：把挑中的几张造型（按造型顺序）存成一个片段，帧率用造型条预览的那个。
 * 名字取第一张去掉末尾数字（`跑1` → 「跑」），撞名加数字。几张不在同一个物体里时放在第一张所在的物体。
 * @returns 片段名
 */
export const saveCostumesAsClip = (target: Any, fulls: string[], fps: number): string => {
    const objectId = objectIdOfCostume(target, fulls[0]);
    const short = (fulls[0].split('//').pop() ?? '').replace(/[\s_-]*\d+$/, '') || t('片段', {_: '动画'});
    const used = docFor(target, objectId)?.clips.map(c => c.name) ?? [];
    let name = short;
    for (let i = 2; used.includes(name); i++) {
        name = `${short}${i}`;
    }
    addClip(target, objectId, name, {'': fulls.map(costume => ({costume, d: 1}))}, {fps: Math.max(1, Math.min(60, Math.round(fps)))});
    return name;
};
