/**
 * 「变量」页和「列表」页左栏的表：一行一项，列是名字、值、（快照）、最近 10 秒的走势、上次变化、
 * 被几块积木写 / 读。按归属分组，组里再按 `分类//名字` 的分类折叠；组和分类默认收着，星标组在最上面。
 *
 * 行是虚拟滚动的；值、走势、「上次变化」都由那一格自己按节拍读，作品跑着时重画的只有变了的格子。
 * 筛选和排序里凡是看值的（正在变化、异常值、与快照不同、按值 / 按变化时间排），整张名单每半秒
 * 重算一次，结果拼成一串比，没变就不重排。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {t, tm} from '@/i18n';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {useVirtualRows} from '@/ui/useVirtualRows';
import {toast} from '@/ui/toast';
import type {Entry, Structure} from '../model';
import {
    canEdit, instancesOf, isNumeric, jsonShapeOf, parseInput, previewText, sensorValue, sourceOf, toNumber,
    variableOf, writeValue
} from '../source';
import {nameMatches, parseQuery, valueMatches, type Query} from '../query';
import {entryTitle, fmtCount, summaryKey, summaryOf} from '../summary';
import {getDataPanelState, select, setQuery, toggleCollapsed, togglePin, useDataPanelState} from '../store';
import {onTick, useTicked} from '../tick';
import {requestAddToDebugOverlay} from '../bus';
import {groupTitle} from '../VarList';
import {activityBeat, activityOf, isLive, SERIES_LEN, type Activity} from './activity';
import {refCountOf, refGeneration} from './refIndex';
import {differsFromSnapshot, useSnapshot, type Snapshot} from './snapshot';
import {
    moveColumn, openKeys, setChecked, setUi, setWidth, sortBy, toggleOpened, useUi, type ColId, type Filter, type Layout, type SortKey
} from './ui';
import {isBreaking, toggleBreak} from './breaks';
import GridView from './GridView';
import {CheckBox, confirmDelete, pick, RenameInput, setPendingReveal, takePendingReveal} from './actions';
import {Icon, type IconName} from './icons';
import {describeValue} from '../values';
import {canRename, deleteProblem} from './edits';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const FLASH_GAP_MS = 1000;
const REFILTER_MS = 500;

/* ---- 判断 -------------------------------------------------------------------- */

const rawOf = (e: Entry): unknown => (e.kind === 'sensor' ? sensorValue(e.varId as 'timer') : variableOf(e)?.value);

/** 一眼看上去就不对的值。返回一句说明，没问题是 null。 */
export const oddOf = (e: Entry): string | null => {
    if (e.kind !== 'var') {
        return null;
    }
    const v = rawOf(e);
    if (typeof v === 'number') {
        if (Number.isNaN(v)) {
            return t('值是 NaN');
        }
        if (!Number.isFinite(v)) {
            return t('值是无穷大');
        }
        if (v !== 0 && Math.abs(v) < 1e-300) {
            return t('极小的数，多半是反复乘除留下的误差');
        }
        return null;
    }
    if (typeof v === 'string') {
        if (v === 'NaN' || v === 'Infinity' || v === '-Infinity' || v === 'undefined' || v === 'null') {
            return t('文本「{v}」，多半是算式出错', {v});
        }
        if (v.includes('[object ')) {
            return t('文本里有「[object …]」');
        }
    }
    return null;
};

const unused = (e: Entry): boolean => {
    if (e.kind === 'sensor') {
        return false;
    }
    const c = refCountOf(e.varId);
    return c.reads === 0 && c.writes === 0;
};

const matchesQuery = (q: Query, e: Entry): boolean => {
    if (q.kind === 'none') {
        return true;
    }
    if (nameMatches(q, e.name) || (e.kind === 'sensor' && nameMatches(q, entryTitle(e)))) {
        return true;
    }
    if (e.kind === 'list') {
        return q.kind === 'empty' && ((variableOf(e)?.value as unknown[]) ?? []).length === 0;
    }
    if (e.scope === 'local' && e.kind === 'var') {
        const all = instancesOf(e);
        if (all.length > 1) {
            return all.some(target => valueMatches(q, target.variables?.[e.varId]?.value));
        }
    }
    return valueMatches(q, rawOf(e));
};

const passes = (e: Entry, filters: Set<Filter>, snap: Snapshot | null): boolean => {
    if (filters.has('starred') && !getDataPanelState().pins.includes(e.key)) {
        return false;
    }
    if (filters.has('cloud') && !e.cloud) {
        return false;
    }
    if (filters.has('live') && !isLive(e.key)) {
        return false;
    }
    if (filters.has('unused') && !unused(e)) {
        return false;
    }
    if (filters.has('odd') && !oddOf(e)) {
        return false;
    }
    if (filters.has('diff') && (!snap || differsFromSnapshot(e) !== true)) {
        return false;
    }
    return true;
};

const DYNAMIC: Filter[] = ['live', 'odd', 'diff'];

/** 按值排：数字在前按大小，其余按文字；列表按项数。 */
const valueKey = (e: Entry): [number, number, string] => {
    if (e.kind === 'list') {
        return [0, ((variableOf(e)?.value as unknown[]) ?? []).length, ''];
    }
    const v = rawOf(e);
    if (isNumeric(v)) {
        return [0, toNumber(v), ''];
    }
    return [1, 0, String(v ?? '')];
};

const compare = (key: SortKey, dir: 1 | -1) => (a: Entry, b: Entry): number => {
    let d = 0;
    if (key === 'value') {
        const x = valueKey(a);
        const y = valueKey(b);
        d = x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2], 'zh-Hans-CN', {numeric: true});
    } else if (key === 'changed') {
        d = (activityOf(a.key)?.changedAt ?? 0) - (activityOf(b.key)?.changedAt ?? 0);
    } else if (key === 'refs') {
        const x = refCountOf(a.varId);
        const y = refCountOf(b.varId);
        d = (x.reads + x.writes) - (y.reads + y.writes);
    }
    if (d === 0) {
        d = a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric: true});
        return key === 'name' ? d * dir : d;
    }
    return d * dir;
};

/* ---- 行 ---------------------------------------------------------------------- */

export type Row =
    | {type: 'group'; key: string; title: string; icon: IconName; count: number; total: number; collapsed: boolean}
    | {type: 'cat'; key: string; title: string; count: number; collapsed: boolean}
    | {type: 'entry'; key: string; entry: Entry; owner: string; depth: 0 | 1; short: boolean; context?: string};

const ownerLabel = (e: Entry): string => (e.scope === 'local' ? e.ownerName
    : e.scope === 'scene' ? t('本场景') : e.scope === 'global' ? t('舞台') : t('传感'));

const fmtAgo = (ms: number): string => {
    if (ms < 1000) {
        return t('刚刚');
    }
    if (ms < 60000) {
        return t('{n} 秒前', {n: Math.floor(ms / 1000)});
    }
    if (ms < 3600000) {
        return t('{n} 分前', {n: Math.floor(ms / 60000)});
    }
    return t('{n} 时前', {n: Math.floor(ms / 3600000)});
};

const TYPE_ICON: Record<string, IconName> = {list: 'list', sensor: 'sensor', num: 'hash', json: 'braces', clones: 'clones', text: 'text'};

/** 类型图标：数字、文本、JSON、列表、每个克隆体一份、传感值。 */
export const TypeIcon: React.FC<{entry: Entry}> = ({entry}) => {
    const kind = useTicked(() => {
        if (entry.kind !== 'var') {
            return entry.kind;
        }
        if (entry.scope === 'local' && instancesOf(entry).length > 1) {
            return 'clones';
        }
        const v = variableOf(entry)?.value;
        return typeof v === 'number' || isNumeric(v) ? 'num' : jsonShapeOf(v) || describeValue(v) ? 'json' : 'text';
    }, [entry]);
    const title = kind === 'list' ? t('列表') : kind === 'sensor' ? t('传感值') : kind === 'num' ? t('数字')
        : kind === 'json' ? t('JSON 文本') : kind === 'clones' ? t('每个克隆体各一份') : t('文本');
    return <span className={`gdp2-type is-${kind}`} title={title}><Icon name={TYPE_ICON[kind] ?? 'text'} size={14} /></span>;
};

/** 值那一格：跟着节拍读，变了闪一下；双击就地改。 */
export const ValueCell: React.FC<{entry: Entry; editing: boolean; onEdit: (on: boolean) => void}> = ({entry, editing, onEdit}) => {
    const key = useTicked(() => summaryKey(summaryOf(entry)), [entry]);
    const odd = useTicked(() => oddOf(entry), [entry]);
    const [tone, text] = key.split('\u0000');
    const [flash, setFlash] = useState(0);
    const was = useRef(key);
    const lastFlash = useRef(0);
    useEffect(() => {
        if (was.current !== key) {
            was.current = key;
            if (entry.kind === 'sensor') {
                return;
            }
            const now = performance.now();
            if (now - lastFlash.current >= FLASH_GAP_MS) {
                lastFlash.current = now;
                setFlash(n => n + 1);
            }
        }
    }, [key, entry.kind]);
    const [draft, setDraft] = useState('');
    useEffect(() => {
        if (editing) {
            const v = variableOf(entry)?.value;
            setDraft(typeof v === 'number' && Number.isNaN(v) ? 'NaN' : String(v ?? ''));
        }
    }, [editing, entry]);
    if (editing) {
        const commit = (): void => {
            writeValue(entry, parseInput(draft));
            onEdit(false);
        };
        return (
            <span className="gdp2-cell is-value">
                <input
                    className="gdp2-cell-input"
                    autoFocus
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onBlur={commit}
                    onMouseDown={e => e.stopPropagation()}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                            commit();
                        } else if (e.key === 'Escape') {
                            onEdit(false);
                        }
                    }}
                />
            </span>
        );
    }
    return (
        <span className="gdp2-cell is-value" title={odd ?? undefined}>
            <span key={flash} className={`gdp2-val is-${tone}${odd ? ' is-odd' : ''}${flash ? ' is-flash' : ''}`}>
                {text}
            </span>
        </span>
    );
};

export const SnapCell: React.FC<{entry: Entry; snap: Snapshot}> = ({entry, snap}) => {
    const diff = useTicked(() => differsFromSnapshot(entry), [entry, snap]);
    const was = snap.values.get(entry.key);
    const text = Array.isArray(was) ? t('{n} 项', {n: fmtCount(was.length)}) : was === '' ? t('（空）') : previewText(was);
    return (
        <span className={`gdp2-cell is-snap${diff ? ' is-diff' : ''}`}>
            <span className="gdp2-val">{text}</span>
        </span>
    );
};

/** 最近 10 秒的走势：数字画折线，其余每次变化画一道竖线。直接画在 canvas 上，不经过 React。 */
export const Spark: React.FC<{entry: Entry}> = ({entry}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        let drawnBeat = -1;
        const draw = (): void => {
            const c = ref.current;
            const a: Activity | undefined = activityOf(entry.key);
            if (!c || !a || drawnBeat === activityBeat()) {
                return;
            }
            drawnBeat = activityBeat();
            const dpr = window.devicePixelRatio || 1;
            const w = c.clientWidth;
            const h = c.clientHeight;
            if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
                c.width = Math.round(w * dpr);
                c.height = Math.round(h * dpr);
            }
            const g = c.getContext('2d');
            if (!g) {
                return;
            }
            g.setTransform(dpr, 0, 0, dpr, 0, 0);
            g.clearRect(0, 0, w, h);
            const css = getComputedStyle(c);
            const line = css.getPropertyValue('--spark').trim() || '#6aa0ff';
            const faint = css.getPropertyValue('--spark-faint').trim() || 'rgba(255,255,255,.12)';
            const n = a.filled;
            const at = (i: number): number => (a.head - n + i + SERIES_LEN) % SERIES_LEN;
            const x = (i: number): number => w - (n - 1 - i) * (w / (SERIES_LEN - 1));
            let min = Infinity;
            let max = -Infinity;
            let nums = 0;
            for (let i = 0; i < n; i++) {
                const v = a.series[at(i)];
                if (Number.isFinite(v)) {
                    min = Math.min(min, v);
                    max = Math.max(max, v);
                    nums++;
                }
            }
            g.fillStyle = faint;
            g.fillRect(0, h - 1, w, 1);
            if (entry.kind === 'var' && nums >= 2 && max > min) {
                g.strokeStyle = line;
                g.lineWidth = 1.25;
                g.beginPath();
                let started = false;
                for (let i = 0; i < n; i++) {
                    const v = a.series[at(i)];
                    if (!Number.isFinite(v)) {
                        started = false;
                        continue;
                    }
                    const y = 2 + (h - 4) * (1 - (v - min) / (max - min));
                    if (started) {
                        g.lineTo(x(i), y);
                    } else {
                        g.moveTo(x(i), y);
                        started = true;
                    }
                }
                g.stroke();
                return;
            }
            g.fillStyle = line;
            for (let i = 0; i < n; i++) {
                if (a.hits[at(i)]) {
                    g.fillRect(Math.round(x(i)) - 1, 3, 1.5, h - 5);
                }
            }
        };
        draw();
        return onTick(draw);
    }, [entry]);
    return <span className="gdp2-cell is-spark"><canvas ref={ref} /></span>;
};

export const ChangedCell: React.FC<{entry: Entry}> = ({entry}) => {
    const label = useTicked(() => {
        const a = activityOf(entry.key);
        if (!a || !a.changedAt) {
            return '';
        }
        return fmtAgo(performance.now() - a.changedAt);
    }, [entry]);
    const live = label === t('刚刚');
    return <span className={`gdp2-cell is-changed${live ? ' is-live' : ''}`}>{label || <span className="gdp2-dim">—</span>}</span>;
};

export const RefsCell: React.FC<{entry: Entry}> = ({entry}) => {
    useTicked(() => refGeneration(), []);
    if (entry.kind === 'sensor') {
        return <span className="gdp2-cell is-refs" />;
    }
    const c = refCountOf(entry.varId);
    if (c.reads === 0 && c.writes === 0) {
        return <span className="gdp2-cell is-refs is-unused" title={t('没有积木引用')}>{t('未使用')}</span>;
    }
    return (
        <span className="gdp2-cell is-refs" title={t('被 {w} 块积木写、{r} 块积木读', {w: c.writes, r: c.reads})}>
            <span className={c.writes === 0 ? 'gdp2-dim' : ''}>{c.writes}</span>
            <span className="gdp2-dim"> / </span>
            <span className={c.reads === 0 ? 'gdp2-dim' : ''}>{c.reads}</span>
        </span>
    );
};

/* ---- 列 ---------------------------------------------------------------------- */

const COL_LABEL: Record<ColId, string> = {
    value: tm('值'),
    owner: tm('归属'),
    snap: tm('快照'),
    spark: tm('最近 10 秒'),
    changed: tm('上次变化'),
    refs: tm('写 / 读')
};

export const COL_TITLES = COL_LABEL;

const COL_SORT: Partial<Record<ColId, SortKey>> = {value: 'value', changed: 'changed', refs: 'refs'};
const COL_MIN: Record<ColId | 'name', number> = {name: 120, value: 120, owner: 64, snap: 80, spark: 64, changed: 64, refs: 56};
const ROW_PAD = 28;

/**
 * 这一次画哪几列：用户打开的、按用户排的顺序；快照列只在有快照时画。面板窄得放不下时从末尾
 * 往前藏（不改用户的设置，放宽了就回来）。
 */
const visibleCols = (layout: Layout, hasSnap: boolean, width: number): ColId[] => {
    const want = layout.order.filter(c => !layout.hidden.includes(c) && (c !== 'snap' || hasSnap));
    if (!want.includes('value')) {
        want.unshift('value');
    }
    const w = (c: ColId): number => layout.widths[c] ?? 100;
    let total = (layout.widths.name ?? 240) + ROW_PAD + want.reduce((s, c) => s + w(c) + 12, 0);
    while (total > width && want.length > 1) {
        const drop = [...want].reverse().find(c => c !== 'value');
        if (!drop) {
            break;
        }
        want.splice(want.indexOf(drop), 1);
        total -= w(drop) + 12;
    }
    return want;
};

/**
 * 每列都是定宽（用户拖出来的宽度），最后补一条吃剩下地方的空列：列都挤在左边，打开的列不会
 * 被一条很宽的值列推到面板最右边去。
 */
const templateOf = (layout: Layout, cols: ColId[]): string => [
    `${layout.widths.name ?? 240}px`,
    ...cols.map(c => `${layout.widths[c] ?? 100}px`),
    'minmax(0, 1fr)'
].join(' ');

/** 名字前面那个点：刚变过的项亮一下，一秒半后褪掉。 */
export const LiveDot: React.FC<{entry: Entry}> = ({entry}) => {
    const hot = useTicked(() => {
        const a = activityOf(entry.key);
        return !!a && a.changedAt > 0 && performance.now() - a.changedAt < 1500;
    }, [entry]);
    return <span className={`gdp2-live${hot ? ' is-hot' : ''}`} aria-hidden="true" />;
};

/* ---- 表 ---------------------------------------------------------------------- */

const copyText = async (text: string): Promise<void> => {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(t('已复制'));
    } catch {
        toast.error(t('复制失败'));
    }
};

/** 拖表头右沿改宽度。 */
const startResize = (e: React.PointerEvent, col: ColId | 'name', from: number): void => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const min = COL_MIN[col];
    const move = (ev: PointerEvent): void => setWidth(col, Math.max(min, Math.min(800, from + ev.clientX - x0)));
    const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        document.body.classList.remove('gdp2-resizing');
    };
    document.body.classList.add('gdp2-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
};

const DRAG_TYPE = 'application/x-gdp2-col';

const HeadCell: React.FC<{col: ColId | 'name'; label: string; fixed?: boolean}> = ({col, label, fixed}) => {
    const ui = useUi();
    const [over, setOver] = useState(false);
    const k: SortKey | undefined = col === 'name' ? 'name' : fixed ? undefined : COL_SORT[col];
    const on = !!k && ui.sort.key === k;
    const movable = !fixed && col !== 'name';
    const resizable = !fixed;
    return (
        <span
            className={`gdp2-hcell${on ? ' is-on' : ''}${over ? ' is-drop' : ''}${col === 'refs' ? ' is-right' : ''}`}
            draggable={movable}
            title={movable ? t('拖动可调整列的顺序') : undefined}
            onDragStart={e => {
                if (movable) {
                    e.dataTransfer.setData(DRAG_TYPE, col);
                    e.dataTransfer.effectAllowed = 'move';
                }
            }}
            onDragOver={e => {
                if (movable && e.dataTransfer.types.includes(DRAG_TYPE)) {
                    e.preventDefault();
                    setOver(true);
                }
            }}
            onDragLeave={() => setOver(false)}
            onDrop={e => {
                setOver(false);
                const from = e.dataTransfer.getData(DRAG_TYPE) as ColId;
                if (movable && from) {
                    e.preventDefault();
                    moveColumn(from, col as ColId);
                }
            }}
        >
            {k ? (
                <button className="gdp2-hsort" onClick={() => sortBy(k)}>
                    {label}
                    {on ? <span className="gdp2-arrow">{ui.sort.dir === 1 ? '↑' : '↓'}</span> : null}
                </button>
            ) : <span className="gdp2-hsort is-static">{label}</span>}
            {resizable ? (
                <span
                    className="gdp2-resize"
                    role="separator"
                    aria-orientation="vertical"
                    onPointerDown={e => startResize(e, col, ui.layout.widths[col] ?? 100)}
                />
            ) : null}
        </span>
    );
};

/* ---- 名字那一格（表格、卡片、多栏共用） --------------------------------------- */

/** 星标：置顶到最上面的「星标」组。点它不选中这一行。 */
export const StarButton: React.FC<{entry: Entry; on: boolean}> = ({entry, on}) => (
    <button
        className={`gdp2-star${on ? ' is-on' : ''}`}
        title={on ? t('取消星标') : t('加星标（置顶）')}
        aria-pressed={on}
        onMouseDown={e => e.stopPropagation()}
        onDoubleClick={e => e.stopPropagation()}
        onClick={e => {
            e.stopPropagation();
            togglePin(entry.key);
        }}
    ><Icon name="star" size={14} /></button>
);

/**
 * 名字：前面一格放类型图标（悬停或已经勾了东西时换成勾选框，所以名字不会左右挪），后面是
 * 云变量标记、名字、断点红点。`short` 时不再写分类前缀（已经在分类那一层下面了）。
 */
export const NameBlock: React.FC<{
    entry: Entry;
    short: boolean;
    context?: string;
    typeIcons: boolean;
    checked: boolean;
    checkedSet: Set<string>;
    renaming: boolean;
    onRenameDone: () => void;
}> = ({entry, short, context, typeIcons, checked, checkedSet, renaming, onRenameDone}) => {
    const breaking = useTicked(() => isBreaking(entry), [entry]);
    const checkable = entry.kind !== 'sensor';
    return (
        <>
            {typeIcons || checked ? (
                <span className={`gdp2-slot${checkable ? ' is-checkable' : ''}`}>
                    {typeIcons ? <TypeIcon entry={entry} /> : null}
                    {checkable ? <CheckBox entryKey={entry.key} on={checked} checked={checkedSet} /> : null}
                </span>
            ) : null}
            {renaming ? <RenameInput entry={entry} onDone={onRenameDone} /> : (
                <>
                    {entry.cloud ? <span className="gdp2-cloud" title={t('云变量')}><Icon name="cloud" size={13} /></span> : null}
                    <span className="gdp2-name">
                        {!short && entry.category ? <span className="gdp2-dim">{entry.category} / </span> : null}
                        {short ? entryTitle(entry) : entryTitle(entry)}
                    </span>
                    {context ? <span className="gdp2-context">{context}</span> : null}
                    {breaking ? <span className="gdp2-bp" title={t('被修改时暂停')} /> : null}
                </>
            )}
        </>
    );
};

const EntryRow: React.FC<{
    row: Extract<Row, {type: 'entry'}>;
    top: number;
    cols: ColId[];
    typeIcons: boolean;
    snap: Snapshot | null;
    selected: boolean;
    starred: boolean;
    editing: boolean;
    alt: boolean;
    checked: boolean;
    checkedSet: Set<string>;
    renaming: boolean;
    onEdit: (key: string | null) => void;
    onRename: (key: string | null) => void;
    onPick: (e: React.MouseEvent, key: string) => void;
    onMenu: (e: React.MouseEvent, entry: Entry) => void;
    measure?: (el: HTMLElement | null) => void;
}> = ({row, top, cols, typeIcons, snap, selected, starred, editing, alt, checked, checkedSet, renaming, onEdit, onRename, onPick, onMenu, measure}) => {
    const {entry} = row;
    const inlineEditable = useTicked(() => canEdit(entry) && entry.kind === 'var' &&
        !(entry.scope === 'local' && instancesOf(entry).length > 1) && !jsonShapeOf(variableOf(entry)?.value) &&
        !describeValue(variableOf(entry)?.value), [entry]);
    const cell = (c: ColId): React.ReactNode => {
        switch (c) {
        case 'value': return <ValueCell key={c} entry={entry} editing={editing} onEdit={on => onEdit(on ? entry.key : null)} />;
        case 'owner': return <span key={c} className="gdp2-cell is-owner" title={row.owner}>{row.owner}</span>;
        case 'snap': return snap ? <SnapCell key={c} entry={entry} snap={snap} /> : <span key={c} />;
        case 'spark': return <Spark key={c} entry={entry} />;
        case 'changed': return <ChangedCell key={c} entry={entry} />;
        case 'refs': return <RefsCell key={c} entry={entry} />;
        }
        return null;
    };
    return (
        <div
            ref={measure}
            className={`gdp2-row${selected ? ' is-selected' : ''}${checked ? ' is-checked' : ''}${alt ? ' is-alt' : ''}${row.depth ? ' is-deep' : ''}`}
            style={{top}}
            role="row"
            aria-selected={selected || checked}
            data-key={entry.key}
            onMouseDown={e => {
                if (e.button === 0) {
                    onPick(e, entry.key);
                }
            }}
            onDoubleClick={e => {
                // 双击名字改名，双击别处改值
                if ((e.target as HTMLElement).closest('.is-name') && canRename(entry)) {
                    onRename(entry.key);
                } else if (inlineEditable) {
                    onEdit(entry.key);
                }
            }}
            onContextMenu={e => onMenu(e, entry)}
        >
            <LiveDot entry={entry} />
            <span className="gdp2-cell is-name" title={renaming ? undefined : t('{name}（双击改名）', {name: entry.name})}>
                <NameBlock
                    entry={entry}
                    short={row.short}
                    context={row.context}
                    typeIcons={typeIcons}
                    checked={checked}
                    checkedSet={checkedSet}
                    renaming={renaming}
                    onRenameDone={() => onRename(null)}
                />
                <span className="gdp2-spacer" />
                {entry.kind !== 'sensor' ? <StarButton entry={entry} on={starred} /> : null}
            </span>
            {cols.map(cell)}
        </div>
    );
};

/* ---- 行 ---------------------------------------------------------------------- */

const GROUP_ICON: Record<string, IconName> = {pins: 'star', stage: 'stage', scene: 'scene', sprite: 'sprite', sensor: 'sensor', ext: 'sparkle'};

const catKey = (groupKey: string, category: string): string => `${groupKey}/cat:${category}`;

/** 这一项在哪个组、哪个分类下（展开它们用）。 */
const containersOf = (structure: Structure, key: string): string[] => {
    const g = structure.groups.find(x => x.entries.some(e => e.key === key));
    const e = structure.byKey.get(key);
    if (!g || !e) {
        return [];
    }
    return e.category ? [g.key, catKey(g.key, e.category)] : [g.key];
};

/** 从别处（概览、F3 调试信息）选中一项：展开它所在的组和分类、选中、滚过去。 */
export const revealEntry = (structure: Structure, key: string): void => {
    openKeys(containersOf(structure, key));
    setPendingReveal(key);
    select(key);
};

export const isStarred = (key: string): boolean => getDataPanelState().pins.includes(key);

/**
 * 组和分类默认收着（星标组默认展开）：作品里一两百个变量，一打开就全铺开谁也看不过来。
 * 搜索、筛选时全部展开 —— 要看的就是搜出来的那几项。
 */
const buildRows = (
    structure: Structure, kind: 'var' | 'list', pins: string[], collapsed: Set<string>, opened: Set<string>,
    flat: boolean, filtering: boolean, keep: (e: Entry) => boolean, arrange: (list: Entry[]) => Entry[]
): Row[] => {
    const out: Row[] = [];
    const ofKind = (e: Entry): boolean => (kind === 'list' ? e.kind === 'list' : e.kind !== 'list');
    if (flat) {
        arrange(structure.groups.flatMap(g => g.entries).filter(e => ofKind(e) && keep(e)))
            .forEach(e => out.push({type: 'entry', key: e.key, entry: e, owner: ownerLabel(e), depth: 0, short: false}));
        return out;
    }
    const starred = pins.map(k => structure.byKey.get(k)).filter((e): e is Entry => !!e && ofKind(e) && keep(e));
    if (starred.length > 0) {
        const off = !filtering && collapsed.has('g:pins');
        out.push({type: 'group', key: 'g:pins', title: t('星标'), icon: 'star', count: starred.length, total: starred.length, collapsed: off});
        if (!off) {
            starred.forEach(e => out.push({
                type: 'entry', key: `pin/${e.key}`, entry: e, owner: ownerLabel(e), depth: 0, short: false, context: ownerLabel(e)
            }));
        }
    }
    for (const g of structure.groups) {
        const all = g.entries.filter(ofKind);
        if (all.length === 0) {
            continue;
        }
        const list = arrange(all.filter(keep));
        if (list.length === 0 && filtering) {
            continue;
        }
        const off = !filtering && !opened.has(g.key);
        out.push({type: 'group', key: g.key, title: g.kind === 'ext' ? t('扩展「{name}」', {name: g.label}) : groupTitle(g as Any), icon: GROUP_ICON[g.kind] ?? 'folder', count: list.length, total: all.length, collapsed: off});
        if (off) {
            continue;
        }
        // 分类像文件夹一样排在前面，收在可折叠的头下面（和积木栏的折叠分组同一套规则）；没分类的跟在后面
        const cats = new Map<string, Entry[]>();
        for (const e of list) {
            if (e.category) {
                const at = cats.get(e.category);
                if (at) {
                    at.push(e);
                } else {
                    cats.set(e.category, [e]);
                }
            }
        }
        for (const [cat, items] of [...cats].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN', {numeric: true}))) {
            const key = catKey(g.key, cat);
            const catOff = !filtering && !opened.has(key);
            out.push({type: 'cat', key, title: cat, count: items.length, collapsed: catOff});
            if (!catOff) {
                items.forEach(e => out.push({type: 'entry', key: e.key, entry: e, owner: ownerLabel(e), depth: 1, short: true}));
            }
        }
        list.filter(e => !e.category).forEach(e => out.push({type: 'entry', key: e.key, entry: e, owner: ownerLabel(e), depth: 0, short: false}));
    }
    return out;
};

export const toggleRow = (key: string): void => {
    if (key === 'g:pins') {
        toggleCollapsed(key);
    } else {
        toggleOpened(key);
    }
};

/* ---- 表 ---------------------------------------------------------------------- */

const VarTable: React.FC<{structure: Structure; width: number; kind: 'var' | 'list'; sidebar?: boolean}> = ({structure, width, kind, sidebar}) => {
    const st = useDataPanelState();
    const ui = useUi();
    // 列表页左边那一栏：只要名字和项数，排版固定是表格
    const layout: Layout = sidebar ? {...ui.layout, view: 'table', typeIcons: true, grouping: ui.layout.grouping} : ui.layout;
    const snap = useSnapshot();
    const q = useMemo(() => parseQuery(st.query), [st.query]);
    const [editing, setEditing] = useState<string | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const checked = ui.checked;
    const filters = ui.filters;

    const dynamic = q.kind !== 'none' || DYNAMIC.some(f => filters.has(f)) || ui.sort.key === 'value' || ui.sort.key === 'changed';
    /*
     * 看值的筛选 / 排序：每半秒对一次，结果拼成一串，没变就不重排。不看值时这串恒为空，
     * 名单、星标、折叠变了才重排。
     */
    const [order, setOrder] = useState('');
    const computeOrder = useCallback((): string => {
        if (!dynamic) {
            return '';
        }
        const keys: string[] = [];
        for (const g of structure.groups) {
            const list = g.entries.filter(e => matchesQuery(q, e) && passes(e, filters, snap));
            if (ui.sort.key !== 'name') {
                list.sort(compare(ui.sort.key, ui.sort.dir));
            }
            list.forEach(e => keys.push(e.key));
        }
        return keys.join('\u0001') || '\u0002';
    }, [dynamic, structure, q, filters, ui.sort, snap]);
    useEffect(() => {
        setOrder(computeOrder());
        if (!dynamic) {
            return;
        }
        const timer = window.setInterval(() => setOrder(computeOrder()), REFILTER_MS);
        return () => window.clearInterval(timer);
    }, [computeOrder, dynamic]);
    const refGen = useTicked(() => refGeneration(), []);

    const rows = useMemo((): Row[] => {
        const hit = dynamic ? new Set(order.split('\u0001')) : null;
        const rank = dynamic ? new Map(order.split('\u0001').map((k, i) => [k, i])) : null;
        const keep = (e: Entry): boolean => (hit ? hit.has(e.key) : passes(e, filters, snap));
        const arrange = (list: Entry[]): Entry[] => {
            if (rank && ui.sort.key !== 'name') {
                return list.slice().sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0));
            }
            return list.slice().sort(compare(ui.sort.key, ui.sort.dir));
        };
        const filtering = q.kind !== 'none' || filters.size > 0;
        return buildRows(structure, kind, st.pins, st.collapsed, ui.opened, layout.grouping === 'flat', filtering, keep, arrange);
    }, [structure, kind, st.pins, st.collapsed, ui.opened, layout.grouping, ui.sort, filters, q, order, dynamic, snap, refGen]); // eslint-disable-line react-hooks/exhaustive-deps

    // 斑马纹按组内的序号算：每组第一行都是同一种底色
    const alts = useMemo(() => {
        const out = new Uint8Array(rows.length);
        let k = 0;
        rows.forEach((r, i) => {
            if (r.type !== 'entry') {
                k = 0;
            } else {
                out[i] = k++ % 2;
            }
        });
        return out;
    }, [rows]);

    const cols: ColId[] = sidebar ? ['value'] : visibleCols(layout, !!snap, width);
    const template = sidebar ? 'minmax(0, 1fr) 72px' : templateOf(layout, cols);

    const virtual = useVirtualRows(rows.length, layout.density === 'compact' ? 26 : 32);
    const box = useRef<HTMLDivElement | null>(null);
    const scroller = virtual.scroller;
    const attach = useCallback((el: HTMLDivElement | null) => {
        box.current = el;
        scroller(el);
    }, [scroller]);

    useEffect(() => {
        const k = takePendingReveal();
        const i = k ? rows.findIndex(r => r.type === 'entry' && r.entry.key === k) : -1;
        if (i >= 0) {
            virtual.reveal(i);
        } else if (k) {
            setPendingReveal(k);
        }
    }, [rows, st.selected]); // eslint-disable-line react-hooks/exhaustive-deps

    const entryRows = rows.filter((r): r is Extract<Row, {type: 'entry'}> => r.type === 'entry');
    const keyOrder = entryRows.map(r => r.entry.key);
    const onPick = (e: React.MouseEvent, key: string): void => pick(e, key, keyOrder, checked);
    const entriesOf = (keys: Iterable<string>): Entry[] => [...keys].map(k => structure.byKey.get(k)).filter((x): x is Entry => !!x);
    const move = (delta: number): void => {
        if (entryRows.length === 0) {
            return;
        }
        const at = entryRows.findIndex(r => r.entry.key === st.selected);
        const next = entryRows[Math.max(0, Math.min(entryRows.length - 1, at < 0 ? 0 : at + delta))];
        select(next.entry.key);
        virtual.reveal(rows.indexOf(next));
    };

    const openMenu = (e: React.MouseEvent, entry: Entry): void => {
        e.preventDefault();
        const at = {x: e.clientX, y: e.clientY};
        // 在勾着的几项里右键：对这一批
        if (checked.size > 1 && checked.has(entry.key)) {
            const batch = entriesOf(checked);
            const allStarred = batch.every(x => st.pins.includes(x.key));
            setMenu({
                ...at, items: [
                    {
                        icon: <Icon name="star" />,
                        label: allStarred ? t('取消星标 {n} 项', {n: batch.length}) : t('加星标 {n} 项', {n: batch.length}),
                        onClick: () => batch.forEach(x => {
                            if (st.pins.includes(x.key) === allStarred) {
                                togglePin(x.key);
                            }
                        })
                    },
                    {icon: <Icon name="folderMove" />, label: t('移到分类…'), onClick: () => setUi({catPop: {keys: batch.map(x => x.key), ...at}})},
                    {icon: <Icon name="copy" />, label: t('复制名字'), onClick: () => void copyText(batch.map(x => x.name).join('\n'))},
                    {icon: <Icon name="x" />, label: t('取消选择'), onClick: () => setChecked(new Set())},
                    {icon: <Icon name="trash" />, label: t('删除 {n} 项…', {n: batch.length}), dangerous: true, border: true, onClick: () => void confirmDelete(batch)}
                ]
            });
            return;
        }
        if (checked.size && !checked.has(entry.key)) {
            setChecked(new Set());
        }
        select(entry.key);
        const starred = st.pins.includes(entry.key);
        const value = rawOf(entry);
        const why = deleteProblem(entry);
        const items: ContextMenuItem[] = [
            {icon: <Icon name="star" />, label: starred ? t('取消星标') : t('加星标（置顶）'), disabled: entry.kind === 'sensor', onClick: () => togglePin(entry.key)},
            {
                icon: <Icon name="overlay" />,
                label: t('加到调试信息'),
                onClick: () => {
                    if (!requestAddToDebugOverlay(sourceOf(entry))) {
                        toast.info(t('调试信息暂不可用'));
                    }
                }
            },
            {
                icon: <Icon name="pause" />,
                label: isBreaking(entry) ? t('取消「被修改时暂停」') : t('被修改时暂停'),
                disabled: entry.kind !== 'var',
                onClick: () => toggleBreak(entry, null)
            },
            {
                icon: <Icon name="equals" />,
                label: t('修改值'),
                border: true,
                hint: 'Enter',
                disabled: !canEdit(entry) || entry.kind !== 'var',
                onClick: () => setEditing(entry.key)
            },
            {
                icon: <Icon name="copy" />,
                label: t('复制值'),
                disabled: Array.isArray(value) && value.length > 200000,
                onClick: () => void copyText(Array.isArray(value) ? value.join('\n') : String(value ?? ''))
            },
            {icon: <Icon name="copy" />, label: t('复制名字'), onClick: () => void copyText(entry.name)},
            {icon: <Icon name="rename" />, label: t('重命名'), hint: 'F2', border: true, disabled: !canRename(entry), onClick: () => setRenaming(entry.key)},
            {
                icon: <Icon name="folderMove" />,
                label: t('移到分类…'),
                disabled: !canRename(entry),
                onClick: () => setUi({catPop: {keys: [entry.key], ...at}})
            },
            {
                icon: <Icon name="trash" />,
                label: t('删除'),
                dangerous: true,
                disabled: entry.kind === 'sensor' || !!why,
                hint: entry.kind !== 'sensor' && why ? why : 'Delete',
                onClick: () => void confirmDelete([entry])
            }
        ];
        setMenu({...at, items});
    };

    const body: React.ReactNode[] = [];
    for (let i = virtual.start; i < Math.min(virtual.end, rows.length); i++) {
        const row = rows[i];
        const top = virtual.top(i);
        if (row.type === 'group' || row.type === 'cat') {
            body.push(
                <div
                    key={row.key}
                    ref={i === virtual.start ? virtual.measure : undefined}
                    className={`gdp2-row is-${row.type}${row.collapsed ? ' is-collapsed' : ''}`}
                    style={{top}}
                    onClick={() => toggleRow(row.key)}
                >
                    <span className="gdp2-caret" aria-hidden="true" />
                    <Icon name={row.type === 'group' ? row.icon : 'folder'} size={14} />
                    <span className="gdp2-gtitle">{row.title}</span>
                    <span className="gdp2-gcount">
                        {row.type === 'group' && row.count !== row.total ? `${fmtCount(row.count)} / ${fmtCount(row.total)}` : fmtCount(row.count)}
                    </span>
                </div>
            );
            continue;
        }
        body.push(
            <EntryRow
                key={row.key}
                measure={i === virtual.start ? virtual.measure : undefined}
                row={row}
                top={top}
                cols={cols}
                typeIcons={layout.typeIcons}
                snap={snap}
                selected={st.selected === row.entry.key}
                starred={st.pins.includes(row.entry.key)}
                editing={editing === row.entry.key}
                alt={alts[i] === 1}
                checked={checked.has(row.entry.key)}
                checkedSet={checked}
                renaming={renaming === row.entry.key && !row.key.startsWith('pin/')}
                onEdit={setEditing}
                onRename={setRenaming}
                onPick={onPick}
                onMenu={openMenu}
            />
        );
    }

    const keyDown = (e: React.KeyboardEvent): void => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            setChecked(new Set(keyOrder.filter(k => structure.byKey.get(k)?.kind !== 'sensor')));
            return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
            const target = checked.size ? entriesOf(checked) : entriesOf(st.selected ? [st.selected] : []);
            if (target.length) {
                e.preventDefault();
                void confirmDelete(target);
            }
            return;
        }
        if (e.key === 'F2' && st.selected) {
            const entry = structure.byKey.get(st.selected);
            if (entry && canRename(entry)) {
                e.preventDefault();
                setRenaming(entry.key);
            }
            return;
        }
        if (e.key === 'Escape' && checked.size) {
            setChecked(new Set());
            return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && layout.view !== 'table')) {
            e.preventDefault();
            move(e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1);
        } else if (e.key === 'Enter' && st.selected) {
            const entry = structure.byKey.get(st.selected);
            if (entry && entry.kind === 'var' && canEdit(entry)) {
                e.preventDefault();
                setEditing(entry.key);
            }
        } else if (e.key === 'Escape') {
            if (st.query) {
                setQuery('');
            } else {
                select(null);
            }
        }
    };
    const filtering = q.kind !== 'none' || filters.size > 0;
    const emptyNote = (
        <div className="gdp2-empty">
            {filtering ? t('没有符合条件的项') : kind === 'list' ? t('作品里还没有列表') : t('作品里还没有变量')}
        </div>
    );

    if (layout.view !== 'table') {
        return (
            <>
                <GridView
                    mode={layout.view}
                    rows={rows}
                    width={width}
                    layout={layout}
                    snap={snap}
                    selected={st.selected}
                    pins={st.pins}
                    editing={editing}
                    renaming={renaming}
                    checked={checked}
                    onEdit={setEditing}
                    onRename={setRenaming}
                    onPick={onPick}
                    onMenu={openMenu}
                    onKeyDown={keyDown}
                    empty={emptyNote}
                />
                {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            </>
        );
    }

    return (
        <div
            className={`gdp2-table is-${layout.density} is-rules-${layout.rules}${checked.size ? ' has-checked' : ''}${sidebar ? ' is-sidebar' : ''}`}
            style={{'--gdp2-cols': template} as React.CSSProperties}
        >
            <div className="gdp2-thead" role="row">
                <HeadCell col="name" label={t('名字')} fixed={sidebar} />
                {cols.map(c => <HeadCell key={c} col={c} label={sidebar ? t('项数') : t(COL_LABEL[c])} fixed={sidebar} />)}
            </div>
            <div
                className="gdp2-tbody"
                ref={attach}
                onScroll={virtual.onScroll}
                tabIndex={0}
                role="grid"
                onKeyDown={keyDown}
            >
                {rows.length === 0 ? emptyNote : <div style={{height: virtual.space, position: 'relative'}}>{body}</div>}
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

export default VarTable;

/** 状态栏、概览、筛选数量共用：整张名单里各类各有几项。 */
export const countAll = (
    structure: Structure, snap: Snapshot | null, pins: string[], kind?: 'var' | 'list'
): Record<Filter | 'all' | 'vars' | 'lists', number> => {
    const out: Record<Filter | 'all' | 'vars' | 'lists', number> = {all: 0, vars: 0, lists: 0, starred: 0, live: 0, unused: 0, odd: 0, cloud: 0, diff: 0};
    const now = performance.now();
    for (const e of structure.byKey.values()) {
        out.all++;
        if (e.kind === 'list') {
            out.lists++;
        } else {
            out.vars++;
        }
        // 筛选的数量只数这一页的那一类
        if (kind && (kind === 'list') !== (e.kind === 'list')) {
            continue;
        }
        if (pins.includes(e.key)) {
            out.starred++;
        }
        if (e.cloud) {
            out.cloud++;
        }
        if (isLive(e.key, now)) {
            out.live++;
        }
        if (unused(e)) {
            out.unused++;
        }
        if (oddOf(e)) {
            out.odd++;
        }
        if (snap && differsFromSnapshot(e) === true) {
            out.diff++;
        }
    }
    return out;
};

export {rawOf};
