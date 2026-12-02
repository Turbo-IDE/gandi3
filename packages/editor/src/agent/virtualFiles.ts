/** Project virtual files. Paths are display names; stable IDs identify entities. */
import type {Diagnostic} from '@/dsl';
import {sha256} from './sha256';
export type FileKind = 'blocks' | 'code' | 'script' | 'variables' | 'svg' | 'png' | 'pixels' | 'audio' | 'score' |
    'overview' | 'guide' | 'sprite' | 'order' | 'rig' | 'library' | 'folder' | 'test' | 'scene' | 'effect';
export interface VirtualFile {
    id: string; path: string; kind: FileKind; encoding: 'utf8' | 'base64'; size: number; rev: string; writable: boolean;
    /** list() only: size is an estimate (read_file reports the exact size). */
    approximate?: boolean;
    /** Sprite files: the "group" of a "group//name" sprite name. */
    folder?: string;
}
/** Call immediately before mutation, and committed immediately after it, before events or awaits. */
export interface CommitGuard {
    (): void;
    committed(id?: string, postContent?: string | Uint8Array): void;
}
export interface FileSource {
    id: string; path: string; kind: FileKind;
    /** Sprite files: the group part of a "group//name" sprite name (shown on list/read results). */
    folder?: string;
    /** scene.json of an unloaded scene: its content files are not in the tree; reading them reports E_SCENE_UNLOADED. */
    unloadedScene?: {id: string; name: string; spriteIds: string[]};
    get(): Promise<string | Uint8Array> | string | Uint8Array;
    /** Unabridged text for read_file full: true (get() may fold large list declarations). Defaults to get(). */
    getFull?(): Promise<string | Uint8Array> | string | Uint8Array;
    /**
     * Block pages: extension blocks the page uses that the current schema does not know (extension id -> opcodes).
     * Cheap (no printing); lets the read tools install those extensions first, or report the page as degraded.
     */
    extensionNeeds?(): Map<string, string[]>;
    /** Full hidden state, not just the printed text. Must be synchronous unless stamp is supplied. */
    revSeed?(): Promise<string> | string;
    /** Authoritative synchronous full raw state, including identity and restore dependencies. */
    stamp?(): string;
    /** Diagnostic components only; CAS still uses the full authoritative stamp. Never expose raw values. */
    revisionParts?(): Record<string, unknown>;
    /** Alternative to stamp: an authoritative synchronous full revision. */
    getRevision?(): string;
    put?(value: string | Uint8Array, commitGuard?: CommitGuard): Promise<void> | void;
    /** May return warnings (e.g. blocks that still name a deleted asset); they travel on the mutation receipt. */
    remove?(commitGuard?: CommitGuard): Promise<RemoveOutcome | void> | RemoveOutcome | void;
    /** Compile-time warnings/notes of the last put (blocks pages); taken once right after the commit and put on the receipt. */
    takeOutcome?(): MutationOutcome | undefined;
    /**
     * Read-only pre-flight for remove (e.g. the last costume): lets a batch fail before anything is written.
     * With a plan, deletions the same batch already accepted count (a sprite keeps one costume across the whole batch).
     */
    checkRemove?(plan?: RemovalPlan): void;
    /** Views of one underlying thing (a costume's svg/png/pixels files, a sound's audio/score files) share this key. */
    removalEntity?(): string;
    /** Whether the file may be deleted; defaults to canWrite (a read-only view may still be deletable). */
    canRemove?(): boolean;
    move?(toPath: string, commitGuard?: CommitGuard): Promise<string> | string;
    /**
     * Cheap listing metadata that must not materialize the content (binary assets: the asset's byte length).
     * Optional: without it, list() falls back to get() once per revision and caches the size.
     */
    meta?(): {size: number; binary: boolean};
    /**
     * Cheap size guess for files whose exact size needs the full (expensive) print/decode, e.g. a block page on a
     * project with thousands of variables. list() uses it only when no exact size is cached for this revision and marks
     * the entry approximate; read() and the cache give the exact size.
     */
    estimate?(): {size: number; binary: boolean};
    snapshot?(): unknown;
    restore?(state: unknown, commitGuard?: CommitGuard): Promise<void> | void;
    canWrite?(): boolean;
    check?(content: string): Promise<CheckResult> | CheckResult;
    /** Read-only prospective child validation; never used by write/CAS or source resolution. */
    checkChild?(path: string, content: string): Promise<CheckResult> | CheckResult;
}
export interface RemoveOutcome {warnings?: unknown[]}
/** Deletions accepted so far in one batch: entity keys already going away and per-owner counters for limits. */
export interface RemovalPlan {entities: Set<string>; tally: Map<string, number>}
/** Extra facts a write produced (DSL warnings, notes, whether the page round-trips unchanged). */
export interface MutationOutcome {
    warnings?: unknown[]; notes?: string[]; normalizedEqualsInput?: boolean;
    firstDifference?: {line: number; input: string; normalized: string};
    /** One-off advice for the caller (e.g. group a growing sprite list with "group//name"). */
    hint?: string;
}
export interface CheckContext {
    path: string; targetId: string; targetPath: string; stageId: string;
    page: 'existing' | 'prospective'; schema: 'core-and-installed';
}
export interface CheckResult {valid: boolean; diagnostics: Diagnostic[]; context?: CheckContext}
export interface SearchHit {id: string; path: string; line: number; column: number; preview: string}
export interface FileContent extends VirtualFile {content: string; revisionDependencies?: string[]}
/**
 * 读卸载场景的内容文件失败时怎么补救。默认的 background 运行器是另一份 VM：`scene_runtime load` 只加载运行器那份，
 * 编辑器里的文件仍然读不到；要让编辑器里的该场景可读，得在 host-stage 上加载（会动用户眼前的编辑器工程：场景变成已加载，
 * 前台与编辑场景不变，但舞台画面与内存占用会受影响，所以必须 confirmHostStage:true）。
 */
export const UNLOADED_SCENE_REMEDY = 'Loading it on the default background runner does not help: that is a separate VM and the editor ' +
    'files stay unreadable. To make this scene readable here, load it in the editor project with scene_runtime ' +
    '{action:"load", scene, runner:"host-stage", confirmHostStage:true}; that changes the project the user is looking at ' +
    '(the scene becomes loaded in the editor), so do it only when the user agrees.';
export const UNLOADED_SCENE_FIX = 'scene_runtime {action:"load", scene, runner:"host-stage", confirmHostStage:true} (changes the ' +
    "user's editor project; a plain load only affects the background runner), then list_files again";

export class FileError extends Error {
    constructor(readonly code: string, message: string, readonly path?: string, readonly details?: unknown) {
        super(message); this.name = 'FileError';
    }
}
const bytesOf = (content: string | Uint8Array): Uint8Array =>
    typeof content === 'string' ? new TextEncoder().encode(content) : content;
const isPromise = <T>(value: T | Promise<T>): value is Promise<T> =>
    !!value && typeof (value as Promise<T>).then === 'function';
const cloneContent = (value: string | Uint8Array): string | Uint8Array =>
    typeof value === 'string' ? value : value.slice();
const encodeBase64 = (bytes: Uint8Array): string => {
    let text = '';
    for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(text);
};
const decodeBase64 = (text: string): Uint8Array => {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text))
        throw new FileError('E_ENCODING', 'Invalid base64 content');
    try { return Uint8Array.from(atob(text), char => char.charCodeAt(0)); }
    catch { throw new FileError('E_ENCODING', 'Invalid base64 content'); }
};
export interface MutationReceipt {
    op: 'write' | 'create' | 'remove' | 'move' | 'restore';
    id: string; path: string;
    before: {id: string; path: string; rev: string; content: string | Uint8Array; snapshot?: unknown} | null;
    /** Exact state produced by this mutation, never a later asynchronous read. Null means deletion. */
    postRev: string | null;
    postContent?: string | Uint8Array;
    /** Non-fatal notes from the mutator (e.g. blocks that still name a deleted costume). */
    warnings?: unknown[];
    notes?: string[];
    normalizedEqualsInput?: boolean;
    firstDifference?: {line: number; input: string; normalized: string};
    hint?: string;
}
export interface MutationOptions {
    onCommitted?(receipt: MutationReceipt): void;
    /** Undo/rollback must not create another undo checkpoint. */
    observe?: boolean;
}
export interface WriteObserver {
    before(change: {op: 'write' | 'create' | 'remove'; file: FileSource | null; ref: string;
        original: string | Uint8Array | null; snapshot?: unknown}): void;
    after(change: {op: 'write' | 'create' | 'remove'; id: string; path: string; receipt: MutationReceipt}): void;
}
interface SharedState {queue: Promise<unknown>; observers: Set<WriteObserver>;
    revisions: Map<string, Record<string, string>>; sizes?: Map<string, {size: number; binary: boolean}>}

/*
 * Synchronous read-only scope in which expensive project-wide stamp ingredients (all variables, all
 * procedure blocks, the exported schema) are computed once instead of once per file. Nothing may mutate the
 * project inside a batch: it is only used by listing/manifest loops, never by CAS or write paths.
 */
let batchCache: Map<string, unknown> | null = null;
let memoSpentMs = 0;
/**
 * A scope lives for one whole list/manifest call and is only *active* inside its synchronous slices (it is handed to
 * revisionBatch for each slice), so the shared digests are computed once per call instead of once per time slice
 * and never leak into other code that runs while the call is awaiting. If the project changes between slices,
 * a revision computed afterwards mixes new per-file state with an older shared digest: it matches no live revision,
 * so a later write with it is a plain E_CONFLICT (never a false accept). Callers with a trusted epoch drop the scope
 * when the epoch moves.
 */
export type RevisionScope = Map<string, unknown>;
export const createRevisionScope = (): RevisionScope => new Map();
/** revisionParts 里属于「项目共享状态」而不是文件自身内容的键（积木页：变量、自制积木、扩展积木表、场景名）。 */
const SHARED_REVISION_PARTS = new Set(['sharedVariables', 'procedures', 'schema', 'sceneNames']);

export const revisionBatch = <T>(run: () => T, scope?: RevisionScope): T => {
    if (batchCache) return run();
    batchCache = scope ?? new Map();
    try { return run(); } finally { batchCache = null; }
};
export const batchMemo = <T>(key: string, compute: () => T): T => {
    if (!batchCache) return compute();
    if (batchCache.has(key)) return batchCache.get(key) as T;
    const started = clock();
    const value = compute();
    memoSpentMs += clock() - started; // shared digests are paid once per call: not part of a slice's time budget
    batchCache.set(key, value);
    return value;
};
/** 规范路径的一段（`名字~标识` 或 `名字~标识.扩展名`）是不是用户只写了名字的那一段。标识最多 6 个字符，每个最多转义成 3 个。 */
const looseSegment = (written: string, canonical: string): boolean => {
    for (let dot = written.length; dot >= 0; dot = written.lastIndexOf('.', dot - 1)) {
        const name = written.slice(0, dot), extension = written.slice(dot);
        if (name && canonical.startsWith(`${name}~`) && canonical.endsWith(extension)) {
            const middle = canonical.length - name.length - 1 - extension.length;
            if (middle >= 1 && middle <= 18) return true;
        }
        if (dot === 0) break;
    }
    return false;
};

const removable = (file: FileSource): boolean => file.canRemove ? file.canRemove() : file.canWrite?.() !== false;
const clock = (): number => typeof performance !== 'undefined' ? performance.now() : Date.now();
/** Clock for slice budgets: advances with real time except while a shared (once-per-call) digest is computed. */
export const budgetClock = (): number => clock() - memoSpentMs;
/**
 * Release the thread without a timer. Background tabs clamp setTimeout to about one tick per second, which turned
 * a few hundred slices into minutes; scheduler.yield() and a MessagePort task are not throttled.
 */
let yieldOverride: (() => Promise<void>) | null = null;
export const setYieldImplementation = (impl: (() => Promise<void>) | null): void => {yieldOverride = impl;};
export const releaseThread = (): Promise<void> => {
    if (yieldOverride) return yieldOverride();
    const scheduler = (globalThis as {scheduler?: {yield?: () => Promise<void>}}).scheduler;
    if (typeof scheduler?.yield === 'function') return scheduler.yield();
    if (typeof MessageChannel !== 'undefined') {
        return new Promise<void>(resolve => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {channel.port1.onmessage = null; channel.port1.close(); resolve();};
            channel.port2.postMessage(0);
        });
    }
    return new Promise<void>(resolve => setTimeout(resolve, 0));
};
/** Cooperative yielding for long synchronous loops: returns a function to await between items. */
export const createYielder = (budgetMs = 8): (() => Promise<boolean>) => {
    let start = budgetClock();
    return async () => {
        if (budgetClock() - start < budgetMs) return false;
        await releaseThread();
        start = budgetClock();
        return true;
    };
};
/** Least-recently-used caches keyed by file id + revision: sizes of printed content, diagnostic revision parts. */
const SIZE_CACHE_LIMIT = 65536;
const REVISION_PARTS_LIMIT = 2048;
export interface ListOptions {
    kind?: Iterable<string> | null;
    exclude?: Iterable<string> | null;
    /** Extra source-level filter, applied before any revision or content is computed. */
    filter?: (file: FileSource) => boolean;
    /** Called between files, so cancellation takes effect inside a long listing. */
    check?: () => void;
}
export class VirtualFiles {
    private readonly shared: SharedState;
    constructor(private readonly sources: () => FileSource[],
        private readonly create?: (path: string, content: string, guard?: CommitGuard) => Promise<string | void> | string | void,
        private readonly operationGuard: () => void = () => {}, shared?: SharedState) {
        this.shared = shared ?? {queue: Promise.resolve(), observers: new Set(), revisions: new Map()};
    }
    withGuard(guard: () => void): VirtualFiles {
        return new VirtualFiles(this.sources, this.create, () => {this.assertCurrent(); guard();}, this.shared);
    }
    scoped(context: {assertCurrent(): void} | {check(): void}): VirtualFiles {
        return this.withGuard(() => 'assertCurrent' in context ? context.assertCurrent() : context.check());
    }
    assertCurrent(): void {this.operationGuard();}
    observe(observer: WriteObserver): () => void {
        this.shared.observers.add(observer); return () => this.shared.observers.delete(observer);
    }
    source(ref: string): FileSource | null {try {return this.resolve(ref);} catch {return null;}}
    sourceList(): FileSource[] {this.assertCurrent(); return this.sources();}
    /**
     * 把省略了 `~标识` 的路径换成规范路径：`/主场景/Hero/造型/idle.svg` → `/主场景~ab12cd/Hero~x9…/造型/idle~q1….svg`。
     * 规范路径里的标识是 Scratch 原始 id 的前几位，会带反引号、`*`、`;` 这类字符，写进命令行很容易被 shell 吃掉；
     * 所以允许每一段只写名字。逐段比：这一层有同名的就用它；没有就找「名字~标识[.扩展名]」，唯一才认，
     * 多个报 E_AMBIGUOUS 并列出候选；一个都对不上的那一段及其后面原样保留（可能是要新建的东西）。
     * 文件 id（不以 / 开头）不动。
     */
    canonicalPath(ref: string): string {
        if (!ref.startsWith('/') || ref === '/') return ref;
        const sources = this.sources();
        if (sources.some(file => file.path === ref)) return ref;
        const wanted = ref.split('/').slice(1);
        const done: string[] = [];
        for (let depth = 0; depth < wanted.length; depth++) {
            const part = wanted[depth];
            if (part === '') { done.push(part); continue; } // 结尾的斜杠
            const base = `/${done.map(item => `${item}/`).join('')}`;
            const names = new Set<string>();
            for (const file of sources) {
                if (!file.path.startsWith(base)) continue;
                const rest = file.path.slice(base.length);
                const cut = rest.indexOf('/');
                names.add(cut < 0 ? rest : rest.slice(0, cut));
            }
            if (names.has(part)) { done.push(part); continue; }
            const loose = [...names].filter(name => looseSegment(part, name));
            if (loose.length > 1) throw new FileError('E_AMBIGUOUS', `${base}${part} matches ${loose.length} entries; write the one you mean in full`, ref,
                {candidates: loose.slice(0, 20).map(name => `${base}${name}`)});
            if (!loose.length) return `/${[...done, ...wanted.slice(depth)].join('/')}`;
            done.push(loose[0]);
        }
        return `/${done.join('/')}`;
    }
    private resolve(ref: string): FileSource {
        this.assertCurrent();
        ref = this.canonicalPath(ref);
        const matches = this.sources().filter(file => file.id === ref || file.path === ref);
        if (!matches.length) throw this.missing(ref);
        if (matches.length > 1) throw new FileError('E_AMBIGUOUS', `Ambiguous virtual path: ${ref}; use file ID`, ref);
        return matches[0];
    }
    /** No await in this function: compare and mutation must occupy the same JS turn. */
    revisionNow(ref: string | FileSource): string {
        const file = typeof ref === 'string' ? this.resolve(ref) : ref;
        this.assertCurrent();
        let state: string;
        if (file.getRevision) state = `revision:${file.getRevision()}`;
        else if (file.stamp) state = `stamp:${file.stamp()}`;
        else {
            const content = file.get(); const seed = file.revSeed?.();
            if (isPromise(content) || (seed !== undefined && isPromise(seed))) {
                // Observe rejection of unsupported async getters without leaking unhandled rejections.
                if (isPromise(content)) void content.catch(() => {});
                if (seed !== undefined && isPromise(seed)) void seed.catch(() => {});
                throw new FileError('E_CAS_UNSUPPORTED', 'Async sources require a synchronous full stamp/revision', file.path);
            }
            state = seed === undefined ? sha256(content) : `${sha256(content)}:${seed}`;
        }
        return sha256(JSON.stringify([file.id, file.path, state]));
    }
    private recordParts(file: FileSource, rev: string): void {
        this.shared.revisions.set(`${file.id}:${rev}`, this.parts(file));
        while (this.shared.revisions.size > REVISION_PARTS_LIMIT) this.shared.revisions.delete(this.shared.revisions.keys().next().value!);
    }
    private parts(file: FileSource): Record<string, string> {
        return Object.fromEntries(Object.entries(file.revisionParts?.() ?? {}).map(([key, value]) =>
            [key, sha256(JSON.stringify(value) ?? 'null')]));
    }
    private conflict(file: FileSource, expectedRev: string): FileError {
        const actualRev = this.revisionNow(file);
        const before = this.shared.revisions.get(`${file.id}:${expectedRev}`);
        const after = this.parts(file);
        const changed = before ? [...new Set([...Object.keys(before), ...Object.keys(after)])]
            .filter(key => before[key] !== after[key]) : [];
        // 只有跨文件共享的那几部分变了：这个文件自己的内容没动，改动来自别处（变量、自制积木、扩展积木表）
        const dependencyOnly = changed.length > 0 && changed.every(key => SHARED_REVISION_PARTS.has(key));
        return new FileError('E_CONFLICT', dependencyOnly ?
            `Content of ${file.path} is unchanged; only shared dependencies changed (${changed.join(', ')}), so the revision moved. ` +
            'Read it again to get the new revision and resend the same edit; it is not retried automatically because ' +
            'the changed dependency may change what the edit means.' :
            `File or shared dependencies changed since it was read: ${file.path}. ` +
            'Read it again and reapply the intended edit; never retry with a new revision blindly.', file.path,
        {expectedRev, actualRev, changed: changed.length ? changed : ['unknown'], ...(dependencyOnly ? {contentUnchanged: true} : {}),
            dependencies: Object.keys(after), retry: 'read file and reapply', cas: 'full-state'});
    }
    /**
     * A revision that moved only through shared dependencies (a block page also hashes the project's variables and
     * procedures) while the file's own content still hashes to contentSha256: the revision to write at now, or null.
     * Used where the caller proves what it based its edit on (write_files baseSha256, or a batch whose own earlier
     * writes moved the dependency); any other change stays a conflict.
     */
    rebasedRev(ref: string, expectedRev: string, contentSha256: string): string | null {
        const file = this.resolve(ref);
        const actual = this.revisionNow(file);
        if (actual === expectedRev) return actual;
        const before = this.shared.revisions.get(`${file.id}:${expectedRev}`);
        if (!before) return null;
        const after = this.parts(file);
        const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key]);
        if (!changed.length || !changed.every(key => SHARED_REVISION_PARTS.has(key))) return null;
        const content = file.get();
        if (isPromise(content)) { void content.catch(() => {}); return null; }
        return sha256(content) === contentSha256 ? actual : null;
    }
    private describe(file: FileSource, content: string | Uint8Array, rev: string): VirtualFile {
        return {id: file.id, path: file.path, kind: file.kind, encoding: typeof content === 'string' ? 'utf8' : 'base64',
            size: bytesOf(content).length, rev, writable: !!file.put && file.canWrite?.() !== false,
            ...(file.folder ? {folder: file.folder} : {})};
    }
    /**
     * Metadata only. Filters (prefix/kind/exclude/filter) run before anything is stamped or read; the revision
     * is computed per remaining file in time-sliced synchronous batches, so the editor thread is released
     * between batches and a cancelled operation stops at the next file.
     */
    async list(prefix = '', options: ListOptions = {}): Promise<VirtualFile[]> {
        this.assertCurrent();
        prefix = this.canonicalPath(prefix);
        const only = options.kind ? new Set(options.kind) : null;
        const except = options.exclude ? new Set(options.exclude) : null;
        const candidates = this.sources().filter(file => file.path.startsWith(prefix) &&
            (!only || only.has(file.kind)) && (!except || !except.has(file.kind)) &&
            (!options.filter || options.filter(file)));
        const sizes = (this.shared.sizes ??= new Map());
        const result: VirtualFile[] = [];
        const breathe = createYielder();
        // One scope for the whole call: the project-wide digests are computed once, not once per time slice.
        const scope = createRevisionScope();
        const touch = (key: string): {size: number; binary: boolean} | undefined => {
            const hit = sizes.get(key);
            if (hit) {sizes.delete(key); sizes.set(key, hit);} // LRU: a re-listed file stays cached
            return hit;
        };
        for (let at = 0; at < candidates.length;) {
            this.assertCurrent(); options.check?.();
            const slice: Array<{file: FileSource; rev?: string; writable: boolean; known?: {size: number; binary: boolean};
                guess?: {size: number; binary: boolean}}> = [];
            const sliceStart = budgetClock();
            revisionBatch(() => {
                for (; at < candidates.length && (!slice.length || budgetClock() - sliceStart < 8); at++) {
                    const file = candidates[at];
                    let rev: string | undefined;
                    try {rev = this.revisionNow(file);} catch (error) {
                        if (!(error instanceof FileError) || error.code !== 'E_CAS_UNSUPPORTED') throw error;
                    }
                    if (rev !== undefined && file.revisionParts && !this.shared.revisions.has(`${file.id}:${rev}`)) {
                        // Lets a conflict on a revision that was only ever listed still name what changed.
                        try {this.recordParts(file, rev);} catch { /* diagnostics only */ }
                    }
                    const known = rev === undefined ? undefined : file.meta?.() ?? touch(`${file.id}:${rev}`);
                    slice.push({file, rev, writable: !!file.put && file.canWrite?.() !== false, known,
                        guess: known || rev === undefined ? undefined : file.estimate?.()});
                }
            }, scope);
            for (const item of slice) {
                const {file, writable} = item;
                let rev = item.rev;
                if (rev === undefined) {
                    // Async source without a synchronous stamp: the legacy full read.
                    const {content: _content, revisionDependencies: _deps, ...metadata} = await this.read(file.id);
                    result.push(metadata);
                    continue;
                }
                let known = item.known;
                if (!known && item.guess) {
                    result.push({id: file.id, path: file.path, kind: file.kind, encoding: item.guess.binary ? 'base64' : 'utf8',
                        size: item.guess.size, rev, writable, approximate: true, ...(file.folder ? {folder: file.folder} : {})});
                    continue;
                }
                if (!known) {
                    const pending = file.get();
                    const content = isPromise(pending) ? await pending : pending; this.assertCurrent();
                    known = {size: bytesOf(content).length, binary: typeof content !== 'string'};
                    // The project may have changed while an asynchronous get() was pending: only cache under the revision it
                    // was read at (a synchronous get() cannot interleave with anything).
                    let live: string | undefined = rev;
                    if (isPromise(pending)) {
                        try {live = revisionBatch(() => this.revisionNow(file), scope);} catch { live = undefined; }
                        if (live !== undefined && live !== rev) rev = live;
                    }
                    if (live !== undefined) {
                        sizes.set(`${file.id}:${rev}`, known);
                        while (sizes.size > SIZE_CACHE_LIMIT) sizes.delete(sizes.keys().next().value!);
                    }
                }
                result.push({id: file.id, path: file.path, kind: file.kind,
                    encoding: known.binary ? 'base64' : 'utf8', size: known.size, rev, writable,
                    ...(file.folder ? {folder: file.folder} : {})});
            }
            await breathe();
        }
        return result;
    }
    /** full: true returns the unabridged text (block pages fold large list declarations by default). */
    async read(ref: string, options: {full?: boolean} = {}): Promise<FileContent> {
        const file = this.resolve(ref);
        let rev: string | undefined;
        let parts: Record<string, string> | undefined;
        try {
            // One batch: revision and diagnostic parts share the project-wide stamp ingredients.
            ({rev, parts} = revisionBatch(() => ({rev: this.revisionNow(file), parts: this.parts(file)})));
        } catch (error) {
            if (!(error instanceof FileError) || error.code !== 'E_CAS_UNSUPPORTED') throw error;
        }
        const seed = rev === undefined ? file.revSeed?.() : undefined;
        const content = cloneContent(await (options.full && file.getFull ? file.getFull() : file.get()));
        const rawSeed = await seed;
        this.assertCurrent();
        if (rev !== undefined && this.revisionNow(this.resolve(file.id)) !== rev)
            throw new FileError('E_CONFLICT', `File changed while being read: ${file.path}`, file.path);
        rev ??= sha256(JSON.stringify([file.id, file.path, rawSeed === undefined ? sha256(content) : `${sha256(content)}:${rawSeed}`]));
        parts ??= this.parts(file);
        this.shared.revisions.set(`${file.id}:${rev}`, parts);
        while (this.shared.revisions.size > REVISION_PARTS_LIMIT) this.shared.revisions.delete(this.shared.revisions.keys().next().value!);
        const exact = this.describe(file, content, rev);
        const sizes = (this.shared.sizes ??= new Map());
        // The unabridged text of a folded file is a different size: never cache it as the listing size.
        if (!(options.full && file.getFull)) {
            sizes.delete(`${file.id}:${rev}`);
            sizes.set(`${file.id}:${rev}`, {size: exact.size, binary: exact.encoding === 'base64'});
            while (sizes.size > SIZE_CACHE_LIMIT) sizes.delete(sizes.keys().next().value!);
        }
        return {...exact, content: typeof content === 'string' ? content : encodeBase64(content),
            revisionDependencies: Object.keys(parts)};
    }
    hasChecker(ref: string): boolean {return !!this.resolve(ref).check;}
    canRemove(ref: string): boolean {const f = this.resolve(ref); return !!f.remove && removable(f);}
    canMove(ref: string): boolean {const f = this.resolve(ref); return !!f.move && f.canWrite?.() !== false;}
    /** Run work in the same queue as every file write (scene_edit uses it so two requests never interleave). */
    exclusive<T>(work: () => Promise<T>): Promise<T> {return this.enqueue(work);}
    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        this.assertCurrent();
        const operation = this.shared.queue.catch(() => undefined).then(() => {this.assertCurrent(); return work();});
        this.shared.queue = operation;
        return operation;
    }
    private permission(file: FileSource, op?: MutationReceipt['op']): void {
        this.assertCurrent();
        if (op === 'remove' ? !removable(file) : file.canWrite?.() === false) throw new FileError('E_PERM', `Editing unavailable: ${file.path}`, file.path);
    }
    private async mutate(op: MutationReceipt['op'], ref: string, baseRev: string | null,
        invoke: (file: FileSource | null, guard: CommitGuard, before: string | Uint8Array | null) => unknown,
        options: MutationOptions, destination?: string, intended?: string | Uint8Array): Promise<MutationReceipt> {
        const file = baseRev === null ? null : this.resolve(ref);
        if (file) this.permission(file, op);
        if (baseRev !== null && !baseRev) throw new FileError('E_BASE_REV', 'baseRev is required', ref);
        if (file && this.revisionNow(file) !== baseRev) throw this.conflict(file, baseRev!);
        let original: string | Uint8Array | null = null;
        if (file) {
            // Deleting never needs the content: a codec that cannot decode the view must not stop the delete.
            try {original = cloneContent(await file.get());} catch (error) {
                if (op !== 'remove') throw error;
                original = '';
            }
        }
        this.assertCurrent();
        let before: MutationReceipt['before'] = null;
        let receipt: MutationReceipt | undefined;
        let atBoundary = false;
        let boundaryChecked = false;
        const guard = (() => {
            this.assertCurrent();
            if (receipt) throw new FileError('E_CAS_PROTOCOL', 'Mutation already committed', ref);
            if (file) {
                const live = this.resolve(file.id); this.permission(live, op);
                if (this.revisionNow(live) !== baseRev) throw this.conflict(live, baseRev!);
                if (atBoundary) before = {id: live.id, path: live.path, rev: baseRev!, content: original!,
                    ...(live.snapshot ? {snapshot: live.snapshot()} : {})};
            }
            if (destination && this.sources().some(f => f.path === destination && f.id !== file?.id))
                throw new FileError('E_CONFLICT', `File already exists: ${destination}`, destination);
            if (!file && this.sources().some(f => f.path === ref || f.id === ref))
                throw new FileError('E_CONFLICT', `File already exists: ${ref}`, ref);
            if (atBoundary) boundaryChecked = true;
        }) as CommitGuard;
        guard.committed = (id?: string, suppliedContent?: string | Uint8Array) => {
            if (receipt) throw new FileError('E_CAS_PROTOCOL', 'Duplicate commit notification', ref);
            if (!boundaryChecked) throw new FileError('E_CAS_PROTOCOL', 'Mutator omitted final guard before mutation', ref);
            const live = op === 'remove' ? null : this.resolve(id || file?.id || ref);
            let postContent = suppliedContent ?? (op === 'write' && original instanceof Uint8Array && typeof intended === 'string' ?
                decodeBase64(intended) : intended);
            // Async sources use the intended content and authoritative stamp. Never await a post-read.
            const postRev = live ? this.revisionNow(live) : null;
            if (live) {
                try {
                    const value = live.get();
                    if (!isPromise(value)) postContent = cloneContent(value);
                    else void value.catch(() => {});
                } catch {
                    // A text projection can fail after a valid raw mutation (e.g. unavailable schema).
                    // Keep the raw revision receipt so failure reporting/rollback still knows what we own.
                }
            }
            receipt = {op, id: live?.id ?? file!.id, path: live?.path ?? file!.path, before, postRev, postContent};
            options.onCommitted?.(receipt);
            if (options.observe !== false) {
                const eventOp = op === 'create' ? 'create' : op === 'remove' ? 'remove' : 'write';
                for (const observer of this.shared.observers) {
                    observer.before({op: eventOp, file, ref, original, snapshot: before?.snapshot});
                    observer.after({op: eventOp, id: receipt.id, path: receipt.path, receipt});
                }
            }
        };
        guard();
        atBoundary = true;
        const outcome = invoke(file, guard, original);
        const result = isPromise(outcome) ? await outcome : outcome;
        if (!receipt) throw new FileError('E_CAS_PROTOCOL', 'Mutator did not report its synchronous commit boundary', ref);
        const warnings = (result as RemoveOutcome | undefined)?.warnings;
        if (op === 'remove' && Array.isArray(warnings) && warnings.length) (receipt as MutationReceipt).warnings = warnings;
        if (op === 'write' || op === 'create') {
            let outcome: MutationOutcome | undefined;
            try { outcome = this.resolve(receipt!.id).takeOutcome?.(); } catch { /* the file may be gone again */ }
            if (outcome) {
                const target = receipt as MutationReceipt;
                if (outcome.warnings?.length) target.warnings = outcome.warnings;
                if (outcome.notes?.length) target.notes = outcome.notes;
                if (outcome.normalizedEqualsInput !== undefined) target.normalizedEqualsInput = outcome.normalizedEqualsInput;
                if (outcome.firstDifference) target.firstDifference = outcome.firstDifference;
                if (outcome.hint) target.hint = outcome.hint;
            }
        }
        this.assertCurrent();
        return receipt!;
    }
    private async receiptContent(receipt: MutationReceipt): Promise<FileContent> {
        const file = this.resolve(receipt.id); const value = receipt.postContent;
        if (value === undefined) {
            const current = await this.read(receipt.id);
            if (current.rev !== receipt.postRev) throw new FileError('E_CONFLICT',
                'File changed after mutation; exact post-write revision was retained for rollback', receipt.path);
            return current;
        }
        return {...this.describe(file, value, receipt.postRev!), content: typeof value === 'string' ? value : encodeBase64(value)};
    }
    write(ref: string, content: string, baseRev: string | null, options: MutationOptions = {}): Promise<FileContent> {
        return this.enqueue(async () => {
            // 新建时父目录也可以只写名字。但整条路径对上了一个已有文件时保持原样：那是「新建一个同名的」，
            // 由创建方按原来的规则拒绝（E_CREATE：名字已被占用），不改成「文件已存在」。
            const canonical = this.canonicalPath(ref);
            if (baseRev !== null || !this.sources().some(file => file.path === canonical)) ref = canonical;
            const receipt = await this.mutate(baseRev === null ? 'create' : 'write', ref, baseRev, (file, guard, before) => {
                if (!file) {
                    if (!this.create) throw new FileError('E_CREATE', 'File creation is unavailable', ref);
                    return this.create(ref, content, guard);
                }
                if (!file.put) throw new FileError('E_READ_ONLY', `Read-only virtual file: ${file.path}`, file.path);
                return file.put(typeof before === 'string' ? content : decodeBase64(content), guard);
            }, options, undefined, content);
            const posted = await this.receiptContent(receipt);
            const extras: MutationOutcome = {};
            if (receipt.warnings?.length) extras.warnings = receipt.warnings;
            if (receipt.notes?.length) extras.notes = receipt.notes;
            if (receipt.normalizedEqualsInput !== undefined) extras.normalizedEqualsInput = receipt.normalizedEqualsInput;
            if (receipt.firstDifference) extras.firstDifference = receipt.firstDifference;
            if (receipt.hint) extras.hint = receipt.hint;
            return Object.keys(extras).length ? {...posted, ...extras} : posted;
        });
    }
    move(ref: string, toPath: string, baseRev: string, options: MutationOptions = {}): Promise<FileContent> {
        toPath = this.canonicalPath(toPath);
        return this.enqueue(async () => this.receiptContent(await this.mutate('move', ref, baseRev, (file, guard) => {
            if (!file?.move) throw new FileError('E_READ_ONLY', `This file cannot be moved: ${ref}`, ref);
            return file.move(toPath, guard);
        }, options, toPath)));
    }
    remove(ref: string, baseRev: string, options: MutationOptions = {}): Promise<void> {
        return this.enqueue(async () => {await this.mutate('remove', ref, baseRev, (file, guard) => {
            if (!file?.remove) throw new FileError('E_READ_ONLY', `This file cannot be deleted: ${ref}`, ref);
            return file.remove(guard);
        }, options);});
    }
    /**
     * Throws the specific reason a delete would be refused (last costume, ...); no-op for deletable files.
     * With a plan the check is batch-aware: returns 'duplicate' for a view of an entity the batch already deletes
     * (its png and its pixels file, a sound's audio and score), which must then be skipped, not deleted twice.
     */
    checkRemove(ref: string, plan?: RemovalPlan): 'ok' | 'duplicate' {
        const file = this.resolve(ref);
        if (!file.remove || !removable(file)) throw new FileError('E_READ_ONLY', `This file cannot be deleted: ${file.path}`, file.path);
        const entity = plan ? file.removalEntity?.() : undefined;
        if (plan && entity && plan.entities.has(entity)) return 'duplicate';
        file.checkRemove?.(plan);
        if (plan && entity) plan.entities.add(entity);
        return 'ok';
    }
    /**
     * The error for a ref that matches no file. A ref that is a directory (a sprite folder, a costume folder)
     * gets the way to do what the caller probably meant instead of a bare "no such file".
     */
    missing(ref: string): FileError {
        if (ref === '' || ref === '/') return new FileError('E_NOT_FOUND', `No virtual file: ${JSON.stringify(ref)}`, ref);
        const asleep = this.sources().find(file => file.kind === 'scene' && file.unloadedScene && file.path !== ref &&
            (ref.startsWith(file.path.slice(0, -'scene.json'.length)) ||
                file.unloadedScene.spriteIds.some(id => ref.includes(`:${id}`) && /^[a-z-]+:/.test(ref))));
        if (asleep?.unloadedScene) return new FileError('E_SCENE_UNLOADED', `Scene "${asleep.unloadedScene.name}" is unloaded, so its content files are not available. ` +
            `${UNLOADED_SCENE_REMEDY} Reading never loads a scene for you.`, ref,
        {scene: asleep.unloadedScene.id, sceneName: asleep.unloadedScene.name, sceneJson: asleep.path,
            hint: UNLOADED_SCENE_REMEDY, fix: UNLOADED_SCENE_FIX});
        const directory = ref.endsWith('/') ? ref : `${ref}/`;
        const inside = this.sources().filter(file => file.path.startsWith(directory));
        if (!inside.length) return new FileError('E_NOT_FOUND', `No virtual file: ${ref}`, ref);
        const sprite = inside.find(file => file.kind === 'sprite' && file.path === `${directory}sprite.json`);
        const hint = sprite ?
            `To delete the sprite, delete ${sprite.path} (Delete File on sprite.json removes the sprite with its costumes, sounds and pages).` :
            'Directories are not files: delete the individual files inside it (a costume, sound or page), or its sprite.json to delete a sprite.';
        return new FileError('E_NOT_FOUND', `${ref} is a directory, not a file. ${hint}`, ref,
            {directory: true, ...(sprite ? {spriteJson: sprite.path} : {}), fix: hint});
    }
    restore(ref: string, snapshot: unknown, baseRev: string, options: MutationOptions = {}): Promise<FileContent> {
        return this.enqueue(async () => this.receiptContent(await this.mutate('restore', ref, baseRev, (file, guard) => {
            if (!file?.restore) throw new FileError('E_READ_ONLY', `Raw restore unavailable: ${ref}`, ref);
            return file.restore(snapshot, guard);
        }, options)));
    }
    async check(ref: string, content?: string): Promise<CheckResult> {
        ref = this.canonicalPath(ref);
        let file: FileSource;
        try {file = this.resolve(ref);} catch (error) {
            if (!(error instanceof FileError) || error.code !== 'E_NOT_FOUND' || content === undefined) throw error;
            // The canonical target directory is explicit context. Do not fall back to the editing
            // target, another scene, a guessed file ID, or the mutation/create callback.
            const owners = this.sourceList().filter(source => source.kind === 'sprite' && source.checkChild &&
                ref.startsWith(source.path.slice(0, -'sprite.json'.length)));
            if (!owners.length) throw error;
            if (owners.length !== 1) throw new FileError('E_AMBIGUOUS', 'Ambiguous check target; use its canonical path', ref);
            const result = await owners[0].checkChild!(ref, content); this.assertCurrent(); return result;
        }
        if (!file.check) throw new FileError('E_CHECK', `No checker for ${file.path}`, file.path);
        const value = content ?? await file.get(); this.assertCurrent();
        if (typeof value !== 'string') throw new FileError('E_ENCODING', 'Checker expects text', file.path);
        const result = await file.check(value); this.assertCurrent(); return result;
    }
    async search(query: string, prefix = '', limit = 100, mode: 'text' | 'opcode' | 'variable' = 'text'): Promise<SearchHit[]> {
        if (!query) throw new FileError('E_QUERY', 'Search query is required');
        prefix = this.canonicalPath(prefix);
        // 操作码 `ext_block` 在页面文字里是 `ext.block`；扩展 id 自己带下划线时（`my_ext_go`）不知道哪个 `_` 是分界，每个位置都试
        const needles = mode === 'opcode' ? [...new Set([...query].flatMap((char, at) => char === '_' ? [`${query.slice(0, at)}.${query.slice(at + 1)}`] : []))]
            .map(item => item.toLocaleLowerCase()) : [query.toLocaleLowerCase()];
        if (!needles.length) needles.push(query.toLocaleLowerCase());
        const hits: SearchHit[] = [];
        const breathe = createYielder();
        for (const file of this.sourceList()) {
            if (!file.path.startsWith(prefix) || file.kind === 'png' || file.kind === 'audio') continue;
            const content = await file.get(); this.assertCurrent();
            await breathe(); this.assertCurrent();
            if (typeof content !== 'string') continue;
            const lines = content.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i]; let from = 0;
                while (hits.length < limit) {
                    const lower = line.toLocaleLowerCase();
                    const found = needles.map(item => ({item, at: lower.indexOf(item, from)})).filter(entry => entry.at >= 0)
                        .sort((a, b) => a.at - b.at)[0];
                    if (!found) break;
                    const {item: needle, at} = found;
                    hits.push({id: file.id, path: file.path, line: i + 1, column: at + 1,
                        preview: line.slice(Math.max(0, at - 80), at + needle.length + 80)});
                    from = at + needle.length;
                }
                if (hits.length >= limit) return hits;
            }
        }
        return hits;
    }
}