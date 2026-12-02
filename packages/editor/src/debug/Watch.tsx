/**
 * 监视：当前角色和舞台的变量、列表，活的，能改。
 *
 * 列表是虚拟滚动的 —— 二十万项的列表只画看得见的那几十行。改了的值闪一下。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {fmtChars, parseValue, previewOf, setListItem, setVariable, variablesOf, type VarRow} from './inspect';
import {t as i18nT} from '@/i18n';
import {displayName} from '@/vm/displayName';
import {revealInDataPanel} from '@/datapanel/bus';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PIN_KEY = 'gandi3.debug.pins';
const ROW_H = 22;
const VIEW_H = 240;

const loadPins = (): Set<string> => {
    try {
        return new Set(JSON.parse(localStorage.getItem(PIN_KEY) || '[]'));
    } catch {
        return new Set();
    }
};

const short = (v: Any, n = 60): string => {
    const s = String(v);
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

/** 没聚焦时跟着活的值走，聚焦时归你打；回车 / 失焦提交。 */
const LiveInput: React.FC<{value: string; onCommit: (v: string) => void; className?: string}> = ({value, onCommit, className}) => {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <input
            className={className}
            value={draft ?? value}
            title={value.length > 300 ? undefined : value}
            onFocus={() => setDraft(value)}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => {
                if (draft !== null && draft !== value) {
                    onCommit(draft);
                }
                setDraft(null);
            }}
            onKeyDown={e => {
                if (e.key === 'Enter') {
                    (e.target as HTMLInputElement).blur();
                } else if (e.key === 'Escape') {
                    setDraft(null);
                    (e.target as HTMLInputElement).blur();
                }
            }}
        />
    );
};

/** 列表里的一格：太长的只看不改 */
const ListCell: React.FC<{value: Any; onCommit: (v: string) => void}> = ({value, onCommit}) => {
    const p = previewOf(value);
    if (p.long) {
        return <span className="gdbg-long" title={i18nT('内容过长（{p}），无法在此处编辑', {p: fmtChars(p.length)})}>{p.text}<i>{fmtChars(p.length)}</i></span>;
    }
    return <LiveInput value={p.text} onCommit={onCommit} />;
};

const ListView: React.FC<{row: VarRow; filter: string}> = ({row, filter}) => {
    const [scroll, setScroll] = useState(0);
    const [jump, setJump] = useState('');
    const box = useRef<HTMLDivElement>(null);
    const list: Any[] = row.value;
    const q = filter.trim().toLowerCase();
    // 过滤时只留匹配项的下标；大列表限一万个匹配，够看了
    const indexes = useMemo(() => {
        if (!q) {
            return null;
        }
        const out: number[] = [];
        for (let i = 0; i < list.length && out.length < 10000; i++) {
            const item = list[i];
            const str = typeof item === 'string' ? (item.length > 5000 ? item.slice(0, 5000) : item) : String(item);
            if (str.toLowerCase().includes(q)) {
                out.push(i);
            }
        }
        return out;
    }, [q, list, list.length]); // eslint-disable-line react-hooks/exhaustive-deps
    const total = indexes ? indexes.length : list.length;
    const start = Math.max(0, Math.floor(scroll / ROW_H) - 4);
    const end = Math.min(total, Math.ceil((scroll + VIEW_H) / ROW_H) + 4);
    const rows: number[] = [];
    for (let i = start; i < end; i++) {
        rows.push(indexes ? indexes[i] : i);
    }
    const go = (): void => {
        const n = Number(jump);
        if (box.current && n >= 1 && n <= list.length) {
            box.current.scrollTop = (n - 1) * ROW_H;
        }
    };
    if (list.length === 0) {
        return <div className="gdbg-list-empty">{i18nT('空列表')}</div>;
    }
    if (indexes && indexes.length === 0) {
        return <div className="gdbg-list-empty">{i18nT('{length} 项中没有包含「{p}」的项', {length: list.length, p: filter.trim()})}</div>;
    }
    return (
        <div className="gdbg-listwrap">
            <div className="gdbg-list" ref={box} style={{height: Math.min(VIEW_H, total * ROW_H + 2)}} onScroll={e => setScroll(e.currentTarget.scrollTop)}>
                <div style={{height: total * ROW_H, position: 'relative'}}>
                    {rows.map((idx, k) => (
                        <div key={idx} className="gdbg-list-row" style={{top: (start + k) * ROW_H}}>
                            <span className="gdbg-list-idx">{idx + 1}</span>
                            <ListCell value={list[idx]} onCommit={v => setListItem(row.ownerId, row.id, idx, parseValue(v))} />
                        </div>
                    ))}
                </div>
            </div>
            {list.length > 20 && (
                <div className="gdbg-list-foot">
                    {indexes ? i18nT('匹配 {length} 项', {length: indexes.length}) : i18nT('{length} 项', {length: list.length})}
                    <label>{i18nT('跳到第')} <input value={jump} onChange={e => setJump(e.target.value)} onKeyDown={e => e.key === 'Enter' && go()} inputMode="numeric" /> {i18nT('项')}</label>
                </div>
            )}
        </div>
    );
};

const TYPE_TEXT = (v: Any): string => (Array.isArray(v) ? i18nT('列表') : typeof v === 'number' ? i18nT('数字') : typeof v === 'boolean' ? i18nT('布尔') : typeof v === 'string' ? (v !== '' && !Number.isNaN(Number(v)) ? i18nT('数字文本') : i18nT('文本')) : i18nT('对象'));

const Watch: React.FC<{dbg: Any; focus: {ownerId: string; key: string} | null; onLog: (text: string, targetId: string | null) => void}> = ({dbg, focus, onLog}) => {
    /** 打开了「记录变化」的变量 */
    const [logging, setLogging] = useState<Set<string>>(new Set());
    const [, force] = useState(0);
    const [query, setQuery] = useState('');
    const [follow, setFollow] = useState(true);
    const [targetId, setTargetId] = useState<string | null>(engine.vm.editingTarget ? engine.vm.editingTarget.id : null);
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [pins, setPins] = useState<Set<string>>(loadPins);
    const prev = useRef(new Map<string, string>());
    const changed = useRef(new Map<string, number>());

    /* 别的页「去监视页看」：切到那个角色，把那张列表展开 */
    useEffect(() => {
        if (!focus) {
            return;
        }
        setFollow(false);
        setTargetId(focus.ownerId);
        setOpen(prevOpen => new Set([...prevOpen, focus.key]));
        setQuery('');
    }, [focus]);

    useEffect(() => {
        const t = window.setInterval(() => force(x => x + 1), 250);
        return () => window.clearInterval(t);
    }, []);
    useEffect(() => {
        if (!follow) {
            return undefined;
        }
        const vm: Any = engine.vm;
        const onTargets = (): void => {
            if (vm.editingTarget && vm.editingTarget.id !== targetId) {
                setTargetId(vm.editingTarget.id);
            }
        };
        vm.on('targetsUpdate', onTargets);
        onTargets();
        return () => vm.off('targetsUpdate', onTargets);
    }, [follow, targetId]);

    const rt: Any = engine.vm.runtime;
    const targets: Any[] = rt.targets.filter((t: Any) => t.isOriginal);
    const rows = variablesOf(targetId);
    const q = query.trim().toLowerCase();
    const now = performance.now();
    const shown = rows
        .filter(r => !q || r.name.toLowerCase().includes(q) || (r.list && open.has(r.key)))
        .map(r => {
            const pv = r.list ? null : previewOf(r.value);
            const text = r.list ? `${r.value.length}` : (pv as {text: string}).text;
            const before = prev.current.get(r.key);
            if (before !== undefined && before !== text) {
                changed.current.set(r.key, now);
                if (logging.has(r.key)) {
                    onLog(r.list ? i18nT('列表「{name}」{before} → {text} 项', {name: r.name, before, text}) : `「${r.name}」${before} → ${text}`, r.ownerId);
                }
            }
            prev.current.set(r.key, text);
            const at = changed.current.get(r.key);
            return {row: r, text, long: pv ? pv.long : false, length: pv ? pv.length : 0, flash: at !== undefined && now - at < 700, pinned: pins.has(r.key)};
        })
        .sort((a, b) => Number(b.pinned) - Number(a.pinned));
    const togglePin = (key: string): void => {
        const next = new Set(pins);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        setPins(next);
        try {
            localStorage.setItem(PIN_KEY, JSON.stringify([...next]));
        } catch {
            // 无所谓
        }
    };
    const toggleOpen = (key: string): void => {
        const next = new Set(open);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        setOpen(next);
    };
    const dataBps: Set<string> = new Set(dbg.dataBreakpoints.keys());

    return (
        <>
            <div className="gdbg-summary gdbg-watch-head">
                <select
                    value={targetId || ''}
                    onChange={e => {
                        setFollow(false);
                        setTargetId(e.target.value || null);
                    }}
                >
                    {targets.map(t => <option key={t.id} value={t.id}>{t.isStage ? i18nT('舞台') : displayName(t.getName(), true)}</option>)}
                </select>
                <label title={i18nT('切换角色时同步切换')}><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />{i18nT('跟随')}</label>
                <input className="gdbg-search" placeholder={i18nT('搜索变量、列表项')} value={query} onChange={e => setQuery(e.target.value)} />
                {/*
                  * 看变量、改变量的正式地方是数据面板（所有作用域、条件搜索、列表的表格视图）。这一页留着它没有的
                  * 两样：「记录变化」写进日志、「被修改时暂停」。
                  */}
                <button
                    className="gdbg-btn"
                    onClick={() => revealInDataPanel({kind: 'variable', targetId: null, variableId: '', ownerId: targetId})}
                >{i18nT('在数据面板中查看')}</button>
            </div>
            {shown.length === 0 ? (
                <div className="gdbg-empty"><b>{rows.length ? i18nT('没有匹配的') : i18nT('这个角色没有变量')}</b>{rows.length ? i18nT('请更换关键词。') : i18nT('舞台变量对所有角色可见，一并列于此。')}</div>
            ) : (
                <div className="gdbg-watch">
                    {shown.map(({row, text, long, length, flash, pinned}) => (
                        <div key={row.key} className={`gdbg-watch-row${row.list ? ' is-list' : ''}${flash ? ' is-flash' : ''}`}>
                            <button className={`gdbg-pin${pinned ? ' is-on' : ''}`} title={pinned ? i18nT('取消置顶') : i18nT('置顶')} onClick={() => togglePin(row.key)}>★</button>
                            <span className="gdbg-watch-name" title={`${row.ownerName} · ${TYPE_TEXT(row.value)}`}>
                                {row.list && <button className="gdbg-fold" onClick={() => toggleOpen(row.key)}>{open.has(row.key) ? '▾' : '▸'}</button>}
                                {row.name}
                                {row.global && <i className="gdbg-sub"> {i18nT('全局')}</i>}
                            </span>
                            {row.list ? (
                                <span className="gdbg-watch-val gdbg-sub" onClick={() => toggleOpen(row.key)}>{i18nT('{length} 项{p}', {length: row.value.length, p: row.value.length > 0 && !open.has(row.key) ? `：${short(row.value.slice(0, 4).map((x: Any) => previewOf(x).text.slice(0, 20)).join('，'), 40)}${row.value.length > 4 ? '…' : ''}` : ''})}</span>
                            ) : long ? (
                                <span className="gdbg-watch-val gdbg-long" title={i18nT('内容过长（{p}），无法在此处编辑', {p: fmtChars(length)})}>{text}<i>{fmtChars(length)}</i></span>
                            ) : (
                                <LiveInput className="gdbg-watch-val" value={text} onCommit={v => setVariable(row.ownerId, row.id, parseValue(v))} />
                            )}
                            <button
                                className={`gdbg-icon-btn gdbg-logbtn${logging.has(row.key) ? ' is-on' : ''}`}
                                title={logging.has(row.key) ? i18nT('不记录变化了') : i18nT('记录变化：变化时写入日志')}
                                onClick={() => {
                                    const next = new Set(logging);
                                    if (next.has(row.key)) {
                                        next.delete(row.key);
                                    } else {
                                        next.add(row.key);
                                    }
                                    setLogging(next);
                                }}
                            >≡</button>
                            {!row.list && (
                                <button
                                    className={`gdbg-icon-btn${dataBps.has(row.id) ? ' is-on' : ''}`}
                                    title={dataBps.has(row.id) ? i18nT('取消「被修改时暂停」') : i18nT('被修改时暂停')}
                                    onClick={() => {
                                        if (dataBps.has(row.id)) {
                                            dbg.removeDataBreakpoint(row.id);
                                        } else {
                                            dbg.setDataBreakpoint(rt.getTargetById(row.ownerId), row.id);
                                        }
                                        force(x => x + 1);
                                    }}
                                >◉</button>
                            )}
                            {row.list && <span />}
                            {row.list && open.has(row.key) && <ListView row={row} filter={query} />}
                        </div>
                    ))}
                </div>
            )}
        </>
    );
};

export default Watch;
