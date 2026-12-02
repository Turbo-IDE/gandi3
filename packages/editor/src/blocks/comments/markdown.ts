/**
 * 注释内容的存储格式:Markdown。
 *
 * 以前存的是 HTML,显示时要 innerHTML 塞回去。作品是互相传的 —— 别人在 project.json
 * 里把注释改成 `<img src=x onerror=…>`,你一打开就执行了。这里两头都堵死:存的是纯
 * 文本 Markdown,里面根本没有标签;渲染只用 createElement + textContent,全文件没有
 * 一处 innerHTML。不是"过滤掉危险标签",是没有地方可以放标签。
 *
 * 顺带的好处是拿原版 Scratch 打开也看得懂:看到的是 `# 标题` 和正文,而不是一串
 * `<span style="font-weight: 700; background-color: initial;">`。
 *
 * 认得的记号:**粗** *斜* `代码` ~~删除~~,行首 `# ` `## ` `### ` `- ` `1. ` `> `,
 * 以及围栏代码块 ```gandi-dsl 用来嵌积木示例。
 */

/** 会被当成记号、所以在正文里要转义的字符。 */
const ESCAPABLE = '\\*`~';

/** 行首这些会被当成块记号,正文里出现时要加反斜杠。 */
const BLOCK_MARK = /^(\s*)(#{1,3} |[-*] |> |\d+\. |`{3,})/;

const MARKERS: {open: string; tag: string}[] = [
    // `**` 必须排在 `*` 前面,否则粗体会被当成两个空斜体。
    {open: '**', tag: 'b'},
    {open: '~~', tag: 'del'},
    {open: '`', tag: 'code'},
    {open: '*', tag: 'i'}
];

/** 找收尾记号。记号不跨行,反斜杠转义的不算。 */
const findClose = (md: string, from: number, open: string): number => {
    for (let j = from; j < md.length; j++) {
        if (md[j] === '\\') {
            j++;
            continue;
        }
        if (md[j] === '\n') {
            return -1;
        }
        if (md.startsWith(open, j)) {
            return j;
        }
    }
    return -1;
};

/** md 的 i 处是不是一个记号的开头;是就返回它包住的内容和结束位置。 */
const matchMark = (
    md: string, i: number
): {tag: string; inner: string; end: number} | null => {
    for (const m of MARKERS) {
        if (!md.startsWith(m.open, i)) {
            continue;
        }
        const from = i + m.open.length;
        const close = findClose(md, from, m.open);
        if (close < 0) {
            continue;
        }
        const inner = md.slice(from, close);
        // 两头贴着空格的不算记号,这样 `2 * 3 * 4` 不会变成斜体。
        if (!inner || /^\s|\s$/.test(inner)) {
            continue;
        }
        return {tag: m.tag, inner, end: close + m.open.length};
    }
    return null;
};

/** 把一行 Markdown 的行内记号变成子节点,挂到 into 上。 */
const inlineInto = (md: string, into: Node): void => {
    let buf = '';
    const flush = (): void => {
        if (buf) {
            into.appendChild(document.createTextNode(buf));
            buf = '';
        }
    };
    let i = 0;
    while (i < md.length) {
        if (md[i] === '\\' && i + 1 < md.length && ESCAPABLE.includes(md[i + 1])) {
            buf += md[i + 1];
            i += 2;
            continue;
        }
        const m = matchMark(md, i);
        if (m) {
            flush();
            const el = document.createElement(m.tag);
            if (m.tag === 'code') {
                // 代码里的记号是字面量,不再往下解析。
                el.textContent = m.inner;
            } else {
                inlineInto(m.inner, el);
            }
            into.appendChild(el);
            i = m.end;
            continue;
        }
        buf += md[i];
        i++;
    }
    flush();
};

/** 行首被转义过的块记号:脱掉反斜杠,这一行按正文处理。 */
const unescapeBlock = (line: string): {text: string; plain: boolean} => {
    const m = /^(\s*)\\(#{1,3} |[-*] |> |\d+\. |`{3,})/.exec(line);
    if (m) {
        return {text: line.slice(0, m[1].length) + line.slice(m[1].length + 1), plain: true};
    }
    return {text: line, plain: false};
};

/**
 * 一段 Markdown 变成一串顶层元素(标题、列表、引用、普通行)。
 *
 * 每个顶层元素就是编辑区里的一"行",跟 contentEditable 自己产生的结构一致,这样打
 * 字、回车、退格的行为不会和渲染出来的东西打架。
 * @param md 一段 Markdown。
 * @return 可以直接挂进编辑区的元素。
 */
export const mdToNodes = (md: string): HTMLElement[] => {
    const out: HTMLElement[] = [];
    const lines = md.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const {text, plain} = unescapeBlock(raw);

        let m: RegExpExecArray | null;
        if (!plain && (m = /^(#{1,3}) (.*)$/.exec(text))) {
            const h = document.createElement(`h${m[1].length}`);
            inlineInto(m[2], h);
            out.push(h);
            continue;
        }
        if (!plain && /^[-*] /.test(text)) {
            // 连着的项目并成一个列表,跟在列表里按回车得到的结构一样。
            const ul = document.createElement('ul');
            while (i < lines.length && /^[-*] /.test(lines[i])) {
                const li = document.createElement('li');
                inlineInto(lines[i].slice(2), li);
                ul.appendChild(li);
                i++;
            }
            i--;
            out.push(ul);
            continue;
        }
        if (!plain && /^\d+\. /.test(text)) {
            const ol = document.createElement('ol');
            while (i < lines.length && /^\d+\. /.test(lines[i])) {
                const li = document.createElement('li');
                inlineInto(lines[i].replace(/^\d+\. /, ''), li);
                ol.appendChild(li);
                i++;
            }
            i--;
            out.push(ol);
            continue;
        }
        if (!plain && /^> /.test(text)) {
            const q = document.createElement('blockquote');
            inlineInto(text.slice(2), q);
            out.push(q);
            continue;
        }

        const div = document.createElement('div');
        if (text) {
            inlineInto(text, div);
        } else {
            // 空行也要占一行,不然光标没处放。
            div.appendChild(document.createElement('br'));
        }
        out.push(div);
    }
    return out;
};

/** 正文里的记号字符要转义,不然存进去再读出来就变成格式了。 */
const esc = (s: string): string =>
    s.replace(/[\\*`~]/g, c => `\\${c}`);

/** 整行的转义:行内记号 + 行首那些块记号。 */
const escLine = (s: string): string =>
    esc(s).replace(BLOCK_MARK, (_all, space: string, mark: string) => `${space}\\${mark}`);

/** 这个元素带的样式相当于哪种格式(execCommand 有时给 span+style 而不是标签)。 */
const styleTag = (el: HTMLElement): string | null => {
    const s = el.style;
    const weight = s.fontWeight;
    if (weight === 'bold' || weight === 'bolder' || parseInt(weight, 10) >= 600) {
        return 'b';
    }
    if (s.fontStyle === 'italic') {
        return 'i';
    }
    if (s.textDecorationLine === 'line-through' || /line-through/.test(s.textDecoration)) {
        return 'del';
    }
    return null;
};

/**
 * 一个元素的子节点变成行内 Markdown。
 *
 * active 是外层已经生效的记号。同一种格式套两层(比如一个 font-weight:700 的 span
 * 里又有个 <b>,以前存的 HTML 里全是这种)不能两层都写记号 —— 那样会拼出 `****`,
 * 读回来既不是粗体也不是空,而是四个星号原样显示。
 * @param node 要读的元素。
 * @param active 外层已经开着的记号。
 * @return 行内 Markdown。
 */
const inlineToMd = (node: Node, active: string[] = []): string => {
    let out = '';
    for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
            out += esc(child.textContent ?? '');
            continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) {
            continue;
        }
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (tag === 'br') {
            out += '\n';
            continue;
        }
        if (tag === 'code') {
            // 代码内容原样,不转义 —— 里面本来就该是字面量。
            out += `\`${el.textContent ?? ''}\``;
            continue;
        }
        let mark =
            tag === 'b' || tag === 'strong' ? '**' :
                tag === 'i' || tag === 'em' ? '*' :
                    tag === 'del' || tag === 's' || tag === 'strike' ? '~~' :
                        {b: '**', i: '*', del: '~~'}[styleTag(el) ?? ''] ?? '';
        if (mark && active.includes(mark)) {
            // 外层已经是这个格式了,再写一遍只会把记号弄乱。
            mark = '';
        }
        const inner = inlineToMd(el, mark ? active.concat(mark) : active);
        // 空的格式壳子也不写记号,不然存下来是一串空标记。
        out += mark && inner.trim() ? mark + inner + mark : inner;
    }
    return out;
};

/**
 * 一个顶层元素变成 Markdown 行。
 * @param el 编辑区里的一个顶层元素。
 * @return 若干行 Markdown,可能是空串。
 */
export const nodeToMd = (el: HTMLElement): string => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
        return `${'#'.repeat(Number(tag[1]))} ${inlineToMd(el)}`;
    }
    if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(el.children).filter(li => li.tagName.toLowerCase() === 'li');
        return items
            .map((li, n) => (tag === 'ul' ? '- ' : `${n + 1}. `) + inlineToMd(li))
            .join('\n');
    }
    if (tag === 'blockquote') {
        return inlineToMd(el).split('\n').map(l => `> ${l}`).join('\n');
    }
    const line = inlineToMd(el);
    // 单个 <br> 是一行空行,不是一个换行符。
    return line === '\n' ? '' : escapeIfNeeded(line);
};

/**
 * 普通行里如果碰巧出现了行首块记号,加反斜杠。
 *
 * inlineToMd 已经处理了行内记号,但它不知道行首 —— 一行普通文字如果正好以 `- ` 开
 * 头,存下来再读回来就变成列表了。
 */
const escapeIfNeeded = (line: string): string =>
    line.split('\n').map(l => l.replace(BLOCK_MARK,
        (_all, space: string, mark: string) => `${space}\\${mark}`)).join('\n');

/**
 * 一段 HTML 变成 Markdown。只用来迁移以前存下的 HTML 注释。
 *
 * DOMParser 建出来的是一份"惰性"文档:脚本不执行,图片不加载,onerror 不会触发。我们
 * 也只读标签名和文字。所以拿它去解析别人作品里的旧内容是安全的,而结果是纯文本 —— 迁
 * 移之后这条注释就再也没有 HTML 了。
 * @param html 以前存下的 HTML。
 * @return 等价的 Markdown。
 */
export const htmlToMd = (html: string): string => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const out: string[] = [];
    for (const child of Array.from(doc.body.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
            const t = (child.textContent ?? '').trim();
            if (t) {
                out.push(escLine(t));
            }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
            out.push(nodeToMd(child as HTMLElement));
        }
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n');
};

/** 把 Markdown 里的记号剥掉,只留文字(折叠时的摘要用)。 */
export const mdToPlain = (md: string): string =>
    md
        .replace(/^(\s*)(#{1,3} |[-*] |> |\d+\. )/, '$1')
        .replace(/\\([\\*`~])/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/~~([^~]+)~~/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1');
