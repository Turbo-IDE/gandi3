/**
 * 把坑里的那段 XML 画成**真积木**，并量出每个槽画在哪儿。
 *
 * 画的这一半照抄现成的（`blocks/blockThumbs.ts`）：积木在一个共享的离屏工作区里造出来，
 * 界面上放一个 `<svg><use href="#id">` 引过去。**不能把那团 SVG 搬走** —— 积木库顺着
 * 父节点往上找画布算位置，搬出去就抛 `getAttribute is not a function`。这条是踩过坑的。
 *
 * 量位置这一半是坑独有的：槽要能点（点一下换一种状态），而 `<use>` 引过来的内容在 DOM
 * 上是一团，点不到里面某一个字段。所以画完之后把每个槽在积木里的矩形量出来，界面照着
 * 在上面盖一层透明的小方块当点击区 —— 顺带也是那圈虚线描边画的地方。
 *
 * 状态怎么显示：不另画图标，而是**在画之前把字段上的字换掉**（`10` → `任意①`），让积木
 * 库自己去排版。下拉字段给一个清单里没有的值也认（FieldDropdown.setValue 找不到就直接
 * 拿它当显示文字），所以数字、文字、下拉一套办法通吃，不用分三种画法。
 */
import {drawBlock} from '@/blocks/blockThumbs';
import {blocklyColours} from '@/blocks/colours';
import {
    groupMark, inputSlotKey, listXmlSlots, parseWellXml, slotKey,
    type BlockWellValue, type SlotKind, type SlotState
} from './wellValue';
import {t} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as Any).Blockly;

/** 一个槽画在积木里的位置（和 viewBox 同一套坐标）。 */
export interface SlotRect {
    key: string;
    kind: SlotKind;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface WellDrawing {
    /** 离屏那块积木的 id，界面用 `<use href="#id">` 引它。 */
    id: string;
    /** viewBox：积木的包围盒。 */
    x: number;
    y: number;
    width: number;
    height: number;
    slots: SlotRect[];
    /** 收摊：把离屏工作区里那块积木拆掉。 */
    dispose: () => void;
}

/** 一个槽在坑里画成什么字。'exact' 不改，原样画。 */
const displayText = (state: SlotState): string | null => {
    switch (state.mode) {
        case 'any':
            return t('任意');
        case 'capture':
            return t('任意{p}', {p: groupMark(state.group ?? 1)});
        case 'ref':
            return groupMark(state.group ?? 1);
        case 'blank':
            return '';
        default:
            return null;
    }
};

const kids = (el: Element, tag: string): Element[] =>
    [...el.children].filter(c => c.tagName.toLowerCase() === tag);

/**
 * 一份改好字的 XML 副本。
 *
 * 走法和 `listXmlSlots` 一字不差（同一套路径），不然算出来的 key 对不上状态表。
 */
const displayDom = (xml: string, slots: Record<string, SlotState>): Element | null => {
    const root = parseWellXml(xml);
    if (!root) {
        return null;
    }
    const walk = (el: Element, path: string): void => {
        for (const field of kids(el, 'field')) {
            const name = field.getAttribute('name');
            const state = name ? slots[slotKey(path, name)] : undefined;
            const text = state ? displayText(state) : null;
            if (text !== null) {
                field.textContent = text;
                /*
                 * 变量和广播字段上的 id 指的是「哪一个变量」，字换了 id 还指着原来那个，
                 * 积木库会拿 id 把字再改回去。摘掉它，让它老老实实画我们写的字。
                 */
                field.removeAttribute('id');
                field.removeAttribute('variabletype');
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
            const real = kids(input, 'block')[0];
            // 插着真积木的那一格是**一个**槽，子树里的字段不单算，所以也不往里换字。
            if (real && tag === 'value') {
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
    return root;
};

/** 一个元素在根积木坐标系里的矩形。 */
const rectIn = (root: SVGGraphicsElement, el: SVGGraphicsElement): SlotRect | null => {
    try {
        const base = root.getScreenCTM();
        const own = el.getScreenCTM();
        if (!base || !own) {
            return null;
        }
        const m = base.inverse().multiply(own);
        const bb = el.getBBox();
        const a = new DOMPoint(bb.x, bb.y).matrixTransform(m);
        const b = new DOMPoint(bb.x + bb.width, bb.y + bb.height).matrixTransform(m);
        return {
            key: '',
            kind: 'field',
            x: Math.min(a.x, b.x),
            y: Math.min(a.y, b.y),
            width: Math.abs(b.x - a.x),
            height: Math.abs(b.y - a.y)
        };
    } catch {
        return null;
    }
};

/**
 * 画好的积木上，每个槽在哪儿。
 *
 * 字段长在影子块上（`(10)` 那种圆槽）时量整块影子 —— 点击区就是那颗圆角矩形，和用户
 * 眼里的「那个槽」重合；直接长在积木上的下拉、变量名只量字段本身。
 *
 * 输入槽（这一格插着一块真积木）量的是**整块子树**，量到就停 —— 用户点的是「这一格」，
 * 子树里那些字段不是各自独立的槽（见 `wellValue` 文件头）。
 * @param root 画出来的那块积木。
 * @param node 它的 SVG 节点，量出来的坐标以它为基准。
 * @param inputPaths 哪些路径是输入槽，由 `listXmlSlots` 算出来。
 * @return 每个槽一条。
 */
const measureSlots = (root: Any, node: SVGGraphicsElement, inputPaths: Set<string>): SlotRect[] => {
    const out: SlotRect[] = [];
    const walk = (block: Any, path: string): void => {
        for (const input of block.inputList ?? []) {
            for (const field of input.fieldRow ?? []) {
                // 没名字的字段（积木上的字、图标、展开用的 +）不是槽。
                if (!field?.EDITABLE || !field.name) {
                    continue;
                }
                const owner: SVGGraphicsElement | null =
                    (block.isShadow?.() ? block.getSvgRoot?.() : field.getSvgRoot?.()) ?? null;
                const rect = owner && rectIn(node, owner);
                if (rect) {
                    out.push({...rect, key: slotKey(path, field.name)});
                }
            }
            const name = input.name;
            const inner = input.connection?.targetBlock?.();
            if (!name || !inner) {
                continue;
            }
            const here = inputSlotKey(path, name);
            if (inputPaths.has(here)) {
                const own: SVGGraphicsElement | null = inner.getSvgRoot?.() ?? null;
                const rect = own && rectIn(node, own);
                if (rect) {
                    out.push({...rect, key: here, kind: 'input'});
                }
                continue;
            }
            walk(inner, here);
        }
        const after = block.getNextBlock?.();
        if (after) {
            walk(after, `${path}>`);
        }
    };
    walk(root, '');
    return out;
};

/**
 * 把积木上的字要回来。
 *
 * 积木库为了性能会把字改画到一块 canvas 上，同时给 SVG 里的 `<text>` 加一个内联的
 * `display: none`（core/text_layer.js 的 claim_）。缩略图是拿 `<use>` 引过去的，canvas
 * 不在里面 —— 字就这么没了：一块 `向右旋转 (15) 度` 画出来只剩一个箭头和一个空圆圈。
 *
 * `blockThumbs` 建离屏工作区时已经把它的文字层摘掉了，但摘之前那一层**已经排了一次
 * 下一帧要画**，而工作区和这一帧里画的第一块积木是同一次同步调用造出来的：那一帧一到，
 * 它照样把这块积木的字收走了。所以只有**离屏工作区建起来之后画的头一块**会掉字 ——
 * 「时灵时不灵」就是这么来的。
 *
 * 接下来两帧把 `display` 抢回来就够了：那之后离屏工作区身上已经没有文字层，没人再来收。
 */
const unhideText = (node: SVGGElement): (() => void) => {
    let left = 2;
    let frame = 0;
    const pass = (): void => {
        for (const el of [...node.querySelectorAll('text')]) {
            if (el.style.display === 'none') {
                el.style.display = '';
                (el as Any).blocklyOnTextLayer_ = false;
            }
        }
        left -= 1;
        if (left > 0) {
            frame = window.requestAnimationFrame(pass);
        }
    };
    frame = window.requestAnimationFrame(pass);
    return () => window.cancelAnimationFrame(frame);
};

let seq = 0;

/**
 * 画一次。画不出来（XML 坏了、用到的扩展没装、积木库还没加载）给 null。
 *
 * 调用方拿到之后必须在换内容或者卸载时调 `dispose`，不然那块积木一直留在共享的离屏
 * 工作区里。
 */
export const drawWell = (value: BlockWellValue | null): WellDrawing | null => {
    const Blockly = blockly();
    if (!Blockly || !value) {
        return null;
    }
    const dom = displayDom(value.xml, value.slots);
    if (!dom) {
        return null;
    }
    const thumb = drawBlock(Blockly, blocklyColours(), dom);
    if (!thumb) {
        return null;
    }
    const id = `bw-thumb-${++seq}`;
    thumb.node.setAttribute('id', id);
    let slots: SlotRect[] = [];
    try {
        const inputPaths = new Set(
            listXmlSlots(value.xml).filter(s => s.kind === 'input').map(s => s.key)
        );
        slots = measureSlots(thumb.block, thumb.node, inputPaths);
    } catch {
        // 量不出来就先不给点击区，积木本身还是画得出来的。
        slots = [];
    }
    const stopUnhide = unhideText(thumb.node);
    return {
        id,
        x: thumb.x,
        y: thumb.y,
        width: thumb.width,
        height: thumb.height,
        slots,
        dispose: () => {
            stopUnhide();
            thumb.dispose();
        }
    };
};
