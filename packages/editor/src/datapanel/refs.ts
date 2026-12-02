/**
 * 「被几块积木读 / 写」：扫所有场景的原始角色，找引用这个变量 id 的 data_* 积木。
 *
 * 扫 `allOriginalTargets()` 而不是 `runtime.targets`：休眠场景里的引用也要数上（见 scratch-vm
 * CLAUDE.md 那条规则）。卸载的场景没有 target，数不到，界面上会说明。一两万块积木一遍几毫秒，
 * 只在选中一项、作品改了的时候算，结果按作品改动的代数缓存。
 */
import {engine} from '@/vm/engine';
import {displayName} from '@/vm/displayName';
import {tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface BlockRef {
    targetId: string;
    targetName: string;
    blockId: string;
    opcode: string;
    /** 读、写、其它（显示 / 隐藏监视器）。 */
    role: 'read' | 'write' | 'other';
    /** 不在编辑场景里时是那个场景的名字；跳转只对编辑场景里的积木开放。 */
    sceneName: string | null;
}

export interface RefReport {
    reads: BlockRef[];
    writes: BlockRef[];
    others: BlockRef[];
    /** 有没有卸载的场景没扫到。 */
    partial: boolean;
}

/** 积木的名字（在画的地方翻）。只列会引用变量 / 列表的 data_* 积木。 */
export const OPCODE_LABEL: Record<string, string> = {
    data_variable: tm('变量的值'),
    data_setvariableto: tm('将变量设为'),
    data_changevariableby: tm('将变量增加'),
    data_showvariable: tm('显示变量'),
    data_hidevariable: tm('隐藏变量'),
    data_listcontents: tm('列表的内容'),
    data_addtolist: tm('加入列表'),
    data_deleteoflist: tm('删除列表的第几项'),
    data_deletealloflist: tm('删除列表的全部项目'),
    data_insertatlist: tm('在列表的第几项前插入'),
    data_replaceitemoflist: tm('将列表的第几项替换为'),
    data_itemoflist: tm('列表的第几项'),
    data_itemnumoflist: tm('列表中第一个某项的编号'),
    data_lengthoflist: tm('列表的项目数'),
    data_listcontainsitem: tm('列表包含某项'),
    data_showlist: tm('显示列表'),
    data_hidelist: tm('隐藏列表')
};

const WRITES = new Set([
    'data_setvariableto', 'data_changevariableby', 'data_addtolist', 'data_deleteoflist',
    'data_deletealloflist', 'data_insertatlist', 'data_replaceitemoflist'
]);
const OTHERS = new Set(['data_showvariable', 'data_hidevariable', 'data_showlist', 'data_hidelist']);

const runtime = (): Any => engine.vm?.runtime;

const sceneNameOf = (target: Any): string | null => {
    const scenes = runtime()?.scenes;
    if (!scenes || scenes.isEditing?.(target) !== false) {
        return null;
    }
    try {
        return String(scenes.sceneOf?.(target)?.name ?? '');
    } catch {
        return '';
    }
};

let generation = 0;
let watching = false;
const bump = (): void => {
    generation++;
};
const cache = new Map<string, {gen: number; report: RefReport}>();

/** 作品一改就作废缓存；监听只挂一次，回调只是加一。 */
const watch = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    const rt = runtime();
    rt?.on?.('PROJECT_CHANGED', bump);
    rt?.on?.('PROJECT_LOADED', bump);
    (engine.vm as Any)?.on?.('workspaceUpdate', bump);
    (engine.vm as Any)?.on?.('SCENES_UPDATE', bump);
};

export const scanRefs = (varId: string, isList: boolean): RefReport => {
    watch();
    const hit = cache.get(varId);
    if (hit && hit.gen === generation) {
        return hit.report;
    }
    const rt = runtime();
    const scenes = rt?.scenes;
    const targets: Any[] = scenes?.allOriginalTargets ? scenes.allOriginalTargets() : (rt?.targets ?? []);
    const field = isList ? 'LIST' : 'VARIABLE';
    const report: RefReport = {reads: [], writes: [], others: [], partial: false};
    for (const target of targets) {
        const blocks = target?.blocks?._blocks;
        if (!blocks) {
            continue;
        }
        let name: string | null = null;
        let scene: string | null | undefined;
        for (const id in blocks) {
            const block = blocks[id];
            const f = block?.fields?.[field];
            if (!f || f.id !== varId || typeof block.opcode !== 'string' || !block.opcode.startsWith('data_')) {
                continue;
            }
            if (name === null) {
                name = target.isStage ? '' : displayName(target.sprite?.name ?? '', true);
                scene = sceneNameOf(target);
            }
            const role = WRITES.has(block.opcode) ? 'write' : OTHERS.has(block.opcode) ? 'other' : 'read';
            const ref: BlockRef = {
                targetId: target.id, targetName: name, blockId: id, opcode: block.opcode, role,
                sceneName: scene ?? null
            };
            (role === 'write' ? report.writes : role === 'other' ? report.others : report.reads).push(ref);
        }
    }
    try {
        report.partial = Array.isArray(scenes?.scenes) && scenes.scenes.some((s: Any) => s?.state === 'unloaded');
    } catch {
        report.partial = false;
    }
    cache.set(varId, {gen: generation, report});
    if (cache.size > 200) {
        cache.delete(cache.keys().next().value as string);
    }
    return report;
};
