import {saveSnippetFromXml} from '@/library/snippets';
import {copyFrameAsSvg, exportBlocksAsPng, exportBlocksAsSvg, exportFrameAsSvg} from './exportBlock';
import {t} from '@/i18n';

/**
 * 右键一段积木 →「添加到资源库」。
 *
 * 菜单项加在「菜单要画出来了」那一刻，而不是通过 `customContextMenu`。那个钩子是积木自
 * 己的成员，而 scratch-blocks 有几种积木本来就带着一个（`define`、自制积木的调用块、变
 * 量和列表）—— 往每个积木的原型上再混一个进去，Blockly 会以「Mixin will overwrite
 * block members」当场拒绝，那些积木就一个都造不出来了。`blocks/menus.ts` 里的「移动到积
 * 木页…」踩过同一个坑，做法照抄它。
 *
 * 包了两层：`showContextMenu_` 记下这次菜单是谁的，`ContextMenu.show` 在画之前把菜单项
 * 塞进去。两处都是在别人包过之后再包一层，各自记各自的，互不影响。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface SnippetNameRequest {
    /** 哪个工作区问的：一页开好几个面板时只让那一个把对话框画出来。 */
    workspaceId: string;
    /** 起名框里预填的东西 —— 首块的人话。 */
    initial: string;
    /** 这段积木的 XML。 */
    xml: string;
}

let current: SnippetNameRequest | null = null;
const listeners = new Set<(request: SnippetNameRequest | null) => void>();

const announce = (): void => {
    for (const fn of [...listeners]) {
        fn(current);
    }
};

/**
 * 起名框的请求。
 *
 * 菜单是 Blockly 的，在库里画，没有地方渲染 React，所以菜单项不开对话框：它提一个请求，
 * 由挂着的工作区面板去画。跟自制积木对话框、「移动到积木页」是同一套安排。
 */
export const onSnippetNameRequest = (
    fn: (request: SnippetNameRequest | null) => void
): (() => void) => {
    listeners.add(fn);
    fn(current);
    return () => {
        listeners.delete(fn);
    };
};

export const clearSnippetNameRequest = (): void => {
    current = null;
    announce();
};

/** 起好名了：存库，收掉对话框。 */
export const finishSnippetNameRequest = (name: string): void => {
    const request = current;
    current = null;
    announce();
    if (request) {
        saveSnippetFromXml(request.xml, name, request.initial);
    }
};

/*
 * 原型块存不了 —— 它是定义帽子里的一格，离开那块积木什么都不是。定义帽子本身可以，
 * 它带着原型一起走（重名怎么办见 `library/snippetProcedures.ts`）。
 */
const OFF_LIMITS = new Set(['procedures_prototype']);

/** 这一块积木（连同往下那一串）的 XML 和一个像样的名字。 */
const grab = (block: Any): {xml: string; name: string} | null => {
    const Blockly = (window as unknown as {Blockly?: Any}).Blockly;
    if (!Blockly) {
        return null;
    }
    try {
        const xml = Blockly.Xml.domToText(
            Blockly.Xml.blockToDom(block, true, undefined, true));
        const name = String(block.toString?.(24) ?? '').trim();
        return xml ? {xml, name} : null;
    } catch {
        return null;
    }
};

const addOption = (block: Any, options: Any[]): void => {
    if (!block || block.isInFlyout || block.isShadow?.() || !block.workspace) {
        return;
    }
    // 拖不动的积木（define 里那个原型、参数占位）也复用不了。
    if (OFF_LIMITS.has(block.type) || block.isMovable?.() === false) {
        return;
    }
    /*
     * 从这一块往下整段存。
     *
     * `blockToDom(block, true, undefined, true)` = 不带 id、不带注释：id 留着会跟工作区里
     * 的原块撞号，注释是写给这一处的，复用时不该跟着走。往下的 `next` 链和各输入里的积木
     * 它本来就会一起带上，所以右键中间一块 = 存「从这里往下」，跟复制的手感一致。
     */
    const workspaceId = String(block.workspace.id ?? '');
    options.push({
        enabled: true,
        text: t('添加到资源库'),
        callback: () => {
            const Blockly = (window as unknown as {Blockly?: Any}).Blockly;
            if (!Blockly) {
                return;
            }
            let xml = '';
            let initial = '';
            try {
                xml = Blockly.Xml.domToText(Blockly.Xml.blockToDom(block, true, undefined, true));
                initial = String(block.toString?.(24) ?? '');
            } catch {
                xml = '';
            }
            if (!xml) {
                return;
            }
            current = {workspaceId, initial: initial.trim(), xml};
            announce();
        }
    });
    /*
     * 导成图片。
     *
     * SVG 那份里还藏着这段积木的原始数据，拖回工作区就长出来（见 blocks/exportBlock）——
     * 所以它既是贴进文档的插图，也是一段能传给别人的代码。PNG 只是图。
     */
    options.push({
        enabled: true,
        text: t('导出积木为 SVG'),
        // 和复制为 DSL 收进「导出」二级菜单，那里的字不再重复「导出积木」（contextMenuLayout）
        group: 'export',
        submenuText: t('SVG 图片'),
        callback: () => {
            const got = grab(block);
            if (got) {
                void exportBlocksAsSvg(got.xml, got.name);
            }
        }
    });
    options.push({
        enabled: true,
        text: t('导出积木为 PNG'),
        group: 'export',
        submenuText: t('PNG 图片'),
        callback: () => {
            const got = grab(block);
            if (got) {
                void exportBlocksAsPng(got.xml, got.name);
            }
        }
    });
};

let installed = false;

/** 装一次就够；`loadBlockly` 只有一个 Blockly，菜单也只有一套。 */
export const installSnippetMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.BlockSvg) {
        return;
    }
    installed = true;

    // 这次菜单是哪块积木的；工作区自己的菜单不经过 showContextMenu_，这里就是 null。
    let forBlock: Any = null;
    let forFrame: Any = null;
    const realShow = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        if (forBlock) {
            addOption(forBlock, options);
            forBlock = null;
        }
        if (forFrame) {
            /*
             * 代码框的菜单（对应 Gandi 2 的「导出为 svg / 复制为 svg」）。摆在删除前面：
             * 删除是最危险的一项，照惯例垫底。
             */
            // 回调要拿到的是这个框；forFrame 马上就清掉了，不能在回调里再读它
            const frame = forFrame;
            const items = [
                {enabled: true, text: t('导出为 SVG'), callback: () => { void exportFrameAsSvg(frame); }},
                {enabled: true, text: t('复制为 SVG'), callback: () => { void copyFrameAsSvg(frame); }}
            ];
            // 框的删除项没有 isDeleteOption，靠它自带的分隔线认
            const del = options.findIndex(option => option?.isDeleteOption || option?.separator === true);
            options.splice(del >= 0 ? del : options.length, 0, ...items);
            forFrame = null;
        }
        return realShow.call(this, e, options, rtl);
    };
    if (Blockly.Frame) {
        const realFrameMenu = Blockly.Frame.prototype.showContextMenu_;
        Blockly.Frame.prototype.showContextMenu_ = function (this: Any, e: Any): void {
            forFrame = this.workspace?.isFlyout ? null : this;
            try {
                realFrameMenu.call(this, e);
            } finally {
                forFrame = null;
            }
        };
    }
    const realMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    Blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, e: Any): void {
        forBlock = this;
        try {
            realMenu.call(this, e);
        } finally {
            forBlock = null;
        }
    };
};
