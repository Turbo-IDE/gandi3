/**
 * 「积木坑」里放的是什么 —— 查找替换整条流水线的契约。
 *
 * 坑（BlockWell）有四条路往里填积木（吸、拖、打字、选片段），但**填进去的只有一种
 * 东西**：一段积木 XML，外加「每个槽现在是什么状态」。匹配（match.ts）、预览、写入
 * （apply.ts）都只读这一个结构，不去管这段 XML 当初是怎么来的。
 *
 * 这个文件里没有 React，也不碰 Blockly：拿 XML 字符串进、拿普通对象出，所以匹配那边
 * 可以在没有工作区的情况下（VM 数据上）跑。
 *
 * ## 槽是怎么寻址的
 *
 * 不用积木的 id：XML 从四条不同的路来，有的带 id、有的不带，Blockly 撞 id 时还会
 * 悄悄换一个。所以用**位置路径**，两边（DOM 里的真积木 / 纯 XML）都走得出同一个串：
 *
 * | 写法 | 意思 |
 * |---|---|
 * | `''` | 这一段的第一块 |
 * | `P/NAME` | 路径 P 那块积木的输入 `NAME` 里接着的那块（值槽、肚子都算） |
 * | `P>` | 路径 P 那块积木下面接着的那块 |
 * | `P#FIELD` | 路径 P 那块积木上名叫 `FIELD` 的字段 —— 这才是一个「槽」 |
 *
 * 例：`移动 (10) 步` 里那个 10 是 `/STEPS#NUM`；第二块 `说 [你好] (2) 秒` 里的 2 是
 * `>/SECS#NUM`。
 *
 * ## 两种槽：字段槽和输入槽
 *
 * 一个 `<value>` 里只有 `<shadow>`（`(10)` 那种能直接打字的圆坑）时，槽是**那个字段**，
 * 地址带 `#`。
 *
 * 里面插着一块**真积木**（`移动 (x坐标) 步` 里的 `x坐标`）时就不一样了：能挑的不是某个
 * 字段，而是「这一格」。所以整格算一个**输入槽**，地址就是那块积木的路径（`/STEPS`，
 * 不带 `#`），里面的字段一概不再单算 —— 用户要的是「这一格插着积木就行」，不是「这一格
 * 里那个下拉得等于某个值」。输入槽被记住时记的是**整棵子树**，不是一个字符串。
 *
 * 输入槽只认 `<value>`，不认 `<statement>`：肚子里装什么不参与匹配（设计文档第 2 节）。
 */

/** 一个槽现在算什么。 */
export type SlotMode =
    /** 就这个值：字段上写着什么，被找的那块就得是什么。字段槽的**默认**（所见即所得）。 */
    | 'exact'
    /** 任意：这个槽什么值都算。 */
    | 'any'
    /**
     * 任意积木：这一格必须也插着一块真积木，内容不限。**输入槽的默认**。
     *
     * 和 `any` 的差别在「必须插着」：`any` 连空着的影子槽也算。
     */
    | 'anyBlock'
    /** 任意①：什么值都算，而且把值记下来，给「换成什么」那边引用。编号在 group。 */
    | 'capture'
    /** 引用①：把「找什么」那边第 group 号记住的值原样填进来。只出现在「换成什么」那侧。 */
    | 'ref'
    /** 留空：这个槽不写，被替换的那块原来是什么就还是什么。只出现在「换成什么」那侧。 */
    | 'blank';

export interface SlotState {
    mode: SlotMode;
    /** `capture` / `ref` 的编号，从 1 起（界面上画成 ①②…）。别的模式没有这一项。 */
    group?: number;
}

/** 坑里的全部内容。`null` 表示坑是空的。 */
export interface BlockWellValue {
    /**
     * 一块或一串积木的 XML，**没有** `<xml>` 外壳，根节点就是 `<block>`。
     * 和 `Blockly.Xml.domToText(Blockly.Xml.blockToDom(block))` 出来的是一样的东西。
     */
    xml: string;
    /**
     * 槽状态表：键是 `slotKey()` 算出来的路径，值是状态。
     * **表里没有的槽 = `{mode: 'exact'}`**，所以「所见即所得」不用写满一整张表。
     */
    slots: Record<string, SlotState>;
}

/** 一个字段槽的地址。 */
export const slotKey = (blockPath: string, fieldName: string): string =>
    `${blockPath}#${fieldName}`;

/**
 * 一个输入槽的地址 —— 就是插在里面那块积木自己的路径。
 *
 * 不带 `#`，所以和字段槽的地址天然分得开。
 */
export const inputSlotKey = (blockPath: string, inputName: string): string =>
    `${blockPath}/${inputName}`;

/** 这个槽现在是什么状态；没记过就是默认的「就这个值」。只对字段槽成立。 */
export const slotStateOf = (value: BlockWellValue | null, key: string): SlotState =>
    value?.slots[key] ?? {mode: 'exact'};

/** 一个槽是什么槽。 */
export type SlotKind = 'field' | 'input';

/** 这个坑是哪一侧的 —— 决定没点过的槽算什么。 */
export type SlotSide = 'find' | 'replace' | 'plain';

/**
 * 没被点过的槽算什么。
 *
 * 字段槽一律「所见即所得」。输入槽（这一格插着一块真积木）两侧不一样：
 *
 *  - **找什么**那侧是「任意积木」—— 用户吸 `移动 (x坐标) 步` 进来多半是想找
 *    「移动 (随便什么报告块) 步」，死盯着 `x坐标` 那一块几乎没有用（设计文档第 2 节）。
 *  - **换成**那侧是「就这一块」—— 那边画的是要造出来的东西，画着什么就造什么。
 * @param kind 槽的种类。
 * @param side 哪一侧的坑。
 * @return 默认状态。
 */
export const defaultMode = (kind: SlotKind, side: SlotSide = 'find'): SlotMode =>
    (kind === 'input' && side !== 'replace' ? 'anyBlock' : 'exact');

/** 一个槽在 XML 里的样子。 */
export interface XmlSlot {
    kind: SlotKind;
    /** 拥有这个槽的积木的路径（输入槽记的是**外面**那块的路径）。 */
    blockPath: string;
    /** 字段槽是字段名（`NUM`、`TEXT`、`VARIABLE`）；输入槽是输入名（`STEPS`、`X`）。 */
    fieldName: string;
    /** `slotKey` / `inputSlotKey` 算出来的地址，省得调用方再拼一次。 */
    key: string;
    /** 字段槽：现在写着的值。输入槽：插在里面那块积木的 opcode。 */
    text: string;
    /** 拥有它的是不是一个影子块（`(10)` 这种圆槽），下拉和变量名是直接长在积木上的。 */
    shadow: boolean;
}

/** 这个槽现在是什么状态；没记过就是它这一类的默认。 */
export const stateOfSlot = (
    value: BlockWellValue | null, slot: Pick<XmlSlot, 'key' | 'kind'>, side: SlotSide = 'find'
): SlotState => value?.slots[slot.key] ?? {mode: defaultMode(slot.kind, side)};

/**
 * 一段积木 XML → DOM。
 *
 * 四条路给过来的形状不一样：吸和拖来的是一个光秃秃的 `<block>`，片段存的是**好几段并排**
 * 的兄弟节点（外面没壳，单独拿去 DOMParser 会直接报错）。所以缺壳就补一个 `<xml>` 再解析，
 * 然后取第一段 —— 坑里放的是一块（或者一串），不是好几摞。
 */
export const parseWellXml = (xml: string): Element | null => {
    const text = xml.trim();
    if (!text) {
        return null;
    }
    const src = (/^<xml[\s>]/i).test(text) ? text : `<xml>${text}</xml>`;
    try {
        const doc = new DOMParser().parseFromString(src, 'text/xml');
        if (doc.getElementsByTagName('parsererror').length) {
            return null;
        }
        return doc.documentElement.firstElementChild;
    } catch {
        return null;
    }
};

const parseDom = parseWellXml;

/** 一段 XML 解析成 DOM；坏的、空的都给 null。 */
export const wellDom = (value: BlockWellValue | null): Element | null =>
    (value ? parseDom(value.xml) : null);

const kids = (el: Element, tag: string): Element[] =>
    [...el.children].filter(c => c.tagName.toLowerCase() === tag);

/**
 * 这段 XML 里有哪些槽，按路径顺序列出来。
 *
 * 匹配那边照着这张表去比对候选积木；界面这边拿它算「一共有几个槽」和「有没有人在用
 * 第 2 号编号」。走法和坑画积木时的走法是同一套（见文件头的路径表），所以两边算出来的
 * key 一定对得上。
 */
export const listXmlSlots = (xml: string): XmlSlot[] => {
    const root = parseDom(xml);
    const out: XmlSlot[] = [];
    if (!root) {
        return out;
    }
    const walk = (el: Element, path: string): void => {
        const shadow = el.tagName.toLowerCase() === 'shadow';
        for (const field of kids(el, 'field')) {
            const name = field.getAttribute('name');
            if (name) {
                out.push({
                    kind: 'field',
                    blockPath: path,
                    fieldName: name,
                    key: slotKey(path, name),
                    text: field.textContent ?? '',
                    shadow
                });
            }
        }
        for (const input of [...el.children]) {
            const tag = input.tagName.toLowerCase();
            if (tag !== 'value' && tag !== 'statement') {
                continue;
            }
            const name = input.getAttribute('name');
            if (!name) {
                continue;
            }
            // 影子被真积木盖住时以真积木为准 —— 画出来的是它。
            const real = kids(input, 'block')[0];
            if (real && tag === 'value') {
                /*
                 * 这一格插着一块真积木：整格算一个槽，不再往里认字段。
                 *
                 * 能挑的是「这一格」本身（插着积木就行 / 记住整棵子树），而不是子树里
                 * 某个下拉等于什么 —— 后者既不是用户的意思，写出来的条件也没人看得懂。
                 */
                out.push({
                    kind: 'input',
                    blockPath: path,
                    fieldName: name,
                    key: inputSlotKey(path, name),
                    text: real.getAttribute('type') ?? '',
                    shadow: false
                });
                continue;
            }
            const inner = real ?? kids(input, 'shadow')[0];
            if (inner) {
                walk(inner, `${path}/${name}`);
            }
        }
        const next = kids(el, 'next')[0];
        const after = next && (kids(next, 'block')[0] ?? kids(next, 'shadow')[0]);
        if (after) {
            walk(after, `${path}>`);
        }
    };
    walk(root, '');
    return out;
};

/** 「找什么」那侧记住了哪几个编号，从小到大。「换成什么」那侧能引用的就是这些。 */
export const captureGroups = (value: BlockWellValue | null): number[] => {
    const seen = new Set<number>();
    for (const state of Object.values(value?.slots ?? {})) {
        if (state.mode === 'capture' && state.group) {
            seen.add(state.group);
        }
    }
    return [...seen].sort((a, b) => a - b);
};

/** 下一个没人用的编号。 */
export const nextGroup = (value: BlockWellValue | null): number => {
    const used = new Set(captureGroups(value));
    let n = 1;
    while (used.has(n)) {
        n += 1;
    }
    return n;
};

/** 编号画成 ①②…；超过 ⑳ 就写成 (21)，反正没人会捕获那么多。 */
export const groupMark = (n: number): string =>
    (n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : `(${n})`);

/**
 * 改一个槽的状态；给 `undefined` 就是恢复默认。
 * @param value 坑里现在放着什么。
 * @param key 槽的地址。
 * @param state 新状态。
 * @param fallback 这个槽的默认状态 —— 等于默认就从表里删掉（表里没有 = 默认）。字段槽
 *     是 'exact'，输入槽要传 'anyBlock'，不然「点回默认」会被记成一条 exact。
 * @return 新的坑内容。
 */
export const withSlot = (
    value: BlockWellValue, key: string, state: SlotState | undefined, fallback: SlotMode = 'exact'
): BlockWellValue => {
    const slots = {...value.slots};
    if (!state || state.mode === fallback) {
        delete slots[key];
    } else {
        slots[key] = state;
    }
    return {xml: value.xml, slots};
};

/** 「全设为任意」：每个槽都放开，原来记的编号一并丢掉。 */
export const allAny = (value: BlockWellValue): BlockWellValue => {
    const slots: Record<string, SlotState> = {};
    for (const slot of listXmlSlots(value.xml)) {
        // 输入槽放开就是「插着积木就行」—— 它本来就是这个默认，写进表里也一样。
        slots[slot.key] = {mode: slot.kind === 'input' ? 'anyBlock' : 'any'};
    }
    return {xml: value.xml, slots};
};

/**
 * 只留最外面那一块 —— 下半截、肚子、注释都摘掉。
 *
 * 积木替换比的是**这一块**：opcode 加坑里画出来的那些槽。下半截接了什么、肚子里有什么
 * 一律不参与（设计文档第 2 节），所以干脆在进坑的时候就摘掉，让用户看见的就是要比的。
 * 摘掉的那些在替换时会从**被换掉的那块**身上原样接回去，见 `blockBuild.ts`。
 *
 * VM 导出来的 XML 把肚子也写成 `<value name="SUBSTACK">`，Blockly 导出来的是
 * `<statement>`，两种都要认。
 * @param xml 一段积木 XML。
 * @return 只剩一块的 XML；解析不动就原样退回去。
 */
export const trimToSingle = (xml: string): string => {
    const root = parseWellXml(xml);
    if (!root) {
        return xml;
    }
    for (const el of [...root.querySelectorAll('next'), ...root.querySelectorAll('statement')]) {
        el.remove();
    }
    for (const el of [...root.querySelectorAll('value')]) {
        if ((el.getAttribute('name') ?? '').startsWith('SUBSTACK')) {
            el.remove();
        }
    }
    for (const el of [...root.querySelectorAll('comment')]) {
        el.remove();
    }
    return new XMLSerializer().serializeToString(root).replace(/ xmlns="[^"]*"/g, '');
};

/** 一段新 XML 进坑：槽状态全部重来（旧路径多半对不上新积木）。 */
export const wellOf = (xml: string): BlockWellValue | null => {
    const dom = parseDom(xml);
    if (!dom) {
        return null;
    }
    /*
     * 积木和影子的 id 摘掉：从工作区吸来的那份带着的是**工作区里那一块**的 id，坑里
     * 这一份不是它，留着既误导人，重新画时还会撞。字段上的 id 要留 —— 那个指的是哪一个
     * 变量、哪一条广播，丢了积木就认不出自己引用的是谁（quickadd 的 build.ts 同理）。
     */
    dom.removeAttribute('id');
    for (const inner of [...dom.querySelectorAll('block[id], shadow[id]')]) {
        inner.removeAttribute('id');
    }
    /*
     * 顺手把命名空间摘掉。积木库有些地方是用 `document.createElement` 造的 XML（拖动
     * 事件带的那份就是），序列化出来会挂一个 `xmlns="http://www.w3.org/1999/xhtml"`。
     * 留着不影响解析，但四条路进来的 XML 会长得不一样，下游一比较字符串就对不上。
     */
    const text = new XMLSerializer().serializeToString(dom).replace(/ xmlns="[^"]*"/g, '');
    return {xml: text, slots: {}};
};
