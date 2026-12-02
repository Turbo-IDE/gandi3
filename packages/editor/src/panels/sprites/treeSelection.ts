import React, {useEffect, useRef, useSyncExternalStore} from 'react';

/**
 * 角色栏的选中模型：一行是谁（RowKey）、哪些行被选中、键盘焦点在哪一行。
 *
 * 整行的底色只给选中集合（`is-picked`：最后点的那一行，Ctrl / Shift 多选时才有几行），键盘焦点是
 * `is-focus`（焦点环）。「工作区正显示的那一行」是另一回事（`is-open`，只换名字的颜色，见 shownRow.ts）；
 * 编辑目标角色不因为是编辑目标而带底。
 *
 * 状态活在模块里，不在组件里：打开面板会让角色栏重挂（见 SpritesPanel），选中不能跟着丢。
 */

/**
 * 一行的键。形状是 `种类:参数:参数`，参数各自 encodeURIComponent —— Scratch 的 id 里有冒号，
 * 不转义的话没法拆回来。
 *
 *   sprite:<id>                角色 / 舞台（舞台是整棵树的根，没有别的顶层行）
 *   page:<tid>:<fid>           积木页（含角色 / 舞台自己的第一页）
 *   code:<fileId>              代码文件
 *   folder:<cid>:<path>        文件夹：容器（舞台或角色）里合并后的文件夹，里面可以混放任何东西
 *   asset:<tid>:<kind>:<id>    一张造型 / 一个声音
 *   group:*                    「跨场景」那一组
 */
export type RowKey = string;

export type RowKind = 'sprite' | 'page' | 'code' | 'folder' | 'asset' | 'group';

const enc = (parts: string[]): string => parts.map(encodeURIComponent).join(':');

export const keyOf = {
    sprite: (id: string): RowKey => `sprite:${enc([id])}`,
    page: (tid: string, fid: string): RowKey => `page:${enc([tid, fid])}`,
    code: (fid: string): RowKey => `code:${enc([fid])}`,
    folder: (cid: string, path: string): RowKey => `folder:${enc([cid, path])}`,
    asset: (tid: string, kind: string, id: string): RowKey => `asset:${enc([tid, kind, id])}`,
    group: (name: string): RowKey => `group:${enc([name])}`
};

export interface ParsedKey {
    kind: RowKind;
    /** 参数，已解码；含义见上面的表。 */
    args: string[];
}

export const parseKey = (key: RowKey): ParsedKey => {
    const [kind, ...rest] = key.split(':');
    return {kind: kind as RowKind, args: rest.map(decodeURIComponent)};
};

export interface TreeSel {
    anchor: RowKey | null;
    focus: RowKey | null;
    set: ReadonlySet<RowKey>;
}

let sel: TreeSel = {anchor: null, focus: null, set: new Set()};
/** 渲染完把 DOM 焦点放到哪一行（改名结束、删除之后用）；行还没出现就等一等，过期作废。 */
let pendingFocus: {key: RowKey; until: number} | null = null;
const listeners = new Set<() => void>();

const commit = (next: TreeSel): void => {
    sel = next;
    for (const fn of listeners) {
        fn();
    }
};

export const subscribeSel = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const getSel = (): TreeSel => sel;

export const useTreeSel = (): TreeSel => useSyncExternalStore(subscribeSel, getSel);

/** 这一行属于哪个角色 / 舞台；代码文件、「跨场景」组不属于谁，给 null。 */
const targetOfKey = (key: RowKey): string | null => {
    const {kind, args} = parseKey(key);
    return kind === 'sprite' || kind === 'page' || kind === 'folder' || kind === 'asset' ? args[0] : null;
};

/**
 * 编辑目标换了，选中跟过去。
 *
 * 换编辑目标的路不止树里这一条：新建 / 从库中选 / 随机 / 上传的角色 VM 直接切过去，在舞台上拖一下角色
 * 也会把它切成编辑目标。名字的强调色跟着编辑目标走，整行的底要是留在原处，看着就是两行各亮一半。
 * 选中里已经有这个角色的行（点的就是它、它的某一页、某张造型）就不动，树里自己点出来的选中不受影响。
 */
export const useSelectAddedSprite = (
    targets: ReadonlyArray<{id: string; isStage: boolean}>,
    editingTargetId: string | null
): void => {
    const was = useRef<string | null>(null);
    useEffect(() => {
        if (!editingTargetId || editingTargetId === was.current) {
            return;
        }
        if (!targets.some(one => one.id === editingTargetId)) {
            // 名单还没跟上（刚加的角色），等下一轮
            return;
        }
        const first = was.current === null;
        was.current = editingTargetId;
        // 面板重挂（打开别的面板会让角色栏重挂）不算换目标：已经选着别的东西就别动它
        if ((first && sel.set.size > 0) ||
            [...sel.set].some(key => targetOfKey(key) === editingTargetId)) {
            return;
        }
        selectOnly(keyOf.sprite(editingTargetId));
    }, [targets, editingTargetId]);
};

/** 单选：选中集合只剩它，锚点和焦点都落在它身上。 */
export const selectOnly = (key: RowKey): void => {
    commit({anchor: key, focus: key, set: new Set([key])});
};

/** Ctrl/Cmd+点击：切换这一行在选中集合里的成员资格。 */
export const toggleKey = (key: RowKey): void => {
    const set = new Set(sel.set);
    if (set.has(key)) {
        set.delete(key);
    } else {
        set.add(key);
    }
    commit({anchor: key, focus: key, set});
};

/** Shift+点击 / Shift+方向键：锚点到 `key` 之间（含两端）的可见行都选上，锚点不动。 */
export const selectRange = (key: RowKey, order: RowKey[]): void => {
    const anchor = sel.anchor && order.includes(sel.anchor) ? sel.anchor : key;
    const a = order.indexOf(anchor);
    const b = order.indexOf(key);
    const [from, to] = a <= b ? [a, b] : [b, a];
    commit({anchor, focus: key, set: new Set(order.slice(from, to + 1))});
};

/** 只动键盘焦点，不改选中集合（方向键、Home / End）。 */
export const focusKey = (key: RowKey | null): void => {
    if (sel.focus === key) {
        return;
    }
    commit({...sel, focus: key});
};

export const clearSel = (): void => {
    if (sel.set.size === 0) {
        return;
    }
    commit({...sel, set: new Set()});
};

/** 全选这些行。 */
export const selectAll = (keys: RowKey[]): void => {
    commit({anchor: keys[0] ?? null, focus: sel.focus, set: new Set(keys)});
};

/** 行没了（删除、折叠）：把它从选中集合和焦点里摘掉，别留悬空的键。 */
export const dropMissing = (exists: (key: RowKey) => boolean): void => {
    const set = new Set([...sel.set].filter(exists));
    const focus = sel.focus && exists(sel.focus) ? sel.focus : null;
    const anchor = sel.anchor && exists(sel.anchor) ? sel.anchor : null;
    if (set.size === sel.set.size && focus === sel.focus && anchor === sel.anchor) {
        return;
    }
    commit({anchor, focus, set});
};

export const requestFocus = (key: RowKey): void => {
    pendingFocus = {key, until: Date.now() + 1500};
};

/** 还在有效期内的待办焦点；`done` 为真就清掉（行找到了、焦点已经放过去）。 */
export const pendingFocusKey = (done = false): RowKey | null => {
    if (!pendingFocus) {
        return null;
    }
    if (Date.now() > pendingFocus.until) {
        pendingFocus = null;
        return null;
    }
    const {key} = pendingFocus;
    if (done) {
        pendingFocus = null;
    }
    return key;
};

/** 键 → 它在 DOM 里的那一行。`CSS.escape` 处理键里的特殊字符。 */
export const rowElement = (list: ParentNode | null, key: RowKey): HTMLElement | null =>
    list?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? null;

/** 当前可见的行，DOM 顺序：键盘导航、Shift 范围选都靠它（搜索过滤、折叠自然正确）。 */
export const visibleRows = (list: ParentNode | null): HTMLElement[] =>
    list ? [...list.querySelectorAll<HTMLElement>('[data-key]')] : [];

/** 渲染行时给 NodeTree / 面板自己用的那一小套：属性、class、点击。 */
export interface SelView {
    /** 行上要加的属性：data-key / role / aria-* / tabIndex。`expanded` 为 undefined 表示不是可展开的行。 */
    attrs: (key: RowKey, level: number, expanded?: boolean) => React.HTMLAttributes<HTMLElement> &
        Record<`data-${string}`, string | undefined>;
    /** 追加到行 className 上的东西（前面带空格，可以是空串）。 */
    cls: (key: RowKey) => string;
    /**
     * 行被点了：Ctrl/Cmd = 切换成员（不打开），Shift = 范围选，否则单选并执行 `open`
     * （原有的打开语义：展开 / 切换编辑目标 / 打开文件）。
     */
    click: (e: React.MouseEvent, key: RowKey, open?: () => void) => void;
}

export const makeSelView = (current: TreeSel, list: () => HTMLElement | null): SelView => ({
    attrs: (key, level, expanded) => ({
        'data-key': key,
        'data-kind': key.split(':')[0],
        role: 'treeitem',
        'aria-level': level,
        'aria-expanded': expanded,
        'aria-selected': current.set.has(key),
        tabIndex: current.focus === key ? 0 : -1
    }),
    cls: key => `${current.set.has(key) ? ' is-picked' : ''}${current.focus === key ? ' is-focus' : ''}`,
    click: (e, key, open) => {
        const container = list();
        if (e.ctrlKey || e.metaKey) {
            toggleKey(key);
            return;
        }
        if (e.shiftKey) {
            e.preventDefault();
            selectRange(key, visibleRows(container).map(el => el.dataset.key as string));
            return;
        }
        selectOnly(key);
        open?.();
    }
});
