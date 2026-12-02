/**
 * 哪些后缀是图片 / 音频 / 视频，以及文件大小怎么写给人看。
 *
 * 只管「预览用什么元素放」：能不能当文本编辑看 `fileTypes.isTextExtension`，两者互不依赖
 * （`svg` 两边都占：默认当文本编辑，路径条上可以切到图片预览）。
 */

export type MediaKind = 'image' | 'audio' | 'video' | 'other';

const MIME: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
    tif: 'image/tiff', tiff: 'image/tiff',
    wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4',
    aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg',
    mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
    wmv: 'video/x-ms-wmv', ogv: 'video/ogg', mov: 'video/quicktime', m4v: 'video/mp4'
};

export const mediaKindOf = (ext: string): MediaKind => {
    const mime = MIME[ext.toLowerCase()] ?? '';
    return mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' :
        mime.startsWith('video/') ? 'video' : 'other';
};

export const mimeOf = (ext: string): string => MIME[ext.toLowerCase()] ?? 'application/octet-stream';

/** 12 字节 / 3.4 KB / 1.20 MB。 */
export const formatSize = (bytes: number): string => {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
};
