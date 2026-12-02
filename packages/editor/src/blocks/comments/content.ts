/** Markdown notes contain fenced declarative DSL, never executable JS or draggable legacy XML. */
import {htmlToMd, mdToPlain} from './markdown';
import {t} from '@/i18n';

export interface FenceSource {
    raw: string;
    dsl: string;
    label?: string;
    eol: string;
    suffix: string;
}
export type Part =
    | {kind: 'text'; id: string; md: string}
    | {kind: 'blocks'; id: string; dsl: string; label?: string; fenceSource?: FenceSource};

let seq = 0;
export const newPartId = (prefix: string): string =>
    `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

const fenceFor = (source: string): string => {
    let length = 3;
    for (const run of source.match(/`+/g) ?? []) length = Math.max(length, run.length + 1);
    return '`'.repeat(length);
};

/** Migrate only the old HTML body. XML examples are intentionally not imported. */
const fromLegacy = (text: string): string => {
    if (!text.startsWith('gandi-rich')) return text;
    try {
        const parsed = JSON.parse(text.slice('gandi-rich'.length));
        if (!parsed || typeof parsed !== 'object') return text;
        if (Array.isArray(parsed.blocks)) return parsed.blocks.filter((part: unknown) =>
            part && typeof part === 'object' && (part as {kind?: string}).kind !== 'blocks' &&
            typeof (part as {text?: string}).text === 'string').map((part: {text: string}) =>
            htmlToMd(part.text)).join('\n');
        return typeof parsed.body === 'string' ? htmlToMd(parsed.body) : '';
    } catch { return text; }
};

/** Track all Markdown fences, so a DSL example inside an outer fence stays ordinary text. */
export const decode = (text: string): Part[] => {
    const source = fromLegacy(typeof text === 'string' ? text : '');
    const lines = [...source.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)].filter(match => match[0]);
    const parts: Part[] = [];
    let textStart = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i][0].replace(/(?:\r\n|\n|\r)$/, '');
        // Container fences stay text, but still shield their nested examples from extraction.
        const container = /^ {0,3}(?:(?:>[ \t]?)+|(?:[-+*]|\d+[.)])[ \t]+)/.exec(line)?.[0] ?? '';
        const fenceLine = container ? line.slice(container.length) : line;
        const open = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(fenceLine);
        if (!open || (open[1][0] === '`' && open[2].includes('`'))) continue;
        const bar = open[1];
        let close = i + 1;
        const closing = new RegExp(`^ {0,3}${bar[0]}{${bar.length},}[ \\t]*$`);
        while (close < lines.length) {
            let candidate = lines[close][0].replace(/(?:\r\n|\n|\r)$/, '');
            if (container.includes('>')) candidate = candidate.replace(/^ {0,3}(?:>[ \t]?)+/, '');
            else if (container) candidate = candidate.replace(new RegExp(`^ {0,${container.length}}`), '');
            if (closing.test(candidate)) break;
            close++;
        }
        if (close === lines.length) break; // An unclosed outer fence consumes the rest of the document.
        const info = container ? null : /^gandi-dsl(?:[ \t]+(.*))?$/.exec(open[2].trim());
        if (info) {
            const start = lines[i].index!;
            const bodyStart = start + lines[i][0].length;
            const closeStart = lines[close].index!;
            const end = closeStart + lines[close][0].length;
            if (start > textStart) parts.push({kind: 'text', id: newPartId('t'), md: source.slice(textStart, start)});
            const dsl = source.slice(bodyStart, closeStart).replace(/(?:\r\n|\n|\r)$/, '');
            const label = info[1]?.trim() || undefined;
            const eol = /(?:\r\n|\n|\r)$/.exec(lines[i][0])?.[0] ?? '\n';
            const suffix = /(?:\r\n|\n|\r)$/.exec(lines[close][0])?.[0] ?? '';
            parts.push({kind: 'blocks', id: newPartId('b'), dsl, label,
                fenceSource: {raw: source.slice(start, end), dsl, label, eol, suffix}});
            textStart = end;
        }
        i = close;
    }
    if (textStart < source.length) parts.push({kind: 'text', id: newPartId('t'), md: source.slice(textStart)});
    return parts.length ? parts : [{kind: 'text', id: newPartId('t'), md: source}];
};

/** Do not trim bodies, collapse blank lines, or normalize line endings across parts. */
export const encode = (parts: Part[]): string => {
    let out = '';
    for (const part of parts) {
        let value: string;
        if (part.kind === 'text') value = part.md;
        else if (part.fenceSource && part.dsl === part.fenceSource.dsl && part.label === part.fenceSource.label) {
            value = part.fenceSource.raw;
        } else {
            const fence = fenceFor(part.dsl);
            const eol = part.fenceSource?.eol ?? '\n';
            value = `${fence}gandi-dsl${part.label ? ` ${part.label.replace(/[\r\n]/g, ' ')}` : ''}${eol}` +
                `${part.dsl}${eol}${fence}${part.fenceSource?.suffix ?? ''}`;
        }
        if (out && value && !/[\r\n]$/.test(out) && !/^[\r\n]/.test(value)) out += '\n';
        out += value;
    }
    return out;
};

export const replaceSnippet = (text: string, dsl: string, index: number): string => {
    const parts = decode(text);
    const item = parts.filter(part => part.kind === 'blocks')[index];
    if (!item || item.kind !== 'blocks') return text;
    item.dsl = dsl;
    item.label = undefined;
    return encode(parts);
};

export const appendSnippet = (text: string, dsl: string): string => encode([
    ...decode(text), {kind: 'blocks', id: newPartId('b'), dsl}, {kind: 'text', id: newPartId('t'), md: '\n'}
]);

export const summarise = (text: string): string => {
    const parts = decode(text);
    const count = parts.filter(part => part.kind === 'blocks').length;
    let head = '';
    for (const part of parts) {
        if (part.kind !== 'text') continue;
        const line = part.md.split('\n').find(value => value.trim());
        if (line) { head = mdToPlain(line).trim(); break; }
    }
    const brief = head.length > 20 ? `${head.slice(0, 20)}…` : head;
    if (count) return brief ? t('{brief}  ⟨{count} 段积木⟩', {brief, count}) : t('⟨{count} 段积木⟩', {count});
    return brief;
};
