import type {CheckSource, SegmentCheck} from '../dsl/selfcheck';

export interface CheckRequest {topId: string; text: string}
export interface CheckBatch {source: CheckSource; checks: readonly CheckRequest[]; declarations: string}

/** Full context, including off-page procedures/shared graph edges, must never be sliced. */
export const checkSourceSignature = (source: CheckSource): string => JSON.stringify(source);

const unavailable = (topId: string): SegmentCheck => ({
    topId, status: 'readonly', reason: 'compile-error', category: 'worker unavailable',
    detail: 'Large-script round-trip check could not complete; blocks are unchanged.'
});

/** One worker and one full-source clone per page batch; every request settles, including cancel. */
export const startLargeCheckBatch = (source: CheckSource, checks: readonly CheckRequest[], declarations: string,
    done: (results: SegmentCheck[]) => void): (() => void) => {
    let worker: Worker | null = null;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const dispose = (): void => { if (timer !== undefined) clearTimeout(timer); worker?.terminate(); worker = null; };
    const finish = (results?: SegmentCheck[]): void => {
        if (finished) return;
        finished = true;
        dispose();
        // Do not adopt missing, duplicate, foreign, or malformed replies as successful checks.
        const byId = new Map<string, SegmentCheck>();
        const expected = new Set(checks.map(check => check.topId));
        if (Array.isArray(results)) for (const result of results) {
            if (!result || !expected.has(result.topId) || byId.has(result.topId) || (result.status !== 'ok' && result.status !== 'readonly')) {
                done(checks.map(check => unavailable(check.topId))); return;
            }
            byId.set(result.topId, result);
        }
        done(checks.map(check => byId.get(check.topId) ?? unavailable(check.topId)));
    };
    try {
        worker = new Worker(new URL('./check.worker.ts', import.meta.url), {type: 'module'});
        worker.onmessage = event => finish(event.data?.results);
        worker.onerror = () => finish();
        worker.onmessageerror = () => finish();
        timer = setTimeout(() => finish(), 30000);
        worker.postMessage({source, checks, declarations} satisfies CheckBatch);
    } catch { queueMicrotask(() => finish()); }
    // Settle after the caller clears its ticket; cancel can never synchronously adopt a stale result.
    return () => {
        if (finished) return;
        finished = true;
        dispose();
        queueMicrotask(() => done(checks.map(check => unavailable(check.topId))));
    };
};

export const startLargeCheck = (source: CheckSource, topId: string, text: string, declarations: string,
    done: (result: SegmentCheck) => void): (() => void) =>
    startLargeCheckBatch(source, [{topId, text}], declarations, results => done(results[0]));
