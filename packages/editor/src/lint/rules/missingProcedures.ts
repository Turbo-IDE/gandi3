/**
 * 调用块的 proccode 在本角色里没有定义，也没有别的角色把它定义成全局积木。
 *
 * 查找的键只有 proccode，和 blocks/globalProcedures 一致。
 */
import {t, tm} from '@/i18n';
import {whose} from '../index';
import type {LintFinding, LintRule} from '../types';

export const missingProcedures: LintRule = {
    id: 'missing-procedure',
    name: tm('找不到定义的自制积木'),
    description: tm('调用的自制积木未在本角色中定义，也不是其他角色的全局积木'),
    severity: 'error',
    run: index => {
        const out: LintFinding[] = [];
        for (const call of index.calls) {
            const defs = index.definitions.get(call.proccode) ?? [];
            if (defs.some(d => d.targetId === call.targetId || d.isGlobal)) {
                continue;
            }
            const target = index.byTargetId.get(call.targetId);
            if (!target) {
                continue;
            }
            const elsewhere = defs.length ? index.byTargetId.get(defs[0].targetId) : null;
            out.push({
                id: `missing-procedure:${call.targetId}:${call.blockId}`,
                rule: 'missing-procedure',
                severity: 'error',
                targetId: target.id,
                targetName: target.name,
                sceneName: target.sceneName,
                title: t('{who} 调用了未定义的自制积木「{name}」', {who: whose(target), name: call.proccode}),
                advice: elsewhere
                    ? t('「{name}」仅在 {other} 中定义且不是全局积木，本角色无法调用。请将其改为全局积木，或在本角色中也定义一份。', {name: call.proccode, other: whose(elsewhere)})
                    : t('运行到此处不会有任何效果。请在本角色中定义该积木，或删除此调用块。'),
                blockId: call.blockId
            });
        }
        return out;
    }
};
