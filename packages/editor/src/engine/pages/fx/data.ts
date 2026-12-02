import {engine} from '@/vm/engine';
import * as objects from '@/engine/objects';
import {particleController} from '@/particles/store';
import type {Item} from '@/engine/types';
import {costumeKey} from '@/vm/tree';

/**
 * 「光与粒子」页的数据层：这一页是谁的、它身上（或场景里）有哪些灯和发射器、在舞台上的什么位置，
 * 以及增删改。界面（FxRoot、Canvas、几张卡片）只跟这里打交道。
 *
 * 数据放在哪：
 *  - 挂在角色上的灯 / 发射器：物体（造型文件夹）的一列件（`light` / `emitter`），位置是相对挂点的
 *    偏移 dx / dy（角色本地坐标，y 向下，不乘大小）；一件要么整组共用，要么只属于一张造型；
 *  - 场景里摆的灯：舞台那节「光照」的 `lights`，舞台坐标（y 向上）；场景里的发射器：舞台那节
 *    `particles` 的 `emitters`；
 *  - 角色的受光 / 挡光：角色上 `lighting` 那一节，物体 → 文件夹 → 单张造型逐层覆盖；
 *  - 场景的光：舞台那节「光照」；视角在场景公共的 `world` 一节，光照、物理、瓦片读同一份。
 *
 * 光照有哪些字段、默认值、预设、风格，粒子有哪些效果，都从两个扩展的运行时句柄读，宿主不写死。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;
export type Dict = Record<string, Any>;

export const LIGHT = 'light';
export const EMITTER = 'emitter';
/** 角色受光 / 挡光那一节：存档里的节名是 `lighting`（和场景那一节同名，一个在角色上、一个在舞台上）。 */
export const MATERIAL = 'lighting';
export const SCENE = 'lighting';
export const SCENE_PARTICLES = 'particles';
export const WORLD = 'world';

const LIGHTING_KEY = Symbol.for('gandi.lighting.runtime');

const runtime = (): Any => (engine.vm?.runtime as Any) ?? null;

/* ---------------------------------------------------------------- 两个扩展 */

/** 光照扩展的运行时句柄（没装光照就是 null）。 */
export const lightingHandle = (): Any | null => runtime()?.[LIGHTING_KEY] ?? null;

export interface Preset {
    id: string;
    label: string;
    patch: Dict;
    thumb?: string;
}

/** 光照扩展报上来的数据样子：默认值、预设、风格、名额、法线贴图工具。 */
export interface LightingModel {
    version?: number;
    defaults: {light: Dict; sceneLight?: Dict; material: Dict; scene: Dict};
    presets: Preset[];
    styles: Preset[];
    styleKeys?: string[];
    limits?: {lights: number; shadowed: number};
    words?: (view: string) => Record<string, {label: string; hint: string}>;
    /** 存为风格 / 改名前问一句：和内置的、已有的重名吗。 */
    styleNameTaken?: (name: string, custom: unknown, exceptId?: string) => boolean;
    fresh?: {
        light: (preset?: string) => Dict;
        sceneLight: (preset?: string) => Dict;
        material: () => Dict;
        scene: () => Dict;
        style: (name: string, scene: Dict) => Dict;
    };
    normalMap: {fromCostume: (costume: Any) => Promise<string>; pick: () => Promise<string>};
}

export const lightingModel = (): LightingModel | null => lightingHandle()?.model ?? null;

/** 粒子控制器（没装粒子就是 null）。 */
export const particles = (): Any | null => particleController();

const LIGHT_FALLBACK: Dict = {
    on: true, name: '', type: 'point', color: '#ffc27a', intensity: 140, radius: 200, falloff: 1, halo: 60, height: 80,
    shadows: true, shadowSoftness: 100, direction: 0, angle: 50, softness: 12, flicker: 'none', flickerSpeed: 100,
    flickerAmount: 100, whenHidden: 'off'
};

export const lightDefaults = (scene: boolean): Dict => {
    const m = lightingModel();
    if (!m) {
        return LIGHT_FALLBACK;
    }
    const base = (scene ? m.defaults.sceneLight : null) ?? m.defaults.light;
    return {...LIGHT_FALLBACK, ...base};
};

export const materialDefaults = (): Dict => ({...(lightingModel()?.defaults.material ?? {})});

export const sceneDefaults = (): Dict => ({...(lightingModel()?.defaults.scene ?? {})});

/** 灯的预设。 */
export const presets = (): Preset[] => (lightingModel()?.presets ?? []);

/** 内置的画面风格。 */
export const styles = (): Preset[] => (lightingModel()?.styles ?? []);

const EMITTER_FALLBACK: Dict = {on: true, name: '', anchor: '', dx: 0, dy: 0, effect: 'fire', when: 'always', order: 'front', rotate: true, inside: false};
const SCENE_EMITTER_FALLBACK: Dict = {on: true, name: '', x: 0, y: 0, effect: 'rain', when: 'always', order: 'front'};

/** 发射器「什么时候发」「画在哪」各有哪几种（角色身上的和场景里的不一样），粒子扩展报。 */
export const emitterChoices = (scene: boolean): {when: string[]; order: string[]} => {
    const model = particles()?.model;
    const pick = (group: Any, fallback: string[]): string[] => {
        const list = scene ? group?.sceneEmitter : group?.emitter;
        return Array.isArray(list) && list.length ? list.map(String) : fallback;
    };
    return {
        when: pick(model?.when, scene ? ['always', 'manual'] : ['always', 'moving', 'appear', 'disappear', 'manual']),
        order: pick(model?.order ?? model?.layer, scene ? ['front', 'back', 'screen'] : ['front', 'back'])
    };
};

export const emitterDefaults = (scene: boolean): Dict => {
    const d = particles()?.model?.defaults;
    return {...(scene ? SCENE_EMITTER_FALLBACK : EMITTER_FALLBACK), ...((scene ? d?.sceneEmitter : d?.emitter) ?? {})};
};

/* ---------------------------------------------------------------- 角色 */

export const stageTarget = (): Any | null => runtime()?.getTargetForStage?.() ?? null;

/** 舞台上的本体角色（不含舞台、不含克隆体），按图层从下到上。 */
export const sprites = (): Any[] => {
    const list = (runtime()?.targets ?? []).filter((x: Any) => !x.isStage && x.isOriginal !== false);
    return [...list].sort((a: Any, b: Any) => (a.getLayerOrder?.() ?? 0) - (b.getLayerOrder?.() ?? 0));
};

export const spriteById = (id: string | null): Any | null =>
    (id ? (runtime()?.targets ?? []).find((x: Any) => x.id === id && !x.isStage) ?? null : null);

export const nameOf = (target: Any): string => String(target?.getName?.() ?? target?.sprite?.name ?? '');

/** 当前造型（VM 的造型对象，法线贴图要用）。 */
export const costumeOf = (target: Any): Any => target?.sprite?.costumes?.[target.currentCostume] ?? null;

/** 当前造型的缩略图地址。 */
export const costumeUrl = (target: Any): string => {
    try {
        return costumeOf(target)?.asset?.encodeDataURI?.() ?? '';
    } catch {
        return '';
    }
};

/** 角色在舞台上的外框（舞台坐标，y 向上）；画不出来（藏着、没造型）时按造型大小估一个。 */
export const boundsOf = (target: Any): {left: number; right: number; top: number; bottom: number} | null => {
    const r = runtime()?.renderer;
    try {
        const b = r?.getBounds?.(target.drawableID);
        if (b && Number.isFinite(b.left) && b.right > b.left && b.top > b.bottom) {
            return {left: b.left, right: b.right, top: b.top, bottom: b.bottom};
        }
    } catch {
        // 藏着的角色有时量不出来，走下面的估算
    }
    const c = costumeOf(target);
    if (!c) {
        return null;
    }
    const res = Number(c.bitmapResolution) || 1;
    const s = Math.abs(Number(target.size) || 100) / 100;
    const w = ((Number(c.size?.[0]) || 48) / res) * s;
    const h = ((Number(c.size?.[1]) || 48) / res) * s;
    const cx = ((Number(c.rotationCenterX) || 0) / res) * s;
    const cy = ((Number(c.rotationCenterY) || 0) / res) * s;
    return {left: target.x - cx, right: target.x - cx + w, top: target.y + cy, bottom: target.y + cy - h};
};

/* ---------------------------------------------------------------- 坐标 */

export interface Pt {
    x: number;
    y: number;
}

/**
 * 角色本地坐标（y 向下、不乘大小，造型的旋转中心是原点）→ 舞台坐标（y 向上）。
 * 和 fx-core host.js 的 localOnStage 同一条公式，含三种旋转方式。
 */
export const toStage = (target: Any, lx: number, ly: number): Pt => {
    const s = (Number(target.size) || 100) / 100;
    const x = lx * s;
    const y = -ly * s;
    const style = target.rotationStyle ?? 'all around';
    if (style !== 'all around') {
        const flip = style === 'left-right' && target.direction < 0 ? -1 : 1;
        return {x: target.x + (x * flip), y: target.y + y};
    }
    const rad = ((90 - target.direction) * Math.PI) / 180;
    return {x: target.x + (x * Math.cos(rad)) - (y * Math.sin(rad)), y: target.y + (x * Math.sin(rad)) + (y * Math.cos(rad))};
};

/** toStage 反过来。 */
export const toLocal = (target: Any, sx: number, sy: number): Pt => {
    const s = (Number(target.size) || 100) / 100 || 1;
    const dx = sx - target.x;
    const dy = sy - target.y;
    const style = target.rotationStyle ?? 'all around';
    let x = dx;
    let y = dy;
    if (style !== 'all around') {
        x = style === 'left-right' && target.direction < 0 ? -dx : dx;
    } else {
        const rad = ((90 - target.direction) * Math.PI) / 180;
        x = (dx * Math.cos(rad)) + (dy * Math.sin(rad));
        y = (-dx * Math.sin(rad)) + (dy * Math.cos(rad));
    }
    return {x: x / s, y: -y / s};
};

/** 角色这一刻朝哪（Scratch 角度），只有任意旋转的才转；左右翻转的另算。 */
const facing = (target: Any): number => ((target.rotationStyle ?? 'all around') === 'all around' ? target.direction : 90);

/** 挂点在角色当前造型上的位置（本地坐标）；空串是造型中心。 */
const anchorOf = (target: Any, anchor: string): Pt => (anchor ? objects.runtimeAnchor(target, anchor) : null) ?? {x: 0, y: 0};

/* ---------------------------------------------------------------- 选中的是什么 */

export type LightRef = {kind: 'light'; spriteId: string | null; id: string};
export type EmitterRef = {kind: 'emitter'; spriteId: string | null; id: string};
export type ItemRef = LightRef | EmitterRef;

/**
 * 选中的东西。`self` 是这一页的主人自己（角色那一层是这个角色，场景那一层是场景）；
 * `sprite` 只在场景那一层出现：点了画布上的某个角色，不换层。
 */
export type Sel =
    | {kind: 'self'}
    | {kind: 'sprite'; spriteId: string}
    | ItemRef;

export const isItem = (s: Sel | null): s is ItemRef => Boolean(s) && (s?.kind === 'light' || s?.kind === 'emitter');

export const sameSel = (a: Sel | null, b: Sel | null): boolean => {
    if (!a || !b || a.kind !== b.kind) {
        return false;
    }
    if (isItem(a) && isItem(b)) {
        return a.id === b.id && a.spriteId === b.spriteId;
    }
    if (a.kind === 'sprite' && b.kind === 'sprite') {
        return a.spriteId === b.spriteId;
    }
    return true;
};

const nsOf = (ref: ItemRef): string => (ref.kind === 'light' ? LIGHT : EMITTER);

/* ---------------------------------------------------------------- 场景 */

/** 场景的光照设置（合上默认值）。 */
export const sceneSettings = (): Dict => ({...sceneDefaults(), ...(objects.sceneData<Dict>(SCENE))});

export type View = 'side' | 'topdown' | 'oblique';

/** 视角：场景公共的那一份（光照、物理、瓦片读同一份）。 */
export const viewOf = (): View => {
    const v = objects.sceneData<Dict>(WORLD).view;
    return v === 'topdown' ? 'topdown' : v === 'oblique' ? 'oblique' : 'side';
};

export const setView = (view: View, label: string): void => {
    objects.setSceneData(WORLD, {v: 1, view}, {label});
};

/** 场景那一节第一次写的时候带上版本号。 */
const sceneStamp = (): Dict => (objects.sceneData<Dict>(SCENE).v === undefined ? (lightingModel()?.fresh?.scene?.() ?? {}) : {});

export const setScene = (patch: Dict, opts?: {key?: string; label?: string}): void => {
    objects.setSceneData(SCENE, {...sceneStamp(), ...patch}, opts);
};

/** 场景里和粒子有关的两项：全场上限、自动降画质。 */
export const sceneParticles = (): Dict =>
    ({max: 10000, adaptive: false, ...(particles()?.model?.defaults?.scene ?? {}), ...objects.sceneData<Dict>(SCENE_PARTICLES)});

export const setSceneParticles = (patch: Dict, opts?: {key?: string; label?: string}): void => {
    objects.setSceneData(SCENE_PARTICLES, patch, opts);
};

/** 自己存的风格。 */
export interface SavedStyle {
    id: string;
    name: string;
    values: Dict;
}

export const savedStyles = (): SavedStyle[] => {
    const list = objects.sceneData<Dict>(SCENE).styles;
    return Array.isArray(list) ? list.filter(s => s && typeof s === 'object' && s.id).map(s => ({...s, values: s.values ?? {}})) : [];
};

/** 这个名字能不能用：不能空、不能和内置的或已经存的重名（积木按名字找）。 */
export const styleNameTaken = (name: string, exceptId?: string): boolean => {
    const text = name.trim();
    if (!text) {
        return true;
    }
    const custom = objects.sceneData<Dict>(SCENE).styles;
    const ask = lightingModel()?.styleNameTaken;
    if (ask) {
        return ask(text, Array.isArray(custom) ? custom : [], exceptId);
    }
    return styles().some(s => s.label === text || s.id === text) || savedStyles().some(s => s.id !== exceptId && s.name === text);
};

/** 给「存为风格」起一个不重的名字：「我的风格」「我的风格 2」… */
export const freshStyleName = (base: string): string => {
    if (!styleNameTaken(base)) {
        return base;
    }
    for (let i = 2; ; i++) {
        if (!styleNameTaken(`${base} ${i}`)) {
            return `${base} ${i}`;
        }
    }
};

/** 套一个风格：写一整套值，一条撤销。 */
export const applyStyle = (id: string, values: Dict, label: string): void => {
    setScene({...values, style: id}, {label});
};

/** 把现在的画面存成一个风格。返回新风格的 id。 */
export const saveStyle = (name: string, label: string): string | null => {
    const m = lightingModel();
    const made = m?.fresh?.style?.(name, sceneSettings());
    if (!made) {
        return null;
    }
    const list = objects.sceneData<Dict>(SCENE).styles;
    objects.setSceneData(SCENE, {...sceneStamp(), styles: [...(Array.isArray(list) ? list : []), made], style: made.id}, {label});
    return String(made.id);
};

export const renameStyle = (id: string, name: string, label: string): void => {
    const list = objects.sceneData<Dict>(SCENE).styles;
    if (Array.isArray(list)) {
        objects.setSceneData(SCENE, {styles: list.map(s => (s?.id === id ? {...s, name} : s))}, {label});
    }
};

export const removeStyle = (id: string, label: string): void => {
    const data = objects.sceneData<Dict>(SCENE);
    if (Array.isArray(data.styles)) {
        objects.setSceneData(SCENE, {styles: data.styles.filter((s: Any) => s?.id !== id), ...(data.style === id ? {style: 'custom'} : {})}, {label});
    }
};

/* ---------------------------------------------------------------- 灯 */

export interface PlacedLight {
    ref: LightRef;
    /** 合上默认值的数据。 */
    d: Dict;
    /** 灯在舞台上画在哪（斜俯视里是灯罩，光照的是它正下方 `foot`）。 */
    x: number;
    y: number;
    foot: Pt;
    /** 舞台上的范围（乘过角色大小）。 */
    radius: number;
    /** 聚光的方向（Scratch 角度，舞台上的）。 */
    direction: number;
    /** 挂在谁身上（null 是场景）。 */
    owner: Any | null;
}

const sceneLightList = (): Dict[] => {
    const list = objects.sceneData<Dict>(SCENE).lights;
    return Array.isArray(list) ? list.filter(d => d && typeof d === 'object') : [];
};

const withFoot = (x: number, y: number, height: number): Pt => (viewOf() === 'oblique' ? {x, y: y - height} : {x, y});

/** 挂在角色上的聚光在舞台上朝哪：存的是相对角色面朝方向的偏转（和光照扩展 rig.js 的 spotDirection 同一条）。 */
const spotDirection = (target: Any, offset: number): number => {
    const style = target.rotationStyle;
    if (style === "don't rotate") {
        return 90 + offset;
    }
    if (style === 'left-right') {
        return target.direction < 0 ? -(90 + offset) : 90 + offset;
    }
    return target.direction + offset;
};

const wrap = (a: number): number => Math.round(((a % 360) + 540) % 360 - 180);

/** 舞台上的方向 → 存档里的值（spotDirection 反过来）。 */
export const offsetFor = (owner: Any | null, direction: number): number => {
    if (!owner) {
        // 场景里的灯存的就是舞台方向
        return wrap(direction);
    }
    const style = owner.rotationStyle;
    if (style === "don't rotate") {
        return wrap(direction - 90);
    }
    if (style === 'left-right') {
        return wrap(owner.direction < 0 ? -direction - 90 : direction - 90);
    }
    return wrap(direction - owner.direction);
};

const placeSpriteLight = (target: Any, it: Dict): PlacedLight => {
    const d = {...lightDefaults(false), ...withFrame(target, it)};
    const a = anchorOf(target, String(d.anchor || ''));
    const p = toStage(target, a.x + (Number(d.dx) || 0), a.y + (Number(d.dy) || 0));
    const size = Math.abs(Number(target.size) || 100) / 100;
    return {
        ref: {kind: 'light', spriteId: target.id, id: String(it.id)},
        d, x: p.x, y: p.y,
        foot: withFoot(p.x, p.y, (Number(d.height) || 0) * size),
        radius: (Number(d.radius) || 0) * size,
        direction: spotDirection(target, Number(d.direction) || 0),
        owner: target
    };
};

/** 场景里所有的灯：场景里摆的在前，再按角色图层从下到上（每个角色按它当前穿的造型）。 */
export const listLights = (): PlacedLight[] => {
    if (!lightingModel()) {
        return [];
    }
    const out: PlacedLight[] = [];
    for (const raw of sceneLightList()) {
        const d = {...lightDefaults(true), ...raw};
        const x = Number(d.x) || 0;
        const y = Number(d.y) || 0;
        out.push({
            ref: {kind: 'light', spriteId: null, id: String(d.id)},
            d, x, y,
            foot: withFoot(x, y, Number(d.height) || 0),
            radius: Number(d.radius) || 0,
            direction: Number(d.direction) || 0,
            owner: null
        });
    }
    for (const target of sprites()) {
        for (const it of objects.resolveItems(target, LIGHT).items) {
            out.push(placeSpriteLight(target, it));
        }
    }
    return out;
};

/* ---------------------------------------------------------------- 发射器 */

export interface PlacedEmitter {
    ref: EmitterRef;
    d: Dict;
    x: number;
    y: number;
    /** 往哪喷（Scratch 角度，舞台上的）和散布。 */
    direction: number;
    spread: number;
    owner: Any | null;
}

const sceneEmitterList = (): Dict[] => {
    const list = objects.sceneData<Dict>(SCENE_PARTICLES).emitters;
    return Array.isArray(list) ? list.filter(d => d && typeof d === 'object') : [];
};

export interface EffectInfo {
    id: string;
    name: string;
    builtin: boolean;
    params: Array<{id: string; name?: string; type?: string; default?: unknown; min?: number; max?: number; step?: number}>;
}

const infoOf = (raw: Any, builtin: boolean): EffectInfo => ({
    id: String(raw.id), name: String(raw.name ?? raw.id), builtin,
    params: Array.isArray(raw.params) ? raw.params : []
});

/** 作品里的效果和内置模板。 */
export const effectList = (): {mine: EffectInfo[]; builtin: EffectInfo[]} => {
    const c = particles();
    if (!c) {
        return {mine: [], builtin: []};
    }
    try {
        const mine = (c.listEffects?.() ?? []) as Any[];
        const builtin = (c.builtinEffects?.() ?? []) as Any[];
        return {mine: mine.map(a => infoOf(a, false)), builtin: builtin.map(a => infoOf(a, true))};
    } catch {
        return {mine: [], builtin: []};
    }
};

/** 按 id 找效果；被删掉了就是 null（那个发射器什么都不发）。 */
export const effectInfo = (id: string): EffectInfo | null => {
    const all = effectList();
    return all.mine.find(a => a.id === id) ?? all.builtin.find(a => a.id === id) ?? null;
};

/** 效果主层本来往哪喷、散多开（画扇形用）。 */
const effectAim = (id: string): {direction: number; spread: number} => {
    const c = particles();
    let main: Any = null;
    try {
        const doc = c?.effect?.(id);
        main = doc?.layers?.find?.((l: Any) => l.id === doc.main) ?? doc?.layers?.[0] ?? null;
    } catch {
        main = null;
    }
    const direction = Number(main?.direction);
    const spread = Number(main?.spread);
    return {direction: Number.isFinite(direction) ? direction : 0, spread: Number.isFinite(spread) ? spread : 30};
};

const own = (v: unknown): boolean => v !== '' && v !== undefined && v !== null;

/**
 * 这个发射器往哪喷（还没算上跟着角色转的那一截）和散多开。
 * 自己设了方向：角色身上的是相对它面朝的方向（0 = 正前方；造型朝右画，所以在造型里是 90 + 方向），
 * 场景里的是舞台方向。没设：照效果里画的。
 */
export const aimOf = (d: Dict, relative: boolean): {direction: number; spread: number} => {
    const base = effectAim(String(d.effect));
    const set = own(d.direction) && Number.isFinite(Number(d.direction));
    return {direction: set ? Number(d.direction) + (relative ? 90 : 0) : base.direction, spread: base.spread};
};

/** 左右翻转的角色朝左时，身上的效果左右镜像。 */
const mirrored = (target: Any): boolean => target.rotationStyle === 'left-right' && target.direction < 0;

const placeSpriteEmitter = (target: Any, it: Dict): PlacedEmitter => {
    const d = {...emitterDefaults(false), ...withFrame(target, it)};
    const a = anchorOf(target, String(d.anchor || ''));
    const p = toStage(target, a.x + (Number(d.dx) || 0), a.y + (Number(d.dy) || 0));
    const turn = d.rotate ? facing(target) - 90 : 0;
    const aim = aimOf(d, true);
    const direction = aim.direction + turn;
    return {
        ref: {kind: 'emitter', spriteId: target.id, id: String(it.id)},
        d, x: p.x, y: p.y, direction: d.rotate && mirrored(target) ? -direction : direction, spread: aim.spread, owner: target
    };
};

export const listEmitters = (): PlacedEmitter[] => {
    if (!particles()) {
        return [];
    }
    const out: PlacedEmitter[] = [];
    for (const raw of sceneEmitterList()) {
        const d: Dict = {...emitterDefaults(true), ...raw};
        const aim = aimOf(d, false);
        out.push({
            ref: {kind: 'emitter', spriteId: null, id: String(d.id)},
            d, x: Number(d.x) || 0, y: Number(d.y) || 0, direction: aim.direction, spread: aim.spread, owner: null
        });
    }
    for (const target of sprites()) {
        for (const it of objects.resolveItems(target, EMITTER).items) {
            out.push(placeSpriteEmitter(target, it));
        }
    }
    return out;
};

/** 发射器在舞台上往哪喷 → 存档里的方向（角色身上的去掉跟着转的那一截，换成相对面朝的方向）。 */
export const emitterDirectionFor = (owner: Any | null, d: Dict, direction: number): number => {
    if (!owner) {
        return wrap(direction);
    }
    const local = d.rotate && mirrored(owner) ? -direction : direction;
    return wrap(local - (d.rotate ? facing(owner) - 90 : 0) - 90);
};

/* ---------------------------------------------------------------- 一个角色身上的清单 */

export interface OwnedItem {
    ref: ItemRef;
    d: Dict;
    /** 整组共用，还是只属于一张造型。 */
    layer: 'object' | 'costume';
    /** 只属于哪张造型（全名）；整组共用的是 null。 */
    costume: string | null;
    /** 当前这张造型上有没有它。 */
    active: boolean;
}

/**
 * 一个角色身上的灯或发射器，连别的造型自己的那些也列上（那些 `active` 为假，点它会换到那张造型）。
 * @param target 角色
 * @param kind 灯还是发射器
 * @param costumeNow 现在看的是哪张造型（全名）
 * @param all 这个角色全部造型的全名
 * @return 清单：共用的在前，这张自己的，再是别的造型的
 */
export const itemsOf = (target: Any, kind: 'light' | 'emitter', costumeNow: string, all: readonly string[]): OwnedItem[] => {
    const ns = kind === 'light' ? LIGHT : EMITTER;
    const fill = kind === 'light' ?
        (it: Dict): Dict => ({...lightDefaults(false), ...it}) :
        (it: Dict): Dict => ({...emitterDefaults(false), ...it});
    const out: OwnedItem[] = [];
    const seen = new Set<string>();
    const push = (it: Item, layer: 'object' | 'costume', costume: string | null, active: boolean): void => {
        if (seen.has(it.id)) {
            return;
        }
        seen.add(it.id);
        out.push({ref: {kind, spriteId: target.id, id: it.id} as ItemRef, d: fill(it), layer, costume, active});
    };
    const now = objects.resolveItems(target, ns, costumeNow || undefined);
    for (const it of now.fromObject) {
        push(it, 'object', null, true);
    }
    for (const it of now.fromCostume) {
        push(it, 'costume', costumeNow, true);
    }
    for (const name of all) {
        if (name !== costumeNow) {
            for (const it of objects.peekItems(target, objects.costumeScope(name), ns)) {
                push(it, 'costume', name, false);
            }
        }
    }
    return out;
};

/** 这一件在哪一层（只对角色上的件有意义）。 */
export const layerOf = (ref: ItemRef, costume?: string): 'object' | 'costume' | null => {
    const target = spriteById(ref.spriteId);
    return target ? objects.layerOfItem(target, nsOf(ref), ref.id, costume || undefined) : null;
};

/** 把一件挪到另一层：所有造型都有 ⇄ 只这张。 */
export const setLayer = (ref: ItemRef, to: 'object' | 'costume', costume: string, label: string): void => {
    const target = spriteById(ref.spriteId);
    if (target) {
        objects.transaction(label, () => objects.moveItemToLayer(target, nsOf(ref), ref.id, to, costume || undefined));
    }
};

/* ---------------------------------------------------------------- 写 */

/** 这一件实际存在哪个物体上（某一级造型文件夹，或这张造型自己那一层）。 */
const ownerObject = (target: Any, ns: string, id: string): Any | null => {
    const row = objects.rowOfItem(target, ns, id);
    return row === null ? null : objects.objectById(target.id, row);
};

/** 拿掉值是 undefined 的键（「按效果的来」= 不写这个键）。 */
const compact = (d: Dict): Dict => {
    const out: Dict = {};
    for (const [k, v] of Object.entries(d)) {
        if (v !== undefined) {
            out[k] = v;
        }
    }
    return out;
};

/**
 * 改一件（灯或发射器）。`key` 相同的连续几次并成一条撤销（拖数值框）。
 * 补丁里值是 undefined 的键 = 把这一项拿掉（发射器「只改这里」改回按效果的来）。
 */
export const setItem = (ref: ItemRef, patch: Dict, opts?: {key?: string; label?: string}): void => {
    const out = patch;
    if (ref.kind === 'light' && ref.spriteId === null) {
        objects.setSceneData(SCENE, {lights: sceneLightList().map(d => (String(d.id) === ref.id ? compact({...d, ...out}) : d))}, opts);
        return;
    }
    if (ref.kind === 'emitter' && ref.spriteId === null) {
        objects.setSceneData(SCENE_PARTICLES, {emitters: sceneEmitterList().map(d => (String(d.id) === ref.id ? compact({...d, ...out}) : d))}, opts);
        return;
    }
    const target = spriteById(ref.spriteId);
    const obj = target ? ownerObject(target, nsOf(ref), ref.id) : null;
    if (!target || !obj) {
        return;
    }
    const frame = frameTarget(target, ref);
    if (frame) {
        const base: Dict = {};
        const mine: Dict = {};
        for (const [k, v] of Object.entries(out)) {
            (FRAME_KEEP.has(k) ? base : mine)[k] = v;
        }
        if (Object.keys(mine).length) {
            const frames: Dict = {...(rawOf(ref)?.frames ?? {})};
            const next = compact({...(frames[frame] ?? {}), ...mine});
            if (Object.keys(next).length) {
                frames[frame] = next;
            } else {
                delete frames[frame];
            }
            base.frames = Object.keys(frames).length ? frames : undefined;
        }
        if (Object.keys(base).length) {
            obj.setItem(nsOf(ref), ref.id, base, opts);
        }
        return;
    }
    obj.setItem(nsOf(ref), ref.id, out, opts);
};

export const removeItem = (ref: ItemRef, label?: string): void => {
    if (ref.kind === 'light' && ref.spriteId === null) {
        objects.setSceneData(SCENE, {lights: sceneLightList().filter(d => String(d.id) !== ref.id)}, {label});
        return;
    }
    if (ref.kind === 'emitter' && ref.spriteId === null) {
        objects.setSceneData(SCENE_PARTICLES, {emitters: sceneEmitterList().filter(d => String(d.id) !== ref.id)}, {label});
        return;
    }
    const target = spriteById(ref.spriteId);
    if (target) {
        ownerObject(target, nsOf(ref), ref.id)?.removeItem(nsOf(ref), ref.id);
    }
};

const freshId = (): string => `L${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** 起一个没人用的名字：「火把」「火把2」…（积木按名字找）。 */
const freshName = (base: string, taken: Iterable<string>): string => {
    const used = new Set(taken);
    if (!used.has(base)) {
        return base;
    }
    for (let i = 2; ; i++) {
        if (!used.has(`${base}${i}`)) {
            return `${base}${i}`;
        }
    }
};

/** 一盏新灯要写进去的值：有预设按预设，没有按类型给一盏白的。 */
export const lightSeed = (scene: boolean, preset: string | null, type: 'point' | 'spot'): Dict => {
    const m = lightingModel();
    const fresh = scene ? m?.fresh?.sceneLight : m?.fresh?.light;
    if (fresh) {
        // 新存档：扩展给一整盏（带版本号）
        const d = {...fresh(preset ?? undefined)};
        for (const k of ['anchor', 'dx', 'dy', 'x', 'y', 'name', 'id']) {
            delete d[k];
        }
        return preset ? d : {...d, type, color: '#ffffff'};
    }
    const p = preset ? presets().find(x => x.id === preset) : null;
    return p ? {...p.patch, on: true} : {type, color: '#ffffff', on: true};
};

/**
 * 在舞台上的一点放一盏灯：给了角色就挂在它身上，不给就摆在场景里。
 * `seed` 是已经换成存档键的值（见 lightSeed）。
 * @return 新灯
 */
export const addLight = (at: Pt, owner: Any | null, seed: Dict, name: string, label?: string, row?: string): LightRef => {
    if (!owner) {
        const id = freshId();
        const list = sceneLightList();
        const light = {...seed, id, name: freshName(name, list.map(d => String(d.name ?? ''))), x: Math.round(at.x), y: Math.round(at.y)};
        objects.setSceneData(SCENE, {...sceneStamp(), lights: [...list, light]}, {label});
        return {kind: 'light', spriteId: null, id};
    }
    const obj = row === undefined ? objects.objectOfTarget(owner) : objects.objectById(owner.id, row);
    if (!obj) {
        throw new Error('no object');
    }
    const local = toLocal(owner, at.x, at.y);
    const taken = objects.resolveItems(owner, LIGHT).items.map(it => String(it.name ?? ''));
    const item: Item = obj.addItem(LIGHT, {...seed, anchor: '', dx: Math.round(local.x), dy: Math.round(local.y), name: freshName(name, taken)});
    return {kind: 'light', spriteId: owner.id, id: item.id};
};

/** 一个新发射器要写进去的值。 */
export const emitterSeed = (scene: boolean, effect: string): Dict => {
    const fresh = scene ? particles()?.model?.fresh?.sceneEmitter : particles()?.model?.fresh?.emitter;
    if (fresh) {
        const d = {...fresh(effect)};
        for (const k of ['anchor', 'dx', 'dy', 'x', 'y', 'name', 'id']) {
            delete d[k];
        }
        return d;
    }
    return {effect, on: true};
};

export const addEmitter = (at: Pt, owner: Any | null, seed: Dict, name: string, label?: string, row?: string): EmitterRef => {
    if (!owner) {
        const id = freshId();
        const list = sceneEmitterList();
        const keep = {...seed};
        delete keep.anchor;
        delete keep.rotate;
        const item = {...keep, id, name: freshName(name, list.map(d => String(d.name ?? ''))), x: Math.round(at.x), y: Math.round(at.y)};
        objects.setSceneData(SCENE_PARTICLES, {emitters: [...list, item]}, {label});
        return {kind: 'emitter', spriteId: null, id};
    }
    const obj = row === undefined ? objects.objectOfTarget(owner) : objects.objectById(owner.id, row);
    if (!obj) {
        throw new Error('no object');
    }
    const local = toLocal(owner, at.x, at.y);
    const taken = objects.resolveItems(owner, EMITTER).items.map(it => String(it.name ?? ''));
    const item: Item = obj.addItem(EMITTER, {...seed, anchor: '', dx: Math.round(local.x), dy: Math.round(local.y), name: freshName(name, taken)});
    return {kind: 'emitter', spriteId: owner.id, id: item.id};
};

/** 一件挪到舞台上的这一点（挂点不变，改偏移）。 */
export const moveItemTo = (ref: ItemRef, at: Pt, opts?: {key?: string; label?: string}): void => {
    if (ref.spriteId === null) {
        setItem(ref, {x: Math.round(at.x), y: Math.round(at.y)}, opts);
        return;
    }
    const target = spriteById(ref.spriteId);
    if (!target) {
        return;
    }
    const it = objects.resolveItems(target, nsOf(ref)).items.find(x => x.id === ref.id);
    const a = anchorOf(target, String(it?.anchor ?? ''));
    const local = toLocal(target, at.x, at.y);
    setItem(ref, {dx: Math.round(local.x - a.x), dy: Math.round(local.y - a.y)}, opts);
};

export const findLight = (ref: Sel | null): PlacedLight | null =>
    (ref?.kind === 'light' ? listLights().find(l => sameSel(l.ref, ref)) ?? null : null);

export const findEmitter = (ref: Sel | null): PlacedEmitter | null =>
    (ref?.kind === 'emitter' ? listEmitters().find(e => sameSel(e.ref, ref)) ?? null : null);

/** 存档里的原件（不含默认值、存档键），复制 / 换主人用。 */
const rawOf = (ref: ItemRef): Dict | null => {
    if (ref.spriteId === null) {
        const list = ref.kind === 'light' ? sceneLightList() : sceneEmitterList();
        return list.find(d => String(d.id) === ref.id) ?? null;
    }
    const target = spriteById(ref.spriteId);
    return target ? (objects.resolveItems(target, nsOf(ref)).items.find(x => x.id === ref.id) as Dict | undefined) ?? null : null;
};

/** 复制一件，放在旁边一点。 */
export const duplicateItem = (ref: ItemRef, label: string): ItemRef | null => {
    const raw = rawOf(ref);
    const placed = ref.kind === 'light' ? findLight(ref) : findEmitter(ref);
    if (!raw || !placed) {
        return null;
    }
    const keep = {...raw};
    for (const k of ['id', 'x', 'y', 'dx', 'dy', 'name']) {
        delete keep[k];
    }
    const name = String(raw.name || '');
    let out: ItemRef | null = null;
    objects.transaction(label, () => {
        const at = {x: placed.x + 16, y: placed.y - 16};
        out = ref.kind === 'light' ? addLight(at, placed.owner, keep, name) : addEmitter(at, placed.owner, keep, name);
        if (out && raw.anchor) {
            setItem(out, {anchor: raw.anchor});
        }
    });
    return out;
};

/**
 * 一件换个主人（场景 ⇄ 某个角色）。挂到角色上放在它的造型中心；挪回场景时舞台上的位置不变；
 * 朝向不变。一条撤销。
 * @return 换过去之后的新引用
 */
export const reattach = (ref: ItemRef, to: Any | null, label: string): ItemRef => {
    const raw = rawOf(ref);
    const placed = ref.kind === 'light' ? findLight(ref) : findEmitter(ref);
    if (!raw || !placed || (placed.owner?.id ?? null) === (to?.id ?? null)) {
        return ref;
    }
    let next: ItemRef = ref;
    objects.transaction(label, () => {
        const keep: Dict = {...raw};
        for (const k of ['id', 'x', 'y', 'dx', 'dy', 'anchor', 'name', 'whenHidden', 'inside']) {
            delete keep[k];
        }
        const at = to ? {x: to.x, y: to.y} : {x: placed.x, y: placed.y};
        const name = String(raw.name || '');
        if (ref.kind === 'light') {
            // 舞台上朝哪，换过去还朝哪
            keep.direction = offsetFor(to, placed.direction);
            removeItem(ref);
            next = addLight(at, to, keep, name);
        } else {
            if (to) {
                keep.rotate = true;
            } else {
                delete keep.rotate;
            }
            if (own(keep.direction)) {
                // 舞台上往哪喷，换过去还往哪喷
                keep.direction = emitterDirectionFor(to, keep, placed.direction);
            }
            const choices = emitterChoices(!to);
            if (!choices.when.includes(String(keep.when ?? 'always'))) {
                keep.when = 'always';
            }
            if (!choices.order.includes(String(keep.order ?? 'front'))) {
                keep.order = 'front';
            }
            removeItem(ref);
            next = addEmitter(at, to, keep, name);
        }
    });
    return next;
};

/* ---------------------------------------------------------------- 按造型：哪一层 */

/**
 * 左栏选中的那一层：一个文件夹（`''` 是根目录，就是「所有造型」）或一张造型（全名）。
 * 新加的灯、粒子落在这一层；右栏「自己」改的受光挡光也是这一层。
 */
export type Scope = {kind: 'group'; id: string} | {kind: 'costume'; id: string};

/** 这一层在存档里的行 id（文件夹路径，或造型作用域）。 */
export const scopeRow = (s: Scope): string => (s.kind === 'costume' ? objects.costumeScope(s.id) : s.id);

/** 一行在界面上叫什么：根目录是 `all`（「所有造型」），文件夹和造型是最后一段名字。 */
export const rowName = (row: string, all: string): string => {
    if (row === '') {
        return all;
    }
    const costume = objects.costumeOfScope(row);
    return (costume ?? row).split('//').pop() ?? '';
};

export const folderOfCostume = (name: string): string => name.split('//').slice(0, -1).join('//');

/** 一个文件夹往上的各级（不含它自己），从根开始。 */
const above = (folder: string): string[] => {
    if (folder === '') {
        return [];
    }
    const parts = folder.split('//');
    const out = [''];
    for (let i = 1; i < parts.length; i++) {
        out.push(parts.slice(0, i).join('//'));
    }
    return out;
};

export interface ScopeItem {
    ref: ItemRef;
    /** 合上默认值（看着一张造型时连这一帧的改动一起合上）。 */
    d: Dict;
    /** 存在哪一行。 */
    row: string;
    /** 是这一层自己的（否则是跟着上一层的）。 */
    own: boolean;
    /** 看着的这一帧单独改过它。 */
    framed: boolean;
}

/**
 * 一层上看得到的灯或发射器：这一层自己的在前，再是上面各级的（从近到远）。
 * 一张造型那一层看到的就是穿着它时舞台上亮的那些。
 */
export const scopeItems = (target: Any, kind: 'light' | 'emitter', scope: Scope): ScopeItem[] => {
    const ns = kind === 'light' ? LIGHT : EMITTER;
    const fill = (it: Dict): Dict => ({...(kind === 'light' ? lightDefaults(false) : emitterDefaults(false)), ...it});
    const frame = scope.kind === 'costume' ? scope.id : '';
    const row = scopeRow(scope);
    const out: ScopeItem[] = [];
    const push = (it: Item, at: string, own: boolean): void => {
        const f = frame ? (it as Dict).frames?.[frame] : null;
        out.push({ref: {kind, spriteId: target.id, id: it.id} as ItemRef, d: fill({...it, ...(f ?? {})}), row: at, own, framed: Boolean(f)});
    };
    for (const it of objects.peekItems(target, row, ns)) {
        push(it, row, true);
    }
    const folder = scope.kind === 'costume' ? folderOfCostume(scope.id) : scope.id;
    const chain = scope.kind === 'costume' ? [...above(folder), folder] : above(folder);
    for (const at of chain.reverse()) {
        for (const it of objects.peekItems(target, at, ns)) {
            push(it, at, false);
        }
    }
    return out;
};

/** 一行自己有几盏灯、几个发射器（左栏行尾的数）。 */
export const ownCounts = (target: Any, row: string): {lights: number; emitters: number} => ({
    lights: objects.peekItems(target, row, LIGHT).length,
    emitters: objects.peekItems(target, row, EMITTER).length
});

/** 这一件存在哪一行（看着某一张造型时）。 */
export const rowOfRef = (ref: ItemRef, costume: string): string | null => {
    const target = spriteById(ref.spriteId);
    return target ? objects.rowOfItem(target, nsOf(ref), ref.id, costume || undefined) : null;
};

/** 把一件挪到另一行（「所有造型 / 这一组 / 只这张」），位置等一起搬。返回挪过去之后的引用。 */
export const moveToRow = (ref: ItemRef, costume: string, to: string, label: string): ItemRef => {
    const target = spriteById(ref.spriteId);
    const from = rowOfRef(ref, costume);
    const raw = rawOf(ref);
    if (!target || from === null || from === to || !raw) {
        return ref;
    }
    const ns = nsOf(ref);
    const keep: Dict = {...raw};
    delete keep.id;
    if (objects.isCostumeScope(to)) {
        // 只属于一张造型的件不分帧
        delete keep.frames;
    }
    let next: ItemRef = ref;
    objects.transaction(label, () => {
        objects.objectById(target.id, from)?.removeItem(ns, ref.id);
        const made = objects.objectById(target.id, to)?.addItem(ns, keep);
        if (made) {
            next = {...ref, id: made.id};
        }
    });
    return next;
};

/* ---------------------------------------------------------------- 逐帧 */

/*
 * 上层（文件夹）的件可以逐帧改：看着组里的一帧时，拖它、改强度、关掉只记这一帧，存在件自己身上的
 * `frames[造型全名]`。运行期 fx-core host.js 的 objectItemsOf 按同一条规则合上。
 *
 * 「正在只改这一帧」是这一页的一个状态（右栏「整组 / 只这一帧」那颗开关），画布、数值框都走 setItem，
 * 由 setItem 看这个状态决定写到哪儿，画布那边不用知道。
 */
let frameEdit: string | null = null;

/** 只改这一帧（造型全名）；null 是改整组。 */
export const setFrameEdit = (costume: string | null): void => {
    frameEdit = costume;
};

/** 这几项永远写在件本身上：名字、换效果、类型、挂点不分帧。 */
const FRAME_KEEP = new Set(['name', 'effect', 'type', 'anchor', 'frames', 'id', 'params']);

/** 这一件这一刻改的是哪一帧：开着「只这一帧」、它是上层的、那一帧确实看得到它。 */
const frameTarget = (target: Any, ref: ItemRef): string | null => {
    if (!frameEdit || ref.spriteId === null) {
        return null;
    }
    const row = objects.rowOfItem(target, nsOf(ref), ref.id, frameEdit);
    return row !== null && !objects.isCostumeScope(row) ? frameEdit : null;
};

/** 角色现在穿的那一帧单独改过的项合上去。 */
const withFrame = (target: Any, it: Dict): Dict => {
    const c = costumeOf(target);
    const f = c ? it.frames?.[costumeKey(c)] : null;
    return f ? {...it, ...f} : it;
};

/**
 * 解开挂点（挂点不再能新建，老作品里已经挂着的留这一条路）：舞台上的位置不变，偏移换算成相对造型中心。
 * 写在件本身上，不分帧。
 */
export const detachAnchor = (ref: ItemRef, label: string): void => {
    const placed = ref.kind === 'light' ? findLight(ref) : findEmitter(ref);
    if (!placed) {
        return;
    }
    const was = frameEdit;
    frameEdit = null;
    try {
        objects.transaction(label, () => {
            setItem(ref, {anchor: ''});
            moveItemTo(ref, {x: placed.x, y: placed.y});
        });
    } finally {
        frameEdit = was;
    }
};

/** 这一件在某一帧单独改过哪几项。 */
export const frameKeys = (ref: ItemRef, costume: string): string[] => {
    const f = rawOf(ref)?.frames?.[costume];
    return f ? Object.keys(f) : [];
};

/** 哪几帧单独改过这一件（帧条上的点）。 */
export const framedCostumes = (ref: ItemRef): string[] => Object.keys(rawOf(ref)?.frames ?? {});

/** 这一帧跟回整组：拿掉这一帧的几项（不给就全拿掉）。 */
export const clearFrame = (ref: ItemRef, costume: string, keys: readonly string[] | null, label: string): void => {
    const target = spriteById(ref.spriteId);
    const raw = rawOf(ref);
    if (!target || !raw?.frames?.[costume]) {
        return;
    }
    const frames: Dict = {...raw.frames};
    const next: Dict = {...frames[costume]};
    for (const k of keys ?? Object.keys(next)) {
        delete next[k];
    }
    if (Object.keys(next).length) {
        frames[costume] = next;
    } else {
        delete frames[costume];
    }
    ownerObject(target, nsOf(ref), ref.id)?.setItem(nsOf(ref), ref.id, {frames: Object.keys(frames).length ? frames : undefined}, {label});
};

/** 这一帧的改动照样铺到另外几帧上。 */
export const spreadFrame = (ref: ItemRef, from: string, to: readonly string[], label: string): void => {
    const target = spriteById(ref.spriteId);
    const raw = rawOf(ref);
    const f = raw?.frames?.[from];
    if (!target || !f) {
        return;
    }
    const frames: Dict = {...raw.frames};
    for (const c of to) {
        frames[c] = {...f};
    }
    ownerObject(target, nsOf(ref), ref.id)?.setItem(nsOf(ref), ref.id, {frames}, {label});
};

/* ---------------------------------------------------------------- 受光 / 挡光（逐层） */

export interface Layered {
    /** 叠出来的那一份（合上默认值）。 */
    data: Dict;
    /** 每一项是哪一层给的；不在就是默认值。 */
    from: Record<string, string>;
    /** 从外到里的各层 id。 */
    layers: string[];
    /** 现在读写的是哪一层。 */
    layerId: string;
    /** 是不是最外面那层（没有上一级可跟）。 */
    outer: boolean;
}

/** 这张造型能改的几层：整个角色（或它所在的那个物体）→ 各级文件夹 → 这张造型。 */
export const materialLayers = (target: Any, costume: string): string[] => objects.dataLayers(target, objects.costumeScope(costume));

/** 读某一层看到的受光 / 挡光。 */
export const resolveMaterial = (target: Any, layerId: string): Layered => {
    const r = objects.resolveData(target, MATERIAL, layerId);
    return {
        data: {...materialDefaults(), ...r.data},
        from: r.from, layers: r.layers, layerId, outer: r.layers[0] === layerId
    };
};

/** 往某一层写几项（这一层第一次写时带上版本号）。 */
export const setMaterial = (target: Any, layerId: string, patch: Dict, opts?: {key?: string; label?: string}): void => {
    const stamp = objects.layerData(target, layerId, MATERIAL).v === undefined ? (lightingModel()?.fresh?.material?.() ?? {}) : {};
    objects.setLayerData(target, layerId, MATERIAL, {...stamp, ...patch}, opts);
};

/** 把某一层的几项拿掉：改回跟着上一级。 */
export const clearMaterial = (target: Any, layerId: string, keys: readonly string[], label: string): void => {
    objects.clearLayerData(target, layerId, MATERIAL, keys, {label});
};

/** 写法线贴图：写在那一层的 normalMap；空串就是拿掉（跟着上一级）。 */
export const setNormalMap = (target: Any, layerId: string, url: string, label: string): void => {
    if (url) {
        setMaterial(target, layerId, {normalMap: url}, {label});
    } else {
        clearMaterial(target, layerId, ['normalMap'], label);
    }
};

/** 一层在界面上叫什么：整个角色 / 「攻击」这组 / 只「走2」。 */
export const layerKind = (layerId: string, layers: readonly string[]): 'all' | 'folder' | 'costume' =>
    (objects.isCostumeScope(layerId) ? 'costume' : layers[0] === layerId ? 'all' : 'folder');

export const layerName = (layerId: string): string => {
    const costume = objects.costumeOfScope(layerId);
    return ((costume ?? layerId).split('//').pop() ?? '');
};

/** 角色当前造型那个物体上的挂点。 */
export const anchorsOf = (target: Any): Array<{id: string; name: string}> =>
    (objects.objectOfTarget(target)?.anchors ?? []).map(a => ({id: a.id, name: a.name}));

/* ---------------------------------------------------------------- 名额 */

/**
 * 影子的名额用完了没有。用完了给名额是几盏，没用完（或者问不出来）是 0。
 *
 * 渲染器一帧只给这么多盏灯算影子，名额用完之后的灯它不再看，所以「到底有几盏该有影子而没轮到」
 * 没人知道（光照扩展的 `shadowStats().skippedAtMost` 只是上限：身边没东西挡光的、在画面外的本来也
 * 不需要影子）。界面上只说确定的那一半：开影子的灯超过名额了。
 */
export const shadowQuotaFull = (): number => {
    const stats = lightingHandle()?.lighting?.shadowStats?.();
    return Number(stats?.skippedAtMost) > 0 ? Math.round(Number(stats.limit) || 0) : 0;
};

/* ---------------------------------------------------------------- 悬停预览 */

/** 在真实舞台上临时亮一盏灯（不进存档、不进撤销）；传 null 收掉。 */
export const previewLight = (data: Dict | null): void => {
    lightingHandle()?.lighting?.previewLight?.(data);
};

/** 在真实舞台上临时换一套画面（不进存档、不进撤销）；传 null 收掉。 */
export const previewScene = (patch: Dict | null): void => {
    lightingHandle()?.lighting?.previewScene?.(patch);
};

let playing: Any = null;

/** 在真实舞台上放一次效果；传 null 停掉上一个。 */
export const previewEffect = (effect: string | null, at?: Pt): void => {
    try {
        playing?.stop?.();
    } catch {
        // 已经自己放完了
    }
    playing = null;
    const c = particles();
    if (effect && at && typeof c?.play === 'function') {
        try {
            playing = c.play(effect, {x: at.x, y: at.y});
        } catch {
            playing = null;
        }
    }
};

/* ---------------------------------------------------------------- 从别处来放一个效果 */

/** 粒子编辑器的「放到角色上」：打开这一页，把这个效果加到当前这一层（见 register.tsx 的 __gandi3Fx）。 */
export const FX_PLACE_EVENT = 'gandi3:fx-place';
let placeRequest: string | null = null;

export const requestPlace = (effectId: string): void => {
    placeRequest = effectId;
    window.dispatchEvent(new CustomEvent(FX_PLACE_EVENT, {detail: effectId}));
};

/** 页面开出来时取一次还没接的请求，取完就清。 */
export const takePlaceRequest = (): string | null => {
    const id = placeRequest;
    placeRequest = null;
    return id;
};
