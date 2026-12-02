/**
 * 注释里的轻量富文本。
 *
 * 不做「写源码 → 点预览」那一套(两个态、要来回切),也不摆一条常驻工具条(一张小
 * 便签上顶着一排按钮太吵)。用的是即时格式化:markdown 那几个记号打完就地变成格式,
 * 跟大多数笔记软件一样 —— 打 `**粗**` 收尾的那一刻它就粗了,记号自己消失。
 *
 * 支持:**粗** *斜* `代码` ~~删除~~,行首 `# ` `## ` 标题、`- ` 列表、`> ` 引用。
 * 选中文字时浮出一条小条,可以点着加粗/斜体/代码(不想记语法的人用)。
 */

/** 行内记号:打到收尾记号时把中间那段变成对应格式。 */
const INLINE: {re: RegExp; cmd: string; value?: string}[] = [
    {re: /\*\*([^*\n]+)\*\*$/, cmd: 'bold'},
    {re: /(?<!\*)\*([^*\n]+)\*$/, cmd: 'italic'},
    {re: /~~([^~\n]+)~~$/, cmd: 'strikeThrough'},
    {re: /`([^`\n]+)`$/, cmd: 'code'}
];

/** 行首记号:整行变成标题/列表/引用。 */
const BLOCK: {re: RegExp; run: (doc: Document) => void}[] = [
    {re: /^#\s$/, run: d => d.execCommand('formatBlock', false, 'h1')},
    {re: /^##\s$/, run: d => d.execCommand('formatBlock', false, 'h2')},
    {re: /^###\s$/, run: d => d.execCommand('formatBlock', false, 'h3')},
    {re: /^[-*]\s$/, run: d => d.execCommand('insertUnorderedList')},
    {re: /^\d+\.\s$/, run: d => d.execCommand('insertOrderedList')},
    {re: /^>\s$/, run: d => d.execCommand('formatBlock', false, 'blockquote')}
];

/** 把光标所在文本节点里、光标之前的那段字取出来。 */
const before = (): {node: Text; text: string; offset: number} | null => {
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed || sel.rangeCount === 0) {
        return null;
    }
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) {
        return null;
    }
    const offset = sel.anchorOffset;
    return {node: node as Text, text: (node.textContent ?? '').slice(0, offset), offset};
};

/** 选中一段文字(在同一个文本节点里)。 */
const select = (node: Text, from: number, to: number): void => {
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
};

/**
 * 刚敲下一个字符之后试着就地格式化。
 *
 * 返回 true 表示做了格式化(调用方据此保存)。`code` 用 <code> 包,execCommand 没有
 * 这一项,自己插。
 */
export const formatOnType = (justTyped: string): boolean => {
    const at = before();
    if (!at) {
        return false;
    }
    /*
     * 让 execCommand 产出标签而不是行内样式。
     *
     * 默认它给的是 `<span style="font-weight: 700; background-color: initial">`,
     * 一堆样式壳子;关掉之后是 `<b>`,存成 Markdown 时干净得多。
     */
    document.execCommand('styleWithCSS', false, 'false');

    // 行内:**粗** 之类,刚打完收尾记号。
    for (const rule of INLINE) {
        const m = rule.re.exec(at.text);
        if (!m) {
            continue;
        }
        const start = at.offset - m[0].length;
        const inner = m[1];
        select(at.node, start, at.offset);
        if (rule.cmd === 'code') {
            document.execCommand('insertHTML', false,
                `<code>${inner.replace(/[<>&]/g, c =>
                    ({'<': '&lt;', '>': '&gt;', '&': '&amp;'}[c] as string))}</code>&nbsp;`);
        } else {
            document.execCommand('insertText', false, inner);
            select(at.node, start, start + inner.length);
            document.execCommand(rule.cmd);
            // 光标回到末尾,并且不再带着格式往下打。
            const sel = window.getSelection();
            sel?.collapseToEnd();
            document.execCommand(rule.cmd);
        }
        return true;
    }

    // 行首:# 空格、- 空格 之类。只在这一行刚起头时算。
    if (justTyped === ' ') {
        for (const rule of BLOCK) {
            if (!rule.re.test(at.text)) {
                continue;
            }
            /*
             * 先把记号本身删掉,再套格式。
             *
             * 用 delete 而不是 insertText(''):插空串会把这一行的块元素也一起收掉,
             * 接着 formatBlock 就没有目标块可套 —— 标题不生效,后面打的字还会被并进
             * 上一段(试过,行为很怪)。
             */
            select(at.node, 0, at.offset);
            document.execCommand('delete');
            rule.run(document);
            return true;
        }
    }
    return false;
};

/**
 * 扫掉 execCommand 留下的垃圾。
 *
 * 浏览器执行加粗这类命令时会顺手插一些 `<span style="background-color: initial">`
 * 之类的空壳,存下来会越积越多。这里把只带样式、没有实际格式的 span 拆掉。
 */
export const tidy = (host: HTMLElement): void => {
    host.querySelectorAll('span').forEach(span => {
        if (span.attributes.length === 0 ||
            (span.getAttribute('style') && span.children.length === 0 &&
             !/font-weight|font-style|text-decoration/i.test(span.getAttribute('style') ?? ''))) {
            const parent = span.parentNode;
            while (span.firstChild) {
                parent?.insertBefore(span.firstChild, span);
            }
            span.remove();
        }
    });
};

/**
 * 把光标所在的这一行整段换成别的样子:标题、列表、引用。
 *
 * 跟 toggleFormat 一样自己动 DOM,不走 execCommand —— 编辑区在 SVG 的
 * foreignObject 里,工具条又在外面,execCommand 那时拿不到编辑上下文。
 */
export const applyBlock = (
    host: HTMLElement, kind: 'h1' | 'h2' | 'quote' | 'list' | 'text'
): void => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
        return;
    }
    // 找到光标所在的那个顶层块。
    let node: Node | null = sel.anchorNode;
    while (node && node.parentNode !== host) {
        node = node.parentNode;
    }
    if (!node || node.nodeType !== Node.ELEMENT_NODE) {
        return;
    }
    const old = node as HTMLElement;
    if (old.matches('[data-snippet]')) {
        return;
    }

    /*
     * 取这一行的内容。
     *
     * 列表要多剥一层:innerHTML 是 `<li>…</li>`,直接搬进 div 会留下一个没人管的
     * <li>(浏览器照样把它当项目符号画出来,看着像没退回普通文字)。
     */
    const inner = old.matches('ul, ol') ?
        Array.from(old.children).map(li => li.innerHTML).join('<br>') :
        (old.innerHTML || old.textContent || '');
    let made: HTMLElement;
    if (kind === 'list') {
        made = document.createElement('ul');
        const li = document.createElement('li');
        li.innerHTML = inner;
        made.appendChild(li);
    } else {
        made = document.createElement(
            kind === 'quote' ? 'blockquote' : kind === 'text' ? 'div' : kind);
        made.innerHTML = inner;
    }
    old.replaceWith(made);

    // 光标留在这一行末尾,接着打字。
    const range = document.createRange();
    range.selectNodeContents(made);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
};

/**
 * 给选中文字加格式,选中浮条用。
 *
 * 自己包 DOM,不走 execCommand:编辑区在 SVG 的 foreignObject 里,浮条是它外面的
 * 兄弟节点,点浮条时焦点已经不在可编辑元素内 —— execCommand 那时什么都不做(试过,
 * 选区还在、命令也对,就是没反应)。包节点则跟焦点无关。
 */
export const toggleFormat = (cmd: 'bold' | 'italic' | 'code'): void => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        return;
    }
    const range = sel.getRangeAt(0);
    const tag = cmd === 'bold' ? 'b' : cmd === 'italic' ? 'i' : 'code';

    // 已经在这种格式里了:再点一次就脱掉。
    const inside = (node: Node | null): HTMLElement | null => {
        let el: Node | null = node;
        while (el && el.nodeType !== Node.ELEMENT_NODE) {
            el = el.parentNode;
        }
        return (el as HTMLElement | null)?.closest?.(tag) ?? null;
    };
    const already = inside(range.commonAncestorContainer);
    if (already) {
        const parent = already.parentNode;
        while (already.firstChild) {
            parent?.insertBefore(already.firstChild, already);
        }
        already.remove();
        return;
    }

    try {
        const wrap = document.createElement(tag);
        wrap.appendChild(range.extractContents());
        range.insertNode(wrap);
        // 选区留在刚包好的那段上,连点两次能叠格式。
        const next = document.createRange();
        next.selectNodeContents(wrap);
        sel.removeAllRanges();
        sel.addRange(next);
    } catch {
        // 跨了好几个块的选区包不起来(比如跨段落),放弃这次,别把文档弄坏。
    }
};
