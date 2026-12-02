import {targetById} from '@/vm/engine';

/**
 * 搜索结果的「所在脚本」预览要画的那一段积木。
 *
 * 脚本不大就整段画（从帽子到底）；大了只画命中那一块所在的那一串里，它前后的几块 ——
 * 画几千块积木的预览既慢又看不清，要的只是「它在哪儿、前后是什么」。命中的那一块换成
 * 一个认得出的 id，画好之后靠它找回来描边、滚到眼前。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 整段脚本不超过这么多块就整段画。 */
const WHOLE_MAX = 120;
/** 大脚本：命中那一块前面留几块、后面留几块（同一串里）。 */
const BEFORE = 4;
const AFTER = 6;

export interface PreviewPlan {
    xml: Element;
    /** 命中那一块在 XML 里的 id；它是这一段的第一块时 drawBlock 会抹掉 id，见 hitIsRoot。 */
    hitId: string;
    hitIsRoot: boolean;
    /** 整段脚本有多少块（不算影子块）。 */
    total: number;
    /** 只画了一截：上面 / 下面还有。 */
    cutTop: boolean;
    cutBottom: boolean;
}

let seq = 0;

/** 数一棵子树里的积木（沿 next 走循环，不递归：几千块一串会爆栈）。数到 cap 就停。 */
const countFrom = (blocks: Record<string, Any>, id: string, cap: number): number => {
    let n = 0;
    const stack = [id];
    while (stack.length && n <= cap) {
        const block = blocks[stack.pop() as string];
        if (!block) {
            continue;
        }
        if (!block.shadow) {
            n += 1;
        }
        if (block.next) {
            stack.push(block.next);
        }
        for (const name in block.inputs) {
            const input = block.inputs[name];
            if (input?.block) {
                stack.push(input.block);
            }
        }
    }
    return n;
};

/**
 * 命中那一块挂在哪一串上：参数槽里的报告块往上找到它所在的那块语句积木。
 * C 口（SUBSTACK…）里的是语句，不再往上。
 */
const lineBlockOf = (blocks: Record<string, Any>, id: string): string => {
    let cur = blocks[id];
    while (cur?.parent) {
        const parent = blocks[cur.parent];
        if (!parent || parent.next === cur.id) {
            break;
        }
        const slot = Object.keys(parent.inputs ?? {}).find(name => parent.inputs[name]?.block === cur.id);
        if (!slot || /^SUBSTACK/.test(slot)) {
            break;
        }
        cur = parent;
    }
    return cur?.id ?? id;
};

const parse = (xml: string): Element | null => {
    const doc = new DOMParser().parseFromString(
        `<xml xmlns="http://www.w3.org/1999/xhtml">${xml}</xml>`, 'text/xml');
    const root = doc.documentElement?.firstElementChild;
    if (!root || root.tagName === 'parsererror' || doc.querySelector('parsererror')) {
        return null;
    }
    return root;
};

export const previewPlanFor = (targetId: string, blockId: string): PreviewPlan | null => {
    const target = targetById(targetId) as Any;
    const container = target?.blocks;
    // 带上注释表只是为了让 VM 别为每条注释报一句警告，注释本身随后就删掉。
    const comments = target?.comments;
    const blocks: Record<string, Any> | undefined = container?._blocks;
    if (!container || !blocks || !blocks[blockId]) {
        return null;
    }
    const top = container.getTopLevelScript?.(blockId) ?? blockId;
    const total = countFrom(blocks, top, 100000);
    let xml = '';
    let cutTop = false;
    let cutBottom = false;
    try {
        if (total <= WHOLE_MAX) {
            xml = String(container.blockToXML(top, comments) ?? '');
        } else {
            // 同一串里往前退几块（只认 next 的接法，进了 C 口的上一层就是别的串了）。
            let start = lineBlockOf(blocks, blockId);
            for (let i = 0; i < BEFORE; i++) {
                const parent = blocks[blocks[start]?.parent];
                if (!parent || parent.next !== start) {
                    break;
                }
                start = parent.id;
            }
            cutTop = start !== top;
            // 从 start 起沿 next 拼 BEFORE + 1 + AFTER 块，每块的参数和 C 口照常整个带上。
            const keep = BEFORE + 1 + AFTER;
            let open = '';
            let close = '';
            let id: string | null = start;
            for (let n = 0; id && n < keep; n++) {
                const block: Any = blocks[id];
                if (!block) {
                    break;
                }
                const tag = block.shadow ? 'shadow' : 'block';
                open += container.blockOpenToXML(block, comments, blocks);
                if (block.next && n + 1 < keep) {
                    open += '<next>';
                    close = `</next></${tag}>${close}`;
                } else {
                    close = `</${tag}>${close}`;
                    cutBottom = Boolean(block.next);
                }
                id = block.next;
            }
            xml = open + close;
        }
    } catch {
        return null;
    }
    const root = xml ? parse(xml) : null;
    if (!root) {
        return null;
    }
    root.querySelectorAll('comment').forEach(el => el.remove());
    const hitId = `gs-pv-${++seq}`;
    let hitIsRoot = false;
    // 只换积木 / 影子块上的 id；<field> 上的 id 是变量 id，不能动。
    for (const el of [root, ...root.querySelectorAll('block, shadow')]) {
        if (el.getAttribute('id') === blockId) {
            el.setAttribute('id', hitId);
            hitIsRoot = el === root;
        } else {
            el.removeAttribute('id');
        }
    }
    return {xml: root, hitId, hitIsRoot, total, cutTop, cutBottom};
};
