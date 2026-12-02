/**
 * 代码模式里没应用到积木的修改，存一份在浏览器里（IndexedDB `gandi3-code-drafts`）。
 *
 * 草稿不进作品文件：它是「还没变成积木的字」，原版和旧编辑器不认。刷新、崩溃之后再打开这一页，草稿对着的那段积木
 * 还是原来的样子（指纹一样）就放回去接着改，不一样就让人选。
 *
 * 键里的角色和页用的是名字和路径，不是 id：角色 id、没存过分页的作品的页 id 都是装作品时现编的，刷新一次就变了；
 * 段的键里带着顶层积木的 id（存在作品文件里，不变），再加上积木指纹把关，名字撞了也不会放错地方。
 */
import {listFiles} from '@/files/codeFiles';
import {getCollabState} from '@/collab/session';
import {currentProjectName} from '@/restore/store';
import {targetById} from '@/vm/engine';
import {draftKey, draftPrefix} from './scan';

const DB_NAME = 'gandi3-code-drafts';
const STORE = 'drafts';

export interface Draft {
    /** 段的键：`script:顶层积木 id`；新写的脚本是 `new:序号` */
    segment: string;
    topId: string | null;
    text: string;
    /** 写这份草稿时那段积木的指纹；新写的脚本是空的 */
    base: string;
}

interface Row extends Draft {
    key: string;
    at: number;
}

let opening: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> => {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('no IndexedDB'));
            return;
        }
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, {keyPath: 'key'});
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('cannot open drafts'));
    });
    opening.catch(() => {
        opening = null;
    });
    return opening;
};

/** 这一页在草稿库里的位置：作品、角色、页，都是刷新后还认得出来的名字 */
export interface DraftPlace {project: string; target: string; page: string}

export const draftPlaceOf = (targetId: string, pageId: string): DraftPlace | null => {
    const target = targetById(targetId);
    if (!target) return null;
    const room = getCollabState().room;
    const files = listFiles(targetId);
    const index = files.findIndex(file => file.id === pageId);
    return {
        project: room ? `room:${room}` : `local:${currentProjectName()}`,
        target: target.isStage ? '\u0000stage' : String(target.sprite?.name ?? target.getName?.() ?? ''),
        // 角色自己那一页（排第一）没有路径；别的页按路径认，路径也没有就按第几页
        page: index <= 0 ? '' : files[index].path || `#${index}`
    };
};

const bounds = (place: DraftPlace): IDBKeyRange => {
    const prefix = draftPrefix(place.project, place.target, place.page);
    return IDBKeyRange.bound(prefix, `${prefix}￿`);
};

/** 这一页的草稿整份换成 drafts（空数组 = 清掉）。失败只在控制台说一声：草稿是保险，不能反过来挡住编辑 */
export const saveDrafts = async (place: DraftPlace, drafts: Draft[]): Promise<boolean> => {
    try {
        const db = await open();
        await new Promise<void>((resolve, reject) => {
            const transaction = db.transaction(STORE, 'readwrite');
            let failure: unknown = null;
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('draft transaction aborted'));
            // request error 的默认动作会 abort；等事务真正结束再返回，不抢在下一次保存前面。
            transaction.onerror = () => {failure ??= transaction.error;};
            try {
                const store = transaction.objectStore(STORE);
                store.delete(bounds(place));
                const at = Date.now();
                for (const draft of drafts) {
                    const row: Row = {...draft, key: draftKey(place.project, place.target, place.page, draft.segment), at};
                    store.put(row);
                }
            } catch (error) {
                failure = error;
                // 同步 DataCloneError 等也得中止整份替换，不能只把旧草稿删掉就提交。
                try {transaction.abort();} catch {reject(error);}
            }
        });
        return true;
    } catch (error) {
        console.warn('[codemode] 草稿没存上', error);
        return false;
    }
};

export const loadDrafts = async (place: DraftPlace): Promise<Draft[]> => {
    try {
        const db = await open();
        const rows = await new Promise<Row[]>((resolve, reject) => {
            const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll(bounds(place));
            request.onsuccess = () => resolve(request.result as Row[]);
            request.onerror = () => reject(request.error);
        });
        return rows.map(row => ({segment: row.segment, topId: row.topId, text: row.text, base: row.base}));
    } catch (error) {
        console.warn('[codemode] 草稿读不出来', error);
        return [];
    }
};
