/**
 * TurboShare 素材目录（turboshare.org.uk/api/assets）。
 *
 * 目录是远端的一张表：每条素材带 `assetId` / `fileId`、格式、标题、作者、关键词。字节
 * 不在这里取，按 {@link getAssetFileUrl} 拼出的地址现取（图片直接当 <img> 的 src，音频
 * 塞进 <audio>）。列表缓存 15 分钟（localStorage），同一次拉取去重。
 */

export const WORKER_URL = 'https://turboshare.org.uk';

const CACHE_KEY = 'ts_assets_list';
const CACHE_TTL = 15 * 60 * 1000;

export const ASSET_CATEGORIES = ['all', 'sprite', 'background', 'music', 'sfx', 'ui'] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

const IMAGE_FORMATS = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'];
const AUDIO_FORMATS = ['mp3', 'wav', 'ogg'];
export const ALLOWED_FORMATS = [...IMAGE_FORMATS, ...AUDIO_FORMATS];

const MIME_TYPES: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    bmp: 'image/bmp',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg'
};

export interface StoreAsset {
    assetId?: string;
    fileId?: string;
    fileType?: string;
    format?: string;
    title?: string;
    name?: string;
    author?: string;
    keywords?: string;
    mimeType?: string;
    [key: string]: unknown;
}

export const getAssetFormat = (asset: StoreAsset): string =>
    String((asset && (asset.fileType || asset.format)) || '').toLowerCase();

export const getAssetMimeType = (format: string): string | null =>
    MIME_TYPES[String(format || '').toLowerCase()] || null;

export const getAssetFileUrl = (asset: StoreAsset): string => {
    const id = (asset && (asset.fileId || asset.assetId)) || '';
    const format = getAssetFormat(asset);
    return `${WORKER_URL}/api/project/${encodeURIComponent(id)}?ext=${encodeURIComponent(format)}`;
};

export const getAssetTitle = (asset: StoreAsset): string =>
    (asset && (asset.title || asset.name)) || 'Asset';

export const isImageFormat = (format: string): boolean =>
    IMAGE_FORMATS.includes(String(format || '').toLowerCase());

export const isAudioFormat = (format: string): boolean =>
    AUDIO_FORMATS.includes(String(format || '').toLowerCase());

const readCache = (): StoreAsset[] | null => {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) {
            return null;
        }
        const parsed = JSON.parse(raw) as {assets?: unknown; time?: unknown};
        if (!parsed || !Array.isArray(parsed.assets) || typeof parsed.time !== 'number') {
            return null;
        }
        if (Date.now() - parsed.time > CACHE_TTL) {
            return null;
        }
        return parsed.assets as StoreAsset[];
    } catch {
        return null;
    }
};

const writeCache = (assets: StoreAsset[]): void => {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({time: Date.now(), assets}));
    } catch {
        // 配额 / 隐私模式：忽略
    }
};

let pending: Promise<{assets: StoreAsset[]; error: string}> | null = null;

/** 拉目录：先读缓存，没有才发请求；并发的调用共用同一次。失败时退回缓存（可能为空）。 */
export const fetchAssetList = (forceRefresh = false): Promise<{assets: StoreAsset[]; error: string}> => {
    if (!forceRefresh) {
        const cached = readCache();
        if (cached) {
            return Promise.resolve({assets: cached, error: ''});
        }
    }
    if (pending) {
        return pending;
    }
    pending = fetch(`${WORKER_URL}/api/assets`)
        .then(res => {
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            return res.json();
        })
        .then((result: unknown) => {
            if (!Array.isArray(result)) {
                throw new Error('Invalid asset response');
            }
            writeCache(result as StoreAsset[]);
            return {assets: result as StoreAsset[], error: ''};
        })
        .catch((error: Error) => ({
            assets: readCache() ?? [],
            error: error.message || String(error)
        }))
        .then(result => {
            pending = null;
            return result;
        });
    return pending;
};

const matchesCategory = (asset: StoreAsset, category: AssetCategory): boolean => {
    if (!category || category === 'all') {
        return true;
    }
    const ext = getAssetFormat(asset);
    const kw = `${asset.keywords || ''} ${asset.title || ''}`.toLowerCase();

    if (category === 'sprite') {
        return ['png', 'gif', 'webp', 'svg'].includes(ext) &&
            (kw.includes('sprite') || kw.includes('nhan vat') || kw.includes('char') ||
             kw.includes('player') || kw.includes('enemy') || kw.includes('pixel'));
    }
    if (category === 'background') {
        return ['png', 'jpg', 'jpeg', 'webp'].includes(ext) &&
            (kw.includes('bg') || kw.includes('background') || kw.includes('nen') ||
             kw.includes('stage') || kw.includes('wallpaper') || kw.includes('canh'));
    }
    if (category === 'music') {
        return ['mp3', 'wav', 'ogg'].includes(ext) &&
            (kw.includes('music') || kw.includes('bgm') || kw.includes('nhac') ||
             kw.includes('song') || kw.includes('ost') || kw.includes('theme') ||
             (!kw.includes('sfx') && !kw.includes('sound')));
    }
    if (category === 'sfx') {
        return ['mp3', 'wav', 'ogg'].includes(ext) &&
            (kw.includes('sfx') || kw.includes('sound') || kw.includes('effect') ||
             kw.includes('am thanh') || kw.includes('hit') || kw.includes('jump') ||
             kw.includes('explosion'));
    }
    if (category === 'ui') {
        return kw.includes('ui') || kw.includes('gui') || kw.includes('button') ||
            kw.includes('nut') || kw.includes('icon') || kw.includes('menu') || kw.includes('bar');
    }
    return true;
};

/** 按关键词和分类筛。空关键词只按分类。 */
export const filterAssets = (
    assets: StoreAsset[],
    query: string,
    category: AssetCategory
): StoreAsset[] => {
    const q = String(query || '').toLowerCase().trim();
    return (assets || []).filter(asset => {
        if (!matchesCategory(asset, category)) {
            return false;
        }
        if (!q) {
            return true;
        }
        const title = String(asset.title || '').toLowerCase();
        const kw = String(asset.keywords || '').toLowerCase();
        const author = String(asset.author || '').toLowerCase();
        const id = String(asset.assetId || '');
        return title.includes(q) || kw.includes(q) || author.includes(q) || id === q;
    });
};