/**
 * 切换到不存在的造型 / 背景 / 声音：影子菜单里的字面量不在那个角色的清单里。
 *
 * 只看影子菜单里的字面量；填了别的积木（拼名字、变量）的不查。纯数字的名字也不报：
 * 运行时找不到同名造型会按编号处理。背景的三个特殊项（下一个 / 上一个 / 随机）不算。
 */
import {t, tm} from '@/i18n';
import {blockText, whose} from '../index';
import type {Any, IndexedTarget, LintFinding, LintRule} from '../types';

interface Slot {
    input: string;
    kind: 'costume' | 'backdrop' | 'sound';
}

const SLOTS: Record<string, Slot> = {
    looks_switchcostumeto: {input: 'COSTUME', kind: 'costume'},
    looks_switchbackdropto: {input: 'BACKDROP', kind: 'backdrop'},
    looks_switchbackdroptoandwait: {input: 'BACKDROP', kind: 'backdrop'},
    sound_play: {input: 'SOUND_MENU', kind: 'sound'},
    sound_playuntildone: {input: 'SOUND_MENU', kind: 'sound'}
};

const BACKDROP_SPECIAL = new Set(['next backdrop', 'previous backdrop', 'random backdrop']);

const KIND_TEXT = {costume: tm('造型'), backdrop: tm('背景'), sound: tm('声音')};

const literalOf = (block: Any, blocks: Record<string, Any>, input: string): string | null => {
    const slot = block.inputs?.[input];
    if (!slot?.block || slot.block !== slot.shadow) {
        return null;
    }
    const inner = blocks[slot.block];
    if (!inner?.shadow || !inner.fields) {
        return null;
    }
    const first = Object.values(inner.fields)[0] as Any;
    return first && first.value !== undefined ? String(first.value) : null;
};

const namesFor = (target: IndexedTarget, index: {byTargetId: Map<string, IndexedTarget>}, kind: Slot['kind']): Set<string> | null => {
    if (kind === 'sound') {
        return target.soundNames;
    }
    if (kind === 'costume') {
        return target.costumeNames;
    }
    const stage = target.stage ? index.byTargetId.get(String(target.stage.id)) : null;
    return stage ? stage.costumeNames : null;
};

export const missingAssets: LintRule = {
    id: 'missing-asset',
    name: tm('切换到不存在的造型 / 声音'),
    description: tm('积木所选的造型、背景或声音已不在列表中'),
    severity: 'error',
    run: index => {
        const out: LintFinding[] = [];
        for (const target of index.targets) {
            for (const {id, opcode, block} of target.real) {
                const slot = SLOTS[opcode];
                if (!slot) {
                    continue;
                }
                const name = literalOf(block, target.blocks, slot.input);
                if (name === null || name === '' || /^\s*-?\d+(\.\d+)?\s*$/.test(name)) {
                    continue;
                }
                if (slot.kind === 'backdrop' && BACKDROP_SPECIAL.has(name)) {
                    continue;
                }
                const names = namesFor(target, index, slot.kind);
                if (!names || names.has(name)) {
                    continue;
                }
                const kind = t(KIND_TEXT[slot.kind]);
                out.push({
                    id: `missing-asset:${target.id}:${id}`,
                    rule: 'missing-asset',
                    severity: 'error',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: t('{who} 的「{block}」里的{kind}「{name}」不存在', {
                        who: whose(target), block: blockText(target, block), kind, name
                    }),
                    advice: slot.kind === 'sound'
                        ? t('运行到此处不会发声。该{kind}可能已被删除或重命名，请在积木上重新选择。', {kind})
                        : t('运行到此处时{kind}不会改变。该{kind}可能已被删除或重命名，请在积木上重新选择。', {kind}),
                    blockId: id
                });
            }
        }
        return out;
    }
};
