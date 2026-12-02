/**
 * 「输入」面板的数据层。规则全在 VM（`runtime.input`，scratch-vm/src/engine/input/），这里只读写配置：
 * `getConfig()` 拿一份副本 → 改 → `setConfig()` 整份写回。按键名称、来源怎么认，一律调 VM 挂出来的 `lib`。
 */
import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {getLocale, t} from '@/i18n';

export type Device = 'key' | 'pad' | 'touch';
export type How = 'press' | 'release' | 'hold' | 'tap' | 'double' | 'repeat';

/** 动作：只有一种（按键，带力度 0–1）。 */
export interface Action {
    id: string;
    name: string;
    buffer?: number;
    rebind?: boolean;
    [key: string]: unknown;
}

export interface Group {
    id: string;
    name: string;
    priority: number;
    on: boolean;
    consume: boolean;
    [key: string]: unknown;
}

export interface Binding {
    input: string;
    with?: string[];
    how?: How;
    time?: number;
}

export interface Bind extends Binding {
    action: string;
    group: string;
}

export interface TouchControl {
    id: string;
    kind: 'button' | 'stick';
    label?: string;
}

export interface Config {
    v: number;
    actions: Action[];
    groups: Group[];
    binds: Bind[];
    touch: TouchControl[];
    selfSave: boolean;
    /** 老作品迁移留下的：老方向动作 id → 拆出来的四个动作（积木还能按老 id 跑）。 */
    aliases?: Record<string, Record<string, string>>;
}

/** 「试一试」：每个动作此刻的力度、按没按住，加「移动输入」。 */
export interface Peek {
    actions: {id: string; held: boolean; strength: number}[];
    move: {x: number; y: number};
}

interface Lib {
    keySourceOf: (data: {code?: string; key?: string}) => string;
    mouseSourceOf: (button: number) => string;
    deviceOfSource: (source: string) => string;
    deviceOfBinding: (b: Binding) => Device | '';
    labelOfBinding: (b: Binding, opts: {lang: string; brand?: string; touchLabel?: (id: string) => string}) => string;
    labelOfSource: (source: string, opts: {lang: string; brand?: string; touchLabel?: (id: string) => string}) => string;
    isStick: (source: string) => boolean;
    isAnalog: (source: string) => boolean;
    stickDirOf: (source: string) => {stick: string; dir: string} | null;
    DIRS: string[];
    bindingKey: (b: Binding) => string;
    sourcesOf: (b: Binding) => string[];
    PAD_BUTTONS: string[];
    MODIFIERS: Set<string>;
    HOW_TIME: Record<string, number>;
}

interface InputRuntime {
    config: Config;
    customized: boolean;
    brand: string;
    device: string;
    active: boolean;
    lib: Lib;
    getConfig: () => Config;
    setConfig: (c: Config) => void;
    resetConfig: () => void;
    peek: () => Peek;
    // 玩家这一侧（键位设置页、触屏控件）
    overrides: Record<string, Record<string, Binding[]>>;
    touchVisible: boolean;
    suspended: boolean;
    bindsFor: (actionId: string, device: Device) => Binding[];
    listen: (actionId: string, device: Device, seconds?: number) => {state: 'waiting' | 'done' | 'cancelled'; part: string};
    cancelListen: () => void;
    listening: () => {action: string; device: Device; part: string} | null;
    resetAction: (actionId: string, device?: Device) => void;
    resetAll: () => void;
    setSuspended: (on: boolean) => void;
    setInitialDevice: (d: Device) => void;
    noteTouch: () => void;
    setTouch: (id: string, value: number | {x: number; y: number}) => void;
    onMouseButton: (button: number, isDown: boolean) => void;
}

/** VM 太老、没有输入系统时是 null（面板说一句就行）。 */
export const inputRuntime = (): InputRuntime | null =>
    ((engine.vm.runtime as unknown as {input?: InputRuntime}).input ?? null);

// ------------------------------------------------------------------ 订阅

let revision = 0;
const listeners = new Set<() => void>();
const bump = (): void => {
    revision++;
    for (const fn of listeners) fn();
};
let wired = false;
const wire = (): void => {
    if (wired) return;
    wired = true;
    engine.vm.runtime.on('GANDI_INPUT_CONFIG', bump);
    engine.vm.on('PROJECT_LOADED', bump);
    // 玩家这一侧的变化：改键、正在录、换设备、积木显示 / 隐藏触屏控件、扩展装上（active 变了）
    for (const ev of ['GANDI_INPUT_BINDINGS', 'GANDI_INPUT_LISTEN', 'GANDI_INPUT_DEVICE', 'GANDI_INPUT_TOUCH_VISIBLE', 'GANDI_INPUT_SUSPENDED']) {
        engine.vm.runtime.on(ev, bump);
    }
    engine.vm.on('EXTENSION_ADDED', bump);
    engine.vm.on('EXTENSION_DELETED', bump);
    // 换了作品：撤销记录是上一个作品的
    engine.vm.on('PROJECT_LOADED', () => {
        undoStack.length = 0;
        redoStack.length = 0;
    });
};

/** 只订阅、不取值：玩家这一侧的组件拿 inputRuntime() 自己读。 */
export const useInputRevision = (): number => {
    wire();
    return useSyncExternalStore(fn => {
        listeners.add(fn);
        return () => listeners.delete(fn);
    }, () => revision);
};

/** 配置变了（面板改的、换了作品）就重画。返回的是 VM 里那份，只读。 */
export const useInputConfig = (): Config | null => {
    wire();
    useSyncExternalStore(fn => {
        listeners.add(fn);
        return () => listeners.delete(fn);
    }, () => revision);
    return inputRuntime()?.config ?? null;
};

// ------------------------------------------------------------------ 启用（作品里装没装 gandiInput）

const EXT_ID = 'gandiInput';

/** 作品装了输入扩展没有。没装时 VM 不读键盘和手柄，面板里配了也不起作用。 */
export const isEnabled = (): boolean => engine.vm.extensionManager.isExtensionLoaded(EXT_ID);

/**
 * 给作品装上输入扩展：积木栏出现「输入」分类，VM 开始采样，存档时记着它（没拖积木也记着）。
 * 走扩展库同一条路（内置扩展按 id 同步装），积木栏由 EXTENSION_ADDED 自己刷新。
 */
export const enableInput = (): boolean => {
    if (isEnabled()) return true;
    try {
        engine.vm.extensionManager.loadExtensionIdSync(EXT_ID);
    } catch {
        return false;
    }
    (engine.vm.runtime as unknown as {emitProjectChanged?: () => void}).emitProjectChanged?.();
    bump();
    return isEnabled();
};

/** 改配置：拿副本、改、整份写回（VM 会规整、存进作品、刷新积木下拉）。 */
export const writeConfig = (fn: (c: Config) => void): void => {
    const rt = inputRuntime();
    if (!rt) return;
    // 配了就得起作用：谁绕过面板的启用页直接改（智能体、别的入口），顺手装上
    enableInput();
    const before = snapshot(rt);
    const c = rt.getConfig();
    fn(c);
    if (JSON.stringify(c) === JSON.stringify(rt.config)) return;
    undoStack.push(before);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
    rt.setConfig(c);
};

// ------------------------------------------------------------------ 撤销（面板自己的一摞，Ctrl+Z / Ctrl+Shift+Z）

interface Snap {
    config: Config;
    customized: boolean;
}
const UNDO_LIMIT = 100;
const undoStack: Snap[] = [];
const redoStack: Snap[] = [];
const snapshot = (rt: InputRuntime): Snap => ({config: rt.getConfig(), customized: rt.customized});
/** 回到一份快照：作者从没改过的那一份要用 resetConfig，作品里才不会多写一份 gandi.input。 */
const restore = (rt: InputRuntime, s: Snap): void => {
    if (s.customized) rt.setConfig(s.config);
    else rt.resetConfig();
};

export const canUndo = (): boolean => undoStack.length > 0;
export const canRedo = (): boolean => redoStack.length > 0;

export const undo = (): boolean => {
    const rt = inputRuntime();
    const s = undoStack.pop();
    if (!rt || !s) return false;
    redoStack.push(snapshot(rt));
    restore(rt, s);
    return true;
};

export const redo = (): boolean => {
    const rt = inputRuntime();
    const s = redoStack.pop();
    if (!rt || !s) return false;
    undoStack.push(snapshot(rt));
    restore(rt, s);
    return true;
};

/** 「恢复默认」也进撤销：它不经过 writeConfig。 */
export const resetToDefault = (): void => {
    const rt = inputRuntime();
    if (!rt || !rt.customized) return;
    undoStack.push(snapshot(rt));
    redoStack.length = 0;
    rt.resetConfig();
};

// ------------------------------------------------------------------ 小工具

export const lang = (): 'zh' | 'en' => (getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en');

export const newId = (prefix: string, taken: Iterable<string>): string => {
    const used = new Set(taken);
    for (;;) {
        const id = `${prefix}${Math.random().toString(36).slice(2, 7)}`;
        if (!used.has(id)) return id;
    }
};

/** 名字不重：「动作」「动作 2」…… */
export const uniqueName = (base: string, taken: Iterable<string>): string => {
    const used = new Set(taken);
    if (!used.has(base)) return base;
    for (let n = 2; ; n++) if (!used.has(`${base} ${n}`)) return `${base} ${n}`;
};

export const labelOf = (b: Binding, config: Config): string => {
    const rt = inputRuntime();
    if (!rt) return '';
    return rt.lib.labelOfBinding(b, {
        lang: lang(),
        brand: rt.brand,
        touchLabel: id => {
            const c = config.touch.find(x => x.id === id);
            return c?.label || (c?.kind === 'stick' ? t('摇杆') : '');
        }
    });
};

export const deviceOf = (b: Binding): Device | '' => inputRuntime()?.lib.deviceOfBinding(b) ?? '';

/** 画成键帽的一条绑定：几颗键、之间用什么连、是不是手柄那种圆键。 */
export interface Caps {
    caps: string[];
    join: '+' | '' | '/';
    round: boolean;
}

/**
 * 一条绑定拆成键帽：组合键 Ctrl + S 两颗用「+」连；手柄按钮是圆的；摇杆方向（「左摇杆 ↑」）是一颗宽的。
 */
export const capsOf = (b: Binding, config: Config): Caps => {
    const rt = inputRuntime();
    if (!rt) return {caps: [], join: '', round: false};
    const opts = {
        lang: lang(), brand: rt.brand,
        touchLabel: (id: string) => {
            const c = config.touch.find(x => x.id === id);
            return c?.label || (c?.kind === 'stick' ? t('摇杆') : id);
        }
    };
    const one = (s: string): string => rt.lib.labelOfSource(s, opts);
    const list = [...(b.with ?? []), b.input];
    const pad = b.input.startsWith('pad:') && !rt.lib.isAnalog(b.input);
    return {caps: list.map(one), join: '+', round: pad && list.length === 1};
};

export const sameBinding = (a: Binding, b: Binding): boolean => {
    const lib = inputRuntime()?.lib;
    return Boolean(lib && lib.bindingKey(a) === lib.bindingKey(b));
};

/** 绑定只留绑定本身的字段（去掉 action / group）。 */
export const bare = (b: Bind | Binding): Binding => {
    const out: Binding = {input: b.input};
    for (const k of ['with', 'how', 'time'] as const) {
        if (b[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = b[k];
    }
    return out;
};

/**
 * 同一个组里，这条绑定的来源有没有被别的动作用着（冲突不禁止，作者可能就是想这样，只标出来）。
 * @returns 用着它的动作名
 */
export const conflictsOf = (config: Config, bind: Bind): string[] => {
    const lib = inputRuntime()?.lib;
    if (!lib) return [];
    // 比整个按法（组合键里的修饰键不算撞）
    const chord = (b: Binding): string => `${[...(b.with ?? [])].sort().join('+')}|${b.input}`;
    const names: string[] = [];
    for (const other of config.binds) {
        if (other === bind || other.group !== bind.group || other.action === bind.action) continue;
        const hit = chord(bind) === chord(other);
        if (hit) {
            const name = config.actions.find(a => a.id === other.action)?.name;
            if (name && !names.includes(name)) names.push(name);
        }
    }
    return names;
};

/** 一处引用：哪个角色、哪一页、哪块积木（不是下拉影子，是用它的那块）。 */
export interface UsageRef {
    targetId: string;
    targetName: string;
    isStage: boolean;
    blockId: string;
    topId: string;
    opcode: string;
    /** 积木里写的是老方向动作的 id（迁移前的）时是那个 id。 */
    via?: string;
}

interface RawBlock {
    id: string;
    opcode: string;
    parent: string | null;
    shadow?: boolean;
    fields: Record<string, {value: unknown}>;
}

/**
 * 作品里哪些积木用着这个动作（删之前告诉作者，面板里列出来能跳过去）。积木里存的是动作 id：
 * 帽子上是字段 ACTION；其余是下拉影子积木（gandiInput_menu_*）的字段，算到它挂着的那块积木上。
 * 老作品里还写着老方向动作 id（`move`）的积木，算到迁移出来的每一个方向动作上。
 */
export const usagesOf = (actionId: string): UsageRef[] => {
    const aliases = inputRuntime()?.config.aliases ?? {};
    const ids = new Set([actionId, ...Object.keys(aliases).filter(k => Object.values(aliases[k]).includes(actionId))]);
    const runtime = engine.vm.runtime as unknown as {
        scenes?: {allOriginalTargets?: () => unknown[]};
        targets: unknown[];
    };
    const targets = (runtime.scenes?.allOriginalTargets?.() ?? runtime.targets) as {
        id: string; isStage: boolean; isOriginal?: boolean; getName: () => string; blocks: {_blocks: Record<string, RawBlock>};
    }[];
    const out: UsageRef[] = [];
    for (const target of targets) {
        if (target.isOriginal === false) continue;
        const all = target.blocks._blocks;
        const seen = new Set<string>();
        for (const block of Object.values(all)) {
            if (!block.opcode.startsWith('gandiInput_')) continue;
            const field = Object.values(block.fields).find(f => f && ids.has(f.value as string));
            if (!field) continue;
            // 下拉影子：算到用它的那块积木上
            let user: RawBlock | undefined = block;
            if (block.shadow && block.parent) user = all[block.parent];
            if (!user || seen.has(user.id)) continue;
            seen.add(user.id);
            let top: RawBlock = user;
            for (let i = 0; i < 10000 && top.parent && all[top.parent]; i++) top = all[top.parent];
            out.push({
                targetId: target.id, targetName: target.getName(), isStage: target.isStage,
                blockId: user.id, topId: top.id, opcode: user.opcode,
                ...(field.value !== actionId ? {via: String(field.value)} : {})
            });
        }
    }
    return out;
};

export const usageOf = (actionId: string): number => usagesOf(actionId).length;

/** 积木在积木栏里的那句话（扩展的 text，动作那一格换成动作名，其余参数写成「…」）。 */
export const blockTextOf = (opcode: string, actionName: string): string => {
    const info = (engine.vm.runtime as unknown as {_blockInfo: {id: string; blocks: {info: {opcode?: string; text?: string}}[]}[]})
        ._blockInfo.find(c => c.id === 'gandiInput');
    const op = opcode.replace(/^gandiInput_/, '');
    const text = info?.blocks.find(b => b.info && b.info.opcode === op)?.info.text ?? op;
    return text.replace(/\[([A-Z_]+)\]/g, (_m, name: string) => (name === 'ACTION' ? actionName : '…'));
};
