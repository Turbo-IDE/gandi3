/**
 * 广播没人接 / 接收没人发。名字不分大小写（运行时匹配也不分）。
 *
 * 发的那头用的是非影子块（拼出来的名字）时算不出来，整条广播就不查：这种作品里
 * 「没人发」多半是误报。
 */
import {t, tm} from '@/i18n';
import {whose} from '../index';
import type {LintFinding, LintRule, ProjectIndex} from '../types';

/** 有没有哪块广播积木是动态拼名字的；有的话「没人发」就不可靠。 */
const hasDynamicSender = (index: ProjectIndex): boolean => {
    for (const target of index.targets) {
        for (const {block, opcode} of target.real) {
            if (opcode !== 'event_broadcast' && opcode !== 'event_broadcastandwait') {
                continue;
            }
            const input = block.inputs?.BROADCAST_INPUT;
            if (input?.block && input.block !== input.shadow) {
                return true;
            }
        }
    }
    return false;
};

export const broadcasts: LintRule = {
    id: 'broadcast',
    name: tm('广播没人接 / 没人发'),
    description: tm('无脚本接收的广播，以及无广播发送的「当接收到」'),
    severity: 'warning',
    run: index => {
        const out: LintFinding[] = [];
        for (const [key, list] of index.senders) {
            if (index.receivers.has(key)) {
                continue;
            }
            const first = list[0];
            const target = index.byTargetId.get(first.targetId);
            if (!target) {
                continue;
            }
            out.push({
                id: `broadcast:unheard:${key}`,
                rule: 'broadcast',
                severity: 'warning',
                targetId: target.id,
                targetName: target.name,
                sceneName: target.sceneName,
                title: list.length > 1
                    ? t('广播「{name}」在 {n} 处发送，无脚本接收', {name: first.name, n: list.length})
                    : t('{who} 发送的广播「{name}」无脚本接收', {who: whose(target), name: first.name}),
                advice: t('没有「当接收到 {name}」的脚本，该广播不会产生任何效果。请检查接收端选择的名称是否有误。', {name: first.name}),
                blockId: first.blockId
            });
        }
        const dynamic = hasDynamicSender(index);
        for (const [key, list] of index.receivers) {
            if (index.senders.has(key) || dynamic) {
                continue;
            }
            for (const use of list) {
                const target = index.byTargetId.get(use.targetId);
                if (!target) {
                    continue;
                }
                out.push({
                    id: `broadcast:unsent:${use.targetId}:${use.blockId}`,
                    rule: 'broadcast',
                    severity: 'warning',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: t('{who} 的「当接收到 {name}」没有对应的广播发送', {who: whose(target), name: use.name}),
                    advice: t('此脚本不会启动。请添加「广播 {name}」，或将接收的名称改为已有的广播。', {name: use.name}),
                    blockId: use.blockId
                });
            }
        }
        return out;
    }
};
