/**
 * VM 不认识的 opcode：扩展没装（作品打开时变成灰色占位块），或者装了的扩展里没有这块。
 *
 * 判据和 blocks/placeholders 一样是「有没有定义」，只是这里问的是 VM（原语表、帽子表、
 * 扩展注册的 _blockInfo），不是 Blockly.Blocks。原生类别（motion / looks …）里认不出的
 * 不报：那是版本差异，不是缺扩展。同一个扩展只报一条，指向第一块。
 */
import {t, tm} from '@/i18n';
import {extensionOf} from '@/blocks/placeholders';
import {whose} from '../index';
import type {LintFinding, LintRule} from '../types';

const CORE = new Set(['motion', 'looks', 'sound', 'event', 'control', 'sensing', 'operator', 'data', 'procedures', 'argument', 'math', 'text', 'colour', 'note']);

export const missingExtensions: LintRule = {
    id: 'missing-extension',
    name: tm('缺扩展的积木'),
    description: tm('积木所属的扩展未加入作品'),
    severity: 'error',
    run: index => {
        const out: LintFinding[] = [];
        const seen = new Map<string, number>();
        for (const target of index.targets) {
            for (const {id, opcode} of target.real) {
                if (!opcode || index.isKnownOpcode(opcode)) {
                    continue;
                }
                const ext = extensionOf(opcode);
                if (CORE.has(ext)) {
                    continue;
                }
                const key = `${target.id}:${ext}`;
                const n = (seen.get(key) ?? 0) + 1;
                seen.set(key, n);
                if (n > 1) {
                    const prev = out.find(f => f.id === `missing-extension:${key}`);
                    if (prev) {
                        prev.title = t('{who} 有 {n} 块来自「{ext}」扩展的积木，该扩展未安装', {who: whose(target), n, ext});
                    }
                    continue;
                }
                const loaded = index.isExtensionLoaded(ext);
                out.push({
                    id: `missing-extension:${key}`,
                    rule: 'missing-extension',
                    severity: 'error',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: loaded
                        ? t('{who} 的「{opcode}」在扩展「{ext}」中不存在', {who: whose(target), opcode, ext})
                        : t('{who} 有来自「{ext}」扩展的积木，该扩展未安装', {who: whose(target), ext}),
                    advice: loaded
                        ? t('已安装的扩展可能不是作品所需的版本。运行时将跳过。')
                        : t('这些积木目前为灰色占位块，运行时将跳过。在扩展库中安装「{ext}」后将自动恢复。', {ext}),
                    blockId: id
                });
            }
        }
        return out;
    }
};
