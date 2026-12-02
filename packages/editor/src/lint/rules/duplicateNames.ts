/**
 * 重名：角色自己的变量 / 列表和舞台上的同名（积木栏里两个一样的名字，选错了看不出来）；
 * 两个角色把同一个名字定义成全局积木（查找只按 proccode，排前面的赢，见 global-blocks.md）。
 */
import {t, tm} from '@/i18n';
import {whose} from '../index';
import type {Any, LintFinding, LintRule} from '../types';

const KIND: Record<string, string> = {'': tm('变量'), list: tm('列表')};

export const duplicateNames: LintRule = {
    id: 'duplicate-name',
    name: tm('重名'),
    description: tm('角色变量和全局变量同名，或两个角色定义了同名的全局积木'),
    severity: 'warning',
    run: index => {
        const out: LintFinding[] = [];
        for (const target of index.targets) {
            if (target.isStage || !target.stage) {
                continue;
            }
            const stageVars: Record<string, Any> = target.stage.variables ?? {};
            const globalNames = new Map<string, Any>();
            for (const id of Object.keys(stageVars)) {
                const v = stageVars[id];
                if (v && KIND[String(v.type ?? '')] !== undefined) {
                    globalNames.set(`${v.type ?? ''}\u0000${v.name}`, v);
                }
            }
            for (const id of Object.keys(target.variables)) {
                const v = target.variables[id];
                if (!v || KIND[String(v.type ?? '')] === undefined) {
                    continue;
                }
                if (!globalNames.has(`${v.type ?? ''}\u0000${v.name}`)) {
                    continue;
                }
                const kind = t(KIND[String(v.type ?? '')]);
                const use = target.real.find(b =>
                    (b.block.fields?.VARIABLE?.id === id) || (b.block.fields?.LIST?.id === id));
                out.push({
                    id: `duplicate-name:variable:${target.id}:${id}`,
                    rule: 'duplicate-name',
                    severity: 'warning',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: t('{who} 与舞台存在同名{kind}「{name}」', {who: whose(target), kind, name: String(v.name)}),
                    advice: t('积木栏中将出现两个同名项，无法区分；积木读取的是本角色的那一个。请重命名其中之一。'),
                    blockId: use?.id
                });
            }
        }
        for (const [proccode, defs] of index.definitions) {
            const globals = defs.filter(d => d.isGlobal);
            if (globals.length < 2) {
                continue;
            }
            const names = globals
                .map(d => index.byTargetId.get(d.targetId))
                .filter(Boolean)
                .map(x => whose(x as NonNullable<typeof x>));
            for (const def of globals.slice(1)) {
                const target = index.byTargetId.get(def.targetId);
                if (!target) {
                    continue;
                }
                out.push({
                    id: `duplicate-name:procedure:${def.targetId}:${def.blockId}`,
                    rule: 'duplicate-name',
                    severity: 'warning',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: t('全局积木「{name}」有 {n} 处定义：{list}', {name: proccode, n: globals.length, list: names.join('、')}),
                    advice: t('调用仅按名称匹配，始终指向排在前面的定义；修改任一定义，所有调用块都会受影响。请重命名其中之一。'),
                    blockId: def.blockId
                });
            }
        }
        return out;
    }
};
