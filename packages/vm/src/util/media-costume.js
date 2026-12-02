/**
 * 媒体造型：一张造型是会动的 GIF 或一段视频，渲染器拿原始文件字节自己解码、自己播放。
 *
 * 这种造型不走位图管线（不取首帧、不放大到 2x、不重编码成 PNG）：造型上的字节和后缀一直是
 * 用户给的那个文件，存出去也是它。认不认得出来只看两样：后缀，以及 GIF 是不是真的多于一帧。
 * 单帧的 GIF 和以前一样是一张普通位图。
 */

/** 当视频造型的后缀（小写） */
const MEDIA_VIDEO_FORMATS = ['mp4', 'webm'];

const MEDIA_MIME = {
    gif: 'image/gif',
    mp4: 'video/mp4',
    webm: 'video/webm'
};

/**
 * @param {*} dataFormat 后缀
 * @returns {string} 小写后缀，不是字符串时为空串
 */
const normalizeFormat = dataFormat => (typeof dataFormat === 'string' ? dataFormat.toLowerCase() : '');

/**
 * @param {*} bytes Uint8Array / Buffer / ArrayBuffer
 * @returns {?Uint8Array} 能按下标读的字节，认不出来为 null
 */
const toBytes = bytes => {
    if (!bytes) return null;
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return null;
};

/**
 * 开头是不是 GIF 的签名（GIF87a / GIF89a）。
 * @param {Uint8Array} bytes 字节
 * @returns {boolean} 是不是
 */
const hasGifSignature = bytes => (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
);

/**
 * 调色板占的字节数。
 * @param {number} packed 带调色板标志的那个字节：最高位是有没有，低三位是大小
 * @returns {number} 字节数，没有调色板为 0
 */
const colorTableBytes = packed => ((packed & 0x80) ? 3 * (1 << ((packed & 0x07) + 1)) : 0);

/**
 * 跳过一串数据子块（每块一个长度字节加内容，长度 0 收尾）。
 * @param {Uint8Array} bytes 字节
 * @param {number} pos 第一个长度字节的位置
 * @returns {number} 收尾字节之后的位置；数据在中途断了为 -1
 */
const skipSubBlocks = (bytes, pos) => {
    const length = bytes.length;
    while (pos < length) {
        const size = bytes[pos++];
        if (size === 0) return pos;
        pos += size;
    }
    return -1;
};

/**
 * GIF 是不是多于一帧。不解码像素，只沿着块结构走，数到第二个图像块就停。
 * 截断的、损坏的、根本不是 GIF 的一律当成「不是」，不抛错。
 * @param {Uint8Array|ArrayBuffer} bytes 文件字节
 * @returns {boolean} 多于一帧
 */
const isAnimatedGif = bytes => {
    const data = toBytes(bytes);
    // 签名 6 字节 + 逻辑屏幕描述 7 字节
    if (!data || data.length < 13 || !hasGifSignature(data)) return false;
    const length = data.length;
    let pos = 13 + colorTableBytes(data[10]);
    let frames = 0;
    while (pos < length) {
        const block = data[pos++];
        if (block === 0x3B) return false; // 结束
        if (block === 0x21) {
            // 扩展块：一个标签字节，后面是数据子块
            pos = skipSubBlocks(data, pos + 1);
            if (pos < 0) return false;
        } else if (block === 0x2C) {
            // 图像描述块：位置、尺寸各两个 16 位，再一个标志字节
            if (pos + 9 > length) return false;
            frames++;
            if (frames > 1) return true;
            // 局部调色板、LZW 最小码长（1 字节）、图像数据子块
            pos = skipSubBlocks(data, pos + 9 + colorTableBytes(data[pos + 8]) + 1);
            if (pos < 0) return false;
        } else {
            // 不认识的块：数据坏了，后面的位置都不可信
            return false;
        }
    }
    return false;
};

/**
 * GIF 画面的像素尺寸，读的是逻辑屏幕描述（各帧都画在这块画布上）。
 * @param {Uint8Array|ArrayBuffer} bytes 文件字节
 * @returns {?{width: number, height: number}} 尺寸，读不到为 null
 */
const gifSize = bytes => {
    const data = toBytes(bytes);
    if (!data || data.length < 10 || !hasGifSignature(data)) return null;
    return {
        width: data[6] | (data[7] << 8),
        height: data[8] | (data[9] << 8)
    };
};

/**
 * 这份内容是哪一种媒体造型。
 * @param {string} dataFormat 后缀
 * @param {Uint8Array|ArrayBuffer} bytes 文件字节；视频只看后缀，GIF 要数帧
 * @returns {?string} 'video' / 'gif'，不是媒体造型为 null
 */
const mediaKindOf = (dataFormat, bytes) => {
    const format = normalizeFormat(dataFormat);
    if (MEDIA_VIDEO_FORMATS.indexOf(format) >= 0) return 'video';
    if (format === 'gif' && isAnimatedGif(bytes)) return 'gif';
    return null;
};

/**
 * @param {string} dataFormat 后缀
 * @returns {?string} MIME 类型，不是媒体格式为 null
 */
const mimeOfMedia = dataFormat => {
    const format = normalizeFormat(dataFormat);
    return Object.prototype.hasOwnProperty.call(MEDIA_MIME, format) ? MEDIA_MIME[format] : null;
};

module.exports = {
    MEDIA_VIDEO_FORMATS,
    mediaKindOf,
    isAnimatedGif,
    gifSize,
    mimeOfMedia
};
