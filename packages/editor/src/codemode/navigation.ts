/**
 * 积木 → 代码的位置总线。只让一个当前可见、角色/页匹配的视图响应，不靠全局 editingTarget 猜窗口。
 * 这里只引用 Monaco/PageDoc 类型，搜索入口不会因此提前下载编辑器或打印器。
 */
import type {editor as MonacoEditor, IRange} from 'monaco-editor';
import type {PageDoc, DocSegment} from './pageDoc';
import type {SourceMapEntry} from '@/dsl/compiler';
import {engine, targetById} from '@/vm/engine';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';

export interface CodeNavigationRequest {
    targetId: string;
    blockId: string;
    pageId?: string;
    /** 调用者会自行显示 fallback 时设 false。 */
    notify?: boolean;
}
export type CodeNavigationResult =
    {kind: 'exact'; targetId: string; pageId: string; range: IRange} |
    {kind: 'fallback'; targetId: string; pageId: string; reason: 'unapplied' | 'unmapped' | 'stale'} |
    {kind: 'unavailable'};

export interface MappedBlock {
    blockId: string;
    kind: SourceMapEntry['kind'];
    range: IRange;
}

/** 一次构建后按 id 查询；不接受只读/脏/失败/冲突段的旧映射，也不把越界范围夹到别人的行上。 */
export const syncedCodeLocations = (doc: Pick<PageDoc, 'model' | 'segments' | 'stateOf' | 'rangeOf' | 'stale' | 'broken'>): Map<string, MappedBlock> => {
    const out = new Map<string, MappedBlock>();
    if (doc.stale || doc.broken || doc.model.isDisposed()) return out;
    const ambiguous = new Set<string>();
    for (const segment of doc.segments) {
        if (segment.kind !== 'script' || doc.stateOf(segment) !== 'synced') continue;
        const range = doc.rangeOf(segment);
        if (!range || doc.model.getValueInRange(range) !== segment.text) continue;
        const start = doc.model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn});
        for (const entry of segment.map) {
            if (!entry.id || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) ||
                entry.start < 0 || entry.end <= entry.start || entry.end > segment.text.length) continue;
            const from = doc.model.getPositionAt(start + entry.start);
            const to = doc.model.getPositionAt(start + entry.end);
            const mapped = {blockId: entry.id, kind: entry.kind, range: {startLineNumber: from.lineNumber, startColumn: from.column,
                endLineNumber: to.lineNumber, endColumn: to.column}};
            const prior = out.get(entry.id);
            if (prior && (prior.range.startLineNumber !== from.lineNumber || prior.range.startColumn !== from.column ||
                prior.range.endLineNumber !== to.lineNumber || prior.range.endColumn !== to.column)) ambiguous.add(entry.id);
            else out.set(entry.id, mapped);
        }
    }
    for (const id of ambiguous) out.delete(id);
    return out;
};

/** gutter 不取光标那一列（空白、嵌套范围很容易误中父块），只取真正从这一行开始的语句。 */
export const breakpointAtLine = (locations: ReadonlyMap<string, MappedBlock>, line: number): string | null => {
    const hits = [...locations.values()].filter(item => item.kind === 'statement' && item.range.startLineNumber === line);
    // 同行两条语句没法用一个 gutter 表达：宁可不给断点，不偷偷挑其中一条。
    return hits.length === 1 ? hits[0].blockId : null;
};

/** Smallest synced statement containing the cursor; reporters never become a blocks jump target. */
export const statementAtPosition = (locations: ReadonlyMap<string, MappedBlock>, position: {lineNumber: number; column: number}): string | null => {
    const before = (line: number, column: number): boolean => line < position.lineNumber || line === position.lineNumber && column <= position.column;
    const hits = [...locations.values()].filter(item => item.kind === 'statement' &&
        before(item.range.startLineNumber, item.range.startColumn) && !before(item.range.endLineNumber, item.range.endColumn));
    hits.sort((a, b) => b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn ||
        a.range.endLineNumber - b.range.endLineNumber || a.range.endColumn - b.range.endColumn);
    return hits[0]?.blockId ?? null;
};

interface View {
    editor: MonacoEditor.IStandaloneCodeEditor;
    doc: PageDoc;
    isVisible: () => boolean;
    recent: number;
    flash: (range: IRange) => void;
    clearFlash: () => void;
}
const views = new Set<View>();
let sequence = 0;

export const codeEditorVisible = (editor: MonacoEditor.IStandaloneCodeEditor): boolean => {
    const view = [...views].find(item => item.editor === editor);
    if (view && !view.isVisible()) return false;
    const node = editor.getDomNode();
    if (!node?.isConnected || node.closest('[hidden], [aria-hidden="true"]')) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden';
};

/** Lead 在绑定 doc 的 effect 内登记，model/页变化先卸掉旧登记。返回幂等 dispose。 */
export const registerCodeNavigation = (
    editor: MonacoEditor.IStandaloneCodeEditor, doc: PageDoc, isVisible: () => boolean
): (() => void) => {
    let disposed = false, timer = 0;
    const decorations = editor.createDecorationsCollection();
    const clearFlash = (): void => {
        window.clearTimeout(timer);
        timer = 0;
        decorations.clear();
    };
    const flash = (range: IRange): void => {
        clearFlash();
        if (disposed || doc.model.isDisposed() || editor.getModel() !== doc.model) return;
        decorations.set([{range: {startLineNumber: range.startLineNumber, startColumn: 1,
            endLineNumber: range.startLineNumber, endColumn: 1}, options: {isWholeLine: true, className: 'cm-navigation-flash'}}]);
        timer = window.setTimeout(clearFlash, 1200);
    };
    const view: View = {editor, doc, isVisible, recent: ++sequence, flash, clearFlash};
    views.add(view);
    const touch = (): void => { view.recent = ++sequence; clearFlash(); };
    const subscriptions = [editor.onDidFocusEditorWidget(touch), editor.onMouseDown(touch),
        editor.onKeyDown(clearFlash), editor.onDidChangeModel(clearFlash), editor.onDidChangeModelContent(clearFlash),
        editor.onDidBlurEditorWidget(clearFlash)];
    const node = editor.getDomNode();
    node?.addEventListener('wheel', clearFlash, {passive: true});
    return () => {
        if (disposed) return;
        disposed = true;
        views.delete(view);
        clearFlash();
        node?.removeEventListener('wheel', clearFlash);
        subscriptions.forEach(item => item.dispose());
    };
};

/** 运行中的克隆体共用本体积木，但跨角色/跨场景不能仅按块 id 命中。 */
export const originalCodeTargetId = (targetId: string | null | undefined): string | null => {
    if (!targetId) return null;
    const runtime = engine.vm.runtime;
    const target = targetById(targetId) ?? runtime.getTargetById?.(targetId);
    if (!target) return null;
    if (target.isOriginal !== false) return target.id;
    return target.sprite?.clones?.find((clone: {isOriginal?: boolean}) => clone.isOriginal)?.id ?? null;
};

/** 沿 parent 找实际页，带环保护；调用者传旧 fileId 时也不能选中别页上的同 id。 */
export const codePageOfBlock = (targetId: string, blockId: string): string | null => {
    const target = targetById(targetId);
    const blocks = target?.blocks?._blocks ?? {};
    let block = blocks[blockId];
    if (!block) return null;
    const seen = new Set<string>();
    while (block.parent) {
        if (seen.has(block.id) || !blocks[block.parent]) return null;
        seen.add(block.id);
        block = blocks[block.parent];
    }
    const pages = target.codeFiles;
    const first = pages?.files?.slice().sort((a: {order: number}, b: {order: number}) => a.order - b.order)[0]?.id;
    return pages?.assign?.[block.id] ?? first ?? `main-${targetId}`;
};

const ownsBlock = (segment: DocSegment, blockId: string): boolean =>
    segment.topId === blockId || segment.map.some(entry => entry.id === blockId);

/** 同步请求/返回就是总线：只选一个响应者；fallback 也已经保留在代码视图，调用者不能再跳隐藏 Blockly。 */
export const requestCodeNavigation = (request: CodeNavigationRequest): CodeNavigationResult => {
    const actualPage = codePageOfBlock(request.targetId, request.blockId);
    const pageId = actualPage ?? request.pageId;
    const candidates = [...views].filter(view => view.doc.targetId === request.targetId &&
        (!pageId || view.doc.pageId === pageId) && view.editor.getModel() === view.doc.model && codeEditorVisible(view.editor));
    candidates.sort((a, b) => Number(b.editor.hasWidgetFocus()) - Number(a.editor.hasWidgetFocus()) || b.recent - a.recent);
    const view = candidates[0];
    if (!view) return {kind: 'unavailable'};
    // 显式跳转才现取积木一次，消掉 VM 事件合并窗口中的旧 map；不强制 flush 用户草稿。
    view.doc.refresh();
    const {editor, doc} = view;
    const location = actualPage ? syncedCodeLocations(doc).get(request.blockId) : undefined;
    view.recent = ++sequence;
    views.forEach(item => item.clearFlash());
    editor.getDomNode()?.closest('.dock-cell, .dock-float')?.scrollIntoView({block: 'nearest'});
    editor.focus();
    if (location) {
        editor.setSelection(location.range);
        editor.revealRangeInCenterIfOutsideViewport(location.range);
        view.flash(location.range);
        return {kind: 'exact', targetId: doc.targetId, pageId: doc.pageId, range: location.range};
    }
    const segment = doc.segments.find(item => ownsBlock(item, request.blockId));
    const reason = doc.stale ? 'stale' : segment && doc.stateOf(segment) !== 'synced' ? 'unapplied' : 'unmapped';
    if (request.notify !== false) toast.info(reason === 'unapplied' ?
        t('这段代码未同步，不能精确定位积木；可切到积木视图查看上次版本') :
        t('这块积木没有可用的代码映射；可切到积木视图定位'));
    return {kind: 'fallback', targetId: doc.targetId, pageId: doc.pageId, reason};
};

/** 搜索的 await 等工作区循环中可探测，避免对每一拍都发 fallback toast。 */
export const hasVisibleCodeNavigation = (targetId: string, pageId?: string): boolean =>
    [...views].some(view => view.doc.targetId === targetId && (!pageId || view.doc.pageId === pageId) &&
        view.editor.getModel() === view.doc.model && codeEditorVisible(view.editor));

