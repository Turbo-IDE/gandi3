import React from 'react';
import {isHttp} from './store';

/**
 * 公告正文的 Markdown。
 *
 * 公告是别人写的，所以和注释（blocks/comments/markdown.ts）一样不碰 innerHTML：
 * 解析成 React 元素，文字一律是文本节点，写进去的 `<script>` 就是一行字。
 * 注释那份不认链接和图片，公告要，所以单写一份，只认下面这些：
 *
 *   # / ## / ### 标题   段落（单个换行就是换行）   - 或 * 列表   1. 列表
 *   > 引用   ``` 代码块   --- 分隔线   **粗** *斜* `代码` ~~删除~~
 *   [文字](地址)   ![说明](图片地址)
 *
 * 链接只认 http(s)，在新窗口打开；图片的相对地址按公告文件所在的目录算
 * （图片和 announcements.json 放在一起发），也可以是 http(s) 地址。
 * 认不出的写法原样当文字显示。
 */

type Inline = React.ReactNode;

const resolve = (src: string, base: string): string | null => {
    try {
        const url = new URL(src, base);
        return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch {
        return null;
    }
};

/** `[文字](地址)` / `![说明](地址)` 里括号那一截；地址后面可以跟一个 "标题"。 */
const LINK = /^\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+"([^"]*)")?\s*\)/;

const MARKS: {open: string; tag: 'strong' | 'del' | 'code' | 'em'}[] = [
    // `**` 排在 `*` 前面，不然粗体会被当成两个空斜体
    {open: '**', tag: 'strong'},
    {open: '~~', tag: 'del'},
    {open: '`', tag: 'code'},
    // 不认 `_`：正文里常有 snake_case 这种名字
    {open: '*', tag: 'em'}
];

const inline = (text: string, base: string, key = 'i'): Inline[] => {
    const out: Inline[] = [];
    let buf = '';
    const flush = (): void => {
        if (buf) {
            out.push(buf);
            buf = '';
        }
    };
    for (let i = 0; i < text.length;) {
        const ch = text[i];
        if (ch === '\\' && i + 1 < text.length) {
            buf += text[i + 1];
            i += 2;
            continue;
        }
        if (ch === '\n') {
            flush();
            out.push(<br key={`${key}-${i}`} />);
            i++;
            continue;
        }
        const image = ch === '!' ? LINK.exec(text.slice(i + 1)) : null;
        if (image) {
            const src = resolve(image[2], base);
            if (src) {
                flush();
                // 点开看大图由公告框统一接（见 AnnouncementDialog 的 openImage）
                out.push(<img key={`${key}-${i}`} className="notice-img" src={src} alt={image[1]}
                    title={image[3]} loading="lazy" role="button" tabIndex={0} />);
                i += 1 + image[0].length;
                continue;
            }
        }
        const link = ch === '[' ? LINK.exec(text.slice(i)) : null;
        if (link) {
            const href = isHttp(link[2]) ? link[2] : null;
            if (href) {
                flush();
                out.push(
                    <a key={`${key}-${i}`} href={href} title={link[3]} target="_blank" rel="noopener noreferrer">
                        {inline(link[1], base, `${key}-${i}`)}
                    </a>
                );
                i += link[0].length;
                continue;
            }
        }
        const mark = MARKS.find(m => text.startsWith(m.open, i));
        if (mark) {
            const from = i + mark.open.length;
            const close = text.indexOf(mark.open, from);
            if (close > from && !text.slice(from, close).includes('\n')) {
                flush();
                const inner = text.slice(from, close);
                const Tag = mark.tag;
                out.push(
                    <Tag key={`${key}-${i}`}>
                        {Tag === 'code' ? inner : inline(inner, base, `${key}-${i}`)}
                    </Tag>
                );
                i = close + mark.open.length;
                continue;
            }
        }
        buf += ch;
        i++;
    }
    flush();
    return out;
};

const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*(\d+)[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const FENCE = /^\s*```/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

/** 一段 Markdown → 一串块级元素。 */
export const renderMarkdown = (md: string, base: string): React.ReactNode[] => {
    const lines = md.replace(/\r\n?/g, '\n').split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;
    const startsBlock = (line: string): boolean =>
        !line.trim() || HEADING.test(line) || BULLET.test(line) || NUMBER.test(line) ||
        QUOTE.test(line) || FENCE.test(line) || RULE.test(line);

    while (i < lines.length) {
        const line = lines[i];
        const key = `b${i}`;
        if (!line.trim()) {
            i++;
            continue;
        }
        if (FENCE.test(line)) {
            const body: string[] = [];
            i++;
            while (i < lines.length && !FENCE.test(lines[i])) {
                body.push(lines[i++]);
            }
            i++;
            out.push(<pre key={key}><code>{body.join('\n')}</code></pre>);
            continue;
        }
        if (RULE.test(line)) {
            out.push(<hr key={key} />);
            i++;
            continue;
        }
        const heading = HEADING.exec(line);
        if (heading) {
            const Tag = (['h3', 'h4', 'h5'] as const)[heading[1].length - 1];
            out.push(<Tag key={key}>{inline(heading[2], base, key)}</Tag>);
            i++;
            continue;
        }
        if (BULLET.test(line) || NUMBER.test(line)) {
            const ordered = !BULLET.test(line);
            const pattern = ordered ? NUMBER : BULLET;
            const items: string[] = [];
            while (i < lines.length && pattern.test(lines[i])) {
                const m = pattern.exec(lines[i])!;
                items.push(ordered ? m[2] : m[1]);
                i++;
                // 缩进的续行并进上一项
                while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !pattern.test(lines[i])) {
                    items[items.length - 1] += `\n${lines[i++].trim()}`;
                }
            }
            const start = ordered ? Number(NUMBER.exec(line)![1]) : undefined;
            const List = ordered ? 'ol' : 'ul';
            out.push(
                <List key={key} start={start !== 1 ? start : undefined}>
                    {items.map((item, n) => <li key={n}>{inline(item, base, `${key}-${n}`)}</li>)}
                </List>
            );
            continue;
        }
        if (QUOTE.test(line)) {
            const body: string[] = [];
            while (i < lines.length && QUOTE.test(lines[i])) {
                body.push(QUOTE.exec(lines[i++])![1]);
            }
            out.push(<blockquote key={key}>{renderMarkdown(body.join('\n'), base)}</blockquote>);
            continue;
        }
        const para: string[] = [];
        while (i < lines.length && (para.length === 0 || !startsBlock(lines[i]))) {
            para.push(lines[i++]);
        }
        const text = para.join('\n');
        // 单独成段的一张图：不包在段落里，按块级排（占满宽度、上下留白）
        const lone = /^!\[[^\]]*\]\([^)]*\)$/.test(text.trim());
        out.push(lone ?
            <figure key={key} className="notice-figure">{inline(text.trim(), base, key)}</figure> :
            <p key={key}>{inline(text, base, key)}</p>);
    }
    return out;
};
