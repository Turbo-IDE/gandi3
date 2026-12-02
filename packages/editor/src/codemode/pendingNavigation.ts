import type {editor as MonacoEditor, IRange} from 'monaco-editor';
import type {DocSegment, PageDoc} from './pageDoc';
import {targetById} from '@/vm/engine';
import {codeEditorVisible, codePageOfBlock, requestCodeNavigation} from './navigation';

export interface PendingCodeLocation {
    doc: PageDoc;
    key: string;
    version: number;
}

// Do not use stateOf alone: revoked write permission labels a retained draft readonly.
const isPending = (doc: PageDoc, segment: DocSegment): boolean => {
    if (segment.kind !== 'script') return false;
    const text = doc.textOf(segment);
    return Boolean(segment.conflict || segment.gone || text !== segment.text ||
        segment.failed !== undefined && segment.failed === text);
};

export const firstPendingCodeLocation = (doc: PageDoc): PendingCodeLocation | null => {
    const target = targetById(doc.targetId);
    if (!target || !target.codeFiles?.files?.some((page: {id: string}) => page.id === doc.pageId) ||
        doc.isDisposed || doc.stale || doc.model.isDisposed()) return null;
    const segment = doc.segments.find(item => isPending(doc, item) && doc.rangeOf(item));
    return segment ? {doc, key: segment.key, version: doc.model.getVersionId()} : null;
};

interface View {
    doc: PageDoc;
    editor: MonacoEditor.IStandaloneCodeEditor;
    visible: () => boolean;
    flash: (range: IRange) => void;
    clear: () => void;
}
const views = new Set<View>();

/** Lazy view attachment only; persistent chrome never imports Monaco or PageDoc at runtime. */
export const registerPendingCodeNavigation = (
    editor: MonacoEditor.IStandaloneCodeEditor, doc: PageDoc, visible: () => boolean
): (() => void) => {
    const decorations = editor.createDecorationsCollection();
    let timer = 0;
    const clear = (): void => { window.clearTimeout(timer); decorations.clear(); };
    const flash = (range: IRange): void => {
        clear();
        decorations.set([{range: {startLineNumber: range.startLineNumber, startColumn: 1,
            endLineNumber: range.startLineNumber, endColumn: 1},
        options: {isWholeLine: true, className: 'cm-navigation-flash'}}]);
        timer = window.setTimeout(clear, 1200);
    };
    const view = {doc, editor, visible, flash, clear};
    views.add(view);
    const subscriptions = [editor.onKeyDown(clear), editor.onMouseDown(clear), editor.onDidChangeModel(clear),
        editor.onDidChangeModelContent(clear), editor.onDidBlurEditorWidget(clear)];
    const node = editor.getDomNode();
    node?.addEventListener('wheel', clear, {passive: true});
    return () => {
        views.delete(view); clear(); decorations.clear();
        subscriptions.forEach(item => item.dispose());
        node?.removeEventListener('wheel', clear);
    };
};

/** Explicit, bounded navigation ticket. Never refresh/flush/recompile a pending model. */
export const requestPendingCodeNavigation = (location: PendingCodeLocation): (() => void) => {
    const {doc, key, version} = location;
    const target = targetById(doc.targetId);
    let canceled = false, frame = 0;
    const deadline = Date.now() + 8000;
    const cancel = (): void => { canceled = true; window.cancelAnimationFrame(frame); };
    const attempt = (): void => {
        if (canceled || Date.now() > deadline || !target || targetById(doc.targetId) !== target ||
            !target.codeFiles?.files?.some((page: {id: string}) => page.id === doc.pageId) ||
            doc.isDisposed || doc.stale || doc.model.isDisposed() || doc.model.getVersionId() !== version) return;
        const segment = doc.segments.find(item => item.key === key);
        const range = segment && isPending(doc, segment) ? doc.rangeOf(segment) : null;
        if (!segment || !range) return;
        const candidates = [...views].filter(view => view.doc === doc && view.visible() &&
            view.editor.getModel() === doc.model && codeEditorVisible(view.editor));
        candidates.sort((a, b) => Number(b.editor.hasWidgetFocus()) - Number(a.editor.hasWidgetFocus()));
        const view = candidates[0];
        if (!view) {frame = window.requestAnimationFrame(attempt); return;}
        // Existing roots still use the shared bus. Dirty maps intentionally return fallback;
        // fresh/gone roots instead use the live tracked model range, never an old source map.
        if (!doc.broken && segment.topId && !segment.fresh && !segment.gone && codePageOfBlock(doc.targetId, segment.topId) === doc.pageId) {
            requestCodeNavigation({targetId: doc.targetId, pageId: doc.pageId, blockId: segment.topId, notify: false});
            if (doc.model.isDisposed() || doc.model.getVersionId() !== version || doc.stale) return;
        }
        views.forEach(item => item.clear());
        view.editor.getDomNode()?.closest('.dock-cell, .dock-float')?.scrollIntoView({block: 'nearest'});
        view.editor.focus();
        view.editor.setSelection(range);
        view.editor.revealRangeInCenterIfOutsideViewport(range);
        view.flash(range);
    };
    // Wait a frame for dock activation, even when the page already has a visible editor.
    frame = window.requestAnimationFrame(attempt);
    return cancel;
};
