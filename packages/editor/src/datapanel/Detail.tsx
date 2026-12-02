/**
 * 右栏：选中的那一项。变量是大号的值（能改）、被哪些积木读写、数字的小曲线；列表是文本 / 表格 /
 * 树三种视图加统计；克隆体的私有变量是一张每个克隆体一行的小表；传感值只读。
 */
import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {useDockOptional} from '@/dock/DockContext';
import {jumpToBlock} from '@/search/jump';
import {fileOfBlock} from '@/files/codeFiles';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import {useVirtualRows} from '@/ui/useVirtualRows';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import type {Entry} from './model';
import {
    canEdit, editList, instancesOf, isNumeric, jsonShapeOf, listToken, parseInput, refOf,
    sensorValue, sourceOf, toNumber, variableOf, writeValue
} from './source';
import {OPCODE_LABEL, scanRefs, type BlockRef} from './refs';
import {useTicked, type Job} from './tick';
import {statsJob, type ListStats} from './listJobs';
import {download, formatOf, MIME, parseListFile, pickFile, serializeList, type ListFormat} from './listIo';
import {type Json, setAt, stringifyLike, tryParse} from './json';
import {fmtCount, jsonLabel} from './summary';
import {t, tm} from '@/i18n';
import {setListView, togglePin, useDataPanelState, type ListView} from './store';
import {requestAddToDebugOverlay} from './bus';
import {entryTitle} from './summary';
import ListText from './ListText';
import ListTable, {cellsOf, type Split} from './ListTable';
import JsonTree, {type TreeItems} from './JsonTree';
import Trend from './Trend';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const fmtNum = (x: number): string => (Number.isInteger(x) ? x.toLocaleString() : x.toLocaleString(undefined, {maximumFractionDigits: 4}));

const fmtBytes = (n: number): string => {
    if (n < 1024) {
        return `${n} B`;
    }
    if (n < 1024 * 1024) {
        return `${(n / 1024).toFixed(1)} KB`;
    }
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

/* ---- 头部 ------------------------------------------------------------------- */

const scopeText = (e: Entry): string => {
    const kind = e.kind === 'list' ? t('列表') : e.kind === 'sensor' ? t('传感值') : t('变量');
    const where = e.scope === 'local' ? t('角色「{name}」', {name: e.ownerName})
        : e.scope === 'scene' ? t('本场景') : e.scope === 'global' ? t('舞台') : '';
    return [where, kind, e.cloud ? t('云变量') : ''].filter(Boolean).join(' · ');
};

/** 新版面板换掉这一段头部（它自己的检查器头部），列表 / 克隆体 / 传感值的正文照用这里的。 */
export const DetailHeaderOverride = createContext<React.FC<{entry: Entry; refs?: React.ReactNode}> | null>(null);

const Header: React.FC<{entry: Entry; refs?: React.ReactNode}> = ({entry, refs}) => {
    const Override = useContext(DetailHeaderOverride);
    const st = useDataPanelState();
    const pinned = st.pins.includes(entry.key);
    if (Override) {
        return <Override entry={entry} refs={refs} />;
    }
    return (
        <div className="gdp-dhead">
            <div className="gdp-dtitle">
                <h3 title={entry.name}>
                    {entry.cloud && !entry.name.startsWith('☁') ? <span className="gdp-cloud">☁</span> : null}
                    {entry.category ? <span className="gdp-cat">{entry.category} / </span> : null}
                    {entryTitle(entry)}
                </h3>
                <div className="gdp-dsub">
                    <span>{scopeText(entry)}</span>
                    {refs}
                </div>
            </div>
            <div className="gdp-dactions">
                <button
                    className="gdp-btn"
                    onClick={() => {
                        if (!requestAddToDebugOverlay(sourceOf(entry))) {
                            toast.info(t('调试信息暂不可用'));
                        }
                    }}
                >{t('加到调试信息')}</button>
                <button className={`gdp-btn${pinned ? ' is-on' : ''}`} onClick={() => togglePin(entry.key)} aria-pressed={pinned}>
                    {pinned ? t('已钉住') : t('钉住')}
                </button>
            </div>
        </div>
    );
};

/* ---- 被哪些积木读写 -------------------------------------------------------- */

export const useRefs = (entry: Entry): ReturnType<typeof scanRefs> | null => {
    const [report, setReport] = useState<ReturnType<typeof scanRefs> | null>(null);
    useEffect(() => {
        if (entry.kind === 'sensor') {
            setReport(null);
            return;
        }
        // 作品改了缓存就作废；面板开着时每两秒对一次（scanRefs 命中缓存时是零成本）
        const run = (): void => setReport(scanRefs(entry.varId, entry.kind === 'list'));
        run();
        const timer = window.setInterval(run, 2000);
        return () => window.clearInterval(timer);
    }, [entry]);
    return report;
};

export const RefSummary: React.FC<{report: ReturnType<typeof scanRefs>; open: boolean; onToggle: () => void}> = ({report, open, onToggle}) => {
    const w = report.writes.length;
    const r = report.reads.length;
    if (w === 0 && r === 0 && report.others.length === 0) {
        return <span className="gdp-refs is-none">{t('没有积木引用')}</span>;
    }
    return (
        <button className={`gdp-refs${open ? ' is-open' : ''}`} onClick={onToggle} aria-expanded={open}>
            {t('被 {w} 块积木写、{r} 块积木读', {w, r})}
        </button>
    );
};

export const RefList: React.FC<{report: ReturnType<typeof scanRefs>}> = ({report}) => {
    const dock = useDockOptional();
    const go = async (ref: BlockRef): Promise<void> => {
        if (!dock || ref.sceneName !== null) {
            return;
        }
        const ok = await jumpToBlock(ref.targetId, ref.blockId, fileOfBlock(ref.targetId, ref.blockId), dock);
        if (!ok) {
            toast.warn(t('无法定位到这块积木'));
        }
    };
    const section = (title: string, list: BlockRef[]): React.ReactNode => (list.length === 0 ? null : (
        <div className="gdp-refsec">
            <h4>{title}<span>{list.length}</span></h4>
            {list.map(ref => (
                <button
                    key={`${ref.targetId}/${ref.blockId}`}
                    className="gdp-refrow"
                    disabled={ref.sceneName !== null}
                    title={ref.sceneName !== null ? t('在场景「{name}」中，切换到该场景后可跳转', {name: ref.sceneName}) : t('跳到积木')}
                    onClick={() => void go(ref)}
                >
                    <span className="gdp-refwho">{ref.targetName || t('舞台')}</span>
                    <span className="gdp-refop">{t(OPCODE_LABEL[ref.opcode] ?? ref.opcode)}</span>
                    {ref.sceneName !== null ? <span className="gdp-refscene">{ref.sceneName}</span> : null}
                </button>
            ))}
        </div>
    ));
    return (
        <div className="gdp-reflist">
            {section(t('写入'), report.writes)}
            {section(t('读取'), report.reads)}
            {section(t('显示 / 隐藏'), report.others)}
            {report.partial ? <p className="gdp-note">{t('已卸载的场景未计入。')}</p> : null}
        </div>
    );
};

/* ---- 变量 ------------------------------------------------------------------- */

const textOf = (v: unknown): string => (typeof v === 'number' && Number.isNaN(v) ? 'NaN' : String(v ?? ''));

/** 大号的值：点一下就能改，回车提交，Esc 取消。没在改的时候跟着活的值走。 */
export const BigValue: React.FC<{entry: Entry; editable: boolean}> = ({entry, editable}) => {
    const value = useTicked(() => variableOf(entry)?.value, [entry]);
    const [draft, setDraft] = useState<string | null>(null);
    const text = textOf(value);
    const long = text.length > 2000;
    const commit = (): void => {
        if (draft !== null && draft !== text) {
            writeValue(entry, parseInput(draft));
        }
        setDraft(null);
    };
    const kind = typeof value === 'number' ? t('数字') : jsonShapeOf(value) ? t('JSON 文本') : t('文本');
    return (
        <div className="gdp-big">
            {draft !== null ? (
                <textarea
                    className="gdp-big-input"
                    autoFocus
                    value={draft}
                    rows={Math.min(8, Math.max(1, draft.split('\n').length))}
                    onChange={e => setDraft(e.target.value)}
                    onBlur={commit}
                    onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            commit();
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setDraft(null);
                        }
                    }}
                />
            ) : (
                <div
                    className={`gdp-big-value${typeof value === 'number' ? ' is-num' : ''}${text === '' ? ' is-empty' : ''}${editable ? ' is-editable' : ''}`}
                    tabIndex={editable ? 0 : -1}
                    onClick={() => editable && !long && setDraft(text)}
                    onKeyDown={e => {
                        if (editable && !long && (e.key === 'Enter' || e.key === 'F2')) {
                            setDraft(text);
                        }
                    }}
                    title={editable ? (long ? t('内容过长，请在树视图中修改') : t('点击修改')) : undefined}
                >
                    {text === '' ? t('（空）') : long ? `${text.slice(0, 2000)}…` : text}
                </div>
            )}
            <div className="gdp-big-meta">{kind}{typeof value === 'string' ? ` · ${t('{n} 个字符', {n: fmtCount(value.length)})}` : ''}</div>
        </div>
    );
};

/** 存 JSON 的变量：树，或原文。 */
export const JsonVar: React.FC<{entry: Entry; editable: boolean}> = ({entry, editable}) => {
    const raw = useTicked(() => variableOf(entry)?.value, [entry]);
    const parsed = useMemo(() => tryParse(raw), [raw]);
    const [view, setView] = useState<'tree' | 'text'>('tree');
    const items: TreeItems | null = useMemo(() => {
        if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object') {
            return null;
        }
        const root = parsed.value;
        const keys: (string | number)[] = Array.isArray(root) ? root.map((_, i) => i) : Object.keys(root);
        return {
            count: keys.length,
            keyOf: i => keys[i],
            label: i => String(keys[i]),
            value: i => (root as Record<string | number, Json>)[keys[i] as never]
        };
    }, [parsed]);
    if (!items || !parsed.ok) {
        return null;
    }
    const onEdit = (path: (string | number)[], value: Json): void => {
        const now = variableOf(entry)?.value;
        const p = tryParse(now);
        if (!p.ok) {
            return;
        }
        writeValue(entry, stringifyLike(setAt(p.value, path, value), now as string));
    };
    return (
        <div className="gdp-json">
            <div className="gdp-ltools">
                <span className="gdp-tool-label">
                    {Array.isArray(parsed.value) ? jsonLabel('array', items.count) : jsonLabel('object', items.count)}
                </span>
                <span className="gdp-spacer" />
                <div className="gdp-seg">
                    <button className={view === 'tree' ? 'is-on' : ''} onClick={() => setView('tree')}>{t('树')}</button>
                    <button className={view === 'text' ? 'is-on' : ''} onClick={() => setView('text')}>{t('原文')}</button>
                </div>
            </div>
            {view === 'tree'
                ? <JsonTree items={items} version={raw} editable={editable} onEdit={onEdit} defaultOpen />
                : <pre className="gdp-pre">{String(raw).slice(0, 200000)}</pre>}
        </div>
    );
};

const ScalarDetail: React.FC<{entry: Entry}> = ({entry}) => {
    const report = useRefs(entry);
    const [showRefs, setShowRefs] = useState(false);
    const numeric = useTicked(() => typeof variableOf(entry)?.value === 'number' || isNumeric(variableOf(entry)?.value), [entry]);
    const json = useTicked(() => !!jsonShapeOf(variableOf(entry)?.value), [entry]);
    const editable = canEdit(entry);
    const read = useCallback(() => variableOf(entry)?.value, [entry]);
    useEffect(() => setShowRefs(false), [entry]);
    return (
        <>
            <Header entry={entry} refs={report ? <RefSummary report={report} open={showRefs} onToggle={() => setShowRefs(v => !v)} /> : null} />
            <div className="gdp-dbody">
                {showRefs && report ? <RefList report={report} /> : null}
                {json ? <JsonVar entry={entry} editable={editable} /> : <BigValue entry={entry} editable={editable} />}
                {numeric && !json ? <Trend read={read} resetKey={entry.key} /> : null}
            </div>
        </>
    );
};

/* ---- 克隆体的私有变量 ------------------------------------------------------- */

const CloneTable: React.FC<{entry: Entry}> = ({entry}) => {
    const report = useRefs(entry);
    const [showRefs, setShowRefs] = useState(false);
    // 名单（谁在）按节拍对：拼 id 比，克隆体建了删了才重排
    const ids = useTicked(() => instancesOf(entry).map(c => c.id).join(''), [entry]);
    const clones = useMemo(() => instancesOf(entry), [ids]); // eslint-disable-line react-hooks/exhaustive-deps
    // 汇总一行：全部克隆体的最小 / 平均 / 最大，拼成一串比
    const summary = useTicked(() => {
        const nums: number[] = [];
        for (const c of instancesOf(entry)) {
            const v = c.variables?.[entry.varId]?.value;
            if (isNumeric(v)) {
                nums.push(toNumber(v));
            }
        }
        if (nums.length === 0) {
            return '';
        }
        let min = Infinity;
        let max = -Infinity;
        let sum = 0;
        for (const x of nums) {
            min = Math.min(min, x);
            max = Math.max(max, x);
            sum += x;
        }
        return t('最小 {min} · 平均 {avg} · 最大 {max}', {min: fmtNum(min), max: fmtNum(max), avg: fmtNum(sum / nums.length)});
    }, [entry]);
    // 只画看得见的那几十行；它们的值和坐标按节拍对
    const virtual = useVirtualRows(clones.length, 24);
    const {start, end} = virtual;
    useTicked(() => {
        let out = '';
        for (let i = start; i < Math.min(end, clones.length); i++) {
            const c = clones[i];
            out += `${textOf(c.variables?.[entry.varId]?.value).slice(0, 64)}|${Math.round(c.x ?? 0)}|${Math.round(c.y ?? 0)}`;
        }
        return out;
    }, [clones, start, end, entry]);
    const [editing, setEditing] = useState<{id: string; draft: string} | null>(null);
    const commit = (target: Any): void => {
        if (editing) {
            writeValue(entry, parseInput(editing.draft), target);
        }
        setEditing(null);
    };
    const rows: React.ReactNode[] = [];
    for (let i = start; i < end; i++) {
        const c = clones[i];
        const v = c.variables?.[entry.varId]?.value;
        rows.push(
            <div key={c.id} ref={i === start ? virtual.measure : undefined} className="gdp-crow" style={{top: virtual.top(i)}}>
                <span className="gdp-lidx">{i === 0 ? t('本体') : i}</span>
                <span className="is-num">{Math.round(c.x ?? 0)}</span>
                <span className="is-num">{Math.round(c.y ?? 0)}</span>
                {editing && editing.id === c.id ? (
                    <input
                        className="gdp-cell-input"
                        autoFocus
                        value={editing.draft}
                        onChange={e => setEditing({id: c.id, draft: e.target.value})}
                        onBlur={() => commit(c)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                commit(c);
                            } else if (e.key === 'Escape') {
                                setEditing(null);
                            }
                        }}
                    />
                ) : (
                    <span
                        className={typeof v === 'number' ? 'is-num' : ''}
                        onDoubleClick={() => setEditing({id: c.id, draft: textOf(v)})}
                    >{textOf(v).slice(0, 200)}</span>
                )}
            </div>
        );
    }
    return (
        <>
            <Header entry={entry} refs={report ? <RefSummary report={report} open={showRefs} onToggle={() => setShowRefs(v => !v)} /> : null} />
            <div className="gdp-dbody">
                {showRefs && report ? <RefList report={report} /> : null}
                <div className="gdp-ltools">
                    <span className="gdp-tool-label">{t('本体 + {n} 个克隆体', {n: fmtCount(Math.max(0, clones.length - 1))})}</span>
                    <span className="gdp-spacer" />
                    {summary ? <span className="gdp-hitcount">{summary}</span> : null}
                </div>
                <div className="gdp-clones">
                    <div className="gdp-crow is-head">
                        <span>#</span><span>x</span><span>y</span><span>{t('值')}</span>
                    </div>
                    <div className="gdp-cbody" ref={virtual.scroller} onScroll={virtual.onScroll}>
                        <div style={{height: virtual.space, position: 'relative'}}>{rows}</div>
                    </div>
                </div>
                <p className="gdp-note">{t('克隆体按创建先后编号，删掉前面的克隆体后编号会前移。')}</p>
            </div>
        </>
    );
};

/* ---- 列表 ------------------------------------------------------------------- */

/** 统计、排序、搜索这些整张扫的活，内容一直在变时最多两秒重来一次。 */
const SLOW_MS = 2000;

const useSlowToken = (token: string): string => {
    const [slow, setSlow] = useState(token);
    const last = useRef(0);
    useEffect(() => {
        if (token === slow) {
            return;
        }
        const wait = Math.max(0, SLOW_MS - (performance.now() - last.current));
        const timer = window.setTimeout(() => {
            last.current = performance.now();
            setSlow(token);
        }, wait);
        return () => window.clearTimeout(timer);
    }, [token, slow]);
    return slow;
};

const StatsBar: React.FC<{entry: Entry; token: string}> = ({entry, token}) => {
    const [stats, setStats] = useState<ListStats | null>(null);
    const job = useRef<Job | null>(null);
    useEffect(() => {
        job.current?.cancel();
        const list = (variableOf(entry)?.value as unknown[]) ?? [];
        job.current = statsJob(i => list[i], list.length, setStats);
        return () => job.current?.cancel();
    }, [entry, token]);
    const len = useTicked(() => ((variableOf(entry)?.value as unknown[]) ?? []).length, [entry]);
    return (
        <div className="gdp-stats">
            <span>{t('{n} 项', {n: fmtCount(len)})}</span>
            {stats ? (
                <>
                    <span title={t('按每个字符两字节估算')}>{t('约 {size}', {size: fmtBytes(stats.bytes)})}</span>
                    <span>{t('不重复 {n} 项', {n: fmtCount(stats.distinct)})}</span>
                    {stats.numeric > 0 ? (
                        <span>
                            {t('数字 {n} 项：最小 {min} · 最大 {max} · 平均 {avg}', {
                                n: fmtCount(stats.numeric), min: fmtNum(stats.min), max: fmtNum(stats.max), avg: fmtNum(stats.sum / stats.numeric)
                            })}
                        </span>
                    ) : null}
                </>
            ) : <span className="gdp-dim">{t('统计中…')}</span>}
        </div>
    );
};

/** 列表的树视图：每项按 JSON 解析，解析结果按项的字符串缓存。 */
const ListTree: React.FC<{entry: Entry; token: string; editable: boolean}> = ({entry, token, editable}) => {
    const list: unknown[] = (variableOf(entry)?.value as unknown[]) ?? [];
    const items: TreeItems = useMemo(() => {
        const cache = new Map<number, {raw: unknown; value: Json}>();
        return {
            count: list.length,
            keyOf: i => i,
            label: i => String(i + 1),
            value: i => {
                const raw = list[i];
                const hit = cache.get(i);
                if (hit && hit.raw === raw) {
                    return hit.value;
                }
                const p = tryParse(raw);
                const value: Json = p.ok ? p.value : (typeof raw === 'number' ? raw : String(raw));
                if (cache.size > 5000) {
                    cache.clear();
                }
                cache.set(i, {raw, value});
                return value;
            }
        };
    }, [list, list.length, token]); // eslint-disable-line react-hooks/exhaustive-deps
    const onEdit = (path: (string | number)[], value: Json): void => {
        const index = path[0] as number;
        editList(entry, copy => {
            const raw = copy[index];
            if (path.length === 1) {
                copy[index] = typeof value === 'string' || typeof value === 'number' ? value : JSON.stringify(value);
                return;
            }
            const p = tryParse(raw);
            if (p.ok) {
                copy[index] = stringifyLike(setAt(p.value, path.slice(1), value), raw as string);
            }
        });
    };
    return <JsonTree items={items} version={token} editable={editable} onEdit={onEdit} />;
};

const VIEWS: {id: ListView; label: string}[] = [
    {id: 'text', label: tm('文本')},
    {id: 'table', label: tm('表格')},
    {id: 'tree', label: tm('树')}
];

const ListDetail: React.FC<{entry: Entry}> = ({entry}) => {
    const st = useDataPanelState();
    const report = useRefs(entry);
    const [showRefs, setShowRefs] = useState(false);
    useEffect(() => setShowRefs(false), [entry]);
    const token = useTicked(() => {
        const v = variableOf(entry);
        return `${refOf(v?.value)}#${listToken(v)}`;
    }, [entry]);
    const slow = useSlowToken(token);
    const editable = canEdit(entry);
    // 默认视图：每项都是 JSON 时看树，否则文本
    const firstIsJson = useMemo(() => {
        const v = (variableOf(entry)?.value as unknown[]) ?? [];
        return v.length > 0 && v.slice(0, 20).every(x => tryParse(x).ok);
    }, [entry, slow]); // eslint-disable-line react-hooks/exhaustive-deps
    const view = st.listView.get(entry.key) ?? (firstIsJson ? 'table' : 'text');
    const splitRef = useRef<Split | null>(null);
    const onSplit = useCallback((s: Split) => {
        splitRef.current = s;
    }, []);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);

    const doImport = async (mode: 'replace' | 'append'): Promise<void> => {
        const file = await pickFile('.txt,.csv,.json,text/plain,text/csv,application/json');
        if (!file) {
            return;
        }
        let items: (string | number)[];
        try {
            items = parseListFile(await file.text(), formatOf(file.name));
        } catch {
            toast.error(t('无法读取 {name}：JSON 文件的顶层必须是数组', {name: file.name}));
            return;
        }
        const n = ((variableOf(entry)?.value as unknown[]) ?? []).length;
        if (mode === 'replace' && n > 0 && !await ask({
            title: t('用 {name} 替换列表？', {name: file.name}),
            body: t('现有的 {n} 项将被替换为 {k} 项。这一步无法撤销。', {n: fmtCount(n), k: fmtCount(items.length)}),
            okLabel: t('替换'), danger: true
        })) {
            return;
        }
        editList(entry, copy => (mode === 'replace' ? items : copy.concat(items)));
        toast.success(t('已导入 {n} 项', {n: fmtCount(items.length)}));
    };

    const doExport = (format: ListFormat): void => {
        const list = (variableOf(entry)?.value as unknown[]) ?? [];
        const split = view === 'table' ? splitRef.current : null;
        const text = serializeList(list, format, split && split.mode !== 'none' ? i => cellsOf(split, list[i]) : undefined);
        download(`${entry.short || 'list'}.${format}`, text, MIME[format]);
    };

    const openMenu = (e: React.MouseEvent, kind: 'import' | 'export'): void => {
        const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setMenu({
            x: box.left, y: box.bottom + 4,
            items: kind === 'import' ? [
                {label: t('导入并替换…'), disabled: !editable, onClick: () => void doImport('replace')},
                {label: t('导入并追加…'), disabled: !editable, onClick: () => void doImport('append')}
            ] : [
                {label: t('导出为 TXT'), onClick: () => doExport('txt')},
                {label: t('导出为 CSV'), hint: view === 'table' ? t('按表格的列') : undefined, onClick: () => doExport('csv')},
                {label: t('导出为 JSON'), onClick: () => doExport('json')}
            ]
        });
    };

    return (
        <>
            <Header entry={entry} refs={report ? <RefSummary report={report} open={showRefs} onToggle={() => setShowRefs(v => !v)} /> : null} />
            <div className="gdp-dbody is-list">
                {showRefs && report ? <RefList report={report} /> : null}
                <div className="gdp-ltools is-main">
                    <div className="gdp-seg" role="tablist">
                        {VIEWS.map(v => (
                            <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? 'is-on' : ''} onClick={() => setListView(entry.key, v.id)}>
                                {t(v.label)}
                            </button>
                        ))}
                    </div>
                    <span className="gdp-spacer" />
                    <button className="gdp-btn" onClick={e => openMenu(e, 'import')}>{t('导入')}</button>
                    <button className="gdp-btn" onClick={e => openMenu(e, 'export')}>{t('导出')}</button>
                </div>
                <div className="gdp-lview">
                    {view === 'text' ? <ListText entry={entry} token={slow} editable={editable} />
                        : view === 'table' ? <ListTable entry={entry} token={slow} editable={editable} onSplit={onSplit} />
                            : <ListTree entry={entry} token={token} editable={editable} />}
                </div>
                <StatsBar entry={entry} token={slow} />
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </>
    );
};

/* ---- 传感值 ----------------------------------------------------------------- */

const SensorDetail: React.FC<{entry: Entry}> = ({entry}) => {
    const value = useTicked(() => sensorValue(entry.varId as 'timer'), [entry]);
    const read = useCallback(() => sensorValue(entry.varId as 'timer'), [entry]);
    return (
        <>
            <Header entry={entry} />
            <div className="gdp-dbody">
                <div className="gdp-big">
                    <div className={`gdp-big-value${typeof value === 'number' ? ' is-num' : ''}${value === '' ? ' is-empty' : ''}`}>
                        {value === '' ? t('（空）') : textOf(value)}
                    </div>
                    <div className="gdp-big-meta">{t('只读')}</div>
                </div>
                {entry.varId === 'timer' ? <Trend read={read} resetKey={entry.key} /> : null}
            </div>
        </>
    );
};

/* ---- 总入口 ----------------------------------------------------------------- */

const Detail: React.FC<{entry: Entry | null}> = ({entry}) => {
    // 私有变量有没有克隆体要按节拍看：克隆体随时在建、在删
    const multi = useTicked(() => !!entry && entry.scope === 'local' && entry.kind === 'var' && instancesOf(entry).length > 1, [entry]);
    if (!entry) {
        return <div className="gdp-empty">{t('在左侧选择一项')}</div>;
    }
    const missing = entry.kind !== 'sensor' && !variableOf(entry);
    if (missing) {
        return <div className="gdp-empty">{t('这一项已不存在')}</div>;
    }
    if (entry.kind === 'sensor') {
        return <SensorDetail key={entry.key} entry={entry} />;
    }
    if (entry.kind === 'list') {
        return <ListDetail key={entry.key} entry={entry} />;
    }
    return multi ? <CloneTable key={entry.key} entry={entry} /> : <ScalarDetail key={entry.key} entry={entry} />;
};

export default Detail;
