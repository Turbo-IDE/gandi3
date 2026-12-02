import {openReplace} from './ReplacePanel';
import type {ValueKind} from './valueMatch';
import {t, tm} from '@/i18n';

/**
 * 右键一个值 →「把所有 10 换成…」。
 *
 * 这是替换最好用的一个入口，比面板本身好用：看见哪个数字不对就右键它，面板开出来
 * 「找什么」已经填好了、类型也定死在数字上。让人先开面板、再想办法把那个值说清楚，
 * 是本末倒置。
 *
 * 菜单项加在「菜单要画出来了」那一刻，而不是往积木原型上混一个 `customContextMenu`
 * —— scratch-blocks 有几种积木自己带着一个，混进去会被「Mixin will overwrite block
 * members」当场拒绝，那些积木一个都造不出来。做法和 `blocks/snippetMenu.ts` 一样，
 * 两处都在别人包过之后再包一层，各记各的，互不影响。
 *
 * 数字槽是一块**影子积木**（`math_number` 那些），而影子块不自己弹菜单 —— 弹出来
 * 的是外面那块积木的菜单。所以「点的是哪个槽」要从鼠标的落点反查，见 `blockUnder`。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 这些字段里存的是名字（变量、造型、角色…），改名有专门的入口，不在这儿提。 */
const NAME_FIELDS = new Set([
    'VARIABLE', 'LIST', 'BROADCAST_OPTION', 'BROADCAST_INPUT', 'COSTUME', 'BACKDROP',
    'SOUND_MENU', 'TOWARDS', 'TO', 'DISTANCETOMENU', 'TOUCHINGOBJECTMENU', 'CLONE_OPTION', 'OBJECT'
]);

interface Picked {
    value: string;
    kind: ValueKind;
}

/** 一个字段能不能拿来替换，以及它算哪一类。 */
const readField = (Blockly: Any, field: Any): Picked | null => {
    if (!field?.name || field.EDITABLE === false || NAME_FIELDS.has(field.name)) {
        return null;
    }
    if (Blockly.FieldVariable && field instanceof Blockly.FieldVariable) {
        return null;
    }
    const value = String(field.getValue?.() ?? '');
    if (!value) {
        return null;
    }
    if (Blockly.FieldDropdown && field instanceof Blockly.FieldDropdown) {
        return {value, kind: 'dropdown'};
    }
    if (Blockly.FieldNumber && field instanceof Blockly.FieldNumber) {
        return {value, kind: 'number'};
    }
    if (Blockly.FieldTextInput && field instanceof Blockly.FieldTextInput) {
        return {value, kind: 'text'};
    }
    return null;
};

/** 这块积木上第一个能替换的值；一块积木上有好几个下拉时只能猜头一个。 */
const pick = (Blockly: Any, block: Any): Picked | null => {
    for (const input of (block.inputList ?? []) as Any[]) {
        for (const field of (input.fieldRow ?? []) as Any[]) {
            const got = readField(Blockly, field);
            if (got) {
                return got;
            }
        }
    }
    return null;
};

/**
 * 鼠标底下那块积木。
 *
 * 右键一个数字槽，菜单是**外面那块积木**的：影子块不自己弹菜单，gandi-blocks 直接
 * 掉头去调父块（block_svg.js 里 `this.parentBlock_.showContextMenu_(e)`），有的路径
 * 连影子块的 mousedown 都不绑，事件直接冒到父块身上。所以「点的是哪个槽」只能从事
 * 件的落点反查：每块积木的主体路径上挂着它自己（`svgPath_.tooltip`），顺着 DOM 往
 * 上走第一个挂着的就是。
 * @param e 右键那一下。
 * @return 那块积木，认不出就是 null。
 */
const blockUnder = (e: Any): Any => {
    let node: Any = e?.target;
    let guard = 0;
    while (node && node.nodeType === 1 && guard < 40) {
        const own = node.tooltip;
        if (own?.workspace && own.inputList) {
            return own;
        }
        const path = node.querySelector?.(':scope > path.blocklyPath');
        if (path?.tooltip?.workspace) {
            return path.tooltip;
        }
        node = node.parentNode;
        guard += 1;
    }
    return null;
};

/** 鼠标正落在哪个字段上；落在积木别处就是 null。 */
const fieldUnder = (Blockly: Any, block: Any, target: Any): Picked | null => {
    if (!target?.nodeType) {
        return null;
    }
    for (const input of (block.inputList ?? []) as Any[]) {
        for (const field of (input.fieldRow ?? []) as Any[]) {
            if (field?.fieldGroup_?.contains?.(target)) {
                return readField(Blockly, field);
            }
        }
    }
    return null;
};

/** 这块积木的 XML；影子块（数字槽）算它外面那一块 —— 要换的是积木，不是槽。 */
const blockXml = (Blockly: Any, block: Any): string | null => {
    const real = block?.isShadow?.() ? block.getParent?.() : block;
    if (!real || !Blockly.Xml?.blockToDom || !Blockly.Xml?.domToText) {
        return null;
    }
    try {
        return String(Blockly.Xml.domToText(Blockly.Xml.blockToDom(real, false)));
    } catch {
        return null;
    }
};

/** 这条菜单里已经有这一项了吗。 */
const already = (options: Any[], text: string): boolean =>
    options.some(o => o && o.text === text);

/**
 * 菜单里那一项写什么。
 *
 * 同一句话在两个地方用：加的时候写它，加之前拿它去查这条菜单里有没有。
 */
const BLOCK_TEXT = tm('替换所有同类积木…');

const addOption = (Blockly: Any, block: Any, e: Any, options: Any[]): void => {
    if (!block || block.isInFlyout || !block.workspace) {
        return;
    }
    /*
     * 先认鼠标底下那一块（多半是个槽），再认它上面哪个字段；都认不出才退回菜单这
     * 块积木自己的头一个值。「点哪个改哪个」是这条菜单唯一说得通的语义。
     */
    const clicked = blockUnder(e) ?? block;
    /*
     * 「换这一整块」排在「换这个值」前面。
     *
     * 设计文档第 6 节点名这条是最常用的入口：看见一块写法过时的积木，右键它就能把
     * 全作品里一样的都换掉，不用先开面板再想办法把它弄进坑里。
     */
    const xml = blockXml(Blockly, clicked);
    const blockText = t(BLOCK_TEXT);
    if (xml && !already(options, blockText)) {
        options.push({
            enabled: true,
            text: blockText,
            callback: () => openReplace({mode: 'block', findXml: xml, scope: 'sprite'})
        });
    }
    const got = fieldUnder(Blockly, clicked, e?.target) ?? pick(Blockly, clicked) ?? pick(Blockly, block);
    if (!got) {
        return;
    }
    const shown = got.value.length > 12 ? `${got.value.slice(0, 11)}…` : got.value;
    const valueText = t('将所有「{shown}」替换为…', {shown});
    if (already(options, valueText)) {
        return;
    }
    options.push({
        enabled: true,
        text: valueText,
        callback: () => {
            /*
             * 整值匹配：右键 `10` 说的是这个值，不是「凡是带 10 的」—— 不然
             * `100` 也会跟着被改，而用户指着的明明是一个具体的槽。
             */
            openReplace({find: got.value, kinds: [got.kind], whole: true, scope: 'sprite'});
        }
    });
};

/**
 * 包过的记号。
 *
 * 挂在**被包出来的那个函数**上，不是模块里的一个变量 —— 变量只挡得住「同一份模块被
 * 调两次」，挡不住这份模块被执行两遍（热更新、或者同一段代码在两个包里各有一份）。
 * 包两层的后果就是菜单里出现两条一模一样的。`blocks/customBlockBroker` 用的也是
 * 这个办法。
 */
const MARK = 'gandiReplaceMenu';

/**
 * 装上这个菜单项。
 *
 * 积木库是异步装的（`blocks/loadBlockly`），面板挂起来的时候多半还没有，所以装不上
 * 就等一会儿再来。装一次就够。
 */
export const installReplaceMenu = (): void => {
    const Blockly = (window as Any).Blockly;
    if (!Blockly?.ContextMenu || !Blockly?.BlockSvg) {
        window.setTimeout(installReplaceMenu, 500);
        return;
    }
    /*
     * 记号挂在 ContextMenu 这个对象上，不是 show 那个函数上 —— menus / glow /
     * snippetMenu 在我们之后还会各包一层，那时 show 已经不是我们那个函数了，挂在
     * 函数上的记号一转手就丢。
     */
    if ((Blockly.ContextMenu as Any)[MARK]) {
        return;
    }
    (Blockly.ContextMenu as Any)[MARK] = true;

    /*
     * 记的是**最先**被右键的那一块，不是最后画菜单的那一块。
     *
     * 右键一个数字槽，积木库看它是影子块，掉头去调父块的 showContextMenu_（见
     * gandi-blocks 的 block_svg.js）—— 那一层也是包过的，只记「这次是谁」的话，等菜
     * 单真要画出来时手里剩下的是外面那块积木，槽里那个值就没了。所以按深度记：第一
     * 层进来的那块留到最后一层出去。
     */
    let origin: Any = null;
    let depth = 0;
    const realShow = Blockly.ContextMenu.show;
    const show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        if (origin) {
            addOption(Blockly, origin, e, options);
        }
        return realShow.call(this, e, options, rtl);
    };
    Blockly.ContextMenu.show = show;
    const realMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    const menu = function (this: Any, e: Any): void {
        if (depth === 0) {
            origin = this;
        }
        depth += 1;
        try {
            realMenu.call(this, e);
        } finally {
            depth -= 1;
            if (depth === 0) {
                origin = null;
            }
        }
    };
    Blockly.BlockSvg.prototype.showContextMenu_ = menu;
};
