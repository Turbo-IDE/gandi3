/**
 * 编辑器这一侧的后台舞台：在屏幕外开一个同源 iframe（runner.html），把作品当前内容整份传进去，
 * 发固定指令、等回复。设计见 docs/collaboration/ai-mcp-design.md §8.2。
 *
 * - 按需建：第一次用才开 iframe；不用时不占东西。
 * - run 时作品改了就重新装：记下装进去时的「代号」及实时 fps/尺寸，run 前比一下，
 *   变了自动重装。只读 logs/state/assert/screenshot 绝不建舞台或重装，只返回已有快照与 stale/status。
 *   结果里带 reloaded，告诉调用方这次跑的是新装的作品（运行状态从头开始）。
 * - 失控保护：iframe 和编辑器共用主线程，所以每条指令有总时限；超时或出错到装不回来时直接销毁
 *   iframe，编辑器立即恢复。runProject 自己还有「单帧超过 500ms 就停」那一道。
 */
import type {RunOptions, StateQuery, LogQuery} from '@/agent/runner';
import type {SceneRuntimeArgs} from '@/agent/sceneRuntime';
import type {RunnerProjectOptions} from './protocol';
import type {RunnerMessage, RunnerReady, RunnerReply, RunnerRequest, RunnerProgress} from './protocol';
import {assetUrl} from '@/embed/assetBase';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

class RunnerError extends Error {
    constructor (readonly code: string, message: string, readonly details?: unknown) {
        super(message);
    }
}

/** 每条指令的总时限（毫秒）。run 另按帧数放宽。 */
const LIMIT: Record<RunnerRequest['op'], number> = {load: 60000, run: 180000, state: 5000, assert: 5000,
    screenshot: 10000, logs: 5000, stop: 5000, scene: 30000};
const READY_MS = 30000;

export interface RunnerSource {
    /** 作品此刻的 sb3 字节 */
    save(): Promise<ArrayBuffer>;
    /** 作品的代号：每次改动都变（用来判断要不要重装） */
    version(): number;
    /** Current settings; optional for legacy sources, but GUI sources should always supply this. */
    options?(): RunnerProjectOptions;
}

export class BackgroundStage {
    private frame: HTMLIFrameElement | null = null;
    private ready: Promise<void> | null = null;
    private cancelReady: (() => void) | null = null;
    private nextId = 0;
    private epoch = 0;
    private lifetime = new AbortController();
    private progress: {op: string; phase: string; pendingSkins?: number} | null = null;
    private pending = new Map<number, {resolve: (value: unknown) => void; reject: (error: unknown) => void; timer: number}>();
    private loadedVersion = -1;
    private loadedOptions = '';
    private queue: Promise<unknown> = Promise.resolve();

    constructor (private readonly source: RunnerSource, private readonly url = assetUrl('runner.html')) {}

    /** 后台舞台开着吗、装的是不是作品当前的版本 */
    status (): {open: boolean; loaded: boolean; stale: boolean; progress: {op: string; phase: string; pendingSkins?: number} | null} {
        return {open: !!this.frame, loaded: this.loadedVersion >= 0, progress: this.progress,
            stale: this.loadedVersion >= 0 && (this.loadedVersion !== this.source.version() ||
                this.loadedOptions !== JSON.stringify(this.source.options?.() ?? null))};
    }

    private onMessage = (event: MessageEvent): void => {
        if (!this.frame || event.source !== this.frame.contentWindow || event.origin !== location.origin) return;
        const data = event.data as RunnerReply | RunnerReady | RunnerProgress;
        if (!data || data.gandiRunner !== 1 || 'ready' in data) return;
        if ('progress' in data) {
            if (this.pending.has(data.id)) this.progress = data.progress;
            return;
        }
        const waiting = this.pending.get(data.id);
        if (!waiting) return;
        this.pending.delete(data.id);
        window.clearTimeout(waiting.timer);
        if (data.ok) waiting.resolve(data.result);
        else waiting.reject(new RunnerError(data.error?.code ?? 'E_RUNNER', data.error?.message ?? 'Runner failed',
            data.error?.details));
    };

    private open (): Promise<void> {
        if (this.ready) return this.ready;
        const frame = document.createElement('iframe');
        frame.src = this.url;
        frame.title = 'Gandi background stage';
        frame.setAttribute('aria-hidden', 'true');
        frame.tabIndex = -1;
        // 屏幕外：不可见、不接收输入，但照常渲染（WebGL 要画得出来才截得到图）
        Object.assign(frame.style, {position: 'fixed', left: '-10000px', top: '0', width: '480px', height: '360px',
            border: '0', pointerEvents: 'none', opacity: '0'});
        this.frame = frame;
        window.addEventListener('message', this.onMessage);
        this.ready = new Promise<void>((resolve, reject) => {
            const timer = window.setTimeout(() => {
                window.removeEventListener('message', onReady);
                this.cancelReady = null;
                reject(new RunnerError('E_NO_RUNNER', 'The background stage did not start'));
            }, READY_MS);
            const onReady = (event: MessageEvent): void => {
                if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
                if ((event.data as RunnerReady)?.gandiRunner === 1 && (event.data as RunnerReady).ready) {
                    window.clearTimeout(timer);
                    window.removeEventListener('message', onReady);
                    this.cancelReady = null;
                    resolve();
                }
            };
            this.cancelReady = () => {
                window.clearTimeout(timer);
                window.removeEventListener('message', onReady);
                reject(new RunnerError('E_RUNNER_CLOSED', 'Stage closed before ready'));
            };
            window.addEventListener('message', onReady);
        }).catch(error => {
            if (this.frame === frame) this.dispose();
            throw error;
        });
        document.body.appendChild(frame);
        return this.ready;
    }

    /** 关掉后台舞台（失控、出错或不再需要）；在飞的指令全部失败。 */
    dispose (reason = 'The background stage was closed'): void {
        this.epoch++;
        this.lifetime.abort(reason);
        this.lifetime = new AbortController();
        this.progress = null;
        window.removeEventListener('message', this.onMessage);
        const cancelReady = this.cancelReady;
        this.cancelReady = null;
        cancelReady?.();
        for (const [, waiting] of this.pending) {
            window.clearTimeout(waiting.timer);
            waiting.reject(new RunnerError('E_RUNNER_CLOSED', reason));
        }
        this.pending.clear();
        this.frame?.remove();
        this.frame = null;
        this.ready = null;
        this.loadedVersion = -1;
        this.loadedOptions = '';
        this.lastLoad = null;
    }

    private send (request: RunnerRequest, limit: number): Promise<unknown> {
        const frame = this.frame;
        if (!frame?.contentWindow) return Promise.reject(new RunnerError('E_NO_RUNNER', 'The background stage is not open'));
        const id = ++this.nextId;
        this.progress = {op: request.op, phase: 'waiting-for-start'};
        return new Promise((resolve, reject) => {
            const timer = window.setTimeout(() => {
                this.pending.delete(id);
                const details = {op: request.op, phase: this.progress?.phase ?? 'waiting-for-reply',
                    progress: this.progress, limitMs: limit};
                // 共用主线程：一条指令迟迟不回就整个销毁，编辑器马上恢复。装载超时和运行超时分开说
                this.dispose('The background stage stopped responding and was closed');
                reject(request.op === 'load'
                    ? new RunnerError('E_LOAD_TIMEOUT', `Loading the project into the background stage took over ${Math.round(limit / 1000)} s ` +
                        'and was abandoned; inspect details.phase and runner_status for the last loading stage', details)
                    : new RunnerError('E_RUNNER_TIMEOUT', `The background ${request.op} did not answer within ${Math.round(limit / 1000)} s ` +
                        'and was closed; this is a response timeout, not proof of a runaway script', details));
            }, limit);
            this.pending.set(id, {resolve, reject, timer});
            const message: RunnerMessage = {gandiRunner: 1, id, request};
            frame.contentWindow!.postMessage(message, location.origin,
                request.op === 'load' ? [request.sb3] : []);
        });
    }

    /** 一次只跑一条：后面的排队（run 期间来的 read_state 等 run 跑完再读） */
    private serial<T> (fn: () => Promise<T>): Promise<T> {
        const epoch = this.epoch;
        const next = this.queue.catch(() => undefined).then(() => {
            if (epoch !== this.epoch) throw new RunnerError('E_RUNNER_CLOSED', 'Queued operation was cancelled when the stage closed');
            return fn();
        });
        this.queue = next;
        return next;
    }

    /** 上一次装载的情况（多久、造型装好没有），带进结果里：慢的时候知道是装载慢，不是作品卡 */
    private lastLoad: {ms: number; warmMs?: number; skinsReady?: boolean; settings?: unknown} | null = null;

    /** 保证后台舞台开着、装的是作品当前版本；返回这次是否重新装了 */
    private async saveBounded (): Promise<ArrayBuffer> {
        const signal = this.lifetime.signal;
        let timer: number | undefined;
        let abort: (() => void) | undefined;
        try {
            return await Promise.race([Promise.resolve().then(() => this.source.save()), new Promise<never>((_resolve, reject) => {
                abort = () => reject(new RunnerError('E_RUNNER_CLOSED', 'Project serialization cancelled when the stage closed'));
                signal.addEventListener('abort', abort, {once: true});
                timer = window.setTimeout(() => {
                    reject(new RunnerError('E_LOAD_TIMEOUT', 'Project serialization did not finish within 60 s',
                        {op: 'load', phase: 'project-save', limitMs: LIMIT.load}));
                    this.dispose('Project serialization timed out');
                }, LIMIT.load);
                if (signal.aborted) abort();
            })]);
        } finally {
            if (timer !== undefined) window.clearTimeout(timer);
            if (abort) signal.removeEventListener('abort', abort);
        }
    }
    private async ensureLoaded (check = (): void => {}): Promise<boolean> {
        check();
        await this.open();
        check();
        const frame = this.frame;
        const version = this.source.version();
        const options = this.source.options?.();
        const optionsKey = JSON.stringify(options ?? null);
        if (this.loadedVersion === version && this.loadedOptions === optionsKey) return false;
        const at = performance.now();
        this.progress = {op: 'load', phase: 'project-save'};
        const sb3 = await this.saveBounded();
        check();
        if (this.frame !== frame) throw new RunnerError('E_RUNNER_CLOSED', 'Stage changed during save');
        const loaded = await this.send({op: 'load', sb3, ...(options ? {options} : {})}, LIMIT.load) as
            {warmMs?: number; skinsReady?: boolean; settings?: unknown};
        check();
        if (this.frame !== frame) throw new RunnerError('E_RUNNER_CLOSED', 'Stage changed during load');
        this.lastLoad = {ms: Math.round(performance.now() - at), warmMs: loaded?.warmMs, skinsReady: loaded?.skinsReady,
            settings: loaded?.settings};
        this.loadedVersion = version;
        this.loadedOptions = optionsKey;
        return true;
    }

    /** 重新装了的话，结果里附上装载用时（load 字段） */
    private loadInfo (reloaded: boolean): Record<string, unknown> {
        return reloaded && this.lastLoad ? {reloaded, load: this.lastLoad} : {reloaded};
    }

    /** 强制把作品当前内容重新装进去（运行状态从头开始） */
    reload (): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            this.loadedVersion = -1;
            await this.ensureLoaded();
            return this.loadInfo(true);
        });
    }

    run (options: RunOptions, operation?: {check(): void; signal: AbortSignal}): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            operation?.check();
            const cancel = (): void => this.dispose('Operation cancelled');
            operation?.signal.addEventListener('abort', cancel, {once: true});
            try {
            const reloaded = await this.ensureLoaded(() => operation?.check());
            operation?.check();
            const frames = Math.min(Math.max(Math.round(options.frames ?? 60), 1), 3600);
            // 单帧上限 500ms 由 runProject 自己停；这里再按帧数给一道整体时限
            const limit = Math.min(LIMIT.run, 15000 + frames * 600);
            const result = await this.send({op: 'run', options}, limit) as Record<string, unknown>;
            operation?.check();
            return {...result, runner: 'background', ...this.loadInfo(reloaded)};
            } finally { operation?.signal.removeEventListener('abort', cancel); }
        });
    }

    /** Read only the existing runner. A stale snapshot stays stale; diagnostics never create/reload/step it. */
    readLogs (query: LogQuery = {}, operation?: {check(): void; signal: AbortSignal}): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            operation?.check();
            const status = this.status();
            if (!status.loaded) return {runner: 'background', status: status.open ? 'not-loaded' : 'not-created',
                ...status, reloaded: false, clones: null, cloneStates: [], runtimeErrors: [], pageErrors: [],
                said: [], performance: null, probeStatus: 'unavailable'};
            const cancel = (): void => this.dispose('Diagnostic query cancelled');
            operation?.signal.addEventListener('abort', cancel, {once: true});
            try {
                const result = await this.send({op: 'logs', query}, LIMIT.logs) as Record<string, unknown>;
                operation?.check();
                return {...result, runner: 'background', status: status.stale ? 'stale' : 'loaded',
                    stale: status.stale, reloaded: false};
            } finally { operation?.signal.removeEventListener('abort', cancel); }
        });
    }

    readState (query: StateQuery): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            const status = this.status();
            if (!status.loaded) return {runner: 'background', status: status.open ? 'not-loaded' : 'not-created',
                ...status, reloaded: false, state: null};
            return {...await this.send({op: 'state', query}, LIMIT.state) as Record<string, unknown>,
                runner: 'background', status: status.stale ? 'stale' : 'loaded', stale: status.stale, reloaded: false};
        });
    }

    assert (checks: string[]): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            const status = this.status();
            if (!status.loaded) return {runner: 'background', status: status.open ? 'not-loaded' : 'not-created',
                ...status, reloaded: false, passed: 0, failed: 0, evaluated: false, results: []};
            return {...await this.send({op: 'assert', checks}, LIMIT.assert) as Record<string, unknown>,
                runner: 'background', status: status.stale ? 'stale' : 'loaded', stale: status.stale, reloaded: false};
        });
    }

    /**
     * 运行时场景控制（scene_runtime）：只改后台运行器里的场景进程，不改作品。和 run 一样会按需建舞台、
     * 作品变了就重装（运行状态从头开始，结果里带 reloaded）；出错或超时（30 s）到装不回来时销毁整个 iframe。
     */
    sceneRuntime (args: SceneRuntimeArgs, operation?: {check(): void; signal: AbortSignal}): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            operation?.check();
            const cancel = (): void => this.dispose('Operation cancelled');
            operation?.signal.addEventListener('abort', cancel, {once: true});
            try {
                const reloaded = await this.ensureLoaded(() => operation?.check());
                operation?.check();
                const result = await this.send({op: 'scene', args}, LIMIT.scene) as Record<string, unknown>;
                operation?.check();
                return {...result, runner: 'background', ...this.loadInfo(reloaded)};
            } finally { operation?.signal.removeEventListener('abort', cancel); }
        });
    }

    screenshot (width: number, height: number, format: 'png' | 'jpeg' = 'png', scene?: string): Promise<{image: string; width: number; height: number; reloaded: boolean;
        complete?: boolean; status?: string; stale?: boolean; runner?: string}> {
        return this.serial(async () => {
            const status = this.status();
            if (!status.loaded) return {image: '', width, height, complete: false, runner: 'background',
                status: status.open ? 'not-loaded' : 'not-created', stale: false, reloaded: false};
            const shot = await this.send({op: 'screenshot', width, height, format, ...(scene === undefined ? {} : {scene})},
                scene === undefined ? LIMIT.screenshot : LIMIT.screenshot + 20000) as Any;
            return {...shot, runner: 'background', status: status.stale ? 'stale' : 'loaded', stale: status.stale, reloaded: false};
        });
    }

    stop (): Promise<unknown> {
        return this.serial(async () => this.frame ? this.send({op: 'stop'}, LIMIT.stop) : {stopped: false});
    }
}

export {RunnerError};
