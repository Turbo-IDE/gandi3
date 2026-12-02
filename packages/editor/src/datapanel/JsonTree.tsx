/**
 * 树视图：变量里存的 JSON，或列表里每一项的 JSON，按树展开，叶子能直接改。
 *
 * 顶层是「项」：变量的话是根对象 / 数组的每个键，列表的话是每一项。只有展开了的项才去数它
 * 底下有几行，所以二十万项的列表开树视图也只是二十万个折着的行，不解析、不建对象；
 * 行号 → 哪一项靠展开表推（展开的通常只有几项）。
 */
import React, {useMemo, useState} from 'react';
import {t} from '@/i18n';
import {useVirtualRows} from '@/ui/useVirtualRows';
import {type Json, type JsonPath, leafFromInput, leafText} from './json';
import {jsonLabel} from './summary';

const ROW_PX = 22;

export interface TreeItems {
    count: number;
    /** 顶层第 i 项显示的键：对象是键名，数组 / 列表是序号。 */
    label: (i: number) => string;
    /** 路径里的第一段（对象的键或下标）。 */
    keyOf: (i: number) => string | number;
    /** 第 i 项的值（已解析）。 */
    value: (i: number) => Json;
}

interface Line {
    depth: number;
    path: JsonPath;
    label: string;
    value: Json;
}

const isBranch = (v: Json): v is Json[] | {[k: string]: Json} => !!v && typeof v === 'object';

const pathKey = (p: JsonPath): string => JSON.stringify(p);

/** 一个展开了的节点底下的行（不含它自己），按展开表递归。 */
const linesUnder = (value: Json, path: JsonPath, depth: number, open: Set<string>, out: Line[], cap: number): void => {
    if (!isBranch(value)) {
        return;
    }
    const stack: {value: Json; path: JsonPath; depth: number; keys: (string | number)[]; at: number}[] = [];
    const keysOf = (v: Json): (string | number)[] => (Array.isArray(v) ? v.map((_, i) => i) : Object.keys(v as object));
    stack.push({value, path, depth, keys: keysOf(value), at: 0});
    while (stack.length > 0 && out.length < cap) {
        const top = stack[stack.length - 1];
        if (top.at >= top.keys.length) {
            stack.pop();
            continue;
        }
        const k = top.keys[top.at++];
        const child = (top.value as Record<string | number, Json>)[k as never];
        const childPath = [...top.path, k];
        out.push({depth: top.depth, path: childPath, label: typeof k === 'number' ? String(k) : k, value: child});
        if (isBranch(child) && open.has(pathKey(childPath))) {
            stack.push({value: child, path: childPath, depth: top.depth + 1, keys: keysOf(child), at: 0});
        }
    }
};

/** 一层最多展开这么多行；再大的结构请看原文。 */
const SUB_CAP = 50000;

const JsonTree: React.FC<{
    items: TreeItems;
    /** 内容变了的标记：它一变，展开了的那几项重新数。 */
    version: unknown;
    editable: boolean;
    onEdit: (path: JsonPath, value: Json) => void;
    /** 一开始就展开的顶层项（变量的树默认展开第一层）。 */
    defaultOpen?: boolean;
}> = ({items, version, editable, onEdit, defaultOpen}) => {
    const [open, setOpen] = useState<Set<string>>(() => new Set());
    const [editing, setEditing] = useState<{key: string; draft: string} | null>(null);

    /*
     * 展开了的顶层项各自底下有几行。默认展开的那一层（变量的根）是「没在 open 里 = 开着」，
     * 记在 closed 里的才折起来——反过来存的话，第一次看到的就是一堆折着的键。
     */
    const isOpen = (key: string, top: boolean): boolean => (top && defaultOpen ? !open.has(`!${key}`) : open.has(key));
    const expanded = useMemo(() => {
        const list: {index: number; lines: Line[]}[] = [];
        const limit = Math.min(items.count, defaultOpen ? 2000 : items.count);
        const check = (i: number): void => {
            const path = [items.keyOf(i)];
            if (!isOpen(pathKey(path), true)) {
                return;
            }
            const value = items.value(i);
            if (!isBranch(value)) {
                return;
            }
            const lines: Line[] = [];
            linesUnder(value, path, 1, open, lines, SUB_CAP);
            list.push({index: i, lines});
        };
        if (defaultOpen) {
            for (let i = 0; i < limit; i++) {
                check(i);
            }
        } else {
            // 列表的树：只有点开过的才在 open 里，按 open 找那几项
            const idx = new Set<number>();
            open.forEach(k => {
                const p = JSON.parse(k.startsWith('!') ? k.slice(1) : k) as JsonPath;
                if (typeof p[0] === 'number') {
                    idx.add(p[0] - 0);
                }
            });
            [...idx].filter(i => i >= 0 && i < items.count).sort((a, b) => a - b).forEach(check);
        }
        return list;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [items, version, open, defaultOpen]);

    const total = items.count + expanded.reduce((n, e) => n + e.lines.length, 0);

    /** 第 r 行是什么：顶层第几项，或者某个展开项底下的第几行。 */
    const lineAt = (r: number): Line => {
        let offset = 0;
        for (const e of expanded) {
            const topRow = e.index + offset;
            if (r <= topRow) {
                break;
            }
            if (r <= topRow + e.lines.length) {
                return e.lines[r - topRow - 1];
            }
            offset += e.lines.length;
        }
        const i = r - offset;
        return {depth: 0, path: [items.keyOf(i)], label: items.label(i), value: items.value(i)};
    };

    const virtual = useVirtualRows(total, ROW_PX);
    const {start, end} = virtual;

    const toggle = (line: Line): void => {
        const key = pathKey(line.path);
        setOpen(prev => {
            const next = new Set(prev);
            if (line.depth === 0 && defaultOpen) {
                const closed = `!${key}`;
                if (next.has(closed)) {
                    next.delete(closed);
                } else {
                    next.add(closed);
                }
            } else if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    };

    const commit = (line: Line): void => {
        if (!editing) {
            return;
        }
        const next = leafFromInput(editing.draft, line.value);
        setEditing(null);
        if (next !== line.value) {
            onEdit(line.path, next);
        }
    };

    const rows: React.ReactNode[] = [];
    for (let r = start; r < end; r++) {
        const line = lineAt(r);
        const key = pathKey(line.path);
        const branch = isBranch(line.value);
        const openNow = branch && isOpen(key, line.depth === 0);
        const isEditing = editing?.key === key;
        rows.push(
            <div
                key={key}
                ref={r === start ? virtual.measure : undefined}
                className={`gdp-tree-row${branch ? ' is-branch' : ''}${openNow ? ' is-open' : ''}`}
                style={{top: virtual.top(r), paddingLeft: `calc(${line.depth * 14 + 6}px * var(--g-ui, 1))`}}
                onClick={() => branch && toggle(line)}
                onDoubleClick={() => {
                    if (!branch && editable) {
                        setEditing({key, draft: typeof line.value === 'string' ? line.value : leafText(line.value)});
                    }
                }}
            >
                <span className="gdp-chev" aria-hidden="true" />
                <span className="gdp-tree-key">{line.label}</span>
                <span className="gdp-tree-colon">:</span>
                {isEditing ? (
                    <input
                        className="gdp-cell-input"
                        autoFocus
                        value={editing.draft}
                        onChange={e => setEditing({key, draft: e.target.value})}
                        onBlur={() => commit(line)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                commit(line);
                            } else if (e.key === 'Escape') {
                                setEditing(null);
                            }
                        }}
                    />
                ) : branch ? (
                    <span className="gdp-tree-shape">
                        {Array.isArray(line.value) ? jsonLabel('array', line.value.length) : jsonLabel('object', Object.keys(line.value as object).length)}
                    </span>
                ) : (
                    <span className={`gdp-tree-leaf is-${line.value === null ? 'null' : typeof line.value}`}>{leafText(line.value).slice(0, 300)}</span>
                )}
            </div>
        );
    }

    return (
        <div className="gdp-tree" ref={virtual.scroller} onScroll={virtual.onScroll} title={editable ? t('双击值可修改') : undefined}>
            <div style={{height: virtual.space, position: 'relative'}}>{rows}</div>
        </div>
    );
};

export default JsonTree;
