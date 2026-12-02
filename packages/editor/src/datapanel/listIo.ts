/**
 * 列表的导入导出：TXT（一项一行）、CSV、JSON（数组）。
 *
 * 导入的 CSV：一行一项；一行里有几列时用逗号把各列连回一项（引号、引号里的逗号和换行按
 * RFC 4180 处理），这样「a,b,c」进来还是「a,b,c」，表格视图按逗号拆列就能看。
 * JSON：顶层必须是数组；字符串和数字原样，其余的 stringify 成一项。
 */

export type ListFormat = 'txt' | 'csv' | 'json';

/** RFC 4180 的一个够用的子集：引号转义、引号里的分隔符和换行。 */
export const parseCsv = (text: string): string[][] => {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i++;
                } else {
                    quoted = false;
                }
            } else {
                field += ch;
            }
            continue;
        }
        if (ch === '"' && field === '') {
            quoted = true;
        } else if (ch === ',') {
            row.push(field);
            field = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') {
                i++;
            }
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
        } else {
            field += ch;
        }
    }
    if (field !== '' || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows;
};

const toItem = (v: unknown): string | number => {
    if (typeof v === 'number' || typeof v === 'string') {
        return v;
    }
    if (typeof v === 'boolean') {
        return String(v);
    }
    return JSON.stringify(v);
};

/** 读进来的文字变成一串项。认不出来抛错（带人话）。 */
export const parseListFile = (text: string, format: ListFormat): (string | number)[] => {
    const body = text.replace(/^﻿/, '');
    if (format === 'json') {
        const parsed = JSON.parse(body);
        if (!Array.isArray(parsed)) {
            throw new Error('not-array');
        }
        return parsed.map(toItem);
    }
    if (format === 'csv') {
        return parseCsv(body).map(cols => cols.join(','));
    }
    const lines = body.split(/\r\n|\n|\r/);
    // 文件末尾那个换行不算一项
    if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines;
};

export const formatOf = (fileName: string): ListFormat => {
    const ext = fileName.toLowerCase().split('.').pop();
    return ext === 'json' ? 'json' : ext === 'csv' ? 'csv' : 'txt';
};

const csvField = (s: string): string => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * 导出成文字。CSV 给了 `columns`（表格视图拆好的列）就按列写，否则一项一个字段。
 */
export const serializeList = (list: unknown[], format: ListFormat, columns?: (i: number) => string[]): string => {
    if (format === 'json') {
        return JSON.stringify(list.map(v => (typeof v === 'number' ? v : String(v))));
    }
    const out: string[] = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
        if (format === 'csv') {
            out[i] = columns ? columns(i).map(csvField).join(',') : csvField(String(list[i]));
        } else {
            out[i] = String(list[i]);
        }
    }
    return out.join('\n');
};

export const download = (name: string, text: string, mime: string): void => {
    const url = URL.createObjectURL(new Blob([text], {type: `${mime};charset=utf-8`}));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const MIME: Record<ListFormat, string> = {txt: 'text/plain', csv: 'text/csv', json: 'application/json'};

/** 选一个文件读成文字；取消了就是 null。 */
export const pickFile = (accept: string): Promise<File | null> => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    // 取消选择不发 change；窗口拿回焦点后还没选就当取消
    window.addEventListener('focus', () => window.setTimeout(() => {
        if (!input.files?.length) {
            resolve(null);
        }
    }, 500), {once: true});
    input.click();
});
