/** Lead 接线唯一入口：CodeView 的 doc/model effect 注册，返回清理函数。 */
import type {editor as MonacoEditor, IPosition, IRange} from 'monaco-editor';
import {tokenizer} from 'acorn';
import {dslTokens} from '@/dsl/parser';
import {canEditCode} from './editorState';
import {getSettings} from '@/settings';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import type {PageDoc} from './pageDoc';
import {sourceOf} from './source';
import {fragmentForBlock, installPaletteBridge} from './paletteBridge';
import {installPaletteHover} from './paletteHover';
import {insertionCompiles, planInsertion, planPointerInsertion, type Insertion, type CodeFragment} from './fragment';
import {splitWrapPreview} from './wrapPreview';
import {captureMove, cancelMove, commitMove, restoreMoveSource, type MoveToken} from './moveTransaction';
import './palette.css';

export interface CodeDropTargetOptions {
    editor: MonacoEditor.IStandaloneCodeEditor;
    doc: PageDoc;
    isVisible: () => boolean;
}
interface Target extends CodeDropTargetOptions {
    ghost: HTMLDivElement;
    tail: HTMLDivElement;
    marks: MonacoEditor.IEditorDecorationsCollection;
    dispose: () => void;
}
interface Plan {target: Target; insertion: Insertion; base: number; version: number; fragment: CodeFragment}
interface MoveDrag {move: true; token: MoveToken | null; pending?: Plan}
const isMoveDrag = (value: unknown): value is MoveDrag => !!value && typeof value === 'object' && 'move' in value;
// 一个指针拖动通常发出很多相同 Monaco 落点；只缓存预览，release 始终现查权限/schema/变量。
let previewCache: {target: Target; block: Any; version: number; point: string; move: boolean; value: Plan | null} | null = null;
let fragmentCache: {target: Target; block: Any; version: number; fragment: CodeFragment | null} | null = null;
const targets = new Set<Target>();
let active: Target | null = null;
let releaseBridge: (() => void) | null = null;
let releaseHover: (() => void) | null = null;
let releasePreload: (() => void) | null = null;
// Prepare persisted source drafts before a synchronous pre-unplug MOVE capture.
const installMovePreload = (): (() => void) => {
    let controller: AbortController | null = null, holder: (() => void) | null = null, key = '';
    const reset = (): void => {controller?.abort(); controller = null; holder?.(); holder = null; key = '';};
    const over = (event: PointerEvent): void => {
        if (event.buttons || event.pointerType === 'touch') return;
        const root = event.target instanceof Element ? event.target.closest('.blocklyDraggable') : null;
        if (!root) return;
        const B = (window as Any).Blockly;
        for (const ws of Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[]) {
            if (ws.isFlyout || !ws.getAllBlocks?.(false)?.some((block: Any) => block.getSvgRoot?.() === root)) continue;
            const page = ws.__collabPage;
            const usable = (target: Target): boolean => visible(target) && canEditCode() && !target.editor.getRawOptions().readOnly;
            const destination = active && usable(active) ? active : [...targets].find(usable);
            const sourceTargetId = ws.documentId;
            if (!destination || ws.options?.readOnly || typeof sourceTargetId !== 'string' || typeof page !== 'string' ||
                (page === destination.doc.pageId && sourceTargetId === destination.doc.targetId)) {reset(); return;}
            const nextKey = `${destination.doc.model.uri.toString()}\u0000${sourceTargetId}\u0000${page}`;
            if (nextKey === key) return;
            reset(); key = nextKey;
            const loading = controller = new AbortController();
            void destination.doc.preloadMoveSource(page, loading.signal, sourceTargetId).then(release => {
                if (loading.signal.aborted || key !== nextKey || !usable(destination)) release();
                else holder = release;
            }).catch(() => {if (controller === loading) reset();});
            return;
        }
    };
    document.addEventListener('pointerover', over, true);
    window.addEventListener('blur', reset);
    return () => {reset(); document.removeEventListener('pointerover', over, true); window.removeEventListener('blur', reset);};
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
 type Any = any;
const visible = (target: Target): boolean => getSettings().experimentalCodeMode && target.isVisible() &&
    !!target.editor.getDomNode()?.isConnected && target.editor.getModel() === target.doc.model && !target.doc.model.isDisposed();
const enabled = (): boolean => [...targets].some(visible);
const hide = (): void => {
    for (const target of targets) { target.ghost.hidden = true; target.tail.hidden = true; target.marks.clear(); }
};
const clear = (): void => { hide(); previewCache = null; fragmentCache = null; };
const atPointer = (x: number, y: number): Target | null => {
    const hit = document.elementsFromPoint(x, y).find(node => !node.closest('.blocklyDragSurface, .blocklyBlockDragSurface, .cm-palette-ghost'));
    if (!hit || hit.closest('[role="dialog"], .monaco-hover, .suggest-widget, .cm-diagnostics, button')) return null;
    for (const target of targets) if (visible(target) && target.editor.getDomNode()?.contains(hit)) return target;
    return null;
};
const rangeAt = (target: Target, start: number, end: number): IRange => {
    const a = target.doc.model.getPositionAt(start), b = target.doc.model.getPositionAt(end);
    return {startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column};
};

const pointerRange = (target: Target, position: IPosition): {start: IPosition; end?: IPosition} => {
    const selection = target.editor.getSelection();
    if (selection && !selection.isEmpty()) {
        const offset = target.doc.model.getOffsetAt(position);
        if (offset >= target.doc.model.getOffsetAt(selection.getStartPosition()) &&
            offset <= target.doc.model.getOffsetAt(selection.getEndPosition())) {
            return {start: selection.getStartPosition(), end: selection.getEndPosition()};
        }
    }
    return {start: position};
};
const refused = (target: Target): string => target.editor.getSelection()?.isEmpty() === false ?
    t('不支持此选区：包裹仅限同一已同步脚本中的完整语句；请选择有空主体的 C 形积木') :
    t('此处不能插入积木；请选择合法语句边界或表达式槽');

/** Preview/staging only: the MOVE backend re-proves the gap, locks and canonical token text. */
const frameWhitespace = (doc: PageDoc, frame: PageDoc['segments'][number], offset: number): boolean => {
    const range = doc.rangeOf(frame), text = doc.textOf(frame);
    if (!range || text !== frame.text) return false;
    const base = doc.model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn});
    try {
        // Conservatively strip only a proven metadata-only prefix. dslTokens validates
        // decorators; Acorn keeps title strings/comments atomic and suffix offsets exact.
        dslTokens(text);
        const start = /\bframe\s*\(/.exec(text)?.index;
        if (start === undefined) return false;
        const prefix = JSON.parse(dslTokens(text.slice(0, start))) as unknown[][];
        if (prefix.some(token => token[0] !== 'decorator')) return false;
        const tokens = [...tokenizer(text.slice(start), {ecmaVersion: 2022})];
        const opening = tokens.find(token => token.type.label === '{');
        const closings = tokens.filter(token => token.type.label === '}');
        const closing = closings[closings.length - 1];
        if (!opening || !closing) return false;
        let left = base + start + opening.end, right = base + start + closing.start;
        if (offset < left || offset >= right) return false;
        for (const child of doc.segments.filter(item => item.frameId === frame.topId)) {
            const span = doc.rangeOf(child);
            if (!span) return false;
            const start = doc.model.getOffsetAt({lineNumber: span.startLineNumber, column: span.startColumn});
            const end = doc.model.getOffsetAt({lineNumber: span.endLineNumber, column: span.endColumn});
            if (offset >= start && offset <= end) return false;
            if (end < offset) left = Math.max(left, end);
            if (start > offset) right = Math.min(right, start);
        }
        return /^\s*$/.test(doc.model.getValue().slice(left, right));
    } catch { return false; }
};
const plan = (target: Target, block: Any, position: IPosition, selectionEnd?: IPosition, preview = false, move = false, pointer = false): Plan | null => {
    if (!visible(target) || !canEditCode() || target.doc.broken || (target.editor.getSelections()?.length ?? 0) > 1) return null;
    const {doc} = target, model = doc.model;
    let absoluteStart = model.getOffsetAt(position), absoluteEnd = selectionEnd ? model.getOffsetAt(selectionEnd) : absoluteStart;
    const selected = absoluteEnd > absoluteStart;
    // Whole-line selections commonly end at column 1 after the segment. Keep that whitespace outside the edit.
    if (selected) {
        const selection = model.getValue().slice(absoluteStart, absoluteEnd);
        absoluteStart += /^\s*/.exec(selection)![0].length;
        absoluteEnd -= /\s*$/.exec(selection)![0].length;
        if (absoluteEnd <= absoluteStart) return null;
    }
    const segment = doc.segmentAt(model.getPositionAt(absoluteStart));
    const frameGap = !!segment && segment.kind === 'frame' && move && !selected && frameWhitespace(doc, segment, absoluteStart);
    if (segment && !frameGap && (segment.kind !== 'script' || doc.lockedReason(segment) || doc.stateOf(segment) !== 'synced')) return null;
    // Wrap stays within one synced script; planWrap also proves no frame wrapper is captured.
    if (selected && (!segment || doc.segmentAt(model.getPositionAt(absoluteEnd)) !== segment)) return null;
    const cached = preview && fragmentCache?.target === target && fragmentCache.block === block && fragmentCache.version === model.getVersionId();
    const fragment = cached ? fragmentCache!.fragment : fragmentForBlock(block, doc);
    if (preview && !cached) fragmentCache = {target, block, version: model.getVersionId(), fragment};
    const source = sourceOf(doc.targetId, doc.pageId);
    if (!fragment || !source?.schema) return null;
    if (frameGap) {
        if (fragment.kind === 'expression' || !fragment.text.trim()) return null;
        // Never feed the readonly frame wrapper to planInsertion or the snippet COPY writer.
        return {target, base: 0, version: model.getVersionId(), fragment,
            insertion: {start: absoluteStart, end: absoluteStart, text: fragment.text, snippet: fragment.snippet}};
    }
    const range = segment && doc.rangeOf(segment);
    const base = range ? model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn}) : 0;
    const text = segment ? doc.textOf(segment) : model.getValue();
    const start = absoluteStart - base;
    const end = absoluteEnd - base;
    const declarations = segment ? doc.segments.filter(item => item.kind === 'decl').map(item => doc.textOf(item)).join('\n') : '';
    const insertion = (pointer ? planPointerInsertion : planInsertion)(text, start, fragment, end, source.schema, declarations);
    if (!insertion) return null;
    // 空白 gap 必须不碰任何声明/框/只读脚本；编译校验整页时有坏段则拒绝。
    if (!segment && doc.segments.some(item => ['error', 'conflict', 'dirty'].includes(doc.stateOf(item)))) return null;
    if (range && (insertion.start < 0 || insertion.end > text.length)) return null;
    if (!insertionCompiles(text, insertion, source.schema, source.compile, declarations,
        segment ? {base: source.blocks, baseComments: source.comments, topId: segment.topId} : {})) return null;
    return {target, insertion, base, version: model.getVersionId(), fragment};
};
const insert = (value: Plan): boolean => {
    const {target, insertion, base, version} = value;
    if (!visible(target) || !canEditCode() || target.doc.model.getVersionId() !== version) return false;
    // Monaco 自带 SnippetController2，使用 insert 而非 executeEdits 冒充 Tab 槽。
    const snippets = target.editor.getContribution('snippetController2') as {insert?: (text: string, options?: object) => void} | null;
    if (!snippets?.insert) return false;
    target.editor.focus();
    active = target;
    target.editor.setSelection(rangeAt(target, base + insertion.start, base + insertion.end));
    snippets.insert(insertion.snippet, {undoStopBefore: true, undoStopAfter: true, adjustWhitespace: false});
    return true;
};
const show = (target: Target, position: IPosition | null, value: Plan | null): void => {
    hide();
    const range = value ? rangeAt(target, value.base + value.insertion.start, value.base + value.insertion.end) : null;
    const landing = range ? {lineNumber: range.startLineNumber, column: range.startColumn} : position;
    const root = target.editor.getDomNode(), point = landing && target.editor.getScrolledVisiblePosition(landing);
    if (!root || !point) return;
    if (value && range) {
        const replacing = value.insertion.end > value.insertion.start;
        target.marks.set([{range, options: replacing ? {
            className: value.fragment.kind === 'expression' ? 'cm-drop-expression' : 'cm-drop-wrap',
            stickiness: 1
        } : {beforeContentClassName: 'cm-drop-boundary', stickiness: 1}}]);
    }
    const box = root.getBoundingClientRect();
    const ghost = target.ghost;
    ghost.classList.toggle('is-invalid', !value);
    ghost.textContent = value ? value.insertion.text : refused(target);
    ghost.style.left = `${box.left + point.left}px`;
    ghost.style.top = `${box.top + point.top}px`;
    ghost.style.maxWidth = `${Math.max(120, box.right - box.left - 30)}px`;
    ghost.hidden = false;
    if (value && range && value.fragment.kind !== 'expression' && value.insertion.end > value.insertion.start) {
        const original = target.doc.model.getValueInRange(range);
        const parts = splitWrapPreview(original, value.insertion.text);
        const end = target.editor.getScrolledVisiblePosition({lineNumber: range.endLineNumber, column: range.endColumn});
        if (parts && end) {
            ghost.textContent = parts.head;
            ghost.style.top = `${Math.max(box.top, box.top + point.top - ghost.getBoundingClientRect().height)}px`;
            target.tail.textContent = parts.tail;
            target.tail.style.left = `${box.left + point.left}px`;
            target.tail.style.maxWidth = ghost.style.maxWidth;
            target.tail.hidden = false;
            target.tail.style.top = `${Math.max(box.top, Math.min(box.top + end.top + end.height,
                box.bottom - target.tail.getBoundingClientRect().height))}px`;
        }
    }
};

export const registerCodeDropTarget = (options: CodeDropTargetOptions): (() => void) => {
    const ghost = document.createElement('div');
    ghost.className = 'cm-palette-ghost';
    ghost.hidden = true;
    ghost.setAttribute('aria-hidden', 'true');
    const tail = ghost.cloneNode(false) as HTMLDivElement;
    tail.classList.add('cm-palette-tail');
    document.body.append(ghost, tail);
    const target: Target = {...options, ghost, tail, marks: options.editor.createDecorationsCollection(), dispose: () => undefined};
    const content = options.doc.model.onDidChangeContent(() => {
        if (previewCache?.target === target || !ghost.hidden) clear();
    });
    const scroll = options.editor.onDidScrollChange(() => {
        if (!ghost.hidden) clear();
    });
    targets.add(target);
    if (!releaseHover) releaseHover = installPaletteHover(() => active && visible(active) ? active.doc : null);
    if (!releasePreload) releasePreload = installMovePreload();
    const focus = options.editor.onDidFocusEditorWidget(() => { active = target; });
    if (options.editor.hasWidgetFocus()) active = target;
    if (!releaseBridge) releaseBridge = installPaletteBridge({enabled, clear,
        begin(block, event) {
            if (!event?.altKey || block?.workspace?.isFlyout) return undefined;
            return {move: true, token: block?.temporaryBatchElements ? null : captureMove(block)} satisfies MoveDrag;
        },
        restoreSource(value, block, coordinate) {
            return !isMoveDrag(value) || restoreMoveSource(value.token, block, coordinate);
        },
        cancel(value) {if (isMoveDrag(value)) cancelMove(value.token);},
        afterRestore(value) {
            if (!isMoveDrag(value)) return;
            const pending = value.pending;
            if (!pending || !visible(pending.target) || pending.target.doc.model.getVersionId() !== pending.version) {
                cancelMove(value.token); return;
            }
            const result = commitMove(value.token, pending.target.doc, {
                start: pending.base + pending.insertion.start, end: pending.base + pending.insertion.end,
                text: pending.fragment.kind === 'expression' ? pending.fragment.text.trim() : pending.insertion.text});
            if (!result.ok) toast.info(t('此处暂不能安全移动积木，原积木已保留：{reason}', {reason: result.error}));
        },
        hover(block, x, y, token) {
            const current = atPointer(x, y);
            if (!current) { clear(); return false; }
            const position = current.editor.getTargetAtClientPoint(x, y)?.position ?? null;
            const span = position ? pointerRange(current, position) : null;
            const point = span ? `${span.start.lineNumber}:${span.start.column}-${span.end?.lineNumber}:${span.end?.column}` : '';
            const move = isMoveDrag(token) && !!token.token;
            const cached = previewCache?.target === current && previewCache.block === block &&
                previewCache.version === current.doc.model.getVersionId() && previewCache.point === point && previewCache.move === move;
            const value = cached ? previewCache!.value : span ? plan(current, block, span.start, span.end, true, move, true) : null;
            if (!cached) previewCache = {target: current, block, version: current.doc.model.getVersionId(), point, move, value};
            show(current, position, value);
            return true; // owns illegal positions too: release must never land/deletes Blockly blocks here.
        },
        drop(block, x, y, move) {
            const current = atPointer(x, y);
            clear();
            if (!current) return false;
            const position = current.editor.getTargetAtClientPoint(x, y)?.position;
            const span = position ? pointerRange(current, position) : null;
            const value = span ? plan(current, block, span.start, span.end, false, isMoveDrag(move) && !!move.token, true) : null;
            if (isMoveDrag(move)) {
                if (value && move.token) move.pending = value;
                else {cancelMove(move.token); toast.info(refused(current));}
                return true;
            }
            if (!value || !insert(value)) toast.info(refused(current));
            return true;
        },
        click(block) {
            if (!active || !visible(active)) return false;
            const selection = active.editor.getSelection();
            const position = selection?.getStartPosition() ?? active.editor.getPosition();
            const value = position ? plan(active, block, position, selection?.getEndPosition()) : null;
            if (!value || !insert(value)) toast.info(refused(active));
            return true; // plain palette click does not unexpectedly run when insertion is refused.
        }
    });
    let disposed = false;
    target.dispose = () => {
        if (disposed) return;
        disposed = true;
        focus.dispose();
        content.dispose();
        scroll.dispose();
        if (previewCache?.target === target || fragmentCache?.target === target) clear();
        target.marks.clear();
        ghost.remove();
        tail.remove();
        targets.delete(target);
        if (active === target) active = null;
        if (!targets.size) { releaseBridge?.(); releaseBridge = null; releaseHover?.(); releaseHover = null;
            releasePreload?.(); releasePreload = null; }
    };
    return target.dispose;
};
