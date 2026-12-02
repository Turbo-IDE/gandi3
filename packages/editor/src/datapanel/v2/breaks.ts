/**
 * 「被修改时暂停」：VM 调试器的数据断点（scratch-vm `engine/debugger.js` 的 `setDataBreakpoint`），
 * 和调试工作台「监视」页、断点页是同一张表，哪边设的哪边都看得见、都能删。
 *
 * 条件用搜索框的写法（`<0`、`>100`、`=NaN`、`空`、`=文本`），对新值判断；不写条件就是一改就停。
 * 断点表按变量 id 记，所以这里只给本体 / 舞台上的变量设（克隆体各自那一份不单独设）。
 */
import {engine} from '@/vm/engine';
import type {Entry} from '../model';
import {ownerOf, variableOf} from '../source';
import {parseQuery, valueMatches} from '../query';
import {withLogPaused} from './changelog';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const dbg = (): Any => (engine.vm as Any)?.runtime?.debugger ?? null;

/** 条件原文按变量 id 记（VM 那边只存函数）。 */
const conditions = new Map<string, string>();

export const breaksAvailable = (): boolean => typeof dbg()?.setDataBreakpoint === 'function';

export const isBreaking = (e: Entry): boolean => e.kind === 'var' && !!dbg()?.dataBreakpoints?.has?.(e.varId);

export const conditionOf = (e: Entry): string => (isBreaking(e) ? conditions.get(e.varId) ?? '' : '');

/** condition 为 null：有就拆、没有就装（不带条件）；为字符串：按这个条件装（空串是不带条件）。 */
export const toggleBreak = (e: Entry, condition: string | null): boolean => {
    const d = dbg();
    const owner = ownerOf(e);
    if (!d || !owner || e.kind !== 'var' || !variableOf(e)) {
        return false;
    }
    const on = isBreaking(e);
    withLogPaused(() => {
        if (on) {
            d.removeDataBreakpoint(e.varId);
            conditions.delete(e.varId);
        }
        if (on && condition === null) {
            return;
        }
        const text = (condition ?? '').trim();
        const q = parseQuery(text);
        const test = q.kind === 'none' ? undefined : (next: unknown) => valueMatches(q, next);
        d.setDataBreakpoint(owner, e.varId, test);
        if (text) {
            conditions.set(e.varId, text);
        }
    });
    return true;
};
