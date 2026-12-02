import {parse} from 'acorn';

/** 仅转换紧贴表达式语句/if/块之前的普通注释；行尾注释没有可靠积木归属。 */
export const blockCommentFix = (text: string, offset: number): {start: number; end: number; text: string} | null => {
    const comments: Array<{block: boolean; value: string; start: number; end: number}> = [];
    try {
        // 遮装饰器，不改变偏移；只用于定位注释和语句，不编译程序。
        const source = text.replace(/^\s*@[^\n]*/gm, value => value.replace(/[^\n]/g, ' '));
        const ast = parse(source, {ecmaVersion: 2022, onComment: (block, value, start, end) => comments.push({block, value, start, end})});
        const comment = comments.find(item => offset >= item.start && offset <= item.end);
        if (!comment || text.slice(comment.start, comment.start + 3) === '/**') return null;
        const lineStart = text.lastIndexOf('\n', comment.start - 1) + 1;
        if (text.slice(lineStart, comment.start).trim()) return null;
        const stack: unknown[] = [ast];
        let attachable = false;
        while (stack.length) {
            const node = stack.pop();
            if (!node || typeof node !== 'object') continue;
            const item = node as {type?: string; start?: number; [key: string]: unknown};
            if (['ExpressionStatement', 'IfStatement'].includes(item.type ?? '') && typeof item.start === 'number' &&
                item.start >= comment.end && !source.slice(comment.end, item.start).trim()) attachable = true;
            for (const value of Object.values(item)) {
                if (Array.isArray(value)) stack.push(...value);
                else if (value && typeof value === 'object') stack.push(value);
            }
        }
        if (!attachable || comment.value.includes('*/')) return null;
        return {start: comment.start, end: comment.end, text: `/** ${comment.value.trim()} */`};
    } catch { return null; }
};
