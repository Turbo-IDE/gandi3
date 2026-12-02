/**
 * 会动的造型：GIF 动图和视频（mp4 / webm）。
 *
 * 它们是造型，不是文件：原始字节原样存着（`dataFormat` 是 gif / mp4 / webm），舞台上由渲染器的
 * MediaSkin 直接播放。这里是编辑器一侧认它们用的几个小函数；VM 里对应的是
 * `scratch-vm/src/util/media-costume.js`，两边的判断要一致。
 */

export type MediaKind = 'gif' | 'video';

/** 能当造型的视频格式 → MIME。 */
export const VIDEO_COSTUME_MIME: Record<string, string> = {
    mp4: 'video/mp4',
    webm: 'video/webm'
};

/** 按格式认：视频、GIF，或者都不是。GIF 是不是真会动（多于一帧）要看字节，见 {@link gifInfo}。 */
export const mediaKindOfFormat = (dataFormat: string | undefined | null): MediaKind | null => {
    const format = String(dataFormat ?? '').toLowerCase();
    return format === 'gif' ? 'gif' : VIDEO_COSTUME_MIME[format] ? 'video' : null;
};

export const mimeOfMedia = (dataFormat: string): string => {
    const format = dataFormat.toLowerCase();
    return format === 'gif' ? 'image/gif' : VIDEO_COSTUME_MIME[format] ?? 'application/octet-stream';
};

/**
 * 一张造型是不是会动的。视频看格式就够；GIF 只有一帧的仍是普通位图（VM 载入时已经转成 png 了，
 * 所以 `dataFormat` 还是 gif 的造型一定是多帧的）。
 */
export const mediaKindOfCostume = (costume: {dataFormat?: string} | null | undefined): MediaKind | null =>
    mediaKindOfFormat(costume?.dataFormat);

/**
 * 不解码地看一眼 GIF：画面多大、是不是多于一帧。
 *
 * 只按块结构走：文件头、逻辑屏幕描述、全局调色板，然后一块一块跳——0x21 是扩展块，0x2C 是一帧图像，
 * 0x3B 结束。数到第二帧就停。截断、损坏的文件不抛错，能读到多少算多少。
 */
export const gifInfo = (bytes: Uint8Array): {width: number; height: number; animated: boolean} | null => {
    if (bytes.length < 13 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) {
        return null;
    }
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    let at = 13;
    if (bytes[10] & 0x80) {
        at += 3 * (1 << ((bytes[10] & 7) + 1));
    }
    const skipBlocks = (): void => {
        while (at < bytes.length) {
            const size = bytes[at++];
            if (size === 0) {
                return;
            }
            at += size;
        }
    };
    let frames = 0;
    while (at < bytes.length) {
        const kind = bytes[at++];
        if (kind === 0x21) {
            at++;
            skipBlocks();
        } else if (kind === 0x2c) {
            frames++;
            if (frames > 1) {
                break;
            }
            if (at + 9 > bytes.length) {
                break;
            }
            const packed = bytes[at + 8];
            at += 9;
            if (packed & 0x80) {
                at += 3 * (1 << ((packed & 7) + 1));
            }
            // LZW 最小码长，然后是数据子块
            at++;
            skipBlocks();
        } else {
            break;
        }
    }
    return {width, height, animated: frames > 1};
};

/** 读视频的画面尺寸（只读元数据）。读不出来（浏览器解不了）就拒绝。 */
export const videoSizeOf = (bytes: Uint8Array, mime: string): Promise<{width: number; height: number}> =>
    new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mime}));
        const video = document.createElement('video');
        const done = (run: () => void): void => {
            clearTimeout(timer);
            video.removeAttribute('src');
            video.load();
            URL.revokeObjectURL(url);
            run();
        };
        const timer = setTimeout(() => done(() => reject(new Error('timeout'))), 15000);
        video.preload = 'metadata';
        video.muted = true;
        video.onloadedmetadata = () => {
            const width = video.videoWidth;
            const height = video.videoHeight;
            done(() => (width && height ? resolve({width, height}) : reject(new Error('no video track'))));
        };
        video.onerror = () => done(() => reject(new Error('cannot decode')));
        video.src = url;
    });

/**
 * 视频的第一帧，画成一张图（画板上的替身、嵌进矢量造型时的静态图）。长边缩到 `max` 以内。
 * 读不出来（浏览器解不了）就拒绝。
 */
export const videoPosterOf = (
    bytes: Uint8Array, mime: string, max = 640
): Promise<{dataURI: string; width: number; height: number}> => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mime}));
    const video = document.createElement('video');
    const done = (run: () => void): void => {
        clearTimeout(timer);
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
        run();
    };
    const timer = setTimeout(() => done(() => reject(new Error('timeout'))), 15000);
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.onloadeddata = () => {
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!width || !height) {
            done(() => reject(new Error('no video track')));
            return;
        }
        const k = Math.min(1, max / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * k));
        canvas.height = Math.max(1, Math.round(height * k));
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataURI = canvas.toDataURL('image/png');
        done(() => resolve({dataURI, width, height}));
    };
    video.onerror = () => done(() => reject(new Error('cannot decode')));
    video.src = url;
});

/** 造型的原始字节（会动的造型不重编码，资源里放的就是文件本身）。 */
export const mediaBytesOf = (costume: {asset?: {data?: Uint8Array}} | null | undefined): Uint8Array | null =>
    costume?.asset?.data ?? null;
