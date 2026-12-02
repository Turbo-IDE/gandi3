/**
 * Blockly 挂在 document 上的那几块浮层（字段输入框、下拉 / 候选积木、右键菜单），
 * 什么时候该由编辑器替它收掉。
 *
 * 它们画在 `.blocklyWidgetDiv` / `.blocklyDropDownDiv` 上，层级比编辑器任何弹层都高，
 * 和工作区所在的面板也没有父子关系。Blockly 自己只在「工作区里又按了一下」时收它们，
 * 编辑器这边发生的事它一概不知道：切标签页、点顶栏、打开设置之后，它们还浮在原地，
 * 右键菜单的项甚至还点得动。
 *
 * 所以两条规矩放在编辑器这一侧：
 *   - 右键菜单：在它外面按下任何一下、或者停靠区里显示的面板换了，就收（`installBlocklyMenuDismiss`、
 *     `hideBlocklyContextMenu`）。和 ui/ContextMenu 一个脾气。
 *   - 整页的模态对话框（设置、积木栏设置、扩展库）一开，三样全收（`useDismissBlocklyChaff`）。
 *   - 显示的面板换了（切页签、开 / 关浮窗，DockRoot）、工作区被文件视图 / 代码视图盖住
 *     （WorkspaceHost）、按在顶栏上，同样收输入框和下拉。
 *
 * 字段输入框和下拉**不**跟着「外面按了一下」收：颜色滑块的吸管要去舞台上点颜色，
 * 快捷添加要在输入框开着的时候点自己的面板。
 */
import {useEffect} from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

const menuOpen = (B: Any): boolean =>
    Boolean(B?.ContextMenu && B.WidgetDiv?.isVisible?.() && B.WidgetDiv.owner_ === B.ContextMenu);

/** 收掉开着的积木 / 工作区右键菜单；没开就什么都不做。 */
export const hideBlocklyContextMenu = (): void => {
    const B = blockly();
    if (menuOpen(B)) {
        B.ContextMenu.hide();
    }
};

/**
 * 三样全收。
 *
 * 输入框走的是正常收起路径（`WidgetDiv.hide` 会调字段自己的 dispose），打到一半的字
 * 照常写回字段，不会丢；输入框从文档里拿掉，焦点也就离开了它。
 */
export const dismissBlocklyChaff = (): void => {
    const B = blockly();
    if (!B) {
        return;
    }
    try {
        B.WidgetDiv?.hide?.(true);
        B.DropDownDiv?.hideWithoutAnimation?.();
    } catch {
        // 浮层的主人已经被销毁（工作区刚被收走）：没东西可收，别让对话框跟着打不开。
    }
};

/** 模态对话框挂上来的那一刻收一次。 */
export const useDismissBlocklyChaff = (): void => {
    useEffect(() => {
        dismissBlocklyChaff();
    }, []);
};

/** 按在这些里面不算「外面」：菜单自己、它的子菜单。 */
const INSIDE_MENU = '.blocklyWidgetDiv, .blocklyContextMenu, .goog-menu';

let installed = false;

/**
 * 在右键菜单外面按下就收。
 *
 * 捕获阶段、pointerdown 和 mousedown 都听：停靠标签是 pointerdown 激活的，有的控件
 * 会在 pointerdown 里 preventDefault，那样 mousedown 根本不会来。
 *
 * 按在工作区里的不管 —— 那是 Blockly 自己的手势，它会先收菜单再决定这一下是什么
 * （再右键一次就是换个地方重开）。
 */
export const installBlocklyMenuDismiss = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    const onPress = (e: Event): void => {
        const B = blockly();
        const target = e.target instanceof Element ? e.target : null;
        /*
         * 按在顶栏上：输入框 / 下拉 / 候选积木一并收。顶栏的下拉菜单（场景、文件、主题）
         * 画在它们下面，不收的话它们浮在菜单上面挡着。吸管点的是舞台、快捷添加是自己的面板，
         * 都不经过顶栏，所以这里可以直接收，和别处「外面按一下」的例外不冲突。
         */
        if (target?.closest('.app-bar') && (B?.WidgetDiv?.isVisible?.() || B?.DropDownDiv?.isVisible?.())) {
            dismissBlocklyChaff();
            return;
        }
        if (!menuOpen(B)) {
            return;
        }
        if (target?.closest(INSIDE_MENU) || target?.closest('.injectionDiv')) {
            return;
        }
        B.ContextMenu.hide();
    };
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('mousedown', onPress, true);
    // 切到别的窗口：回来时菜单还在原地等着，和页面上别的菜单不一样。
    window.addEventListener('blur', hideBlocklyContextMenu);
};
