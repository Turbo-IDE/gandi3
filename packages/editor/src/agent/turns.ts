/** Full-revision turn checkpoints. Undo is best-effort per-file CAS, never a raw source mutation. */
import {FileError, type VirtualFiles} from './virtualFiles';
interface Checkpoint {
    id: string; path: string; created: boolean; content?: string | Uint8Array; state?: unknown;
    afterRev: string | null;
}
/** sceneOps: scene_edit actions run in this turn (create/delete/move… cannot be undone step by step); restorePoint: the one saved before the first. */
export interface Turn {id: string; title: string; started: number; files: Map<string, Checkpoint>; sceneOps?: string[]; restorePoint?: string}
const lineDiff = (before: string, after: string): {added: string[]; removed: string[]} => {
    const inA = new Map<string, number>();
    for (const line of before.split('\n')) inA.set(line, (inA.get(line) ?? 0) + 1);
    const added: string[] = [];
    for (const line of after.split('\n')) {
        const n = inA.get(line) ?? 0;
        if (n > 0) inA.set(line, n - 1); else added.push(line);
    }
    const removed: string[] = [];
    for (const [line, n] of inA) for (let i = 0; i < n; i++) removed.push(line);
    return {added: added.filter(line => line.trim()), removed: removed.filter(line => line.trim())};
};
const asText = (content: string | Uint8Array): string => {
    if (typeof content === 'string') return content;
    let text = '';
    for (let at = 0; at < content.length; at += 0x8000) text += String.fromCharCode(...content.subarray(at, at + 0x8000));
    return btoa(text);
};
export class TurnLog {
    private turns: Turn[] = [];
    private current: Turn | null = null;
    private counter = 0;
    private seen = new Map<string, {sig: string; text: string | null; path: string}>();
    private cursor = 0;
    private seenReady = false;
    constructor(private readonly files: VirtualFiles) {
        files.observe({before: () => {}, after: change => {
            const turn = this.current ?? this.begin('');
            const receipt = change.receipt;
            let checkpoint = turn.files.get(receipt.before?.id ?? receipt.id);
            if (!checkpoint) {
                checkpoint = {id: receipt.id, path: receipt.before?.path ?? receipt.path,
                    created: !receipt.before, afterRev: receipt.postRev,
                    ...(receipt.before ? {content: receipt.before.content, state: receipt.before.snapshot} : {})};
                turn.files.set(receipt.id, checkpoint);
            } else if (checkpoint.id !== receipt.id) {
                turn.files.delete(checkpoint.id); checkpoint.id = receipt.id; turn.files.set(receipt.id, checkpoint);
            }
            checkpoint.afterRev = receipt.postRev;
            if (receipt.postRev === null) this.seen.delete(receipt.id);
            else this.seen.set(receipt.id, {sig: receipt.postRev, path: receipt.path,
                text: typeof receipt.postContent === 'string' ? receipt.postContent : null});
        }});
    }
    begin(title: string): Turn {
        this.files.assertCurrent();
        const turn: Turn = {id: `turn-${++this.counter}`, title, started: Date.now(), files: new Map()};
        this.turns.push(turn); if (this.turns.length > 20) this.turns.shift(); this.current = turn; return turn;
    }
    /**
     * A scene_edit action is about to change the project. Scene creation, deletion, moves and sharing are not file
     * checkpoints, so the turn cannot undo them one by one: mark the turn (undo_turn then points at restore) and tell the
     * caller whether this is the turn's first one (the caller saves the restore point then).
     */
    noteSceneOperation(action: string): {turnId: string; first: boolean} {
        this.files.assertCurrent();
        const turn = this.current ?? this.begin('');
        const first = !turn.sceneOps?.length;
        (turn.sceneOps ??= []).push(action);
        return {turnId: turn.id, first};
    }
    /** Has this turn already registered a scene operation (and so already saved its restore point)? */
    hasSceneOperation(): boolean {
        return !!this.current?.sceneOps?.length;
    }
    /**
     * Take back the registration of the last scene operation (it failed before the project was touched): undo_turn is
     * not locked by an operation that did not happen. When it was the turn's only one, its restore point goes too.
     */
    forgetSceneOperation(): void {
        const turn = this.current;
        if (!turn?.sceneOps?.length) return;
        turn.sceneOps.pop();
        if (!turn.sceneOps.length) { delete turn.sceneOps; delete turn.restorePoint; }
    }
    /** Remember the restore point saved for this turn's scene operations (listed by list_turns, named by undo_turn). */
    noteRestorePoint(id: string | undefined): void {
        if (this.current && id) this.current.restorePoint = id;
    }
    list(): Array<{turnId: string; title: string; started: string; files: string[]; current: boolean;
        sceneOperations?: string[]; restorePoint?: string; note?: string}> {
        return this.turns.map(turn => ({turnId: turn.id, title: turn.title, started: new Date(turn.started).toISOString(),
            files: [...turn.files.values()].map(item => item.path), current: turn === this.current,
            ...(turn.sceneOps?.length ? {sceneOperations: [...turn.sceneOps],
                ...(turn.restorePoint ? {restorePoint: turn.restorePoint} : {}),
                note: 'Contains scene operations that cannot be undone step by step; use restore with the restore point'} : {})}));
    }
    async undo(turnId?: string, scopedFiles: VirtualFiles = this.files): Promise<{turnId: string; restored: string[];
        removed: string[]; skipped: Array<{path: string; reason: string}>}> {
        scopedFiles.assertCurrent();
        const turn = this.turns[this.turns.length - 1];
        if (!turn) throw new FileError('E_TURN', 'No AI turn to undo');
        if (turnId && turn.id !== turnId) throw new FileError('E_TURN', `Only the latest turn (${turn.id}) can be undone; undo it first`);
        // Scene creation / deletion / moves are not file checkpoints: undoing only the file part would leave a half state.
        if (turn.sceneOps?.length) throw new FileError('E_UNDO_SCENE_OPS', 'This turn contains scene operations (' +
            `${[...new Set(turn.sceneOps)].join(', ')}) that cannot be undone step by step. ` +
            (turn.restorePoint ? `Use restore with restore point ${turn.restorePoint} to roll the whole project back.` :
                'Use list_restore_points and restore to roll the whole project back.') +
            ' In a collaboration room restore is disabled: revert the scene change by hand in the editor, or ask the room owner to restore.',
        undefined, {sceneOperations: [...turn.sceneOps], ...(turn.restorePoint ? {restorePoint: turn.restorePoint} : {}),
            fix: turn.restorePoint ? `restore {id: "${turn.restorePoint}"}` : 'list_restore_points, then restore'});
        const restored: string[] = []; const removed: string[] = [];
        const skipped: Array<{path: string; reason: string}> = [];
        for (const checkpoint of [...turn.files.values()].reverse()) {
            try {
                scopedFiles.assertCurrent();
                if (checkpoint.afterRev === null) {
                    if (!checkpoint.created) throw new FileError('E_UNDO_UNSUPPORTED', 'Deleted entity cannot be safely resurrected', checkpoint.path);
                    continue;
                }
                const options = {observe: false};
                if (checkpoint.created) {await scopedFiles.remove(checkpoint.id, checkpoint.afterRev, options); removed.push(checkpoint.path);}
                else {
                    let result;
                    if (checkpoint.state !== undefined && scopedFiles.source(checkpoint.id)?.restore)
                        result = await scopedFiles.restore(checkpoint.id, checkpoint.state, checkpoint.afterRev, options);
                    else result = await scopedFiles.write(checkpoint.id, asText(checkpoint.content ?? ''), checkpoint.afterRev, options);
                    // An in-place move has to be undone too, with the exact inverse-write revision.
                    if (result.path !== checkpoint.path) result = await scopedFiles.move(result.id, checkpoint.path, result.rev, options);
                    restored.push(checkpoint.path);
                }
                const source = scopedFiles.source(checkpoint.id);
                if (source) {
                    const now = await scopedFiles.read(source.id);
                    this.seen.set(now.id, {sig: now.rev, path: now.path, text: now.encoding === 'utf8' ? now.content : null});
                } else this.seen.delete(checkpoint.id);
            } catch (error) {
                const cause = error as Partial<FileError>;
                skipped.push({path: checkpoint.path, reason: `${cause.code ?? 'E_UNDO'}: ${cause.message ?? String(error)}`});
            }
        }
        this.turns.pop(); if (this.current === turn) this.current = null;
        return {turnId: turn.id, restored, removed, skipped};
    }
    async changesSince(): Promise<{cursor: number; baseline: boolean;
        changed: Array<{id: string; path: string; change: 'added' | 'removed' | 'modified'; added?: string[]; removed?: string[]}>}> {
        const changed: Array<{id: string; path: string; change: 'added' | 'removed' | 'modified'; added?: string[]; removed?: string[]}> = [];
        const present = new Set<string>(); const baseline = !this.seenReady;
        for (const file of this.files.sourceList().filter(item => item.put || item.remove)) {
            present.add(file.id);
            const now = await this.files.read(file.id); const sig = now.rev;
            const text = now.encoding === 'utf8' ? now.content : null; const before = this.seen.get(file.id);
            if (!baseline && (!before || before.path !== now.path ||
                (before.sig !== sig && (text === null || before.text === null || before.text !== text)))) {
                const diff = before?.text != null && text != null ? lineDiff(before.text, text) : undefined;
                changed.push({id: file.id, path: now.path, change: before ? 'modified' : 'added',
                    ...(diff ? {added: diff.added.slice(0, 40), removed: diff.removed.slice(0, 40)} : {})});
            }
            this.seen.set(file.id, {sig, text, path: now.path});
        }
        for (const [id, entry] of [...this.seen]) if (!present.has(id)) {
            if (!baseline) changed.push({id, path: entry.path, change: 'removed'}); this.seen.delete(id);
        }
        this.seenReady = true; return {cursor: ++this.cursor, baseline, changed};
    }
}