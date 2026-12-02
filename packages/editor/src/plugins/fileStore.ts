/**
 * 从本机文件装的插件，源码存在哪。
 *
 * 地址装的插件下次照地址再下一遍就行；文件没有地址，只能把源码存下来。插件包动辄几百 KB，
 * localStorage 那几 MB 是整个编辑器共用的，所以放 IndexedDB，一个文件一条，键就是
 * 插件列表里记的那个 `file:<key>` 的 key。
 */

const DB = 'gandi3-plugins';
const STORE = 'files';

export interface StoredPluginFile {
    /** 选的是哪个文件，列表上显示用。 */
    name: string;
    code: string;
}

let opening: Promise<IDBDatabase> | null = null;

const open = (): Promise<IDBDatabase> => {
    opening ??= new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
            opening = null;
            reject(req.error ?? new Error('IndexedDB'));
        };
    });
    return opening;
};

const run = async <T,>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    return new Promise((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB'));
    });
};

export const putPluginFile = (key: string, file: StoredPluginFile): Promise<unknown> =>
    run('readwrite', store => store.put(file, key));

export const getPluginFile = (key: string): Promise<StoredPluginFile | undefined> =>
    run('readonly', store => store.get(key) as IDBRequest<StoredPluginFile | undefined>);

export const deletePluginFile = (key: string): Promise<unknown> =>
    run('readwrite', store => store.delete(key));
