/**
 * 读取时自动装缺失的扩展。
 *
 * 读积木页要把积木转成 DSL，转换需要每个扩展的积木 schema，而 schema 来自已加载的扩展。作品里用了没装的扩展时，
 * 读之前先按「本次要读的页」用到的缺失扩展 id 集合一次装好（和写入同一条规矩：协作中要 edit.project、要用户同意、
 * 扩展库里找不到的不装）。装不上的不让整次读取失败：那些页退回只读预览，结果里说明缺哪些扩展、为什么。
 *
 * 这个文件不依赖编辑器（扩展库、弹窗、VM 都由 env 注入），测试用桩 env 直接跑。
 */
import {FileError, type FileSource} from './virtualFiles';

export interface LibraryEntry {id: string; hidden?: boolean; promptForUrl?: boolean}
export interface ReadExtensionEnv<E extends LibraryEntry = LibraryEntry> {
    /** 现在不许装扩展就抛（协作中没有 edit.project、正在进入协作……）；同时负责取消检查 */
    guard(): void;
    library(): Promise<{entries: E[]; loaded: Set<string>}>;
    /**
     * 装完返回扩展是否已经加载。signal：读取等不下去（超时）时发出中止；不理会它的实现也行，
     * 装完之后会在 state 里补记（installedLog），不会留下「报告说失败其实装上了」。
     */
    install(entry: E, signal?: AbortSignal): Promise<boolean>;
    /** 要用户同意（已授权的设备直接 true） */
    approve(ids: string[]): Promise<boolean>;
    /** 取消检查：被取消的操作必须原样往外抛，不当成安装失败 */
    check?(): void;
    now?(): number;
    /** 单个扩展安装的时限，默认 60 秒 */
    timeoutMs?: number;
}

export type ExtensionProblemCode = 'E_EXTENSION' | 'E_PERM' | 'E_APPROVAL' | 'E_INSTALL';
export interface MissingExtension {
    extension: string;
    code: ExtensionProblemCode;
    reason: string;
    /** 这些扩展里缺的积木（操作码） */
    blocks: string[];
}
export interface ReadExtensionReport {
    /** 这次读取为了能读而装上的扩展 */
    installed: string[];
    /** 仍然缺的扩展：对应页只读预览（不是能写回的 DSL） */
    missing: MissingExtension[];
}

/** 一次「决定这个扩展怎么办」的结果：leader 做完，同时到来的别的读取共享它，不再各弹一次窗、各装一次 */
type Outcome = {ok: true} | {ok: false; code: ExtensionProblemCode; reason: string} | {aborted: true};

/**
 * 失败的结果记一会儿：连着几次读取不会各弹一次窗、各等一次超时。
 * 作品换了（打开别的作品、还原）就整个清掉（readExtensionsHost 在项目切换事件里调 clear）。
 */
export class ReadExtensionState {
    readonly failures = new Map<string, {code: ExtensionProblemCode; reason: string; at: number}>();
    /** 这个作品里被读取装上的扩展（get_overview / project_outline 汇总用）；换作品清空 */
    readonly installedLog: string[] = [];
    /** 正在决定 / 安装的扩展：并发的读取共享同一次确认、同一次安装 */
    readonly inflight = new Map<string, Promise<Outcome>>();
    /** 已经开始、还没结束的安装（超时后也还在这里，直到它自己结束）：下一次读取等它，不再装第二遍 */
    readonly installing = new Map<string, Promise<boolean>>();
    /** 作品代数：清空一次加一，晚到的安装结果不往新作品的记录里写 */
    epoch = 0;
    clear(): void {this.failures.clear(); this.installedLog.length = 0; this.epoch++;}
}
export const FAILURE_MEMORY_MS = 60000;
export const INSTALL_TIMEOUT_MS = 60000;

/** 这批文件用到、schema 里没有的扩展：扩展 id → 操作码 */
export const collectExtensionNeeds = (sources: Iterable<FileSource>): Map<string, string[]> => {
    const needs = new Map<string, string[]>();
    for (const source of sources) {
        if (source.kind !== 'blocks' || !source.extensionNeeds) continue;
        for (const [extension, opcodes] of source.extensionNeeds()) {
            const list = needs.get(extension) ?? [];
            for (const opcode of opcodes) if (!list.includes(opcode)) list.push(opcode);
            needs.set(extension, list);
        }
    }
    return needs;
};

const problemOf = (error: unknown, fallback: ExtensionProblemCode): {code: ExtensionProblemCode; reason: string} => ({
    code: error instanceof FileError && (error.code === 'E_PERM' || error.code === 'E_APPROVAL') ? error.code : fallback,
    reason: error instanceof Error ? error.message : String(error)});

/**
 * 安装一个扩展，带时限。超时：对这次读取报 E_INSTALL，同时通知安装中止（signal）；实现不理会中止、后来还是装好了，
 * 就在这里补记到 installedLog（并清掉失败记忆），不留「报告说失败、其实已装上」的静默状态。
 * 同一个扩展已经有安装在跑（上一次超时的）就接着等它，不起第二次。
 */
const installWithTimeout = <E extends LibraryEntry>(entry: E, env: ReadExtensionEnv<E>, state: ReadExtensionState): Promise<boolean> => {
    const ms = env.timeoutMs ?? INSTALL_TIMEOUT_MS;
    const epoch = state.epoch;
    let work = state.installing.get(entry.id);
    let controller: AbortController | null = null;
    if (!work) {
        const own = controller = new AbortController();
        const started: Promise<boolean> = Promise.resolve().then(() => env.install(entry, own.signal));
        work = started;
        state.installing.set(entry.id, started);
        const finish = (): void => {if (state.installing.get(entry.id) === started) state.installing.delete(entry.id);};
        started.then(finish, finish);
    }
    const running = work;
    return new Promise<boolean>((resolve, reject) => {
        let late = false;
        const timer = setTimeout(() => {
            late = true;
            controller?.abort();
            reject(new FileError('E_INSTALL', `Installing ${entry.id} timed out after ${Math.round(ms / 1000)} s`));
        }, ms);
        running.then(loaded => {
            clearTimeout(timer);
            if (!late) resolve(loaded);
            else if (loaded && epoch === state.epoch) {
                if (!state.installedLog.includes(entry.id)) state.installedLog.push(entry.id);
                state.failures.delete(entry.id);
            }
        }, error => {clearTimeout(timer); if (!late) reject(error);});
    });
};

export const ensureReadExtensions = async <E extends LibraryEntry>(needs: Map<string, string[]>, env: ReadExtensionEnv<E>,
    state: ReadExtensionState = new ReadExtensionState(), depth = 0): Promise<ReadExtensionReport> => {
    const report: ReadExtensionReport = {installed: [], missing: []};
    if (!needs.size) return report;
    const now = env.now ?? Date.now;
    const fail = (extension: string, code: ExtensionProblemCode, reason: string, remember: boolean): void => {
        report.missing.push({extension, code, reason, blocks: needs.get(extension) ?? []});
        if (remember) state.failures.set(extension, {code, reason, at: now()});
    };
    const pending: string[] = [];
    for (const extension of needs.keys()) {
        const known = state.failures.get(extension);
        if (known && now() - known.at < FAILURE_MEMORY_MS) fail(extension, known.code, known.reason, false);
        else pending.push(extension);
    }
    if (!pending.length) return report;
    // 权限不缓存（授权随时会变）：没有权限就一个都不装、也不蹭别人正在装的，全部退回预览
    try { env.guard(); } catch (error) {
        env.check?.();
        const problem = problemOf(error, 'E_PERM');
        for (const extension of pending) fail(extension, problem.code, problem.reason, false);
        return report;
    }
    // 别的读取正在处理的扩展：等它的结果，不再各弹一次窗、各装一次。自己的先登记（登记之前不能有 await）
    const joined = pending.filter(id => state.inflight.has(id)).map(id => [id, state.inflight.get(id)!] as const);
    const mine = pending.filter(id => !state.inflight.has(id));
    const settlers = new Map<string, (outcome: Outcome) => void>();
    for (const id of mine) {
        const promise = new Promise<Outcome>(resolve => settlers.set(id, resolve));
        state.inflight.set(id, promise);
        const release = (): void => {if (state.inflight.get(id) === promise) state.inflight.delete(id);};
        promise.then(release, release);
    }
    const done = (id: string, outcome: Outcome, remember = false): void => {
        if ('ok' in outcome && !outcome.ok) fail(id, outcome.code, outcome.reason, remember);
        settlers.get(id)?.(outcome);
        settlers.delete(id);
    };
    try {
        await decide(mine, needs, env, state, report, done);
    } finally {
        // 没决定完就出去了（取消、意外）：别让等着的读取永远挂着，它们会自己重来
        for (const id of [...settlers.keys()]) done(id, {aborted: true});
    }
    const retry: string[] = [];
    for (const [id, waiting] of joined) {
        const outcome = await waiting;
        if ('aborted' in outcome) retry.push(id);
        else if (outcome.ok) report.installed.push(id);
        else fail(id, outcome.code, outcome.reason, false);
    }
    if (retry.length && depth < 3) {
        const again = await ensureReadExtensions(new Map(retry.map(id => [id, needs.get(id) ?? []])), env, state, depth + 1);
        report.installed.push(...again.installed);
        report.missing.push(...again.missing);
    } else for (const id of retry) fail(id, 'E_INSTALL', 'Another read was installing this extension and did not finish', false);
    return report;
};

/** 自己登记的这批扩展：查库、要同意、逐个装。每一个的结果通过 done 交出去（同时到来的读取共享它） */
const decide = async <E extends LibraryEntry>(mine: string[], needs: Map<string, string[]>, env: ReadExtensionEnv<E>,
    state: ReadExtensionState, report: ReadExtensionReport,
    done: (id: string, outcome: Outcome, remember?: boolean) => void): Promise<void> => {
    if (!mine.length) return;
    const failAll = (ids: string[], code: ExtensionProblemCode, reason: string, remember: boolean): void => {
        for (const id of ids) done(id, {ok: false, code, reason}, remember);
    };
    let library: Awaited<ReturnType<ReadExtensionEnv<E>['library']>>;
    try { library = await env.library(); } catch (error) {
        env.check?.();
        const problem = problemOf(error, 'E_INSTALL');
        failAll(mine, problem.code, problem.reason, true);
        return;
    }
    // 权限在等库的时候被撤销：这些页降级成预览，不抛
    try { env.guard(); } catch (error) {
        env.check?.();
        const problem = problemOf(error, 'E_PERM');
        failAll(mine, problem.code, problem.reason, false);
        return;
    }
    const candidates: E[] = [];
    for (const extension of mine) {
        if (library.loaded.has(extension)) {
            // 扩展已经在，积木却不认识：版本对不上，装不装都没用
            done(extension, {ok: false, code: 'E_EXTENSION',
                reason: `Extension ${extension} is installed but does not provide ${(needs.get(extension) ?? []).join(', ')}`}, true);
            continue;
        }
        const entry = library.entries.find(item => item.id === extension && !item.hidden && !item.promptForUrl);
        if (!entry) {
            done(extension, {ok: false, code: 'E_EXTENSION',
                reason: `Extension ${extension} is not in the extension library (use list_extensions to find it)`}, true);
            continue;
        }
        candidates.push(entry);
    }
    if (!candidates.length) return;
    const ids = candidates.map(entry => entry.id);
    let allowed = false;
    try { allowed = await env.approve(ids); } catch (error) {
        env.check?.();
        const problem = problemOf(error, 'E_APPROVAL');
        failAll(ids, problem.code, problem.reason, false);
        return;
    }
    try { env.guard(); } catch (error) {
        env.check?.();
        const problem = problemOf(error, 'E_PERM');
        failAll(ids, problem.code, problem.reason, false);
        return;
    }
    if (!allowed) {
        failAll(ids, 'E_APPROVAL', 'The user declined installing the extension', true);
        return;
    }
    for (const entry of candidates) {
        try {
            env.guard();
        } catch (error) {
            env.check?.();
            const problem = problemOf(error, 'E_PERM');
            done(entry.id, {ok: false, code: problem.code, reason: problem.reason});
            continue;
        }
        try {
            const loaded = await installWithTimeout(entry, env, state);
            if (loaded) {
                report.installed.push(entry.id);
                if (!state.installedLog.includes(entry.id)) state.installedLog.push(entry.id);
                state.failures.delete(entry.id);
                done(entry.id, {ok: true});
            } else done(entry.id, {ok: false, code: 'E_INSTALL', reason: `Extension ${entry.id} did not load after installing`}, true);
        } catch (error) {
            env.check?.();
            const problem = problemOf(error, 'E_INSTALL');
            done(entry.id, {ok: false, code: problem.code, reason: problem.reason}, problem.code === 'E_INSTALL');
        }
    }
};
