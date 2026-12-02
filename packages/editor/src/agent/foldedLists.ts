/**
 * 折叠的大列表声明：读积木页时把 `stage.list("名字", [ ...几百项... ])` 写成 `stage.list("名字", [/* 312 items *\/])`。
 *
 * 一页脚本最前面会夹着它用到的全部列表的完整内容，大作品上这是读、搜、列文件慢的主因。
 * 折叠只作用于「读」：写回时占位表示「保持列表现值，不改初始值」，由这里展开成现值再交给编译器；
 * 找不到对应的现有列表（没法保持）就拒绝，绝不当空列表创建。要看全部内容用 read_file 的 full: true。
 */

/** 折叠阈值：项数超过 maxItems，或这份 JSON 超过 maxBytes 字符 */
export interface FoldLimits {maxItems: number; maxBytes: number}
export const DEFAULT_FOLD_LIMITS: FoldLimits = Object.freeze({maxItems: 20, maxBytes: 2048});

/** 占位文字（作为数组字面量的内容） */
export const foldedPlaceholder = (count: number): string => `[/* ${count} items */]`;

/** 这个列表值是否该折叠 */
export const shouldFoldList = (value: unknown, limits: FoldLimits = DEFAULT_FOLD_LIMITS): boolean => {
    if (!Array.isArray(value)) return false;
    if (value.length > limits.maxItems) return true;
    if (!value.length) return false;
    try { return (JSON.stringify(value) ?? '').length > limits.maxBytes; } catch { return false; }
};

/**
 * 声明行：`const 标识符 = stage.list("名字", [/* N items *\/]);` / `sprite.list(...)`。
 * 名字是 JSON 字符串（打印器用 JSON.stringify 写）。
 */
const DECLARATION = /^(\s*(?:const|let|var)\s+[^=\n]+=\s*(stage|sprite)\.list\(\s*)("(?:[^"\\\n]|\\.)*")(\s*,\s*)\[\s*\/\*\s*(\d+)\s+items\s*\*\/\s*\]/gm;

export interface FoldedListRef {scope: 'stage' | 'sprite'; name: string; count: number; line: number}

/** 文字里的折叠占位（按出现顺序） */
export const foldedListsIn = (text: string): FoldedListRef[] => {
    const refs: FoldedListRef[] = [];
    DECLARATION.lastIndex = 0;
    for (let match: RegExpExecArray | null; (match = DECLARATION.exec(text)) !== null;) {
        let name: string;
        try { name = JSON.parse(match[3]); } catch { name = match[3]; }
        refs.push({scope: match[2] as 'stage' | 'sprite', name, count: Number(match[5]),
            line: text.slice(0, match.index).split('\n').length});
    }
    return refs;
};

export const hasFoldedLists = (text: string): boolean => text.includes('items */') && foldedListsIn(text).length > 0;

export interface UnresolvedFold {scope: 'stage' | 'sprite'; name: string; line: number}

const PLACEHOLDER = /\[\s*\/\*\s*\d+\s+items\s*\*\/\s*\]/y;
/**
 * 代码里（字符串、注释之外）的折叠占位的位置。字符串 / 注释里碰巧出现的 [/* N items *\/] 是文字，不是占位，
 * 不能因此拒绝整次写入。按 JS 的词法顺序扫：引号字符串、模板字符串、// 行注释、块注释整段跳过。
 */
const strayPlaceholders = (text: string): number[] => {
    const found: number[] = [];
    for (let i = 0; i < text.length;) {
        const char = text[i];
        if (char === '"' || char === "'" || char === '`') {
            i++;
            while (i < text.length && text[i] !== char) i += text[i] === '\\' ? 2 : 1;
            i++;
        } else if (char === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i++;
        } else if (char === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 2;
        } else if (char === '[') {
            PLACEHOLDER.lastIndex = i;
            const match = PLACEHOLDER.exec(text);
            if (match) {found.push(i); i += match[0].length;} else i++;
        } else i++;
    }
    return found;
};

/**
 * 把占位换回列表现值。lookup 返回现有列表的值，没有这个列表返回 undefined。
 * 换不回去的列在 unresolved 里，调用方应拒绝这次写入（占位不等于「空列表」）。
 * 行数不变：占位和展开后的数组都在同一行，诊断里的行号照旧对得上。
 */
export const expandFoldedLists = (text: string, lookup: (scope: 'stage' | 'sprite', name: string) => unknown[] | undefined):
    {text: string; unresolved: UnresolvedFold[]; expanded: number} => {
    if (!text.includes('items */')) return {text, unresolved: [], expanded: 0};
    const unresolved: UnresolvedFold[] = [];
    let expanded = 0;
    const result = text.replace(DECLARATION, (whole, head: string, scope: 'stage' | 'sprite', quoted: string, comma: string,
        _count: string, offset: number) => {
        let name: string;
        try { name = JSON.parse(quoted); } catch { name = quoted; }
        const value = lookup(scope, name);
        if (!Array.isArray(value)) {
            unresolved.push({scope, name, line: text.slice(0, offset).split('\n').length});
            return whole;
        }
        expanded++;
        return `${head}${quoted}${comma}${JSON.stringify(value)}`;
    });
    // 声明行以外的地方（改了格式、写在表达式里）还剩下占位：同样拒绝
    const flagged = new Set(unresolved.map(item => item.line));
    for (const index of strayPlaceholders(result)) {
        const line = result.slice(0, index).split('\n').length;
        if (!flagged.has(line)) unresolved.push({scope: 'stage', name: '?', line});
    }
    return {text: result, unresolved, expanded};
};
