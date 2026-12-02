/**
 * 编辑器里跑沙箱脚本：每次新开一个 Worker，跑完就结束。宿主调用在主线程处理（VFS、工具、联网授权）。
 * 到点（再加一点余量）还没跑完，直接结束 Worker —— 死循环卡在 QuickJS 里也拦得住。
 */
import type {HostCall, RunLimits, RunResult} from './runner';

export type Runner = (source: string, input: unknown, host: HostCall, limits: RunLimits) => Promise<RunResult>;

export const runInWorker: Runner = (source, input, host, limits) => new Promise(resolve => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {type: 'module'});
    const started = Date.now();
    let finished = false;
    const finish = (result: RunResult): void => {
        if (finished) return;
        finished = true;
        clearTimeout(killer);
        worker.terminate();
        resolve(result);
    };
    // 脚本自己的计时在 QuickJS 里；这里是兜底：等宿主调用的时间也算上，再给 5 秒
    const killer = setTimeout(() => finish({ok: false, error: {code: 'E_TIMEOUT',
        message: `Script was stopped after ${limits.timeMs} ms`}, logs: [], calls: [], ms: Date.now() - started}),
    limits.timeMs + 5000);
    worker.onmessage = async (event: MessageEvent) => {
        const message = event.data as {type: string; id?: number; method?: string; args?: unknown; result?: RunResult};
        if (message.type === 'done' && message.result) return finish(message.result);
        if (message.type !== 'call' || finished) return;
        try {
            const value = await host(message.method!, message.args);
            if (!finished) worker.postMessage({type: 'reply', id: message.id, value: value === undefined ? null : value});
        } catch (error) {
            const e = error as {code?: string; message?: string; details?: unknown};
            if (!finished) worker.postMessage({type: 'reply', id: message.id,
                error: {code: e?.code ?? 'E_HOST', message: e?.message ?? String(error), details: e?.details}});
        }
    };
    worker.onerror = event => finish({ok: false, error: {code: 'E_SANDBOX', message: event.message || 'Worker failed'},
        logs: [], calls: [], ms: Date.now() - started});
    worker.postMessage({type: 'run', source, input, limits});
});
