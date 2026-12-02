import {t} from '@/i18n';
import {engine} from '@/vm/engine';
/**
 * 扩展没加载时，它的积木用占位块顶上，别让整个工作区报废。
 *
 * 作品用到的扩展有时候到不了：扩展服务连不上、某个扩展的 chunk 取不下来、扩展
 * 本身还没注册完就开始装作品。VM 那边早就容错了（装不到的记一笔、发
 * EXTENSIONS_FAILED_TO_LOAD、作品照常打开），可 Blockly 这边不是：装 XML 遇到
 * 第一块没定义的类型就抛，`domToWorkspace` 半路退出，**整个工作区一块积木都不剩**，
 * 面板上只有一句「积木加载失败」。用户看到的是「作品坏了」，其实只是缺一个扩展。
 *
 * 更糟的是抛的还不是「未知类型」：积木库的 goog.asserts 在压缩包里是关掉的，
 * 没定义的类型照样 new 出一块空壳（没有任何接口），接着装它的 `<next>` 才炸，报
 * 「next statement does not exist」—— 和缺扩展八竿子打不着，查起来绕一大圈。
 *
 * 所以在 XML 进 Blockly 之前先扫一遍：每个没定义的类型，按它在 XML 里的长相现造
 * 一份定义 —— 在 `<value>` 里的是报告块，否则是指令块；XML 里有哪些
 * `<value>` / `<statement>` / `<field>` 就开哪些口，字段名对得上，值才装得进去。
 * 灰色，写明是哪个扩展的。其余脚本照常，作品数据一个字节没动（填充期间事件是关
 * 着的，VM 里的积木原样在那儿）。扩展后来到了，真定义会盖掉占位定义，面板重填一
 * 次就恢复原样，见 onPlaceholdersResolved。
 *
 * 钩子挂在 `Blockly.Xml.domToWorkspace` / `domToBlock` 上，装一次就够：所有进
 * XML 的路（整页填充、分段填充、拖进来的一串、拖放落下的）都经过它们。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 现在顶在占位定义上的类型。真定义到了就从这儿移掉。 */
const placeholders = new Set<string>();

const listeners = new Set<(resolved: string[]) => void>();

/** 某些占位类型被真定义替换了。面板订阅它，重填工作区把占位块换回来。 */
export const onPlaceholdersResolved = (fn: (resolved: string[]) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 这个类型此刻是不是占位的。 */
export const isPlaceholderType = (type: string): boolean => placeholders.has(type);

/** 类型名前面那一截：`layerManager_setTargetLayerPriority` 属于 `layerManager`。 */
export const extensionOf = (type: string): string => {
    const at = type.indexOf('_');
    return at > 0 ? type.slice(0, at) : type;
};

/**
 * 占位块上的那句提示，鼠标移上去时现算。
 *
 * 扩展可能是后来才装上的；装上了这块还是占位的，说明扩展现在没有这块积木（旧版本的积木），
 * 再说「加载后会自动恢复」就是骗人。
 */
const tipFor = (type: string): string => {
    const p = extensionOf(type);
    let loaded = false;
    try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        loaded = Boolean((engine.vm as any).extensionManager?.isExtensionLoaded?.(p));
    } catch {
        loaded = false;
    }
    return loaded ?
        t('扩展「{p}」已不包含此积木（来自旧版本），请替换为其当前的积木。', {p}) :
        t('扩展「{p}」未加载，此积木暂以占位块显示；扩展加载后将自动恢复。', {p});
};

const GREY = {colour: '#8a8f99', colourSecondary: '#767b85', colourTertiary: '#62666f'};

/**
 * 一个占位类型「长什么样」，从见过的所有样本攒出来。
 *
 * 不能只看一个样本。VM 序列化时**每一格输入都写成 `<value>`**，连 C 形积木的
 * 肚子（SUBSTACK）也是（见 scratch-vm blocks.js 的 blockToXML），所以「它在
 * `<value>` 里 ⇒ 它是报告块」这条推断是错的：一块普通的指令积木只要是某个
 * `if` 肚子里的第一块，看上去就跟插在参数槽里一模一样。猜错的代价不是难看，是
 * 整串脚本炸掉 —— 报告块没有 nextConnection，它底下的 `<next>` 一装就抛，
 * `domToWorkspace` 半路退出，已经建好的半截留在工作区原点上。
 */
interface Shape {
    /** 见过它插在参数槽里 —— 需要 output。 */
    asValue: boolean;
    /** 见过它接在积木串上 —— 需要 previous/next。 */
    asStatement: boolean;
    /**
     * 它自己的口子，按第一次见到的顺序。
     *
     * `statement` 是装积木串的那一格，`value` 是参数槽，`field` 是字段。
     */
    parts: Map<string, {kind: 'value' | 'statement' | 'field'; text?: string}>;
}

/** 每个占位类型攒到现在的样子。真定义来了就删掉，见 noticeRealDefinitions。 */
const shapes = new Map<string, Shape>();

/**
 * 这个输入名是不是「装一串积木」的那一格。
 *
 * VM 给分支输入统一起名 SUBSTACK、SUBSTACK2……（Blocks.BRANCH_INPUT_PREFIX），
 * 扩展的 C 形积木也走同一条路，所以按名字认是准的；`custom_block` 是自制积木
 * 定义帽子里装原型的那一格。
 */
const isStatementSlot = (name: string): boolean =>
    name.startsWith('SUBSTACK') || name === 'custom_block';

const hasNext = (el: Element): boolean =>
    Array.from(el.children).some(child => child.tagName === 'next');

/**
 * 看一个样本，把看到的并进这个类型的样子里。
 * @param sample XML 里的一块积木。
 * @param shape 攒到现在的样子，就地改。
 * @return 这一眼有没有带来新东西（带来了就要重新造定义）。
 */
const observe = (sample: Element, shape: Shape): boolean => {
    let changed = false;
    const parent = sample.parentElement;
    const inSlot = !!parent &&
        (parent.tagName === 'value' || parent.tagName === 'statement');
    const slotName = inSlot && parent ? parent.getAttribute('name') ?? '' : null;
    // 接在串上的证据：自己底下还有一块、自己就挂在别人的 `<next>` 里、或者自己
    // 待在某个装积木串的格子里。
    const stacked = hasNext(sample) || parent?.tagName === 'next' ||
        (slotName !== null && isStatementSlot(slotName));
    // 插在槽里的证据：影子块只可能是参数，或者待在一个不装积木串的格子里。
    const reported = sample.tagName === 'shadow' ||
        (slotName !== null && !isStatementSlot(slotName) && !hasNext(sample));
    if (stacked && !shape.asStatement) {
        shape.asStatement = true;
        changed = true;
    }
    if (reported && !shape.asValue) {
        shape.asValue = true;
        changed = true;
    }
    for (const child of Array.from(sample.children)) {
        const name = child.getAttribute('name');
        if (!name) {
            continue;
        }
        if (child.tagName === 'value' || child.tagName === 'statement') {
            const inner = Array.from(child.children).find(one => one.tagName === 'block');
            const kind = child.tagName === 'statement' || isStatementSlot(name) ||
                (inner ? hasNext(inner) : false) ? 'statement' : 'value';
            const had = shape.parts.get(name)?.kind;
            // 一格一旦见过要装积木串，就不再退回参数槽：装错成参数槽会把那一串的
            // `<next>` 顶掉（少一串），装错成积木串只连不上一块报告块（少一块）。
            if (had === undefined || (had === 'value' && kind === 'statement')) {
                shape.parts.set(name, {kind});
                changed = true;
            }
        } else if (child.tagName === 'field' && !shape.parts.has(name)) {
            shape.parts.set(name, {kind: 'field', text: child.textContent ?? ''});
            changed = true;
        }
    }
    return changed;
};

/**
 * 按攒出来的样子造一份定义。
 *
 * 字段用 field_input 而不是 field_label：`<field name="X">值</field>` 装进来要
 * 走 setValue，标签接不住；而且用户还能看见原来的值。
 *
 * 两种身份都见过的类型（同一块积木既插在槽里、又接在串上，作品里真有）会同时拿到
 * output 和 previous/next。Blockly 平时不许这么配，但拦这件事的是 goog.asserts，
 * 而压缩包里 `goog.DEBUG` 是关的，断言整个是空操作；装 XML 的那段代码在参数槽里
 * 先认 outputConnection、在串上认 next/previousConnection，所以两头都接得上。
 * 占位块本来就只是个临时替身，接得住数据比长得规矩重要。
 */
const definitionFrom = (type: string, shape: Shape): Any => {
    const args: Any[] = [{type: 'field_label', text: `⚠ ${type}`}];
    const parts: string[] = ['%1'];
    for (const [name, part] of shape.parts) {
        if (part.kind === 'field') {
            args.push({type: 'field_input', name, text: part.text ?? ''});
        } else if (part.kind === 'statement') {
            args.push({type: 'input_statement', name});
        } else {
            args.push({type: 'input_value', name});
        }
        parts.push(`%${args.length}`);
    }
    const json: Any = {
        type,
        message0: parts.join(' '),
        args0: args,
        inputsInline: true,
        tooltip: tipFor(type),
        ...GREY
    };
    if (shape.asValue) {
        json.output = null;
        json.outputShape = 2; // 圆的，见 Blockly.OUTPUT_SHAPE_ROUND
    }
    // 没有任何证据时按指令积木办：扩展里绝大多数积木是指令。
    if (shape.asStatement || !shape.asValue) {
        json.previousStatement = null;
        json.nextStatement = null;
    }
    return json;
};

/**
 * 给一份 XML 里所有没定义的类型造（或者补全）占位定义。返回改了几个类型。
 *
 * 每一串脚本进来都会走一遍，而一个类型的两种用法往往分散在不同的脚本里，所以
 * 已经顶着占位定义的类型也要继续看：看到新证据就把定义重造一份。重造只会加口子
 * 不会减，已经建出来的积木各自带着当时那份定义的方法，不受影响。
 */
export const preparePlaceholders = (blockly: Any, dom: Element | null | undefined): number => {
    if (!dom || !dom.querySelectorAll) {
        return 0;
    }
    const touched = new Set<string>();
    for (const el of Array.from(dom.querySelectorAll('block, shadow')) as Element[]) {
        const type = el.getAttribute('type');
        // 有真定义的不碰；顶着占位定义的要接着看。
        if (!type || (blockly.Blocks[type] && !placeholders.has(type))) {
            continue;
        }
        let shape = shapes.get(type);
        if (!shape) {
            shape = {asValue: false, asStatement: false, parts: new Map()};
            shapes.set(type, shape);
        }
        if (observe(el, shape) || !blockly.Blocks[type]) {
            touched.add(type);
        }
    }
    if (touched.size === 0) {
        return 0;
    }
    const fresh = [...touched].map(type =>
        definitionFrom(type, shapes.get(type) as Shape));
    blockly.defineBlocksWithJsonArray(fresh);
    for (const json of fresh) {
        // 标在定义上，new 出来的每一块都带着（Block 构造时 Object.assign 过去）。
        const def = blockly.Blocks[json.type];
        def.isPlaceholder_ = true;
        const init = def.init;
        def.init = function (this: Any): void {
            init.call(this);
            this.setTooltip(() => tipFor(json.type));
        };
        placeholders.add(json.type);
    }
    return fresh.length;
};

/**
 * 真定义来了，把占位的名单清一清。
 *
 * defineBlocksWithJsonArray 会整个换掉 Blockly.Blocks[type]，所以看那个标记在不在
 * 就知道是不是还是占位的。
 */
export const noticeRealDefinitions = (blockly: Any): void => {
    const resolved: string[] = [];
    for (const type of placeholders) {
        const def = blockly.Blocks[type];
        if (def && !def.isPlaceholder_) {
            resolved.push(type);
        }
    }
    if (resolved.length === 0) {
        return;
    }
    for (const type of resolved) {
        placeholders.delete(type);
        // 攒的那份样子也跟着丢：万一这个扩展又掉线了，重新从头看起，不要拿上一
        // 轮的证据去顶一份新的定义。
        shapes.delete(type);
    }
    for (const fn of [...listeners]) {
        fn(resolved);
    }
};

const installed = new WeakSet<object>();

/** 把钩子挂到 Blockly.Xml 上。装一次就够，重复调用不会包两层。 */
export const installPlaceholderBlocks = (blockly: Any): void => {
    const xml = blockly.Xml;
    if (!xml || installed.has(xml)) {
        return;
    }
    installed.add(xml);
    const domToWorkspace = xml.domToWorkspace;
    const domToBlock = xml.domToBlock;
    xml.domToWorkspace = function (dom: Any, workspace: Any): Any {
        // 老签名是 (workspace, dom)；两种都认，跟原函数一样。
        const el = dom && dom.querySelectorAll ? dom : workspace;
        preparePlaceholders(blockly, el);
        return domToWorkspace.call(this, dom, workspace);
    };
    xml.domToBlock = function (dom: Any, workspace: Any): Any {
        const el = dom && dom.querySelectorAll ? dom : workspace;
        preparePlaceholders(blockly, el);
        return domToBlock.call(this, dom, workspace);
    };
};

/** 工作区里此刻有多少占位块、来自哪些扩展。给面板的提示条用。 */
export const placeholdersIn = (ws: Any): {count: number; extensions: string[]} => {
    const blocks: Any[] = ws?.getAllBlocks?.() ?? [];
    const ext = new Set<string>();
    let count = 0;
    for (const b of blocks) {
        if (b.isPlaceholder_) {
            count += 1;
            ext.add(extensionOf(b.type));
        }
    }
    return {count, extensions: [...ext]};
};
