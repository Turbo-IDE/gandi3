import {
    allCommands, asCtrl, comboFor, comboOf, notifyCommandsChanged, onKeymapChanged, provideCommands, typing,
    type Command
} from '@/ui/keymap';
import {listRigTools, onEngineChanged} from './registry';
import {tm} from '@/i18n';

/**
 * 装配编辑器的键盘：一张「命令 id → 做什么」的表，按焦点所在的面板派发。
 *
 * 用法（RigEditor / Section 各自在 useEffect 里注册一次）：
 *
 *     useEffect(() => registerRigCommands(shellEl, {
 *         'engine.undo': () => objects.undoEngine(),
 *         'engine.delete': () => deleteSelected(),
 *         'engine.tool.light': () => setTool('light'),
 *         ...
 *     }), [shellEl]);
 *
 * - `scopeEl`：只有事件目标在这个元素里时才轮到这张表。同一个角色开了两个装配面板，
 *   各自注册各自的 shell，按键只落到焦点所在的那个。传 null 表示不装（元素还没挂上）。
 * - `handlers`：命令 id → 处理器。可以给一个函数（每次按键时取最新的表），处理器
 *   读 ref 里的最新 state，不用因为 state 变了就重新注册。处理器返回 `false` 表示
 *   「这次不归我」（比如没选中东西时的 Delete），按键继续交给外层的表、再交给浏览器。
 *   处理器收到原始 KeyboardEvent：微调要看 e.shiftKey 决定是 1 还是 10。
 * - 返回 dispose。
 *
 * 键位从 ui/keymap 来：`engine.*` 那一组用户能改；扩展工具的键（`engine.tool.<id>`）
 * 没改过就回退到 RigToolDef.key，改过按改的算 —— 这一层由 provideCommands 补进
 * 命令表，设置页里和内置的排在同一组。
 *
 * 只听 document 的捕获阶段：要抢在积木库挂在 document 上的全局监听前面，否则在
 * 检查器里按 Ctrl+Z 撤的是积木。命中了就 preventDefault + stopPropagation；没命中
 * 一概不碰，浏览器该干嘛干嘛。作用域是 `.rig-panel, .eng-sections`：装配面板整块，
 * 加上角色栏 / 舞台栏里的引擎分节。
 *
 * 正在打字（输入框、可编辑区、NumberField 编辑态 `[data-editing]`）时什么都不做，
 * 也不拦：方向键在输入框里是移光标，不是微调。
 */

export type RigCommandHandler = (e: KeyboardEvent) => void | boolean;
export type RigCommandTable = Record<string, RigCommandHandler>;

interface Registration {
    el: HTMLElement;
    handlers: RigCommandTable | (() => RigCommandTable);
}

const SCOPE = '.rig-panel, .eng-sections';
const GROUP = tm('装配');

const registrations: Registration[] = [];
let installed: (() => void) | null = null;

/* --- 扩展工具的键位补进命令表 -------------------------------------------- */

/** `engine.tool.<id>` 的命令 id。 */
export const toolCommandId = (toolId: string): string => `engine.tool.${toolId}`;

const toolCommands = (): Command[] =>
    listRigTools().map(t => ({
        id: toolCommandId(t.id),
        label: t.label,
        group: GROUP,
        fallback: (t.key ?? '').toLowerCase()
    }));

/** 这个工具现在绑的键：改过按改的，没改过用它自己报的。 */
export const toolCombo = (toolId: string, fallback?: string): string =>
    comboFor(toolCommandId(toolId)) || (fallback ?? '').toLowerCase();

const warned = new Set<string>();

/**
 * 扩展报的工具键撞了内置的键：只告一次。
 *
 * 不替它改 —— 该谁生效由 dispatch 决定（先按命令表的顺序，内置在前），扩展作者看到
 * 警告自己换一个键。
 */
const warnClashes = (): void => {
    const fixed = allCommands().filter(c => c.group === GROUP && !c.id.startsWith('engine.tool.'));
    for (const t of listRigTools()) {
        const combo = toolCombo(t.id, t.key);
        if (!combo || warned.has(t.id)) {
            continue;
        }
        const hit = fixed.find(c => comboFor(c.id) === combo);
        if (hit) {
            warned.add(t.id);
            console.warn(`[engine] 工具「${t.label}」的键 ${combo} 和「${hit.label}」撞了`);
        }
    }
};

/*
 * 模块一加载就把工具键补进命令表，不等面板打开：设置页里「装配」那组随时该是全的，
 * 扩展装上 / 卸掉时表跟着变。
 */
provideCommands(toolCommands);
onEngineChanged(() => {
    warned.clear();
    notifyCommandsChanged();
    warnClashes();
});
onKeymapChanged(warnClashes);

/* --- 派发 ---------------------------------------------------------------- */

/** NumberField 那种自己管编辑态的控件：容器上挂 data-editing 就当在打字。 */
const editingWidget = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null;
    const box = el?.closest?.('[data-editing]') as HTMLElement | null;
    return Boolean(box) && box?.dataset.editing !== 'false';
};

/** 这个组合对应装配组里的哪几条命令，按命令表的顺序。 */
const commandsFor = (combo: string): string[] => {
    const engine = allCommands().filter(c => c.id.startsWith('engine.'));
    const alias = asCtrl(combo);
    const out = engine.filter(c => comboFor(c.id) === combo).map(c => c.id);
    if (alias) {
        for (const c of engine) {
            if (comboFor(c.id) === alias && !out.includes(c.id)) {
                out.push(c.id);
            }
        }
    }
    /*
     * 退格当 Delete 用：删东西的键在笔记本上常常只有 Backspace。只在没人专门绑
     * 退格时才这样，用户真把什么绑到退格上就按他的来。
     */
    if (combo === 'backspace' && out.length === 0) {
        return commandsFor('delete');
    }
    // Shift + 方向键是「微调 ×10」，同一条命令，处理器自己看 shiftKey。
    if (out.length === 0 && combo.startsWith('shift+arrow')) {
        return commandsFor(combo.slice('shift+'.length));
    }
    return out;
};

const tableOf = (r: Registration): RigCommandTable =>
    (typeof r.handlers === 'function' ? r.handlers() : r.handlers);

const onKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || registrations.length === 0) {
        return;
    }
    const target = e.target as HTMLElement | null;
    if (!target?.closest || !target.closest(SCOPE)) {
        return;
    }
    // 装配里自己管键盘的整页（粒子效果编辑器有自己的撤销、删除、复制）：这一块里的键不归装配
    if (target.closest('[data-rig-keys="off"]')) {
        return;
    }
    if (typing(target) || editingWidget(target)) {
        return;
    }
    // 原生按钮的确认键留给浏览器，不能被装配的「完成绘制」等命令抢走。
    if (target.closest('button') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
        (e.key === 'Enter' || e.key === ' ')) {
        return;
    }
    const combo = comboOf(e);
    if (!combo) {
        return;
    }
    const ids = commandsFor(combo);
    if (ids.length === 0) {
        return;
    }
    /*
     * 从里往外：目标所在的最内层注册先试，它不管（没有这条、或返回 false）再往外。
     * 分节嵌在装配面板里时，Ctrl+Z 归分节，Delete 归面板。
     */
    const chain = registrations
        .filter(r => r.el.contains(target))
        .sort((a, b) => (a.el.contains(b.el) ? 1 : b.el.contains(a.el) ? -1 : 0));
    for (const r of chain) {
        const table = tableOf(r);
        for (const id of ids) {
            const run = table[id];
            if (!run) {
                continue;
            }
            if (run(e) === false) {
                continue;
            }
            e.preventDefault();
            e.stopPropagation();
            return;
        }
    }
};

const ensureInstalled = (): void => {
    if (installed) {
        return;
    }
    document.addEventListener('keydown', onKeyDown, true);
    installed = () => {
        document.removeEventListener('keydown', onKeyDown, true);
        installed = null;
    };
};

/**
 * 给一个面板挂上它的命令表。见文件头。
 * @param scopeEl 这张表管的范围（装配面板的 shell、分节的根）；null 表示先不装
 * @param handlers 命令 id → 处理器，或每次按键时取表的函数
 * @return 拆掉
 */
export const registerRigCommands = (
    scopeEl: HTMLElement | null,
    handlers: RigCommandTable | (() => RigCommandTable)
): (() => void) => {
    if (!scopeEl) {
        return () => undefined;
    }
    ensureInstalled();
    const reg: Registration = {el: scopeEl, handlers};
    registrations.push(reg);
    return () => {
        const i = registrations.indexOf(reg);
        if (i >= 0) {
            registrations.splice(i, 1);
        }
        // 最后一个走了就把监听撤掉。
        if (registrations.length === 0) {
            installed?.();
        }
    };
};

/**
 * 当前装配组的键位，画在按钮提示、空状态卡上用。
 * @param id 命令 id（`engine.undo`、`engine.tool.light`……）
 * @param fallback 命令表里没有这条时的备用键（扩展工具用 RigToolDef.key）
 * @return 键位串（`ctrl+z`），没绑就是空串
 */
export const rigCombo = (id: string, fallback?: string): string =>
    comboFor(id) || (fallback ?? '').toLowerCase();
