/**
 * @i18n-ignore-file 给模型看的虚拟文件说明和校验报错，不是界面文案
 *
 * 动画数据拆成文件：`<角色>/装配/<物体>/动画.json`（rigFiles.ts 把它挂进装配文件列表）。
 *
 * 存档在物体那一层：`data.animation = {v: 1, clips: [只存改过的片段], machine}`，格式权威是 VM 的
 * `scratch-vm/src/engine/animation/manager.js`（cleanClip / cleanTrack）和 `machine.js`。
 * 读：`runtime.animation.describe(target, 物体)` 现算（按造型名自动识别的片段标 `auto: true`）。
 * 写：没改过的自动片段不存；其余存进 clips；动画机原样存。一处不对整份不写。
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const ANIM_FILE = '动画.json';
export const ANIM_NS = 'animation';
export const ANIM_VERSION = 1;

const LOOPS = ['once', 'hold', 'loop', 'pingpong'];
const EASES = ['step', 'linear', 'ease'];
const OPS = ['=', '≠', '>', '<', '≥', '≤'];
const TIMINGS = ['now', 'end'];
const STARTS = ['begin', 'carry'];
const KINDS = ['clip', 'blend1d', 'blend2d', 'machine'];
const TYPES = ['bool', 'number', 'trigger'];
const SOURCES = ['blocks', 'physics', 'var', 'motion'];
/** 同 VM machine.js 的 TRACK_PROPS */
const PROPS = ['offsetX', 'offsetY', 'rotation', 'scaleX', 'scaleY', 'ghost', 'brightness', 'color', 'fisheye', 'whirl',
    'pixelate', 'mosaic', 'visible'];
const EXIT = '_exit_';

const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isStr = (value: unknown): value is string => typeof value === 'string';
const freshId = (prefix: string): string => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** `$fields`：每个字段的意思和取值 */
export const ANIM_FIELDS: Record<string, unknown> = {
    clips: {type: 'array', note: '动画片段。auto:true 是按造型名自动认出来的、还没改过的（写回时不动它就不存；改了任何字段就成了正式片段）。' +
        '删掉正式片段 = 删除它；自动片段删不掉（造型还在它就在）。名字在本物体内不能重复。'},
    'clips[].id': {type: 'string', note: '正式片段的 id；新片段不写，自动补'},
    'clips[].name': {type: 'string', note: '片段名，积木「播放 [名字]」和动画机状态按它引用'},
    'clips[].fps': {type: 'number', note: '每秒拍数 1–60，默认 8'},
    'clips[].loop': {type: 'string', note: 'once 播一遍后回到原造型 | hold 播一遍停在最后一帧 | loop 循环 | pingpong 来回'},
    'clips[].frames': {type: 'object', note: '{外观组: [{costume: 造型全名, d: 相对时长}]}；没有外观组时只有 "" 一组。' +
        'costume 必须是本角色存在的造型（带文件夹的写全名，如 文件夹//名字）；d > 0，1 = 一拍，2 = 停两拍'},
    'clips[].events': {type: 'array', note: '[{at: 帧号（从 0 起）, name: 事件名}]，播到那一帧触发「动画事件」'},
    'clips[].sounds': {type: 'array', note: '[{at: 帧号, sound: 声音名}]，播到那一帧放声音（声音必须是本角色的）'},
    'clips[].tracks': {type: 'array', note: '属性轨道 [{prop, ease, keys: [[拍, 值], …]}]。prop: ' + PROPS.join(' | ') +
        '（offsetX/Y 位移，rotation 度，scaleX/Y 百分比默认 100，ghost…mosaic 是图形特效，visible 0/1）；ease: step | linear | ease'},
    'clips[].source': {type: 'string', optional: true, note: '由哪个自动识别的片段改来的（改了名也不会再冒出一份自动的）；自己改了自动片段会自动补'},
    variants: {type: 'array', note: '只读：这个物体识别出来的外观组名，写回时忽略'},
    machine: {type: 'object | null', note: '动画机；null = 没有动画机（写 null 删除它）。' +
        '{entry: 入口状态 id, states, transitions, params, layers?}'},
    'machine.states[]': {note: '{id（唯一）, name, kind?: clip | blend1d | blend2d | machine（默认 clip）, clip: 片段名, x, y（画布位置）, ' +
        'speedParam?: 数字参数 id（速度跟随它）, speedScale?: 百分比, blend?: {x: 参数 id, y?: 参数 id（blend2d）, points: [{x, y, clip}]}, ' +
        'sub?: 子动画机 {entry, states, transitions}（kind 为 machine 时）}'},
    'machine.transitions[]': {note: '{id, from: 状态 id（null = 任意状态）, to: 状态 id（只有子动画机里可以写 "_exit_" 退出子动画机）, ' +
        'when: [{param: 参数 id, op: = | ≠ | > | < | ≥ | ≤, value: 数字或布尔}]（全部成立才走）, timing: now 立即 | end 等这一遍播完, ' +
        'start: begin 从头播 | carry 接着当前进度, interrupt: 能否打断, exitAt?: 播到百分之几才允许走（可以大于 100：播几遍）, fade?: 过渡秒数, self?: 允许转移到自己}'},
    'machine.params[]': {note: '{id（唯一）, name, type: bool | number | trigger, source: {kind: blocks（积木设置）} | ' +
        '{kind: physics, key} | {kind: var, name: 变量名} | {kind: motion, key}}'},
    'machine.layers[]': {note: '动画层（叠在第一层上、共用参数）：{id, name, weight: 0–100, on: 布尔, entry, states, transitions}，结构同上'}
};

/** 读出来给模型看的样子 */
export const animationValue = (desc: Any): Record<string, unknown> => ({
    clips: (desc?.clips ?? []).map((clip: Any) => ({
        ...(clip.auto ? {auto: true} : {id: clip.id}),
        name: clip.name, fps: clip.fps, loop: clip.loop,
        frames: Object.fromEntries(Object.entries(clip.frames ?? {}).map(([group, list]) =>
            [group, (list as Any[]).map(f => ({costume: f.costume, d: f.d}))])),
        events: clip.events ?? [], sounds: clip.sounds ?? [], tracks: clip.tracks ?? [],
        ...(clip.source ? {source: clip.source} : {})
    })),
    variants: desc?.variants ?? [],
    machine: desc?.machine ?? null
});

/* ---------------- 校验 ---------------- */

interface Ctx {
    errors: string[];
    costumes: Set<string>;
    sounds: Set<string> | null;
    clipNames: Set<string>;
}

const oneOf = (ctx: Ctx, where: string, value: unknown, options: string[]): void => {
    if (!options.includes(value as string)) ctx.errors.push(`${where}: "${String(value)}" is not one of ${options.join(', ')}`);
};

const checkTracks = (ctx: Ctx, where: string, tracks: unknown): void => {
    if (!Array.isArray(tracks)) { ctx.errors.push(`${where}: expected array`); return; }
    tracks.forEach((track, i) => {
        const at = `${where}[${i}]`;
        if (!isRecord(track)) { ctx.errors.push(`${at}: must be an object`); return; }
        oneOf(ctx, `${at}.prop`, track.prop, PROPS);
        if (track.ease !== undefined) oneOf(ctx, `${at}.ease`, track.ease, EASES);
        if (!Array.isArray(track.keys) || !track.keys.every(k => Array.isArray(k) && k.length === 2 && isNum(k[0]) && isNum(k[1]))) {
            ctx.errors.push(`${at}.keys: expected [[beat, value], …] with numbers`);
        }
    });
};

const checkClip = (ctx: Ctx, clip: Any, where: string): void => {
    if (!isRecord(clip)) { ctx.errors.push(`${where}: must be an object`); return; }
    if (!isStr(clip.name) || !clip.name) ctx.errors.push(`${where}.name: expected non-empty string`);
    if (clip.fps !== undefined && !(isNum(clip.fps) && clip.fps >= 1 && clip.fps <= 60)) ctx.errors.push(`${where}.fps: expected a number in 1–60`);
    if (clip.loop !== undefined) oneOf(ctx, `${where}.loop`, clip.loop, LOOPS);
    if (clip.frames !== undefined) {
        if (!isRecord(clip.frames)) ctx.errors.push(`${where}.frames: expected {group: [{costume, d}]}`);
        else {
            for (const [group, list] of Object.entries(clip.frames)) {
                if (!Array.isArray(list)) { ctx.errors.push(`${where}.frames[${JSON.stringify(group)}]: expected array`); continue; }
                list.forEach((frame, i) => {
                    const at = `${where}.frames[${JSON.stringify(group)}][${i}]`;
                    if (!isRecord(frame) || !isStr(frame.costume)) { ctx.errors.push(`${at}: expected {costume, d}`); return; }
                    if (!ctx.costumes.has(frame.costume)) ctx.errors.push(`${at}.costume: no costume named "${frame.costume}" on this sprite`);
                    if (frame.d !== undefined && !(isNum(frame.d) && frame.d > 0)) ctx.errors.push(`${at}.d: expected a number > 0`);
                });
            }
        }
    }
    for (const key of ['events', 'sounds'] as const) {
        const list = clip[key];
        if (list === undefined) continue;
        if (!Array.isArray(list)) { ctx.errors.push(`${where}.${key}: expected array`); continue; }
        list.forEach((item, i) => {
            const at = `${where}.${key}[${i}]`;
            const field = key === 'events' ? 'name' : 'sound';
            if (!isRecord(item) || !isNum(item.at) || item.at < 0 || !isStr(item[field])) {
                ctx.errors.push(`${at}: expected {at: frame number >= 0, ${field}: string}`);
                return;
            }
            if (key === 'sounds' && ctx.sounds && !ctx.sounds.has(item.sound as string)) ctx.errors.push(`${at}.sound: no sound named "${String(item.sound)}" on this sprite`);
        });
    }
    if (clip.tracks !== undefined) checkTracks(ctx, `${where}.tracks`, clip.tracks);
};

const checkGraph = (ctx: Ctx, graph: Any, where: string, params: Set<string>, inSub: boolean, top: boolean): void => {
    if (!isRecord(graph)) { ctx.errors.push(`${where}: must be an object`); return; }
    if (!Array.isArray(graph.states) || graph.states.length === 0) { ctx.errors.push(`${where}.states: expected a non-empty array`); return; }
    const ids = new Set<string>();
    graph.states.forEach((state: Any, i: number) => {
        const at = `${where}.states[${i}]`;
        if (!isRecord(state) || !isStr(state.id) || !state.id) { ctx.errors.push(`${at}: expected an object with a string id`); return; }
        if (state.id === EXIT) ctx.errors.push(`${at}.id: "${EXIT}" is reserved`);
        if (ids.has(state.id)) ctx.errors.push(`${at}.id: duplicate state id "${state.id}"`);
        ids.add(state.id);
        const kind = state.kind === undefined ? 'clip' : state.kind;
        if (state.kind !== undefined) oneOf(ctx, `${at}.kind`, state.kind, KINDS);
        const clipRef = (name: unknown, ref: string): void => {
            if (isStr(name) && name && !ctx.clipNames.has(name)) ctx.errors.push(`${ref}: no clip named "${name}"`);
        };
        if (kind === 'clip') clipRef(state.clip, `${at}.clip`);
        if (state.speedParam !== undefined && state.speedParam !== '' && !params.has(state.speedParam as string)) {
            ctx.errors.push(`${at}.speedParam: no param with id "${String(state.speedParam)}"`);
        }
        if (kind === 'blend1d' || kind === 'blend2d') {
            const blend = state.blend;
            if (!isRecord(blend) || !Array.isArray(blend.points)) { ctx.errors.push(`${at}.blend: expected {x, ${kind === 'blend2d' ? 'y, ' : ''}points: [{x, y, clip}]}`); }
            else {
                if (!params.has(blend.x as string)) ctx.errors.push(`${at}.blend.x: no param with id "${String(blend.x)}"`);
                if (kind === 'blend2d' && !params.has(blend.y as string)) ctx.errors.push(`${at}.blend.y: no param with id "${String(blend.y)}"`);
                blend.points.forEach((point: Any, j: number) => {
                    if (!isRecord(point) || !isNum(point.x) || (kind === 'blend2d' && !isNum(point.y))) ctx.errors.push(`${at}.blend.points[${j}]: expected {x, y, clip} with numbers`);
                    else clipRef(point.clip, `${at}.blend.points[${j}].clip`);
                });
            }
        }
        if (kind === 'machine') {
            if (!isRecord(state.sub)) ctx.errors.push(`${at}.sub: a "machine" state needs sub: {entry, states, transitions}`);
            else checkGraph(ctx, state.sub, `${at}.sub`, params, true, false);
        }
    });
    if (!isStr(graph.entry) || !ids.has(graph.entry)) ctx.errors.push(`${where}.entry: "${String(graph.entry)}" is not a state id`);
    if (graph.transitions !== undefined && !Array.isArray(graph.transitions)) { ctx.errors.push(`${where}.transitions: expected array`); return; }
    const tids = new Set<string>();
    ((graph.transitions ?? []) as Any[]).forEach((tr, i) => {
        const at = `${where}.transitions[${i}]`;
        if (!isRecord(tr)) { ctx.errors.push(`${at}: must be an object`); return; }
        if (isStr(tr.id)) {
            if (tids.has(tr.id)) ctx.errors.push(`${at}.id: duplicate transition id "${tr.id}"`);
            tids.add(tr.id);
        }
        if (tr.from !== null && !(isStr(tr.from) && ids.has(tr.from))) ctx.errors.push(`${at}.from: "${String(tr.from)}" is not a state id (null = any state)`);
        if (tr.to === EXIT) {
            if (!inSub) ctx.errors.push(`${at}.to: "${EXIT}" is only valid inside a sub machine`);
        } else if (!(isStr(tr.to) && ids.has(tr.to))) ctx.errors.push(`${at}.to: "${String(tr.to)}" is not a state id`);
        if (tr.timing !== undefined) oneOf(ctx, `${at}.timing`, tr.timing, TIMINGS);
        if (tr.start !== undefined) oneOf(ctx, `${at}.start`, tr.start, STARTS);
        if (tr.interrupt !== undefined && typeof tr.interrupt !== 'boolean') ctx.errors.push(`${at}.interrupt: expected boolean`);
        if (tr.self !== undefined && typeof tr.self !== 'boolean') ctx.errors.push(`${at}.self: expected boolean`);
        if (tr.exitAt !== undefined && !(isNum(tr.exitAt) && tr.exitAt >= 0 && tr.exitAt <= 1000)) ctx.errors.push(`${at}.exitAt: expected a percentage 0–1000 (over 100 means several loops)`);
        if (tr.fade !== undefined && !(isNum(tr.fade) && tr.fade >= 0)) ctx.errors.push(`${at}.fade: expected seconds >= 0`);
        if (tr.when !== undefined && !Array.isArray(tr.when)) { ctx.errors.push(`${at}.when: expected array`); return; }
        ((tr.when ?? []) as Any[]).forEach((cond, j) => {
            const c = `${at}.when[${j}]`;
            if (!isRecord(cond)) { ctx.errors.push(`${c}: must be an object`); return; }
            if (!(isStr(cond.param) && params.has(cond.param))) ctx.errors.push(`${c}.param: no param with id "${String(cond.param)}"`);
            oneOf(ctx, `${c}.op`, cond.op, OPS);
            if (!isNum(cond.value) && typeof cond.value !== 'boolean') ctx.errors.push(`${c}.value: expected number or boolean`);
        });
    });
    if (top) return;
};

const checkMachine = (ctx: Ctx, machine: Any): void => {
    if (!isRecord(machine)) { ctx.errors.push('machine: must be an object or null'); return; }
    const params = new Set<string>();
    if (machine.params !== undefined && !Array.isArray(machine.params)) ctx.errors.push('machine.params: expected array');
    ((Array.isArray(machine.params) ? machine.params : []) as Any[]).forEach((param, i) => {
        const at = `machine.params[${i}]`;
        if (!isRecord(param) || !isStr(param.id) || !param.id) { ctx.errors.push(`${at}: expected an object with a string id`); return; }
        if (params.has(param.id)) ctx.errors.push(`${at}.id: duplicate param id "${param.id}"`);
        params.add(param.id);
        oneOf(ctx, `${at}.type`, param.type, TYPES);
        const source = param.source;
        if (!isRecord(source)) { ctx.errors.push(`${at}.source: expected {kind: ${SOURCES.join(' | ')}}`); return; }
        oneOf(ctx, `${at}.source.kind`, source.kind, SOURCES);
        if ((source.kind === 'physics' || source.kind === 'motion') && !(isStr(source.key) && source.key)) ctx.errors.push(`${at}.source.key: expected string`);
        if (source.kind === 'var' && !(isStr(source.name) && source.name)) ctx.errors.push(`${at}.source.name: expected variable name`);
    });
    checkGraph(ctx, machine, 'machine', params, false, true);
    if (machine.layers !== undefined && !Array.isArray(machine.layers)) { ctx.errors.push('machine.layers: expected array'); return; }
    const layerIds = new Set<string>();
    ((machine.layers ?? []) as Any[]).forEach((layer, i) => {
        const at = `machine.layers[${i}]`;
        if (!isRecord(layer)) { ctx.errors.push(`${at}: must be an object`); return; }
        if (isStr(layer.id)) {
            if (layerIds.has(layer.id)) ctx.errors.push(`${at}.id: duplicate layer id "${layer.id}"`);
            layerIds.add(layer.id);
        }
        if (layer.weight !== undefined && !(isNum(layer.weight) && layer.weight >= 0 && layer.weight <= 100)) ctx.errors.push(`${at}.weight: expected 0–100`);
        if (layer.on !== undefined && typeof layer.on !== 'boolean') ctx.errors.push(`${at}.on: expected boolean`);
        checkGraph(ctx, layer, at, params, false, false);
    });
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * 校验整份并算出要存的东西。出错时第二项是错误列表（最多报前几条由调用方截）。
 * @param desc 现在 describe 出来的（用来判断自动片段改没改过、保留已有片段的 id 和 source）
 */
export const sealAnimation = (value: unknown, desc: Any, target: Any, costumeKeyOf: (c: Any) => string):
    {errors: string[]; clips?: Any[]; machine?: Any | null} => {
    const ctx: Ctx = {errors: [], costumes: new Set((target.getCostumes?.() ?? []).map(costumeKeyOf)), sounds: null, clipNames: new Set()};
    const soundList = target.sprite?.sounds ?? target.getSounds?.();
    if (Array.isArray(soundList)) ctx.sounds = new Set(soundList.map((s: Any) => String(s.name)));
    if (!isRecord(value)) return {errors: ['value: must be {clips, machine}']};
    for (const key of Object.keys(value)) {
        if (!['clips', 'variants', 'machine', 'v'].includes(key)) ctx.errors.push(`${key}: unknown field (known: clips, variants, machine)`);
    }
    const given: Any[] = Array.isArray(value.clips) ? value.clips : [];
    if (value.clips !== undefined && !Array.isArray(value.clips)) ctx.errors.push('clips: expected array');
    const names = new Set<string>();
    const ids = new Set<string>();
    given.forEach((clip, i) => {
        checkClip(ctx, clip, `clips[${i}]`);
        if (!isRecord(clip)) return;
        if (isStr(clip.name)) {
            if (names.has(clip.name)) ctx.errors.push(`clips[${i}].name: duplicate clip name "${clip.name}"`);
            names.add(clip.name);
        }
        if (isStr(clip.id)) {
            if (ids.has(clip.id)) ctx.errors.push(`clips[${i}].id: duplicate clip id "${clip.id}"`);
            ids.add(clip.id);
        }
    });
    const current: Any[] = desc?.clips ?? [];
    // 状态引用的片段名：写进去的，加上现在还在的自动片段（删不掉）
    for (const name of names) ctx.clipNames.add(name);
    for (const clip of current) if (clip.auto) ctx.clipNames.add(clip.name);
    if (value.machine !== undefined && value.machine !== null) checkMachine(ctx, value.machine);
    if (ctx.errors.length) return {errors: ctx.errors};

    const clips: Any[] = [];
    for (const clip of given) {
        const base = current.find(c => c.name === clip.name);
        const full = {
            name: clip.name,
            fps: clip.fps ?? 8,
            loop: clip.loop ?? 'loop',
            frames: Object.fromEntries(Object.entries((clip.frames ?? {}) as Record<string, Any[]>).map(([group, list]) =>
                [group, list.map(f => ({costume: f.costume, d: f.d ?? 1}))])),
            events: clip.events ?? [], sounds: clip.sounds ?? [], tracks: clip.tracks ?? []
        };
        if (clip.auto === true) {
            // 没改过的自动片段不存
            if (base?.auto && sameJson(
                {...full}, {name: base.name, fps: base.fps, loop: base.loop,
                    frames: Object.fromEntries(Object.entries(base.frames ?? {}).map(([g, l]) =>
                        [g, (l as Any[]).map(f => ({costume: f.costume, d: f.d}))])),
                    events: base.events ?? [], sounds: base.sounds ?? [], tracks: base.tracks ?? []})) continue;
            clips.push({id: freshId('c'), ...full, source: base?.auto ? clip.name : (clip.source ?? null)});
            continue;
        }
        const existing = current.find(c => !c.auto && (c.id === clip.id));
        const source = clip.source !== undefined ? clip.source : (existing?.source ?? (base?.auto ? clip.name : null));
        clips.push({id: clip.id || freshId('c'), ...full, source: source ?? null});
    }
    return {errors: [], clips, machine: value.machine === undefined ? undefined : value.machine};
};
