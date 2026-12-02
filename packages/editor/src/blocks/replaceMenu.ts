import {t, tm} from '@/i18n';
import {installContextMenuLayout} from './contextMenuLayout';
import {enhancedBlocksOn} from './enhancedBlocks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Variant {
    type: string;
    message: string;
    /**
     * 各输入槽，按「同一列是同一个意思」排：换类型时第 i 格的东西搬到对方的第 i 格。
     * 空串表示这个积木没有这一格 —— 搬过去时那一格只能是空的或只有默认的影子块，
     * 有用户放进去的积木就不给换（会丢东西）。
     */
    inputs: string[];
    /** 菜单上的字。不给就用积木自己的字去掉输入格；去掉之后读不通的才写。 */
    label?: string;
    /** 换成这个积木时对方没有、这边要补的格子的默认影子块（照积木栏里的写）。 */
    defaults?: Record<string, string>;
    /**
     * 这几格的影子块类型和对方不一样：`[影子类型, 字段名, 值不合用时的默认值]`。
     * 换过来时只剩影子块的那一格要改成这个类型，否则「将变量增加」换成「设为」以后
     * 那一格还是数字框，只能填数字、清空变回 0（QQ 群报告，11-19）。
     */
    shadows?: Record<string, [string, string, string]>;
    /** 没有下接口（重复执行）：下面接着积木时不能换成它。 */
    terminal?: boolean;
    /**
     * 「原版增强」开着才有的积木（积木栏里藏在开关后面的那些，见 makeToolboxXml.js，
     * 加上只以下拉形式出现的 ^ 和 ≡）。开关关着时不当替换项给出去：换过去作品原版就
     * 打不开了，而用户并没有点头。
     */
    enhanced?: boolean;
}

interface VariantOptions {
    label?: string;
    defaults?: Record<string, string>;
    shadows?: Record<string, [string, string, string]>;
    terminal?: boolean;
    enhanced?: boolean;
}

const variant = (type: string, message: string, inputs: string[] = [], options: VariantOptions = {}): Variant =>
    ({type, message, inputs, ...options});

const shadow = (type: string, field: string, value: string): string =>
    `<shadow type="${type}"><field name="${field}">${value}</field></shadow>`;

/**
 * 能互相切换的积木：形状一样（同为命令 / 读数 / 布尔），输入一格对一格。
 * 有 mutation 的（如果那么带「否则如果」尾巴、可扩展的运算）不放进来：mutation 搬不过去。
 */
const families: Variant[][] = [
    ['add', 'subtract', 'multiply', 'divide', 'mod', 'power'].map(name =>
        variant(`operator_${name}`, `OPERATORS_${name.toUpperCase()}`, ['NUM1', 'NUM2'],
            name === 'mod' ? {label: tm('取余')} : (name === 'power' ? {enhanced: true} : {}))),
    ['lt', 'equals', 'gt', 'strictequals'].map(name =>
        variant(`operator_${name}`, `OPERATORS_${name.toUpperCase()}`, ['OPERAND1', 'OPERAND2'],
            name === 'strictequals' ? {enhanced: true} : {})),
    ['and', 'or'].map(name =>
        variant(`operator_${name}`, `OPERATORS_${name.toUpperCase()}`, ['OPERAND1', 'OPERAND2'])),
    [variant('motion_turnright', 'MOTION_TURNRIGHT', ['DEGREES'], {label: tm('右转')}),
        variant('motion_turnleft', 'MOTION_TURNLEFT', ['DEGREES'], {label: tm('左转')})],
    [variant('motion_setx', 'MOTION_SETX', ['X']), variant('motion_changexby', 'MOTION_CHANGEXBY', ['DX']),
        variant('motion_sety', 'MOTION_SETY', ['Y']), variant('motion_changeyby', 'MOTION_CHANGEYBY', ['DY'])],
    [variant('motion_xposition', 'MOTION_XPOSITION'), variant('motion_yposition', 'MOTION_YPOSITION')],
    [variant('motion_scroll_right', 'MOTION_SCROLLRIGHT', ['DISTANCE']),
        variant('motion_scroll_up', 'MOTION_SCROLLUP', ['DISTANCE'])],
    [variant('motion_xscroll', 'MOTION_XSCROLL'), variant('motion_yscroll', 'MOTION_YSCROLL')],
    [variant('looks_say', 'LOOKS_SAY', ['MESSAGE']), variant('looks_think', 'LOOKS_THINK', ['MESSAGE'])],
    [variant('looks_sayforsecs', 'LOOKS_SAYFORSECS', ['MESSAGE', 'SECS'], {label: tm('说几秒')}),
        variant('looks_thinkforsecs', 'LOOKS_THINKFORSECS', ['MESSAGE', 'SECS'], {label: tm('思考几秒')})],
    [variant('looks_show', 'LOOKS_SHOW'), variant('looks_hide', 'LOOKS_HIDE')],
    [variant('looks_changesizeby', 'LOOKS_CHANGESIZEBY', ['CHANGE']),
        variant('looks_setsizeto', 'LOOKS_SETSIZETO', ['SIZE'])],
    [variant('looks_changeeffectby', 'LOOKS_CHANGEEFFECTBY', ['CHANGE']),
        variant('looks_seteffectto', 'LOOKS_SETEFFECTTO', ['VALUE'])],
    [variant('looks_changestretchx', 'LOOKS_CHANGESTRETCHX', ['DX'], {enhanced: true}),
        variant('looks_setstretchx', 'LOOKS_SETSTRETCHX', ['X'], {enhanced: true}),
        variant('looks_changestretchy', 'LOOKS_CHANGESTRETCHY', ['DY'], {enhanced: true}),
        variant('looks_setstretchy', 'LOOKS_SETSTRETCHY', ['Y'], {enhanced: true})],
    [variant('looks_changestretch', 'LOOKS_CHANGESTRETCH', ['X', 'Y'], {label: tm('将拉伸增加')}),
        variant('looks_setstretch', 'LOOKS_SETSTRETCH', ['X', 'Y'], {label: tm('将拉伸设为')})],
    [variant('looks_switchbackdropto', 'LOOKS_SWITCHBACKDROPTO', ['BACKDROP']),
        variant('looks_switchbackdroptoandwait', 'LOOKS_SWITCHBACKDROPTOANDWAIT', ['BACKDROP'])],
    [variant('sound_play', 'SOUND_PLAY', ['SOUND_MENU']),
        variant('sound_playuntildone', 'SOUND_PLAYUNTILDONE', ['SOUND_MENU'])],
    [variant('sound_changevolumeby', 'SOUND_CHANGEVOLUMEBY', ['VOLUME']),
        variant('sound_setvolumeto', 'SOUND_SETVOLUMETO', ['VOLUME'])],
    [variant('sound_changeeffectby', 'SOUND_CHANGEEFFECTBY', ['VALUE']),
        variant('sound_seteffectto', 'SOUND_SETEFFECTO', ['VALUE'])],
    [variant('event_broadcast', 'EVENT_BROADCAST', ['BROADCAST_INPUT']),
        variant('event_broadcastandwait', 'EVENT_BROADCASTANDWAIT', ['BROADCAST_INPUT'])],
    [variant('control_wait', 'CONTROL_WAIT', ['DURATION', ''], {label: tm('等待几秒'),
        defaults: {DURATION: shadow('math_positive_number', 'NUM', '1')}}),
    variant('control_wait_until', 'CONTROL_WAITUNTIL', ['', 'CONDITION'], {label: tm('等待直到')})],
    [variant('control_repeat', 'CONTROL_REPEAT', ['TIMES', '', 'SUBSTACK'], {label: tm('重复执行几次'),
        defaults: {TIMES: shadow('math_whole_number', 'NUM', '10')}}),
    variant('control_forever', 'CONTROL_FOREVER', ['', '', 'SUBSTACK'], {terminal: true}),
    variant('control_repeat_until', 'CONTROL_REPEATUNTIL', ['', 'CONDITION', 'SUBSTACK']),
    variant('control_while', 'CONTROL_WHILE', ['', 'CONDITION', 'SUBSTACK'],
        {label: tm('条件成立时循环'), enhanced: true})],
    [variant('sensing_mousex', 'SENSING_MOUSEX'), variant('sensing_mousey', 'SENSING_MOUSEY')],
    [variant('data_setvariableto', 'DATA_SETVARIABLETO', ['VALUE'], {label: tm('设为'),
        shadows: {VALUE: ['text', 'TEXT', '0']}}),
    variant('data_changevariableby', 'DATA_CHANGEVARIABLEBY', ['VALUE'], {label: tm('增加'),
        shadows: {VALUE: ['math_number', 'NUM', '1']}})],
    [variant('data_showvariable', 'DATA_SHOWVARIABLE'), variant('data_hidevariable', 'DATA_HIDEVARIABLE')],
    [variant('data_showlist', 'DATA_SHOWLIST'), variant('data_hidelist', 'DATA_HIDELIST')],
    [variant('data_addtolist', 'DATA_ADDTOLIST', ['ITEM', ''], {label: tm('加入列表')}),
        variant('data_insertatlist', 'DATA_INSERTATLIST', ['ITEM', 'INDEX'], {label: tm('插入到第几项前'),
            defaults: {INDEX: shadow('math_integer', 'NUM', '1')}}),
        variant('data_replaceitemoflist', 'DATA_REPLACEITEMOFLIST', ['ITEM', 'INDEX'], {label: tm('替换第几项'),
            defaults: {INDEX: shadow('math_integer', 'NUM', '1')}})],
    [variant('data_deleteoflist', 'DATA_DELETEOFLIST', ['INDEX'], {label: tm('删除第几项'),
        defaults: {INDEX: shadow('math_integer', 'NUM', '1')}}),
    variant('data_deletealloflist', 'DATA_DELETEALLOFLIST', [''], {label: tm('删除全部项目')})]
];

/** 给探针 / 测试看全表用。 */
export const replaceFamilies: readonly (readonly Variant[])[] = families;

const familyOf = (type: string): Variant[] => families.find(group => group.some(v => v.type === type)) ?? [];

/** 这一项现在能不能给：增强积木要「原版增强」开着。菜单和真正替换那一步问的是同一句。 */
const offered = (v: Variant): boolean => !v.enhanced || enhancedBlocksOn();

/**
 * 菜单上的字：积木自己的字去掉输入格（`%1`、单独的 `%`），汉字之间不留空。
 * 「将x坐标增加 %1」→「将x坐标增加」，「%1 < %2」→「<」。
 */
export const variantLabel = (Blockly: Any, v: Variant): string => {
    if (v.label) return t(v.label);
    const message = Blockly.Msg?.[v.message];
    if (!message) return '';
    return String(message)
        .replace(/%\d+/g, ' ')
        .replace(/(^|\s)%(?=\s|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/([　-鿿＀-￯])\s+(?=[　-鿿＀-￯])/g, '$1');
};

const editable = (block: Any): boolean => {
    const workspace = block?.workspace;
    return !!workspace && !workspace.options.readOnly && !!block.isEditable?.() && !block.isInFlyout &&
        !block.isShadow() && !block.locked && !block.frame_?.locked && !block.getRootBlock().frame_?.locked;
};

/**
 * 能不能把这块换成 `to`：只看这块积木自己（不序列化整串，右键要快）。
 * 跟 `replaceWithVariant` 里的 XML 检查是同一套规则，那边是最后一道闸。
 */
const canBecome = (block: Any, from: Variant, to: Variant): boolean => {
    if (block.mutationToDom?.()) return false;
    if (to.terminal && block.getNextBlock?.()) return false;
    for (const input of block.inputList ?? []) {
        const target = input.connection?.targetBlock?.();
        if (!input.name || !target) continue;
        const index = from.inputs.indexOf(input.name);
        if (index < 0) return false;
        if (!to.inputs[index] && !target.isShadow()) return false;
    }
    return true;
};

/** Rebuild one complete stack, preserving IDs, connections, comments and frame membership. */
export const replaceWithVariant = (Blockly: Any, block: Any, type: string): void => {
    const workspace = block?.workspace;
    if (!editable(block) || workspace.isDragging?.()) return;
    const family = familyOf(block.type);
    const from = family.find(v => v.type === block.type);
    const to = family.find(v => v.type === type);
    if (!from || !to || from === to || !offered(to) || !Blockly.Blocks[type] || !canBecome(block, from, to)) return;
    const root = block.getRootBlock();
    const before = Blockly.Xml.blockToDomWithXY(root);
    const after = before.cloneNode(true) as Element;
    const node = [after, ...after.querySelectorAll('block')].find(el => el.getAttribute('id') === block.id);
    if (!node) return;
    const slotName = (el: Element): string => el.getAttribute('name') ?? '';
    const isSlot = (el: Element): boolean => ['value', 'statement'].includes(el.tagName.toLowerCase());
    // Reject unexpected mutations/extra slots rather than silently discard extension data.
    if ([...node.children].some(el => el.tagName.toLowerCase() === 'mutation' ||
        isSlot(el) && !from.inputs.includes(slotName(el)))) return;
    if (to.terminal && [...node.children].some(el => el.tagName.toLowerCase() === 'next')) return;
    node.setAttribute('type', type);
    for (const input of [...node.children]) {
        if (!isSlot(input)) continue;
        const target = to.inputs[from.inputs.indexOf(slotName(input))];
        if (target) {
            input.setAttribute('name', target);
            const want = to.shadows?.[target];
            const shadowEl = [...input.children].find(el => el.tagName.toLowerCase() === 'shadow');
            if (want && shadowEl && shadowEl.getAttribute('type') !== want[0]) {
                const [shadowType, fieldName, fallback] = want;
                const fieldEl = [...shadowEl.children].find(el => el.tagName.toLowerCase() === 'field');
                const value = fieldEl?.textContent ?? '';
                const numeric = shadowType !== 'text';
                shadowEl.setAttribute('type', shadowType);
                if (fieldEl) {
                    fieldEl.setAttribute('name', fieldName);
                    fieldEl.textContent = numeric && (value.trim() === '' || isNaN(Number(value))) ? fallback : value;
                }
            }
        } else if ([...input.children].some(el => el.tagName.toLowerCase() === 'block')) {
            return;
        } else {
            // 对方没有这一格，这里也只有默认的影子块：扔掉。
            input.remove();
        }
    }
    // 对方有、这边没有的格子补上积木栏里的默认值，不然那一格是个没有影子块的空洞。
    for (const [name, xml] of Object.entries(to.defaults ?? {})) {
        if ([...node.children].some(el => isSlot(el) && slotName(el) === name)) continue;
        const slot = Blockly.Xml.textToDom(
            `<xml xmlns="http://www.w3.org/1999/xhtml"><value name="${name}">${xml}</value></xml>`).firstElementChild;
        const field = [...node.children].findIndex(el => el.tagName.toLowerCase() !== 'field' &&
            el.tagName.toLowerCase() !== 'mutation');
        node.insertBefore(node.ownerDocument.importNode(slot, true), field >= 0 ? node.children[field] : null);
    }
    const selectedId = block.id;
    const rootId = root.id;
    const frame = root.frame_;
    const position = root.getRelativeToSurfaceXY();
    const restore = (xml: Element): Any => {
        const replacement = Blockly.Xml.domToBlock(xml, workspace);
        replacement.moveBy(position.x, position.y);
        if (frame && !replacement.frame_) frame.addBlock(replacement);
        return replacement;
    };
    const group = Blockly.Events.getGroup();
    Blockly.Events.setGroup(group || true);
    /*
     * 已渲染积木上的注释要等下一帧（xml.js 里 requestAnimationFrame 调 setVisible）才发
     * comment_create，那时这个事件组早关了，撤销就拆成两步。在那一帧的回调前后各夹一次：
     * 先把组放回去，等注释的事件发完再关。顺序靠注册先后：这个排在 domToBlock 注册的
     * 那个前面，函数末尾关组的排在它后面。
     */
    const groupId = group ? '' : Blockly.Events.getGroup();
    if (groupId) requestAnimationFrame(() => Blockly.Events.setGroup(groupId));
    try {
        // BlockSvg.dispose removes comment icons before its superclass snapshots
        // BlockDelete. Capture our own complete delete event first so undo retains comments.
        if (frame) frame.removeBlock(root);
        const deletion = new Blockly.Events.BlockDelete(root);
        Blockly.Events.disable();
        try { root.dispose(false, false); }
        finally { Blockly.Events.enable(); }
        Blockly.Events.fire(deletion);
        try {
            restore(after);
            workspace.getBlockById(selectedId)?.select();
        } catch (error) {
            workspace.getBlockById(rootId)?.dispose(false, false);
            restore(before);
            throw error;
        }
    } finally {
        Blockly.Events.setGroup(group || false);
        if (groupId) {
            requestAnimationFrame(() => {
                if (Blockly.Events.getGroup() === groupId) Blockly.Events.setGroup(false);
            });
        }
    }
};

let installed = false;

/**
 * 右键菜单里的「换成同族的另一块」。只往菜单里放带 `group: 'variant'` 的项，
 * 放在哪、上下的分隔线由 contextMenuLayout 统一排。
 */
export const installReplaceMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.BlockSvg) return;
    installed = true;
    installContextMenuLayout(Blockly);
    let subject: Any = null;
    const show = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, event: Any, options: Any[], rtl: boolean): Any {
        const block = subject;
        if (block && editable(block)) {
            const family = familyOf(block.type);
            const from = family.find(v => v.type === block.type);
            for (const alternative of family) {
                if (!from || alternative === from || !offered(alternative) ||
                    !Blockly.Blocks[alternative.type] || !canBecome(block, from, alternative)) continue;
                const label = variantLabel(Blockly, alternative);
                if (!label) continue;
                options.push({enabled: true, text: label, group: 'variant',
                    callback: () => replaceWithVariant(Blockly, block, alternative.type)});
            }
        }
        return show.call(this, event, options, rtl);
    };
    const blockMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    Blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, event: Any): void {
        const previous = subject;
        subject = this;
        try { blockMenu.call(this, event); }
        finally { subject = previous; }
    };
};
