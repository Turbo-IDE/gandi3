/**
 * 别人在这个代码文件里的光标和选区，画在 Monaco 里。
 *
 * 位置存成 Y.Text 的相对位置（跟着字走，别人在前面插字时不会漂），放在在线状态
 * （awareness）的 `fileCursor` 里；服务端只转发在线状态，不用知道这个字段。名字和颜色
 * 沿用协作头像的那一套，所以一个人在树里、顶栏、编辑器里始终是同一个颜色。
 *
 * 选区用 decoration 画（跟着文字走、不用自己算坐标），光标上方的名牌用 content widget。
 */
import * as Y from 'yjs';
import {collabPresence, collabSync} from '../session';
import {fileText} from './text';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Wire {
    file: string;
    anchor: Any;
    head: Any;
}

/** 选区太长就不发了：整份文件被全选时每个人的编辑器都要画一大片，没有意义。 */
const MAX_SELECTION = 20000;

/** 每种颜色注入一次样式，返回类名前缀。 */
const colourClass = (() => {
    const done = new Set<string>();
    return (colour: string): string => {
        const cls = `gf-rc-${colour.replace('#', '')}`;
        if (!done.has(cls)) {
            done.add(cls);
            const el = document.createElement('style');
            el.textContent = `.${cls}-sel{background:${colour}47}` +
                `.${cls}-caret{border-left:2px solid ${colour};margin-left:-1px}`;
            document.head.appendChild(el);
        }
        return cls;
    };
})();

export const bindFileCursors = (editor: Any, monaco: Any, fileId: string): (() => void) => {
    const sync = collabSync();
    const presence = collabPresence();
    if (!sync || !presence) {
        return () => undefined;
    }
    const doc: Y.Doc = sync.doc;
    const text = fileText(doc, fileId);
    // awareness 在 Presence 里是私有的；这里直接读它的状态，发布走 presence.set。
    const awareness: Any = (presence as Any).awareness;
    const me: number = awareness.clientID;

    const publish = (): void => {
        const model = editor.getModel();
        const sel = editor.getSelection();
        if (!model || !sel) {
            presence.set({fileCursor: null});
            return;
        }
        const a = model.getOffsetAt({lineNumber: sel.selectionStartLineNumber, column: sel.selectionStartColumn});
        const h = model.getOffsetAt({lineNumber: sel.positionLineNumber, column: sel.positionColumn});
        if (Math.abs(a - h) > MAX_SELECTION) {
            presence.set({fileCursor: null});
            return;
        }
        const wire: Wire = {
            file: fileId,
            anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, a)),
            head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, h))
        };
        presence.set({fileCursor: wire});
    };

    let decorations: string[] = [];
    const widgets = new Map<number, Any>();

    const nameTag = (clientId: number, name: string, colour: string): Any => {
        const node = document.createElement('div');
        node.className = 'gf-remote-label';
        node.style.background = colour;
        node.textContent = name;
        const widget = {
            getId: () => `gf-remote-${clientId}`,
            getDomNode: () => node,
            position: null as Any,
            getPosition: () => widget.position,
            allowEditorOverflow: true
        };
        return widget;
    };

    const paint = (): void => {
        const model = editor.getModel();
        if (!model) {
            return;
        }
        const next: Any[] = [];
        const seen = new Set<number>();
        awareness.getStates().forEach((s: Any, clientId: number) => {
            if (clientId === me || !s?.user?.uid || !s.fileCursor || s.fileCursor.file !== fileId) {
                return;
            }
            const peer = presence.getPeers().find(p => p.clientId === clientId);
            if (!peer) {
                return;
            }
            const toIndex = (json: Any): number | null => {
                const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc);
                return abs && abs.type === text ? abs.index : null;
            };
            const a = toIndex(s.fileCursor.anchor);
            const h = toIndex(s.fileCursor.head);
            if (a === null || h === null) {
                return;
            }
            const cls = colourClass(peer.colour);
            const pa = model.getPositionAt(a);
            const ph = model.getPositionAt(h);
            if (a !== h) {
                const from = a < h ? pa : ph;
                const to = a < h ? ph : pa;
                next.push({
                    range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column),
                    options: {className: `${cls}-sel`, stickiness: 1}
                });
            }
            next.push({
                range: new monaco.Range(ph.lineNumber, ph.column, ph.lineNumber, ph.column),
                options: {afterContentClassName: `${cls}-caret`, stickiness: 1}
            });
            // 名牌：停在光标上方（那一行的上面一格）。
            let widget = widgets.get(clientId);
            if (!widget) {
                widget = nameTag(clientId, peer.name, peer.colour);
                widgets.set(clientId, widget);
                editor.addContentWidget(widget);
            }
            widget.position = {
                position: {lineNumber: ph.lineNumber, column: ph.column},
                preference: [monaco.editor.ContentWidgetPositionPreference.ABOVE,
                    monaco.editor.ContentWidgetPositionPreference.BELOW]
            };
            editor.layoutContentWidget(widget);
            seen.add(clientId);
        });
        for (const [clientId, widget] of widgets) {
            if (!seen.has(clientId)) {
                editor.removeContentWidget(widget);
                widgets.delete(clientId);
            }
        }
        decorations = editor.deltaDecorations(decorations, next);
    };

    /*
     * 重画要等到这一轮 Monaco 的改动处理完。
     *
     * 文字变化是在 Monaco 自己的模型变更回调里（bindMonaco 正在把别人的改动套进模型）触发我们的，
     * 这时再调 deltaDecorations，Monaco 会报「递归调用可能泄漏装饰」；两个人快速同时打字时每秒
     * 几十次，控制台刷屏。排到下一个微任务，而且一轮里无论来多少次只画一次。
     */
    let queued = false;
    let disposed = false;
    const repaint = (): void => {
        if (queued || disposed) {
            return;
        }
        queued = true;
        queueMicrotask(() => {
            queued = false;
            if (!disposed) {
                paint();
            }
        });
    };
    // 发布也一样：打字时光标每敲一个键就动一次，合并成一轮一次。
    let publishQueued = false;
    const republish = (): void => {
        if (publishQueued || disposed) {
            return;
        }
        publishQueued = true;
        queueMicrotask(() => {
            publishQueued = false;
            if (!disposed) {
                publish();
            }
        });
    };
    const offSelection = editor.onDidChangeCursorSelection(republish);
    awareness.on('change', repaint);
    // 别人打字、本地打字都会让位置漂：文字变了就重画一遍。
    text.observe(repaint);
    publish();
    paint();
    return () => {
        disposed = true;
        offSelection.dispose();
        awareness.off('change', repaint);
        text.unobserve(repaint);
        editor.deltaDecorations(decorations, []);
        for (const widget of widgets.values()) {
            editor.removeContentWidget(widget);
        }
        widgets.clear();
        presence.set({fileCursor: null});
    };
};
