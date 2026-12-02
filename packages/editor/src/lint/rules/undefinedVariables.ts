/**
 * 变量 / 列表字段指向的 id 既不在本角色、也不在它该看的舞台上。
 *
 * 运行时会临时造一个空的顶上，值永远是 0 / 空，很难看出来。
 */
import {t, tm} from '@/i18n';
import {blockText, whose} from '../index';
import type {Any, LintFinding, LintRule} from '../types';

const FIELDS = ['VARIABLE', 'LIST'];

const kindOf = (field: string): string => (field === 'LIST' ? t('列表') : t('变量'));

export const undefinedVariables: LintRule = {
    id: 'undefined-variable',
    name: tm('未定义的变量 / 列表'),
    description: tm('积木用到的变量或列表在本角色和舞台上都不存在'),
    severity: 'error',
    run: index => {
        const out: LintFinding[] = [];
        for (const target of index.targets) {
            const stageVars: Record<string, Any> = target.stage?.variables ?? {};
            for (const {id, block} of target.real) {
                const fields = block.fields ?? {};
                for (const name of FIELDS) {
                    const field = fields[name];
                    if (!field || !field.id) {
                        continue;
                    }
                    if (target.variables[field.id] || stageVars[field.id]) {
                        continue;
                    }
                    const label = String(field.value ?? '');
                    out.push({
                        id: `undefined-variable:${target.id}:${id}:${name}`,
                        rule: 'undefined-variable',
                        severity: 'error',
                        targetId: target.id,
                        targetName: target.name,
                        sceneName: target.sceneName,
                        title: t('{who} 的「{block}」用了不存在的{kind}「{name}」', {
                            who: whose(target), block: blockText(target, block), kind: kindOf(name), name: label
                        }),
                        advice: t('本角色和舞台上都不存在该{kind}，可能是脚本复制自其他作品，或该{kind}已被删除。请在积木上重新选择，或新建同名项。', {kind: kindOf(name)}),
                        blockId: id,
                        varKind: name === 'LIST' ? 'list' : 'variable',
                        varName: label
                    });
                }
            }
        }
        return out;
    }
};
