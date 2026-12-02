import {t} from '@/i18n';
import {engine} from '@/vm/engine';
import {getCollabState} from '@/collab/session';
import {flushEditors} from '@/paint2/ui/editorSync';
import {createOperation, onProjectOperationChange, operationWait, projectOperationState, keepProjectIdentityOnce,
    type OperationContext} from '@/agent/operation';
import {FileError} from '@/agent/virtualFiles';
import {AUTO_KINDS, allRows, belongsTo, deleteMany, deleteRow, getRow, infoOf, loadedExtensionsOf, projectKey, prune, putRow,
    saveVersion, usageReport, versionBytes, type UsageReport, type VersionInfo, type VersionRow} from '@/history/local';
import type {VersionKind} from '@/history/types';

/**
 * 版本历史的「本机」那一半：存、列、删、还原，以及什么时候自动存。界面在 history/，存储格式在 history/local.ts。
 *
 * 文件还叫 restore/：CLI 的 save_restore_point / list_restore_points / restore 走的是这里，
 * 「还原点」就是本机版本。
 *
 * ## 什么时候存
 *
 * - 停手之后：改过作品、停手 QUIET_MS 存一个「自动」；一直在改的话最多隔 autoInterval() 分钟一个（0 = 不自动存）。
 * - 保存成功时：noteSaved() 记一个「保存时」，和刚才那个一样就只把它标成保存时。
 * - CLI 每一轮开始前、场景操作前、还原前：调用方各自存。
 * - 手动：界面上「存一个版本」、CLI 的 save_restore_point。
 * - 内容和上一个版本一字不差的不重存（history/local.ts）。预览旧版本期间一概不存（setHistorySuspended）。
 */

export type RestoreKind = VersionKind;
export type RestorePoint = VersionRow;
export type RestorePointInfo = VersionInfo;

/* --- 订阅（界面用 useSyncExternalStore 读） --- */

const listeners = new Set<() => void>();
let cached: RestorePointInfo[] | null = null;
let generation = 0;
let loadingGeneration = -1;
let failed: unknown = null;
const EMPTY: RestorePointInfo[] = [];

const announce = (): void => {
    cached = null;
    generation++;
    for (const fn of [...listeners]) fn();
};

export const onRestorePointsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
};

/** 当前作品的本机版本（新的在前）。第一次调先返回空的，读完再通知。 */
export const restorePoints = (): RestorePointInfo[] => {
    if (cached) return cached;
    if (loadingGeneration !== generation) {
        const mine = generation;
        loadingGeneration = mine;
        void listRestorePoints().then(rows => {
            // 读的过程中又变过：这份已经过时，丢掉，等下一次
            if (mine !== generation) return;
            cached = rows;
            failed = null;
            for (const fn of [...listeners]) fn();
        }, error => {
            if (mine !== generation) return;
            failed = error;
            cached = [];
            for (const fn of [...listeners]) fn();
        });
    }
    return cached ?? EMPTY;
};

/** 上一次读列表失败的原因（界面要说清楚，不能显示成「还没有版本」） */
export const restorePointsError = (): unknown => failed;

export const listRestorePoints = async (): Promise<RestorePointInfo[]> => {
    const key = projectKey();
    const name = projectName();
    return (await allRows()).filter(row => belongsTo(row, key, name)).sort((a, b) => b.at - a.at).map(infoOf);
};

export const restorePointThumb = async (id: string): Promise<Blob | null> => (await getRow(id))?.thumb ?? null;

/* --- 存、删、还原 --- */

let projectName = (): string => t('未命名作品');
/** 作品名从顶栏来（App 注册），这里不依赖 React */
export const setProjectNameSource = (fn: () => string): void => {
    projectName = fn;
};
/** 现在这个作品的名字（顶栏上那个）。代码模式的草稿拿它当标识 */
export const currentProjectName = (): string => projectName();

// 串行执行存储变更，避免定时保存和还原交叉序列化不同作品。
let pendingMutation: Promise<unknown> = Promise.resolve();
const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const result = pendingMutation.then(work, work);
    pendingMutation = result.catch(() => undefined);
    return result;
};

/** 这几种的 label 是一句说明（显示成摘要），不是用户起的名字 */
const DESCRIBED: VersionKind[] = ['ai', 'risky', 'before-restore'];

/** Capture ownership when queued, not when a preceding save finally completes. */
export const saveRestorePoint = (kind: RestoreKind, label = '',
    operation?: OperationContext | (() => void)): Promise<RestorePointInfo> => {
    const owner = typeof operation === 'function' ? undefined : operation;
    const guard = typeof operation === 'function' ? operation : owner ? () => owner.check() : undefined;
    const context = createOperation(owner?.signal, owner?.generation);
    return serialize(() => saveNow(kind, label, context, guard)).finally(() => context.dispose());
};

interface SaveExtra {
    files?: Record<string, Uint8Array>;
    extensions?: Record<string, string>;
    thumb?: Blob | null;
    /** 清理时不许删的 */
    protect?: string[];
}

const saveNow = async (kind: RestoreKind, label: string, context: OperationContext,
    guard?: () => void, extra?: SaveExtra): Promise<RestorePointInfo> => {
    const check = (): void => { context.check(); guard?.(); };
    check();
    flushEditors();
    check();
    const savedRevision = changeRevision;
    const described = DESCRIBED.includes(kind);
    const {row, reused} = await saveVersion({
        kind, label: described ? '' : label, summary: described ? label : undefined,
        projectName: projectName(), context, check, files: extra?.files, extensions: extra?.extensions, thumb: extra?.thumb
    });
    check();
    if (reused) {
        // 和上一个一样：手动 / 保存时比自动的说法更有用，换上；手动起了名字就记上
        const promote = (kind === 'manual' && row.kind !== 'manual') || (kind === 'saved' && row.kind === 'auto');
        const rename = kind === 'manual' && !!label && label !== row.label;
        if (promote || rename) {
            const next: VersionRow = {...row, kind: promote ? kind : row.kind, label: rename ? label : row.label};
            await putRow(next, context);
            check();
            announce();
            if (changeRevision === savedRevision && !extra?.files) markClean();
            return infoOf(next);
        }
        if (changeRevision === savedRevision && !extra?.files) markClean();
        return infoOf(row);
    }
    await prune(new Set([row.id, ...(extra?.protect ?? [])]), context);
    check();
    announce();
    // Only this generation's exact saved revision can clear its dirty marker.
    if (changeRevision === savedRevision && !extra?.files) markClean();
    return infoOf(row);
};

/** 把别处拿到的一份文件（预览前收起来的当前作品）存成版本 */
export const saveFilesAsVersion = (kind: RestoreKind, label: string, files: Record<string, Uint8Array>,
    extensions: Record<string, string>, thumb: Blob | null, protect: string[] = []): Promise<RestorePointInfo> => {
    const context = createOperation();
    return serialize(() => saveNow(kind, label, context, undefined, {files, extensions, thumb, protect}))
        .finally(() => context.dispose());
};

export const deleteRestorePoint = (id: string): Promise<void> => serialize(async () => {
    await deleteRow(id);
    announce();
});

/** 改名、标星、记下云端 id */
export const updateRestorePoint = (id: string, patch: Partial<Pick<VersionRow, 'label' | 'starred' | 'cloudId'>>):
    Promise<void> => serialize(async () => {
    const row = await getRow(id);
    if (!row) throw new FileError('E_NOT_FOUND', t('该版本已不存在'));
    await putRow({...row, ...patch});
    announce();
});

/** 删一批，顺带把没人用了的素材删掉（空间才真的腾出来） */
export const deleteRestorePoints = (ids: string[]): Promise<void> => serialize(async () => {
    const context = createOperation();
    try {
        await deleteMany(ids, context);
    } finally {
        context.dispose();
    }
    announce();
});

/** 一个作品的全部版本（管理存储空间时按作品删） */
export const deleteProjectHistory = async (key: string): Promise<void> => {
    const rows = await allRows();
    await deleteRestorePoints(rows.filter(row => (row.projectKey ?? `name:${row.project}`) === key).map(row => row.id));
};

/** 所有作品里自动产生的版本（手动的、标星的、保存时的留着） */
export const clearAutoVersionsEverywhere = async (): Promise<number> => {
    const rows = (await allRows()).filter(row => AUTO_KINDS.includes(row.kind) && !row.starred);
    await deleteRestorePoints(rows.map(row => row.id));
    return rows.length;
};

export const historyUsage = (): Promise<UsageReport> => usageReport();

/** 一个版本的 .sb3 字节（预览、下载、取回角色用） */
export const restorePointBytes = async (id: string): Promise<ArrayBuffer> => {
    const row = await getRow(id);
    if (!row) throw new FileError('E_NOT_FOUND', t('该版本已不存在'));
    return versionBytes(row);
};

/** 一个版本存的时候装着的扩展 */
export const restorePointExtensions = async (id: string): Promise<Record<string, string> | undefined> =>
    (await getRow(id))?.extensions;

/**
 * 回到某个还原点：先把现在的样子存成「还原前」，再整个换掉作品。
 * 协作房间里不许（会把所有人的作品一起换掉）—— 由调用方判断，这里只管本地。
 */
export interface RestoreResult {
    restored: RestorePointInfo;
    backup: RestorePointInfo;
    /** 还原后补装的扩展（存的时候装着、sb3 没带回来的）；都齐了就没有这一项 */
    extensions?: {reinstalled: string[]; failed: Array<{id: string; error: string}>};
}

interface PreparedRestore {
    row: RestorePoint;
    bytes: ArrayBuffer;
    backup: RestorePointInfo;
    sourceToken: unknown;
}

export type RestoreOperationPhase = 'preparing' | 'prepared' | 'loading' | 'reinstalling' |
    'completed' | 'failed' | 'cancelled' | 'superseded';
export interface RestoreOperationStatus {
    operationId: string;
    restorePointId: string;
    phase: RestoreOperationPhase;
    accepted: boolean;
    completed: boolean;
    projectReplacementStarted: boolean;
    at: number;
    updatedAt: number;
    result?: RestoreResult;
    error?: {code: string; message: string; effectsMayHaveOccurred: boolean};
}
export interface RestoreReceipt {
    accepted: true;
    completed: false;
    projectReplacementScheduled: true;
    operationId: string;
    restorePointId: string;
    backup: RestorePointInfo;
    validation: 'validated';
    statusTool: 'runner_status';
}

const restoreOperations = new Map<string, RestoreOperationStatus>();
/** Progress survives the intentional bridge reset; it is not a completed-restore receipt. */
export const listRestoreOperations = (): RestoreOperationStatus[] =>
    JSON.parse(JSON.stringify([...restoreOperations.values()]));

const localOnly = (): void => {
    if (getCollabState().room || getCollabState().joining) {
        throw new FileError('E_COLLAB', t('协作中无法还原：将替换所有人的作品'));
    }
};
const loadToken = (): unknown => engine.vm._projectProcessingUniqueId;
const sourceCheck = (context: OperationContext, token: unknown, guard?: () => void): void => {
    context.check();
    guard?.();
    localOnly();
    if (loadToken() !== token) throw new FileError('E_PROJECT_CHANGED', 'Another project load was initiated');
};

const prepareNow = async (id: string, context: OperationContext, guard?: () => void,
    requireValidation = false): Promise<PreparedRestore> => {
    const sourceToken = loadToken();
    const check = (): void => sourceCheck(context, sourceToken, guard);
    check();
    const row = await getRow(id, context);
    check();
    if (!row) throw new FileError('E_NOT_FOUND', t('该版本已不存在'));
    const bytes = await operationWait(versionBytes(row, context), context);
    check();
    if (engine.vm.validateProject) {
        // Parse exactly the bytes later handed to loadProject, without clearing the live VM.
        await operationWait(Promise.resolve(engine.vm.validateProject(bytes)), context);
        check();
    } else if (requireValidation) {
        throw new FileError('E_RESTORE_VALIDATION', 'Project validation is unavailable; restore was not scheduled');
    }
    // 「还原前」存下来时清理不能把要还原到的那一个删掉
    const backup = await saveNow('before-restore',
        t('还原到「{label}」之前', {label: row.label || row.summary || whenLabel(row.at)}), context, check, {protect: [row.id]});
    check();
    return {row, bytes, backup, sourceToken};
};

/** UI callers retain completed-result semantics; the callback protects only the pre-load lifetime. */
export const restoreTo = (id: string, beforeLoad?: () => void): Promise<RestoreResult> => {
    const context = createOperation();
    return serialize(async () => {
        const prepared = await prepareNow(id, context, beforeLoad);
        return executeRestore(prepared, context, beforeLoad);
    }).finally(() => context.dispose());
};

/** Prepare and reserve the restore queue, but start only after its accepted response is queued. */
export const prepareRestore = (id: string, request: OperationContext): Promise<RestoreReceipt> => {
    request.check();
    if (!request.afterResponse) throw new FileError('E_RESPONSE_HANDOFF',
        'Restore requires an acknowledged response boundary; no project replacement was initiated');
    for (const [key, value] of restoreOperations) {
        if (restoreOperations.size < 20) break;
        if (['completed', 'failed', 'cancelled', 'superseded'].includes(value.phase)) restoreOperations.delete(key);
    }
    if (restoreOperations.size >= 20) throw new FileError('E_RESTORE_BUSY', 'Too many pending project replacements');
    const operationId = crypto.randomUUID();
    const status: RestoreOperationStatus = {operationId, restorePointId: id, phase: 'preparing', accepted: false,
        completed: false, projectReplacementStarted: false, at: Date.now(), updatedAt: Date.now()};
    restoreOperations.set(operationId, status);
    const context = createOperation(request.signal, request.generation);
    let resolveReceipt: (receipt: RestoreReceipt) => void;
    let rejectReceipt: (error: unknown) => void;
    const receipt = new Promise<RestoreReceipt>((resolve, reject) => { resolveReceipt = resolve; rejectReceipt = reject; });
    const phase = (value: RestoreOperationPhase): void => {
        status.phase = value;
        status.updatedAt = Date.now();
        if (value === 'loading') status.projectReplacementStarted = true;
    };
    void serialize(async () => {
        try {
            const prepared = await prepareNow(id, context, () => request.check(), true);
            let release!: (start: boolean) => void;
            const acknowledgement = new Promise<boolean>(resolve => { release = resolve; });
            request.afterResponse!(() => {
                // Validate while the response request is still live. Handoff errors become
                // job status, never a second contradictory response after accepted was sent.
                try {
                    sourceCheck(context, prepared.sourceToken, () => request.check());
                    release(true);
                } catch {
                    release(false);
                }
            }, () => release(false));
            phase('prepared');
            status.accepted = true;
            resolveReceipt!({accepted: true, completed: false, projectReplacementScheduled: true, operationId,
                restorePointId: id, backup: prepared.backup, validation: 'validated', statusTool: 'runner_status'});
            const acknowledged = await operationWait(acknowledgement, context);
            if (!acknowledged) throw new FileError('E_CANCELLED', 'Restore response was not acknowledged');
            // No await separates this final old-project check from starting the validated load.
            sourceCheck(context, prepared.sourceToken);
            const result = await executeRestore(prepared, context, undefined, phase);
            status.result = result;
            status.completed = true;
            phase('completed');
        } catch (error) {
            const e = error as {code?: string; message?: string};
            phase(e.code === 'E_PROJECT_CHANGED' ? 'superseded' : e.code === 'E_CANCELLED' ? 'cancelled' : 'failed');
            status.error = {code: e.code ?? 'E_RESTORE', message: e.message ?? String(error),
                effectsMayHaveOccurred: status.projectReplacementStarted};
            rejectReceipt!(error);
        } finally { context.dispose(); }
    });
    return receipt;
};

const executeRestore = async (prepared: PreparedRestore, source: OperationContext, guard?: () => void,
    update?: (phase: RestoreOperationPhase) => void): Promise<RestoreResult> => {
    sourceCheck(source, prepared.sourceToken, guard);
    let expectedToken: unknown;
    let started = false;
    let replacement: OperationContext | undefined;
    let superseded = false;
    let rejectSuperseded!: (error: unknown) => void;
    const replaced = new Promise<never>((_resolve, reject) => { rejectSuperseded = reject; });
    const stopWatching = onProjectOperationChange(() => {
        if (!started) return;
        if (loadToken() !== expectedToken) {
            superseded = true;
            replacement?.cancel('A different project replaced this restore');
            rejectSuperseded(new FileError('E_PROJECT_CHANGED', 'Restore was superseded by another project load'));
        }
    });
    try {
        update?.('loading');
        // Deliberate replacement crosses an epoch. The request is already acknowledged;
        // it may be invalidated, but it is never granted authority over a later project.
        // 还原是同一份作品回到早先的样子：作品身份不变（CLI 的绑定能接着用，文件的 rev 照样会对不上）
        keepProjectIdentityOnce();
        const loadingProject = engine.loadProject(prepared.bytes);
        expectedToken = loadToken();
        started = true;
        await Promise.race([loadingProject, replaced]);
        if (superseded || loadToken() !== expectedToken || projectOperationState().loading) {
            throw new FileError('E_PROJECT_CHANGED', 'Restore was superseded by another project load', undefined,
                {projectReplacementStarted: true});
        }
        replacement = createOperation();
        replacement.check();
        const check = (): void => {
            replacement!.check();
            localOnly();
            if (loadToken() !== expectedToken) throw new FileError('E_PROJECT_CHANGED', 'Restore project was replaced');
        };
        check();
        update?.('reinstalling');
        const extensions = await reinstallExtensions(prepared.row.extensions, replacement, check);
        check();
        // PROJECT_LOADED establishes the clean base. Human edits between that event and
        // this continuation, or during reinstall, must not be marked saved by the restore.
        announce();
        return {restored: infoOf(prepared.row), backup: prepared.backup,
            ...(extensions.reinstalled.length || extensions.failed.length ? {extensions} : {})};
    } finally {
        stopWatching();
        replacement?.dispose();
    }
};

/** 此刻装着的扩展：id → 装它用的地址（内置扩展没有地址，就记 id 本身） */
export const loadedExtensions = (): Record<string, string> => loadedExtensionsOf();

/**
 * 还原后把存的时候装着、sb3 没带回来的扩展补装上。
 * 装不上的（地址失效、网络不通）不让整次还原失败：记在 failed 里，调用方报给人看。
 */
export const reinstallExtensions = async (saved: Record<string, string> | undefined,
    context: OperationContext, check: () => void):
    Promise<{reinstalled: string[]; failed: Array<{id: string; error: string}>}> => {
    const reinstalled: string[] = [];
    const failed: Array<{id: string; error: string}> = [];
    const manager = engine.vm.extensionManager;
    for (const [id, url] of Object.entries(saved ?? {})) {
        check();
        if (manager.isExtensionLoaded(id)) continue;
        try {
            await operationWait(Promise.resolve(manager.loadExtensionURL(url, false,
                {guard: check, signal: context.signal})), context);
            check();
            if (manager.isExtensionLoaded(id)) reinstalled.push(id);
            else failed.push({id, error: 'not registered after loading'});
        } catch (error) {
            // Network failure is a partial restore result. Cancellation/project changes are
            // not extension failures and must stop all later registrations and dirty writes.
            check();
            failed.push({id, error: String((error as Error)?.message ?? error)});
        }
    }
    check();
    return {reinstalled, failed};
};

export const whenLabel = (at: number): string => new Date(at).toLocaleString();

/* --- 自动存 --- */

/** 停手这么久存一个 */
export const QUIET_MS = 30 * 1000;

let changedSinceSave = false;
let changeRevision = 0;
let firstDirtyAt = 0;
let quietTimer: number | null = null;
let hooked = false;
let suspended = false;

const markClean = (): void => {
    changedSinceSave = false;
    firstDirtyAt = 0;
};

const INTERVAL_KEY = 'gandi3.restorePoints.minutes';
/** 一直在改时最多隔几分钟存一个，0 = 不自动存 */
export const autoInterval = (): number => {
    const raw = localStorage.getItem(INTERVAL_KEY);
    const n = raw === null ? 5 : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 5;
};

export const setAutoInterval = (minutes: number): void => {
    localStorage.setItem(INTERVAL_KEY, String(Math.max(0, Math.round(minutes))));
    announce();
};

/** 预览旧版本期间：不自动存、不记改动（预览载进来的作品不是用户的改动） */
export const setHistorySuspended = (on: boolean): void => {
    suspended = on;
    if (quietTimer !== null) window.clearTimeout(quietTimer);
    quietTimer = null;
    if (on) markClean();
};

export const historySuspended = (): boolean => suspended;

const autoSave = (): void => {
    if (quietTimer !== null) window.clearTimeout(quietTimer);
    quietTimer = null;
    // 后台的标签页不存：同一个作品开了两个标签页，只有正在用的那个存
    if (!changedSinceSave || suspended || !autoInterval() || document.hidden) return;
    void saveRestorePoint('auto').catch(error => console.warn('[history] 自动版本没存上', error));
};

/** 开始自动存。作品没改过就不存；装作品不算改动。可以重复调。 */
export const startAutoRestorePoints = (): void => {
    if (hooked) return;
    hooked = true;
    const runtime = engine.vm.runtime;
    runtime.on('PROJECT_CHANGED', () => {
        if (suspended) return;
        changedSinceSave = true;
        changeRevision++;
        const now = Date.now();
        if (!firstDirtyAt) firstDirtyAt = now;
        if (quietTimer !== null) window.clearTimeout(quietTimer);
        quietTimer = window.setTimeout(autoSave, QUIET_MS);
        // 一直没停手：到点就存，不再等
        const minutes = autoInterval();
        if (minutes && now - firstDirtyAt >= minutes * 60 * 1000) autoSave();
    });
    engine.vm.on?.('PROJECT_LOADED', () => {
        if (suspended) return;
        markClean();
        announce();
    });
};

/** 作品保存成功（宿主或者存到电脑）：记一个「保存时」 */
export const noteSaved = (): void => {
    if (suspended) return;
    void saveRestorePoint('saved').catch(error => console.warn('[history] 保存时的版本没存上', error));
};

export const totalBytes = (items: RestorePointInfo[]): number => items.reduce((n, item) => n + item.size, 0);
