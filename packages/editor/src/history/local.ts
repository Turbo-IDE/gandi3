/*
 * 版本历史的本机存储：一个作品的每个版本存在这台浏览器的 IndexedDB 里。
 *
 * ## 怎么存
 *
 * 一个版本 = 一份 project.json（gzip 过）+ 它用到的素材文件名。素材（造型、声音、文件，文件名就是
 * md5.后缀）另存在 `blobs` 表里，所有版本、所有作品共用：只改了积木的版本多存几十 KB，不用把几十 MB 的
 * 素材再存一遍。没有版本再引用的素材在清理时删掉。
 *
 * 老的还原点（`blob` 是整份 sb3）照旧读得出来、还原得了，只是没有改动摘要。
 *
 * ## 按作品分开
 *
 * 作品自己带一个编号（`gandi.configs.historyId`，第一次存版本时写进去，随作品存盘、跟着作品走）。
 * 列表、清理都按它分。没有编号的老还原点按作品名归。
 *
 * ## 和上一个版本比
 *
 * 存的时候把 project.json 和上一个版本的比一遍（按角色：积木按 id 和内容、造型和声音按名字和素材、
 * 变量按名字），得出界面上那句「改了 主角 的积木」和展开后的明细。上一个版本的解析结果在内存里留一份，
 * 同一会话里不用反复解压。内容完全一样（project.json 和素材一个字节不差）就不存。
 */
import {t} from '@/i18n';
import {engine} from '@/vm/engine';
import {operationWait, type OperationContext} from '@/agent/operation';
import {FileError} from '@/agent/virtualFiles';
import {makeZip} from '@/library/zip';
import type {TargetChange, VersionKind} from './types';

const DB_NAME = 'gandi3-restore-points';
const POINTS = 'points';
const BLOBS = 'blobs';

/** 存盘的一个版本。老的还原点只有 blob（整份 sb3），没有 json / files。 */
export interface VersionRow {
    id: string;
    v?: 2;
    kind: VersionKind;
    /** 用户起的名字（老还原点的 label 也在这） */
    label: string;
    summary?: string;
    changes?: TargetChange[];
    /** 存的时候的作品名，只给人看 */
    project: string;
    projectKey?: string;
    at: number;
    /** project.json + 全部素材的字节数（素材共用，所以加起来会比实际占的多） */
    size: number;
    json?: Blob;
    files?: string[];
    hash?: string;
    blob?: Blob;
    thumb: Blob | null;
    extensions?: Record<string, string>;
    starred?: boolean;
    /** 已经传到云端，云端那一条的 id */
    cloudId?: string;
}

export type VersionInfo = Omit<VersionRow, 'json' | 'blob' | 'thumb'> & {hasThumb: boolean};

/* ---- IndexedDB ------------------------------------------------------------ */

let opening: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> => {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error(t('没有 IndexedDB')));
            return;
        }
        const req = indexedDB.open(DB_NAME, 2);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(POINTS)) db.createObjectStore(POINTS, {keyPath: 'id'}).createIndex('at', 'at');
            if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS, {keyPath: 'id'});
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error(t('无法打开版本历史')));
    });
    opening.catch(() => { opening = null; });
    return opening;
};

export const tx = async <T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>,
    context?: OperationContext): Promise<T> => {
    context?.check();
    const db = await open();
    context?.check();
    return new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const cancel = (): void => {
            try { transaction.abort(); } catch { /* A transaction may already have completed. */ }
        };
        const cleanup = (): void => { context?.signal.removeEventListener('abort', cancel); };
        context?.signal.addEventListener('abort', cancel, {once: true});
        let req: IDBRequest<T>;
        try { req = run(transaction.objectStore(storeName)); }
        catch (error) { cleanup(); cancel(); reject(error); return; }
        // 请求成功不等于事务已落盘；配额不足等失败可能在请求成功之后才到。
        transaction.oncomplete = () => {
            cleanup();
            try { context?.check(); resolve(req.result); } catch (error) { reject(error); }
        };
        transaction.onabort = () => {
            cleanup();
            reject(transaction.error ?? req.error ?? new Error(t('版本历史读写失败')));
        };
        transaction.onerror = () => {
            cleanup();
            reject(transaction.error ?? new Error(t('版本历史读写失败')));
        };
        if (context?.signal.aborted) cancel();
    });
};

const isVersion = (row: unknown): row is VersionRow =>
    !!row && typeof (row as VersionRow).kind === 'string' && typeof (row as VersionRow).at === 'number';

export const allRows = async (context?: OperationContext): Promise<VersionRow[]> =>
    (await tx<unknown[]>(POINTS, 'readonly', store => store.getAll(), context)).filter(isVersion);

export const getRow = async (id: string, context?: OperationContext): Promise<VersionRow | undefined> => {
    const row = await tx<unknown>(POINTS, 'readonly', store => store.get(id), context);
    return isVersion(row) ? row : undefined;
};

export const putRow = (row: VersionRow, context?: OperationContext): Promise<unknown> =>
    tx(POINTS, 'readwrite', store => store.put(row), context);

export const deleteRow = (id: string, context?: OperationContext): Promise<unknown> =>
    tx(POINTS, 'readwrite', store => store.delete(id), context);

export const infoOf = (row: VersionRow): VersionInfo => {
    const {json: _json, blob: _blob, thumb, ...rest} = row;
    return {...rest, hasThumb: !!thumb};
};

/* ---- 作品编号 ------------------------------------------------------------- */

const CONFIG_KEY = 'historyId';

const gandiOf = (): {getConfig?: (key: string) => unknown; setConfig?: (key: string, value: unknown) => void} | undefined =>
    engine.vm?.runtime?.gandi;

/** VM 没有地方记编号时（测试的假 VM）：这一会话里用一个内存里的 */
let sessionKey: string | null = null;

/** 当前作品的编号；还没有就是 null（还没存过版本）。 */
export const projectKey = (): string | null => {
    const gandi = gandiOf();
    if (!gandi?.getConfig) return sessionKey;
    const value = gandi.getConfig(CONFIG_KEY);
    return typeof value === 'string' && value ? value : null;
};

/**
 * 要存版本了：没有编号就现在给一个（写进作品，下次存盘带走）。
 * 保存作品之前也要先调（App 的两条保存路）：保存完紧接着存的那个版本会来要编号，这时才写进作品，
 * 刚存好的作品立刻又算「有未保存的改动」，第一次保存后图标一直是黄的。
 */
export const ensureProjectKey = (): string => {
    const existing = projectKey();
    if (existing) return existing;
    const id = typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() :
        `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const gandi = gandiOf();
    if (gandi?.setConfig && gandi.getConfig) gandi.setConfig(CONFIG_KEY, id);
    else sessionKey = id;
    return id;
};

/** 这个版本属于当前作品吗。老还原点没有编号，按作品名认。 */
export const belongsTo = (row: VersionRow, key: string | null, name: string): boolean =>
    row.projectKey ? row.projectKey === key : row.project === name;

/* ---- 压缩 ----------------------------------------------------------------- */

const gzip = async (bytes: Uint8Array): Promise<Blob> => {
    if (typeof CompressionStream === 'undefined') return new Blob([bytes as BlobPart]);
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).blob();
};

const gunzip = async (blob: Blob): Promise<Uint8Array> => {
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    // 没有 CompressionStream 的环境里存的是原样
    if (head[0] !== 0x1f || head[1] !== 0x8b || typeof DecompressionStream === 'undefined') {
        return new Uint8Array(await blob.arrayBuffer());
    }
    const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
};

const sha1 = async (parts: Uint8Array[]): Promise<string> => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const all = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
        all.set(part, at);
        at += part.length;
    }
    if (typeof crypto?.subtle?.digest !== 'function') {
        // 测试环境：一个够用的 FNV
        let h = 0x811c9dc5;
        for (const b of all) h = Math.imul(h ^ b, 16777619) >>> 0;
        return h.toString(16);
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
    return [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
};

/* ---- 和上一个版本比 ------------------------------------------------------- */

interface TargetInfo {
    name: string;
    isStage: boolean;
    /** 积木 id → 内容的指纹（不算位置：挪一下脚本不算改） */
    blocks: Map<string, number>;
    costumes: Map<string, string>;
    sounds: Map<string, string>;
    vars: Set<string>;
}
export type ProjectInfo = Map<string, TargetInfo>;

const fnv = (text: string): number => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    return h;
};

type RawTarget = {
    name?: string; isStage?: boolean; blocks?: Record<string, unknown>;
    costumes?: Array<{name?: string; assetId?: string}>; sounds?: Array<{name?: string; assetId?: string}>;
    variables?: Record<string, unknown[]>; lists?: Record<string, unknown[]>;
};

const targetInfo = (raw: RawTarget, scene: string): [string, TargetInfo] => {
    const blocks = new Map<string, number>();
    for (const [id, block] of Object.entries(raw.blocks ?? {})) {
        if (Array.isArray(block)) {
            // 顶层的原始值积木：[类型, 值, id, x, y]，位置不算
            blocks.set(id, fnv(JSON.stringify(block.slice(0, 3))));
        } else if (block && typeof block === 'object') {
            const b = block as Record<string, unknown>;
            if (b.shadow) continue;
            const {x: _x, y: _y, ...rest} = b;
            blocks.set(id, fnv(JSON.stringify(rest)));
        }
    }
    const byName = (list: Array<{name?: string; assetId?: string}> | undefined): Map<string, string> =>
        new Map((list ?? []).map(item => [String(item.name ?? ''), String(item.assetId ?? '')]));
    const vars = new Set<string>();
    for (const v of Object.values(raw.variables ?? {})) vars.add(`v:${String(v?.[0])}`);
    for (const v of Object.values(raw.lists ?? {})) vars.add(`l:${String(v?.[0])}`);
    const name = String(raw.name ?? '');
    const isStage = !!raw.isStage;
    return [`${scene}\u0000${isStage ? '\u0000stage' : name}`,
        {name, isStage, blocks, costumes: byName(raw.costumes), sounds: byName(raw.sounds), vars}];
};

export const projectInfo = (json: string): ProjectInfo => {
    const info: ProjectInfo = new Map();
    let parsed: {targets?: RawTarget[]; scenes?: Array<{id?: string; targets?: RawTarget[]}>};
    try {
        parsed = JSON.parse(json);
    } catch {
        return info;
    }
    for (const raw of parsed.targets ?? []) {
        const [key, value] = targetInfo(raw, '');
        info.set(key, value);
    }
    for (const scene of parsed.scenes ?? []) {
        for (const raw of scene.targets ?? []) {
            const [key, value] = targetInfo(raw, String(scene.id ?? ''));
            if (!info.has(key)) info.set(key, value);
        }
    }
    return info;
};

const mapDelta = <V>(before: Map<string, V>, after: Map<string, V>): {added: number; removed: number; changed: number} => {
    let added = 0;
    let removed = 0;
    let changed = 0;
    for (const [key, value] of after) {
        if (!before.has(key)) added++;
        else if (before.get(key) !== value) changed++;
    }
    for (const key of before.keys()) if (!after.has(key)) removed++;
    return {added, removed, changed};
};

export const diffProjects = (before: ProjectInfo | null, after: ProjectInfo): TargetChange[] => {
    if (!before) return [];
    const out: TargetChange[] = [];
    for (const [key, now] of after) {
        const was = before.get(key);
        if (!was) {
            out.push({name: now.name, isStage: now.isStage, state: 'added',
                blocks: {added: now.blocks.size, removed: 0},
                costumes: {added: now.costumes.size, removed: 0, changed: 0},
                sounds: now.sounds.size ? {added: now.sounds.size, removed: 0, changed: 0} : undefined});
            continue;
        }
        const blocks = mapDelta(was.blocks, now.blocks);
        const costumes = mapDelta(was.costumes, now.costumes);
        const sounds = mapDelta(was.sounds, now.sounds);
        let vars = 0;
        for (const v of now.vars) if (!was.vars.has(v)) vars++;
        for (const v of was.vars) if (!now.vars.has(v)) vars++;
        if (!blocks.added && !blocks.removed && !blocks.changed && !costumes.added && !costumes.removed &&
            !costumes.changed && !sounds.added && !sounds.removed && !sounds.changed && !vars) continue;
        out.push({name: now.name, isStage: now.isStage, state: 'changed',
            blocks: blocks.added || blocks.removed || blocks.changed ?
                {added: blocks.added, removed: blocks.removed, ...(blocks.changed ? {changed: blocks.changed} : {})} : undefined,
            costumes: costumes.added || costumes.removed || costumes.changed ? costumes : undefined,
            sounds: sounds.added || sounds.removed || sounds.changed ? sounds : undefined,
            variables: vars || undefined});
    }
    for (const [key, was] of before) {
        if (!after.has(key)) out.push({name: was.name, isStage: was.isStage, state: 'removed'});
    }
    // 舞台排最后，新增、删除排在改动前面
    const rank = (c: TargetChange): number => (c.isStage ? 2 : c.state === 'changed' ? 1 : 0);
    return out.sort((a, b) => rank(a) - rank(b));
};

const nameOf = (c: TargetChange): string => (c.isStage ? t('舞台') : c.name);

/** 列表里那一句。 */
export const summarize = (changes: TargetChange[]): string => {
    if (changes.length === 0) return t('小改动');
    if (changes.length === 1) {
        const c = changes[0];
        if (c.state === 'added') return t('新增角色 {name}', {name: c.name});
        if (c.state === 'removed') return t('删除角色 {name}', {name: c.name});
        const parts = [
            c.blocks ? t('积木') : '', c.costumes ? (c.isStage ? t('背景') : t('造型')) : '', c.sounds ? t('声音') : '',
            c.variables ? t('变量') : ''
        ].filter(Boolean);
        return t('修改了 {name} 的{parts}', {name: nameOf(c), parts: parts.join(t('、'))});
    }
    if (changes.length === 2) return t('修改了 {a}、{b}', {a: nameOf(changes[0]), b: nameOf(changes[1])});
    return t('修改了 {n} 个角色', {n: changes.length});
};

/** 上一个版本的解析结果：同一会话里接着比，不用每次解压 */
let lastInfo: {key: string; id: string; hash: string; info: ProjectInfo} | null = null;

export const forgetLastInfo = (): void => {
    lastInfo = null;
};

const previousInfo = async (key: string, rows: VersionRow[], context: OperationContext):
    Promise<{id: string; hash?: string; info: ProjectInfo | null} | null> => {
    const latest = rows.filter(row => row.projectKey === key).sort((a, b) => b.at - a.at)[0];
    if (!latest) return null;
    if (lastInfo && lastInfo.key === key && lastInfo.id === latest.id) return lastInfo;
    if (!latest.json) return {id: latest.id, hash: latest.hash, info: null};
    const text = new TextDecoder().decode(await operationWait(gunzip(latest.json), context));
    return {id: latest.id, hash: latest.hash, info: projectInfo(text)};
};

/* ---- 存 ------------------------------------------------------------------- */

const stageThumb = async (): Promise<Blob | null> => {
    const url = engine.captureStage?.(160, 120);
    if (!url) return null;
    return (await fetch(url)).blob();
};

export interface SaveOptions {
    kind: VersionKind;
    label?: string;
    /** 摘要写死（「CLI 改动之前：…」这类），不用比出来的那句 */
    summary?: string;
    projectName: string;
    context: OperationContext;
    check: () => void;
    /** 存这些文件而不是当前作品（预览时收起来的那一份） */
    files?: Record<string, Uint8Array>;
    extensions?: Record<string, string>;
    thumb?: Blob | null;
    /** 和上一个版本一字不差时：给 'skip' 就不存、返回上一个；给 'keep' 照存 */
    same?: 'skip' | 'keep';
}

export interface SaveResult {
    row: VersionRow;
    /** 没存新的，用的是上一个 */
    reused: boolean;
}

export const saveVersion = async (options: SaveOptions): Promise<SaveResult> => {
    const {context, check} = options;
    check();
    const key = ensureProjectKey();
    const files = options.files ?? await operationWait(engine.snapshotFiles(), context);
    check();
    const extensions = options.extensions ?? loadedExtensionsOf();
    const jsonBytes = files['project.json'];
    if (!jsonBytes) throw new FileError('E_SNAPSHOT', 'Project snapshot has no project.json');
    const names = Object.keys(files).filter(name => name !== 'project.json').sort();
    const hash = await operationWait(sha1([jsonBytes, new TextEncoder().encode(names.join('\n'))]), context);
    check();
    const rows = await allRows(context);
    check();
    const previous = await previousInfo(key, rows, context);
    check();
    if (options.same !== 'keep' && previous?.hash === hash) {
        const row = rows.find(r => r.id === previous.id)!;
        return {row, reused: true};
    }
    const text = new TextDecoder().decode(jsonBytes);
    const info = projectInfo(text);
    const changes = diffProjects(previous?.info ?? null, info);
    const first = !previous;

    // 素材：表里没有的才写
    const known = new Set<string>(await operationWait(blobKeys(context), context));
    check();
    let size = jsonBytes.length;
    for (const name of names) {
        const bytes = files[name];
        size += bytes.length;
        if (known.has(name)) continue;
        await tx(BLOBS, 'readwrite', store => store.put({id: name, bytes: new Blob([bytes as BlobPart])}), context);
        check();
    }
    const json = await operationWait(gzip(jsonBytes), context);
    check();
    const thumb = options.thumb !== undefined ? options.thumb : await operationWait(stageThumb(), context);
    check();
    const at = Date.now();
    const row: VersionRow = {
        id: `rp-${at.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
        v: 2, kind: options.kind, label: options.label ?? '',
        summary: options.summary || (first ? t('第一个版本') : summarize(changes)), changes,
        project: options.projectName, projectKey: key, at, size, json, files: names, hash, thumb, extensions
    };
    await putRow(row, context);
    check();
    lastInfo = {key, id: row.id, hash, info};
    return {row, reused: false};
};

const blobKeys = async (context?: OperationContext): Promise<string[]> => {
    const keys = await tx<unknown[]>(BLOBS, 'readonly',
        store => (typeof store.getAllKeys === 'function' ? store.getAllKeys() : store.getAll()) as IDBRequest<unknown[]>, context);
    const out: string[] = [];
    for (const k of keys as unknown[]) {
        if (typeof k === 'string') out.push(k);
        // 没有 getAllKeys 的环境（测试的假库）拿到的是整行：版本行不算素材
        else if (k && !isVersion(k) && typeof (k as {id?: unknown}).id === 'string') out.push((k as {id: string}).id);
    }
    return out;
};

/** 此刻装着的扩展：id → 装它用的地址（内置扩展没有地址，就记 id 本身） */
export const loadedExtensionsOf = (): Record<string, string> => {
    const manager = engine.vm?.extensionManager;
    if (!manager) return {};
    const urls: Record<string, string> = manager.getExtensionURLs?.() ?? {};
    const out: Record<string, string> = {};
    for (const id of manager._loadedExtensions?.keys?.() ?? []) out[id] = urls[id] ?? id;
    return out;
};

/* ---- 读 ------------------------------------------------------------------- */

/** 一个版本的全部文件（project.json + 素材）。 */
export const versionFiles = async (row: VersionRow, context?: OperationContext): Promise<Record<string, Uint8Array>> => {
    if (!row.json || !row.files) throw new FileError('E_LEGACY', 'Legacy restore point has no file list');
    const out: Record<string, Uint8Array> = {'project.json': await gunzip(row.json)};
    context?.check();
    const missing: string[] = [];
    for (const name of row.files) {
        const item = await tx<{bytes?: Blob} | undefined>(BLOBS, 'readonly', store => store.get(name), context);
        if (!item?.bytes) {
            missing.push(name);
            continue;
        }
        out[name] = new Uint8Array(await item.bytes.arrayBuffer());
    }
    if (missing.length) {
        throw new FileError('E_MISSING_ASSET', t('此版本缺少 {n} 个素材，无法打开', {n: missing.length}));
    }
    return out;
};

/** 一个版本的 .sb3 字节（新的现打包，老的原样）。 */
export const versionBytes = async (row: VersionRow, context?: OperationContext): Promise<ArrayBuffer> => {
    if (row.blob) return operationWait(row.blob.arrayBuffer(), context ?? noContext());
    const files = await versionFiles(row, context);
    const zip = await makeZip(Object.entries(files).map(([path, bytes]) => ({path, bytes})));
    return zip.arrayBuffer();
};

const noContext = (): OperationContext => ({
    check: () => {},
    signal: new AbortController().signal
} as unknown as OperationContext);

export const versionThumb = async (id: string): Promise<Blob | null> => (await getRow(id))?.thumb ?? null;

/* ---- 清理 ----------------------------------------------------------------- */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** 保存时记下的，另外留最近这么多个 */
const KEEP_SAVED = 20;

/**
 * 留哪些（一个作品之内）：
 *   手动的、标星的 —— 永远留
 *   保存时的 —— 最近 KEEP_SAVED 个
 *   其余 —— 最近 1 小时全留，24 小时内每小时留最后一个，30 天内每天留最后一个，更早的清掉
 */
export const keepSet = (rows: VersionRow[], now = Date.now(), protect: Set<string> = new Set()): Set<string> => {
    const keep = new Set<string>();
    const sorted = [...rows].sort((a, b) => b.at - a.at);
    let saved = 0;
    const hourTaken = new Set<number>();
    const dayTaken = new Set<string>();
    for (const row of sorted) {
        if (protect.has(row.id) || row.kind === 'manual' || row.starred) {
            keep.add(row.id);
            continue;
        }
        if (row.kind === 'saved' && saved < KEEP_SAVED) {
            saved++;
            keep.add(row.id);
            continue;
        }
        const age = now - row.at;
        if (age < HOUR) {
            keep.add(row.id);
        } else if (age < DAY) {
            const bucket = Math.floor(row.at / HOUR);
            if (!hourTaken.has(bucket)) {
                hourTaken.add(bucket);
                keep.add(row.id);
            }
        } else if (age < 30 * DAY) {
            const d = new Date(row.at);
            const bucket = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
            if (!dayTaken.has(bucket)) {
                dayTaken.add(bucket);
                keep.add(row.id);
            }
        }
    }
    return keep;
};

/** 按作品清一遍，再删没人用的素材。空间快满时再从最旧的自动版本删起。 */
export const prune = async (protect: Set<string>, context: OperationContext): Promise<void> => {
    let rows = await allRows(context);
    context.check();
    const groups = new Map<string, VersionRow[]>();
    for (const row of rows) {
        const group = row.projectKey ?? `name:${row.project}`;
        groups.set(group, [...(groups.get(group) ?? []), row]);
    }
    for (const group of groups.values()) {
        const keep = keepSet(group, Date.now(), protect);
        for (const row of group) {
            if (keep.has(row.id)) continue;
            await deleteRow(row.id, context);
            context.check();
        }
    }
    rows = await allRows(context);
    context.check();
    // 空间快满（超过配额的 85%）：从最旧的、不受保护的开始删
    try {
        const estimate = await navigator.storage?.estimate?.();
        if (estimate?.quota && estimate.usage && estimate.usage / estimate.quota > 0.85) {
            const victims = rows.filter(r => !protect.has(r.id) && r.kind !== 'manual' && !r.starred).sort((a, b) => a.at - b.at);
            for (const row of victims.slice(0, Math.ceil(victims.length / 4))) await deleteRow(row.id, context);
            rows = await allRows(context);
        }
    } catch {
        // 估不出来就算了
    }
    await collectBlobs(rows, context);
};

const collectBlobs = async (rows: VersionRow[], context: OperationContext): Promise<void> => {
    const used = new Set<string>();
    for (const row of rows) for (const name of row.files ?? []) used.add(name);
    for (const name of await blobKeys(context)) {
        if (used.has(name)) continue;
        await tx(BLOBS, 'readwrite', store => store.delete(name), context);
        context.check();
    }
};

/* ---- 管理 ----------------------------------------------------------------- */

export interface ProjectUsage {
    /** 作品编号；老还原点是 `name:作品名` */
    key: string;
    name: string;
    count: number;
    /** 这个作品的版本用到的素材 + 各版本的 project.json（和别的作品共用的素材也算在里面） */
    bytes: number;
    lastAt: number;
}

export interface UsageReport {
    /** 版本历史在这台机器上实际占的字节（共用的素材只算一次） */
    total: number;
    projects: ProjectUsage[];
}

export const usageReport = async (): Promise<UsageReport> => {
    const rows = await allRows();
    const raw = await tx<unknown[]>(BLOBS, 'readonly', store => store.getAll());
    const sizes = new Map<string, number>();
    for (const item of raw) {
        const r = item as {id?: unknown; bytes?: Blob};
        if (isVersion(item) || typeof r.id !== 'string') continue;
        sizes.set(r.id, r.bytes?.size ?? 0);
    }
    const ownBytes = (row: VersionRow): number => (row.json?.size ?? 0) + (row.blob?.size ?? 0) + (row.thumb?.size ?? 0);
    let total = 0;
    for (const row of rows) total += ownBytes(row);
    for (const size of sizes.values()) total += size;
    const groups = new Map<string, VersionRow[]>();
    for (const row of rows) {
        const key = row.projectKey ?? `name:${row.project}`;
        groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const projects: ProjectUsage[] = [...groups.entries()].map(([key, list]) => {
        const files = new Set<string>();
        let bytes = 0;
        for (const row of list) {
            bytes += ownBytes(row);
            for (const name of row.files ?? []) files.add(name);
        }
        for (const name of files) bytes += sizes.get(name) ?? 0;
        const latest = list.reduce((a, b) => (b.at > a.at ? b : a));
        return {key, name: latest.project, count: list.length, bytes, lastAt: latest.at};
    });
    projects.sort((a, b) => b.bytes - a.bytes);
    return {total, projects};
};

/** 删掉一批，再把没人用了的素材也删掉（不然空间腾不出来） */
export const deleteMany = async (ids: string[], context: OperationContext): Promise<void> => {
    for (const id of ids) {
        await deleteRow(id, context);
        context.check();
    }
    await collectBlobs(await allRows(context), context);
};

/** 自动产生的那几种（手动的、标星的、保存时的不算） */
export const AUTO_KINDS: VersionKind[] = ['auto', 'ai', 'risky', 'before-restore'];
