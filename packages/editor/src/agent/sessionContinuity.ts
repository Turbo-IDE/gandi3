/**
 * 刷新不丢 CLI 正在做的作品。
 *
 * 作品只在这个标签页的内存里：页面一刷新（人按了 F5、开发服务器整页热更），AI 搭了半天的东西就没了，
 * CLI 那边所有命令都变成「项目换了」。这里在 AI 每次改完作品、停手一会儿之后，把整份作品（和「保存到电脑」
 * 同一份 sb3）存进 IndexedDB，每个标签页一格；同一个标签页刷新后自动装回来。
 *
 * - 只管 AI 改过的作品（这个标签页里 seq > 0）：人自己在做的作品有定时还原点，不在这里自动换。
 * - 作品身份（operation.ts 的 projectKey）：存档里记着它和「包含了第几次改动」。刷新前 sessionStorage 里记的
 *   改动次数和存档一致，说明一次没丢，装回来以后身份不变，CLI 的绑定自动接上；少了，就换一个新身份并说明少了几次，
 *   CLI 不会把它当成同一份作品接着写。
 * - 复制出来的标签页也继承 sessionStorage：它会装回原标签页的存档（等于复制了作品），之后各写各的格。
 * - 协作房间、嵌在宿主里时不做：作品在房间 / 宿主那边。
 */
import {t} from '@/i18n';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {getCollabState} from '@/collab/session';
import {clientBridge} from '@/client/mode';
import {loadedExtensions, reinstallExtensions} from '@/restore/store';
import {createOperation, keepProjectIdentityOnce, noteProjectMutation, previousPageIdentity, projectIdentity,
    projectOperationState} from './operation';

const DB_NAME = 'gandi3-cli-session';
const STORE = 'tabs';
const TAB_KEY = 'gandi3.cli.tab';
/** 停手多久存一次；一直在改也最多隔这么久存一次 */
const QUIET_MS = 1200;
const MAX_WAIT_MS = 10000;
/** 太旧的存档不再自动装回来（也顺手删掉） */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface Snapshot {tab: string; key: string; seq: number; at: number; title: string; blob: Blob; extensions: Record<string, string>}

const readTab = (): string | null => { try { return sessionStorage.getItem(TAB_KEY); } catch { return null; } };
/** 上一页留下的格（刷新前这个标签页写的那一格）；这一页写自己的新格 */
const previousTab = readTab();
const tab = crypto.randomUUID();
try { sessionStorage.setItem(TAB_KEY, tab); } catch { /* blocked storage: snapshots still work for this page */ }

let opening: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, {keyPath: 'tab'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
}).catch(error => { opening = null; throw error; });
const run = async <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = work(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error);
    });
};

const inRoom = (): boolean => !!(getCollabState().room || getCollabState().joining) || !!clientBridge();
let titleOf = (): string => '';
let timer = 0;
let firstPending = 0;
let saving: Promise<void> | null = null;
let again = false;

const saveNow = async (): Promise<void> => {
    if (inRoom() || projectOperationState().loading) return;
    const {key, seq} = projectIdentity();
    if (seq === 0) return;
    const blob: Blob = await engine.vm.saveProjectSb3();
    // 存的时候作品又被换掉了：这一份不是它，不存
    if (projectIdentity().key !== key) return;
    const row: Snapshot = {tab, key, seq, at: Date.now(), title: titleOf(), blob, extensions: loadedExtensions()};
    await run('readwrite', store => store.put(row));
};
const flush = (): void => {
    timer = 0; firstPending = 0;
    if (saving) { again = true; return; }
    saving = saveNow().catch(() => { /* 存不进去（配额、隐私模式）：只是刷新后不能恢复 */ }).finally(() => {
        saving = null;
        if (again) { again = false; schedule(); }
    });
};
const schedule = (): void => {
    const now = Date.now();
    firstPending ||= now;
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, Math.max(0, Math.min(QUIET_MS, firstPending + MAX_WAIT_MS - now)));
};

/** AI 成功改了作品（任何会写作品的工具调用）：记一次，过一会儿存一份 */
export const noteAgentWrite = (): void => {
    noteProjectMutation();
    schedule();
};

/**
 * 页面打开、空作品装好之后调一次：这个标签页刷新前有 AI 在改的作品，就装回来。
 * 返回装回来的作品名（没有就 null），由调用方放到顶栏上。
 */
export const recoverAgentSession = async (options: {titleSource?: () => string} = {}): Promise<{title: string} | null> => {
    if (options.titleSource) titleOf = options.titleSource;
    const previous = previousPageIdentity;
    let rows: Snapshot[] = [];
    try { rows = await run<Snapshot[]>('readonly', store => store.getAll()); } catch { return null; }
    // 顺手清掉过期的格（关掉的标签页留下的）
    for (const row of rows) if (Date.now() - row.at > MAX_AGE_MS) void run('readwrite', store => store.delete(row.tab)).catch(() => {});
    if (!previous || previous.seq === 0 || !previousTab || inRoom()) return null;
    const row = rows.find(item => item.tab === previousTab && item.key === previous.key && Date.now() - item.at <= MAX_AGE_MS);
    if (!row) return null;
    // 人在刷新之后已经开始做别的了（打开了文件、新建了作品）：不去覆盖
    if (projectIdentity().seq > 0 || projectOperationState().loading) return null;
    const missing = Math.max(0, previous.seq - row.seq);
    keepProjectIdentityOnce(missing ? {key: crypto.randomUUID().replace(/-/g, ''), seq: row.seq, recovered: {missing, at: row.at}} :
        {key: row.key, seq: row.seq});
    try {
        await engine.loadProject(await row.blob.arrayBuffer());
        const context = createOperation();
        try { await reinstallExtensions(row.extensions, context, () => context.check()); } finally { context.dispose(); }
    } catch {
        return null;
    }
    // 装回来的这一份就是本页的第一格
    schedule();
    toast.info(missing ? t('已恢复刷新前由 CLI 编辑的作品（缺少最后 {n} 次改动）', {n: missing}) : t('已恢复刷新前由 CLI 编辑的作品'));
    return {title: row.title};
};

export const setSessionTitleSource = (fn: () => string): void => { titleOf = fn; };
