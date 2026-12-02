/**
 * 沙箱脚本在这个 Worker 里跑（QuickJS），不占编辑器的主线程：脚本死算的时候界面照常能动，
 * 超时了编辑器直接把整个 Worker 结束掉。脚本对宿主的调用经 postMessage 回到主线程处理。
 */
import {runScript, type RunLimits} from './runner';

type Start = {type: 'run'; source: string; input: unknown; limits: RunLimits};
type Reply = {type: 'reply'; id: number; value?: unknown; error?: {code: string; message: string; details?: unknown}};

const scope = self as unknown as {
    postMessage: (message: unknown) => void;
    onmessage: ((event: MessageEvent<Start | Reply>) => void) | null;
};

let nextId = 0;
const waiting = new Map<number, {resolve: (value: unknown) => void; reject: (error: unknown) => void}>();

const host = (method: string, args: unknown): Promise<unknown> => new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, {resolve, reject});
    scope.postMessage({type: 'call', id, method, args});
});

scope.onmessage = async event => {
    const message = event.data;
    if (message.type === 'reply') {
        const entry = waiting.get(message.id);
        if (!entry) return;
        waiting.delete(message.id);
        if (message.error) entry.reject(Object.assign(new Error(message.error.message), message.error));
        else entry.resolve(message.value);
        return;
    }
    if (message.type === 'run') {
        const result = await runScript(message.source, message.input, host, message.limits);
        scope.postMessage({type: 'done', result});
    }
};
