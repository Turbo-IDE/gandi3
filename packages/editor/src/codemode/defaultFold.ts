import type {editor} from 'monaco-editor';
import type {PageDoc} from './pageDoc';

/** 仅初始化新视图；恢复的 folding state 是用户选择，不在后续同步时重置。 */
export const foldInitialDeclarations = async (view: editor.IStandaloneCodeEditor, doc: PageDoc): Promise<void> => {
    if (view.getModel() !== doc.model) return;
    const lines = doc.segments.filter(segment => segment.kind === 'decl')
        .map(segment => doc.rangeOf(segment))
        .filter(range => range && range.endLineNumber > range.startLineNumber)
        .map(range => range!.startLineNumber - 1);
    if (!lines.length) return;
    try {
        await view.getAction('editor.fold')?.run({levels: 1, direction: 'down', selectionLines: lines});
    } catch {
        // 已销毁/尚未就绪的视图不影响代码生成与编辑。
    }
};
