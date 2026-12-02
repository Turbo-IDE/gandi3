import type {editor as MonacoEditor, IDisposable, ISelection, IRange} from 'monaco-editor';
import type {DocSegment, SegmentState} from './pageDoc';

/** Hooks bracket synchronous EXTERNAL adoption, including maps and ranges, not local typing.
 * Begin must run before changing segment metadata; end after all metadata/model changes.
 * PageDoc's onSegmentsChanged alone is too late to capture the old statement identity.
 */
export interface CursorAnchorDoc {
    readonly model: MonacoEditor.ITextModel;
    readonly segments: readonly DocSegment[];
    rangeOf(segment: DocSegment): IRange | null;
    stateOf(segment: DocSegment): SegmentState;
    onWillExternalUpdate?(listener: () => void): (() => void) | IDisposable;
    onDidExternalUpdate?(listener: (version: number) => void): (() => void) | IDisposable;
}

export interface CursorAnchor extends IDisposable {
    /** Call immediately before a synchronous external update, never before local edits. */
    capture(): boolean;
    /** Pass the version produced by that update, immediately after its maps/ranges settle. */
    restore(expectedVersion: number): boolean;
    cancel(): void;
}

interface Statement {id: string; start: number; end: number}
interface PointAnchor {id: string; within: number; fallback: number}
interface Saved {
    version: number;
    selections: Array<{anchor: PointAnchor; active: PointAnchor}>;
}
const bounded = (value: number, length: number): number => Math.max(0, Math.min(value, length));

/** Per-editor selection anchors; uses only public Monaco model/cursor APIs. No timers. */
export function attachCursorAnchor(
    editor: MonacoEditor.ICodeEditor, doc: CursorAnchorDoc, isCurrent: () => boolean
): CursorAnchor {
    let disposed = false;
    let restoring = false;
    let saved: Saved | null = null;
    const subscriptions: Array<(() => void) | IDisposable> = [];
    const current = (): boolean => !disposed && isCurrent() && !doc.model.isDisposed() && editor.getModel() === doc.model;

    const statements = (): Statement[] => {
        const result: Statement[] = [];
        const length = doc.model.getValueLength();
        const counts = new Map<string, number>();
        for (const segment of doc.segments) {
            if (segment.kind !== 'script' || !segment.topId || segment.fresh || segment.gone || doc.stateOf(segment) !== 'synced') continue;
            const range = doc.rangeOf(segment);
            if (!range || doc.model.getValueInRange(range) !== segment.text) continue;
            const start = doc.model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn});
            const end = doc.model.getOffsetAt({lineNumber: range.endLineNumber, column: range.endColumn});
            if (start < 0 || end > length || end - start !== segment.text.length) continue;
            for (const entry of segment.map) {
                if (entry.kind !== 'statement' || !entry.id || !Number.isInteger(entry.start) || !Number.isInteger(entry.end) ||
                    entry.start < 0 || entry.end <= entry.start || entry.end > end - start) continue;
                counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
                result.push({id: entry.id, start: start + entry.start, end: start + entry.end});
            }
        }
        // Ambiguous identities are not an anchor. Smallest statement wins inside C-shaped bodies.
        return result.filter(entry => counts.get(entry.id) === 1).sort((a, b) =>
            (a.end - a.start) - (b.end - b.start) || b.start - a.start);
    };
    const cancel = (): void => {saved = null;};
    const capture = (): boolean => {
        cancel();
        if (!current()) return false;
        const selections = editor.getSelections();
        if (!selections?.length) return false;
        const entries = statements();
        const point = (lineNumber: number, column: number): PointAnchor | null => {
            const offset = doc.model.getOffsetAt({lineNumber, column});
            const entry = entries.find(item => item.start <= offset && offset <= item.end);
            return entry ? {id: entry.id, within: offset - entry.start, fallback: offset} : null;
        };
        const anchors: Saved['selections'] = [];
        for (const selection of selections) {
            const anchor = point(selection.selectionStartLineNumber, selection.selectionStartColumn);
            const active = point(selection.positionLineNumber, selection.positionColumn);
            // Do not reinterpret dirty text, whitespace or an unmapped endpoint as a statement.
            if (!anchor || !active) return false;
            anchors.push({anchor, active});
        }
        saved = {version: doc.model.getVersionId(), selections: anchors};
        return true;
    };
    const restore = (expectedVersion: number): boolean => {
        const snapshot = saved;
        cancel(); // One-shot, including stale or failed attempts.
        if (!snapshot || !current() || !Number.isInteger(expectedVersion) ||
            expectedVersion !== doc.model.getVersionId() || expectedVersion < snapshot.version) return false;
        if (expectedVersion === snapshot.version) return false;
        const entries = new Map(statements().map(entry => [entry.id, entry]));
        const length = doc.model.getValueLength();
        const point = (anchor: PointAnchor) => {
            const entry = entries.get(anchor.id);
            // Deleted statements fall back to their old absolute position, bounded to the new document.
            const offset = entry ? entry.start + bounded(anchor.within, entry.end - entry.start) : bounded(anchor.fallback, length);
            return doc.model.getPositionAt(offset);
        };
        const selections: ISelection[] = snapshot.selections.map(selection => {
            const anchor = point(selection.anchor);
            const active = point(selection.active);
            const forward = anchor.lineNumber < active.lineNumber || (anchor.lineNumber === active.lineNumber && anchor.column <= active.column);
            const start = forward ? anchor : active;
            const end = forward ? active : anchor;
            return {selectionStartLineNumber: anchor.lineNumber, selectionStartColumn: anchor.column,
                positionLineNumber: active.lineNumber, positionColumn: active.column,
                startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column};
        });
        restoring = true;
        try {editor.setSelections(selections, 'cursorAnchor');} finally {restoring = false;}
        return true;
    };
    subscriptions.push(editor.onDidChangeCursorSelection(event => {
        if (disposed || restoring || !saved) return;
        // Public CursorChangeReason: ContentFlush=1, RecoverFromMarkers=2. Only model-driven
        // recovery at a newer version is allowed; explicit gestures, paste and undo cancel.
        if ((event.reason !== 1 && event.reason !== 2) || event.modelVersionId <= saved.version) cancel();
    }));
    subscriptions.push(editor.onDidChangeModel(cancel));
    const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        cancel();
        for (const subscription of subscriptions.splice(0)) {
            if (typeof subscription === 'function') subscription(); else subscription.dispose();
        }
    };
    subscriptions.push(editor.onDidDispose(dispose));
    subscriptions.push(doc.model.onWillDispose(dispose));
    // Do not attach just one half: an after-only subscription cannot safely infer a capture.
    if (doc.onWillExternalUpdate && doc.onDidExternalUpdate) {
        subscriptions.push(doc.onWillExternalUpdate(() => {capture();}));
        subscriptions.push(doc.onDidExternalUpdate(version => {restore(version);}));
    }
    return {capture, restore, cancel, dispose};
}
