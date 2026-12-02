import type {CheckSource} from '../dsl/selfcheck';
import type {PrintOptions} from '../dsl/printer';
import type {PrintedPage} from '../dsl/segments';
import {preparePrintTransport} from './printTransport';

interface PrintWorker {
    worker: Worker;
    pending: Map<number, (page: PrintedPage | null) => void>;
}
let current: PrintWorker | null = null;
let nextRequestId = 0;

/** Stop actual CPU work: synchronous printing cannot receive cooperative cancel messages. */
const discard = (state: PrintWorker): void => {
    if (current === state) current = null;
    state.worker.onmessage = null;
    state.worker.onerror = null;
    state.worker.onmessageerror = null;
    try {state.worker.terminate();} catch { /* Still settle callers if teardown fails. */ }
    for (const finish of [...state.pending.values()]) finish(null);
};
const acquire = (): PrintWorker | null => {
    if (current) return current;
    try {
        const worker = new Worker(new URL('./print.worker.ts', import.meta.url), {type: 'module'});
        const state: PrintWorker = {worker, pending: new Map()};
        current = state;
        worker.onmessage = event => {
            // Queued events may outlive terminate(); check generation AND request identity.
            if (current !== state) return;
            const data = event.data;
            if (typeof data?.id !== 'number') return;
            state.pending.get(data.id)?.(data.page ?? null);
        };
        worker.onerror = () => discard(state);
        worker.onmessageerror = () => discard(state);
        return state;
    } catch {return null;}
};

/** Optional module prefetch; no VM context is sent or retained until printing. */
export const warmPrintWorker = (): boolean => acquire() !== null;
/** Explicit owner lifecycle (last code document closes), also failing pending jobs closed. */
export const releasePrintWorker = (): void => {if (current) discard(current);};

export const printLargePage = (source: CheckSource, options: PrintOptions, signal?: AbortSignal): Promise<PrintedPage | null> => new Promise(resolve => {
    if (signal?.aborted) {resolve(null); return;}
    const state = acquire();
    if (!state) {resolve(null); return;}
    const id = ++nextRequestId;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (page: PrintedPage | null): void => {
        if (finished) return;
        finished = true;
        state.pending.delete(id);
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(page);
    };
    // Fail siblings closed too: retaining the queue leaves cancelled CPU work blocking them.
    // A subsequent request immediately acquires a fresh worker.
    const abort = (): void => {if (state.pending.has(id)) discard(state);};
    state.pending.set(id, finish);
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) {abort(); return;}
    timer = setTimeout(abort, 30000);
    try {
        // Only the private printer wire payload is reduced. The complete source
        // stays with the caller for its exact acquisition proof/round-trip checks.
        // A single clone still preserves aliases within page data and options.
        state.worker.postMessage({id, ...preparePrintTransport(source, options)});
    } catch {finish(null);}
});

if (import.meta.hot) import.meta.hot.dispose(releasePrintWorker);
