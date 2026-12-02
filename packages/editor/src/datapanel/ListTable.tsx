/**
 * 列表的表格视图：每项按分隔符拆成几列，或者每项都是同样结构的 JSON 时按键出列。
 *
 * 表头点一下排序（只影响显示，列表本身不动），每列一个筛选框（包含、=x、>x、<x）。筛选和排序
 * 分片做（listJobs.orderJob），做完换一张行号表；没筛没排时不建表，直接按下标画。
 * 单元格双击改，写回原来那一项：分隔符的照原分隔符拼回去，JSON 的按原格式写回。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {t, tm} from '@/i18n';
import {useVirtualRows} from '@/ui/useVirtualRows';
import type {Entry} from './model';
import {editList, isNumeric, toNumber, variableOf} from './source';
import {type Job, runSliced} from './tick';
import {type ColumnFilter, orderJob, parseFilter} from './listJobs';
import {stringifyLike, tryParse, type Json} from './json';
import {fmtCount} from './summary';
import {useVisibleTick} from './ListText';

const ROW_PX = 24;
const COL_MIN = 80;

export type Split =
    | {mode: 'none'}
    | {mode: 'delim'; delim: string}
    | {mode: 'json'; keys: string[]};

type SplitChoice = 'auto' | ',' | '|' | ' ' | '\t' | 'custom' | 'json';

const CHOICES: {id: SplitChoice; label: string}[] = [
    {id: 'auto', label: tm('自动')},
    {id: ',', label: tm('逗号')},
    {id: '|', label: tm('竖线')},
    {id: ' ', label: tm('空格')},
    {id: '\t', label: tm('Tab')},
    {id: 'custom', label: tm('自定义')},
    {id: 'json', label: tm('JSON 键')}
];

const SAMPLE = 60;

/** 抽前几十项猜怎么拆：都是同一组键的 JSON 对象就按键；某个分隔符在八成以上的项里都有就按它。 */
export const detectSplit = (list: unknown[]): Split => {
    const sample = list.slice(0, SAMPLE);
    if (sample.length === 0) {
        return {mode: 'none'};
    }
    const keys = jsonKeysOf(sample);
    if (keys) {
        return {mode: 'json', keys};
    }
    for (const delim of ['\t', '|', ',', ' ']) {
        const hits = sample.filter(v => typeof v === 'string' && v.includes(delim)).length;
        if (hits >= sample.length * 0.8) {
            return {mode: 'delim', delim};
        }
    }
    return {mode: 'none'};
};

/** 每一项都是 JSON 对象、键一样（先后可以不同）时返回键；否则 null。 */
const jsonKeysOf = (sample: unknown[]): string[] | null => {
    let keys: string[] | null = null;
    for (const v of sample) {
        const parsed = tryParse(v);
        if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
            return null;
        }
        const k = Object.keys(parsed.value);
        if (!keys) {
            keys = k;
        } else if (k.length !== keys.length || !k.every(x => keys!.includes(x))) {
            return null;
        }
    }
    return keys;
};

/** 看得见的那几十行反复取，JSON 解析结果按原字符串缓存一小份。 */
const parsedCache = new Map<string, Record<string, Json> | null>();
const parsedOf = (v: unknown): Record<string, Json> | null => {
    if (typeof v !== 'string') {
        return null;
    }
    const hit = parsedCache.get(v);
    if (hit !== undefined) {
        return hit;
    }
    const p = tryParse(v);
    const obj = p.ok && p.value && typeof p.value === 'object' && !Array.isArray(p.value) ? p.value as Record<string, Json> : null;
    if (parsedCache.size > 2000) {
        parsedCache.clear();
    }
    parsedCache.set(v, obj);
    return obj;
};

const cellText = (v: Json | undefined): string => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export const cellsOf = (split: Split, v: unknown): string[] => {
    if (split.mode === 'json') {
        const obj = parsedOf(v);
        return split.keys.map(k => cellText(obj?.[k]));
    }
    const s = typeof v === 'string' ? v : String(v);
    return split.mode === 'delim' ? s.split(split.delim) : [s];
};

/** 改一格之后整项怎么写回。 */
const withCell = (split: Split, v: unknown, col: number, draft: string): unknown => {
    if (split.mode === 'json') {
        const p = tryParse(v);
        if (!p.ok || !p.value || typeof p.value !== 'object' || Array.isArray(p.value)) {
            return v;
        }
        const key = split.keys[col];
        const was = (p.value as Record<string, Json>)[key];
        // 原来是数字、输入的也像数字就还是数字；原来是字符串就保持字符串
        const next: Json = typeof was === 'number' && isNumeric(draft) ? toNumber(draft)
            : typeof was === 'boolean' && (draft === 'true' || draft === 'false') ? draft === 'true'
                : (was !== null && typeof was === 'object') ? (tryParse(draft).ok ? JSON.parse(draft) as Json : draft) : draft;
        return stringifyLike({...(p.value as Record<string, Json>), [key]: next}, v as string);
    }
    if (split.mode === 'delim') {
        const parts = String(v).split(split.delim);
        while (parts.length <= col) {
            parts.push('');
        }
        parts[col] = draft;
        return parts.join(split.delim);
    }
    return isNumeric(draft) && typeof v === 'number' ? toNumber(draft) : draft;
};

interface ColStats {
    n: number;
    numeric: number;
    min: number;
    max: number;
    sum: number;
}

/** 表格的设置按列表记住，换一项再回来还在。 */
const memo = new Map<string, {choice: SplitChoice; custom: string}>();

const ListTable: React.FC<{entry: Entry; token: string; editable: boolean; onSplit?: (s: Split) => void}> = ({entry, token, editable, onSplit}) => {
    const list: unknown[] = (variableOf(entry)?.value as unknown[]) ?? [];
    const n = list.length;
    const saved = memo.get(entry.key) ?? {choice: 'auto' as SplitChoice, custom: ';'};
    const [choice, setChoice] = useState<SplitChoice>(saved.choice);
    const [custom, setCustom] = useState(saved.custom);
    useEffect(() => {
        memo.set(entry.key, {choice, custom});
    }, [entry.key, choice, custom]);

    // 自动的那一档只在换列表、或者列表从空变成有东西时重猜，免得作品一跑列一直跳
    const detected = useMemo(() => detectSplit(list), [entry.key, n === 0]); // eslint-disable-line react-hooks/exhaustive-deps
    const jsonKeys = useMemo(() => jsonKeysOf(list.slice(0, SAMPLE)), [entry.key, n === 0]); // eslint-disable-line react-hooks/exhaustive-deps
    const split: Split = useMemo(() => {
        if (choice === 'auto') {
            return detected;
        }
        if (choice === 'json') {
            return jsonKeys ? {mode: 'json', keys: jsonKeys} : {mode: 'none'};
        }
        const delim = choice === 'custom' ? custom : choice;
        return delim ? {mode: 'delim', delim} : {mode: 'none'};
    }, [choice, custom, detected, jsonKeys]);
    useEffect(() => onSplit?.(split), [split, onSplit]);

    const columns = useMemo(() => {
        if (split.mode === 'json') {
            return split.keys;
        }
        if (split.mode === 'none') {
            return [t('值')];
        }
        let most = 1;
        for (let i = 0; i < Math.min(n, 200); i++) {
            most = Math.max(most, cellsOf(split, list[i]).length);
        }
        return Array.from({length: Math.min(most, 64)}, (_, i) => t('列 {n}', {n: i + 1}));
    }, [split, entry.key, token]); // eslint-disable-line react-hooks/exhaustive-deps

    const [sort, setSort] = useState<{col: number; dir: 1 | -1} | null>(null);
    const [filterText, setFilterText] = useState<string[]>([]);
    useEffect(() => {
        setSort(null);
        setFilterText([]);
    }, [entry.key, split]);
    const filters = useMemo(() => {
        const m = new Map<number, ColumnFilter>();
        filterText.forEach((s, c) => {
            const f = parseFilter(s ?? '');
            if (f && c < columns.length) {
                m.set(c, f);
            }
        });
        return m;
    }, [filterText, columns.length]);

    const [order, setOrder] = useState<Int32Array | null>(null);
    const [busy, setBusy] = useState(false);
    const job = useRef<Job | null>(null);
    useEffect(() => {
        job.current?.cancel();
        if (filters.size === 0 && !sort) {
            setOrder(null);
            setBusy(false);
            return;
        }
        setBusy(true);
        const timer = window.setTimeout(() => {
            const v = (variableOf(entry)?.value as unknown[]) ?? [];
            job.current = orderJob(v.length, (i, c) => cellsOf(split, v[i])[c] ?? '', filters, sort, o => {
                setOrder(o);
                setBusy(false);
            });
        }, 200);
        return () => {
            window.clearTimeout(timer);
            job.current?.cancel();
        };
    }, [filters, sort, split, token, entry]);

    /* 每列的数字统计：分片扫一遍，内容变了重扫。 */
    const [colStats, setColStats] = useState<ColStats[] | null>(null);
    useEffect(() => {
        const v = (variableOf(entry)?.value as unknown[]) ?? [];
        const stats: ColStats[] = columns.map(() => ({n: 0, numeric: 0, min: Infinity, max: -Infinity, sum: 0}));
        let i = 0;
        const timer = window.setTimeout(() => {
            job2.current = runSliced(until => {
                while (i < v.length) {
                    const cells = cellsOf(split, v[i++]);
                    for (let c = 0; c < stats.length; c++) {
                        const s = cells[c];
                        if (s === undefined || s === '') {
                            continue;
                        }
                        const st = stats[c];
                        st.n++;
                        if (isNumeric(s)) {
                            const x = toNumber(s);
                            st.numeric++;
                            st.sum += x;
                            st.min = Math.min(st.min, x);
                            st.max = Math.max(st.max, x);
                        }
                    }
                    if ((i & 511) === 0 && performance.now() >= until) {
                        return false;
                    }
                }
                setColStats(stats);
                return true;
            });
        }, 300);
        const job2: {current: Job | null} = {current: null};
        return () => {
            window.clearTimeout(timer);
            job2.current?.cancel();
        };
    }, [columns, split, token, entry]);

    const rows = order ? order.length : n;
    // 和舞台上的列表监视器同一份定高虚拟滚动；表头不在滚动区里，滚动位置就是第一行的位置
    const virtual = useVirtualRows(rows, ROW_PX);
    const {start, end} = virtual;
    useVisibleTick(entry, start, end, order);

    const [editing, setEditing] = useState<{index: number; col: number; draft: string} | null>(null);
    const commit = (): void => {
        if (!editing) {
            return;
        }
        const {index, col, draft} = editing;
        setEditing(null);
        const before = cellsOf(split, list[index])[col] ?? '';
        if (draft !== before) {
            editList(entry, copy => {
                if (index < copy.length) {
                    copy[index] = withCell(split, copy[index], col, draft);
                }
            });
        }
    };

    const digits = String(Math.max(1, n)).length;
    const grid = `calc(${digits + 2}ch) ${columns.map(() => `minmax(calc(${COL_MIN}px * var(--g-ui, 1)), 1fr)`).join(' ')}`;
    const body: React.ReactNode[] = [];
    for (let r = start; r < end; r++) {
        const index = order ? order[r] : r;
        const cells = cellsOf(split, list[index]);
        body.push(
            // 按「第几个位置」给 key 而不是按行号：滚动时 React 复用这几十个格子、只换字，不整行拆了重建
            <div key={r % 256} ref={r === start ? virtual.measure : undefined} className="gdp-trow" style={{top: virtual.top(r), gridTemplateColumns: grid}}>
                <span className="gdp-lidx">{index + 1}</span>
                {columns.map((_, c) => (
                    editing && editing.index === index && editing.col === c ? (
                        <input
                            key={c}
                            className="gdp-cell-input"
                            autoFocus
                            value={editing.draft}
                            onChange={e => setEditing({...editing, draft: e.target.value})}
                            onBlur={commit}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    commit();
                                } else if (e.key === 'Escape') {
                                    setEditing(null);
                                }
                            }}
                        />
                    ) : (
                        <span
                            key={c}
                            className={`gdp-tcell${isNumeric(cells[c]) ? ' is-num' : ''}`}
                            title={(cells[c] ?? '').length > 30 ? cells[c] : undefined}
                            onDoubleClick={() => editable && setEditing({index, col: c, draft: cells[c] ?? ''})}
                        >{(cells[c] ?? '').slice(0, 300)}</span>
                    )
                ))}
            </div>
        );
    }

    const fmt = (x: number): string => (Number.isInteger(x) ? x.toLocaleString() : x.toLocaleString(undefined, {maximumFractionDigits: 3}));

    return (
        <div className="gdp-table-view">
            <div className="gdp-ltools">
                <span className="gdp-tool-label">{t('拆分')}</span>
                <div className="gdp-seg" role="radiogroup">
                    {CHOICES.filter(c => c.id !== 'json' || jsonKeys).map(c => (
                        <button
                            key={c.id}
                            role="radio"
                            aria-checked={choice === c.id}
                            className={choice === c.id ? 'is-on' : ''}
                            onClick={() => setChoice(c.id)}
                        >{t(c.label)}</button>
                    ))}
                </div>
                {choice === 'custom' ? (
                    <input className="gdp-small-input gdp-delim" value={custom} maxLength={8} onChange={e => setCustom(e.target.value)} />
                ) : null}
                <span className="gdp-spacer" />
                {busy ? <span className="gdp-hitcount">{t('整理中…')}</span>
                    : order ? <span className="gdp-hitcount">{t('显示 {k} / {n} 项', {k: fmtCount(order.length), n: fmtCount(n)})}</span> : null}
            </div>
            <div className="gdp-tscroll">
                <div className="gdp-tinner" style={{minWidth: `calc(${digits + 2}ch + ${columns.length * COL_MIN}px * var(--g-ui, 1))`}}>
                <div className="gdp-thead" style={{gridTemplateColumns: grid}}>
                    <span className="gdp-lidx">#</span>
                    {columns.map((name, c) => (
                        <button
                            key={c}
                            className={`gdp-th${sort?.col === c ? (sort.dir === 1 ? ' is-asc' : ' is-desc') : ''}`}
                            onClick={() => setSort(s => (!s || s.col !== c ? {col: c, dir: 1} : s.dir === 1 ? {col: c, dir: -1} : null))}
                            title={t('点击排序（只影响显示）')}
                        >{name}</button>
                    ))}
                </div>
                <div className="gdp-tfilter" style={{gridTemplateColumns: grid}}>
                    <span />
                    {columns.map((_, c) => (
                        <input
                            key={c}
                            className="gdp-small-input"
                            placeholder={t('筛选')}
                            value={filterText[c] ?? ''}
                            title={t('包含文字，或 =x、>x、<x')}
                            onChange={e => {
                                const next = [...filterText];
                                next[c] = e.target.value;
                                setFilterText(next);
                            }}
                        />
                    ))}
                </div>
                <div className="gdp-tbody" ref={virtual.scroller} onScroll={virtual.onScroll}>
                    <div style={{height: virtual.space, position: 'relative'}}>{body}</div>
                </div>
                </div>
            </div>
            {colStats ? (
                <div className="gdp-tfoot" style={{gridTemplateColumns: grid}}>
                    <span />
                    {columns.map((_, c) => {
                        const s = colStats[c];
                        return (
                            <span key={c} className="gdp-tstat">
                                {s && s.numeric > 0 && s.numeric === s.n
                                    ? t('最小 {min} · 最大 {max} · 平均 {avg}', {min: fmt(s.min), max: fmt(s.max), avg: fmt(s.sum / s.numeric)})
                                    : s ? t('{n} 个值', {n: fmtCount(s.n)}) : ''}
                            </span>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
};

export default ListTable;
