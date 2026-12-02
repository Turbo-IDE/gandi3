/**
 * 列表上要扫一整遍的活：统计、搜索、表格的排序和筛选。都分片做（tick.ts 的 runSliced），
 * 二十万项也不卡主线程；新的一次开始前取消上一次。
 */
import {runSliced, type Job} from './tick';
import {isNumeric, toNumber} from './source';

export interface ListStats {
    count: number;
    /** 估算的内存占用（字节）：字符串按 UTF-16 两字节一字，外加每项一点开销。 */
    bytes: number;
    numeric: number;
    min: number;
    max: number;
    sum: number;
    distinct: number;
}

/** 每一项在 V8 里大致多占的那一点（指针、字符串头）。只是估个量级。 */
const ITEM_OVERHEAD = 16;

const textOf = (v: unknown): string => (typeof v === 'string' ? v : String(v));

export const statsJob = (values: (i: number) => unknown, count: number, done: (s: ListStats) => void): Job => {
    const s: ListStats = {count, bytes: 0, numeric: 0, min: Infinity, max: -Infinity, sum: 0, distinct: 0};
    const seen = new Set<string>();
    let i = 0;
    return runSliced(until => {
        while (i < count) {
            const v = values(i++);
            if (typeof v === 'number') {
                s.bytes += 8 + ITEM_OVERHEAD;
            } else {
                s.bytes += textOf(v).length * 2 + ITEM_OVERHEAD;
            }
            if (isNumeric(v)) {
                const x = toNumber(v);
                s.numeric++;
                s.sum += x;
                if (x < s.min) {
                    s.min = x;
                }
                if (x > s.max) {
                    s.max = x;
                }
            }
            seen.add(typeof v === 'string' ? v : `\u0000${String(v)}`);
            if ((i & 1023) === 0 && performance.now() >= until) {
                return false;
            }
        }
        s.distinct = seen.size;
        done(s);
        return true;
    });
};

/** 搜到的位置最多记这么多；再多就只说「超过」。 */
export const SEARCH_CAP = 100000;

export const searchJob = (values: (i: number) => unknown, count: number, needle: string,
    done: (hits: number[], capped: boolean) => void): Job => {
    const q = needle.toLowerCase();
    const hits: number[] = [];
    let i = 0;
    return runSliced(until => {
        while (i < count) {
            const v = values(i);
            const s = typeof v === 'string' ? v : String(v);
            // 太长的项只看前一万字：一项几兆的文本逐项 toLowerCase 会把这一片拖得很长
            if ((s.length > 10000 ? s.slice(0, 10000) : s).toLowerCase().includes(q)) {
                hits.push(i);
                if (hits.length >= SEARCH_CAP) {
                    done(hits, true);
                    return true;
                }
            }
            i++;
            if ((i & 1023) === 0 && performance.now() >= until) {
                return false;
            }
        }
        done(hits, false);
        return true;
    });
};

export type FilterOp = 'contains' | '=' | '>' | '<';

export interface ColumnFilter {
    op: FilterOp;
    text: string;
}

/** 筛选框里打的字：`=x`、`>x`、`<x`，其余是「包含」。 */
export const parseFilter = (raw: string): ColumnFilter | null => {
    const s = raw.trim();
    if (!s) {
        return null;
    }
    const m = /^(=|>|<)\s*(.*)$/.exec(s);
    return m ? {op: m[1] as FilterOp, text: m[2]} : {op: 'contains', text: s};
};

const passes = (f: ColumnFilter, v: string): boolean => {
    if (f.op === 'contains') {
        return v.toLowerCase().includes(f.text.toLowerCase());
    }
    if (f.op === '=') {
        return isNumeric(v) && isNumeric(f.text) ? toNumber(v) === toNumber(f.text) : v.toLowerCase() === f.text.toLowerCase();
    }
    if (!isNumeric(f.text)) {
        // 比文字大小：按字典序，和 Scratch 的「>」对文本的做法一样
        return f.op === '>' ? v.toLowerCase() > f.text.toLowerCase() : v.toLowerCase() < f.text.toLowerCase();
    }
    if (!isNumeric(v)) {
        return false;
    }
    return f.op === '>' ? toNumber(v) > toNumber(f.text) : toNumber(v) < toNumber(f.text);
};

/**
 * 表格要显示哪几行、按什么顺序：先筛（分片），再排（一次 sort，二十万个数一百毫秒以内）。
 * `cell(i, c)` 取第 i 项第 c 列的文字。返回 null 表示不筛不排（显示全部、原顺序）。
 */
export const orderJob = (
    count: number, cell: (i: number, c: number) => string,
    filters: Map<number, ColumnFilter>, sort: {col: number; dir: 1 | -1} | null,
    done: (order: Int32Array | null) => void
): Job => {
    if (filters.size === 0 && !sort) {
        done(null);
        return {cancel: () => undefined};
    }
    const keep: number[] = [];
    const active = [...filters];
    let i = 0;
    return runSliced(until => {
        while (i < count) {
            if (active.every(([c, f]) => passes(f, cell(i, c)))) {
                keep.push(i);
            }
            i++;
            if ((i & 511) === 0 && performance.now() >= until) {
                return false;
            }
        }
        if (sort) {
            const keys = keep.map(r => cell(r, sort.col));
            /*
             * 大多数是数字就按数字排，夹在里面的几项文字（表头行、手打的备注）排在最后，
             * 升序降序都在最后；不然一项「p1」就让整列退回按字典序，「-240」排到「233」后面去。
             */
            let numericCount = 0;
            let filled = 0;
            for (const k of keys) {
                if (k !== '') {
                    filled++;
                    if (isNumeric(k)) {
                        numericCount++;
                    }
                }
            }
            const at = Int32Array.from(keep.keys());
            if (filled > 0 && numericCount >= filled * 0.8) {
                const nums = Float64Array.from(keys, k => (isNumeric(k) ? toNumber(k) : NaN));
                at.sort((a, b) => {
                    const x = nums[a];
                    const y = nums[b];
                    if (Number.isNaN(x) || Number.isNaN(y)) {
                        return Number.isNaN(x) === Number.isNaN(y) ? a - b : (Number.isNaN(x) ? 1 : -1);
                    }
                    return (x - y) * sort.dir || a - b;
                });
            } else {
                // Intl.Collator 比每次 localeCompare 快一个量级
                const collator = new Intl.Collator('zh-Hans-CN', {numeric: true});
                const order = Array.from(at).sort((a, b) => collator.compare(keys[a], keys[b]) * sort.dir || a - b);
                at.set(order);
            }
            done(Int32Array.from(at, k => keep[k]));
            return true;
        }
        done(Int32Array.from(keep));
        return true;
    });
};
