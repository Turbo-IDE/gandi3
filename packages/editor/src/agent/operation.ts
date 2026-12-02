import {engine} from '@/vm/engine';
import {FileError} from './virtualFiles';

/** An operation owns its epoch and cancellation; never use mutable global async context. */
export interface OperationContext {
    readonly generation: string;
    readonly signal: AbortSignal;
    check(): void;
    cancel(reason?: string): void;
    dispose(): void;
    /** Available only at a transport boundary which can acknowledge before replacing its project. */
    afterResponse?(start: () => void, abandon: () => void): void;
}

export interface ResponseOperationContext extends OperationContext {
    afterResponse(start: () => void, abandon: () => void): void;
    /** Call only after successfully queueing the response on the same socket as project-reset. */
    acknowledgeResponse(): void;
}

let generation: string = crypto.randomUUID();
let loading = false;
const active = new Set<AbortController>();
const listeners = new Set<() => void>();

/*
 * 作品身份（projectKey）：和 generation 不同，它说的是「还是不是同一份作品」。每次装作品 generation 都换，
 * 身份只在换成另一份作品时换；还原点、刷新后装回来的那一份沿用原来的身份（keepProjectIdentityOnce）。
 * CLI 绑定时记下它：会话断了、身份没变，就能自动接着绑，不用人再 bind。
 * seq 数的是 AI 改了这份作品几次：刷新后装回来的存档要是少了几次改动，就不能冒充同一份（见 sessionContinuity.ts）。
 */
export interface ProjectIdentity {key: string; seq: number; recovered?: {missing: number; at: number}}
const IDENTITY_KEY = 'gandi3.cli.identity';
const newKey = (): string => crypto.randomUUID().replace(/-/g, '');
const readIdentity = (): ProjectIdentity | null => {
    try {
        const value = JSON.parse(sessionStorage.getItem(IDENTITY_KEY) ?? 'null');
        return typeof value?.key === 'string' && Number.isSafeInteger(value.seq) ? {key: value.key, seq: value.seq} : null;
    } catch { return null; }
};
/** 这个标签页上一次（刷新之前）的作品身份：恢复存档时拿来比对。 */
export const previousPageIdentity: ProjectIdentity | null = readIdentity();
let identity: ProjectIdentity = {key: newKey(), seq: 0};
let keptIdentity: ProjectIdentity | null = null;
const saveIdentity = (): void => {
    try { sessionStorage.setItem(IDENTITY_KEY, JSON.stringify({key: identity.key, seq: identity.seq})); } catch { /* blocked storage */ }
};
export const projectIdentity = (): ProjectIdentity => ({...identity});
/** 下一次装作品沿用这个身份（不给就沿用现在的）：还原、刷新后恢复都是「同一份作品的另一个版本」。 */
export const keepProjectIdentityOnce = (next: ProjectIdentity = identity): void => { keptIdentity = {...next}; };
/** AI 每成功改一次作品调一次（同步写进 sessionStorage：刷新那一刻也不会少记） */
export const noteProjectMutation = (): number => { identity.seq++; saveIdentity(); return identity.seq; };

export const projectOperationState = (): {generation: string; loading: boolean} => ({generation, loading});
export const onProjectOperationChange = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
const changed = (isLoading: boolean): void => {
    generation = crypto.randomUUID();
    loading = isLoading;
    for (const controller of active) controller.abort('Project changed');
    for (const listener of listeners) listener();
};
// PROJECT_LOADING fires before clear/dispose, not after the replacement is already installed.
engine.vm.on('PROJECT_LOADING', () => {
    identity = keptIdentity ?? {key: newKey(), seq: 0};
    keptIdentity = null;
    saveIdentity();
    changed(true);
});
engine.vm.on('PROJECT_LOADED', () => changed(false));
engine.vm.on('PROJECT_LOAD_FAILED', () => changed(false));

export const createOperation = (signal?: AbortSignal, expectedGeneration = generation): OperationContext => {
    const controller = new AbortController();
    let disposed = false;
    const abort = (): void => { controller.abort(signal?.reason ?? 'Operation cancelled'); };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, {once: true});
    active.add(controller);
    return {
        generation: expectedGeneration,
        signal: controller.signal,
        check: () => {
            if (disposed) throw new FileError('E_CANCELLED', 'Operation is no longer active');
            if (expectedGeneration !== generation || loading) {
                throw new FileError('E_PROJECT_CHANGED', 'Project changed or is loading; bind again');
            }
            if (controller.signal.aborted) throw new FileError('E_CANCELLED', 'Operation cancelled', undefined,
                {warning: 'Cancellation prevents further work; already committed effects are not undone.'});
        },
        cancel: reason => controller.abort(reason ?? 'Operation cancelled'),
        dispose: () => {
            if (disposed) return;
            disposed = true;
            active.delete(controller);
            signal?.removeEventListener('abort', abort);
        }
    };
};

/** A one-shot handoff, never a timer or a global exemption from project cancellation. */
export const createResponseOperation = (signal?: AbortSignal, expectedGeneration = generation): ResponseOperationContext => {
    const context = createOperation(signal, expectedGeneration);
    let handoff: {start: () => void; abandon: () => void} | undefined;
    let settled = false;
    const abandon = (): void => {
        if (settled) return;
        settled = true;
        const pending = handoff;
        handoff = undefined;
        pending?.abandon();
    };
    context.signal.addEventListener('abort', abandon, {once: true});
    return {
        ...context,
        afterResponse: (start, cancel) => {
            context.check();
            if (settled || handoff) throw new FileError('E_RESPONSE_HANDOFF', 'Only one response handoff is allowed');
            handoff = {start, abandon: cancel};
        },
        acknowledgeResponse: () => {
            context.check();
            if (settled) return;
            settled = true;
            const pending = handoff;
            handoff = undefined;
            context.signal.removeEventListener('abort', abandon);
            // start owns a separate lifetime after acknowledgement. An intentional reset must
            // still cancel every old request, including this context, without cancelling the job.
            try {
                pending?.start();
            } catch {
                // The response is already queued; failures belong to the handed-off job.
                pending?.abandon();
            }
        },
        dispose: () => {
            abandon();
            context.signal.removeEventListener('abort', abandon);
            context.dispose();
        }
    };
};

/** Settle a cancelled wait without pretending that a third-party side effect can be undone. */
export const operationWait = async <T>(promise: Promise<T>, context: OperationContext): Promise<T> => {
    context.check();
    let abort: (() => void) | undefined;
    try {
        const result = await Promise.race([promise, new Promise<never>((_resolve, reject) => {
            abort = () => reject(new FileError('E_CANCELLED', 'Operation cancelled while waiting', undefined,
                {warning: 'Already committed effects are not undone.'}));
            context.signal.addEventListener('abort', abort, {once: true});
            if (context.signal.aborted) abort();
        })]);
        context.check();
        return result;
    } finally {
        if (abort) context.signal.removeEventListener('abort', abort);
    }
};
