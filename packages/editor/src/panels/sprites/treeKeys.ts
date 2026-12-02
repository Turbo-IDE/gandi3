import React, {useEffect, useRef} from 'react';
import {engine, targetById} from '@/vm/engine';
import {canPasteInto, clearClipboard, copyTo, cutTo, holding, isCut, Held, pasteInto} from '@/files/clipboard';
import {folderOf, getFile} from '@/files/codeFiles';
import {listAssets, type AssetKind} from '@/files/assets';
import {getFileById, ROOT_PLACE, type FilePlace} from '@/files/gandiFiles';
import {baseName, containerOfFile} from '@/vm/tree';
import {canEdit} from '@/collab/session';
import {toast} from '@/ui/toast';
import {t as i18nT} from '@/i18n';
import {isDeleteKey} from '@/ui/listKeys';
import {heldAsset, heldPage} from './menus';
import type {PastePlace} from './treeTypes';
import {
    clearSel,
    focusKey,
    getSel,
    keyOf,
    parseKey,
    requestFocus,
    rowElement,
    selectAll,
    selectOnly,
    selectRange,
    toggleKey,
    visibleRows,
    type RowKey
} from './treeSelection';
import {clearUndo, peekRedo, peekUndo, redo, undo} from './treeUndo';
import {duplicateCodes} from './treeOps';
import {canRenameRow} from './treeOps';
import {currentStageId, placeIn} from './treePlace';
import {duplicateRows, transfer, type MoveItem} from './treeMove';

/**
 * 角色栏的键盘：焦点模型、方向键、改名 / 删除 / 复制粘贴 / 新建、类型首字母跳转、撤销。
 *
 * 键盘管的是 `.sx-list` 里「有 data-key 的行」：焦点在哪一行（DOM 焦点，roving tabindex）、
 * 选中集合是什么，都在 treeSelection 里。导航顺序直接取当前可见行的 DOM 顺序 —— 搜索过滤、
 * 折叠都自然正确，不用另外维护一份树。
 *
 * 在输入框里（改名框、搜索框）按键一律不处理；行尾的按钮（⋮ ＋）自己要回车和空格，也不抢。
 */

/** 面板递进来的动作；每次渲染换新，hook 通过 ref 读，所以处理函数本身是稳定的。 */
export interface TreeKeysCtx {
    list: () => HTMLElement | null;
    /** 角色的显示名（拷贝角色时放进剪贴板的名字）。 */
    spriteName: (targetId: string) => string;
    /** 「打开」：见 SpritesPanel 的 openRow。 */
    openRow: (key: RowKey, opts?: {pin?: boolean}) => void;
    setExpanded: (key: RowKey, open: boolean) => void;
    startRename: (key: RowKey) => void;
    /** 在焦点行上弹右键菜单（ContextMenu 键 / Shift+F10）。 */
    rowMenu: (key: RowKey) => void;
    /** Alt+Shift+S：新建角色。 */
    newSprite?: () => void;
    newFileAt: (place: FilePlace) => void;
    deleteKeys: (keys: RowKey[]) => void;
    paste: (place: PastePlace) => void;
}

/** 粘贴：粘完给树里的代码文件记撤销，并把落点展开让人看见。 */
export const makePaste = (ctx: {
    /** 展开容器和里面的文件夹，粘进去的东西得看得见。 */
    reveal: (containerId: string, folder: string) => void;
}) => (place: PastePlace): void => {
    const held = holding();
    if (!held) {
        return;
    }
    const containerId = place.targetId || currentStageId();
    const folder = place.folder ?? '';
    if (held.what === 'sprite') {
        // 粘贴角色 = 再来一个（休眠场景里的那个 = 带到这个场景来），不是搬东西
        pasteInto(place).catch((e: Error) => toast.error(e.message));
        ctx.reveal(containerId, folder);
        return;
    }
    // 其余的和拖放走同一条路：拷贝后粘贴 = 多一份，剪切后粘贴 = 搬过去（一步撤销）
    const item = heldItem(held);
    if (!item) {
        // 拷贝的那样东西已经不在了
        clearClipboard();
        return;
    }
    const cut = isCut();
    transfer([item], {containerId, folder}, !cut).then(keys => {
        if (cut && keys.length > 0) {
            clearClipboard();
        }
        ctx.reveal(containerId, folder);
    }).catch((e: Error) => toast.error(e.message));
};

/** 剪贴板里的东西 → 能搬的东西；已经不在了是 null。造型 / 声音是按名字记的（见 clipboard.ts），现找。 */
const heldItem = (held: Held): MoveItem | null => {
    switch (held.what) {
    case 'asset': {
        const asset = listAssets(held.targetId, held.kind).find(one => one.rawName === held.assetName);
        return asset ? {kind: held.kind, targetId: held.targetId, id: asset.id} : null;
    }
    case 'page':
        return getFile(held.targetId, held.fileId) ? {kind: 'page', targetId: held.targetId, id: held.fileId} : null;
    case 'code':
        return getFileById(held.fileId) ? {kind: 'file', id: held.fileId} : null;
    case 'folder':
        return {kind: 'folder', containerId: held.containerId, path: held.path};
    default:
        return null;
    }
};

/**
 * 一行对应的「粘贴落点」：往哪个容器（角色 / 舞台）的哪个文件夹里放。没有落点的行（「跨场景」组）是 null。
 * 条目行（页、造型、声音、文件）粘在它所在的文件夹里，容器行粘在容器的根。
 */
export const pastePlaceOf = (key: RowKey): PastePlace | null => {
    const {kind, args} = parseKey(key);
    switch (kind) {
    case 'sprite':
        return {targetId: args[0], folder: ''};
    case 'page': {
        const page = getFile(args[0], args[1]);
        return {targetId: args[0], folder: page ? folderOf(page.path) : ''};
    }
    case 'code': {
        const file = getFileById(args[0]);
        return file ? {targetId: containerOfFile(file), folder: file.folder} : null;
    }
    case 'folder':
        return {targetId: args[0], folder: args[1]};
    case 'asset': {
        const asset = listAssets(args[0], args[1] as AssetKind).find(a => a.id === args[2]);
        return {targetId: args[0], folder: asset?.folder ?? ''};
    }
    default:
        return null;
    }
};

/**
 * 「新建文件」落在哪：角色 → 其内，文件夹 → 它里面，条目（页、造型、声音、文件）→ 它所在的文件夹。
 * 没选中、选中舞台 → 根目录，也就是舞台下最外一层。
 */
export const filePlaceOf = (key: RowKey | null): FilePlace => {
    if (!key) {
        return ROOT_PLACE;
    }
    const {kind, args} = parseKey(key);
    switch (kind) {
    case 'sprite':
        return placeIn(args[0], '');
    case 'asset': {
        const asset = listAssets(args[0], args[1] as AssetKind).find(a => a.id === args[2]);
        return placeIn(args[0], asset?.folder ?? '');
    }
    case 'page': {
        const page = getFile(args[0], args[1]);
        return placeIn(args[0], page ? folderOf(page.path) : '');
    }
    case 'code': {
        const file = getFileById(args[0]);
        return file ? {owner: file.owner, folder: file.folder} : ROOT_PLACE;
    }
    case 'folder':
        return placeIn(args[0], args[1]);
    default:
        return ROOT_PLACE;
    }
};

/** 这一行放进剪贴板的东西；没有的（文件夹）是 null。`cut` 为 false 表示只能拷贝。 */
const heldOf = (key: RowKey, spriteName: (id: string) => string): {held: Held; cut: boolean} | null => {
    const {kind, args} = parseKey(key);
    if (kind === 'sprite') {
        const target = targetById(args[0]);
        if (!target || target.isStage) {
            return null;
        }
        // 角色只能拷贝：粘贴出来的是第二个角色，原来的留着不是剪切出错，是粘贴角色的意思。
        return {held: {what: 'sprite', targetId: args[0], name: spriteName(args[0])}, cut: false};
    }
    if (kind === 'page') {
        return {held: heldPage(args[0], args[1]), cut: true};
    }
    if (kind === 'code') {
        const file = getFileById(args[0]);
        return file ? {held: {what: 'code', fileId: file.id, name: file.fileName}, cut: true} : null;
    }
    if (kind === 'asset') {
        const asset = listAssets(args[0], args[1] as AssetKind).find(a => a.id === args[2]);
        return asset ? {held: heldAsset(args[0], asset), cut: true} : null;
    }
    if (kind === 'folder') {
        return {held: {what: 'folder', containerId: args[0], path: args[1], name: baseName(args[1])}, cut: true};
    }
    return null;
};

const levelOf = (el: HTMLElement): number => Number(el.getAttribute('aria-level') ?? 1);
const keyOfEl = (el: HTMLElement): RowKey => el.dataset.key as RowKey;
const nameOfEl = (el: HTMLElement): string =>
    (el.querySelector('.sx-name')?.textContent ?? '').trim().toLowerCase();

/** 方向键：Enter / Space 对这些行是「展开 / 折叠」，对别的行是「打开」。 */
const isContainer = (el: HTMLElement): boolean => el.getAttribute('aria-expanded') !== null;

/** 删除之后焦点去哪：被删的行之后第一行没被选中的，没有就往前找。 */
const survivor = (rows: HTMLElement[], doomed: Set<RowKey>): RowKey | null => {
    const first = rows.findIndex(el => doomed.has(keyOfEl(el)));
    if (first < 0) {
        return null;
    }
    for (let i = rows.length - 1; i >= 0; i--) {
        if (doomed.has(keyOfEl(rows[i]))) {
            for (let j = i + 1; j < rows.length; j++) {
                if (!doomed.has(keyOfEl(rows[j]))) {
                    return keyOfEl(rows[j]);
                }
            }
            break;
        }
    }
    for (let j = first - 1; j >= 0; j--) {
        if (!doomed.has(keyOfEl(rows[j]))) {
            return keyOfEl(rows[j]);
        }
    }
    return null;
};

export const useTreeKeys = (ctxRef: React.MutableRefObject<TreeKeysCtx>): {
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
    onFocus: (e: React.FocusEvent<HTMLElement>) => void;
} => {
    // 类型首字母跳转：500ms 内敲的字累起来。
    const typed = useRef({text: '', at: 0});

    // 换了作品，旧作品的 id 在栈里没有意义，不能让 Ctrl+Z 去动新作品里碰巧同 id 的东西。
    useEffect(() => {
        const vm = engine.vm as {on?: (name: string, fn: () => void) => void; off?: (name: string, fn: () => void) => void};
        vm.on?.('PROJECT_LOADED', clearUndo);
        return () => vm.off?.('PROJECT_LOADED', clearUndo);
    }, []);

    const onKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
        const ctx = ctxRef.current;
        const from = e.target as HTMLElement;
        // 改名框里的字归输入框；行尾按钮要自己的回车 / 空格。
        if (from.closest('input, textarea, select, [contenteditable="true"], button') || e.nativeEvent.isComposing) {
            return;
        }
        const list = ctx.list();
        const rows = visibleRows(list);
        if (rows.length === 0) {
            return;
        }
        const sel = getSel();
        const rowEl = from.closest<HTMLElement>('[data-key]');
        const key: RowKey | null = rowEl ? keyOfEl(rowEl) : sel.focus && rowElement(list, sel.focus) ? sel.focus : null;
        const at = key ? rows.findIndex(el => keyOfEl(el) === key) : -1;
        const mod = e.ctrlKey || e.metaKey;

        /** 把键盘焦点（和选中）挪到第 i 行。 */
        const goto = (i: number, how: 'select' | 'extend' | 'focus' = 'select'): void => {
            const el = rows[Math.max(0, Math.min(rows.length - 1, i))];
            const next = keyOfEl(el);
            if (how === 'extend') {
                selectRange(next, rows.map(keyOfEl));
            } else if (how === 'select') {
                selectOnly(next);
            } else {
                focusKey(next);
            }
            el.focus({preventScroll: true});
            el.scrollIntoView({block: 'nearest'});
        };
        const how = e.shiftKey ? 'extend' : mod ? 'focus' : 'select';
        /**
         * 删除 / 复制一份作用在选中集合上；没有选中才退到焦点行。Ctrl+点击取消选中一行后，
         * 焦点还停在那一行上，按焦点行去判断就会删掉刚取消的那一项。
         */
        const pickedOr = (k: RowKey): RowKey[] => (sel.set.size > 0 ? [...sel.set] : [k]);
        const stop = (): void => {
            e.preventDefault();
            e.stopPropagation();
        };

        // 树里的撤销 / 重做。
        if (mod && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
            const isRedo = e.key.toLowerCase() === 'y' || e.shiftKey;
            stop();
            const step = isRedo ? peekRedo() : peekUndo();
            if (!step) {
                return;
            }
            if (step.canRun && !step.canRun()) {
                toast.warn(i18nT('你没有编辑代码文件的权限'));
                return;
            }
            try {
                (isRedo ? redo : undo)();
                toast.info(isRedo ? i18nT('重做：{label}', {label: step.label}) : i18nT('撤销：{label}', {label: step.label}));
            } catch (err) {
                toast.warn((err as Error).message);
            }
            return;
        }

        if (mod && !e.altKey && !e.shiftKey && ['c', 'x', 'v', 'd', 'a'].includes(e.key.toLowerCase())) {
            const letter = e.key.toLowerCase();
            if (letter === 'a') {
                if (at < 0) {
                    return;
                }
                // 同级：和焦点行同一缩进、中间没有更浅的行隔开。
                const level = levelOf(rows[at]);
                let lo = at;
                while (lo > 0 && levelOf(rows[lo - 1]) >= level) {
                    lo--;
                }
                let hi = at;
                while (hi < rows.length - 1 && levelOf(rows[hi + 1]) >= level) {
                    hi++;
                }
                stop();
                selectAll(rows.slice(lo, hi + 1).filter(el => levelOf(el) === level).map(keyOfEl));
                return;
            }
            if (!key) {
                return;
            }
            if (letter === 'v') {
                const place = pastePlaceOf(key);
                if (place && canPasteInto(place)) {
                    stop();
                    ctx.paste(place);
                }
                return;
            }
            if (letter === 'd') {
                stop();
                const picked = pickedOr(key);
                // 代码文件之外的（角色、积木页、造型、声音、文件夹）：原地多一份
                void duplicateRows(picked.filter(k => !k.startsWith('code:')))
                    .catch((err: Error) => toast.error(err.message));
                const codes = picked.filter(k => k.startsWith('code:')).map(k => parseKey(k).args[0]);
                if (codes.length === 0) {
                    return;
                }
                const made = duplicateCodes(codes);
                if (made.length > 0) {
                    const next = keyOf.code(made[made.length - 1]);
                    requestFocus(next);
                    selectOnly(next);
                }
                return;
            }
            const held = heldOf(key, ctx.spriteName);
            if (!held) {
                return;
            }
            if (letter === 'c') {
                stop();
                copyTo(held.held);
            } else if (held.cut) {
                stop();
                cutTo(held.held);
            }
            return;
        }

        // Alt+Shift+N：新建文件（Ctrl+Shift+N 会被浏览器当成「新建无痕窗口」吞掉）。
        if (e.altKey && e.shiftKey && !mod && (e.code === 'KeyN' || e.key.toLowerCase() === 'n')) {
            stop();
            if (canEdit('edit.code')) {
                ctx.newFileAt(filePlaceOf(key));
            }
            return;
        }
        // Alt+Shift+S：新建角色（反馈 #685）。
        if (e.altKey && e.shiftKey && !mod && (e.code === 'KeyS' || e.key.toLowerCase() === 's')) {
            stop();
            if (canEdit('edit.sprites')) {
                ctx.newSprite?.();
            }
            return;
        }

        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            if (key) {
                stop();
                ctx.rowMenu(key);
            }
            return;
        }

        if (e.altKey && !e.shiftKey && !mod && e.key === 'ArrowRight' && key) {
            // Alt+→：展开（子孙要等下一次渲染才有，所以只展开这一层，再按再往里）。
            stop();
            ctx.setExpanded(key, true);
            return;
        }

        switch (e.key) {
        case 'ArrowDown':
            stop();
            goto(at < 0 ? 0 : at + 1, how);
            return;
        case 'ArrowUp':
            stop();
            goto(at < 0 ? rows.length - 1 : at - 1, how);
            return;
        case 'Home':
            stop();
            goto(0, how);
            return;
        case 'End':
            stop();
            goto(rows.length - 1, how);
            return;
        case 'ArrowRight': {
            if (at < 0) {
                return;
            }
            stop();
            const expanded = rows[at].getAttribute('aria-expanded');
            if (expanded === 'false') {
                ctx.setExpanded(keyOfEl(rows[at]), true);
            } else if (expanded === 'true' && at + 1 < rows.length && levelOf(rows[at + 1]) > levelOf(rows[at])) {
                goto(at + 1);
            }
            return;
        }
        case 'ArrowLeft': {
            if (at < 0) {
                return;
            }
            stop();
            if (rows[at].getAttribute('aria-expanded') === 'true') {
                ctx.setExpanded(keyOfEl(rows[at]), false);
                return;
            }
            for (let i = at - 1; i >= 0; i--) {
                if (levelOf(rows[i]) < levelOf(rows[at])) {
                    goto(i);
                    return;
                }
            }
            return;
        }
        case 'Enter':
            if (!key) {
                return;
            }
            stop();
            if (mod) {
                ctx.openRow(key, {pin: true});
            } else if (isContainer(rows[at]) && parseKey(key).kind !== 'sprite') {
                ctx.setExpanded(key, rows[at].getAttribute('aria-expanded') !== 'true');
            } else {
                ctx.openRow(key);
            }
            return;
        case ' ':
            if (!key) {
                return;
            }
            // 正在打字找行的时候，空格是名字里的空格。
            if (typed.current.text && Date.now() - typed.current.at < 500) {
                break;
            }
            stop();
            if (mod) {
                toggleKey(key);
            } else {
                ctx.openRow(key);
            }
            return;
        case 'F2':
            if (key && canRenameRow(key)) {
                stop();
                ctx.startRename(key);
            }
            return;
        case 'Delete':
        case 'Backspace': {
            // Backspace 只在 Mac 上当删除（Mac 键盘没有 Delete 键）；别处按错一下不该删东西。
            if (!key || !isDeleteKey(e)) {
                return;
            }
            stop();
            const keys = pickedOr(key);
            const next = survivor(rows, new Set(keys));
            if (next) {
                requestFocus(next);
            }
            ctx.deleteKeys(keys);
            return;
        }
        case 'Escape':
            if (sel.set.size > 1 || (sel.set.size === 1 && key && !sel.set.has(key))) {
                stop();
                clearSel();
            }
            return;
        default:
            break;
        }

        // 类型首字母跳转：累计 500ms 内敲的字，跳到名字以它开头的下一行。
        if (e.key.length === 1 && !mod && !e.altKey) {
            const now = Date.now();
            const state = typed.current;
            state.text = now - state.at < 500 ? state.text + e.key.toLowerCase() : e.key.toLowerCase();
            state.at = now;
            // 第一个字从下一行找（连按同一个字母在同首字母的行之间轮转）；词越敲越长就从当前行找。
            const start = state.text.length === 1 ? at + 1 : Math.max(at, 0);
            const needle = state.text;
            for (let n = 0; n < rows.length; n++) {
                const i = (start + n) % rows.length;
                if (nameOfEl(rows[i]).startsWith(needle)) {
                    stop();
                    goto(i);
                    return;
                }
            }
        }
    };

    /**
     * 用 Tab 进树：容器此刻是 tabIndex 0（还没有焦点行），把焦点交给第一行。
     * 有焦点行时容器是 -1，Tab 直接落在那一行上；点空白处容器拿到焦点就留在容器上。
     */
    const onFocus = (e: React.FocusEvent<HTMLElement>): void => {
        if (e.target !== e.currentTarget || e.currentTarget.tabIndex !== 0) {
            return;
        }
        const el = visibleRows(ctxRef.current.list())[0];
        if (!el) {
            return;
        }
        focusKey(keyOfEl(el));
        el.focus({preventScroll: true});
    };

    return {onKeyDown, onFocus};
};
