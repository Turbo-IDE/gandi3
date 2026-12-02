/**
 * 在 QuickJS 里跑一段自动化脚本。
 *
 * QuickJS 是另一个 JS 引擎（编译成 WebAssembly），脚本跑在它自己的堆里：没有 window、document、fetch、
 * import、VM、Y.Doc，也拿不到宿主的任何对象。脚本能用的只有这里放进去的几样：
 *
 *     async function main({vfs, tools, net, input, log}) { … }
 *
 * - `vfs.read / list / search / write / remove`、`tools.call(name, args)`、`net.request({...})`
 *   全部转成一次 `host(method, args)` 调用，参数和结果都是 JSON，宿主那边做权限、暂存和联网授权；
 * - `log(...)` 记进调用记录；
 * - 返回值必须能 JSON 序列化。
 *
 * 限制：内存、栈深、墙钟时间（到点中断）、宿主调用次数。这一层不依赖浏览器或 Node，测试里直接用。
 */
import {newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSContext,
    type QuickJSHandle, type QuickJSWASMModule} from 'quickjs-emscripten-core';

export interface RunLimits {
    /** 墙钟毫秒 */
    timeMs: number;
    /** 字节 */
    memory: number;
    /** 宿主调用（vfs / tools / net）次数上限 */
    hostCalls: number;
    /** 日志条数上限 */
    logs: number;
    /** 返回值 JSON 字节上限 */
    output: number;
}

export const DEFAULT_LIMITS: RunLimits = {timeMs: 20000, memory: 64 * 1024 * 1024, hostCalls: 500, logs: 200,
    output: 1024 * 1024};

export type HostCall = (method: string, args: unknown) => Promise<unknown>;

export interface RunResult {
    ok: boolean;
    value?: unknown;
    error?: {code: string; message: string; stack?: string; details?: unknown};
    logs: string[];
    calls: Array<{method: string; ok: boolean; ms: number; error?: string}>;
    ms: number;
}

/** 脚本里看到的 API：全是对 __host 的包装，由这段 JS 在 QuickJS 里建出来 */
const PRELUDE = `
const __call = (method, args) => __host(method, JSON.stringify(args === undefined ? null : args))
    .then(text => { const r = JSON.parse(text); if (r.error) { const e = new Error(r.error.message); e.code = r.error.code; e.details = r.error.details; throw e; } return r.value; });
const vfs = Object.freeze({
    list: (prefix) => __call('vfs.list', {prefix: prefix ?? ''}),
    read: (ref) => __call('vfs.read', {ref}),
    search: (query, options) => __call('vfs.search', {query, ...(options ?? {})}),
    write: (ref, content, options) => __call('vfs.write', {ref, content, baseRev: options && 'baseRev' in options ? options.baseRev : undefined}),
    remove: (ref, options) => __call('vfs.remove', {ref, baseRev: options?.baseRev}),
});
const tools = Object.freeze({call: (name, args) => __call('tools.call', {name, args: args ?? {}})});
const net = Object.freeze({request: (request) => __call('net.request', request)});
const log = (...parts) => __log(parts.map(part => typeof part === 'string' ? part : JSON.stringify(part)).join(' '));
`;

let modulePromise: Promise<QuickJSWASMModule> | null = null;
/** QuickJS 的 wasm 只加载一次；每次运行各开一个新的运行时，互不相通 */
export const loadQuickJS = async (): Promise<QuickJSWASMModule> => {
    modulePromise ??= import('@jitl/quickjs-singlefile-browser-release-sync')
        .then(variant => newQuickJSWASMModuleFromVariant(variant.default));
    return modulePromise;
};

export const runScript = async (source: string, input: unknown, host: HostCall,
    limits: RunLimits = DEFAULT_LIMITS, quickjs?: QuickJSWASMModule): Promise<RunResult> => {
    const started = Date.now();
    const logs: string[] = [];
    const calls: RunResult['calls'] = [];
    const module = quickjs ?? await loadQuickJS();
    const runtime = module.newRuntime();
    runtime.setMemoryLimit(limits.memory);
    // 比 wasm 自己的栈小：超了由 QuickJS 报 stack overflow；设大了会先把宿主的栈撑爆、留下没释放的对象
    runtime.setMaxStackSize(256 * 1024);
    const deadline = started + limits.timeMs;
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
    const vm: QuickJSContext = runtime.newContext();
    const done = (result: Omit<RunResult, 'logs' | 'calls' | 'ms'>): RunResult =>
        ({...result, logs, calls, ms: Date.now() - started});
    // 宿主调用返回的 promise 由这里记着，脚本结束后统一释放
    const pending = new Set<ReturnType<QuickJSContext['newPromise']>>();
    try {
        const logFn = vm.newFunction('__log', text => {
            if (logs.length < limits.logs) logs.push(vm.getString(text).slice(0, 2000));
            else if (logs.length === limits.logs) logs.push('… more logs dropped');
        });
        vm.setProp(vm.global, '__log', logFn);
        logFn.dispose();
        const hostFn = vm.newFunction('__host', (methodHandle, argsHandle) => {
            const method = vm.getString(methodHandle);
            const argsText = vm.getString(argsHandle);
            const deferred = vm.newPromise();
            pending.add(deferred);
            const settle = (payload: unknown): void => {
                if (!deferred.alive) return;
                const text = vm.newString(JSON.stringify(payload));
                deferred.resolve(text);
                text.dispose();
                runtime.executePendingJobs();
            };
            const began = Date.now();
            if (calls.length >= limits.hostCalls) {
                settle({error: {code: 'E_LIMIT', message: `More than ${limits.hostCalls} host calls`}});
            } else {
                let args: unknown;
                try { args = JSON.parse(argsText); } catch { args = null; }
                host(method, args).then(value => {
                    calls.push({method, ok: true, ms: Date.now() - began});
                    settle({value: value === undefined ? null : value});
                }, error => {
                    const e = error as {code?: string; message?: string; details?: unknown};
                    calls.push({method, ok: false, ms: Date.now() - began, error: e?.code ?? 'E_HOST'});
                    settle({error: {code: e?.code ?? 'E_HOST', message: e?.message ?? String(error), details: e?.details}});
                });
            }
            return deferred.handle;
        });
        vm.setProp(vm.global, '__host', hostFn);
        hostFn.dispose();
        const setup = vm.evalCode(PRELUDE, 'prelude.js');
        if (setup.error) {
            const message = vm.dump(setup.error);
            setup.error.dispose();
            return done({ok: false, error: {code: 'E_SANDBOX', message: JSON.stringify(message)}});
        }
        setup.value.dispose();
        // 用户脚本：定义 main，然后由这里调用。脚本本身不是 ES module（没有 import）
        const loaded = vm.evalCode(`${source}\n;typeof main === 'function' ? main : undefined`, 'script.js');
        if (loaded.error) return done({ok: false, error: errorOf(vm, loaded.error, 'E_SCRIPT')});
        const main = loaded.value;
        if (vm.typeof(main) !== 'function') {
            main.dispose();
            return done({ok: false, error: {code: 'E_SCRIPT', message: 'The script must define async function main(context)'}});
        }
        const context = vm.unwrapResult(vm.evalCode(
            `({vfs, tools, net, log, input: ${JSON.stringify(input === undefined ? null : input)}})`, 'context.js'));
        const called = vm.callFunction(main, vm.undefined, context);
        main.dispose();
        context.dispose();
        if (called.error) return done({ok: false, error: errorOf(vm, called.error, 'E_SCRIPT')});
        const promise = called.value;
        // 等 main 返回的 promise 落定：宿主调用的回调会接着推进 QuickJS 里的任务队列
        const settled = await new Promise<{ok: true; handle: QuickJSHandle} | {ok: false; handle: QuickJSHandle} |
            {timeout: true}>(resolve => {
            let finished = false;
            const state = vm.getPromiseState(promise);
            if (state.type === 'fulfilled') { finished = true; return resolve({ok: true, handle: state.value}); }
            if (state.type === 'rejected') { finished = true; return resolve({ok: false, handle: state.error}); }
            vm.resolvePromise(promise).then(result => {
                if (finished) return;
                finished = true;
                resolve(result.error ? {ok: false, handle: result.error} : {ok: true, handle: result.value});
            });
            runtime.executePendingJobs();
            const timer = setInterval(() => {
                if (finished) return clearInterval(timer);
                if (Date.now() > deadline) {
                    finished = true;
                    clearInterval(timer);
                    resolve({timeout: true});
                }
            }, 50);
        });
        promise.dispose();
        if ('timeout' in settled) {
            return done({ok: false, error: {code: 'E_TIMEOUT', message: `Script exceeded ${limits.timeMs} ms`}});
        }
        if (!settled.ok) return done({ok: false, error: errorOf(vm, settled.handle, 'E_SCRIPT')});
        const value = vm.dump(settled.handle);
        settled.handle.dispose();
        let text: string;
        try { text = JSON.stringify(value === undefined ? null : value); } catch {
            return done({ok: false, error: {code: 'E_OUTPUT', message: 'main() must return JSON-serializable data'}});
        }
        if (text.length > limits.output) {
            return done({ok: false, error: {code: 'E_OUTPUT', message: `Return value exceeds ${limits.output} bytes`}});
        }
        return done({ok: true, value: JSON.parse(text)});
    } catch (error) {
        // 中断（到点）在 QuickJS 里表现为抛出 InternalError: interrupted
        const message = error instanceof Error ? error.message : String(error);
        const code = /interrupted/i.test(message) ? 'E_TIMEOUT' : /out of memory/i.test(message) ? 'E_MEMORY' : 'E_SANDBOX';
        return done({ok: false, error: {code, message}});
    } finally {
        for (const deferred of pending) if (deferred.alive) deferred.dispose();
        try { vm.dispose(); } catch { /* 还有句柄没释放时 dispose 会断言失败；运行时整个扔掉 */ }
        try { runtime.dispose(); } catch { /* 同上 */ }
    }
};

const errorOf = (vm: QuickJSContext, handle: QuickJSHandle, fallback: string): RunResult['error'] => {
    const dumped = vm.dump(handle) as {name?: string; message?: string; stack?: string; code?: string; details?: unknown} | string;
    handle.dispose();
    if (typeof dumped === 'object' && dumped) {
        const message = String(dumped.message ?? dumped.name ?? 'Script error');
        const code = dumped.code ?? (/interrupted/i.test(message) ? 'E_TIMEOUT' :
            /out of memory/i.test(message) ? 'E_MEMORY' : /stack overflow/i.test(message) ? 'E_STACK' : fallback);
        return {code, message, ...(dumped.details === undefined ? {} : {details: dumped.details}),
            ...(dumped.stack ? {stack: String(dumped.stack).slice(0, 2000)} : {})};
    }
    return {code: fallback, message: String(dumped)};
};
