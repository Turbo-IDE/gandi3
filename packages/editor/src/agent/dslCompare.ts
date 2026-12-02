/**
 * 编译回执里「规范化后的文本是否和输入一致」的比较。
 *
 * 位置（`@at` / `@size`）不算写法被改：自动排位会给没写位置的脚本补 `@at`，
 * 位置变化由排布结果的 moved 汇报。空行也不比。
 */
export interface NormalizedComparison {
    equal: boolean;
    firstDifference?: {line: number; input: string; normalized: string};
}

const significantLines = (text: string): Array<{text: string; line: number}> =>
    text.replace(/\r\n?/g, '\n').split('\n')
        .map((line, index) => ({text: line.trimEnd().replace(/^\s*(?:@(?:at|size)\([^)]*\)\s*)+/, ''), line: index + 1}))
        .filter(entry => entry.text.trim() !== '');

export const compareNormalized = (input: string, printed: string): NormalizedComparison => {
    const a = significantLines(input);
    const b = significantLines(printed);
    const at = a.findIndex((entry, index) => entry.text !== b[index]?.text);
    if (at < 0 && a.length === b.length) return {equal: true};
    const line = at < 0 ? Math.min(a.length, b.length) : at;
    return {equal: false, firstDifference: {line: a[line]?.line ?? input.split('\n').length + 1,
        input: a[line]?.text ?? '', normalized: b[line]?.text ?? ''}};
};
