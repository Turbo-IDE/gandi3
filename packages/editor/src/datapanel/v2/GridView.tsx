/**
 * 变量页的另外两种排版（表格之外）：
 *
 * - 卡片：一项一张卡片，类型图标和名字、大号的值，打开了「最近 10 秒」就带一条走势，打开了上次变化 /
 *   写读 / 快照就在卡片底下一行。适合盯着十几个关键数看。
 * - 多栏：名字和值成对排成好几栏，每对底下一条细线。适合宽屏上一眼扫几百个变量。
 *
 * 和表格用同一份行（分组、分类、筛选、排序、星标都一样），只是排法不同。按「行」虚拟滚动：分组头、
 * 分类头各一行，之后每 N 项一行（N 按面板宽度算），只画看得见的那几行。行高写死在这里、和 v2.css
 * 对齐，乘 `uiPx()` 跟着界面缩放走。
 */
import React, {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {t} from '@/i18n';
import {uiPx} from '@/ui/uiScale';
import type {Entry} from '../model';
import {canEdit, instancesOf, jsonShapeOf, variableOf} from '../source';
import {fmtCount} from '../summary';
import {useTicked} from '../tick';
import type {Snapshot} from './snapshot';
import type {Layout} from './ui';
import {canRename} from './edits';
import {Icon} from './icons';
import {describeValue} from '../values';
import {ChangedCell, LiveDot, NameBlock, RefsCell, SnapCell, Spark, StarButton, toggleRow, ValueCell, type Row} from './VarTable';

const GROUP_H = 40;
const CAT_H = 34;
const CARD_MIN = 200;
const CARD_GAP = 10;
const SHEET_MIN = 280;
const SHEET_GAP = 28;
const PAD_X = 16;

type Line =
    | {type: 'head'; row: Extract<Row, {type: 'group' | 'cat'}>}
    | {type: 'items'; rows: Extract<Row, {type: 'entry'}>[]; alt: boolean; deep: boolean};

interface ItemProps {
    row: Extract<Row, {type: 'entry'}>;
    layout: Layout;
    snap: Snapshot | null;
    selected: boolean;
    starred: boolean;
    editing: boolean;
    showOwner: boolean;
    checked: boolean;
    checkedSet: Set<string>;
    renaming: boolean;
    onEdit: (key: string | null) => void;
    onRename: (key: string | null) => void;
    onPick: (e: React.MouseEvent, key: string) => void;
    onMenu: (e: React.MouseEvent, entry: Entry) => void;
}

const useInlineEditable = (entry: Entry): boolean => useTicked(() => canEdit(entry) && entry.kind === 'var' &&
    !(entry.scope === 'local' && instancesOf(entry).length > 1) && !jsonShapeOf(variableOf(entry)?.value) &&
    !describeValue(variableOf(entry)?.value), [entry]);

/** 两种排版共用：按下选择（带 Ctrl / Shift），双击名字改名、双击别处改值。 */
const itemHandlers = (p: ItemProps, editable: boolean) => ({
    'data-key': p.row.entry.key,
    onMouseDown: (e: React.MouseEvent) => {
        if (e.button === 0) {
            p.onPick(e, p.row.entry.key);
        }
    },
    onDoubleClick: (e: React.MouseEvent) => {
        if ((e.target as HTMLElement).closest('.gdp2-name') && canRename(p.row.entry)) {
            p.onRename(p.row.entry.key);
        } else if (editable) {
            p.onEdit(p.row.entry.key);
        }
    },
    onContextMenu: (e: React.MouseEvent) => p.onMenu(e, p.row.entry)
});

const Name: React.FC<{p: ItemProps}> = ({p}) => (
    <NameBlock
        entry={p.row.entry}
        short={p.row.short}
        context={p.showOwner ? p.row.owner : p.row.context}
        typeIcons={p.layout.typeIcons}
        checked={p.checked}
        checkedSet={p.checkedSet}
        renaming={p.renaming}
        onRenameDone={() => p.onRename(null)}
    />
);

const Card: React.FC<ItemProps> = p => {
    const {row, layout, snap, selected, starred, editing, onEdit} = p;
    const {entry} = row;
    const editable = useInlineEditable(entry);
    const on = (c: string): boolean => !layout.hidden.includes(c as never);
    const foot = on('changed') || on('refs') || (on('snap') && !!snap);
    return (
        <div className={`gdp2-card${selected ? ' is-selected' : ''}${p.checked ? ' is-checked' : ''}`} {...itemHandlers(p, editable)}>
            <LiveDot entry={entry} />
            <div className="gdp2-card-head">
                <Name p={p} />
                <span className="gdp2-spacer" />
                {entry.kind !== 'sensor' ? <StarButton entry={entry} on={starred} /> : null}
            </div>
            <div className="gdp2-card-value">
                <ValueCell entry={entry} editing={editing} onEdit={v => onEdit(v ? entry.key : null)} />
            </div>
            {on('spark') ? <Spark entry={entry} /> : null}
            {foot ? (
                <div className="gdp2-card-foot">
                    {on('snap') && snap ? <span className="gdp2-card-meta"><Icon name="camera" size={12} /><SnapCell entry={entry} snap={snap} /></span> : null}
                    {on('changed') ? <span className="gdp2-card-meta"><Icon name="clock" size={12} /><ChangedCell entry={entry} /></span> : null}
                    <span className="gdp2-spacer" />
                    {on('refs') ? <RefsCell entry={entry} /> : null}
                </div>
            ) : null}
        </div>
    );
};

const SheetItem: React.FC<ItemProps> = p => {
    const {row, starred, editing, onEdit, selected} = p;
    const {entry} = row;
    const editable = useInlineEditable(entry);
    return (
        <div className={`gdp2-sitem${selected ? ' is-selected' : ''}${p.checked ? ' is-checked' : ''}`} {...itemHandlers(p, editable)}>
            <LiveDot entry={entry} />
            <span className="gdp2-sname">
                <Name p={p} />
                {entry.kind !== 'sensor' ? <StarButton entry={entry} on={starred} /> : null}
            </span>
            <ValueCell entry={entry} editing={editing} onEdit={v => onEdit(v ? entry.key : null)} />
        </div>
    );
};

const GridView: React.FC<{
    mode: 'cards' | 'sheet';
    rows: Row[];
    width: number;
    layout: Layout;
    snap: Snapshot | null;
    selected: string | null;
    pins: string[];
    editing: string | null;
    renaming: string | null;
    checked: Set<string>;
    onEdit: (key: string | null) => void;
    onRename: (key: string | null) => void;
    onPick: (e: React.MouseEvent, key: string) => void;
    onMenu: (e: React.MouseEvent, entry: Entry) => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
    empty: React.ReactNode;
}> = ({mode, rows, width, layout, snap, selected, pins, editing, renaming, checked, onEdit, onRename, onPick, onMenu, onKeyDown, empty}) => {
    const box = useRef<HTMLDivElement>(null);
    const [scroll, setScroll] = useState(0);
    const [view, setView] = useState(600);
    useLayoutEffect(() => {
        const el = box.current;
        if (!el) {
            return;
        }
        const ro = new ResizeObserver(() => setView(el.clientHeight));
        ro.observe(el);
        setView(el.clientHeight);
        return () => ro.disconnect();
    }, []);

    const s = uiPx(1);
    const cards = mode === 'cards';
    const spark = !layout.hidden.includes('spark');
    const foot = !layout.hidden.includes('changed') || !layout.hidden.includes('refs') || (!layout.hidden.includes('snap') && !!snap);
    const itemH = cards ? 72 + (spark ? 26 : 0) + (foot ? 24 : 0) : (layout.density === 'compact' ? 26 : 32);
    const gapY = cards ? CARD_GAP : 0;
    const minW = (cards ? CARD_MIN : SHEET_MIN) * s;
    const gapX = (cards ? CARD_GAP : SHEET_GAP) * s;
    const perLine = Math.max(1, Math.floor((width - PAD_X * 2 * s + gapX) / (minW + gapX)));
    const showOwner = layout.grouping === 'flat' && !layout.hidden.includes('owner');

    const lines = useMemo((): Line[] => {
        const out: Line[] = [];
        let run: Extract<Row, {type: 'entry'}>[] = [];
        const flush = (): void => {
            for (let i = 0, k = 0; i < run.length; i += perLine, k++) {
                out.push({type: 'items', rows: run.slice(i, i + perLine), alt: k % 2 === 1, deep: run[0].depth === 1});
            }
            run = [];
        };
        for (const r of rows) {
            if (r.type === 'entry') {
                if (run.length && run[0].depth !== r.depth) {
                    flush();
                }
                run.push(r);
            } else {
                flush();
                out.push({type: 'head', row: r});
            }
        }
        flush();
        return out;
    }, [rows, perLine]);

    const heightOf = useCallback((l: Line): number => (l.type === 'head'
        ? (l.row.type === 'group' ? GROUP_H : CAT_H)
        : itemH + gapY) * s, [itemH, gapY, s]);
    const tops = useMemo(() => {
        const out = new Float64Array(lines.length + 1);
        for (let i = 0; i < lines.length; i++) {
            out[i + 1] = out[i] + heightOf(lines[i]);
        }
        return out;
    }, [lines, heightOf]);
    const total = tops[lines.length] + 12 * s;

    // 看得见的那几行，上下各多画一点
    const over = 200 * s;
    let first = 0;
    while (first < lines.length && tops[first + 1] < scroll - over) {
        first++;
    }
    let last = first;
    while (last < lines.length && tops[last] < scroll + view + over) {
        last++;
    }

    const items: React.ReactNode[] = [];
    for (let i = first; i < last; i++) {
        const l = lines[i];
        if (l.type === 'head') {
            const g = l.row;
            items.push(
                <div
                    key={g.key}
                    className={`gdp2-gline is-${g.type}${g.collapsed ? ' is-collapsed' : ''}`}
                    style={{top: tops[i], height: heightOf(l)}}
                    onClick={() => toggleRow(g.key)}
                >
                    <span className="gdp2-caret" aria-hidden="true" />
                    <Icon name={g.type === 'group' ? g.icon : 'folder'} size={14} />
                    <span className="gdp2-gtitle">{g.title}</span>
                    <span className="gdp2-gcount">{g.type === 'group' && g.count !== g.total ? `${fmtCount(g.count)} / ${fmtCount(g.total)}` : fmtCount(g.count)}</span>
                </div>
            );
            continue;
        }
        items.push(
            <div
                key={`l${i}:${l.rows[0].key}`}
                className={`gdp2-iline is-${mode}${l.alt ? ' is-alt' : ''}${l.deep ? ' is-deep' : ''}`}
                style={{top: tops[i], height: itemH * s, gridTemplateColumns: `repeat(${perLine}, minmax(0, 1fr))`, columnGap: gapX}}
            >
                {l.rows.map(r => {
                    const props: ItemProps = {
                        row: r, layout, snap, showOwner,
                        selected: selected === r.entry.key,
                        starred: pins.includes(r.entry.key),
                        editing: editing === r.entry.key,
                        checked: checked.has(r.entry.key),
                        checkedSet: checked,
                        renaming: renaming === r.entry.key && !r.key.startsWith('pin/'),
                        onEdit, onRename, onPick, onMenu
                    };
                    return cards ? <Card key={r.key} {...props} /> : <SheetItem key={r.key} {...props} />;
                })}
            </div>
        );
    }

    return (
        <div
            className={`gdp2-grid is-${mode} is-${layout.density} is-rules-${layout.rules}${checked.size ? ' has-checked' : ''}`}
            ref={box}
            tabIndex={0}
            onScroll={e => setScroll((e.target as HTMLElement).scrollTop)}
            onKeyDown={onKeyDown}
            aria-label={t('变量')}
        >
            {rows.length === 0 ? empty : <div style={{height: total, position: 'relative'}}>{items}</div>}
        </div>
    );
};

export default GridView;
