import type {RasterMedia} from '../model/doc';

/**
 * 动图 / 视频嵌进 SVG 造型时的样子：一个 data URI。
 *
 * 字节 ↔ data URI 两个方向都按 `bytes` 这个数组对象记着：一段 20 MB 的视频 base64 一遍是
 * 27 MB 的字符串，而造型每次保存（改一笔就存一次）都要把整份文档序列化 —— 不记着就是每笔一遍。
 */

const uris = new WeakMap<Uint8Array, string>();

const mimeOf = (format: string): string =>
    (format === 'gif' ? 'image/gif' : format === 'webm' ? 'video/webm' : 'video/mp4');

export const mediaDataURI = (media: RasterMedia): string => {
    let uri = uris.get(media.bytes);
    if (!uri) {
        // 一次喂 btoa 几万个字符，整段 apply 会撑爆调用栈
        const parts: string[] = [];
        for (let at = 0; at < media.bytes.length; at += 0x8000) {
            parts.push(String.fromCharCode(...media.bytes.subarray(at, at + 0x8000)));
        }
        uri = `data:${mimeOf(media.format)};base64,${btoa(parts.join(''))}`;
        uris.set(media.bytes, uri);
    }
    return uri;
};

/** 读回来：格式是 `data-p2-media` 里写的那个；不是 base64 的 data URI 就是 null。 */
export const mediaFromDataURI = (format: string, uri: string): RasterMedia | null => {
    const comma = uri.indexOf(',');
    if (!uri.startsWith('data:') || comma < 0 || !uri.slice(0, comma).endsWith(';base64')) {
        return null;
    }
    let text: string;
    try {
        text = atob(uri.slice(comma + 1));
    } catch {
        return null;
    }
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
        bytes[i] = text.charCodeAt(i);
    }
    uris.set(bytes, uri);
    const lower = format.toLowerCase();
    return {kind: lower === 'gif' ? 'gif' : 'video', format: lower, bytes};
};
