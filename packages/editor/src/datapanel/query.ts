/**
 * 左栏搜索框的写法：名字或值里有这段字，或者一个条件。
 *
 *   <0  >100  <=5  >=5     比大小（只对能当数字的值）
 *   =NaN                    值是 NaN
 *   空 / empty              空字符串、空列表
 *   =文本                   值恰好等于这段文本（不分大小写，和 Scratch 的「=」一样）
 *   其余                    名字或值里含这段字（不分大小写）
 *
 * 专为找异常值：「风速 <0」这种写法不支持——条件只看值，名字用分类折叠和普通搜索找。
 */
import {isNumeric, toNumber} from './source';

export type Query =
    | {kind: 'none'}
    | {kind: 'text'; text: string}
    | {kind: 'cmp'; op: '<' | '>' | '<=' | '>='; n: number}
    | {kind: 'nan'}
    | {kind: 'empty'}
    | {kind: 'eq'; text: string};

// 解析用的词，不是界面文案
const EMPTY_WORDS = ['空', 'empty', '=空', '=empty']; // @i18n-ignore

export const parseQuery = (raw: string): Query => {
    const s = raw.trim();
    if (!s) {
        return {kind: 'none'};
    }
    if (EMPTY_WORDS.includes(s.toLowerCase())) {
        return {kind: 'empty'};
    }
    if (/^=\s*nan$/i.test(s)) {
        return {kind: 'nan'};
    }
    const cmp = /^(<=|>=|<|>)\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(s);
    if (cmp) {
        return {kind: 'cmp', op: cmp[1] as '<' | '>' | '<=' | '>=', n: Number(cmp[2])};
    }
    if (s.startsWith('=') && s.length > 1) {
        return {kind: 'eq', text: s.slice(1).trim().toLowerCase()};
    }
    return {kind: 'text', text: s.toLowerCase()};
};

/** 一个标量值合不合条件（`text` 只比值，名字由调用方另比）。 */
export const valueMatches = (q: Query, v: unknown): boolean => {
    switch (q.kind) {
    case 'none':
        return true;
    case 'empty':
        return v === '' || (Array.isArray(v) && v.length === 0);
    case 'nan':
        return (typeof v === 'number' && Number.isNaN(v)) || v === 'NaN';
    case 'cmp': {
        if (!isNumeric(v)) {
            return false;
        }
        const x = toNumber(v);
        return q.op === '<' ? x < q.n : q.op === '>' ? x > q.n : q.op === '<=' ? x <= q.n : x >= q.n;
    }
    case 'eq':
        return typeof v !== 'object' && String(v).toLowerCase() === q.text;
    case 'text':
        return typeof v !== 'object' && String(v).toLowerCase().includes(q.text);
    }
    return false;
};

/** 名字也参与的只有普通文字搜索；条件只看值。 */
export const nameMatches = (q: Query, name: string): boolean =>
    q.kind === 'text' && name.toLowerCase().includes(q.text);
