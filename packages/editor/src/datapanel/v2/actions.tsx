/**
 * 选择和动手：点选 / Ctrl 加选 / Shift 连选、就地改名的输入框、删除前的确认、批量操作条。
 *
 * 三种排版（表格、卡片、多栏）和检查器共用这里，行为只写一份。真正改 VM 的在 edits.ts。
 */
import React, {useEffect, useRef, useState} from 'react';
import {t} from '@/i18n';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import type {Entry, Structure} from '../model';
import {parseInput} from '../source';
import {entryTitle, fmtCount} from '../summary';
import {getDataPanelState, select, togglePin} from '../store';
import {AnchorPop} from '@/ui/AnchorPop';
import {deleteEntries, deleteProblem, nameProblem, renameEntry, renameMany, setCategory, setMany} from './edits';
import {Icon} from './icons';
import {setChecked, setUi, useUi} from './ui';

/* ---- 选择 -------------------------------------------------------------------- */

let anchor: string | null = null;

/**
 * 点一项：不按键是只选它（检查器跟过去）；Ctrl / ⌘ 是加选或去掉；Shift 是从上一次点的那项
 * 连到这一项。`order` 是此刻画出来的项的先后。
 */
export const pick = (e: React.MouseEvent | React.KeyboardEvent, key: string, order: string[], checked: Set<string>): void => {
    const st = getDataPanelState();
    if (e.shiftKey && anchor && order.includes(anchor)) {
        const a = order.indexOf(anchor);
        const b = order.indexOf(key);
        const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
        setChecked(new Set(range));
        select(key);
        return;
    }
    if (e.ctrlKey || e.metaKey) {
        const next = new Set(checked.size ? checked : st.selected ? [st.selected] : []);
        if (next.has(key)) {
            next.delete(key);
        } else {
            next.add(key);
        }
        setChecked(next);
        anchor = key;
        select(key);
        return;
    }
    anchor = key;
    if (checked.size) {
        setChecked(new Set());
    }
    select(key);
};

/** 勾选框：只改勾选，不动检查器。 */
export const toggleCheck = (key: string, checked: Set<string>): void => {
    const next = new Set(checked);
    if (next.has(key)) {
        next.delete(key);
    } else {
        next.add(key);
    }
    anchor = key;
    setChecked(next);
};

export const CheckBox: React.FC<{entryKey: string; on: boolean; checked: Set<string>}> = ({entryKey, on, checked}) => (
    <span
        className={`gdp2-rowcheck${on ? ' is-on' : ''}`}
        role="checkbox"
        aria-checked={on}
        title={t('选择')}
        onMouseDown={e => {
            e.stopPropagation();
            e.preventDefault();
            toggleCheck(entryKey, checked);
        }}
        onDoubleClick={e => e.stopPropagation()}
    />
);

/* ---- 改名 -------------------------------------------------------------------- */

/** 改完名按名字重排，那一项可能跑到看不见的地方：记下来，表格重排后滚过去。 */
let pendingReveal: string | null = null;
export const setPendingReveal = (key: string): void => {
    pendingReveal = key;
};
export const takePendingReveal = (): string | null => {
    const k = pendingReveal;
    pendingReveal = null;
    return k;
};

const undoAction = (undo: () => void): {label: string; run: () => void} => ({label: t('撤销'), run: undo});

/** 改名，成功了提示一句（带撤销）。返回改成没有。 */
export const commitRename = (entry: Entry, name: string): boolean => {
    const problem = nameProblem(entry, name);
    if (problem) {
        toast.warn(problem);
        return false;
    }
    const undo = renameEntry(entry, name);
    if (undo) {
        pendingReveal = entry.key;
        toast.success(t('已重命名为「{name}」', {name: name.trim()}), {action: undoAction(undo)});
    }
    return true;
};

/** 就地改名的输入框：Enter 提交，Esc 取消，点别处提交。名字不能用时提示原因、留在框里。 */
export const RenameInput: React.FC<{entry: Entry; onDone: () => void; className?: string}> = ({entry, onDone, className}) => {
    const [draft, setDraft] = useState(entry.name);
    const box = useRef<HTMLInputElement>(null);
    const done = useRef(false);
    useEffect(() => {
        box.current?.focus();
        box.current?.select();
    }, []);
    const finish = (save: boolean): void => {
        if (done.current) {
            return;
        }
        if (save && draft !== entry.name && !commitRename(entry, draft)) {
            box.current?.focus();
            return;
        }
        done.current = true;
        onDone();
    };
    const problem = draft !== entry.name ? nameProblem(entry, draft) : null;
    return (
        <input
            ref={box}
            className={`gdp2-rename${problem ? ' is-bad' : ''} ${className ?? ''}`}
            value={draft}
            spellCheck={false}
            title={problem ?? undefined}
            onChange={e => setDraft(e.target.value)}
            onMouseDown={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            onBlur={() => finish(!problem)}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    finish(true);
                } else if (e.key === 'Escape') {
                    finish(false);
                }
            }}
        />
    );
};

/* ---- 删除 -------------------------------------------------------------------- */

const listNames = (entries: Entry[], max = 6): string => {
    const names = entries.slice(0, max).map(e => `「${entryTitle(e)}」`).join('');
    return entries.length > max ? t('{names} 等 {n} 项', {names, n: fmtCount(entries.length)}) : names;
};

/**
 * 删除前确认。没有积木在用的才删；还在用的留着，在确认框里说清楚。
 */
export const confirmDelete = async (entries: Entry[]): Promise<void> => {
    const real = entries.filter(e => e.kind !== 'sensor');
    if (real.length === 0) {
        return;
    }
    const ok = real.filter(e => !deleteProblem(e));
    const kept = real.filter(e => deleteProblem(e));
    if (ok.length === 0) {
        const one = kept.length === 1 ? kept[0] : null;
        toast.warn(one
            ? t('「{name}」{why}，没有删除。先在积木区移除这些积木再删。', {name: entryTitle(one), why: deleteProblem(one) ?? ''})
            : t('选中的 {n} 项都还有积木在用，没有删除。', {n: fmtCount(kept.length)}));
        return;
    }
    const sure = await ask({
        title: ok.length === 1 ? t('删除「{name}」？', {name: entryTitle(ok[0])}) : t('删除 {n} 项？', {n: fmtCount(ok.length)}),
        body: (
            <>
                {ok.length > 1 ? <p>{listNames(ok)}</p> : null}
                {kept.length ? <p>{t('另有 {n} 项还有积木在用，不会删除：{names}', {n: fmtCount(kept.length), names: listNames(kept, 4)})}</p> : null}
                <p>{t('它们的值也会一起删掉。删除后可以在提示里撤销。')}</p>
            </>
        ),
        okLabel: t('删除'),
        danger: true
    });
    if (!sure) {
        return;
    }
    const result = deleteEntries(ok);
    const st = getDataPanelState();
    if (st.selected && ok.some(e => e.key === st.selected)) {
        select(null);
    }
    for (const e of ok) {
        if (st.pins.includes(e.key)) {
            togglePin(e.key);
        }
    }
    setChecked(new Set());
    if (result.deleted) {
        toast.success(t('已删除 {n} 项', {n: fmtCount(result.deleted)}), {action: undoAction(result.undo), life: 8000});
    }
};

/* ---- 批量操作条 ---------------------------------------------------------------- */

type Mode = null | 'value' | 'rename';

export const BatchBar: React.FC<{structure: Structure}> = ({structure}) => {
    const ui = useUi();
    const st = getDataPanelState();
    const [mode, setMode] = useState<Mode>(null);
    const [value, setValue] = useState('');
    const [find, setFind] = useState('');
    const [replace, setReplace] = useState('');
    const entries = [...ui.checked].map(k => structure.byKey.get(k.replace(/^pin\//, ''))).filter((e): e is Entry => !!e);
    const vars = entries.filter(e => e.kind === 'var');
    const named = entries.filter(e => e.kind !== 'sensor');
    useEffect(() => {
        if (entries.length === 0) {
            setMode(null);
        }
    }, [entries.length]);
    if (entries.length === 0) {
        return null;
    }
    const allPinned = entries.every(e => st.pins.includes(e.key));
    const hits = find ? named.filter(e => e.name.includes(find)).length : 0;
    const applyValue = (): void => {
        const r = setMany(vars, parseInput(value));
        if (r.done) {
            toast.success(t('已把 {n} 个变量设为 {value}', {n: fmtCount(r.done), value: value || t('（空）')}), {action: undoAction(r.undo)});
        }
        setMode(null);
    };
    const applyRename = (): void => {
        const r = renameMany(named, find, replace);
        if (r.done) {
            toast.success(r.skipped.length
                ? t('已重命名 {n} 项，{k} 项因重名跳过', {n: fmtCount(r.done), k: fmtCount(r.skipped.length)})
                : t('已重命名 {n} 项', {n: fmtCount(r.done)}), {action: undoAction(r.undo)});
        } else if (r.skipped.length) {
            toast.warn(t('{k} 项改名后会和已有的重名，没有改', {k: fmtCount(r.skipped.length)}));
        }
        setMode(null);
    };
    return (
        <div className="gdp2-batch" role="toolbar" aria-label={t('批量操作')}>
            <span className="gdp2-batch-n"><Icon name="check" size={14} />{t('已选 {n} 项', {n: fmtCount(entries.length)})}</span>
            {mode === 'value' ? (
                <span className="gdp2-batch-form">
                    <input
                        className="gdp2-input"
                        autoFocus
                        value={value}
                        placeholder={t('新的值')}
                        onChange={e => setValue(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                applyValue();
                            } else if (e.key === 'Escape') {
                                setMode(null);
                            }
                        }}
                    />
                    <button className="gdp2-btn is-primary" onClick={applyValue}>{t('设为这个值')}</button>
                    <span className="gdp2-dim">{t('{n} 个变量', {n: fmtCount(vars.length)})}</span>
                    <button className="gdp2-link" onClick={() => setMode(null)}>{t('取消')}</button>
                </span>
            ) : mode === 'rename' ? (
                <span className="gdp2-batch-form">
                    <input className="gdp2-input" autoFocus value={find} placeholder={t('名字里的')} onChange={e => setFind(e.target.value)} />
                    <span className="gdp2-dim">→</span>
                    <input
                        className="gdp2-input"
                        value={replace}
                        placeholder={t('换成（可留空）')}
                        onChange={e => setReplace(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && hits) {
                                applyRename();
                            } else if (e.key === 'Escape') {
                                setMode(null);
                            }
                        }}
                    />
                    <button className="gdp2-btn is-primary" disabled={!hits} onClick={applyRename}>{t('重命名')}</button>
                    <span className="gdp2-dim">{find ? t('{n} 项包含', {n: fmtCount(hits)}) : ''}</span>
                    <button className="gdp2-link" onClick={() => setMode(null)}>{t('取消')}</button>
                </span>
            ) : (
                <>
                    <button className="gdp2-btn" disabled={vars.length === 0} onClick={() => setMode('value')}><Icon name="equals" size={14} />{t('设值…')}</button>
                    <button className="gdp2-btn" disabled={named.length === 0} onClick={() => setMode('rename')}><Icon name="rename" size={14} />{t('批量重命名…')}</button>
                    <button
                        className="gdp2-btn"
                        disabled={named.length === 0}
                        onClick={e => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setUi({catPop: {keys: named.map(x => x.key), x: r.left, y: r.bottom + 4}});
                        }}
                    ><Icon name="folderMove" size={14} />{t('移到分类…')}</button>
                    <button className="gdp2-btn" onClick={() => entries.forEach(e => {
                        if (st.pins.includes(e.key) === allPinned) {
                            togglePin(e.key);
                        }
                    })}
                    ><Icon name="star" size={14} />{allPinned ? t('取消星标') : t('加星标')}</button>
                    <button className="gdp2-btn is-danger" disabled={named.length === 0} onClick={() => void confirmDelete(named)}><Icon name="trash" size={14} />{t('删除')}</button>
                </>
            )}
            <span className="gdp2-spacer" />
            <button className="gdp2-link" onClick={() => setChecked(new Set())}><Icon name="x" size={13} />{t('取消选择')}</button>
        </div>
    );
};

/* ---- 移到分类 ---------------------------------------------------------------- */

/**
 * 「移到分类」浮层：上面一个输入框（打新的分类名，回车），下面是作品里已有的分类（点一下就移过去），
 * 最后一条「不分类」。分类就是名字里 `分类//` 那一段，和积木栏的折叠分组是同一回事。
 */
export const CategoryPop: React.FC<{structure: Structure}> = ({structure}) => {
    const ui = useUi();
    const pop = ui.catPop;
    const [draft, setDraft] = useState('');
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        setDraft('');
        // 浮层挂上、定好位之后再聚焦（autoFocus 会被浮层自己的定位抢走）
        const timer = window.setTimeout(() => input.current?.focus(), 30);
        return () => window.clearTimeout(timer);
    }, [pop]);
    if (!pop) {
        return null;
    }
    const entries = pop.keys.map(k => structure.byKey.get(k)).filter((e): e is Entry => !!e && e.kind !== 'sensor');
    const close = (): void => setUi({catPop: null});
    if (entries.length === 0) {
        return null;
    }
    const lists = entries[0].kind === 'list';
    const counts = new Map<string, number>();
    for (const e of structure.byKey.values()) {
        if (e.category && (e.kind === 'list') === lists) {
            counts.set(e.category, (counts.get(e.category) ?? 0) + 1);
        }
    }
    const current = new Set(entries.map(e => e.category));
    const same = current.size === 1 ? [...current][0] : null;
    const apply = (cat: string): void => {
        close();
        const r = setCategory(entries, cat);
        if (r.done) {
            toast.success(cat
                ? t('已把 {n} 项移到「{cat}」', {n: fmtCount(r.done), cat})
                : t('已把 {n} 项移出分类', {n: fmtCount(r.done)}), {action: undoAction(r.undo)});
        }
        if (r.skipped.length) {
            toast.warn(t('{k} 项移过去会和已有的重名，没有移', {k: fmtCount(r.skipped.length)}));
        }
    };
    const cats = [...counts].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN', {numeric: true}));
    return (
        <AnchorPop anchor={{left: pop.x, top: pop.y, right: pop.x, bottom: pop.y}} label={t('移到分类')} className="gdp2-pop" onClose={close}>
            <div className="gdp2-menu" role="menu">
                <div className="gdp2-mhead">{entries.length === 1 ? t('把「{name}」移到分类', {name: entryTitle(entries[0])}) : t('把 {n} 项移到分类', {n: fmtCount(entries.length)})}</div>
                <div className="gdp2-catnew">
                    <Icon name="plus" size={14} />
                    <input
                        ref={input}
                        className="gdp2-input"
                        value={draft}
                        placeholder={t('新分类名，回车确定')}
                        onChange={e => setDraft(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && draft.trim()) {
                                apply(draft);
                            } else if (e.key === 'Escape') {
                                close();
                            }
                        }}
                    />
                </div>
                {cats.length ? <div className="gdp2-msep" /> : null}
                <div className="gdp2-catlist">
                    {cats.map(([cat, n]) => (
                        <button key={cat} className={`gdp2-mrow${same === cat ? ' is-current' : ''}`} onClick={() => apply(cat)}>
                            <Icon name="folder" size={14} />
                            <span className="gdp2-mlabel">{cat}</span>
                            {same === cat ? <Icon name="check" size={14} /> : <span className="gdp2-mcount">{fmtCount(n)}</span>}
                        </button>
                    ))}
                </div>
                <div className="gdp2-msep" />
                <button className="gdp2-mrow" disabled={entries.every(e => !e.category)} onClick={() => apply('')}>
                    <Icon name="ban" size={14} />
                    <span className="gdp2-mlabel">{t('不分类')}</span>
                </button>
            </div>
        </AnchorPop>
    );
};
