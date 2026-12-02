/**
 * 运行与验证（设计稿 §8，本机 host-stage）：直接用编辑器里的 VM 跑作品，逐帧推进。
 *
 * - 时间只在单步时走：运行期间先让 VM 自己的帧循环停下（frameLoop.stop），由这里一帧一帧调 `_step`，
 *   不用 setPaused：它发 PROJECT_RUN_PAUSE，物理等扩展会把自己的世界也冻住，单步就只剩脚本在走；
 *   按帧号把按键、鼠标送进去。于是结果可复现，模型思考的时间也不算游戏时间。
 * - 每帧之间通过消息任务让出主线程（不依赖隐藏标签的 timer/rAF），编辑器界面照常能动；每帧有时间上限，超了就停，算失控。
 * - 跑完停在最后一帧、暂停着（用户在编辑器里按继续就接着跑）。
 *
 * 状态、断言都读活的 VM；截图用舞台的渲染器，画的就是此刻这一帧。
 */
import {FileError} from './virtualFiles';
import {assertionParts, splitSceneQualifier} from './assertionSyntax';
import {ensureSceneLoaded, resolveScene, scopeFor, lookupSprite, clonesOf, qualify, sceneInfos, sceneTable, sceneBrief, foregroundScene,
    scenesSupported, hasMultipleScenes, sharedTargets, type Scope, type SceneInfo} from './sceneScope';
import {requireHostStageConfirmation} from './sceneRuntime';
import {createTaskYield} from '@/runner/yieldTask';
import {waitForSkins, hasPendingSkins} from '@/runner/skins';
import {realPerfNow, realDateNow, findVirtualClocks, withVirtualWallClock} from './virtualClock';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface InputEvent {
    /** 在第几帧送进去（从 0 算） */
    frame: number;
    key?: string;
    /** 按下 true、松开 false；不写就是按一下（这一帧按下、下一帧松开） */
    down?: boolean;
    /** 和 down: true 一起：这次 run 结束时不松开，下一次 run（greenFlag:false）里还按着，直到写 down: false */
    hold?: boolean;
    mouse?: {x: number; y: number; down?: boolean};
}

export interface RunOptions {
    frames?: number;
    /** runner host-stage 带 scene / background 时必须为 true（会切换用户眼前的场景）；后台运行器不需要 */
    confirmHostStage?: boolean;
    /** 每帧后检查，全部满足则提前停止；frames 仍是硬上限。 */
    until?: string[];
    /** 默认先点绿旗 */
    greenFlag?: boolean;
    inputs?: InputEvent[];
    /** 跑完要读的状态（同 read_state 的 query） */
    read?: StateQuery;
    /** 每隔几帧记一次这些状态（轨迹），0 = 不记 */
    sampleEvery?: number;
    /** 跑完停止所有脚本（默认 false：停在最后一帧，接着用 read_state / snapshot 看） */
    stopAfter?: boolean;
    /** 打开调试工作台的探针（1 = 每帧、每段脚本的耗时；2 = 再加每块积木），跑完 read_logs 能看到耗时和诊断 */
    probe?: 0 | 1 | 2;
    /**
     * 是否把 Date.now / performance.now 换成模拟时间。默认：后台 run 平移（false 的效果），host-stage 不平移（true 的效果）。
     * 平移时在每一帧的 `_step` 同步段里把它们挪到虚拟时刻（单调不减），第三方扩展直接读墙钟也可复现，
     * 代价是步内存下的时间戳会超前于真实时间（结果里 time.wallClockShiftMaxMs）；不平移则只有作品时钟和登记过的扩展控制器是模拟的。
     */
    realClock?: boolean;
    /**
     * 开跑前 / 某一帧摆好状态，直接测后半段，不用从标题画面打过去。
     * 不写 frame 就在按绿旗之后、第一帧之前（「当绿旗被点击」里的初始化已经跑过一遍，这里的值盖在它上面）。
     */
    setup?: SetupStep[];
    /**
     * 起始场景（多场景作品）：开跑前把它换成前台再点绿旗，只触发这个场景的「当绿旗被点击」和「当场景开始」各一次。
     * 不写 = 老行为，绿旗回到入口场景。完整 id、场景名、id 前 6 位都行；歧义 / 找不到会报错。
     * greenFlag:false 时不点绿旗：不写 scene = 保持载入时的前台场景（保存作品时编辑器所在的那个），结果里的 startedScene 如实回报。
     */
    scene?: string;
    /** 开跑前（绿旗之后、第一帧之前）在后台启动这些场景（等价 startScene：脚本照跑、没有画面；它们的「当场景开始」会触发） */
    background?: string[];
    /** 结果里带 scenes 状态表（background 非空时总是带） */
    scenes?: boolean;
}

export interface SetupStep {
    /** 默认场景：这一步里没有写场景限定的名字都在这个场景里找；不写 = 前台场景。名字也可以单独写成 `场景:名字` */
    scene?: string;
    /** 在第几帧之前摆（从 0 算）；不写 = 绿旗之后、第一帧之前 */
    frame?: number;
    /** 变量：名字 → 值。「角色名.变量名」是角色私有的 */
    variables?: Record<string, unknown>;
    /** 列表：名字 → 整个列表 */
    lists?: Record<string, unknown[]>;
    /** 角色：名字 → 要改的属性 */
    sprites?: Record<string, {x?: number; y?: number; direction?: number; size?: number; visible?: boolean;
        costume?: string | number}>;
    /** 发广播（像积木「广播」一样触发接收者） */
    broadcast?: string | string[];
}

export interface StateQuery {
    variables?: string[];
    lists?: string[];
    /** 角色名；克隆体一起算数 */
    sprites?: string[];
    /** 同时给出这些角色（本体和克隆体）的局部变量 / 列表；不写 sprites 就是所有角色 */
    locals?: boolean;
    /** 读哪个场景（id / 名字 / id 前 6 位）；不写 = 前台场景。休眠与后台场景也能读，已卸载的报 E_SCENE_UNLOADED */
    scene?: string;
    /** 同时给出 scenes 状态表（每个场景的 state / foreground / paused / receivesInput / 线程数 / 克隆数） */
    scenes?: boolean;
    /** 同时给出引擎扩展眼里的每个角色（物理身体、软体、灯）和它们的警告，见 engineStateOf */
    engine?: boolean;
}

/*
 * 引擎扩展给智能体看的两样东西（约定：扩展实例上的 agentState(target) / agentDiagnostics({since})，物理扩展的
 * agent-inspect.js）。积木读得到的值不在这里；这里是积木看不见的：身体类型、质量、醒没醒，积木出过的错。
 */
const inspectable = (runtime: Any): Array<[string, Any]> => Object.keys(runtime)
    .filter(key => key.startsWith('ext_') && runtime[key] &&
        (typeof runtime[key].agentState === 'function' || typeof runtime[key].agentDiagnostics === 'function'))
    .map(key => [key.slice(4), runtime[key]]);
export const engineStateOf = (runtime: Any, target: Any): Record<string, unknown> | undefined => {
    const out: Record<string, unknown> = {};
    for (const [id, extension] of inspectable(runtime)) {
        try { const value = extension.agentState?.(target); if (value) out[id] = value; } catch { /* a broken inspector must not break reading */ }
    }
    return Object.keys(out).length ? out : undefined;
};
export const engineWarnings = (runtime: Any, since = 0): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    for (const [id, extension] of inspectable(runtime)) {
        let items: unknown;
        try { items = extension.agentDiagnostics?.({since}); } catch { continue; }
        for (const item of Array.isArray(items) ? items : []) {
            const key = `${id}|${(item as Any)?.kind}|${(item as Any)?.message}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({extension: id, ...(item as Record<string, unknown>)});
            if (out.length >= 50) return out;
        }
    }
    return out;
};
/** 跨 run 按住的键（输入写了 hold: true）：run 结束时不松开，直到某次 run 写 down: false */
const heldKeys = new WeakMap<object, Set<string>>();

export interface LogQuery {
    /** Include clones for these sprite names; omitted means all sprites. */
    sprites?: string[];
    /** Maximum records per diagnostic section (1..200, default 50). */
    limit?: number;
}

/** Read current settings without serializing options into the host's stage comments. */
export const runnerProjectOptions = (vm: Any) => ({
    framerate: vm.runtime.frameLoop?.framerate ?? 30,
    stageWidth: vm.runtime.stageWidth ?? 480,
    stageHeight: vm.runtime.stageHeight ?? 360
});

/** Apply only to an isolated runner, after load so current options override stale archive metadata. */
export const applyRunnerProjectOptions = (vm: Any, options?: ReturnType<typeof runnerProjectOptions>) => {
    if (options) {
        if (![options.framerate, options.stageWidth, options.stageHeight].every(Number.isFinite) ||
            options.framerate < 0 || options.framerate > 250 || options.stageWidth < 1 || options.stageHeight < 1) {
            throw new FileError('E_RUNNER_OPTIONS', 'Invalid background project framerate or stage dimensions');
        }
        vm.setFramerate(options.framerate);
        vm.setStageSize(options.stageWidth, options.stageHeight);
    }
    return {...runnerProjectOptions(vm), source: options ? 'current-project-options' : 'archive-or-vm-default',
        overridesArchive: !!options};
};

/** 角色所在场景的名字（只在多场景作品里给；单场景、跨场景角色、查不到都是 undefined） */
const sceneNameOfTarget = (runtime: Any, target: Any): string | undefined => {
    try {
        const scenes = runtime.scenes;
        if (!target || !scenes?.hasMultipleScenes?.()) return undefined;
        return scenes.sceneOf?.(target)?.name ?? undefined;
    } catch { return undefined; }
};

type DiagnosticRecord = {kind: string; message: string; frame: number | null; target?: string; block?: string; scene?: string};
type RuntimeDiagnostics = {runtimeErrors: DiagnosticRecord[]; pageErrors: DiagnosticRecord[]; said: DiagnosticRecord[];
    dispose(): void};
const diagnosticStores = new WeakMap<object, RuntimeDiagnostics>();

/** Install per-VM diagnostics at runner creation, before load/compile/run. No host-global attribution to scripts. */
export const installRunnerDiagnostics = (vm: Any, page?: Window): RuntimeDiagnostics => {
    const previous = diagnosticStores.get(vm);
    if (previous) return previous;
    const runtime = vm.runtime;
    const runtimeErrors: DiagnosticRecord[] = [], pageErrors: DiagnosticRecord[] = [], said: DiagnosticRecord[] = [];
    // 多场景作品里给记录标上角色所在的场景（线程所属 target 的 sceneId）；单场景、跨场景角色、查不到都不写
    const sceneOfTarget = (target: Any): string | undefined => sceneNameOfTarget(runtime, target);
    const push = (list: DiagnosticRecord[], kind: string, error: Any, target?: Any, block?: string): void => {
        const scene = target ? sceneOfTarget(target) : undefined;
        list.push({kind, message: String(error?.message ?? error).slice(0, 1000), frame: runtime.frameCounter ?? null,
            ...(target ? {target: target.getName?.() ?? target.id ?? String(target)} : {}),
            ...(scene ? {scene} : {}), ...(block ? {block} : {})});
        if (list.length > 200) list.shift();
    };
    const compile = (target: Any, error: Any): void => push(runtimeErrors, 'compile', error, target);
    const runtimeError = (error: Any): void => push(runtimeErrors, 'runtime-event', error, error?.target, error?.blockId);
    const say = (target: Any, kind: string, text: string): void => {
        if (text) push(said, kind, text, target);
    };
    const pageError = (event: ErrorEvent): void => push(pageErrors, 'page-error', event.message);
    const rejection = (event: PromiseRejectionEvent): void => push(pageErrors, 'unhandled-rejection', event.reason);
    runtime.on?.('COMPILE_ERROR', compile);
    runtime.on?.('RUNTIME_ERROR', runtimeError);
    runtime.on?.('SAY', say);
    page?.addEventListener('error', pageError);
    page?.addEventListener('unhandledrejection', rejection);
    // Synchronous interpreted and compiled failures escape stepThread; keep the same throw and thread lifecycle.
    // The sequencer reports them through a listener; wrapping stepThread instead costs every thread on every frame
    // an extra call layer (about 3.5 ms a frame with ten thousand clones).
    const sequencer = runtime.sequencer;
    const scriptException = (thread: Any, error: Any): void =>
        push(runtimeErrors, 'script-exception', error, thread?.target, thread?.peekStack?.() ?? thread?.topBlock);
    const removeListener: (() => void) | null = typeof sequencer?.addThreadErrorListener === 'function' ?
        sequencer.addThreadErrorListener(scriptException) : null;
    const original = removeListener ? null : sequencer?.stepThread;
    const wrapper = typeof original === 'function' ? function (this: Any, thread: Any) {
        try { return original.call(this, thread); } catch (error) {
            scriptException(thread, error);
            throw error;
        }
    } : null;
    if (wrapper) sequencer.stepThread = wrapper;
    const store: RuntimeDiagnostics = {runtimeErrors, pageErrors, said, dispose() {
        runtime.off?.('COMPILE_ERROR', compile);
        runtime.off?.('RUNTIME_ERROR', runtimeError);
        runtime.off?.('SAY', say);
        page?.removeEventListener('error', pageError);
        page?.removeEventListener('unhandledrejection', rejection);
        removeListener?.();
        if (wrapper && sequencer.stepThread === wrapper) sequencer.stepThread = original;
        diagnosticStores.delete(vm);
    }};
    diagnosticStores.set(vm, store);
    return store;
};

/**
 * 编译失败的脚本。VM 把失败缓存在积木容器里，同一脚本再次启动时不会重发 COMPILE_ERROR，
 * 所以只看事件会漏掉 run 之前就失败的脚本；这里直接读缓存，给出当前所有编译失败。
 */
export const collectCompileErrors = (vm: Any, limit = 50): {count: number; items: DiagnosticRecord[]} => {
    const items: DiagnosticRecord[] = [];
    let count = 0;
    const seen = new Set<object>();
    for (const target of vm.runtime?.targets ?? []) {
        const blocks = target?.blocks;
        const table = blocks?._cache?.compiledScripts;
        if (!table || seen.has(table)) continue;
        seen.add(table);
        for (const [block, entry] of Object.entries(table) as Array<[string, Any]>) {
            if (!entry || entry.success !== false) continue;
            count++;
            if (items.length < limit) {
                const scene = sceneNameOfTarget(vm.runtime, target);
                items.push({kind: 'compile', message: String(entry.value?.message ?? entry.value).slice(0, 1000), frame: null,
                    target: target.getName?.() ?? target.id, ...(scene ? {scene} : {}), block});
            }
        }
    }
    return {count, items};
};

export const resetRunnerDiagnostics = (vm: Any): void => {
    const store = diagnosticStores.get(vm);
    if (store) { store.runtimeErrors.length = 0; store.pageErrors.length = 0; store.said.length = 0; }
};

/** Pure snapshot: never enables/resets the probe or runs/reloads a project. */
export const readLogs = (vm: Any, query: LogQuery = {}, runner: 'background' | 'host-stage' = 'host-stage') => {
    const runtime = vm.runtime;
    const limit = Math.min(200, Math.max(1, Math.round(query.limit ?? 50)));
    const clones = runtime.targets.filter((target: Any) => !target.isOriginal && !target.isStage);
    const selected = clones.filter((target: Any) => !query.sprites || query.sprites.includes(target.getName()));
    const probe = runtime.probe;
    const snapshot = probe?.level > 0 ? probe.snapshot({
        frames: Math.max(0, (probe.frames?.cursor ?? 0) - limit),
        threads: Math.max(0, (probe.threads?.cursor ?? 0) - limit),
        events: Math.max(0, (probe.events?.cursor ?? 0) - limit),
        blocks: probe.blocks?.cursor ?? 0
    }) : null;
    const records = (name: 'frames' | 'threads' | 'events'): number[][] => {
        if (!snapshot) return [];
        const ring = snapshot[name], stride = snapshot.strides[name];
        const data = Array.from(ring.data) as number[];
        const out: number[][] = [];
        for (let i = Math.max(0, data.length - limit * stride); i < data.length; i += stride) out.push(data.slice(i, i + stride));
        return out;
    };
    const frameRows = records('frames');
    const avg = (index: number): number => frameRows.length ?
        Math.round(frameRows.reduce((sum, row) => sum + row[index], 0) / frameRows.length * 100) / 100 : 0;
    const store = diagnosticStores.get(vm);
    return {runner, status: 'loaded', settings: runnerProjectOptions(vm), clones: clones.length,
        cloneStates: selected.slice(0, limit).map((target: Any) => ({id: target.id, sprite: target.getName(),
            ...(sceneNameOfTarget(runtime, target) ? {scene: sceneNameOfTarget(runtime, target)} : {}), ...spriteState(target)})),
        cloneStatesTruncated: selected.length > limit, threads: runtime.threads.filter((thread: Any) => !thread.updateMonitor).length,
        performance: snapshot ? {runner, level: snapshot.level, frames: frameRows.length,
            avgStepMs: avg(2), avgDrawMs: avg(3), worstStepMs: Math.max(0, ...frameRows.map(row => row[2])),
            frameRecords: frameRows, threadRecords: records('threads'), eventRecords: records('events'),
            strides: snapshot.strides, dict: snapshot.dict, targets: snapshot.targets,
            blockOpcodes: snapshot.blockOpcodes, threadInfo: snapshot.threadInfo} : null,
        probeStatus: snapshot ? 'recorded' : 'off',
        compileErrors: collectCompileErrors(vm, limit),
        runtimeErrors: store?.runtimeErrors.slice(-limit) ?? [], pageErrors: store?.pageErrors.slice(-limit) ?? [],
        said: store?.said.slice(-limit) ?? [],
        errorCoverage: {installed: !!store, includes: ['synchronous script exceptions', 'compile errors', 'runtime error events'],
            excludes: ['handled extension promise rejections logged only by VM', 'console-only errors'],
            pageErrors: runner === 'background' ? 'runner iframe errors; not host editor errors or proof of script origin' :
                'host editor page errors; not proof of script origin'}};
};

const MAX_FRAMES = 30 * 120;
const FRAME_LIMIT_MS = 500;
/*
 * 一帧慢不等于卡死。刚装好的作品头几帧要上传大图纹理、栅格化 SVG、编译脚本，一帧几百毫秒很正常
 * （23 MB 位图的作品实测如此），过一会儿就好了。所以按「时间花在哪」分：
 * - 脚本（sequencer.stepThreads）一帧就用掉 SCRIPT_LIMIT_MS 以上：多半是 warp 里没有等待的死循环 → E_RUNAWAY；
 * - 其余（渲染、素材、扩展）慢：记成慢帧照常往下跑；连续 SLOW_STREAK 帧都这么慢才停（E_SLOW_FRAMES），
 *   那已经不是「预热」了。
 */
const SCRIPT_LIMIT_MS = FRAME_LIMIT_MS * 0.8;
const SLOW_STREAK = 20;

/**
 * 找变量本身：「角色名.变量名」取角色私有的；否则先找 scope 的舞台、再找 scope 里的各角色（含跨场景角色）。
 * scope 缺省 = 前台场景。角色名在多个场景里都有、又没指定场景 → E_AMBIGUOUS_SPRITE（但整串恰好是某个全局变量名时不报）。
 */
const locateVariable = (vm: Any, name: string, type: '' | 'list', sceneRef?: string | null, scope?: Scope): Any => {
    const where = scope ?? scopeFor(vm, sceneRef ?? undefined);
    let deferred: unknown = null;
    const dot = name.indexOf('.');
    if (dot > 0) {
        try {
            const hit = lookupSprite(vm, name.slice(0, dot), sceneRef ?? undefined);
            const variable = hit && Object.values(hit.target.variables).find((item: Any) =>
                item.name === name.slice(dot + 1) && item.type === type && !item.isSceneGhost) as Any;
            if (variable) return {owner: hit!.target, record: variable};
        } catch (error) { deferred = error; }
    }
    for (const target of [where.stage, ...where.originals, ...where.shared]) {
        const variable = Object.values(target?.variables ?? {}).find((item: Any) =>
            item.name === name && item.type === type && !item.isSceneGhost) as Any;
        if (variable) return {owner: target, record: variable};
    }
    if (deferred) throw deferred;
    return null;
};

const findVariable = (vm: Any, name: string, type: '' | 'list', sceneRef?: string | null, scope?: Scope):
    {owner: Any; value: unknown} | null => {
    const found = locateVariable(vm, name, type, sceneRef, scope);
    return found ? {owner: found.owner, value: found.record.value} : null;
};

/**
 * 变量值的可序列化形式：基本类型原样；对象（扩展的对象变量、数组）转成普通 JSON 副本，
 * 优先用它自己的 toJSON，深度 / 元素数有上限，循环引用写成 "[circular]"。
 * 原样返回类实例会在跨 iframe / JSON 序列化时变成 null 或空对象。
 */
const PORTABLE_MAX_DEPTH = 8;
const PORTABLE_MAX_ITEMS = 200;
const portableValue = (value: unknown, depth = 0, path: object[] = []): unknown => {
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (value === null || typeof value !== 'object') return typeof value === 'string' ? boundedValue(value) : value;
    if (path.includes(value)) return '[circular]';
    let plain: object = value;
    try {
        if (typeof (value as {toJSON?: unknown}).toJSON === 'function') {
            const converted = (value as {toJSON(): unknown}).toJSON();
            if (converted === null || typeof converted !== 'object') return portableValue(converted, depth, path);
            plain = converted;
        }
    } catch { /* 用对象自己的字段 */ }
    if (depth >= PORTABLE_MAX_DEPTH) return Array.isArray(plain) ? `Array(${plain.length})` : 'Object';
    path.push(plain);
    try {
        if (Array.isArray(plain)) {
            const items = plain.slice(0, PORTABLE_MAX_ITEMS).map(item => portableValue(item, depth + 1, path) ?? null);
            if (plain.length > PORTABLE_MAX_ITEMS) items.push(`…(${plain.length} items)`);
            return items;
        }
        const out: Record<string, unknown> = {};
        const keys = Object.keys(plain);
        for (const key of keys.slice(0, PORTABLE_MAX_ITEMS)) {
            const item = portableValue((plain as Record<string, unknown>)[key], depth + 1, path);
            if (item !== undefined) out[key] = item;
        }
        if (keys.length > PORTABLE_MAX_ITEMS) out['…'] = `${keys.length} keys`;
        return out;
    } finally { path.pop(); }
};

/** 沿「a.b[0].c」走进对象值；走不下去返回 undefined 并说明停在哪一段 */
const walkPath = (root: unknown, path: string): {found: boolean; value?: unknown; stoppedAt?: string} => {
    let current: unknown = root;
    for (const part of path.split(/\.|(?=\[)/).filter(Boolean)) {
        const key = /^\[\d+\]$/.test(part) ? Number(part.slice(1, -1)) : part;
        if (current === null || typeof current !== 'object' || !(key in (current as object))) return {found: false, stoppedAt: part};
        current = (current as Record<string | number, unknown>)[key];
    }
    return {found: true, value: current};
};

const spriteState = (target: Any) => ({x: Math.round(target.x * 100) / 100, y: Math.round(target.y * 100) / 100,
    direction: target.direction, size: Math.round(target.size), visible: target.visible,
    // 一张造型都没有时编号是 0（和「造型编号」积木一致）
    costume: target.getCostumes()[target.currentCostume]?.name,
    costumeNumber: target.getCostumes().length ? target.currentCostume + 1 : 0,
    layer: target.getLayerOrder?.() ?? null,
    // 说话气泡存在角色的自定义状态里（looks 积木的 STATE_KEY）
    ...(target.getCustomState?.('Scratch.looks')?.text ? {saying: target.getCustomState('Scratch.looks').text} : {})});

const LOCALS_MAX_VARIABLES = 50;
const LOCALS_MAX_LIST_ITEMS = 20;
const LOCALS_MAX_CLONES = 20;
const LOCALS_MAX_TEXT = 200;
const LOCALS_MAX_DEPTH = 3;
const LOCALS_MAX_ELEMENTS = 20;
/** 一次 read_state 里所有 locals 加起来的输出预算（序列化后的字符数），超出就停并标 truncated */
export const LOCALS_MAX_BYTES = 200 * 1024;
type LocalsBudget = {used: number; exhausted: boolean};

/**
 * 变量值转成可安全序列化的小摘要：字符串截断；数组/对象最多 3 层深、每层 20 个元素，
 * 超出的给 {type, length, preview}；循环引用、函数等不会让序列化抛错。
 */
const boundedValue = (value: unknown, depth = 0, path: object[] = []): unknown => {
    if (typeof value === 'string') {
        return value.length > LOCALS_MAX_TEXT ? `${value.slice(0, LOCALS_MAX_TEXT)}…(${value.length} chars)` : value;
    }
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value !== 'object') return {type: typeof value};
    if (path.includes(value as object)) return {type: 'circular'};
    const isArray = Array.isArray(value);
    let length = 0;
    try { length = isArray ? (value as unknown[]).length : Object.keys(value as object).length; } catch { return {type: 'object'}; }
    const type = isArray ? 'array' : 'object';
    if (depth >= LOCALS_MAX_DEPTH) return {type, length, preview: isArray ? `Array(${length})` : `Object(${length} keys)`};
    path.push(value as object);
    try {
        if (isArray) {
            return {type, length, preview: (value as unknown[]).slice(0, LOCALS_MAX_ELEMENTS).map(item => boundedValue(item, depth + 1, path))};
        }
        const preview: Record<string, unknown> = {};
        for (const key of Object.keys(value as object).slice(0, LOCALS_MAX_ELEMENTS)) {
            let item: unknown;
            try { item = (value as Record<string, unknown>)[key]; } catch { item = {type: 'unreadable'}; }
            preview[key] = boundedValue(item, depth + 1, path);
        }
        return {type, length, preview};
    } finally {
        path.pop();
    }
};

const sizeOf = (value: unknown): number => {
    try { return JSON.stringify(value)?.length ?? 0; } catch { return 64; }
};

/** 一个角色（本体或克隆体）的局部变量：数量、列表长度、文本长度、嵌套深度都有上限；传 budget 则跨角色共享总量上限。 */
export const localsOf = (target: Any, budget: LocalsBudget = {used: 0, exhausted: false}): {variables: Record<string, unknown>;
    lists: Record<string, {length: number; first: unknown[]}>; truncated?: boolean} => {
    const variables: Record<string, unknown> = {};
    const lists: Record<string, {length: number; first: unknown[]}> = {};
    let count = 0;
    let truncated = false;
    for (const item of Object.values(target?.variables ?? {}) as Any[]) {
        if (item.type !== '' && item.type !== 'list') continue;
        if (count >= LOCALS_MAX_VARIABLES || budget.exhausted) { truncated = true; break; }
        count++;
        let entry: unknown;
        if (item.type === 'list') {
            const value: unknown[] = Array.isArray(item.value) ? item.value : [];
            entry = {length: value.length, first: value.slice(0, LOCALS_MAX_LIST_ITEMS).map(element => boundedValue(element))};
        } else entry = boundedValue(item.value);
        const size = sizeOf(entry) + String(item.name).length;
        if (budget.used + size > LOCALS_MAX_BYTES) { budget.exhausted = true; truncated = true; break; }
        budget.used += size;
        if (item.type === 'list') lists[item.name] = entry as {length: number; first: unknown[]};
        else variables[item.name] = entry;
    }
    return {variables, lists, ...(truncated ? {truncated} : {})};
};

export const readState = (vm: Any, query: StateQuery = {}): Record<string, unknown> => {
    const out: Record<string, unknown> = {frame: vm.runtime.frameCounter ?? null,
        timer: Math.round((vm.runtime.ioDevices?.clock?.projectTimer?.() ?? 0) * 100) / 100,
        threads: vm.runtime.threads.filter((thread: Any) => !thread.updateMonitor).length};
    /*
     * 读哪个场景：不写 = 前台场景；写了就读那个（休眠、后台的都行；已卸载的 E_SCENE_UNLOADED）。
     * 多场景作品（或明确指定了场景）时回报 scene，旧的单场景作品输出形状不变。
     */
    const scope = scopeFor(vm, query.scene);
    const supported = scenesSupported(vm) && !!scope.scene;
    if (supported && (query.scene !== undefined || hasMultipleScenes(vm))) {
        out.scene = {id: scope.scene!.id, name: scope.scene!.name, state: scope.scene!.state, foreground: scope.scene!.foreground};
    }
    if (query.scenes) out.scenes = sceneTable(vm);
    // 什么都没指定：全部全局变量 + 每个角色的本体状态
    const everything = !query.variables && !query.lists && !query.sprites;
    const variables: Record<string, unknown> = {};
    const names = query.variables ?? (everything ? Object.values(scope.stage?.variables ?? {})
        .filter((item: Any) => item.type === '' && !item.isSceneGhost).map((item: Any) => item.name) : []);
    for (const name of names) variables[name] = portableValue(findVariable(vm, name, '', query.scene, scope)?.value) ?? null;
    if (names.length) out.variables = variables;
    const lists: Record<string, unknown> = {};
    const listNames = query.lists ?? (everything ? Object.values(scope.stage?.variables ?? {})
        .filter((item: Any) => item.type === 'list' && !item.isSceneGhost).map((item: Any) => item.name) : []);
    for (const name of listNames) lists[name] = findVariable(vm, name, 'list', query.scene, scope)?.value ?? null;
    if (listNames.length) out.lists = lists;
    const sprites: Record<string, unknown> = {};
    const localsBudget: LocalsBudget = {used: 0, exhausted: false};
    // 列全部角色时直接用 scope 里的（同名角色在别的场景也有也不算歧义）；按名字点名的才走查找
    const targets: Array<[string, Any, SceneInfo | null, boolean] | [string, null]> = [];
    if (query.sprites) {
        for (const name of query.sprites) {
            const hit = lookupSprite(vm, name, query.scene);
            targets.push(hit ? [name, hit.target, hit.scene, hit.shared] : [name, null]);
        }
    } else if (everything) {
        for (const original of scope.originals) targets.push([original.getName(), original, scope.scene, false]);
    }
    for (const entry of targets) {
        const [name, original] = entry;
        if (!original) { sprites[name] = null; continue; }
        const [, , owner, shared] = entry as [string, Any, SceneInfo | null, boolean];
        const clones = clonesOf(vm, original);
        const engineState = query.engine ? engineStateOf(vm.runtime, original) : undefined;
        sprites[name] = {...spriteState(original), clones: clones.length, ...(engineState ? {engine: engineState} : {}),
            ...(owner && hasMultipleScenes(vm) ? {scene: owner.name} : {}), ...(shared ? {shared: true} : {}),
            ...(clones.length && clones.length <= 20 ? {cloneStates: clones.map(spriteState)} : {}),
            ...(query.locals ? {locals: localsOf(original, localsBudget),
                ...(clones.length ? {cloneLocals: clones.slice(0, LOCALS_MAX_CLONES).map((clone: Any) => ({id: clone.id, ...localsOf(clone, localsBudget)})),
                    ...(clones.length > LOCALS_MAX_CLONES ? {cloneLocalsTruncated: clones.length - LOCALS_MAX_CLONES} : {})} : {})} : {})};
    }
    if (targets.length) out.sprites = sprites;
    // 跨场景角色（全局单例）不属于任何单个场景：单列，不混进 sprites
    const sharedAll = sharedTargets(vm);
    if (sharedAll.length && (everything || query.scenes)) {
        out.sharedSprites = Object.fromEntries(sharedAll.map((target: Any) => [target.getName(), spriteState(target)]));
    }
    if (localsBudget.exhausted) out.localsTruncated = true;
    if (query.engine) {
        const warnings = engineWarnings(vm.runtime);
        if (warnings.length) out.engineWarnings = warnings;
    }
    return out;
};

/**
 * 断言：「分数 >= 3」「主角.x > 0」「主角.clones == 0」「敌人.visible == false」。
 * 多场景：名字前加场景限定 `第二关:主角.x > 0`、`"第二 关":分数 == 1`（场景 = id / 名字 / id 前 6 位）；
 * 查不到场景、场景已卸载、同名角色歧义时 pass:false 并带 error 与错误码 code。
 */
export const evaluateAssertion = (vm: Any, expression: string): {expression: string; pass: boolean; actual: unknown;
    error?: string; code?: string} => {
    const match = assertionParts(expression);
    if (!match) return {expression, pass: false, actual: null, error: 'Use: [Scene:]<name> <op> <value>, op is == != > < >= <= contains'};
    const [, leftRaw, op, rightRaw] = match;
    let expected: unknown = rightRaw;
    if (/^".*"$|^'.*'$/.test(rightRaw)) expected = rightRaw.slice(1, -1);
    else if (rightRaw === 'true' || rightRaw === 'false') expected = rightRaw === 'true';
    else if (rightRaw !== '' && !Number.isNaN(Number(rightRaw))) expected = Number(rightRaw);
    let actual: unknown;
    const spriteProps = ['x', 'y', 'direction', 'size', 'visible', 'costume', 'costumeNumber', 'clones', 'saying', 'layer'];
    try {
        // 「场景:名字」：场景对得上才算限定；对不上就整串当旧写法的名字（名字里本来就有冒号的变量）
        const {scene, name: left, unmatched} = qualify(vm, leftRaw, null, splitSceneQualifier);
        const where = (scene ? ` in scene ${JSON.stringify(scene)}` : '') +
            (unmatched ? ` (${JSON.stringify(unmatched)} before the colon is not a scene; a scene id prefix must be quoted: "<id6>":name)` : '');
        const dot = left.lastIndexOf('.');
        if (dot > 0 && spriteProps.includes(left.slice(dot + 1))) {
            const name = left.slice(0, dot);
            const hit = lookupSprite(vm, name, scene);
            if (hit) {
                const clones = clonesOf(vm, hit.target);
                actual = ({...spriteState(hit.target), clones: clones.length} as Record<string, unknown>)[left.slice(dot + 1)];
            }
        }
        if (actual === undefined && !(dot > 0 && spriteProps.includes(left.slice(dot + 1)) && lookupSprite(vm, left.slice(0, dot), scene))) {
            const scope = scopeFor(vm, scene);
            const read = (name: string) => findVariable(vm, name, '', scene, scope) ?? findVariable(vm, name, 'list', scene, scope);
            const variable = read(left);
            if (variable) actual = variable.value;
            else {
                // 对象变量：「前向量.x」「路线[0].y」。从右往左找最长的变量名，剩下的当路径走进它的值
                let walked: ReturnType<typeof walkPath> | null = null;
                for (let cut = left.length - 1; cut > 0 && !walked?.found; cut--) {
                    if (left[cut] !== '.' && left[cut] !== '[') continue;
                    const base = read(left.slice(0, cut));
                    if (!base) continue;
                    const path = left.slice(left[cut] === '.' ? cut + 1 : cut);
                    const value = base.value !== null && typeof base.value === 'object' ? portableValue(base.value) : base.value;
                    walked = walkPath(value, path);
                    if (!walked.found) return {expression, pass: false, actual: null,
                        error: `${left.slice(0, cut)} has no ${walked.stoppedAt}${where}`};
                }
                if (!walked?.found) {
                    const name = dot > 0 && spriteProps.includes(left.slice(dot + 1)) ? left.slice(0, dot) : null;
                    return {expression, pass: false, actual: null, error: name ?
                        `No sprite named ${name}${where}` : `No variable or list named ${left}${where}`};
                }
                actual = walked.value;
            }
        }
    } catch (error) {
        const code = (error as {code?: unknown})?.code;
        if (typeof code !== 'string') throw error;
        return {expression, pass: false, actual: null, error: (error as Error).message, code};
    }
    const numeric = typeof expected === 'number' && actual !== '' && !Number.isNaN(Number(actual));
    const a = numeric ? Number(actual) : actual;
    let pass: boolean;
    switch (op) {
    case '==': pass = numeric ? a === expected : String(a).toLowerCase() === String(expected).toLowerCase(); break;
    case '!=': pass = numeric ? a !== expected : String(a).toLowerCase() !== String(expected).toLowerCase(); break;
    case '>': pass = Number(a) > Number(expected); break;
    case '<': pass = Number(a) < Number(expected); break;
    case '>=': pass = Number(a) >= Number(expected); break;
    case '<=': pass = Number(a) <= Number(expected); break;
    default: pass = Array.isArray(actual) ? actual.map(String).includes(String(expected)) :
        String(actual).includes(String(expected));
    }
    return {expression, pass, actual};
};

/** 找变量本身（要改值，不只是读）：「角色名.变量名」取角色私有的，否则先舞台后各角色 */
const variableRecord = (vm: Any, name: string, type: '' | 'list', sceneRef?: string | null): Any =>
    locateVariable(vm, name, type, sceneRef)?.record ?? null;

/** setup 里的名字：`场景:名字` 优先，否则用这一步的 scene（都没有 = 前台场景） */
const setupName = (vm: Any, key: string, step: SetupStep): {scene: string | null; name: string; unmatched: string | null} =>
    qualify(vm, key, step.scene ?? null, splitSceneQualifier);

/**
 * 摆好一步 setup。名字对不上的一律报错（E_SETUP），不悄悄跳过：摆错了状态跑出来的结果没有意义。
 * 改的是后台舞台（或编辑器舞台）上运行中的值，不写进作品文件。
 */
export const applySetup = (vm: Any, step: SetupStep): string[] => {
    const done: string[] = [];
    const fail = (message: string): never => { throw new FileError('E_SETUP', message, undefined, {step}); };
    for (const [key, value] of Object.entries(step.variables ?? {})) {
        const {scene, name} = setupName(vm, key, step);
        const record = variableRecord(vm, name, '', scene);
        if (!record) fail(`No variable named ${name}${scene ? ` in scene ${JSON.stringify(scene)}` : ''}`);
        // 对象 / 数组按 JSON 值写入（深拷贝）；扩展自己的对象类型要由作品里的积木创建，这里写的是普通 JSON
        record.value = value !== null && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
        done.push(`variable ${key}`);
    }
    for (const [key, value] of Object.entries(step.lists ?? {})) {
        const {scene, name} = setupName(vm, key, step);
        const record = variableRecord(vm, name, 'list', scene);
        if (!record) fail(`No list named ${name}${scene ? ` in scene ${JSON.stringify(scene)}` : ''}`);
        if (!Array.isArray(value)) fail(`List ${name} takes an array`);
        record.value = value.map(item => (item !== null && typeof item === 'object' ? JSON.stringify(item) : item));
        record._monitorUpToDate = false;
        done.push(`list ${key}`);
    }
    for (const [key, props] of Object.entries(step.sprites ?? {})) {
        const {scene, name} = setupName(vm, key, step);
        const target = lookupSprite(vm, name, scene)?.target;
        if (!target) fail(`No sprite named ${name}${scene ? ` in scene ${JSON.stringify(scene)}` : ''}`);
        const number = (key: string, value: unknown): number => {
            const n = Number(value);
            if (!Number.isFinite(n)) fail(`${name}.${key} must be a number`);
            return n;
        };
        if (props.x !== undefined || props.y !== undefined) {
            target.setXY(props.x === undefined ? target.x : number('x', props.x),
                props.y === undefined ? target.y : number('y', props.y), true);
        }
        if (props.direction !== undefined) target.setDirection(number('direction', props.direction));
        if (props.size !== undefined) target.setSize(number('size', props.size));
        if (props.visible !== undefined) target.setVisible(!!props.visible);
        if (props.costume !== undefined) {
            const costumes = target.getCostumes();
            const index = typeof props.costume === 'number' ? Math.round(props.costume) - 1 :
                costumes.findIndex((costume: Any) => costume.name === props.costume);
            if (index < 0 || index >= costumes.length) fail(`${name} has no costume ${String(props.costume)}`);
            target.setCostume(index);
        }
        done.push(`sprite ${key}`);
    }
    const messages = step.broadcast === undefined ? [] : Array.isArray(step.broadcast) ? step.broadcast : [step.broadcast];
    for (const key of messages) {
        const {scene, name: message} = setupName(vm, key, step);
        const scope = scopeFor(vm, scene);
        const known = Object.values(scope.stage?.variables ?? {}).some((item: Any) =>
            item.type === 'broadcast_msg' && item.name === message);
        if (!known) fail(`No broadcast named ${message}${scene ? ` in scene ${JSON.stringify(scene)}` : ''}`);
        if (scene && scope.scene) {
            // 只发给这个场景：它没在跑（休眠）就没有人会收到，别悄悄排队
            if (scope.scene.state !== 'live') fail(`Scene ${JSON.stringify(scope.scene.name)} is not running; start it ` +
                '(run background, scene_runtime start) before broadcasting to it');
            vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: message}, null, null, scope.scene.id);
        } else vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: message});
        done.push(`broadcast ${key}`);
    }
    return done;
};

/*
 * 按键名 → 浏览器 KeyboardEvent.key（VM 键盘设备收的就是它）。认三种写法：
 * Scratch 积木里的名字（「up arrow」「page down」）、浏览器的名字（ArrowUp、PageDown）、短写（up、left）。
 * 单个字符（a、1、+）原样送。别的一律在开跑前报错：VM 对不认识的键名什么都不做，写错了只会看到角色不动。
 */
const KEY_NAMES: Record<string, string> = {
    'space': ' ', 'left arrow': 'ArrowLeft', 'right arrow': 'ArrowRight', 'up arrow': 'ArrowUp',
    'down arrow': 'ArrowDown', 'left': 'ArrowLeft', 'right': 'ArrowRight', 'up': 'ArrowUp', 'down': 'ArrowDown',
    'enter': 'Enter', 'backspace': 'Backspace', 'delete': 'Delete', 'shift': 'Shift', 'caps lock': 'CapsLock',
    'scroll lock': 'ScrollLock', 'control': 'Control', 'escape': 'Escape', 'insert': 'Insert', 'home': 'Home',
    'end': 'End', 'page up': 'PageUp', 'page down': 'PageDown'
};
const DOM_KEYS = new Set(Object.values(KEY_NAMES));

export const resolveKey = (key: string): string | null => {
    if (typeof key !== 'string' || !key) return null;
    if ([...key].length === 1) return key;
    if (DOM_KEYS.has(key)) return key;
    const normal = key.trim().toLowerCase().replace(/[\s_-]+/g, ' ')
        .replace(/^(left|right|up|down)arrow$/, '$1 arrow').replace(/^arrow ?(left|right|up|down)$/, '$1 arrow')
        .replace(/^(page|caps|scroll) ?(up|down|lock)$/, '$1 $2');
    return KEY_NAMES[normal] ?? null;
};

const postKey = (vm: Any, key: string, isDown: boolean): void => {
    vm.postIOData('keyboard', {key: resolveKey(key) ?? key, isDown});
};

const postMouse = (vm: Any, mouse: NonNullable<InputEvent['mouse']>): void => {
    // 舞台坐标 → 画布坐标（VM 的鼠标设备按画布尺寸换算）
    const width = vm.runtime.stageWidth ?? 480;
    const height = vm.runtime.stageHeight ?? 360;
    vm.postIOData('mouse', {x: mouse.x + width / 2, y: height / 2 - mouse.y, canvasWidth: width, canvasHeight: height,
        ...(mouse.down === undefined ? {} : {isDown: mouse.down})});
};

let running = false;

export const runProject = async (vm: Any, options: RunOptions = {}, assertCurrent: () => void = () => {},
    sameProject?: () => boolean, hostStage = false): Promise<Record<string, unknown>> => {
    assertCurrent();
    if (running) throw new FileError('E_BUSY', 'Another run is in progress');
    const frames = Math.min(Math.max(Math.round(options.frames ?? 60), 1), MAX_FRAMES);
    const badFrames = (options.inputs ?? []).filter(event => !Number.isInteger(event.frame) || event.frame < 0 || event.frame >= frames);
    if (badFrames.length) throw new FileError('E_INPUT', 'Input frame must be within this run (0 <= frame < frames)', undefined,
        {frames, invalidFrames: badFrames.map(event => event.frame), guideTopic: 'testing'});
    // 按键名先全部核对一遍：写错的在开跑前报，而不是悄悄没效果
    const badKeys = [...new Set((options.inputs ?? []).filter(event => event.key !== undefined && !resolveKey(event.key))
        .map(event => String(event.key)))];
    if (badKeys.length) {
        throw new FileError('E_KEY', `Unknown key name: ${badKeys.join(', ')}. Use a single character, a Scratch name ` +
            '("space", "up arrow", "page down") or a browser name ("ArrowUp", "Enter")', undefined,
        {unknown: badKeys, examples: ['space', 'up arrow', 'left arrow', 'enter', 'a', '1', 'ArrowUp']});
    }
    /*
     * 同一帧里对同一个键既按下又松开（down: true 和 down: false 的 frame 相同）：这一帧跑之前键已经松开，
     * 「按下 xx 键」和「xx 键是否按下」都看不到它。报出来，别让人以为按过了。
     */
    const sameFrame = new Map<string, Set<boolean>>();
    for (const event of options.inputs ?? []) {
        const down = event.mouse?.down ?? event.down;
        if (down === undefined || (event.key === undefined && !event.mouse)) continue;
        const slot = `${event.frame}:${event.mouse ? 'mouse' : resolveKey(event.key!)}`;
        sameFrame.set(slot, (sameFrame.get(slot) ?? new Set()).add(down));
    }
    // setup 里的名字开跑前先核对（名字写错就别跑了）；值的校验在摆的时候
    /*
     * 场景：起始场景和后台场景先解析好（写错的、歧义的开跑前就报）。setup 里没写场景的名字默认落在起始场景
     * （还没切过去时用它代替前台场景核对）；指向「还没装载、但这次 run 会装起来」的场景的名字，开跑前核对不了，留到摆的时候。
     */
    const sceneApi = scenesSupported(vm) && sceneInfos(vm).length > 0;
    if ((options.scene !== undefined || options.background?.length) && !sceneApi) {
        throw new FileError('E_UNKNOWN_SCENE', 'This runner has no scene support, so scene/background cannot be used');
    }
    // scene / background 会把用户眼前的编辑器舞台切到别的场景、装载场景：和 scene_runtime 一样，host-stage 上必须明说
    if (hostStage && (options.scene !== undefined || options.background?.length)) requireHostStageConfirmation(options.confirmHostStage);
    const startInfo: SceneInfo | null = options.scene !== undefined ? resolveScene(vm, options.scene) : null;
    const backgroundInfos: SceneInfo[] = [];
    for (const ref of options.background ?? []) {
        const info = resolveScene(vm, ref);
        if (!backgroundInfos.some(item => item.id === info.id) && info.id !== startInfo?.id) backgroundInfos.push(info);
    }
    const planned = new Set([startInfo?.id, ...backgroundInfos.map(info => info.id)]);
    const tolerateUnloaded = <T>(read: () => T, fallback: T): T => {
        try { return read(); } catch (error) {
            const issue = error as {code?: string; details?: {scene?: {id?: string}}};
            if ((issue.code === 'E_SCENE_UNLOADED' || issue.code === 'E_SCENE_LOADING') && planned.has(issue.details?.scene?.id)) return fallback;
            throw error;
        }
    };
    for (const step of options.setup ?? []) {
        const at = (key: string): {scene: string | null; name: string} => qualify(vm, key, step.scene ?? options.scene ?? null, splitSceneQualifier);
        const hasVariable = (key: string, type: '' | 'list'): boolean => {
            const {scene, name} = at(key);
            return tolerateUnloaded(() => !!variableRecord(vm, name, type, scene), true);
        };
        const missing = [
            ...Object.keys(step.variables ?? {}).filter(key => !hasVariable(key, '')).map(name => `variable ${name}`),
            ...Object.keys(step.lists ?? {}).filter(key => !hasVariable(key, 'list')).map(name => `list ${name}`),
            ...Object.keys(step.sprites ?? {}).filter(key => {
                const {scene, name} = at(key);
                return !tolerateUnloaded(() => lookupSprite(vm, name, scene), {target: null, scene: null, shared: false});
            }).map(name => `sprite ${name}`)
        ];
        if (missing.length) throw new FileError('E_SETUP', `setup refers to what does not exist: ${missing.join(', ')}`, undefined, {missing});
        if (step.frame !== undefined && (!Number.isInteger(step.frame) || step.frame < 0)) {
            throw new FileError('E_SETUP', 'setup frame must be a whole number from 0');
        }
    }
    const cancelled = [...sameFrame].filter(([, downs]) => downs.size === 2).map(([slot]) => slot);
    if (cancelled.length) {
        throw new FileError(cancelled.some(slot => slot.endsWith(':mouse')) ? 'E_INPUT' : 'E_KEY',
            `Input pressed and released in the same frame (${cancelled.join(', ')}); the project never sees it. ` +
            'Release it on a later frame. Keys may omit "down" to tap for one frame; mouse must press/release explicitly',
            undefined, {sameFrame: cancelled, guideTopic: 'testing'});
    }
    const runtime = vm.runtime;
    const wasPaused = !!runtime._paused;
    const loopWasRunning = !!runtime.frameLoop?.running;
    /*
     * 引擎扩展（物理、粒子）按真实时间算帧长；单步推进时，两帧之间隔多久取决于模型、网络，
     * 物理一帧就可能走好几百毫秒。把它们的时钟换成「每帧一个标称帧长」，结果才可复现。
     * 控制器的 now 按扩展 id 登记（virtualClock.ts）；全局 Date.now / performance.now 只在每帧 `_step` 的同步段里
     * 平移（差值仍是真实的，探针量的耗时和排程器的时间预算不受影响），出来就还原。
     */
    const frameMs = runtime._nominalStepSeconds?.() * 1000 || runtime.currentStepTime || 1000 / 30;
    const yieldTask = createTaskYield();
    let lastMouse: NonNullable<InputEvent['mouse']> | undefined;
    // 运行器自己的计时只用缓存的原函数：下面对 Date.now / performance.now 的平移看不到它们
    const realNow = realPerfNow;
    const perfStart = realNow();
    const dateStart = realDateNow();
    let virtual = perfStart;
    // 默认：后台 run 平移墙钟、host-stage 不平移（宿主 _step 会同步触发 UI / 自动保存 / 协作 / undo 的时间戳）；realClock 显式给了就听它的
    const shiftWall = options.realClock === undefined ? !hostStage : !options.realClock;
    const wallTrack = {lastPerf: perfStart};
    let wallShiftMaxMs = 0;
    const {clocks, virtualized, loadedUnregistered} = findVirtualClocks(vm);
    running = true;
    // 量脚本花了多少：包一层 stepThreads（跑完换回原样）
    const sequencer = runtime.sequencer;
    const stepThreads = sequencer?.stepThreads;
    let scriptMs = 0;
    if (sequencer && typeof stepThreads === 'function') {
        sequencer.stepThreads = function (this: Any, ...args: unknown[]) {
            const at = realNow();
            try { return stepThreads.apply(this, args); } finally { scriptMs += realNow() - at; }
        };
    }
    let slowOther = 0;
    let slowStreak = 0;
    let worstOtherMs = 0;
    const diagnostics = installRunnerDiagnostics(vm);
    const errorsBeforeRun = new Set(diagnostics.runtimeErrors);
    const pageErrors: string[] = [];
    const onError = (event: Any) => pageErrors.push(String(event?.message ?? event));
    const logs: string[] = [];
    const onSay = (target: Any, type: string, text: string) => {
        if (text && logs.length < 200) logs.push(`${target.getName?.() ?? '?'} ${type}: ${text}`);
    };
    runtime.on?.('SAY', onSay);
    window.addEventListener('error', onError);
    const samples: Array<Record<string, unknown>> = [];
    const pressed = new Set<string>();
    if (!heldKeys.has(vm)) heldKeys.set(vm, new Set());
    const held = heldKeys.get(vm)!;
    const runStartedAt = realDateNow();
    const releases: Array<{frame: number; key: string}> = [];
    let slowFrames = 0;
    let worstMs = 0;
    let executed = 0;
    let untilResults: ReturnType<typeof evaluateAssertion>[] = [];
    let conditionMet = false;
    let skinWaitRemainingMs = 1000;
    let skinsReady = true;
    const t0 = realNow();
    try {
        runtime.frameLoop?.stop?.();
        runtime.beginStepClock?.(frameMs);
        // 走调试工作台的会话（不直接碰 runtime.probe）：会话自己记着读到哪了，只清探针会让它越界
        if (options.probe && runtime.probe) {
            if (hostStage) {
                const {session} = await import('@/debug/session');
                assertCurrent();
                session.setLevel(options.probe);
                session.reset();
            } else {
                runtime.probe.setLevel(options.probe);
                runtime.probe.reset();
            }
        }
        assertCurrent();
        if (wasPaused) runtime.setPaused?.(false);
        runtime.frameLoop?.stop?.();
        /*
         * 起点：
         * - 不写 scene、点绿旗：老行为，greenFlag() 回到入口场景。
         * - 写了 scene：先把它换成前台（startScene 非后台、不发 hat；原来的前台场景收回休眠），再点绿旗
         *   greenFlag({fromEntry:false}) —— 留在这个场景，「当绿旗被点击」与「当场景开始」各触发一次，不会重复也不会漏。
         * - greenFlag:false：不点旗，也不发任何 hat。不写 scene = 保持载入时的前台场景（保存作品时编辑器所在的场景）。
         * 后台场景要等绿旗之后再起（绿旗会把后台场景全部停掉），它们只收到自己的「当场景开始」，没有绿旗。
         */
        if (startInfo) {
            await ensureSceneLoaded(vm, startInfo);
            assertCurrent();
            if (!foregroundScene(vm)?.id || foregroundScene(vm)!.id !== startInfo.id) {
                const previousId = foregroundScene(vm)?.id;
                vm.startScene(startInfo.id, {background: false, fireHats: false});
                if (previousId && previousId !== startInfo.id) vm.stopScene(previousId);
            }
        }
        if (options.greenFlag !== false) {
            if (startInfo) vm.greenFlag({fromEntry: false}); else vm.greenFlag();
        }
        const startMode = !sceneApi ? null : options.greenFlag === false ? (startInfo ? 'scene-without-flag' : 'saved-foreground') :
            startInfo ? 'scene' : 'entry';
        const backgroundStarted: Array<{id: string; name: string}> = [];
        for (const info of backgroundInfos) {
            await ensureSceneLoaded(vm, info);
            assertCurrent();
            if (foregroundScene(vm)?.id === info.id) continue;
            vm.startScene(info.id);
            backgroundStarted.push({id: info.id, name: info.name});
        }
        const startedScene = sceneBrief(foregroundScene(vm));
        const inputs = [...(options.inputs ?? [])].sort((a, b) => a.frame - b.frame);
        let next = 0;
        const startFrame = runtime.frameCounter ?? 0;
        /*
         * 绿旗那一下只是启动线程，「当绿旗被点击」里的初始化要在第一帧才跑。setup 不写 frame 的话摆在第一帧
         * 跑完之后（初始化已经做完、盖在它上面），所以先单独走一帧；写了 frame 的就在那一帧之前摆。
         */
        const setup = options.setup ?? [];
        const setupAt = (frame: number): Array<SetupStep> => setup.filter(step => (step.frame ?? -1) === frame);
        const applied: string[] = [];
        for (let frame = 0; frame < frames; frame++) {
            assertCurrent();
            for (const step of setupAt(frame)) applied.push(...applySetup(vm, step));
            for (const release of releases.filter(item => item.frame === frame)) postKey(vm, release.key, false);
            while (next < inputs.length && inputs[next].frame <= frame) {
                const event = inputs[next++];
                if (event.key) {
                    const key = resolveKey(event.key)!;
                    if (event.down === undefined) {
                        postKey(vm, key, true);
                        releases.push({frame: frame + 1, key});
                    } else {
                        postKey(vm, key, event.down);
                        if (event.down && event.hold) { held.add(key); pressed.delete(key); }
                        else if (event.down) pressed.add(key);
                        else { pressed.delete(key); held.delete(key); }
                    }
                }
                if (event.mouse) {
                    lastMouse = {...lastMouse, ...event.mouse};
                    postMouse(vm, event.mouse);
                }
            }
            const began = realNow();
            // 单调：上一帧步内读到的最晚时刻可能超过 base+frameMs（慢帧），下一帧不能比它早
            virtual = Math.max(virtual + frameMs, wallTrack.lastPerf);
            const fixed = virtual;
            for (const clock of clocks) clock.controller.now = () => fixed;
            scriptMs = 0;
            runtime.advanceStepClock?.();
            // 只在这一步的同步段里平移墙钟（出来就还原，异常也一样）；await 让出主线程时没有任何全局被改
            if (!shiftWall) {
                runtime._step();
            } else {
                // VM 自己按墙钟记的几个读数不能被虚拟时间污染：步前存下，步后换回真实基准
                const own = {ema: runtime._frameIntervalEma, fps: runtime.measuredFramerate, stepTime: runtime.currentStepTime};
                try {
                    withVirtualWallClock({perf: fixed, date: dateStart + (fixed - perfStart)}, () => runtime._step(), wallTrack);
                } finally {
                    if (runtime.interpolationEnabled && '_lastStepTime' in runtime) runtime._lastStepTime = realDateNow();
                    if ('_lastFrameAt' in runtime) {
                        runtime._lastFrameAt = realNow();
                        runtime._frameIntervalEma = own.ema;
                        runtime.measuredFramerate = own.fps;
                        runtime.currentStepTime = own.stepTime;
                    }
                }
                wallShiftMaxMs = Math.max(wallShiftMaxMs, wallTrack.lastPerf - realNow());
            }
            executed++;
            const took = realNow() - began;
            worstMs = Math.max(worstMs, took);
            if (took > 50) slowFrames++;
            if (took > FRAME_LIMIT_MS) {
                if (scriptMs >= SCRIPT_LIMIT_MS) {
                    throw new FileError('E_RUNAWAY', `Frame ${frame} spent ${Math.round(scriptMs)} ms running scripts; ` +
                        'a script is probably stuck in a loop without a wait (often a "run without screen refresh" block)',
                    undefined, {frame, frameMs: Math.round(took), scriptMs: Math.round(scriptMs)});
                }
                // 不是脚本：渲染、素材、扩展在忙（刚装好的作品头几帧常见），照常往下跑
                slowOther++;
                slowStreak++;
                worstOtherMs = Math.max(worstOtherMs, took - scriptMs);
                if (slowStreak >= SLOW_STREAK) {
                    throw new FileError('E_SLOW_FRAMES', `${slowStreak} frames in a row took over ${FRAME_LIMIT_MS} ms outside scripts ` +
                        '(rendering, assets or extensions); the project is too heavy to step here', undefined,
                    {frame, frameMs: Math.round(took), scriptMs: Math.round(scriptMs)});
                }
            } else {
                slowStreak = 0;
            }
            // 不写 frame 的 setup：第一帧（绿旗初始化）跑完之后摆
            if (frame === 0) for (const step of setupAt(-1)) applied.push(...applySetup(vm, step));
            if (options.sampleEvery && frame % options.sampleEvery === 0) {
                // readState 自己也有个 frame（VM 的帧号，可能没有）：这里记的是这次运行的第几帧，放后面盖住它
                samples.push({...readState(vm, options.read ?? {}), frame});
            }
            if (options.until?.length) {
                untilResults = options.until.map(expression => evaluateAssertion(vm, expression));
                if (untilResults.every(result => result.pass)) { conditionMet = true; break; }
            }
            // 让出主线程：编辑器照常响应，也给渲染器、扩展的异步回调机会
            if (runtime.renderer && hasPendingSkins(vm, runtime.renderer) && skinWaitRemainingMs > 0) {
                const at = realNow();
                skinsReady = await waitForSkins(vm, runtime.renderer, skinWaitRemainingMs);
                skinWaitRemainingMs = skinsReady ? Math.max(0, skinWaitRemainingMs - (realNow() - at)) : 0;
            }
            await yieldTask.next();
        }
        assertCurrent();
        for (const key of pressed) postKey(vm, key, false);
        for (const release of releases) postKey(vm, release.key, false);
        runtime.renderer?.draw?.();
        skinsReady = !runtime.renderer || !hasPendingSkins(vm, runtime.renderer);
        const compileFailures = collectCompileErrors(vm);
        const result: Record<string, unknown> = {frames: executed, skinsReady,
            ...(!skinsReady ? {warnings: ['Some skins did not become ready; visual/collision assertions may be incomplete']} : {}),
            settings: runnerProjectOptions(vm),
            time: {mode: 'simulated', frameMs, fps: Math.round(1000 / frameMs * 1000000) / 1000000, simulatedMs: executed * frameMs,
                simulatedSeconds: executed * frameMs / 1000, deltaTimeUnit: 'seconds',
                framerateMode: runtime.frameLoop?.framerate === 0 ? 'display-refresh (stepped at nominal 60 fps)' : 'fixed',
                wallClock: shiftWall ? 'virtualized-during-step' : 'real',
                ...(shiftWall ? {wallClockShiftMaxMs: Math.round(wallShiftMaxMs)} : {}),
                virtualizedExtensions: virtualized,
                // 点名：登记过控制器时钟的扩展（逐个列出），以及全局 Date.now / performance.now（除非 realClock）
                covers: ['timer', 'wait', 'glide', 'deltaTime', ...virtualized.map(id => `extension:${id}`),
                    ...(shiftWall ? ['Date.now()', 'performance.now()'] : [])],
                // 已加载但没登记的扩展：不关 realClock 时它们读 Date.now / performance.now 被覆盖，否则按真实时间
                ...(loadedUnregistered.length ? {unregisteredExtensions: loadedUnregistered} : {}),
                excludes: ['audio playback', 'network', 'new Date() / requestAnimationFrame timestamps',
                    'random number determinism',
                    ...(shiftWall ? ['timestamps stored during a step run ahead of the real clock (see wallClockShiftMaxMs)'] :
                        [hostStage && options.realClock === undefined ?
                            'third-party wall clocks (host-stage keeps the real clock; pass realClock:false to shift it)' :
                            'third-party wall clocks (realClock: true)',
                        ...loadedUnregistered.map(id => `extension:${id} (reads the real clock)`)])]}, framesStepped: (runtime.frameCounter ?? (startFrame + executed)) - startFrame,
            ...(options.until?.length ? {conditionMet, stopReason: conditionMet ? 'condition' : 'frame_limit', untilResults} : {}),
            ms: Math.round(realNow() - t0), worstFrameMs: Math.round(worstMs), slowFrames,
            // 超过 500 ms 却不是脚本造成的帧（渲染 / 素材 / 扩展），刚装好的作品头几帧常见，不影响结果
            ...(slowOther ? {slowNonScriptFrames: slowOther, worstNonScriptMs: Math.round(worstOtherMs)} : {}),
            ...(applied.length ? {setupApplied: applied} : {}),
            ...(sceneApi ? {startedScene, foregroundScene: sceneBrief(foregroundScene(vm)), startMode,
                greenFlag: options.greenFlag !== false,
                ...(startMode === 'saved-foreground' ? {note: 'greenFlag:false keeps the foreground scene the project was loaded with'} : {}),
                ...(backgroundStarted.length ? {backgroundStarted} : {}),
                ...(options.scenes || backgroundStarted.length ? {scenes: sceneTable(vm)} : {})} : {}),
            state: readState(vm, options.read ?? {}),
            ...(samples.length ? {samples} : {}), ...(logs.length ? {said: logs} : {}),
            runtimeErrors: diagnostics.runtimeErrors.filter(error => !errorsBeforeRun.has(error)),
            ...(compileFailures.count ? {compileErrors: compileFailures.count, compileFailures: compileFailures.items,
                compileNote: 'Scripts that failed to compile never run (e.g. an extension that is not loaded); listed even if they failed before this run'} : {compileErrors: 0}),
            ...(pageErrors.length ? {pageErrors} : {}),
            ...(held.size ? {heldKeys: [...held]} : {})};
        // 扩展里出的错（积木出错只进调试面板）、看不出来的坑（藏着的本体还在挡路）
        const extensionWarnings = engineWarnings(runtime, runStartedAt);
        if (extensionWarnings.length) result.extensionWarnings = extensionWarnings;
        if (options.stopAfter) { vm.stopAll(); held.clear(); }
        return result;
    } finally {
        // 换工程后清理只碰本次安装的 wrapper，不向新工程注入按键或暂停状态。
        let current = true;
        try { if (sameProject) current = sameProject(); else assertCurrent(); } catch { current = false; }
        yieldTask.dispose();
        if (current) {
            if (lastMouse?.down) postMouse(vm, {...lastMouse, down: false});
            for (const key of pressed) postKey(vm, key, false);
            for (const release of releases) postKey(vm, release.key, false);
        }
        runtime.off?.('SAY', onSay);
        window.removeEventListener('error', onError);
        if (sequencer && typeof stepThreads === 'function') sequencer.stepThreads = stepThreads;
        running = false;
        for (const clock of clocks) clock.controller.now = clock.now;
        // 停在最后一帧：暂停着（和编辑器的暂停键同一种状态），接着 read_state / snapshot 看的就是这一帧。
        // 帧循环照原样开回去 —— 编辑器只在启动时开一次，停了就再也不跑了
        if (current) {
            runtime.setPaused?.(true);
            runtime.endStepClock?.();
        }
        // VM loads reuse the same Runtime. Restore only the scheduler we stopped, even if the project changed;
        // never inject old keys/pause/clock state into replacement targets.
        if (loopWasRunning) runtime.frameLoop?.start?.();
    }
};
