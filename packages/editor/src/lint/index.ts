/**
 * 一次遍历把作品读成索引，规则各自在索引上查。
 *
 * 读的是 VM 里的数据（`target.blocks._blocks`），不是画出来的积木：别的角色、别的场景
 * 的工作区多半没开。所有场景的原始角色都算（`runtime.scenes.allOriginalTargets`），
 * 休眠场景里的也在。
 *
 * 两万块积木建一次索引十几毫秒；规则加起来也差不多。不做增量。
 */
import {engine} from '@/vm/engine';
import {getScenesSnapshot} from '@/scenes/useScenes';
import {describeBlock} from '@/debug/session';
import {t} from '@/i18n';
import type {Any, BroadcastUse, IndexedBlock, IndexedTarget, ProjectIndex, ProcedureDef} from './types';

const allTargets = (runtime: Any): Any[] => {
    const list: Any[] = runtime.scenes?.allOriginalTargets?.() ??
        runtime.targets.filter((x: Any) => x.isOriginal);
    return list.filter(x => x && x.isOriginal !== false);
};

const sceneNamer = (runtime: Any): {multi: boolean; of: (target: Any) => string} => {
    const scenes = getScenesSnapshot().scenes;
    if (!runtime.scenes || scenes.length <= 1) {
        return {multi: false, of: () => ''};
    }
    return {
        multi: true,
        of: target => {
            try {
                const scene = runtime.scenes.sceneOfTarget?.(target.id);
                if (scene) {
                    return String(scene.name ?? '');
                }
                return target.sceneSet || target.sceneId === '*' ? t('跨场景') : '';
            } catch {
                return '';
            }
        }
    };
};

const stageOf = (runtime: Any, target: Any): Any | null => {
    if (target.isStage) {
        return target;
    }
    try {
        return runtime.getStageForTarget?.(target) ?? runtime.getTargetForStage?.() ?? null;
    } catch {
        return null;
    }
};

const namesOf = (list: Any[] | undefined): Set<string> => {
    const out = new Set<string>();
    for (const item of list ?? []) {
        if (item && item.name !== undefined) {
            out.add(String(item.name));
        }
    }
    return out;
};

/** 这个 opcode 是不是扩展注册的（`_blockInfo` 里有它）。 */
const extensionOpcodes = (runtime: Any): Set<string> => {
    const out = new Set<string>();
    for (const cat of (runtime._blockInfo ?? []) as Any[]) {
        for (const entry of (cat?.blocks ?? []) as Any[]) {
            const type = entry?.json?.type ?? entry?.info?.opcode;
            if (type) {
                out.add(String(type));
            }
        }
    }
    return out;
};

/** 不是原语也不是帽子、但编辑器认识的几个。 */
const EDITOR_OPCODES = new Set([
    'procedures_definition', 'procedures_prototype', 'procedures_declaration',
    'argument_reporter_string_number', 'argument_reporter_boolean', 'argument_editor_string_number', 'argument_editor_boolean',
    'event_broadcast_menu', 'note'
]);

const broadcastKey = (name: string): string => name.toUpperCase();

/** 广播块里那个名字：影子菜单里的字面量；非影子块（动态广播）返回 null。 */
export const literalBroadcastOf = (block: Any, blocks: Record<string, Any>): string | null => {
    const input = block.inputs?.BROADCAST_INPUT;
    if (!input?.block) {
        return null;
    }
    const inner = blocks[input.block];
    if (!inner || !inner.shadow || input.block !== input.shadow) {
        return null;
    }
    const field = inner.fields?.BROADCAST_OPTION;
    return field && field.value !== undefined ? String(field.value) : null;
};

export const buildIndex = (): ProjectIndex | null => {
    const runtime = (engine.vm as Any)?.runtime;
    if (!runtime) {
        return null;
    }
    const scene = sceneNamer(runtime);
    const targets: IndexedTarget[] = [];
    const byTargetId = new Map<string, IndexedTarget>();
    const definitions = new Map<string, ProcedureDef[]>();
    const calls: ProjectIndex['calls'] = [];
    const senders = new Map<string, BroadcastUse[]>();
    const receivers = new Map<string, BroadcastUse[]>();

    for (const target of allTargets(runtime)) {
        const blocks: Record<string, Any> = target.blocks?._blocks ?? {};
        const it: IndexedTarget = {
            id: String(target.id),
            name: target.isStage ? t('舞台') : String(target.getName?.() ?? target.sprite?.name ?? ''),
            isStage: !!target.isStage,
            sceneName: scene.of(target),
            target,
            stage: stageOf(runtime, target),
            container: target.blocks,
            blocks,
            real: [],
            tops: [],
            variables: target.variables ?? {},
            costumeNames: namesOf(target.getCostumes?.() ?? target.sprite?.costumes),
            soundNames: namesOf(target.getSounds?.() ?? target.sprite?.sounds)
        };
        for (const id of Object.keys(blocks)) {
            const block = blocks[id];
            if (!block || block.shadow) {
                continue;
            }
            const opcode = String(block.opcode ?? '');
            const entry: IndexedBlock = {id, opcode, block, targetId: it.id};
            it.real.push(entry);
            if (!block.parent) {
                it.tops.push(entry);
            }
            if (opcode === 'procedures_definition') {
                const proto = block.inputs?.custom_block?.block ? blocks[block.inputs.custom_block.block] : null;
                const proccode = proto?.mutation?.proccode;
                if (proccode !== undefined) {
                    const key = String(proccode);
                    const list = definitions.get(key) ?? [];
                    list.push({
                        proccode: key, targetId: it.id, blockId: id,
                        isGlobal: String(proto?.mutation?.isglobal) === 'true'
                    });
                    definitions.set(key, list);
                }
            } else if (opcode.startsWith('procedures_call')) {
                const proccode = block.mutation?.proccode;
                if (proccode !== undefined) {
                    calls.push({proccode: String(proccode), targetId: it.id, blockId: id});
                }
            } else if (opcode === 'event_broadcast' || opcode === 'event_broadcastandwait') {
                const name = literalBroadcastOf(block, blocks);
                if (name !== null) {
                    const key = broadcastKey(name);
                    const list = senders.get(key) ?? [];
                    list.push({name, targetId: it.id, blockId: id});
                    senders.set(key, list);
                }
            } else if (opcode === 'event_whenbroadcastreceived') {
                const field = block.fields?.BROADCAST_OPTION;
                if (field && field.value !== undefined) {
                    const name = String(field.value);
                    const key = broadcastKey(name);
                    const list = receivers.get(key) ?? [];
                    list.push({name, targetId: it.id, blockId: id});
                    receivers.set(key, list);
                }
            }
        }
        targets.push(it);
        byTargetId.set(it.id, it);
    }

    const extOpcodes = extensionOpcodes(runtime);
    const primitives: Record<string, Any> = runtime._primitives ?? {};
    const hats: Record<string, Any> = runtime._hats ?? {};
    const manager = (engine.vm as Any)?.extensionManager;
    return {
        targets,
        byTargetId,
        definitions,
        calls,
        senders,
        receivers,
        isHat: opcode => Object.prototype.hasOwnProperty.call(hats, opcode),
        isKnownOpcode: opcode =>
            Object.prototype.hasOwnProperty.call(primitives, opcode) ||
            Object.prototype.hasOwnProperty.call(hats, opcode) ||
            extOpcodes.has(opcode) || EDITOR_OPCODES.has(opcode),
        isExtensionLoaded: id => {
            try {
                return !!manager?.isExtensionLoaded?.(id);
            } catch {
                return false;
            }
        },
        multiScene: scene.multi
    };
};

/** 一块积木的人话，给结论的标题用；描述不出来就退回 opcode。 */
export const blockText = (target: IndexedTarget, block: Any): string => {
    try {
        const text = describeBlock(block, target.container);
        return text.length > 60 ? `${text.slice(0, 59)}…` : text;
    } catch {
        return String(block?.opcode ?? '');
    }
};

/** 谁的：多场景作品带上场景名。 */
export const whose = (target: IndexedTarget): string =>
    target.sceneName ? `${target.sceneName} · ${target.name}` : target.name;

/** 沿 next 走完一段脚本（循环，不递归：几千块一条链会爆栈）。 */
export const stackLength = (blocks: Record<string, Any>, firstId: string): number => {
    let n = 0;
    let cur = blocks[firstId];
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id ?? '')) {
        seen.add(cur.id ?? '');
        n += 1;
        cur = cur.next ? blocks[cur.next] : null;
    }
    return n;
};
