/** 从已验证包裹结果中找回原语句，只预览新增头尾；不猜括号或改写代码。 */
export const splitWrapPreview = (original: string, replacement: string): {head: string; tail: string} | null => {
    const selected = original.split('\n');
    const lines = replacement.split('\n');
    if (!selected.length || selected.every(line => !line.trim())) return null;
    const matches: number[] = [];
    for (let start = 1; start + selected.length < lines.length; start++) {
        if (selected.every((line, index) => line.trimStart() === lines[start + index].trimStart())) matches.push(start);
    }
    if (matches.length !== 1) return null;
    const start = matches[0];
    const head = lines.slice(0, start).join('\n');
    const tail = lines.slice(start + selected.length).join('\n');
    return head.trim() && tail.trim() ? {head, tail} : null;
};
