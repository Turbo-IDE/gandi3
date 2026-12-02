/**
 * 顶层脚本的第一块不是帽子也不是自制积木定义：永远不会自己跑。
 *
 * 单独一块、没有分支口的（散落的报告块、拆下来暂放的一块指令）不算；缺扩展的
 * opcode 不知道是不是帽子，也不算（那条由「缺扩展」报）。代码框只是视觉分组，
 * 框里的脚本一样查。
 */
import {t, tm} from '@/i18n';
import {blockText, stackLength, whose} from '../index';
import type {Any, LintFinding, LintRule} from '../types';

const hasBranch = (block: Any): boolean => {
    const inputs = block.inputs ?? {};
    for (const name of Object.keys(inputs)) {
        if (/^SUBSTACK/.test(name)) {
            return true;
        }
    }
    return false;
};

export const noHat: LintRule = {
    id: 'no-hat',
    name: tm('没有帽子的脚本'),
    description: tm('顶层脚本不是从帽子积木开始的，永远不会运行'),
    severity: 'warning',
    run: index => {
        const out: LintFinding[] = [];
        for (const target of index.targets) {
            for (const {id, opcode, block} of target.tops) {
                if (opcode === 'procedures_definition' || index.isHat(opcode) || !index.isKnownOpcode(opcode)) {
                    continue;
                }
                const length = stackLength(target.blocks, id);
                if (length < 2 && !hasBranch(block)) {
                    continue;
                }
                out.push({
                    id: `no-hat:${target.id}:${id}`,
                    rule: 'no-hat',
                    severity: 'warning',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: t('{who} 有一段 {n} 块、没有帽子的脚本，起始于「{block}」', {
                        who: whose(target), n: length, block: blockText(target, block)
                    }),
                    advice: t('没有帽子的脚本仅在点击时运行。请在顶部添加「当绿旗被点击」或「当接收到」；若已不需要，请删除。'),
                    blockId: id
                });
            }
        }
        return out;
    }
};
