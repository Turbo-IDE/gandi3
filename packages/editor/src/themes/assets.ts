import {t as i18nT} from '@/i18n';
/**
 * 主题用到的文件：背景图和音效。
 *
 * 存 IndexedDB 而不是 localStorage：一张背景图一两兆，localStorage 一共才五兆，
 * 而且主题 JSON 里塞一段两兆的 data URL 会让每次改一个颜色都重写两兆。所以主题里
 * 只记一个 `asset:<id>`，文件本身在这里；导出时再把它内联成 data URL 带走。
 *
 * 图和声音放在同一张表里（同一个库、同一个 store，行上带 `kind`），所以引用格式、
 * 解析、导出和垃圾回收都是同一套；表名还叫 images 是历史，改名要升库版本，不值得。
 *
 * 上传的图先缩到最长边 2560 再存：屏幕就那么大，更大的图只是白占空间、白耗解码。
 * 声音原样存，只限大小（SOUND_MAX_BYTES）：一声提示音本来就该很短。
 */

const DB_NAME = 'gandi3-theme-assets';
const STORE = 'images';
const MAX_EDGE = 2560;
/** 一段音效最大多少字节；超过就拒收，面板会提示。 */
export const SOUND_MAX_BYTES = 2 * 1024 * 1024;

type AssetKind = 'image' | 'sound';

interface StoredAsset {
    id: string;
    blob: Blob;
    type: string;
    /** 老行没有这一项，那时候只存图。 */
    kind?: AssetKind;
    /** 上传时的文件名（声音）。 */
    name?: string;
    width?: number;
    height?: number;
    createdAt: number;
}

let opening: Promise<IDBDatabase> | null = null;

const open = (): Promise<IDBDatabase> => {
    if (opening) {
        return opening;
    }
    opening = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error(i18nT('没有 IndexedDB')));
            return;
        }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE, {keyPath: 'id'});
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error(i18nT('无法打开主题文件库')));
    });
    opening.catch(() => {
        opening = null;
    });
    return opening;
};

const tx = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error(i18nT('主题文件库读写失败')));
    });
};

const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const assetId = (ref: string): string | null => (ref.startsWith('asset:') ? ref.slice(6) : null);

const getRow = (ref: string): Promise<StoredAsset | undefined> => {
    const id = assetId(ref);
    if (!id) {
        return Promise.resolve(undefined);
    }
    return tx<StoredAsset | undefined>('readonly', store => store.get(id));
};

/** 把上传的文件整成能存的样子：太大的缩小，缩过的转成 webp。动图原样留着。 */
export const prepareImage = async (file: Blob): Promise<{blob: Blob; width: number; height: number}> => {
    const bitmap = await createImageBitmap(file);
    const {width, height} = bitmap;
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const animated = file.type === 'image/gif';
    if (scale >= 1 || animated) {
        bitmap.close();
        return {blob: file, width, height};
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        bitmap.close();
        return {blob: file, width, height};
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.86));
    return {blob: blob ?? file, width: canvas.width, height: canvas.height};
};

/** 存一张图，返回 `asset:<id>` 这样的引用。 */
export const putImage = async (file: Blob): Promise<string> => {
    const {blob, width, height} = await prepareImage(file);
    const row: StoredAsset = {
        id: newId('img'), blob, type: blob.type, kind: 'image', width, height, createdAt: Date.now()
    };
    await tx('readwrite', store => store.put(row));
    return `asset:${row.id}`;
};

/**
 * 存一段音效，返回 `asset:<id>`。不转码：浏览器能放的（mp3 / wav / ogg…）原样进去。
 * 超过 SOUND_MAX_BYTES 直接抛错，调用方决定怎么提示。
 */
export const putSound = async (file: Blob, name?: string): Promise<string> => {
    if (file.size > SOUND_MAX_BYTES) {
        throw new Error(i18nT('音效不能超过 {p} MB', {p: Math.round(SOUND_MAX_BYTES / 1024 / 1024)}));
    }
    const row: StoredAsset = {
        id: newId('snd'), blob: file, type: file.type || 'audio/*', kind: 'sound', name, createdAt: Date.now()
    };
    await tx('readwrite', store => store.put(row));
    return `asset:${row.id}`;
};

/** 删一个文件（图或声音），顺带丢掉解析出来的 blob: 地址。 */
export const deleteAsset = async (ref: string): Promise<void> => {
    const id = assetId(ref);
    if (!id) {
        return;
    }
    const url = urls.get(ref);
    if (url) {
        URL.revokeObjectURL(url);
        urls.delete(ref);
    }
    await tx('readwrite', store => store.delete(id));
};

/** 老名字，背景页在用。 */
export const deleteImage = deleteAsset;

/** 库里全部引用，图和声音都在。 */
export const listAssets = async (): Promise<string[]> => {
    const ids = await tx<IDBValidKey[]>('readonly', store => store.getAllKeys());
    return ids.map(id => `asset:${String(id)}`);
};

/** 老名字；现在列出来的不只图。 */
export const listImages = listAssets;

/* 解析出来的地址，按引用缓存；blob: 地址一个主题周期里反复要。 */
const urls = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();

/** 已经解析过就直接给，没有就 null（那时候去 resolveAssetURL）。 */
export const cachedAssetURL = (ref: string): string | null => {
    if (ref.startsWith('url:')) {
        return ref.slice(4);
    }
    if (ref.startsWith('data:')) {
        return ref;
    }
    return urls.get(ref) ?? null;
};

export const cachedImageURL = cachedAssetURL;

/** 引用解析成能直接用的地址：本机文件是 blob:，网上的原样，data: 原样。 */
export const resolveAssetURL = (ref: string): Promise<string | null> => {
    const hit = cachedAssetURL(ref);
    if (hit) {
        return Promise.resolve(hit);
    }
    if (!assetId(ref)) {
        return Promise.resolve(null);
    }
    const inFlight = pending.get(ref);
    if (inFlight) {
        return inFlight;
    }
    const p = getRow(ref)
        .then(row => {
            if (!row) {
                return null;
            }
            const url = URL.createObjectURL(row.blob);
            urls.set(ref, url);
            return url;
        })
        .catch(() => null)
        .finally(() => {
            pending.delete(ref);
        });
    pending.set(ref, p);
    return p;
};

export const resolveImageURL = resolveAssetURL;

/** 本机文件的原始字节；网上的图和 data: 不走这里。 */
export const assetBlob = async (ref: string): Promise<Blob | null> => {
    if (ref.startsWith('data:')) {
        return dataURLToBlob(ref);
    }
    try {
        const row = await getRow(ref);
        return row?.blob ?? null;
    } catch {
        return null;
    }
};

const blobToDataURL = (blob: Blob): Promise<string | null> => new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
});

/** 导出用：把本机文件读成 data URL；网上的图只带地址，不下载。 */
export const assetToDataURL = async (ref: string): Promise<string | null> => {
    if (ref.startsWith('data:')) {
        return ref;
    }
    if (!assetId(ref)) {
        return null;
    }
    const row = await getRow(ref);
    return row ? blobToDataURL(row.blob) : null;
};

export const imageToDataURL = assetToDataURL;
export const soundToDataURL = assetToDataURL;

/** data URL 变成 Blob，导入时用。 */
export const dataURLToBlob = async (dataURL: string): Promise<Blob | null> => {
    try {
        const res = await fetch(dataURL);
        return await res.blob();
    } catch {
        return null;
    }
};

/** 把没有任何主题引用的文件（图和声音）删掉。 */
export const collectGarbage = async (usedRefs: Set<string>): Promise<void> => {
    try {
        const all = await listAssets();
        await Promise.all(all.filter(ref => !usedRefs.has(ref)).map(deleteAsset));
    } catch {
        // 清不掉就留着，下次再说。
    }
};

/** 一张图的尺寸，给背景页显示。 */
export const imageInfo = async (ref: string): Promise<{width: number; height: number; size: number; type: string} | null> => {
    try {
        const row = await getRow(ref);
        return row ? {width: row.width ?? 0, height: row.height ?? 0, size: row.blob.size, type: row.type} : null;
    } catch {
        return null;
    }
};

/** 一段音效的名字和大小，给音效页显示。 */
export const soundInfo = async (ref: string): Promise<{name: string; size: number; type: string} | null> => {
    try {
        const row = await getRow(ref);
        return row ? {name: row.name ?? '', size: row.blob.size, type: row.type} : null;
    } catch {
        return null;
    }
};
