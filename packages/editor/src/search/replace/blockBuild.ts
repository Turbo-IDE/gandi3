import type {BlockMeta} from './blockMeta';
import {
    inputSlotKey, parseWellXml, slotKey, stateOfSlot,
    type BlockWellValue, type SlotState
} from './wellValue';
import {t} from '@/i18n';

/**
 * 「换成」那块积木怎么造出来，以及这一换会丢掉什么。
 *
 * 造出来的只有**这一块** —— 下半截和肚子是从被换掉的那块身上接回去的，那一步在
 * `blockApply.ts` 里（它拿着整段脚本的 XML，接回去只是挪几个节点）。这里交出来的
 * 东西两处都用：预览里画的「改完」和真写下去的那一块是同一份 XML，不会一个样子。
 *
 * 丢东西的账也记在这儿：新积木的槽比旧的少、肚子少一个、终止块接不了下半截 ——
 * 逐条写明「会丢掉：…」，让人看见再决定（设计文档第 5 节）。丢掉的那些**不往别处
 * 挪**：片段那边试过把多出来的段落在旁边，用户根本找不到它们。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 「任意①」记住的东西。 */
export type Capture =
    /** 一个字段上的值（`10`、`你好`）。 */
    | {kind: 'value'; value: string}
    /** 一整棵子树（那一格里插着的报告块，连它自己的槽一起）。 */
    | {kind: 'block'; xml: string; opcode: string};

const kids = (el: Element, tag: string): Element[] =>
    [...el.children].filter(c => c.tagName.toLowerCase() === tag);

const serialize = (el: Element): string =>
    new XMLSerializer().serializeToString(el).replace(/ xmlns="[^"]*"/g, '');

/** 一棵子树上的 id 全摘掉：造出来的是新的一份，id 由 VM 现发。 */
const stripIds = (root: Element): void => {
    root.removeAttribute('id');
    for (const el of [...root.querySelectorAll('block[id], shadow[id]')]) {
        el.removeAttribute('id');
    }
};

/**
 * 两段 XML 算不算同一棵子树。
 *
 * 比的是形状和值，不是字符串：id 每次都不一样，x / y 只有顶层有意义。
 * @param xml 一段积木 XML。
 * @return 用来比较的那一份。
 */
export const normalizeXml = (xml: string): string => {
    const root = parseWellXml(xml);
    if (!root) {
        return xml.trim();
    }
    stripIds(root);
    for (const el of [root, ...root.querySelectorAll('block, shadow')]) {
        el.removeAttribute('x');
        el.removeAttribute('y');
    }
    return serialize(root).replace(/>\s+</g, '><').trim();
};

/* --- 造「换成」那一块 ------------------------------------------------------ */

/** 一次造块的结果。 */
export interface BuiltBlock {
    /** 造出来那块积木的 XML（没有下半截、没有肚子）。 */
    xml: string;
    /**
     * 造的时候没能照办的事，逐条写给用户看。
     *
     * 例如「①记住的是一整块积木，放不进这个下拉」——  不让它悄悄变成填一个字符串。
     */
    notes: string[];
}

/** 一个字符串该用哪种影子装起来。 */
const shadowFor = (doc: Document, value: string): Element => {
    const numeric = value.trim() !== '' && !Number.isNaN(Number(value));
    const shadow = doc.createElement('shadow');
    shadow.setAttribute('type', numeric ? 'math_number' : 'text');
    const field = doc.createElement('field');
    field.setAttribute('name', numeric ? 'NUM' : 'TEXT');
    field.textContent = value;
    shadow.appendChild(field);
    return shadow;
};

/**
 * 按「换成」那个坑造一块积木出来。
 * @param plan 「换成」坑里的内容。
 * @param captures 「找什么」那侧记住的东西，按编号。
 * @return 造出来的 XML 和没能照办的事；坑是空的或者 XML 坏了就是 null。
 */
export const buildNewBlock = (
    plan: BlockWellValue | null, captures: Record<number, Capture>
): BuiltBlock | null => {
    const root = plan ? parseWellXml(plan.xml) : null;
    if (!plan || !root) {
        return null;
    }
    const doc = root.ownerDocument;
    const notes: string[] = [];
    const state = (key: string, kind: 'field' | 'input'): SlotState =>
        stateOfSlot(plan, {key, kind}, 'replace');

    /** 一个 `<value>` 整个拿掉 —— 「留空」就是让积木用自带的默认影子。 */
    const blank = (holder: Element): void => holder.remove();

    /** 把记住的那棵子树塞进这一格，盖住原来的影子。 */
    const putBlock = (holder: Element, cap: Capture & {kind: 'block'}): void => {
        const sub = parseWellXml(cap.xml);
        if (!sub) {
            notes.push(t('无法读取已记录的积木，此槽保持原样'));
            return;
        }
        stripIds(sub);
        for (const old of kids(holder, 'block')) {
            old.remove();
        }
        holder.appendChild(doc.importNode(sub, true));
    };

    for (const holder of [...root.children]) {
        const tag = holder.tagName.toLowerCase();
        if (tag !== 'value') {
            continue;
        }
        const name = holder.getAttribute('name');
        if (!name) {
            continue;
        }
        const real = kids(holder, 'block')[0];
        const shadow = kids(holder, 'shadow')[0];
        if (real) {
            // 这一格画着一块真积木：整格是一个槽。
            const st = state(inputSlotKey('', name), 'input');
            if (st.mode === 'blank') {
                blank(holder);
            } else if (st.mode === 'ref') {
                const cap = captures[st.group ?? 0];
                if (!cap) {
                    notes.push(t('没有第 {group} 个已记录项，此槽保持原样', {group: st.group}));
                } else if (cap.kind === 'block') {
                    putBlock(holder, cap);
                } else {
                    // 记住的是个值：这一格改放一颗装着那个值的影子。
                    holder.replaceChildren(shadowFor(doc, cap.value));
                }
            }
            continue;
        }
        if (!shadow) {
            continue;
        }
        // 这一格是个能打字的影子：槽是它上面的字段。
        let dropped = false;
        for (const field of kids(shadow, 'field')) {
            const fieldName = field.getAttribute('name');
            if (!fieldName || dropped) {
                continue;
            }
            const st = state(slotKey(`/${name}`, fieldName), 'field');
            if (st.mode === 'blank') {
                blank(holder);
                dropped = true;
            } else if (st.mode === 'ref') {
                const cap = captures[st.group ?? 0];
                if (!cap) {
                    notes.push(t('没有第 {group} 个已记录项，此槽保持原样', {group: st.group}));
                } else if (cap.kind === 'block') {
                    // 记住的是整棵子树：盖在影子上面，和工作区里插一块报告块是一回事。
                    putBlock(holder, cap);
                } else {
                    field.textContent = cap.value;
                    // 值换了，指向原来那个变量 / 广播的 id 就不对了。
                    field.removeAttribute('id');
                    field.removeAttribute('variabletype');
                }
            }
        }
    }

    // 直接长在积木上的字段（下拉、变量名）。
    for (const field of kids(root, 'field')) {
        const fieldName = field.getAttribute('name');
        if (!fieldName) {
            continue;
        }
        const st = state(slotKey('', fieldName), 'field');
        if (st.mode === 'ref') {
            const cap = captures[st.group ?? 0];
            if (!cap) {
                notes.push(t('没有第 {group} 个已记录项，此槽保持原样', {group: st.group}));
            } else if (cap.kind === 'block') {
                notes.push(t('第 {group} 个已记录项为完整积木，无法放入此下拉菜单，保持原样', {group: st.group}));
            } else {
                field.textContent = cap.value;
                field.removeAttribute('id');
                field.removeAttribute('variabletype');
            }
        } else if (st.mode === 'blank') {
            field.textContent = '';
        }
    }

    stripIds(root);
    root.removeAttribute('x');
    root.removeAttribute('y');
    return {xml: serialize(root), notes};
};

/* --- 这一换会丢掉什么 ------------------------------------------------------ */

/** 一块积木连着它下半截、肚子里的一共有多少块（不算影子）。 */
const countBlocks = (blocks: Record<string, Any>, id: string | null | undefined): number => {
    let n = 0;
    let cursor = id;
    let guard = 0;
    while (cursor && guard < 100000) {
        const block = blocks[cursor];
        if (!block) {
            break;
        }
        guard += 1;
        if (!block.shadow) {
            n += 1;
        }
        for (const input of Object.keys(block.inputs ?? {})) {
            const inner = block.inputs[input]?.block;
            if (inner && inner !== block.inputs[input]?.shadow) {
                n += countBlocks(blocks, inner);
            }
        }
        cursor = block.next;
    }
    return n;
};

/** 一格里装着什么，写成人话；写不出来就是空串。 */
const shadowText = (blocks: Record<string, Any>, id: string | null | undefined): string => {
    const block = id ? blocks[id] : null;
    if (!block || !block.shadow) {
        return '';
    }
    for (const name of Object.keys(block.fields ?? {})) {
        const value = String(block.fields[name]?.value ?? '');
        if (value !== '') {
            return value;
        }
    }
    return '';
};

/** 算一次「会丢掉什么」要知道的事。 */
export interface LossInput {
    blocks: Record<string, Any>;
    /** 被换掉的那块（VM 里的）。 */
    block: Any;
    oldMeta: BlockMeta | null;
    newMeta: BlockMeta | null;
    /** 哪几格的内容被「引用①」接过去了 —— 这些不算丢。 */
    carried: Set<string>;
}

/**
 * 这一换会丢掉什么，逐条写明。
 *
 * 只说**真的没处去**的东西：插在槽里的积木、肚子里的那一串、接不上的下半截，以及
 * 新积木确实比旧的少了格子时那几格里填着的值。新旧格子一样多时不提「值变了」——
 * 那不是丢，那就是这次替换本身。
 * @param arg 旧积木、两边的形状、哪些格子被接过去了。
 * @return 每条一句话；空数组表示什么都不丢。
 */
export const lossesOf = (arg: LossInput): string[] => {
    const {blocks, block, oldMeta, newMeta, carried} = arg;
    const out: string[] = [];
    const inputs: Record<string, Any> = block?.inputs ?? {};
    const statements = new Set(oldMeta?.statementInputs ?? []);
    const newValueInputs = new Set(newMeta?.valueInputs ?? []);
    const newStatements = new Set(newMeta?.statementInputs ?? []);
    const fewer = Boolean(oldMeta && newMeta) &&
        (newMeta as BlockMeta).valueInputs.length < (oldMeta as BlockMeta).valueInputs.length;

    let lostBlocks = 0;
    const lostValues: string[] = [];
    for (const name of Object.keys(inputs)) {
        if (carried.has(name)) {
            continue;
        }
        const slot = inputs[name];
        const occupant = slot?.block;
        if (statements.has(name)) {
            // 肚子：新积木也有同名的那一格时原样接回去，没有才是丢。
            if (!newStatements.has(name)) {
                const n = countBlocks(blocks, occupant);
                if (n > 0) {
                    out.push(t('内部的 {n} 块积木', {n}));
                }
            }
            continue;
        }
        if (occupant && blocks[occupant] && !blocks[occupant].shadow) {
            lostBlocks += countBlocks(blocks, occupant);
            continue;
        }
        if (fewer && !newValueInputs.has(name)) {
            const text = shadowText(blocks, occupant);
            if (text !== '') {
                lostValues.push(`(${text})`);
            }
        }
    }
    if (lostBlocks > 0) {
        out.push(t('插入槽中的 {lostBlocks} 块积木', {lostBlocks}));
    }
    if (lostValues.length) {
        out.push(t('已填写的值 {p}', {p: lostValues.join(' ')}));
    }
    if (block?.next && newMeta && !newMeta.hasNext) {
        out.push(t('下方连接的 {p} 块积木（新积木下方无法连接）', {p: countBlocks(blocks, block.next)}));
    }
    return out;
};
