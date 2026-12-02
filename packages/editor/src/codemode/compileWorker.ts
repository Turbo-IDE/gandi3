import type {SegmentCompileOptions, SegmentCompileResult} from '../dsl/segments';

export const startLargeCompile = (text: string, options: SegmentCompileOptions,
    done: (result: SegmentCompileResult | null) => void): (() => void) => {
    let worker: Worker | null = null;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = (): void => { finished = true; if (timer !== undefined) clearTimeout(timer); worker?.terminate(); worker = null; };
    const finish = (result: SegmentCompileResult | null): void => { if (finished) return; cancel(); done(result); };
    try {
        worker = new Worker(new URL('./compile.worker.ts', import.meta.url), {type: 'module'});
        worker.onmessage = event => finish(event.data?.result ?? null);
        worker.onerror = () => finish(null);
        worker.onmessageerror = () => finish(null);
        timer = setTimeout(() => finish(null), 30000);
        worker.postMessage({text, options});
    } catch { queueMicrotask(() => finish(null)); }
    return cancel;
};
