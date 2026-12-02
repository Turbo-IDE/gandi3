/** Public Monaco history primitives for a linked whole-procedure transaction.
 * These never clear/rewrite native history. The caller MUST suppress model observers while
 * probing, walking or restoring; the backend must stage VM/model state before publication.
 * Generated canonical caller edits may add a native unit: probe again before publishing.
 */
/** Public ITextModel surface; native undo/redo exist at runtime but not in its declarations. */
export interface ProcedureHistorySource {
    getValue(): string;
    getAlternativeVersionId(): number;
    pushStackElement(): void;
}
export interface ProcedureHistoryModel extends ProcedureHistorySource {
    undo(): unknown;
    redo(): unknown;
}
export interface ProcedureHistoryState {
    readonly text: string;
    readonly version: number;
}
export interface ProcedureHistory {
    /** In native redo order, including both baseline and edited/canonical endpoints. */
    readonly states: readonly ProcedureHistoryState[];
}
const stateOf = (model: ProcedureHistoryModel): ProcedureHistoryState => ({
    text: model.getValue(), version: model.getAlternativeVersionId()
});
const fits = (model: ProcedureHistoryModel, state: ProcedureHistoryState): boolean =>
    model.getAlternativeVersionId() === state.version && model.getValue() === state.text;
const fail = (message: string): never => {throw new Error(`procedure history: ${message}`);};
/** Fail before closing/traversing history when this Monaco runtime lacks either capability. */
function assertProcedureHistoryModel(model: ProcedureHistorySource): asserts model is ProcedureHistoryModel {
    const native = model as ProcedureHistorySource & Partial<Pick<ProcedureHistoryModel, 'undo' | 'redo'>>;
    if (typeof native.undo !== 'function' || typeof native.redo !== 'function') {
        fail('native undo/redo unsupported');
    }
}
const step = (model: ProcedureHistoryModel, direction: 'undo' | 'redo'): void => {
    const result = model[direction]();
    if (result && typeof (result as {then?: unknown}).then === 'function') {
        fail('asynchronous native history unsupported');
    }
};

/** Bounded, read-back-proven baseline lookup. Every traversed unit is restored with redo,
 * even when the baseline is absent. Only text+alternative version are used; no Monaco internals.
 * The baseline must be the canonical PRE-transaction whole page, not just a replaced segment.
 * It is safe to reject when older native history was trimmed: no user edit is discarded.
 */
export const probeProcedureHistory = (model: ProcedureHistorySource, baseline: string,
    maxSteps = 128): ProcedureHistory => {
    assertProcedureHistoryModel(model);
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 1024) return fail('invalid history bound');
    model.pushStackElement();
    const descending: ProcedureHistoryState[] = [stateOf(model)];
    let found = descending[0].text === baseline;
    let problem: unknown;
    try {
        for (let count = 0; !found && count < maxSteps; count++) {
            const previous = descending[descending.length - 1];
            step(model, 'undo');
            const next = stateOf(model);
            if (next.version === previous.version) {
                if (next.text !== previous.text) fail('text changed without native version');
                break;
            }
            descending.push(next);
            found = next.text === baseline;
        }
    } catch (error) {problem = error;}
    // Restore all traversed units, not merely one. Never push an edit over the redo tail.
    for (let index = descending.length - 2; index >= 0; index--) {
        step(model, 'redo');
        if (!fits(model, descending[index])) return fail('probe restore readback mismatch');
    }
    if (!fits(model, descending[0])) return fail('probe endpoint restore mismatch');
    if (problem) throw problem;
    if (!found) return fail('canonical baseline unavailable within native history bound');
    return Object.freeze({states: Object.freeze(descending.reverse().map(state => Object.freeze(state)))});
};

/** Recognize only the FIRST native event leaving a linked endpoint, not an unrelated edit.
 * Feed this to PageDoc's undo/redo content hook before normal flush. An owner with N typing
 * units (plus a generated canonical unit) is therefore still one linked VM transaction.
 */
export const startsProcedureHistoryReplay = (model: ProcedureHistorySource, history: ProcedureHistory,
    forward: boolean): boolean => {
    assertProcedureHistoryModel(model);
    const states = history.states;
    return states.length > 1 && fits(model, states[forward ? 1 : states.length - 2]);
};

/** Complete a tagged replay from an endpoint OR its first native undo/redo intermediate.
 * Returns a checkpoint for exact restoration if union verification/permission fails.
 * Native unit readbacks are checked at every step; arbitrary intermediate edits are refused.
 */
export const walkProcedureHistory = (model: ProcedureHistorySource, history: ProcedureHistory,
    forward: boolean): ProcedureHistoryState => {
    assertProcedureHistoryModel(model);
    const states = history.states;
    const start = states.findIndex(state => fits(model, state));
    const end = forward ? states.length - 1 : 0;
    if (start < 0 || !states.length) return fail('native history changed');
    const checkpoint = states[start];
    let current = start;
    try {
        while (current !== end) {
            const next = current + (forward ? 1 : -1);
            step(model, forward ? 'redo' : 'undo');
            if (!fits(model, states[next])) fail('native replay readback mismatch');
            current = next;
        }
        return checkpoint;
    } catch (error) {
        // A native step may have moved even when readback failed: locate exact known state.
        restoreProcedureHistory(model, history, checkpoint);
        throw error;
    }
};

/** Restore an exact capture after a failed staged union; never substitute setValue/pushEdits.
 * Caller restores segment/declaration/decoration metadata separately, while observers stay quiet.
 */
export const restoreProcedureHistory = (model: ProcedureHistorySource, history: ProcedureHistory,
    checkpoint: ProcedureHistoryState): void => {
    assertProcedureHistoryModel(model);
    const states = history.states;
    let current = states.findIndex(state => fits(model, state));
    const destination = states.findIndex(state => state.version === checkpoint.version && state.text === checkpoint.text);
    if (current < 0 || destination < 0) return fail('rollback native history changed');
    while (current !== destination) {
        const next = current + (destination > current ? 1 : -1);
        step(model, destination > current ? 'redo' : 'undo');
        if (!fits(model, states[next])) return fail('rollback readback mismatch');
        current = next;
    }
};

/** Exact model endpoint predicate used inside backend adoption.verify. */
export const procedureHistoryFits = (model: ProcedureHistorySource, history: ProcedureHistory,
    forward: boolean): boolean => {
    assertProcedureHistoryModel(model);
    return !!history.states.length && fits(model, history.states[forward ? history.states.length - 1 : 0]);
};
