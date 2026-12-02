/**
 * 存 JSON 的值：解析、按路径改一个键、写回时尽量照原来的样子排。
 *
 * 「原来的样子」只认两件事：缩进（没有换行就是紧凑的一行；有就量第一处缩进是几个空格还是 Tab）
 * 和键的先后（JSON.parse 本来就保留插入顺序，改值不动键序）。注释、尾逗号这类 JSON 本来就不许有。
 */

export type Json = null | boolean | number | string | Json[] | {[k: string]: Json};
export type JsonPath = (string | number)[];

export const tryParse = (text: unknown): {ok: true; value: Json} | {ok: false} => {
    if (typeof text !== 'string') {
        return {ok: false};
    }
    const head = text.trimStart()[0];
    if (head !== '{' && head !== '[') {
        return {ok: false};
    }
    try {
        return {ok: true, value: JSON.parse(text) as Json};
    } catch {
        return {ok: false};
    }
};

/** 原文用的缩进：undefined 是紧凑一行。 */
export const indentOf = (text: string): string | undefined => {
    const m = /\n([ \t]+)\S/.exec(text);
    if (!m) {
        return text.includes('\n') ? '' : undefined;
    }
    return m[1][0] === '\t' ? '\t' : ' '.repeat(Math.min(8, m[1].length));
};

export const stringifyLike = (value: Json, original: string): string => {
    const indent = indentOf(original);
    const out = JSON.stringify(value, null, indent);
    // 原文末尾有换行的照样带上
    return /\n\s*$/.test(original) ? `${out}\n` : out;
};

/** 按路径换一个值，返回新的整棵（只复制路径上那几层）。 */
export const setAt = (root: Json, path: JsonPath, value: Json): Json => {
    if (path.length === 0) {
        return value;
    }
    const [head, ...rest] = path;
    if (Array.isArray(root)) {
        const copy = root.slice();
        copy[head as number] = setAt(copy[head as number], rest, value);
        return copy;
    }
    if (root && typeof root === 'object') {
        return {...root, [head]: setAt((root as Record<string, Json>)[head as string], rest, value)};
    }
    return root;
};

/**
 * 树里改一个叶子时输入框里打的字变成什么：像 JSON 字面量的（数字、true / false / null、带引号的
 * 字符串）照字面量，其余当字符串。原来是字符串的，打数字也还是字符串——不悄悄改类型。
 */
export const leafFromInput = (raw: string, was: Json): Json => {
    if (typeof was === 'string') {
        const s = raw.trim();
        if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
            try {
                return JSON.parse(s) as string;
            } catch {
                return raw;
            }
        }
        return raw;
    }
    const s = raw.trim();
    if (s === 'true' || s === 'false' || s === 'null') {
        return JSON.parse(s) as Json;
    }
    if (s !== '' && !Number.isNaN(Number(s))) {
        return Number(s);
    }
    try {
        return JSON.parse(s) as Json;
    } catch {
        return raw;
    }
};

export const leafText = (v: Json): string => (typeof v === 'string' ? JSON.stringify(v) : String(v));
