import {t} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 积木右键菜单的排版：分区、分隔线、二级菜单。
 *
 * 菜单项是好几处各自往 `ContextMenu.show` 上包一层塞进来的（复制为 DSL、导出图片、
 * 断点、资源库、查找替换……），谁先包谁在里面，装的先后也不固定 —— 在任何一层里排都
 * 可能漏掉排在外面的那几项。所以排版放在最后画菜单的 `ContextMenu.populate_` 前面，
 * 那时所有的项都到齐了。各处只给自己的项打标记（`group`），不关心摆在哪：
 *
 *   复制 / 添加注释
 *   ── 换成同族的另一块（group: 'variant'）
 *   ── 删除
 *   ── 其余（断点、资源库……）、导出 ›（group: 'export' 收成一个二级菜单）
 *   ── 切换成别的变量 / 列表（group: 'switch'）：变量多的作品里这一串能有几十上百行，
 *      放在中间会把功能项挤到要翻很久才见得到，所以排在最后
 */

let installed = false;

const arrange = (options: Any[]): Any[] => {
    const variants = options.filter(option => option?.group === 'variant');
    const exports = options.filter(option => option?.group === 'export');
    const switches = options.filter(option => option?.group === 'switch');
    let rest = options.filter(option => option?.group !== 'variant' && option?.group !== 'switch');
    if (exports.length > 1) {
        // 收成一项，放在原来最后一项导出的位置上。
        const at = rest.indexOf(exports[exports.length - 1]);
        const submenu = exports.map(option => ({...option, separator: false,
            text: option.submenuText ?? option.text}));
        rest = rest.flatMap((option, index) => index === at ?
            [{text: t('导出'), enabled: true, submenu}] : exports.includes(option) ? [] : [option]);
    }
    const remove = rest.findIndex(option => option?.isDeleteOption);
    if (remove >= 0 && rest[remove + 1]) {
        rest[remove + 1] = {...rest[remove + 1], separator: true};
    }
    if (variants.length) {
        // 删除那一项自带上分隔线；没有删除（不可删的积木）时就接在最后。
        const at = remove >= 0 ? remove : rest.length;
        const block = variants.map((option, index) => ({...option, separator: index === 0}));
        rest.splice(at, 0, ...block);
    }
    if (switches.length) {
        rest.push(...switches.map((option, index) => ({...option, separator: index === 0})));
    }
    return rest;
};

export const installContextMenuLayout = (Blockly: Any): void => {
    if (installed || typeof Blockly?.ContextMenu?.populate_ !== 'function' || !Blockly?.BlockSvg) return;
    installed = true;
    let forBlock = false;
    const populate = Blockly.ContextMenu.populate_;
    Blockly.ContextMenu.populate_ = function (this: Any, options: Any[], rtl: boolean): Any {
        return populate.call(this, forBlock ? arrange(options) : options, rtl);
    };
    const blockMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    Blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, event: Any): void {
        const previous = forBlock;
        forBlock = true;
        try { blockMenu.call(this, event); }
        finally { forBlock = previous; }
    };
};
