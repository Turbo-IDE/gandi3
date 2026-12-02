import {engine} from '@/vm/engine';
import {buildStockToolboxXml} from '@/blocks/toolbox';
import {CATEGORY_LABELS, CategoryKey} from '@/themes/model';
import {syncVariables} from '@/blocks/variables';

/**
 * 能快捷添加的积木清单：每块积木拆成「字 / 槽 / 肚子 / 字」。
 *
 * 三个来源，凑齐积木栏里能看到的一切：
 * 1. `buildStockToolboxXml()` —— 标准积木，外加装了的扩展（getBlocksXML 一个扩展一类）。
 * 2. `Blockly.DataCategory(ws)` —— 变量和列表那两类是现生成的，不在 XML 里。
 * 3. `Blockly.Procedures.flyoutCategory(ws)` —— 自制积木，同上；它们的字在 mutation
 *    的 proccode 里，得先把 mutation 喂给积木才读得出来。
 *
 * 每个积木在一个不画图的 `Blockly.Workspace` 里造一块，顺着 inputList 读：标签是字，
 * 下拉是菜单槽（选项一并读下来），带影子块的输入按影子分数字 / 文字 / 颜色 / 菜单，
 * 没影子的是布尔槽，statement 输入是肚子。XML 元素留着，添加时照它克隆再填值 ——
 * 影子块的类型和默认值都在里面，不用自己拼。
 *
 * 按三份 XML 的字符串缓存：积木栏、变量、自制积木都没变就不重建。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface SlotOption {
    label: string;
    value: string;
    /** 变量 / 列表 / 广播的 id，写进 <field id=…>。 */
    id?: string;
}

export type SlotKind = 'number' | 'text' | 'menu' | 'colour' | 'boolean' | 'variable';

export interface Slot {
    kind: SlotKind;
    /** 值输入的名字（<value name=…>）；直接在积木上的字段没有这一项。 */
    input?: string;
    /** 字段名：影子块里那个字段，或积木自己的字段。 */
    field?: string;
    shadow?: string;
    options?: SlotOption[];
    /** 没填时用的值（影子块里的默认值）。 */
    fallback: string;
}

export interface Literal {
    /** 原样，画在分段条上。 */
    lit: string;
    /** 去掉两头标点之后的芯，拿它去对。 */
    core: string;
    /**
     * 可有可无的标记：纯标点（「碰到 ◇ ?」的问号、「用户登录?」的问号）、
     * 单个字母加不加冒号（「移到 x: ◇ y: ◇」的 x: y:）。
     * 用户写「移到 0 0」「移到x0y0」都该认出来，所以这些字对不上不算漏。
     */
    soft: boolean;
}

/** 一个肚子（C 形积木里能放积木的地方）。 */
export interface Statement {
    stmt: string;
}

export type Part = Literal | {slot: Slot} | Statement;

export type Shape = 'hat' | 'stack' | 'cap' | 'c' | 'reporter' | 'boolean';

export interface Template {
    /**
     * 整块积木就是一个名字（变量、列表那两块）。
     *
     * 名字可以只有一个字（变量叫 a、叫 x 的满地都是），解析那边「只对上一个字不算数」
     * 的规矩对它们不适用 —— 对上这个字就是对上了整块。
     */
    named?: boolean;
    /** 认这块积木用的键：同一个 opcode 的自制积木有好几块，得连 proccode 一起。 */
    key: string;
    opcode: string;
    parts: Part[];
    /** 第一个肚子在 parts 里的下标 —— 到这儿为止是这块积木的「头」。 */
    head: number;
    /** 头上认得准的那些字连起来有多长，算分用（标记字不算）。 */
    literalLength: number;
    /** 这块积木有实打实的字，标记字可以不打。全是标记的（「◇ + ◇」）就都得打。 */
    softOptional: boolean;
    shape: Shape;
    /** 肚子的名字，按出现顺序：SUBSTACK、SUBSTACK2。 */
    statements: string[];
    /** 积木栏里那个 <block> 元素，带默认影子。 */
    xml: Element;
    category: string;
    categoryKey: string;
    colour: string;
}

/** 纯标点。 */
const PUNCT_ONLY = /^[?？!！.。,，:：;；、'"()（）【】《》%％$＄#@~～·+\-*/=<>&|^]+$/;
/** 单个字母，后面可以跟个冒号：x、y、x:、y:。 */
const AXIS = /^[a-z][:：]?$/i;

/**
 * 一段标签拆成一个个「字」。
 *
 * 除了按空格拆，还把黏在两头的标点拆出来 —— 扩展积木的文字里问号常常是贴着写的
 * （「用户登录?」），不拆的话用户打「用户登录」就永远差一个字，凑不满一整块。
 */
const literals = (text: string): Literal[] => {
    const out: Literal[] = [];
    for (const token of text.split(/\s+/).filter(Boolean)) {
        for (const piece of token.split(/([?？!！.。,，:：;；、'"()（）【】《》]+)/).filter(Boolean)) {
            const core = piece.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
            out.push({lit: piece, core: core || piece, soft: PUNCT_ONLY.test(piece) || AXIS.test(piece)});
        }
    }
    return out;
};

/** 积木栏里的分类 id 和主题那边的键对不上的，在这儿对一下。 */
const CATEGORY_ALIAS: Record<string, string> = {
    sound: 'sounds', events: 'event', variables: 'data', lists: 'data_lists',
    mylists: 'data_lists', myblocks: 'more', procedures: 'more', operator: 'operators'
};

/** 分类的中文名。 */
const categoryLabel = (id: string, raw: string): string => {
    const bky = raw.replace(/^%\{BKY_CATEGORY_|\}$/g, '').toLowerCase();
    for (const key of [id, CATEGORY_ALIAS[id], bky, CATEGORY_ALIAS[bky]]) {
        const label = key && CATEGORY_LABELS[key as CategoryKey];
        if (label) {
            return label;
        }
    }
    return raw.replace(/^%\{BKY_CATEGORY_|\}$/g, '');
};

/**
 * 标签名比对，不分大小写。
 *
 * 积木栏那份是 XML 解析出来的（小写），但变量类和自制积木类是积木库用 goog.dom
 * 现造的 HTML 元素，tagName 是大写的 —— 拿 === 'mutation' 去比永远比不上，自制
 * 积木会整类丢掉。
 */
const tagIs = (el: Element | null | undefined, name: string): boolean =>
    !!el && String(el.tagName).toLowerCase() === name;

const blockly = (): Any => (window as Any).Blockly;

const NUMBER_SHADOWS = new Set([
    'math_number', 'math_positive_number', 'math_whole_number', 'math_integer', 'math_angle'
]);

/** 变量 / 列表 / 广播：从 VM 现取，正在编辑的角色的 + 舞台的。 */
const variableOptions = (type: string): SlotOption[] => {
    const vm = engine.vm as Any;
    const out: SlotOption[] = [];
    const seen = new Set<string>();
    for (const target of [vm?.editingTarget, vm?.runtime?.getTargetForStage?.()]) {
        for (const id of Object.keys(target?.variables ?? {})) {
            const v = target.variables[id];
            if (String(v?.type ?? '') === type && v?.name && !seen.has(v.name)) {
                seen.add(v.name);
                out.push({label: String(v.name), value: String(v.name), id});
            }
        }
    }
    return out;
};

const VARIABLE_FIELDS: Record<string, string> = {VARIABLE: '', LIST: 'list', BROADCAST_OPTION: 'broadcast_msg'};

/** 一个（不画图的）积木的字段：标签是字，别的是槽。 */
const readField = (field: Any, Blockly: Any): Part | null => {
    if (Blockly.FieldImage && field instanceof Blockly.FieldImage) {
        return null;
    }
    const name: string | undefined = field.name;
    if (!name) {
        const text = String(field.getText?.() ?? field.getValue?.() ?? '').trim();
        return text ? {lit: text, core: text, soft: false} : null;
    }
    if (name in VARIABLE_FIELDS) {
        const options = variableOptions(VARIABLE_FIELDS[name]);
        return {slot: {kind: 'variable', field: name, options, fallback: options[0]?.value ?? ''}};
    }
    if (typeof field.getOptions === 'function') {
        let options: SlotOption[] = [];
        try {
            options = (field.getOptions() as Array<[Any, string]>)
                .filter(o => typeof o[0] === 'string')
                .map(o => ({label: String(o[0]), value: String(o[1])}));
        } catch {
            options = [];
        }
        return {slot: {kind: 'menu', field: name, options, fallback: String(field.getValue?.() ?? options[0]?.value ?? '')}};
    }
    return {slot: {kind: 'text', field: name, fallback: String(field.getValue?.() ?? '')}};
};

/** 值输入的槽：看积木栏 XML 里给它配的影子块。 */
const readValueInput = (input: Any, xml: Element, ws: Any): Slot => {
    const name: string = input.name;
    const value = [...xml.children].find(el => tagIs(el, 'value') && el.getAttribute('name') === name);
    const shadow = value ? [...value.children].find(el => tagIs(el, 'shadow')) : null;
    const type = shadow?.getAttribute('type') ?? '';
    const fieldEl = shadow ? [...shadow.children].find(el => tagIs(el, 'field')) : null;
    const field = fieldEl?.getAttribute('name') ?? undefined;
    const fallback = fieldEl?.textContent ?? '';
    if (!shadow) {
        // 积木栏 XML 里没配影子：布尔口是条件槽，别的（自制积木的参数）当文字，
        // 插进去的时候自己配一个 text 影子，和 Scratch 存出来的一样。
        const check = input.connection?.check_;
        const boolean = Array.isArray(check) && check.includes('Boolean');
        return boolean
            ? {kind: 'boolean', input: name, fallback: ''}
            : {kind: 'text', input: name, field: 'TEXT', shadow: 'text', fallback: ''};
    }
    if (NUMBER_SHADOWS.has(type)) {
        return {kind: 'number', input: name, field: field ?? 'NUM', shadow: type, fallback};
    }
    if (type === 'text') {
        return {kind: 'text', input: name, field: field ?? 'TEXT', shadow: type, fallback};
    }
    if (type === 'colour_picker') {
        return {kind: 'colour', input: name, field: field ?? 'COLOUR', shadow: type, fallback};
    }
    /*
     * 别的影子多半是菜单：造一块读它的选项，**顺手把那个字段叫什么也记下来**。
     *
     * 积木栏 XML 里这种影子通常不带 <field> 子节点（默认值由影子块自己给），所以
     * 上面那个 fieldEl 是空的。不在这儿把名字取出来，填值时就只能瞎猜成 TEXT，
     * 写进去的 <field name="TEXT"> 谁也不认，菜单永远停在默认项 ——「碰到舞台边缘」
     * 打出来还是「碰到鼠标指针」就是这么来的。
     */
    let options: SlotOption[] = [];
    let menuField: string | undefined;
    try {
        const sb = ws.newBlock(type);
        for (const input of sb.inputList ?? []) {
            for (const f of input.fieldRow ?? []) {
                if (typeof f.getOptions === 'function' && f.name) {
                    menuField = String(f.name);
                    options = (f.getOptions() as Array<[Any, string]>)
                        .filter(o => typeof o[0] === 'string')
                        .map(o => ({label: String(o[0]), value: String(o[1])}));
                }
            }
        }
        sb.dispose(false);
    } catch {
        options = [];
    }
    return {
        kind: options.length ? 'menu' : 'text',
        input: name,
        field: field ?? menuField,
        shadow: type,
        options,
        fallback
    };
};

const shapeOf = (block: Any, statements: number): Shape => {
    if (block.outputConnection) {
        const check = block.outputConnection.check_;
        return Array.isArray(check) && check.includes('Boolean') ? 'boolean' : 'reporter';
    }
    if (!block.previousConnection) {
        return 'hat';
    }
    if (statements > 0) {
        return 'c';
    }
    return block.nextConnection ? 'stack' : 'cap';
};

interface Source {
    el: Element;
    category: string;
    categoryKey: string;
    colour: string;
}

/** 一个 <block> 元素 → 一条清单；读不出字的（比如没带 mutation 的自制积木）不要。 */
const readTemplate = (source: Source, ws: Any, Blockly: Any, seen: Set<string>): Template | null => {
    const {el} = source;
    const opcode = el.getAttribute('type') ?? '';
    const mutation = [...el.children].find(c => tagIs(c, 'mutation'));
    /** 这块积木自己带的字段值（变量名、列表名）。 */
    const fieldValue = (name: string): string =>
        [...el.children].find(c => tagIs(c, 'field') && c.getAttribute('name') === name)?.textContent ?? '';
    // 变量类里每个变量都会来一块 data_variable，光按 opcode 认会互相顶掉。
    const named = Object.keys(VARIABLE_FIELDS).map(fieldValue).filter(Boolean).join(',');
    const key = [opcode, mutation?.getAttribute('proccode') ?? '', named].filter(Boolean).join('|');
    if (!opcode || seen.has(key)) {
        return null;
    }
    seen.add(key);
    let block: Any = null;
    try {
        block = ws.newBlock(opcode);
        // 自制积木的字全在 mutation 里（proccode「跳 %s 下」），不喂进去就是块空积木。
        if (mutation && typeof block.domToMutation === 'function') {
            const quiet = mutation.cloneNode(true) as Element;
            if (quiet.hasAttribute('generateshadows')) {
                // 造影子块要调 initSvg，这个工作区不画图，没那个方法。
                quiet.setAttribute('generateshadows', 'false');
            }
            block.domToMutation(quiet);
        }
    } catch {
        return null;
    }
    const parts: Part[] = [];
    const statements: string[] = [];
    let literalLength = 0;
    let softLength = 0;
    let head = -1;
    try {
        for (const input of block.inputList ?? []) {
            for (const field of input.fieldRow ?? []) {
                const part = readField(field, Blockly);
                if (!part) {
                    continue;
                }
                if ('lit' in part) {
                    for (const piece of literals(part.lit)) {
                        parts.push(piece);
                        if (head >= 0) {
                            continue;
                        }
                        if (piece.soft) {
                            softLength += piece.core.length;
                        } else {
                            literalLength += piece.core.length;
                        }
                    }
                } else {
                    parts.push(part);
                }
            }
            if (input.type === Blockly.INPUT_VALUE && input.name) {
                parts.push({slot: readValueInput(input, el, ws)});
            } else if (input.type === Blockly.NEXT_STATEMENT && input.name) {
                if (head < 0) {
                    head = parts.length;
                }
                statements.push(input.name);
                parts.push({stmt: input.name});
            }
        }
        let named = false;
        if (literalLength === 0) {
            /*
             * 变量和列表那两块积木身上一个字也没有 —— 名字就是它的全部。
             * 把名字当成字：打「原神启动」就能找出那个变量。名字连同 id 本来就写在
             * 克隆的 XML 里，所以这里不用留槽。
             */
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                if (!('slot' in part) || part.slot.kind !== 'variable' || !part.slot.field) {
                    continue;
                }
                const name = fieldValue(part.slot.field);
                if (name) {
                    parts[i] = {lit: name, core: name, soft: false};
                    literalLength += name.length;
                    named = true;
                }
            }
        }
        if (literalLength + softLength === 0) {
            return null;
        }
        return {
            key, opcode, parts, named: named || undefined,
            head: head < 0 ? parts.length : head,
            literalLength: literalLength || softLength,
            softOptional: literalLength > 0,
            shape: shapeOf(block, statements.length),
            statements, xml: el,
            category: source.category, categoryKey: source.categoryKey, colour: source.colour
        };
    } finally {
        try {
            block.dispose(false);
        } catch {
            // 扩展块偶尔在 dispose 里抛，随它。
        }
    }
};

/** 页面上一个正在显示角色的工作区 —— 变量和自制积木得从它身上读。 */
const anyWorkspace = (): Any => {
    const db = blockly()?.Workspace?.WorkspaceDB_ ?? {};
    for (const key of Object.keys(db)) {
        const ws = db[key];
        if (!ws?.isFlyout && ws.rendered && ws.getInjectionDiv?.()?.closest?.('.blocks-host')) {
            return ws;
        }
    }
    return null;
};

/** 变量 / 列表 / 自制积木那几类：现生成的，不在积木栏 XML 里。 */
const dynamicSources = (ws: Any, Blockly: Any): Source[] => {
    const out: Source[] = [];
    if (!ws) {
        return out;
    }
    const add = (elements: Any[], categoryKey: string, colour: string): void => {
        for (const el of elements ?? []) {
            if (tagIs(el, 'block')) {
                out.push({el: el as Element, categoryKey, colour, category: categoryLabel(categoryKey, '')});
            }
        }
    };
    try {
        /*
         * 先把变量灌进这个工作区再问它 —— 一个工作区只认得自己积木用到的变量
         * （见 blocks/variables），刚建的变量还没人用，不同步就一个也读不到。
         * 同步会让积木栏想刷新，刷新就是重开一次 flyout，这儿不需要，压住。
         */
        const holders = [ws, ws.targetWorkspace].filter(Boolean);
        const was = holders.map((w: Any) => w.toolboxRefreshEnabled_);
        holders.forEach((w: Any) => { w.toolboxRefreshEnabled_ = false; });
        try {
            const host = ws.getInjectionDiv?.()?.closest?.('.blocks-host');
            syncVariables(Blockly, ws, host?.dataset?.targetId ?? (engine.vm as Any)?.editingTarget?.id);
        } finally {
            holders.forEach((w: Any, i: number) => { w.toolboxRefreshEnabled_ = was[i]; });
        }
        add(Blockly.DataCategory(ws), 'data', Blockly.Colours?.data?.primary ?? '#FF8C1A');
    } catch {
        // 没有变量、或者积木库版本不同：跳过。
    }
    try {
        add(Blockly.Procedures.flyoutCategory(ws), 'more', Blockly.Colours?.more?.primary ?? '#FF6680');
    } catch {
        // 同上。
    }
    return out;
};

let cached: {key: string; list: Template[]} | null = null;

/** 清单；积木栏、变量、自制积木都没变就是上次那份。 */
export const catalog = (workspace?: Any): Template[] => {
    const Blockly = blockly();
    if (!Blockly?.Workspace) {
        return [];
    }
    let xml = '';
    try {
        xml = buildStockToolboxXml();
    } catch {
        return cached?.list ?? [];
    }
    const ws = workspace ?? anyWorkspace();
    const dynamic = dynamicSources(ws, Blockly);
    const key = xml + dynamic.map(s => s.el.outerHTML ?? '').join('');
    if (cached && cached.key === key) {
        return cached.list;
    }

    const sources: Source[] = [];
    const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    for (const category of [...root.children]) {
        if (category.tagName !== 'category') {
            continue;
        }
        const categoryKey = category.getAttribute('id') ?? '';
        const colour = category.getAttribute('colour') ?? '#4C97FF';
        const label = categoryLabel(categoryKey, String(category.getAttribute('name') ?? ''));
        for (const el of [...category.children]) {
            if (el.tagName === 'block') {
                sources.push({el, category: label, categoryKey, colour});
            }
        }
    }
    sources.push(...dynamic);

    const list: Template[] = [];
    const seen = new Set<string>();
    const shed = new Blockly.Workspace();
    // 全程关事件：这个工作区里造出来的变量积木没有对应的变量，一发事件就会在
    // 序列化那一步抛「variable field with no variable」，连带把整份清单带走。
    Blockly.Events.disable();
    try {
        for (const source of sources) {
            const tpl = readTemplate(source, shed, Blockly, seen);
            if (tpl) {
                list.push(tpl);
            }
        }
    } finally {
        try {
            shed.dispose();
        } catch {
            // 拆不干净就随它去，反正没画到屏幕上。
        }
        Blockly.Events.enable();
    }
    cached = {key, list};
    return list;
};

/** 一块填好了的积木（parse 那边的 Candidate 就是这个形状）。 */
export interface Filled {
    template: Template;
    values: Map<number, string>;
    blocks: Map<number, Filled>;
}

/** 这块积木的字，槽用值或「…」代替 —— 分段条和 tooltip 里用。 */
export const templateText = (tpl: Template, values?: Map<number, string>, blocks?: Map<number, Filled>): string =>
    tpl.parts.map<string>((part, i) => {
        if ('stmt' in part) {
            return '';
        }
        if ('lit' in part) {
            return part.lit;
        }
        const inner = blocks?.get(i);
        if (inner) {
            return templateText(inner.template, inner.values, inner.blocks);
        }
        const v = values?.get(i);
        if (v !== undefined && v !== '') {
            const opt = part.slot.options?.find(o => o.value === v);
            return opt ? opt.label : v;
        }
        if (part.slot.kind === 'boolean') {
            return '◇';
        }
        const opt = part.slot.options?.find(o => o.value === part.slot.fallback);
        return opt ? opt.label : (part.slot.fallback || '…');
    }).filter(Boolean)
        .reduce((line, word) => (!line || PUNCT_ONLY.test(word) ? line + word : `${line} ${word}`), '');
