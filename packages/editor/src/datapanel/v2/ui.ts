/**
 * 新版面板的界面状态。分两份：
 *
 * - 这一次用的（页、筛选、排序、选的克隆体角色）：放在模块里，切页签回来还在，刷新就清。
 * - 布局（显示哪些列、列的顺序和宽度、行距、检查器放右边还是下面、多宽多高）：用户自己调的，
 *   存本机 localStorage `gandi3.datapanel.layout`，所有作品共用。
 */
import {useSyncExternalStore} from 'react';

export type Tab = 'vars' | 'lists' | 'targets' | 'broadcasts';
export type Filter = 'starred' | 'live' | 'unused' | 'odd' | 'cloud' | 'diff';
export type SortKey = 'name' | 'value' | 'changed' | 'refs';
export type Grouping = 'owner' | 'flat';

/** 名字那一列永远在最前，不在这张表里。 */
export type ColId = 'value' | 'owner' | 'snap' | 'spark' | 'changed' | 'refs';

export type View = 'table' | 'cards' | 'sheet';
export type Rules = 'lines' | 'zebra' | 'none';

export interface Layout {
    /** 排版：表格 / 卡片 / 多栏。 */
    view: View;
    /** 表格和多栏里行与行之间：细线 / 斑马纹 / 什么都不画。 */
    rules: Rules;
    /** 所有列的先后（藏起来的也在里面，再打开时回到原位）。 */
    order: ColId[];
    hidden: ColId[];
    /** 名字列和各定宽列的宽度；值那一列吃剩下的地方。 */
    widths: Partial<Record<ColId | 'name', number>>;
    density: 'comfy' | 'compact';
    dock: 'right' | 'bottom';
    inspectorPx: number;
    inspectorBottomPx: number;
    grouping: Grouping;
    typeIcons: boolean;
    /** 变量页右边（或下边）那一栏开着没有。开关由用户决定，选中什么都不改它，表格的宽度因此不跳。 */
    detail: boolean;
    /** 列表页左边列表名那一栏多宽。 */
    listSidePx: number;
    /** 角色页实例表里藏起来的列（属性 id、`var:变量名`、`field:扩展:字段`）。 */
    instHidden: string[];
    /** 角色页选中实例时在舞台上框出它。 */
    highlight: boolean;
}

export const DEFAULT_LAYOUT: Layout = {
    view: 'table',
    rules: 'lines',
    order: ['value', 'snap', 'spark', 'changed', 'refs', 'owner'],
    hidden: ['spark', 'changed', 'refs', 'owner'],
    widths: {name: 240, value: 220, owner: 120, snap: 140, spark: 112, changed: 84, refs: 76},
    density: 'comfy',
    dock: 'right',
    inspectorPx: 360,
    inspectorBottomPx: 300,
    grouping: 'owner',
    typeIcons: true,
    detail: true,
    listSidePx: 300,
    instHidden: ['layer', 'effects', 'rotation', 'draggable', 'volume'],
    highlight: true
};

// 换过一次默认值（类型图标默认打开、详情栏常驻），旧键里试用期存下的布局不再沿用
const LAYOUT_KEY = 'gandi3.datapanel.layout2';
const ALL_COLS: ColId[] = DEFAULT_LAYOUT.order;

const readLayout = (): Layout => {
    try {
        const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null');
        if (!saved || typeof saved !== 'object') {
            return DEFAULT_LAYOUT;
        }
        const merged: Layout = {...DEFAULT_LAYOUT, ...saved, widths: {...DEFAULT_LAYOUT.widths, ...saved.widths}};
        // 以后加了新列：存档里没有的补在末尾、默认藏着
        const order = (Array.isArray(merged.order) ? merged.order : []).filter(c => ALL_COLS.includes(c));
        for (const c of ALL_COLS) {
            if (!order.includes(c)) {
                order.push(c);
                if (!merged.hidden.includes(c)) {
                    merged.hidden = [...merged.hidden, c];
                }
            }
        }
        merged.order = order;
        return merged;
    } catch {
        return DEFAULT_LAYOUT;
    }
};

interface UiState {
    tab: Tab;
    filters: Set<Filter>;
    sort: {key: SortKey; dir: 1 | -1};
    cloneSprite: string | null;
    /** 勾选的那几项（批量操作用）。和检查器看的那一项（store 的 selected）是两回事。 */
    checked: Set<string>;
    /**
     * 展开着的分组和分类（默认都折叠，星标组除外）。只记这一次打开面板期间的，换作品不清 ——
     * 分组的键按角色 id、分类名拼，换了作品自然对不上。
     */
    opened: Set<string>;
    /** 每一页各自选中的那一项：切到列表页再切回来，变量页选的还在。 */
    lastSel: Partial<Record<Tab, string | null>>;
    /** 「移到分类」浮层：给哪几项、贴着哪里。 */
    catPop: {keys: string[]; x: number; y: number} | null;
    layout: Layout;
}

let state: UiState = {
    tab: 'vars',
    filters: new Set(),
    sort: {key: 'name', dir: 1},
    cloneSprite: null,
    checked: new Set(),
    opened: new Set(),
    lastSel: {},
    catPop: null,
    layout: readLayout()
};
const subs = new Set<() => void>();

const emit = (): void => {
    for (const fn of [...subs]) {
        fn();
    }
};

export const setUi = (patch: Partial<Omit<UiState, 'layout'>>): void => {
    state = {...state, ...patch};
    emit();
};

let saveTimer = 0;
export const setLayout = (patch: Partial<Layout>): void => {
    state = {...state, layout: {...state.layout, ...patch}};
    emit();
    // 拖列宽、拖分隔线时一秒几十次，停手再写
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
        try {
            localStorage.setItem(LAYOUT_KEY, JSON.stringify(state.layout));
        } catch {
            // 记不住而已
        }
    }, 300);
};

export const resetLayout = (): void => setLayout({...DEFAULT_LAYOUT});

export const useUi = (): UiState => useSyncExternalStore(
    fn => {
        subs.add(fn);
        return () => {
            subs.delete(fn);
        };
    },
    () => state,
    () => state
);

export const toggleFilter = (f: Filter): void => {
    const filters = new Set(state.filters);
    if (filters.has(f)) {
        filters.delete(f);
    } else {
        filters.add(f);
    }
    setUi({filters});
};

export const setChecked = (checked: Set<string>): void => setUi({checked});

export const toggleOpened = (key: string): void => {
    const opened = new Set(state.opened);
    if (opened.has(key)) {
        opened.delete(key);
    } else {
        opened.add(key);
    }
    setUi({opened});
};

export const openKeys = (keys: string[]): void => {
    if (keys.every(k => state.opened.has(k))) {
        return;
    }
    setUi({opened: new Set([...state.opened, ...keys])});
};

export const getUi = (): UiState => state;

export const toggleColumn = (c: ColId): void => {
    const hidden = state.layout.hidden.includes(c) ? state.layout.hidden.filter(x => x !== c) : [...state.layout.hidden, c];
    setLayout({hidden});
};

/** 把 `c` 挪到 `before` 前面（拖表头换顺序）。 */
export const moveColumn = (c: ColId, before: ColId): void => {
    if (c === before) {
        return;
    }
    const order = state.layout.order.filter(x => x !== c);
    order.splice(order.indexOf(before), 0, c);
    setLayout({order});
};

export const setWidth = (c: ColId | 'name', px: number): void => {
    setLayout({widths: {...state.layout.widths, [c]: Math.round(px)}});
};

/** 点表头：同一列在升序、降序间切换；换一列从这一列的自然方向开始（时间、引用默认大的在前）。 */
export const sortBy = (key: SortKey): void => {
    if (state.sort.key === key) {
        setUi({sort: {key, dir: state.sort.dir === 1 ? -1 : 1}});
    } else {
        setUi({sort: {key, dir: key === 'changed' || key === 'refs' ? -1 : 1}});
    }
};
