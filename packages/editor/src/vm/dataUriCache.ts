/**
 * `asset.encodeDataURI()` 的 base64 串：有上限地记，用不到的放掉。
 *
 * scratch-storage 自己按 assetId 把每个串记在一个模块级对象里，从不淘汰、换作品也不清：缩略图、画板、
 * 引擎扩展问过一次的素材，它的字节就以 1.33 倍的字符串钉在页面里直到关掉（#349 那个作品光背景就
 * 三十多 MB）。缩略图已经不走这条路了（vm/assetThumbs），剩下的调用方是一次性的（打开画板、导出、
 * 引擎扩展取贴图）或者每次渲染都问（洋葱皮、几个小面板的图标）—— 后者靠这里的 LRU 照样不重编。
 *
 * 换掉的是 Asset 原型上的方法；VM 给视频造型实例上另挂的那个（返回海报帧）不受影响。
 * 键带上 data 本身：同一个 assetId 换了字节（setData）不会拿到旧串，原来那份缓存会。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 最多记多少个字符（一个字符一字节）。几张大背景之外的都放得下，又不会无限长。 */
const MAX_CHARS = 64 * 1024 * 1024;

const cache = new Map<string, {data: unknown; b64: string}>();
let chars = 0;

const CHUNK = 32766; // 3 的倍数：中间各段不带填充，拼起来就是整串的 base64

const toBase64 = (data: Uint8Array): string => {
    let out = '';
    for (let i = 0; i < data.length; i += CHUNK) {
        const part = data.subarray(i, Math.min(i + CHUNK, data.length));
        let s = '';
        for (let j = 0; j < part.length; j++) {
            s += String.fromCharCode(part[j]);
        }
        out += btoa(s);
    }
    return out;
};

const base64Of = (assetId: string, data: Uint8Array): string => {
    const hit = cache.get(assetId);
    if (hit && hit.data === data) {
        cache.delete(assetId);
        cache.set(assetId, hit);
        return hit.b64;
    }
    if (hit) {
        cache.delete(assetId);
        chars -= hit.b64.length;
    }
    const b64 = toBase64(data);
    if (b64.length <= MAX_CHARS / 4) {
        cache.set(assetId, {data, b64});
        chars += b64.length;
        while (chars > MAX_CHARS && cache.size > 1) {
            const [k, v] = cache.entries().next().value as [string, {b64: string}];
            cache.delete(k);
            chars -= v.b64.length;
        }
    }
    return b64;
};

/** 换掉 storage 的 Asset 原型上的 encodeDataURI。只装一次。 */
export const installDataUriCache = (storage: Any): void => {
    const proto = storage?.Asset?.prototype;
    if (!proto || proto.__gandiDataUri) {
        return;
    }
    proto.__gandiDataUri = true;
    proto.encodeDataURI = function encodeDataURI(this: Any, contentType?: string): string {
        const type = contentType || this.assetType?.contentType;
        const data: Uint8Array = this.data ?? new Uint8Array(0);
        return `data:${type};base64,${base64Of(String(this.assetId), data)}`;
    };
};
