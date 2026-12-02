import {engine} from '@/vm/engine';
import {cachedThumb, thumbPeaks, type Thumb} from '@/sound2/render/thumb';
import {libraryOf, usagesOf, type EntryView} from './useLibrary';

/** 拿缩略图只需要这几个字段；拖动浮影那边手里没有完整的 EntryView。 */
export type ThumbSource = Pick<EntryView, 'id' | 'type' | 'assetId' | 'dataFormat'>;

/**
 * 瓦片和详情里的缩略图从哪来。
 *
 * **不用 `asset.encodeDataURI()`**：scratch-storage 把 base64 串按 assetId 永久缓存在
 * 模块级对象里，从不淘汰、跨作品共享 —— 面板对全部条目（含未引用的、含每次画板保存
 * 产生的新 md5）都请求一次，就把整个作品的字节以 1.33 倍的字符串钉死到页面关闭。
 * 这里用 `URL.createObjectURL(new Blob([asset.data]))`：按 assetId 做 LRU，上限 500，
 * 淘汰和换作品时 `revokeObjectURL`，内存能回来。SVGSkin 自己也是这么干的。
 *
 * 只在瓦片进入视口时才来要（分批挂载 + IntersectionObserver），所以千级条目也只
 * 生产看得见的那几十张。右侧大预览用同一个 URL。
 *
 * 声音：有用法的复用该用法 soundBank 里已经解码好的 AudioBuffer 走 sound2 的
 * `cachedThumb` 画波形；没用法的**不解码**（解码后的 PCM 是 mp3 的十倍大），只画
 * 图标，时长用 sampleCount / rate 算。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const MAX_URLS = 500;

/** assetId → objectURL；Map 的插入序就是 LRU 序，命中时删掉重插到末尾。 */
const urls = new Map<string, string>();
let wired = false;

const CONTENT_TYPES: Record<string, string> = {
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    bmp: 'image/bmp',
    gif: 'image/gif',
    wav: 'audio/wav',
    wave: 'audio/wav',
    mp3: 'audio/mpeg'
};

/** 换作品时全部释放：旧作品的 blob 一个都不该留着。 */
export const releaseThumbs = (): void => {
    for (const url of urls.values()) {
        URL.revokeObjectURL(url);
    }
    urls.clear();
};

const wire = (): void => {
    if (wired) {
        return;
    }
    wired = true;
    try {
        engine.vm.runtime?.on?.('PROJECT_LOADED', releaseThumbs);
    } catch {
        wired = false;
    }
};

/** 条目现在的字节；拿不到（pending / broken / 库没接上）就 null。 */
export const assetOf = (entry: ThumbSource): Any | null => {
    const lib = libraryOf();
    if (entry.type === 'file') {
        // file 投影：字节在 runtime.gandi.assets 上，库只是转发它的元数据。
        try {
            const files: Any[] = engine.vm.runtime?.gandi?.assets ?? [];
            const hit = files.find(f => String(f?.id) === entry.id);
            return hit?.asset ?? null;
        } catch {
            return null;
        }
    }
    if (!lib || typeof lib.assetOf !== 'function') {
        return null;
    }
    try {
        return lib.assetOf(entry.id) ?? null;
    } catch {
        return null;
    }
};

/**
 * 图片条目的缩略图 URL；声音 / 文件 / 字节缺失时 null（画图标）。
 *
 * 按 `assetId` 缓存：替换文件之后 md5 变了，自然拿到新图；旧 URL 等 LRU 淘汰。
 */
export const thumbUrl = (entry: ThumbSource): string | null => {
    if (entry.type !== 'image' || !entry.assetId) {
        return null;
    }
    wire();
    const hit = urls.get(entry.assetId);
    if (hit) {
        urls.delete(entry.assetId);
        urls.set(entry.assetId, hit);
        return hit;
    }
    const asset = assetOf(entry);
    const data: Uint8Array | undefined = asset?.data;
    if (!data || !data.length) {
        return null;
    }
    // 非阻塞装载的占位 Asset：id 是 uid、data 为空，上面已经拦掉；这里再确认一次身份
    // （手改过的作品 md5 可能是大写，库里统一成了小写）。
    if (asset.assetId && String(asset.assetId).toLowerCase() !== entry.assetId.toLowerCase()) {
        return null;
    }
    const type = asset.assetType?.contentType ?? CONTENT_TYPES[entry.dataFormat] ?? 'application/octet-stream';
    let url: string;
    try {
        url = URL.createObjectURL(new Blob([data as unknown as BlobPart], {type}));
    } catch {
        return null;
    }
    remember(entry.assetId, url);
    return url;
};

/** 记进 LRU：超限从表头淘汰并吊销。图片和声音共用一张表，两边都得走这里。 */
const remember = (assetId: string, url: string): void => {
    urls.set(assetId, url);
    while (urls.size > MAX_URLS) {
        const oldest = urls.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        const gone = urls.get(oldest);
        urls.delete(oldest);
        if (gone) {
            URL.revokeObjectURL(gone);
        }
    }
};

const targetInAnyScene = (targetId: string): Any | null => {
    try {
        const runtime = engine.vm.runtime;
        return runtime.scenes?.getTargetInAnyScene?.(targetId) ??
            runtime.getTargetById?.(targetId) ?? null;
    } catch {
        return null;
    }
};

/**
 * 某个用法在 soundBank 里解码好的 AudioBuffer；哪个用法都行，内容是同一份。
 *
 * 直接读 `bank.soundPlayers[soundId]` 而不是 `getSoundPlayer`：后者找不到时会往
 * 控制台打 error，而「还没解码完」在这里是常态。
 */
export const bufferOf = (entry: EntryView): AudioBuffer | null => {
    if (entry.type !== 'sound') {
        return null;
    }
    for (const u of usagesOf(entry.id)) {
        if (u.kind !== 'sound') {
            continue;
        }
        const target = targetInAnyScene(u.targetId);
        const sound = target?.sprite?.sounds?.[u.index];
        if (!sound || (u.itemId && sound.id !== u.itemId) || typeof sound.soundId !== 'string') {
            continue;
        }
        const buffer = target.sprite.soundBank?.soundPlayers?.[sound.soundId]?.buffer;
        if (buffer) {
            return buffer as AudioBuffer;
        }
    }
    return null;
};

/** 波形画几列。瓦片缩略图 94px 宽，一列一个多像素。 */
export const THUMB_COLUMNS = 64;

/**
 * 声音的波形缩略图；没有用法（没有解码好的 buffer）就 null，调用方画音符图标。
 *
 * 键带 `lib:` 前缀：sound2 的列表也用 `cachedThumb`，它的键是 `${id}:${sampleCount}`、
 * 列数也不一样，别撞。
 */
export const soundThumb = (entry: EntryView): Thumb | null => {
    if (entry.type !== 'sound' || !entry.assetId) {
        return null;
    }
    return cachedThumb(`lib:${entry.assetId}`, () => {
        const buffer = bufferOf(entry);
        return buffer ? thumbPeaks(buffer, THUMB_COLUMNS) : null;
    });
};

/** 声音多长（秒）：sampleCount / rate，不解码。 */
export const durationOf = (entry: EntryView): number | null => {
    const meta = entry.meta;
    if (!meta || !meta.sampleCount || !meta.rate) {
        return null;
    }
    const secs = meta.sampleCount / meta.rate;
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
};
