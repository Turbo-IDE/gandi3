/**
 * 「原版增强」开着时，广播可以带参数：
 *
 *     广播 [消息] 带参数 (苹果) (7) ⊖ ⊕
 *     当接收到 [消息] (参数1) (参数2) ⊖ ⊕
 *
 * 发的一头多出 ARG1…，收的一头多出 PARAM1…（可拖出来的参数椭圆），两边按位置对应。
 * 运行时的绑定在 scratch-vm 的 `util/extensible-blocks.js`（bindBroadcastParams）。
 *
 * 形状、➕➖、撤销、事件顺序、改名全部复用 expandableBlocks.ts，这里只管三件事：
 *
 * - 不带参数时没有 mutation，所以老作品、原版作品的存档一个字节都不变；
 * - 开关关着、也没带参数时没有 ➕，积木和原版长得一样；已经带了参数的照常显示并能减；
 * - 文案现取：主题的「积木文案」能改 Blockly.Msg，定义要跟着新句子重新拆。
 */
import {enhancedBlocksOn} from './enhancedBlocks';
import {makeExpandableExtensionBlock, type ExpandableSpec} from './expandableBlocks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 一块积木最多带几个参数。 */
const MAX_PARAMS = 16;

const BLOCK_TYPES = ['event_broadcast', 'event_broadcastandwait', 'event_whenbroadcastreceived'];

/** 句子里 %1 后面那半句（「并等待」）。 */
const tailOf = (message: string): string => message.slice(message.indexOf('%1') + 2);

const spec = (blockly: Any, message: string, name: string, shadow: {type: string; field: string},
    defaults: unknown[], rename: boolean): ExpandableSpec => ({
    members: [{kind: 'input', name, check: null, shadow}],
    names: [name],
    min: 0,
    max: MAX_PARAMS,
    start: 0,
    after: null,
    tailText: tailOf(message),
    between: [],
    prefixText: name === 'ARG' ? ['', blockly.Msg.EVENT_BROADCAST_WITH_PARAMS || 'with'] : null,
    types: null,
    defaultType: 's',
    rename,
    addTooltip: blockly.Msg.EVENT_BROADCAST_ADD_PARAM || 'add a parameter',
    removeTooltip: blockly.Msg.EVENT_BROADCAST_REMOVE_PARAM || 'remove a parameter',
    defaults: {[name]: defaults}
});

const sender = (blockly: Any, type: string, message: string): Any => makeExpandableExtensionBlock(blockly, {
    type,
    message0: message,
    args0: [{type: 'input_value', name: 'BROADCAST_INPUT'}],
    category: blockly.Categories.event,
    extensions: ['colours_event', 'shape_statement']
}, [spec(blockly, message, 'ARG', {type: 'text', field: 'TEXT'}, new Array(MAX_PARAMS).fill(''), false)], {canGrow});

const receiver = (blockly: Any, message: string): Any => {
    const label: string = blockly.Msg.EVENT_BROADCAST_PARAM_NAME || 'param %1';
    const names = Array.from({length: MAX_PARAMS}, (_, i) => label.replace('%1', String(i + 1)));
    return makeExpandableExtensionBlock(blockly, {
        type: 'event_whenbroadcastreceived',
        message0: message,
        args0: [{
            type: 'field_variable',
            name: 'BROADCAST_OPTION',
            variableTypes: [blockly.BROADCAST_MESSAGE_VARIABLE_TYPE],
            variable: blockly.Msg.DEFAULT_BROADCAST_MESSAGE_NAME
        }],
        category: blockly.Categories.event,
        extensions: ['colours_event', 'shape_hat']
    }, [spec(blockly, message, 'PARAM', {type: 'ccw_hat_parameter', field: 'VALUE'}, names, true)], {canGrow});
};

/** 这块积木现在给不给 ➕：开关开着才能从无到有。 */
function canGrow (): boolean {
    return enhancedBlocksOn();
}

let installed = false;

/**
 * 盖上定义。积木库和文案都就绪之后、任何积木建出来之前调一次。
 * @param blockly 积木库。
 */
export const installBroadcastBlocks = (blockly: Any): void => {
    if (installed) {
        return;
    }
    installed = true;
    const MSG_KEY: Record<string, string> = {
        event_broadcast: 'EVENT_BROADCAST',
        event_broadcastandwait: 'EVENT_BROADCASTANDWAIT',
        event_whenbroadcastreceived: 'EVENT_WHENBROADCASTRECEIVED'
    };
    for (const type of BLOCK_TYPES) {
        const original = blockly.Blocks[type];
        let builtFor: string | null = null;
        let built: Any = null;
        const current = (): Any => {
            const message: string = blockly.Msg[MSG_KEY[type]];
            if (message !== builtFor) {
                builtFor = message;
                built = type === 'event_whenbroadcastreceived' ? receiver(blockly, message) : sender(blockly, type, message);
            }
            // 句子拆不开（主题把 %1 改没了）就退回原版定义，积木至少建得出来
            return built ?? original;
        };
        const first = current();
        if (!first || first === original) {
            continue;
        }
        const definition: Any = {};
        for (const name of Object.keys(first)) {
            definition[name] = function (this: Any, ...args: Any[]): Any {
                const impl = current()[name];
                return impl ? impl.apply(this, args) : undefined;
            };
        }
        /*
         * 不带参数时不写 mutation：积木 XML、存档都和原版一样。发事件要的文字另走
         * expandMutationText_，那里永远要一个带 prefix 的真元素，VM 才认得收掉的格子。
         */
        definition.mutationToDom = function (this: Any): Element | null {
            if (!(this.expandCounts_ ?? []).some((count: number) => count > 0)) {
                return null;
            }
            return current().mutationToDom.call(this);
        };
        definition.expandMutationText_ = function (this: Any): string {
            return blockly.Xml.domToText(current().mutationToDom.call(this));
        };
        blockly.Blocks[type] = definition;
    }
};

let lastEnhanced: boolean | null = null;

/**
 * 开关变了：重摆工作区里广播积木上的 ➕。不发事件，这不是作品改动。
 * @param blockly 积木库。
 */
export const refreshBroadcastButtons = (blockly: Any): void => {
    const now = enhancedBlocksOn();
    if (now === lastEnhanced) {
        return;
    }
    lastEnhanced = now;
    for (const workspace of blockly.Workspace.getAll?.() ?? []) {
        if (workspace.isFlyout) {
            continue;
        }
        for (const block of workspace.getAllBlocks?.() ?? []) {
            if (BLOCK_TYPES.includes(block.type) && block.updateExpandShape_ && !block.isInsertionMarker()) {
                blockly.Events.disable();
                try {
                    block.updateExpandShape_(0, block.expandCounts_[0], null, false);
                } finally {
                    blockly.Events.enable();
                }
            }
        }
    }
};
