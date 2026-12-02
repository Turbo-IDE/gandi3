/**
 * Gandi 代码文件（JS / Python / GLSL / JSON / 扩展）的逐字协同（阶段 3，REQ-MISC-5）。
 *
 * 文件正文放在 `files/<fileId>` 这个 Y.Text 里；Monaco 的每次编辑按偏移量转成 Y.Text 的
 * 插入 / 删除，别人的改动反过来转成 Monaco 的 pushEditOperations。两个人在同一个文件的不同
 * 地方打字互不干扰，在同一处打字由 Y.Text 按字符排好序。
 *
 * 绑的是文件的 **model**（`files/fileSession` 持有，一个文件一个），不是某个编辑器：同一个文件开在几个
 * 视图里共用一个绑定，视图关掉、换文件都不断线。
 *
 * 换行符：Y.Text 里只有 `\n`，model 也一律是 LF（见 `files/textDiff`）。旧版本写进文档的文本可能带 `\r\n`，
 * 绑上去的时候把 `\r` 删掉 —— 只删 `\r` 这个字符，不整篇重写：几个人同时做这件事，删的是同样的字符，
 * 合并后不会重复内容。model 和 Y.Text 的偏移因此永远一一对应；以前对不上的时候（混合换行符的文件），
 * 别人每打一个字，本机就插错位置、再被整篇重设一遍，光标回到最前面，两边文字还会错位。
 *
 * 为什么不用 y-monaco：它要把 Monaco 当 ESM 模块整个拉进来，这里的 Monaco 是按需
 * 装的（files/monaco.ts）；用到的只是下面这一百行。
 *
 * VM 里那份文件（updateGandiAssetData）照旧由正在编辑的那个人防抖写入 —— 文件的字节
 * 也会作为 gandi.assets 记录的 md5 同步给别人，见 sync/engine 的 gandi 部分。
 */
import * as Y from 'yjs';
import {alignModel} from '@/files/modelEdit';
import {toLf} from '@/files/textDiff';
import {LOCAL} from './engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const fileText = (doc: Y.Doc, fileId: string): Y.Text => {
    const files = doc.getMap<Y.Text>('files');
    let text = files.get(fileId);
    if (!text) {
        text = new Y.Text();
        doc.transact(() => files.set(fileId, text!), LOCAL);
    }
    return text;
};

/**
 * 把一个文件的 model 绑到它的 Y.Text 上。`initial` 是 VM 里这个文件现在的内容：
 * 文档里还没有这个文件时拿它起头；已经有了就以文档为准（它可能比 VM 里的新）。
 *
 * model 必须是 LF（`model.setEOL(LF)`）。返回解绑函数。
 */
export const bindMonaco = (model: Any, text: Y.Text, initial: string, readOnly: () => boolean): (() => void) => {
    const doc = text.doc!;
    let muted = false;
    let disposed = false;

    const initialLf = toLf(initial);
    if (text.length === 0 && initialLf) {
        doc.transact(() => text.insert(0, initialLf), LOCAL);
    }

    /** 文档里的 `\r` 一个个删掉（从后往前，偏移不受影响）。没权限写就不动，靠 align 兜底。 */
    const scrub = (): void => {
        if (readOnly()) {
            return;
        }
        const raw = text.toString();
        if (!raw.includes('\r')) {
            return;
        }
        doc.transact(() => {
            for (let i = raw.lastIndexOf('\r'); i !== -1; i = raw.lastIndexOf('\r', i - 1)) {
                text.delete(i, 1);
                if (i === 0) {
                    break;
                }
            }
        }, LOCAL);
    };

    /**
     * 把 model 对齐到文档里的内容，只改不同的那一段：光标、选区、折叠、撤销栈都留着。
     * 用在三处：刚绑上、没权限的人想改、以及远端改动套完之后对不上时兜底。
     */
    const align = (): void => {
        muted = true;
        try {
            alignModel(model, toLf(text.toString()));
        } finally {
            muted = false;
        }
    };

    scrub();
    align();

    const onLocal = model.onDidChangeContent((e: Any) => {
        if (muted || disposed) {
            return;
        }
        if (readOnly()) {
            // 没权限：改回去
            align();
            return;
        }
        // 按偏移从大到小应用，前面的不影响后面的偏移
        const changes = [...e.changes].sort((a: Any, b: Any) => b.rangeOffset - a.rangeOffset);
        doc.transact(() => {
            for (const c of changes) {
                if (c.rangeLength > 0) {
                    text.delete(c.rangeOffset, c.rangeLength);
                }
                if (c.text) {
                    text.insert(c.rangeOffset, c.text);
                }
            }
        }, LOCAL);
    });

    const onRemote = (event: Y.YTextEvent, tr: Y.Transaction): void => {
        if (tr.origin === LOCAL || disposed) {
            return;
        }
        // delta 是相对"改动前"的文本：retain / delete 在旧文本里往前走，insert 不走
        const edits: Any[] = [];
        let index = 0;
        for (const op of event.delta) {
            if (op.retain) {
                index += op.retain;
            } else if (op.insert) {
                const pos = model.getPositionAt(index);
                edits.push({range: {startLineNumber: pos.lineNumber, startColumn: pos.column, endLineNumber: pos.lineNumber, endColumn: pos.column}, text: op.insert as string});
            } else if (op.delete) {
                const start = model.getPositionAt(index);
                const end = model.getPositionAt(index + op.delete);
                edits.push({range: {startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column}, text: ''});
                index += op.delete;
            }
        }
        // 上面的位置都是按"改动前"的文本算的：一次 pushEditOperations 同时应用，Monaco 自己换算
        muted = true;
        try {
            model.pushEditOperations([], edits.map(e => ({...e, forceMoveMarkers: true})), () => null);
        } finally {
            muted = false;
        }
        // 老版本的人写进来的文本可能带 \r：先清掉，再看有没有对不上的。
        scrub();
        // 兜底：换算出了偏差（比如没权限清 \r）就按最小改动对齐，不整篇重设。
        align();
    };
    text.observe(onRemote);
    return () => {
        disposed = true;
        onLocal.dispose();
        text.unobserve(onRemote);
    };
};
