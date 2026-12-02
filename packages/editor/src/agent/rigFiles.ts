/**
 * 装配（引擎物体）的数据拆成文件：一个物体、一节一个 JSON。
 *
 *   <角色>/装配/<物体>/物理.json          data.physics   刚体：类型、质量、摩擦…（一份）
 *   <角色>/装配/<物体>/材质.json          data.lighting  受光、挡光…（一份）
 *   <角色>/装配/<物体>/动画.json          data.animation 动画片段和动画机（见 animationRig.ts；VM 有动画运行时才列出）
 *   <角色>/装配/<物体>/碰撞体.json        items.hull     一列
 *   <角色>/装配/<物体>/光源.json          items.light    一列
 *   <角色>/装配/<物体>/粒子.json          items.emitter  一列
 *   <角色>/装配/<物体>/造型/<造型>/碰撞体.json  只属于这张造型的那一层（一列的节才有）
 *   <舞台>/场景设置/场景.json、物理世界.json、光照.json、粒子.json   scene[ns]（场景.json 是几个扩展共用的那一节，视角在里面）
 *
 * 物体：`@角色` 是默认物体（没被标成物体的造型都归它），其余是标成物体的造型文件夹。
 *
 * 读到的是 `{"$fields": 字段说明, "value": …}`：字段说明取自扩展自己的默认值表（和装配编辑器
 * 面板同一份），值只列和默认不同的（写的时候也只写要改的；没写的用默认）。写回的时候按默认值表
 * 校验类型，未知字段、类型不对、菜单值不在选项里都报出来，一处不对整份不写。
 *
 * 写入走 engine/objects 的正规路径：进装配编辑器的撤销栈、版本号、碰撞索引跟着失效，
 * 装配编辑器开着的话马上看到。
 */
import * as objects from '@/engine/objects';
import {getObjectSection, listObjectSections, listSceneSections} from '@/engine/registry';
import {FileError, type FileSource, type CommitGuard} from './virtualFiles';
import {costumeKey} from '@/vm/displayName';
import {ANIM_FIELDS, ANIM_FILE, ANIM_NS, ANIM_VERSION, animationValue, sealAnimation} from './animationRig';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface NsSpec {
    ns: string;
    file: string;
    many: boolean;
    /** 默认值表：扩展装上了才有 */
    defaults: () => Record<string, unknown> | null;
    /** 每个字段的说明（取值、单位），默认值表里的注释搬过来 */
    notes?: Record<string, string>;
    /** 默认值表里没有、但可以写的键（没设就不存这个键）：名字 → 类型 */
    extra?: Record<string, string>;
    /**
     * 这一节的数据版本，写回去的每一份、每一件都盖上。
     *
     * 光照拿没有 `v` 的当重做之前的旧数据，读档时按旧格式再「升」一遍（强度 ×100、方向换算）——
     * 少盖一次，智能体写的灯存了再开就不是那盏灯了。读给智能体看的时候 `v` 藏起来，不用它管。
     */
    version?: () => number | null;
    /** 写回前整理一条（嵌在里面的列表也要带版本；发射器的旧键、空项去掉） */
    seal?: (record: Record<string, unknown>) => Record<string, unknown>;
}

const lightingDefaults = (part: 'light' | 'material' | 'scene'): Record<string, unknown> | null => {
    const handle = (window as Any).__engine?.vm?.runtime?.[Symbol.for('gandi.lighting.runtime')];
    return handle?.model?.defaults?.[part] ?? null;
};
/*
 * 下面两样本来在 particles/store 和 vm/tree 里有现成的，这里各抄一句：这个模块要能单独打包
 * （无头测试只垫了 engine/objects 和 engine/registry），不能把整个编辑器拖进来。
 */
/** 粒子控制器（没装粒子就是 null）。 */
const particleController = (): Any | null => {
    try {
        return (window as Any).__engine?.vm?.runtime?.[Symbol.for('gandi.fx.v1')]?.getCapability?.('particles') ?? null;
    } catch {
        return null;
    }
};

const lightingVersion = (): number | null => {
    const handle = (window as Any).__engine?.vm?.runtime?.[Symbol.for('gandi.lighting.runtime')];
    return Number(handle?.model?.version) || null;
};
const sectionVersion = (ns: string): number | null =>
    Number((getObjectSection(ns) as Any)?.version ?? (listSceneSections().find(section => section.id === ns) as Any)?.version) || null;
const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const freshId = (): string => `L${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** 场景光照里摆着的灯、自己存的风格：每一件也要带版本，新摆的灯补上 id */
const sealSceneLighting = (record: Record<string, unknown>): Record<string, unknown> => {
    const v = lightingVersion();
    const each = (list: unknown, withId: boolean): unknown => (Array.isArray(list) ? list.map(item => (isRecord(item) ?
        {...item, ...(v && item.v === undefined ? {v} : {}), ...(withId && !item.id ? {id: freshId()} : {})} : item)) : list);
    return {...record, lights: each(record.lights, true), styles: each(record.styles, false)};
};
/** 发射器一条：交给粒子扩展自己规整（去旧键、空的五项不存、盖版本） */
const sealEmitter = (record: Record<string, unknown>): Record<string, unknown> =>
    (particleController()?.cleanEmitterItem?.(record) as Record<string, unknown> | undefined) ?? record;
const sealSceneParticles = (record: Record<string, unknown>): Record<string, unknown> =>
    ({...record, emitters: Array.isArray(record.emitters) ? record.emitters.map(item => (isRecord(item) ? sealEmitter(item) : item)) : record.emitters});

const sectionDefaults = (ns: string): Record<string, unknown> | null =>
    (getObjectSection(ns)?.defaults as Record<string, unknown> | undefined) ??
    (listSceneSections().find(section => section.id === ns)?.defaults as Record<string, unknown> | undefined) ?? null;

/** 这几个扩展里只要装了一个，场景公共节（视角）就有意义 */
const worldDefaults = (): Record<string, unknown> | null =>
    (sectionDefaults('physicsWorld') || lightingDefaults('scene') || particleController() ? {view: 'side'} : null);

/* eslint-disable @i18n-ignore */
const OBJECT_NS: NsSpec[] = [
    {ns: 'physics', file: '物理.json', many: false, defaults: () => sectionDefaults('physics'), notes: { // @i18n-ignore virtual path
        type: 'dynamic | static | kinematic | character (character = platformer / top-down controller)',
        massMode: 'mass | density', hiddenMode: 'keep | pause | noCollision', scriptMove: 'slide | teleport',
        collidesWith: '"all" or an array of layer numbers 1-16', layer: 'collision layer 1-16'}},
    {ns: 'hull', file: '碰撞体.json', many: true, defaults: () => sectionDefaults('hull'), version: () => sectionVersion('hull') ?? 1, notes: { // @i18n-ignore virtual path
        source: 'box | circle | capsule | polygon | costume', dx: 'centre offset from the rotation centre, local units, y DOWN',
        dy: 'y DOWN (positive = below the rotation centre)', polygon: '[[x, y], …] relative to the hull centre, y down',
        angle: 'degrees clockwise', sensor: 'true = only reports contacts, no collision'}},
    {ns: 'light', file: '光源.json', many: true, defaults: () => lightingDefaults('light'), version: lightingVersion, notes: { // @i18n-ignore virtual path
        type: 'point | spot', color: '#rrggbb', intensity: 'percent: 100 = as bright as white ambient light',
        radius: 'reach in stage units, scaled by the sprite size', falloff: '0 even … 4 focused', halo: 'percent: glow in the air',
        height: 'side view: distance from the back wall; top-down / oblique: above the ground', dx: 'offset from the anchor, y down',
        flicker: 'none | fire | breathe | pulse', flickerSpeed: 'percent', flickerAmount: 'percent, 0 = steady',
        direction: 'spot: degrees relative to the sprite direction', shadowSoftness: 'percent', whenHidden: 'off | keep'}},
    {ns: 'lighting', file: '材质.json', many: false, defaults: () => lightingDefaults('material'), version: lightingVersion, notes: { // @i18n-ignore virtual path
        receive: 'percent: 0 = unlit, keeps the original picture (HUD, text)', receiveLights: 'percent of lamp light it takes (lower it for far backgrounds)',
        emission: 'percent: glows by itself', relief: 'percent: depth, or the strength of the normal map', normalMap: 'data URL of a normal map, "" = none',
        shadow: 'pixel | whole | none', cast: 'auto | wall | object | none', shape: 'auto | hull | costume', stand: 'auto | upright | flat',
        lift: 'above the ground (side view: off the back wall)', height: '0 = automatic'}},
    {ns: 'emitter', file: '粒子.json', many: true, defaults: () => sectionDefaults('emitter'), seal: sealEmitter, notes: { // @i18n-ignore virtual path
        effect: 'effect id: a built-in template (fire, smoke, sparks, explosion, …) or one made in this project',
        when: 'always | moving | appear | disappear | manual', order: 'front | back', dx: 'offset from the anchor, y down',
        rotate: 'true = turns with the sprite', inside: 'true = particles only inside the costume outline',
        amount: 'percent of what the effect emits; leave out = as the effect', size: 'percent; leave out = as the effect',
        color: '#rrggbb tint; leave out = as the effect', direction: 'degrees; leave out = as the effect',
        opacity: 'percent; leave out = as the effect', params: '{parameter id: value}, only the ones changed here'},
    extra: {amount: 'number', size: 'number', color: 'string', direction: 'number', opacity: 'number', params: 'object'}}
];

const SCENE_NS: NsSpec[] = [
    {ns: 'world', file: '场景.json', many: false, defaults: worldDefaults, version: () => 1, notes: { // @i18n-ignore virtual path
        view: 'side | topdown | oblique'}},
    {ns: 'physicsWorld', file: '物理世界.json', many: false, defaults: () => sectionDefaults('physicsWorld'), version: () => sectionVersion('physicsWorld'), notes: { // @i18n-ignore virtual path
        gravityY: 'stage units / s², negative = down', boundary: 'none | floor | box', clock: 'realtime | frame'}},
    {ns: 'lighting', file: '光照.json', many: false, defaults: () => lightingDefaults('scene'), version: lightingVersion, seal: sealSceneLighting, notes: { // @i18n-ignore virtual path
        on: 'false = lighting is off for this scene', style: 'id of the style applied last (plain, …)', ambientColor: '#rrggbb', ambientIntensity: 'percent',
        sunDirection: 'where the light comes from: 0 up, 90 right', sunElevation: 'degrees', quality: 'performance | balanced | quality',
        lights: 'lamps placed in the scene: [{id, name, x, y, …light fields, direction: 0 up / 90 right}], stage coordinates; leave id out for a new one'}},
    {ns: 'particles', file: '粒子.json', many: false, defaults: () => ({emitters: []}), seal: sealSceneParticles, notes: { // @i18n-ignore virtual path
        emitters: 'emitters placed in the scene: [{id, name, x, y, effect, when: always or manual, order: front, back or screen, …}], stage coordinates'}}
];
/* eslint-enable @i18n-ignore */

const DEFAULT_OBJECT_DIR = '@角色'; // @i18n-ignore virtual path

const typeOf = (value: unknown): string => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;

/** 字段说明：名字 → 类型、默认值、说明 */
const fieldsOf = (spec: NsSpec, defaults: Record<string, unknown>): Record<string, unknown> => ({
    ...Object.fromEntries(Object.entries(defaults).filter(([key]) => key !== 'v').map(([key, value]) => [key, {type: typeOf(value), default: value,
        ...(spec.notes?.[key] ? {note: spec.notes[key]} : {})}])),
    ...Object.fromEntries(Object.entries(spec.extra ?? {}).map(([key, type]) => [key, {type, optional: true,
        ...(spec.notes?.[key] ? {note: spec.notes[key]} : {})}]))
});

/** 写回前：整理、盖版本 */
const sealed = (spec: NsSpec, record: Record<string, unknown>): Record<string, unknown> => {
    const out = spec.seal ? spec.seal(record) : record;
    const version = spec.version?.();
    return version ? {...out, v: version} : out;
};

/** 没设就不存的那几个键：写了、且不是空的才带上 */
const withExtras = (spec: NsSpec, full: Record<string, unknown>, given: Record<string, unknown>): Record<string, unknown> => {
    for (const key of Object.keys(spec.extra ?? {})) {
        if (key in given && given[key] !== '' && given[key] !== null) full[key] = given[key];
    }
    return full;
};

/** 按默认值表查一份（或一件）的字段；返回错误信息列表 */
const validate = (spec: NsSpec, defaults: Record<string, unknown>, value: Record<string, unknown>, where: string): string[] => {
    const errors: string[] = [];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${where}: must be an object`];
    for (const [key, v] of Object.entries(value)) {
        if (spec.many && (key === 'id' || key === 'name')) {
            if (typeof v !== 'string') errors.push(`${where}.${key}: expected string`);
            continue;
        }
        // 版本号由这里盖，带不带、带的是几都不算错
        if (key === 'v') continue;
        if (!(key in defaults) && spec.extra?.[key]) {
            if (v !== '' && v !== null && typeOf(v) !== spec.extra[key]) errors.push(`${where}.${key}: expected ${spec.extra[key]}, got ${typeOf(v)}`);
            continue;
        }
        if (!(key in defaults)) {
            errors.push(`${where}.${key}: unknown field (known: ${[...Object.keys(defaults).filter(k => k !== 'v'), ...Object.keys(spec.extra ?? {})].join(', ')})`);
            continue;
        }
        const want = typeOf(defaults[key]);
        const got = typeOf(v);
        // 默认是空串的，允许填数字（发射器的「按资源」那几项）；collidesWith 字符串或数组都行
        const flexible = (defaults[key] === '' && (got === 'number' || got === 'string')) ||
            (key === 'collidesWith' && (got === 'array' || got === 'string'));
        if (want !== got && !flexible) errors.push(`${where}.${key}: expected ${want}, got ${got}`);
        const note = spec.notes?.[key];
        if (got === 'string' && note && /^[\w-]+( \| [\w-]+)+/.test(note) && !note.includes('…')) {
            const options = note.split(/\s*\(|\s*=/)[0].split('|').map(item => item.trim());
            if (!options.includes(v as string)) errors.push(`${where}.${key}: "${v}" is not one of ${options.join(', ')}`);
        }
    }
    return errors;
};

/** 只保留和默认不同的字段 */
const trim = (value: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(value).filter(([key, v]) => key !== 'v' && (key === 'id' || key === 'name' ||
        JSON.stringify(v) !== JSON.stringify(defaults[key]))));

const dump = (spec: NsSpec, defaults: Record<string, unknown>, value: unknown): string =>
    JSON.stringify({$fields: fieldsOf(spec, defaults), value}, null, 2) + '\n';

const parse = (text: string, path: string): unknown => {
    let parsed: Any;
    try { parsed = JSON.parse(text); } catch { throw new FileError('E_JSON', 'Rig files are JSON', path); }
    // 可以只写 value，也可以原样带着 $fields 写回来
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'value' in parsed ? parsed.value : parsed;
};

const segment = (value: string): string => encodeURIComponent(value).replace(/%20/g, ' ')
    .replace(/%E2%80%A6|%2F/gi, match => match);

/**
 * 一个角色的装配文件。prefix 是角色目录（不带结尾的 /）；guard 检查能不能写。
 * 扩展没装上的那几节不列出来。
 */
export const rigSources = (target: Any, prefix: string, guard: () => void): FileSource[] => {
    const sources: FileSource[] = [];
    if (target.isStage) {
        for (const spec of SCENE_NS) {
            const defaults = spec.defaults();
            if (!defaults) continue;
            const path = `${prefix}/场景设置/${spec.file}`; // @i18n-ignore virtual path
            sources.push({id: `rig:${target.id}:scene:${spec.ns}`, path, kind: 'rig',
                get: () => dump(spec, defaults, trim(objects.sceneData(spec.ns, target), defaults)),
                stamp: () => JSON.stringify([target.id, defaults, objects.sceneData(spec.ns, target)]),
                put: (value, commitGuard) => {
                    guard();
                    const next = parse(String(value), path) as Record<string, unknown>;
                    const errors = validate(spec, defaults, next, spec.ns);
                    if (errors.length) throw new FileError('E_RIG', errors.slice(0, 10).join('\n'), path);
                    // 整份替换：没写的字段回到默认
                    const reset = sealed(spec, Object.fromEntries(Object.keys(defaults).map(key => [key, key in next ? next[key] : defaults[key]])));
                    commitGuard?.();
                    objects.beginBatch(`AI: ${spec.file}`);
                    try {
                        objects.setSceneData(spec.ns, reset, {label: `AI: ${spec.file}`}, target);
                        commitGuard?.committed();
                        objects.endBatch();
                    } catch (error) { objects.cancelBatch(); throw error; }
                }});
        }
        return sources;
    }
    const list = objects.listObjects(target.id);
    for (const object of list) {
        const dir = `${prefix}/装配/${object.id === '' ? DEFAULT_OBJECT_DIR : object.id.split('//').map(segment).join('/')}`; // @i18n-ignore virtual path
        const animation = animationRuntime();
        if (animation) sources.push(animationSource(target, object, `${dir}/${ANIM_FILE}`, guard, animation));
        for (const spec of OBJECT_NS) {
            const defaults = spec.defaults();
            if (!defaults) continue;
            const id = `rig:${target.id}:${object.id}:${spec.ns}`;
            const path = `${dir}/${spec.file}`;
            if (!spec.many) {
                sources.push({id, path, kind: 'rig',
                    get: () => dump(spec, defaults, trim(object.data(spec.ns), defaults)),
                    stamp: () => JSON.stringify([target.id, object.id, defaults, object.data(spec.ns)]),
                    put: (value, commitGuard) => {
                        guard();
                        const next = parse(String(value), path) as Record<string, unknown>;
                        const errors = validate(spec, defaults, next, spec.ns);
                        if (errors.length) throw new FileError('E_RIG', errors.slice(0, 10).join('\n'), path);
                        const reset = sealed(spec, Object.fromEntries(Object.keys(defaults).map(key => [key, key in next ? next[key] : defaults[key]])));
                        commitGuard?.();
                        objects.beginBatch(`AI: ${spec.file}`);
                        try {
                            object.set(spec.ns, reset, {label: `AI: ${spec.file}`});
                            commitGuard?.committed();
                            objects.endBatch();
                        } catch (error) { objects.cancelBatch(); throw error; }
                    }});
                continue;
            }
            sources.push(itemsSource(id, path, spec, defaults, guard, () => object.items(spec.ns), object, spec.ns));
            // 空层也列出来：写入 [] 不能让文件消失，否则事务读回及后续编辑会失败。
            for (const costume of object.costumes) {
                const scoped = objects.objectById(target.id, objects.costumeScope(costume));
                if (!scoped) continue;
                const cpath = `${dir}/造型/${segment(costume)}/${spec.file}`; // @i18n-ignore virtual path
                sources.push(itemsSource(`rig:${target.id}:${objects.costumeScope(costume)}:${spec.ns}`, cpath, spec,
                    defaults, guard, () => scoped.items(spec.ns), scoped, spec.ns));
            }
        }
    }
    return sources;
};

const animationRuntime = (): Any | null => (window as Any).__engine?.vm?.runtime?.animation ?? null;

/** 动画.json：读 describe 现算，写进物体那一层的 data.animation（逻辑和校验在 animationRig.ts） */
const animationSource = (target: Any, object: Any, path: string, guard: () => void, animation: Any): FileSource => ({
    id: `rig:${target.id}:${object.id}:${ANIM_NS}`, path, kind: 'rig',
    get: () => JSON.stringify({$fields: ANIM_FIELDS, value: animationValue(animation.describe(target, object.id))}, null, 2) + '\n',
    stamp: () => JSON.stringify([target.id, object.id, object.data(ANIM_NS), (target.getCostumes?.() ?? []).map(costumeKey)]),
    put: (value, commitGuard) => {
        guard();
        const next = parse(String(value), path);
        const done = sealAnimation(next, animation.describe(target, object.id), target, costumeKey);
        if (done.errors.length) throw new FileError('E_RIG', done.errors.slice(0, 10).join('\n'), path);
        const patch: Record<string, unknown> = {v: ANIM_VERSION, clips: done.clips};
        // 没写 machine 就保持原样；写 null 是删除
        if (done.machine !== undefined) patch.machine = done.machine;
        commitGuard?.();
        objects.beginBatch(`AI: ${ANIM_FILE}`);
        try {
            object.set(ANIM_NS, patch, {label: `AI: ${ANIM_FILE}`});
            commitGuard?.committed();
            objects.endBatch();
        } catch (error) { objects.cancelBatch(); throw error; }
        animation.invalidate?.();
        animation.ensureBlocks?.();
    }
});

/** 一列的那种节：整列替换。带 id 的是改原来那件，不带 id 的新加，没出现的删掉 */
const itemsSource = (id: string, path: string, spec: NsSpec, defaults: Record<string, unknown>, guard: () => void,
    read: () => Any[], object: Any, ns: string): FileSource => ({
    id, path, kind: 'rig',
    get: () => dump(spec, defaults, read().map(item => trim(item, defaults))),
    stamp: () => JSON.stringify([object.id, defaults, read()]),
    put: (value, commitGuard) => {
        guard();
        const next = parse(String(value), path);
        if (!Array.isArray(next)) throw new FileError('E_RIG', `${spec.file} holds a list: [{…}, …]`, path);
        const errors = next.flatMap((item, index) => validate(spec, defaults, item, `[${index}]`));
        if (errors.length) throw new FileError('E_RIG', errors.slice(0, 10).join('\n'), path);
        const before = read();
        const ids = next.map(item => item.id).filter(Boolean);
        if (new Set(ids).size !== ids.length) throw new FileError('E_RIG', 'Duplicate item ids are not allowed', path);
        const keep = new Set(ids);
        for (const item of next) {
            if (item.id && !before.some(old => old.id === item.id)) {
                throw new FileError('E_RIG', `No ${ns} item with id ${item.id}; leave id out to add a new one`, path);
            }
        }
        commitGuard?.();
        objects.beginBatch(`AI: ${spec.file}`);
        try {
            for (const old of before) if (!keep.has(old.id)) object.removeItem(ns, old.id);
            const order: string[] = [];
            for (const item of next) {
                const {id: itemId, ...rest} = item;
                // 没写的字段回到默认（整件替换，不是合并）
                const full = sealed(spec, withExtras(spec,
                    Object.fromEntries(Object.keys(defaults).map(key => [key, key in rest ? rest[key] : defaults[key]])), rest));
                if (typeof rest.name === 'string') full.name = rest.name;
                if (itemId) {
                    object.setItem(ns, itemId, full);
                    order.push(itemId);
                } else {
                    const added = object.addItem(ns, full, typeof rest.name === 'string' && rest.name ? rest.name : undefined);
                    order.push(added.id);
                }
            }
            objects.setItemsOrder(object.spriteId, object.id, ns, order);
            commitGuard?.committed(id);
            objects.endBatch();
        } catch (error) {
            objects.cancelBatch();
            throw error;
        }
    }
});

/** 新建一层（单张造型的一列节）：<角色>/装配/<物体>/造型/<造型>/<节>.json */
export const createRigFile = (target: Any, prefix: string, path: string, content: string, guard: () => void, commitGuard?: CommitGuard): string | null => {
    const rest = path.slice(`${prefix}/装配/`.length); // @i18n-ignore virtual path
    if (!path.startsWith(`${prefix}/装配/`)) return null; // @i18n-ignore virtual path
    const match = /^(.+)\/造型\/([^/]+)\/([^/]+)$/.exec(rest); // @i18n-ignore virtual path
    if (!match) return null;
    const spec = OBJECT_NS.find(item => item.file === decodeURIComponent(match[3]) && item.many);
    const defaults = spec?.defaults();
    if (!spec || !defaults) throw new FileError('E_CREATE', 'Only list sections (碰撞体 / 光源 / 粒子) can have a per-costume layer', path); // @i18n-ignore
    const costume = decodeURIComponent(match[2]);
    if (!target.getCostumes().some((c: Any) => costumeKey(c) === costume)) throw new FileError('E_CREATE', `No costume named ${costume}`, path);
    const objectId = match[1] === DEFAULT_OBJECT_DIR ? '' : match[1].split('/').map(decodeURIComponent).join('//');
    const owner = objects.listObjects(target.id).find(item => item.id === objectId);
    if (!owner?.costumes.includes(costume)) throw new FileError('E_CREATE', 'Costume does not belong to the specified object', path);
    guard();
    const scoped = objects.objectById(target.id, objects.costumeScope(costume))!;
    const source = itemsSource(`rig:${target.id}:${objects.costumeScope(costume)}:${spec.ns}`, path, spec, defaults,
        guard, () => scoped.items(spec.ns), scoped, spec.ns);
    void source.put!(content, commitGuard);
    return source.id;
};

/** 装配文件对应哪个造型、哪几样叠图（view 用） */
export const rigOverlayOf = (fileId: string, costumeName?: string): {target: Any; costume: Any;
    hulls: Any[]; lights: Any[]; emitters: Any[]} | null => {
    const vm = (window as Any).__engine?.vm;
    if (!vm || !fileId.startsWith('rig:')) return null;
    const targets = vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets;
    const target = targets.find((t: Any) => t.isOriginal && fileId.startsWith(`rig:${t.id}:`));
    if (!target || target.isStage) return null;
    const scope = fileId.slice(`rig:${target.id}:`.length).replace(/:[^:]+$/, '');
    const object = objects.objectById(target.id, scope);
    const name = costumeName ?? (objects.isCostumeScope(scope) ? objects.costumeOfScope(scope) :
        object?.costumes[0]) ?? (target.getCostumes()[target.currentCostume] ? costumeKey(target.getCostumes()[target.currentCostume]) : undefined);
    const costume = target.getCostumes().find((c: Any) => costumeKey(c) === name);
    if (!costume) return null;
    const pick = (ns: string): Any[] => objects.resolveItems(target, ns, name).items as Any[];
    const known = new Set(listObjectSections().map(section => section.id));
    return {target, costume, hulls: known.has('hull') ? pick('hull') : [], lights: pick('light'),
        emitters: known.has('emitter') ? pick('emitter') : []};
};
