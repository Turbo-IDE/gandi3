import {diffEdits} from './textDiff';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 把一个 Monaco model 的内容对齐到 `target`，只改真正不同的几处。
 *
 * 光标、选区、折叠、滚动都留在原处（落在没变的文字里的标记不会动）；编辑进撤销栈，所以外面来的
 * 改动能被撤回。调用方自己负责把「这不是用户打的字」告诉监听内容变化的人（协作绑定、写回器）。
 * 返回有没有改动。
 */
export const alignModel = (model: Any, target: string): boolean => {
    const edits = diffEdits(model.getValue(), target);
    if (edits.length === 0) {
        return false;
    }
    model.pushEditOperations([], edits.map(e => {
        const start = model.getPositionAt(e.offset);
        const end = model.getPositionAt(e.offset + e.remove);
        return {
            range: {
                startLineNumber: start.lineNumber, startColumn: start.column,
                endLineNumber: end.lineNumber, endColumn: end.column
            },
            text: e.insert
        };
    }), () => null);
    return true;
};
