import type React from 'react';

/**
 * 列表里「改名 / 删除」两个键的统一规矩（角色栏是范本，见 panels/sprites/treeKeys.ts）：
 *
 * - `F2` 改焦点所在的那一项的名字；
 * - `Delete` 删它，走的是右键菜单「删除」那一条路（菜单会先问的这里也问，菜单不问的这里也不问）；
 * - Mac 键盘没有 Delete 键，`Backspace` 在 Mac 上也算删除；别的平台上按错一下 Backspace 不该删东西。
 *
 * 键都挂在列表自己（或列表里的那一项）的 onKeyDown 上，所以焦点不在这个列表里时它们不起作用；
 * 焦点在输入框里（改名框、搜索框）时，键归输入框。
 */

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** 这一下是「删除」吗：Delete；Mac 上 Backspace 也算。带 Ctrl / Alt 的不算（那是别的快捷键）。 */
export const isDeleteKey = (e: {key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean}): boolean =>
    !e.ctrlKey && !e.altKey && (e.key === 'Delete' || (e.key === 'Backspace' && MAC && !e.metaKey));

/** 这一下是「改名」吗：不带修饰键的 F2。 */
export const isRenameKey = (e: {key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean}): boolean =>
    e.key === 'F2' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;

/** 按键是不是从输入框里来的（改名框、搜索框、内容可编辑的区域）：这种键不归列表。 */
export const fromTextInput = (e: {target: EventTarget | null; nativeEvent?: {isComposing?: boolean}}): boolean => {
    const el = e.target as HTMLElement | null;
    return Boolean(e.nativeEvent?.isComposing ||
        el?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
};

/**
 * 点一下列表里的一项时把键盘焦点给它，紧接着按 F2 / Delete 才落在它身上。两处会把焦点弄丢，
 * 看起来就是「按了没反应」：
 *
 * - Safari 点按钮不给焦点；
 * - `stage/stageInput.ts` 在 document 上听 click，鼠标点完按钮就 `blur()`（让按键回到作品里）。
 *   它排在 React 的处理之后，所以这里同步给的焦点会被它摘掉：等这一轮事件派发完再给一次。
 *   只在焦点掉到 body 上时补，点开的弹层、输入框接走了焦点就不抢。
 */
export const focusOnClick = (e: {currentTarget: EventTarget | null}): void => {
    const el = e.currentTarget as HTMLElement | null;
    if (!el || typeof el.focus !== 'function') {
        return;
    }
    if (document.activeElement !== el) {
        el.focus({preventScroll: true});
    }
    window.setTimeout(() => {
        const now = document.activeElement;
        if (el.isConnected && (!now || now === document.body)) {
            el.focus({preventScroll: true});
        }
    }, 0);
};

/**
 * 一项的 onKeyDown：F2 → `rename`，Delete → `remove`。`rename` 给 null 的（没有名字的东西，比如染色）
 * 只认 Delete。`disabled`（只读、没有权限）时两样都不做 —— 和右键菜单里那两项置灰是同一个条件。
 */
export const itemKeys = (opts: {disabled?: boolean; rename: (() => void) | null; remove: () => void}) =>
    (e: React.KeyboardEvent): void => {
        if (opts.disabled || fromTextInput(e)) {
            return;
        }
        if (opts.rename && isRenameKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            opts.rename();
        } else if (isDeleteKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            keepFocusNear(e.currentTarget as HTMLElement);
            opts.remove();
        }
    };

/**
 * 这一项被删掉以后焦点会掉到 body 上，接着按的键（Ctrl+Z 撤回、再删一个）就没人接了：
 * 等它真从页面上没了（删除前常要先确认，所以不是立刻），把焦点交给外面最近的能拿焦点的那一层。
 * 确认时点了取消、一直没删，30 秒后不再等。
 */
const keepFocusNear = (item: HTMLElement): void => {
    const host = item.parentElement?.closest<HTMLElement>('[tabindex]');
    if (!host) {
        return;
    }
    const observer = new MutationObserver(() => {
        if (item.isConnected) {
            return;
        }
        stop();
        const now = document.activeElement;
        if (host.isConnected && (!now || now === document.body)) {
            host.focus({preventScroll: true});
        }
    });
    const timer = window.setTimeout(() => stop(), 30000);
    const stop = (): void => {
        observer.disconnect();
        window.clearTimeout(timer);
    };
    observer.observe(document.body, {childList: true, subtree: true});
};
