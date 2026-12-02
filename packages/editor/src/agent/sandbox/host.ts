/**
 * run_sandbox_js 的宿主一侧：按路径和版本号取脚本、在 QuickJS 里跑、接住脚本的 vfs / tools / net 调用。
 *
 * 脚本的所有写入（vfs.write、vfs.remove、tools.call('write_file' / 'apply_patch')）进同一个暂存事务：
 * 运行期间脚本读得到自己刚写的；main 正常结束、所有检查都过了才一起写进作品；报错、超时、检查不过，一处都不写。
 * dryRun 时照样跑、照样检查，但不写，返回会改哪些文件。
 *
 * 例外：脚本里调运行工具（run、read_state、assert、view、read_logs）之前，先把已暂存的写入提交 ——
 * 要跑的是改过的作品。提交过的写入记在 committedBeforeRun 里，之后脚本出错也不回退（按轮撤销能撤）。
 * dryRun 里不许这样做（报 E_DRY_RUN）。
 */
import {stagePatch} from '../applyPatch';
import {Transaction, type TransactionResult} from '../transaction';
import {FileError, type VirtualFiles} from '../virtualFiles';
import {NetGate, type Approve} from './network';
import {DEFAULT_LIMITS, runScript, type RunLimits, type RunResult} from './runner';
import type {Runner} from './inWorker';

export const SCRIPT_DIR = '/自动化/scripts/'; // @i18n-ignore virtual path

/** 脚本里 tools.call 能调的工具：只读的查询 + 检查；写入经暂存；运行与调试 */
export type ToolCall = (name: string, args: Record<string, unknown>) => Promise<unknown>;
export const SCRIPT_TOOLS = ['get_overview', 'list_files', 'find_files', 'search_files', 'read_file', 'check', 'preview_edit', 'validate_test_suite', 'get_blocks_help',
    'get_guide', 'list_extensions', 'list_extension_sources', 'get_extension_blocks', 'lookup_extension', 'project_outline', 'list_scenes', 'write_file', 'apply_patch',
    'run', 'read_state', 'assert', 'view', 'read_logs'] as const;
/** 要跑作品的工具：跑之前先把暂存的写入提交，不然跑的是旧作品 */
const RUNTIME_TOOLS = new Set(['run', 'read_state', 'assert', 'view', 'read_logs']);

export interface RunOptions {
    path: string;
    expectedRev: string;
    input?: unknown;
    dryRun?: boolean;
    limits?: Partial<RunLimits>;
}

export interface SandboxRun extends RunResult {
    /** 写进作品的（或 dryRun 时会写的）文件 */
    changes?: TransactionResult;
    /** 调运行工具之前先提交了的写入 */
    committedBeforeRun?: TransactionResult[];
}

/** runner：编辑器里传 runInWorker（另开线程）；测试里用默认的 runScript（同一线程） */
export const runSandboxScript = async (files: VirtualFiles, readOnlyTools: ToolCall, approve: Approve,
    options: RunOptions, runner: Runner = runScript, runtimeTools?: ToolCall,
    operation?: {check(): void; signal: AbortSignal; cancel?(reason?: string): void}): Promise<SandboxRun> => {
    operation?.check();
    if (!options.path.startsWith(SCRIPT_DIR)) {
        throw new FileError('E_PERM', `Only scripts under ${SCRIPT_DIR} can run`, options.path);
    }
    const script = await files.read(options.path);
    if (script.kind !== 'script') throw new FileError('E_PERM', `Not an automation script: ${options.path}`, options.path);
    // 只跑刚读过的那个版本：脚本在这之间被改了就不跑，免得跑了没审过的代码
    if (!options.expectedRev || script.rev !== options.expectedRev) {
        throw new FileError('E_CONFLICT', `Script changed since it was read; read it again (${options.path})`,
            options.path, {rev: script.rev});
    }
    const limits = {...DEFAULT_LIMITS, ...options.limits};
    const lifetime = new AbortController();
    const cancel = (): void => lifetime.abort();
    const expire = (): void => { lifetime.abort(); operation?.cancel?.('Sandbox execution expired'); };
    if (operation?.signal.aborted) cancel();
    operation?.signal.addEventListener('abort', cancel, {once: true});
    const assertActive = (): void => {
        operation?.check();
        if (lifetime.signal.aborted) throw new FileError('E_TIMEOUT', 'Sandbox execution expired; further effects blocked');
    };
    files = files.withGuard(assertActive);
    let transaction = new Transaction(files);
    /** 中途提交过的批次：运行工具之前提交的，一并在结果里交代 */
    const earlyCommits: TransactionResult[] = [];
    const flush = async (reason: string): Promise<void> => {
        if (!transaction.size) return;
        if (options.dryRun) {
            throw new FileError('E_DRY_RUN', `Cannot ${reason} after staging writes in a dry run: the project would not contain them`);
        }
        earlyCommits.push(await transaction.commit(false));
        transaction = new Transaction(files);
    };
    const net = new NetGate(approve, script.path, undefined, undefined, {check: assertActive, signal: lifetime.signal});
    const call = async (method: string, raw: unknown): Promise<unknown> => {
        operation?.check();
        const args = (raw ?? {}) as Record<string, unknown>;
        switch (method) {
        case 'vfs.list': return files.list(String(args.prefix ?? ''));
        case 'vfs.read': return transaction.read(String(args.ref));
        case 'vfs.search': return files.search(String(args.query ?? ''), args.prefix as string | undefined,
            args.limit as number | undefined, args.mode as 'text' | 'opcode' | 'variable' | undefined);
        case 'vfs.write': {
            const ref = String(args.ref);
            // 不写 baseRev：已有文件按本批里的当前版本改，没有的新建
            let baseRev = args.baseRev as string | null | undefined;
            if (baseRev === undefined) baseRev = await transaction.read(ref).then(file => file.rev, () => null);
            await transaction.stage({op: 'write', ref, content: String(args.content ?? ''), baseRev});
            return {staged: ref};
        }
        case 'vfs.remove': {
            const ref = String(args.ref);
            const baseRev = (args.baseRev as string | undefined) ?? (await transaction.read(ref)).rev;
            await transaction.stage({op: 'delete', ref, baseRev});
            return {staged: ref};
        }
        case 'net.request': return net.request(raw);
        case 'tools.call': {
            const name = String(args.name);
            const toolArgs = (args.args ?? {}) as Record<string, unknown>;
            if (!(SCRIPT_TOOLS as readonly string[]).includes(name)) {
                throw new FileError('E_TOOL', `Tool not available in scripts: ${name}`);
            }
            if (name === 'write_file') {
                return call('vfs.write', {ref: toolArgs.ref, content: toolArgs.content, baseRev: toolArgs.baseRev});
            }
            if (name === 'apply_patch') {
                await stagePatch(transaction, String(toolArgs.patch ?? ''), toolArgs.baseRevs as Record<string, string>, files);
                return {staged: transaction.summary()};
            }
            if (name === 'read_file') return transaction.read(String(toolArgs.ref));
            if (RUNTIME_TOOLS.has(name)) {
                // 即使没有暂存写入，run 也会改变作品的运行状态；预演不能执行它。
                if (options.dryRun && name === 'run') {
                    throw new FileError('E_DRY_RUN', 'Cannot run the project in a dry run');
                }
                if (!runtimeTools) throw new FileError('E_TOOL', `Tool not available here: ${name}`);
                await flush(name);
                const value = await runtimeTools(name, toolArgs);
                // 截图在脚本里没用（看不到），只给尺寸：数据留给 MCP 那一层返回给模型
                if (name === 'view' && value && typeof value === 'object' && 'image' in value) {
                    const {image, ...rest} = value as {image: string};
                    return {...rest, imageBytes: Math.floor(image.slice(image.indexOf(',') + 1).length * 3 / 4)};
                }
                return value;
            }
            // check 对暂存内容也要能查：没给 content 时用本批里的
            if (name === 'check' && toolArgs.content === undefined) {
                const current = await transaction.read(String(toolArgs.ref));
                return readOnlyTools('check', {...toolArgs, content: current.content});
            }
            return readOnlyTools(name, toolArgs);
        }
        default: throw new FileError('E_TOOL', `Unknown sandbox call: ${method}`);
        }
    };
    const deadline = setTimeout(expire, limits.timeMs);
    let result!: SandboxRun;
    try {
        result = await runner(script.content, options.input ?? null, async (method, args) => {
            assertActive();
            const value = await call(method, args);
            assertActive();
            return value;
        }, limits);
        assertActive();
    } finally {
        if (!result || !result.ok) expire();
        clearTimeout(deadline);
        operation?.signal.removeEventListener('abort', cancel);
    }
    if (earlyCommits.length) {
        // 已经提交的那几批不会因为脚本后来出错而撤销：结果里说清楚，AI 可以用 undo_turn 整轮撤回
        result.committedBeforeRun = earlyCommits;
    }
    if (!result.ok || !transaction.size) return result;
    try {
        result.changes = await transaction.commit(!!options.dryRun);
    } catch (error) {
        const e = error as FileError;
        return {...result, ok: false, error: {code: e.code ?? 'E_COMMIT', message: e.message,
            ...(e.details === undefined ? {} : {details: e.details})}};
    }
    return result;
};
