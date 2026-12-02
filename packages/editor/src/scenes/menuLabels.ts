import {engine} from '@/vm/engine';
import {forEachWorkspace} from '@/blocks/dragBridge';

/**
 * 场景改名之后，工作区里已经放着的场景菜单要跟着换字。
 *
 * 菜单的值是场景 id、显示的是名字，名字只在 Blockly 给字段赋值那一下查一次。
 * 改名让 VM 重建了积木栏，可工作区里的积木一动不动 —— 打开下拉看到的是新名字，
 * 积木上写的还是旧的，像是两个场景。这里在 SCENES_UPDATE 之后把每个工作区里的
 * 场景菜单对一遍，只改显示、不改值，所以不会产生 VM 事件，也不进撤销栈。
 *
 * 模块级、一装载就听：跟 thumbnails 一样，不等哪个面板露面。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 场景扩展所有菜单 shadow 的 opcode 前缀，和 VM 里 SCENE_MENU_OPCODE_PREFIX 一致。 */
const MENU_PREFIX = 'gandiScene_menu_';

/** 上一次看到的 id → 名字；只有名字真变了才去翻工作区，切换场景也发 SCENES_UPDATE。 */
let lastNames = new Map<string, string>();

const namesOf = (list: unknown): Map<string, string> => {
    const items: Any[] = Array.isArray(list) ? list : [];
    const names = new Map<string, string>();
    for (const s of items) {
        if (typeof s?.id === 'string' && typeof s?.name === 'string') {
            names.set(s.id, s.name);
        }
    }
    return names;
};

/*
 * 改了名，或者出现了上次没见过的场景，都要对一遍。
 *
 * 后一种是打开作品：VM 先装入口场景、发工作区更新，场景记录要等所有场景反序列化完
 * （initAfterLoad）才建起来。这中间工作区已经在建积木了，菜单字段赋值时问到的场景表是空的，
 * 只好把 id 原样当字显示 —— 积木上一串乱码（#613）。等 SCENES_UPDATE 带着新的场景表来了，
 * 这些 id 在旧表里一个都没有，按「改名」那条判据永远不会重画。
 */
const renamed = (prev: Map<string, string>, next: Map<string, string>): boolean => {
    for (const [id, name] of next) {
        if (prev.get(id) !== name) {
            return true;
        }
    }
    return false;
};

const relabel = (workspace: Any, names: Map<string, string>): void => {
    let blocks: Any[];
    try {
        blocks = workspace?.getAllBlocks?.(false) ?? [];
    } catch {
        return;
    }
    for (const block of blocks) {
        if (typeof block?.type !== 'string' || !block.type.startsWith(MENU_PREFIX)) {
            continue;
        }
        for (const input of block.inputList ?? []) {
            for (const field of input.fieldRow ?? []) {
                const value = field?.getValue?.();
                const name = typeof value === 'string' ? names.get(value) : undefined;
                if (name === undefined || field.getText?.() === name) {
                    continue;
                }
                try {
                    field.setText(name);
                } catch {
                    // 一块渲染不出来的积木不该拦住其它的。
                }
            }
        }
    }
};

const onScenes = (list: unknown): void => {
    const names = namesOf(list);
    const changed = renamed(lastNames, names);
    lastNames = names;
    if (!changed) {
        return;
    }
    forEachWorkspace(workspace => relabel(workspace, names));
};

let installed = false;

const install = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    engine.vm.on('SCENES_UPDATE', onScenes);
};

// 推到微任务里：这个模块在引擎单例自己的依赖链上，模块求值顺序一变（嵌入包、播放器换了入口）
// 顶层直接读 engine 就是「初始化之前访问」。微任务在任何场景切换之前就会跑完。
queueMicrotask(install);
