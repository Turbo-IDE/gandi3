/**
 * 「跳出循环」「跳过本次循环」没有放在循环里：运行时什么都不做。
 *
 * 规则和 VM 一致（scratch-vm Thread.exitLoop / jsgen 的 loopExits）：只认语法上包住它
 * 的循环，可以跨过「如果」；碰到自制积木的定义、C 型自制积木的身体就停。扩展的
 * 积木有 C 口时不知道是不是循环，按「可能是」放过，不报。
 */
import {t, tm} from '@/i18n';
import {blockText, whose} from '../index';
import type {Any, LintFinding, LintRule} from '../types';

const LOOPS = new Set([
    'control_repeat', 'control_forever', 'control_repeat_until', 'control_while', 'control_for_each'
]);

/** 原生积木的 opcode；别的都是扩展的。 */
const CORE_OPCODE = /^(control|operator|looks|motion|sound|sensing|event|data|procedures|argument)_/;

/** 身体是函数边界的积木：里面的跳出跳不到外面去。 */
const BOUNDARIES = new Set(['procedures_definition', 'procedures_call', 'procedures_call_with_return']);

/** `child` 在 `parent` 的哪个输入里；是 parent 的下一块就返回 null。 */
const inputOf = (parent: Any, childId: string): string | null => {
    const inputs = parent.inputs ?? {};
    for (const name of Object.keys(inputs)) {
        if (inputs[name] && inputs[name].block === childId) {
            return name;
        }
    }
    return null;
};

/** 往上找：是不是有一个循环的 C 口包住了它。 */
const insideLoop = (blocks: Record<string, Any>, start: Any, isKnown: (opcode: string) => boolean): boolean => {
    let child = start;
    for (let depth = 0; depth < 1000 && child && child.parent; depth++) {
        const parent = blocks[child.parent];
        if (!parent) {
            return false;
        }
        const input = inputOf(parent, child.id);
        if (input !== null && /^SUBSTACK/.test(input)) {
            if (LOOPS.has(parent.opcode)) {
                return true;
            }
            if (BOUNDARIES.has(parent.opcode)) {
                return false;
            }
            // 扩展的 C 形积木（或者缺了的扩展）：可能是循环，不冤枉它
            if (!isKnown(parent.opcode) || !CORE_OPCODE.test(parent.opcode)) {
                return true;
            }
        }
        if (BOUNDARIES.has(parent.opcode)) {
            return false;
        }
        child = parent;
    }
    return false;
};

export const loopExit: LintRule = {
    id: 'loop-exit',
    name: tm('跳出循环不在循环内'),
    description: tm('「跳出循环」「跳过本次循环」不在循环内，运行时无效果'),
    severity: 'warning',
    run: index => {
        const out: LintFinding[] = [];
        for (const target of index.targets) {
            for (const {id, opcode, block} of target.real) {
                if (opcode !== 'control_break' && opcode !== 'control_continue') {
                    continue;
                }
                if (insideLoop(target.blocks, block, index.isKnownOpcode)) {
                    continue;
                }
                out.push({
                    id: `loop-exit:${target.id}:${id}`,
                    rule: 'loop-exit',
                    severity: 'warning',
                    targetId: target.id,
                    targetName: target.name,
                    sceneName: target.sceneName,
                    title: t('{who} 的「{block}」不在循环内', {who: whose(target), block: blockText(target, block)}),
                    advice: t('它只作用于外层循环，且无法跨越自制积木的定义。请将其放入「重复执行」等循环内，或将其删除。'),
                    blockId: id
                });
            }
        }
        return out;
    }
};
