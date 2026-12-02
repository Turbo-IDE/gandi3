import {t} from '@/i18n';

/**
 * 回收站：删掉的角色、造型、声音先放这儿，能原样放回去。
 *
 * ## 为什么要有
 *
 * 删角色是不可逆的，而删错角色的代价是整个作品里那一部分脚本全没了。原版 Scratch
 * 只给了一条「复原删除的角色」——只记得最后一个，关掉网页就没了。这里做成一个真正
 * 的回收站：删过的东西都在，什么时候删的、从哪个角色删的都记着，可以逐个还原，也
 * 可以一次清空。
 *
 * ## 存在哪
 *
 * IndexedDB。localStorage 存不下二进制，也扛不住一个角色几 MB 的量；IndexedDB 直接
 * 存 Blob，刷新、关掉浏览器再回来都还在。每一行带着还原需要的全部字节：角色是一份
 * `.sprite3`（VM 自己打的包），造型和声音是资源本体加上它的元数据。
 *
 * **不跟着作品走**。回收站是这台机器上这个人的一层保险，不是作品的一部分：导出的
 * 作品里没有它，换一台机器也带不过去。
 *
 * ## 有多大
 *
 * 有上限，并且到顶了先扔最旧的（{@link MAX_ITEMS}、{@link MAX_BYTES}）。没有上限的
 * 回收站会在用户完全不知情的情况下把磁盘占满 —— 浏览器给一个站点的配额是有限的，
 * 占满之后作品自己都保存不了，那就从「保险」变成了「故障」。
 */

const DB_NAME = 'gandi3-trash';
const STORE = 'items';

/** 最多留多少条。够回到「今天删的那些」，又不会攒成一座山。 */
export const MAX_ITEMS = 60;

/** 最多占多少字节。到顶了从最旧的开始扔。 */
export const MAX_BYTES = 200 * 1024 * 1024;

export type TrashKind = 'sprite' | 'costume' | 'sound';

/** 造型和声音还原时要还给 VM 的那几样，除了字节本身。 */
export interface AssetMeta {
    dataFormat: string;
    bitmapResolution?: number;
    rotationCenterX?: number;
    rotationCenterY?: number;
    /** 声音才有：采样数和采样率，缺了 VM 会自己解码补上。 */
    rate?: number;
    sampleCount?: number;
    /** 删掉时它在所属角色的哪个文件夹里；放回原来的角色时跟着回去。 */
    folder?: string;
}

export interface TrashItem {
    id: string;
    kind: TrashKind;
    /** 删的时候它叫什么。还原时重名会让 VM 自己改名，所以这只是给人看的。 */
    name: string;
    at: number;
    /**
     * 从哪个角色删的。角色自己这一条是 null。
     *
     * 记着 id 也记着名字：id 用来还原回原处，名字用来在那个角色也没了的时候仍然能
     * 说清楚「这是从『敌人』身上删的」。
     */
    from: {targetId: string; targetName: string} | null;
    /** 还原要用的字节。角色是 .sprite3，造型 / 声音是资源本身。 */
    blob: Blob;
    meta: AssetMeta | null;
    /** 列表里的小图，没有就不画。角色用它删掉时的当前造型。 */
    thumb: Blob | null;
    size: number;
}

let opening: Promise<IDBDatabase> | null = null;

const open = (): Promise<IDBDatabase> => {
    if (opening) {
        return opening;
    }
    opening = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error(t('没有 IndexedDB')));
            return;
        }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                const store = db.createObjectStore(STORE, {keyPath: 'id'});
                store.createIndex('at', 'at');
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error(t('无法打开回收站')));
    });
    opening.catch(() => {
        opening = null;
    });
    return opening;
};

const tx = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
        const t2 = db.transaction(STORE, mode);
        const req = run(t2.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error(t('回收站读写失败')));
    });
};

/* --- 订阅 -------------------------------------------------------------- */

const listeners = new Set<() => void>();

/**
 * 回收站变了就叫一声。
 *
 * 缓存的那份列表同时作废：界面用 useSyncExternalStore 读它，快照必须是同一个对象
 * 才不会每帧都当成变了（那会让 React 一直重渲染）。
 */
let cached: TrashItem[] | null = null;
let loading: Promise<void> | null = null;

const announce = (): void => {
    cached = null;
    for (const fn of [...listeners]) {
        fn();
    }
};

export const onTrashChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/**
 * 当前这一份，同步返回。
 *
 * 第一次调到的时候还没从 IndexedDB 读出来，给一个空表并在后台读 —— 读完 announce
 * 一次，界面自己会再拿一次。IndexedDB 只能异步读，而 React 的快照必须是同步的。
 */
export const trashItems = (): TrashItem[] => {
    if (cached) {
        return cached;
    }
    if (!loading) {
        loading = tx<TrashItem[]>('readonly', store => store.getAll())
            .then(rows => {
                cached = rows.sort((a, b) => b.at - a.at);
                loading = null;
                for (const fn of [...listeners]) {
                    fn();
                }
            })
            .catch(() => {
                cached = [];
                loading = null;
            });
    }
    return EMPTY;
};

const EMPTY: TrashItem[] = [];

/* --- 读写 -------------------------------------------------------------- */

const newId = (): string =>
    `trash-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/**
 * 放一件东西进来，顺手把超出上限的旧货扔掉。
 *
 * 扔之前先算总量：一条几十 MB 的角色进来就可能一次挤掉好几条。按时间从旧到新扔，
 * 直到条数和字节都回到线内。
 */
export const putTrash = async (item: Omit<TrashItem, 'id'>): Promise<string> => {
    const id = newId();
    await tx('readwrite', store => store.put({...item, id}));
    const rows = (await tx<TrashItem[]>('readonly', s => s.getAll()))
        .sort((a, b) => a.at - b.at);
    let count = rows.length;
    let bytes = rows.reduce((n, r) => n + (r.size || 0), 0);
    for (const row of rows) {
        if (count <= MAX_ITEMS && bytes <= MAX_BYTES) {
            break;
        }
        // 刚放进来的那条不扔，哪怕它一条就超了 —— 用户此刻最想还原的就是它
        if (row.id === id) {
            continue;
        }
        await tx('readwrite', s => s.delete(row.id));
        count -= 1;
        bytes -= row.size || 0;
    }
    announce();
    return id;
};

export const dropTrash = async (id: string): Promise<void> => {
    await tx('readwrite', store => store.delete(id));
    announce();
};

export const clearTrash = async (): Promise<void> => {
    await tx('readwrite', store => store.clear());
    announce();
};

export const getTrash = (id: string): Promise<TrashItem | undefined> =>
    tx<TrashItem | undefined>('readonly', store => store.get(id));

/** 回收站现在占多少字节。 */
export const trashBytes = (items: TrashItem[]): number =>
    items.reduce((n, item) => n + (item.size || 0), 0);
