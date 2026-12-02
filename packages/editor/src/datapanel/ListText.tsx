/**
 * 列表的文本视图：一项一行，虚拟滚动，只画看得见的几十行。
 *
 * 能做的：跳到第 N 项、搜索并高亮（第 k / N 处，回车下一处）、单击选中（Shift 连选）、
 * 双击改、Delete 删、Ctrl+V 粘贴多行插到选中项后面。
 *
 * 看得见的那几行按节拍各读一次（useTicked），原地改了某一项也看得到；整张列表不复制。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {t} from '@/i18n';
import {useVirtualRows} from '@/ui/useVirtualRows';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import type {Entry} from './model';
import {editList, parseInput, variableOf} from './source';
import {useTicked, type Job} from './tick';
import {SEARCH_CAP, searchJob} from './listJobs';
import {fmtCount} from './summary';

const ROW_PX = 22;
/** 一行最多画这么多字，长文本悬停看全文。 */
const CELL_CHARS = 400;

const textOf = (v: unknown): string => (typeof v === 'string' ? v : String(v));

/**
 * 看得见的那几行的值拼成一串，按节拍比：原地改了某一项（「替换第 k 项」）也重画，只读这几十项。
 * `order` 给了就按它取（表格排过序时）。
 */
export const useVisibleTick = (entry: Entry, start: number, end: number, order?: Int32Array | null): void => {
    useTicked(() => {
        const v = variableOf(entry)?.value;
        if (!Array.isArray(v)) {
            return '';
        }
        let s = `${v.length}`;
        for (let r = start; r < end; r++) {
            const x = v[order ? order[r] : r];
            s += `\u0001${typeof x === 'string' && x.length > 64 ? `${x.slice(0, 64)}${x.length}` : x}`;
        }
        return s;
    }, [entry, start, end, order]);
};

/** 把一行文字按搜索词切开，命中的部分包进 <mark>。 */
const highlight = (text: string, needle: string): React.ReactNode => {
    if (!needle) {
        return text;
    }
    const lower = text.toLowerCase();
    const parts: React.ReactNode[] = [];
    let at = 0;
    let k = 0;
    for (;;) {
        const hit = lower.indexOf(needle, at);
        if (hit === -1) {
            break;
        }
        parts.push(text.slice(at, hit), <mark key={k++}>{text.slice(hit, hit + needle.length)}</mark>);
        at = hit + needle.length;
        if (k > 20) {
            break;
        }
    }
    parts.push(text.slice(at));
    return parts;
};

const ListText: React.FC<{entry: Entry; token: string; editable: boolean}> = ({entry, token, editable}) => {
    const list: unknown[] = (variableOf(entry)?.value as unknown[]) ?? [];
    const n = list.length;
    const box = useRef<HTMLDivElement | null>(null);
    const [sel, setSel] = useState<{anchor: number; focus: number} | null>(null);
    const [editing, setEditing] = useState<{index: number; draft: string} | null>(null);
    const [jump, setJump] = useState('');
    const [needle, setNeedle] = useState('');
    const [hits, setHits] = useState<{list: number[]; capped: boolean; at: number} | null>(null);
    const [searching, setSearching] = useState(false);

    // 定高虚拟滚动和舞台上的列表监视器共用一份（行高按画出来的行量，超大列表占位层封顶）
    const virtual = useVirtualRows(n, ROW_PX);
    const {scroller} = virtual;
    const bodyRef = useCallback((el: HTMLDivElement | null) => {
        box.current = el;
        scroller(el);
    }, [scroller]);
    const {start, end} = virtual;

    // 换了一个列表：回到顶上，选中和搜索都清掉
    useEffect(() => {
        setSel(null);
        setEditing(null);
        setHits(null);
        if (box.current) {
            box.current.scrollTop = 0;
        }
    }, [entry.key]);

    useVisibleTick(entry, start, end);

    /* ---- 搜索：分片扫，内容变了（token）重扫 ---- */
    const job = useRef<Job | null>(null);
    const q = needle.trim().toLowerCase();
    useEffect(() => {
        job.current?.cancel();
        if (!q) {
            setHits(null);
            setSearching(false);
            return;
        }
        setSearching(true);
        const timer = window.setTimeout(() => {
            const v = (variableOf(entry)?.value as unknown[]) ?? [];
            job.current = searchJob(i => v[i], v.length, q, (found, capped) => {
                setSearching(false);
                setHits(prev => ({list: found, capped, at: prev && prev.at < found.length ? prev.at : 0}));
            });
        }, 150);
        return () => {
            window.clearTimeout(timer);
            job.current?.cancel();
        };
    }, [q, token, entry]);

    const scrollTo = (index: number): void => virtual.reveal(index);

    const goHit = (delta: number): void => {
        if (!hits || hits.list.length === 0) {
            return;
        }
        const at = (hits.at + delta + hits.list.length) % hits.list.length;
        setHits({...hits, at});
        const index = hits.list[at];
        setSel({anchor: index, focus: index});
        scrollTo(index);
    };

    const goJump = (): void => {
        const k = Math.floor(Number(jump));
        if (k >= 1 && k <= n) {
            setSel({anchor: k - 1, focus: k - 1});
            scrollTo(k - 1);
            box.current?.focus();
        }
    };

    const range = useMemo(() => (sel ? [Math.min(sel.anchor, sel.focus), Math.max(sel.anchor, sel.focus)] : null), [sel]);

    const commitEdit = (): void => {
        if (!editing) {
            return;
        }
        const {index, draft} = editing;
        setEditing(null);
        if (draft !== textOf(list[index])) {
            editList(entry, copy => {
                if (index < copy.length) {
                    copy[index] = parseInput(draft);
                }
            });
        }
        box.current?.focus();
    };

    const removeSelected = async (): Promise<void> => {
        if (!range || !editable) {
            return;
        }
        const [a, b] = range;
        const count = b - a + 1;
        if (count > 1 && !await ask({
            title: t('删除 {n} 项？', {n: fmtCount(count)}), body: t('这一步无法撤销。'), okLabel: t('删除'), danger: true
        })) {
            return;
        }
        editList(entry, copy => {
            copy.splice(a, count);
        });
        const next = Math.min(a, n - count - 1);
        setSel(next >= 0 ? {anchor: next, focus: next} : null);
    };

    const onKey = (e: React.KeyboardEvent): void => {
        if (editing) {
            return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && range) {
            e.preventDefault();
            void removeSelected();
            return;
        }
        if (e.key === 'Enter' && range && editable) {
            e.preventDefault();
            setEditing({index: range[0], draft: textOf(list[range[0]])});
            return;
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n > 0) {
            e.preventDefault();
            const from = sel ? sel.focus : -1;
            const to = Math.max(0, Math.min(n - 1, from + (e.key === 'ArrowDown' ? 1 : -1)));
            setSel(e.shiftKey && sel ? {anchor: sel.anchor, focus: to} : {anchor: to, focus: to});
            scrollTo(to);
        }
    };

    const onPaste = (e: React.ClipboardEvent): void => {
        if (editing || !editable) {
            return;
        }
        const text = e.clipboardData.getData('text/plain');
        if (!text) {
            return;
        }
        e.preventDefault();
        const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
        const at = range ? range[1] + 1 : n;
        editList(entry, copy => {
            copy.splice(at, 0, ...lines.map(parseInput));
        });
        setSel({anchor: at, focus: at + lines.length - 1});
        toast.success(t('已插入 {n} 项', {n: fmtCount(lines.length)}));
    };

    const digits = String(Math.max(1, n)).length;
    const rows: React.ReactNode[] = [];
    const current = hits && hits.list.length > 0 ? hits.list[hits.at] : -1;
    // 正在改的那一行滚出视口也得留着（卸掉输入框就丢了焦点），放到 parked 的位置
    const drawn: number[] = [];
    for (let i = start; i < end; i++) {
        drawn.push(i);
    }
    if (editing && editing.index < n && (editing.index < start || editing.index >= end)) {
        drawn.push(editing.index);
    }
    for (const i of drawn) {
        const value = list[i];
        const text = textOf(value);
        const shown = text.length > CELL_CHARS ? `${text.slice(0, CELL_CHARS)}…` : text;
        const picked = !!range && i >= range[0] && i <= range[1];
        rows.push(
            <div
                key={i}
                className={`gdp-lrow${picked ? ' is-selected' : ''}${i === current ? ' is-hit' : ''}`}
                ref={i === start ? virtual.measure : undefined}
                style={{top: virtual.parked(i)}}
                onMouseDown={e => {
                    if (e.button !== 0) {
                        return;
                    }
                    setSel(e.shiftKey && sel ? {anchor: sel.anchor, focus: i} : {anchor: i, focus: i});
                }}
                onDoubleClick={() => editable && setEditing({index: i, draft: text})}
                title={text.length > CELL_CHARS || text.length > 60 ? text.slice(0, 2000) : undefined}
            >
                <span className="gdp-lidx" style={{width: `${digits + 1}ch`}}>{i + 1}</span>
                {editing?.index === i ? (
                    <input
                        className="gdp-cell-input"
                        autoFocus
                        value={editing.draft}
                        onChange={e => setEditing({index: i, draft: e.target.value})}
                        onBlur={commitEdit}
                        onMouseDown={e => e.stopPropagation()}
                        onKeyDown={e => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                                commitEdit();
                            } else if (e.key === 'Escape') {
                                setEditing(null);
                                box.current?.focus();
                            }
                        }}
                    />
                ) : (
                    <span className={`gdp-ltext${typeof value === 'number' ? ' is-num' : ''}${text === '' ? ' is-empty' : ''}`}>
                        {q ? highlight(shown, q) : shown}
                    </span>
                )}
            </div>
        );
    }

    return (
        <div className="gdp-ltext-view">
            <div className="gdp-ltools">
                <input
                    className="gdp-small-input gdp-jump"
                    inputMode="numeric"
                    placeholder={t('跳到第几项')}
                    value={jump}
                    onChange={e => setJump(e.target.value.replace(/[^\d]/g, ''))}
                    onKeyDown={e => e.key === 'Enter' && goJump()}
                />
                <input
                    type="search"
                    className="gdp-small-input gdp-lsearch"
                    placeholder={t('在列表中搜索')}
                    value={needle}
                    spellCheck={false}
                    onChange={e => setNeedle(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            goHit(e.shiftKey ? -1 : 1);
                        } else if (e.key === 'Escape') {
                            setNeedle('');
                        }
                    }}
                />
                {q ? (
                    <span className="gdp-hitcount">
                        {searching && !hits ? t('搜索中…') : hits && hits.list.length > 0
                            ? t('第 {k} / {n} 处', {k: fmtCount(hits.at + 1), n: hits.capped ? `${fmtCount(SEARCH_CAP)}+` : fmtCount(hits.list.length)})
                            : t('无匹配')}
                    </span>
                ) : null}
                {q && hits && hits.list.length > 0 ? (
                    <>
                        <button className="gdp-btn is-icon" onClick={() => goHit(-1)} title={t('上一处')} aria-label={t('上一处')}>↑</button>
                        <button className="gdp-btn is-icon" onClick={() => goHit(1)} title={t('下一处')} aria-label={t('下一处')}>↓</button>
                    </>
                ) : null}
            </div>
            <div
                className="gdp-lbody"
                ref={bodyRef}
                tabIndex={0}
                onScroll={virtual.onScroll}
                onKeyDown={onKey}
                onPaste={onPaste}
            >
                {n === 0 ? <div className="gdp-none">{t('空列表')}</div> : null}
                <div style={{height: virtual.space, position: 'relative'}}>{rows}</div>
            </div>
        </div>
    );
};

export default ListText;
