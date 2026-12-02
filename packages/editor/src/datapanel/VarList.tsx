/**
 * 左栏：搜索框和按作用域分组的变量表（虚拟滚动）。
 *
 * 名单来自 model（只在名单真变时换对象）；每一行的值由那一行自己按节拍读（`useTicked`），
 * 所以作品跑着的时候重画的只有值变了的那几行，而且只有滚进视口的行才读值。
 */
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {t} from '@/i18n';
import {uiPx} from '@/ui/uiScale';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';
import type {Entry, Group, Structure} from './model';
import {instancesOf, sensorValue, sourceOf, variableOf} from './source';
import {nameMatches, parseQuery, valueMatches, type Query} from './query';
import {entryTitle, summaryKey, summaryOf, fmtCount} from './summary';
import {select, setQuery, toggleCollapsed, togglePin, useDataPanelState} from './store';
import {useTicked} from './tick';
import {requestAddToDebugOverlay} from './bus';

/** 行高，和 datapanel.css 里 `.gdp-row` 的高度一致（CSS 那边经 --g-ui 缩放，这里乘 uiPx）。 */
const ROW_PX = 26;
const FLASH_GAP_MS = 1000;

/** 云变量的名字照 Scratch 的规矩本来就以「☁ 」开头，那样就不再加一个标记。 */
const cloudMark = (e: Entry): boolean => e.cloud && !e.name.startsWith('☁');

export const groupTitle = (g: Group | {kind: 'pins'}): string => {
    switch (g.kind) {
    case 'pins': return t('已钉住');
    case 'stage': return t('舞台（全局）');
    case 'scene': return g.label ? t('场景变量 · {name}', {name: g.label}) : t('场景变量');
    case 'sprite': return t('角色「{name}」', {name: g.label});
    case 'sensor': return t('传感');
    }
    return '';
};

type Row =
    | {type: 'group'; key: string; title: string; count: number; collapsed: boolean}
    | {type: 'cat'; key: string; label: string; count: number; collapsed: boolean}
    | {type: 'entry'; key: string; entry: Entry; depth: number; context: string | null};

/** 一项合不合搜索条件。条件对列表只认「空」，对克隆体的私有变量是「任一个值合」。 */
const matches = (q: Query, e: Entry): boolean => {
    if (q.kind === 'none') {
        return true;
    }
    if (nameMatches(q, e.name) || (e.kind === 'sensor' && nameMatches(q, entryTitle(e)))) {
        return true;
    }
    if (e.kind === 'sensor') {
        return valueMatches(q, sensorValue(e.varId as 'timer'));
    }
    if (e.kind === 'list') {
        const v = variableOf(e)?.value;
        return q.kind === 'empty' && Array.isArray(v) && v.length === 0;
    }
    if (e.scope === 'local') {
        const all = instancesOf(e);
        if (all.length > 1) {
            return all.some(target => valueMatches(q, target.variables?.[e.varId]?.value));
        }
    }
    return valueMatches(q, variableOf(e)?.value);
};

const contextOf = (e: Entry): string | null => {
    if (e.scope === 'local') {
        return e.ownerName;
    }
    if (e.scope === 'scene') {
        return t('本场景');
    }
    return e.scope === 'sensor' ? null : t('舞台');
};

const buildRows = (structure: Structure, pins: string[], collapsed: Set<string>, hits: Set<string> | null): Row[] => {
    const rows: Row[] = [];
    const pinned = pins.map(k => structure.byKey.get(k)).filter((e): e is Entry => !!e && (!hits || hits.has(e.key)));
    if (pinned.length > 0) {
        const off = collapsed.has('g:pins');
        rows.push({type: 'group', key: 'g:pins', title: groupTitle({kind: 'pins'}), count: pinned.length, collapsed: off});
        if (!off) {
            pinned.forEach(e => rows.push({type: 'entry', key: `pin/${e.key}`, entry: e, depth: 0, context: contextOf(e)}));
        }
    }
    for (const g of structure.groups) {
        const entries = hits ? g.entries.filter(e => hits.has(e.key)) : g.entries;
        if (entries.length === 0 && (hits || g.kind !== 'stage')) {
            continue;
        }
        // 搜索时不折叠：要看的就是搜出来的那几项
        const off = !hits && collapsed.has(g.key);
        rows.push({type: 'group', key: g.key, title: groupTitle(g), count: entries.length, collapsed: off});
        if (off) {
            continue;
        }
        // 分类 `分类//名字` 照积木栏的规则折叠：没分类的在前，同一分类的收成一个可折叠的头
        const plain = entries.filter(e => !e.category);
        plain.forEach(e => rows.push({type: 'entry', key: e.key, entry: e, depth: 0, context: null}));
        const cats = new Map<string, Entry[]>();
        entries.filter(e => e.category).forEach(e => {
            const list = cats.get(e.category);
            if (list) {
                list.push(e);
            } else {
                cats.set(e.category, [e]);
            }
        });
        for (const [cat, list] of [...cats].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN'))) {
            const key = `${g.key}/${cat}`;
            const catOff = !hits && collapsed.has(key);
            rows.push({type: 'cat', key, label: cat, count: list.length, collapsed: catOff});
            if (!catOff) {
                list.forEach(e => rows.push({type: 'entry', key: e.key, entry: e, depth: 1, context: null}));
            }
        }
    }
    return rows;
};

const KindIcon: React.FC<{entry: Entry}> = ({entry}) => {
    if (entry.kind === 'sensor') {
        return <span className="gdp-ico is-sensor" aria-hidden="true" />;
    }
    return <span className={`gdp-ico is-${entry.kind}`} aria-hidden="true" />;
};

const EntryRow: React.FC<{
    row: Extract<Row, {type: 'entry'}>;
    selected: boolean;
    pinned: boolean;
    top: number;
    onMenu: (e: React.MouseEvent, entry: Entry) => void;
}> = ({row, selected, pinned, top, onMenu}) => {
    const {entry} = row;
    const key = useTicked(() => summaryKey(summaryOf(entry)), [entry]);
    const [tone, text] = key.split('\u0000');
    /*
     * 值变了闪一下：换 key 重放动画；第一次画出来不闪。一直在变的值（每帧加一的计数器）一秒
     * 最多闪一次，不然那一格一直亮着，看不出谁刚变。
     */
    const [flash, setFlash] = useState(0);
    const was = useRef(key);
    const lastFlash = useRef(0);
    useEffect(() => {
        if (was.current !== key) {
            was.current = key;
            // 传感值（计时器、鼠标）本来就一直在变，闪了没有信息量，还让那一块一直重绘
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
    return (
        <div
            className={`gdp-row gdp-entry${selected ? ' is-selected' : ''}${row.depth ? ' is-nested' : ''}`}
            style={{top}}
            role="option"
            aria-selected={selected}
            data-key={entry.key}
            onMouseDown={() => select(entry.key)}
            onContextMenu={e => onMenu(e, entry)}
            title={entry.name}
        >
            <KindIcon entry={entry} />
            <span className="gdp-name">
                {cloudMark(entry) ? <span className="gdp-cloud" title={t('云变量')}>☁</span> : null}
                {entryTitle(entry)}
                {row.context ? <span className="gdp-context">{row.context}</span> : null}
            </span>
            {pinned && !row.key.startsWith('pin/') ? <span className="gdp-pinmark" title={t('已钉住')} /> : null}
            <span key={flash} className={`gdp-val is-${tone}${flash ? ' is-flash' : ''}`}>{text}</span>
        </div>
    );
};

const VarList: React.FC<{structure: Structure}> = ({structure}) => {
    const st = useDataPanelState();
    const q = useMemo(() => parseQuery(st.query), [st.query]);
    /*
     * 搜索结果也按节拍刷：「<0」这种条件，值一变命中的就变。结果拼成一串比，命中的那几项
     * 没变就不重排。
     */
    const hitKey = useTicked(() => {
        if (q.kind === 'none') {
            return '';
        }
        const keys: string[] = [];
        structure.groups.forEach(g => g.entries.forEach(e => {
            if (matches(q, e)) {
                keys.push(e.key);
            }
        }));
        return keys.join('\u0001') || '\u0002';
    }, [q, structure]);
    const hits = useMemo(() => (q.kind === 'none' ? null : new Set(hitKey === '\u0002' ? [] : hitKey.split('\u0001'))), [q, hitKey]);
    const rows = useMemo(() => buildRows(structure, st.pins, st.collapsed, hits), [structure, st.pins, st.collapsed, hits]);

    const box = useRef<HTMLDivElement>(null);
    const [scroll, setScroll] = useState(0);
    const [height, setHeight] = useState(400);
    useLayoutEffect(() => {
        const el = box.current;
        if (!el) {
            return;
        }
        const ro = new ResizeObserver(() => setHeight(el.clientHeight));
        ro.observe(el);
        setHeight(el.clientHeight);
        return () => ro.disconnect();
    }, []);
    const rowH = uiPx(ROW_PX);
    const start = Math.max(0, Math.floor(scroll / rowH) - 6);
    const end = Math.min(rows.length, Math.ceil((scroll + height) / rowH) + 6);

    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const onMenu = useCallback((e: React.MouseEvent, entry: Entry): void => {
        e.preventDefault();
        select(entry.key);
        const pinned = st.pins.includes(entry.key);
        const value = entry.kind === 'sensor' ? sensorValue(entry.varId as 'timer') : variableOf(entry)?.value;
        const items: ContextMenuItem[] = [
            {label: pinned ? t('取消钉住') : t('钉住'), onClick: () => togglePin(entry.key)},
            {
                label: t('加到调试信息'),
                onClick: () => {
                    if (!requestAddToDebugOverlay(sourceOf(entry))) {
                        toast.info(t('调试信息暂不可用'));
                    }
                }
            },
            {
                label: t('复制值'), border: true,
                disabled: entry.kind === 'list' && Array.isArray(value) && value.length > 200000,
                onClick: () => {
                    const text = Array.isArray(value) ? value.join('\n') : String(value ?? '');
                    void navigator.clipboard?.writeText(text).then(() => toast.success(t('已复制')), () => toast.error(t('复制失败')));
                }
            },
            {
                label: t('复制名字'),
                onClick: () => void navigator.clipboard?.writeText(entry.name).then(() => toast.success(t('已复制')), () => undefined)
            }
        ];
        setMenu({x: e.clientX, y: e.clientY, items, scope: 'data.entry', subject: {...entry}});
    }, [st.pins]);

    /* 上下键在条目之间走，选中的那一行滚进视口。 */
    const onKey = (e: React.KeyboardEvent): void => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') {
            return;
        }
        const entries = rows.map((r, i) => ({r, i})).filter(x => x.r.type === 'entry');
        if (entries.length === 0) {
            return;
        }
        e.preventDefault();
        const at = entries.findIndex(x => x.r.type === 'entry' && x.r.entry.key === st.selected);
        const next = entries[Math.max(0, Math.min(entries.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next.r.type === 'entry') {
            select(next.r.entry.key);
            const el = box.current;
            if (el) {
                const y = next.i * rowH;
                if (y < el.scrollTop) {
                    el.scrollTop = y;
                } else if (y + rowH > el.scrollTop + el.clientHeight) {
                    el.scrollTop = y + rowH - el.clientHeight;
                }
            }
        }
    };

    const visible: React.ReactNode[] = [];
    for (let i = start; i < end; i++) {
        const row = rows[i];
        const top = i * rowH;
        if (row.type === 'entry') {
            visible.push(
                <EntryRow
                    key={row.key} row={row} top={top} onMenu={onMenu}
                    selected={st.selected === row.entry.key}
                    pinned={st.pins.includes(row.entry.key)}
                />
            );
        } else {
            visible.push(
                <div
                    key={row.key}
                    className={`gdp-row gdp-${row.type}${row.collapsed ? ' is-collapsed' : ''}`}
                    style={{top}}
                    onClick={() => !hits && toggleCollapsed(row.key)}
                >
                    <span className="gdp-chev" aria-hidden="true" />
                    <span className="gdp-name">{row.type === 'group' ? row.title : row.label}</span>
                    <span className="gdp-count">{fmtCount(row.count)}</span>
                </div>
            );
        }
    }

    return (
        <div className="gdp-left">
            <div className="gdp-search">
                <input
                    type="search"
                    value={st.query}
                    placeholder={t('名字或值，如 <0')}
                    spellCheck={false}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Escape') {
                            setQuery('');
                        }
                    }}
                    title={t('支持条件：<0、>100、=NaN、空、=文本')}
                />
            </div>
            <div
                className="gdp-rows"
                ref={box}
                tabIndex={0}
                role="listbox"
                onScroll={e => setScroll(e.currentTarget.scrollTop)}
                onKeyDown={onKey}
            >
                <div style={{height: rows.length * rowH, position: 'relative'}}>{visible}</div>
                {hits && hits.size === 0 ? <div className="gdp-none">{t('没有符合条件的项')}</div> : null}
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

export default VarList;
