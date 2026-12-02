/**
 * 定义了、没人调用的自制积木。本地的只看本角色，全局的看整个作品。
 */
import {t, tm} from '@/i18n';
import {whose} from '../index';
import type {LintFinding, LintRule} from '../types';

export const uncalledProcedures: LintRule = {
    id: 'uncalled-procedure',
    name: tm('从未被调用的自制积木'),
    description: tm('已定义但作品中从未调用的自制积木'),
    severity: 'hint',
    run: index => {
        const out: LintFinding[] = [];
        const callers = new Map<string, Set<string>>();
        for (const call of index.calls) {
            const set = callers.get(call.proccode) ?? new Set<string>();
            set.add(call.targetId);
            callers.set(call.proccode, set);
        }
        for (const defs of index.definitions.values()) {
            for (const def of defs) {
                const who = callers.get(def.proccode);
                if (who && (def.isGlobal || who.has(def.targetId))) {
                    continue;
                }
                const target = index.byTargetId.get(def.targetId);
                if (!target) {
                    continue;
                }
                out.push({
                    id: `uncalled-procedure:${def.targetId}:${def.blockId}`,
                    rule: 'uncalled-procedure',
                    severity: 'hint',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: def.isGlobal
                        ? t('{who} 的全局积木「{name}」在作品中从未被调用', {who: whose(target), name: def.proccode})
                        : t('{who} 的自制积木「{name}」没有被调用', {who: whose(target), name: def.proccode}),
                    advice: t('不影响运行。如不再需要，可删除该定义以减小作品体积、精简积木栏。'),
                    blockId: def.blockId
                });
            }
        }
        return out;
    }
};
