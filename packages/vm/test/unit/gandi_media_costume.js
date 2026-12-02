const test = require('tap').test;
const {
    MEDIA_VIDEO_FORMATS,
    mediaKindOf,
    isAnimatedGif,
    gifSize,
    mimeOfMedia
} = require('../../src/util/media-costume');

// 媒体造型的识别：只按 GIF 的块结构数帧，不解码像素。下面的 GIF 都是手工拼的最小文件。

const le16 = n => [n & 0xFF, (n >> 8) & 0xFF];
const PALETTE = [0, 0, 0, 255, 255, 255]; // 两色
const ascii = text => Array.from(text).map(ch => ch.charCodeAt(0));

/**
 * 签名 + 逻辑屏幕描述（可带全局调色板）。
 * @param {number} width 画面宽
 * @param {number} height 画面高
 * @param {boolean} globalTable 带不带全局调色板
 * @returns {Array<number>} 字节
 */
const header = (width, height, globalTable = true) => [
    ...ascii('GIF89a'),
    ...le16(width), ...le16(height),
    globalTable ? 0x80 : 0x00, 0, 0,
    ...(globalTable ? PALETTE : [])
];

/**
 * 一个图像块：描述、可选的局部调色板、LZW 码长、数据子块。
 * @param {object} [options] {localTable, data}：data 是各个子块的内容
 * @returns {Array<number>} 字节
 */
const frame = ({localTable = false, data = [[0x4C, 0x01]]} = {}) => [
    0x2C, ...le16(0), ...le16(0), ...le16(1), ...le16(1),
    localTable ? 0x80 : 0x00,
    ...(localTable ? PALETTE : []),
    0x02,
    ...data.flatMap(chunk => [chunk.length, ...chunk]),
    0x00
];

const GRAPHIC_CONTROL = [0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00];
const NETSCAPE_LOOP = [0x21, 0xFF, 0x0B, ...ascii('NETSCAPE2.0'), 0x03, 0x01, 0x00, 0x00, 0x00];
const COMMENT = [0x21, 0xFE, 0x03, ...ascii('hi!'), 0x02, ...ascii('ok'), 0x00];
const TRAILER = [0x3B];

const gif = (...parts) => Uint8Array.from(parts.flat());

const ONE_FRAME = gif(header(3, 2), frame(), TRAILER);
const TWO_FRAMES = gif(header(3, 2), frame(), frame(), TRAILER);
const WITH_EXTENSIONS = gif(
    header(300, 200),
    NETSCAPE_LOOP, COMMENT,
    GRAPHIC_CONTROL, frame({localTable: true}),
    COMMENT,
    GRAPHIC_CONTROL, frame({localTable: true}),
    GRAPHIC_CONTROL, frame(),
    TRAILER
);
const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);

test('单帧 GIF 不算会动', t => {
    t.equal(isAnimatedGif(ONE_FRAME), false);
    t.equal(isAnimatedGif(gif(header(3, 2, false), frame({localTable: true}), TRAILER)), false, '没有全局调色板');
    t.equal(
        isAnimatedGif(gif(header(3, 2), NETSCAPE_LOOP, COMMENT, GRAPHIC_CONTROL, frame(), COMMENT, TRAILER)),
        false,
        '扩展块再多也只有一帧'
    );
    t.end();
});

test('两帧及以上算会动', t => {
    t.equal(isAnimatedGif(TWO_FRAMES), true);
    t.equal(isAnimatedGif(WITH_EXTENSIONS), true, '带循环、注释、图形控制扩展和局部调色板');
    t.equal(isAnimatedGif(gif(header(3, 2, false), frame({localTable: true}), frame({localTable: true}))), true, '没有结束符也认');
    t.equal(isAnimatedGif(TWO_FRAMES.buffer), true, 'ArrayBuffer');
    t.equal(isAnimatedGif(Buffer.from(TWO_FRAMES)), true, 'Buffer');
    t.end();
});

test('图像数据里长得像块标记的字节不算数', t => {
    // 数据子块里放上 0x2C / 0x21 / 0x3B：只按长度跳，不能把它们当成新的块
    const tricky = [[0x2C, 0x2C, 0x21, 0x3B, 0x2C], [0x3B, 0x2C, 0x00, 0x2C]];
    t.equal(isAnimatedGif(gif(header(3, 2), frame({data: tricky}), TRAILER)), false);
    t.equal(isAnimatedGif(gif(header(3, 2), frame({data: tricky}), frame(), TRAILER)), true);
    // 满长度的子块
    const full = [new Array(255).fill(0x2C), new Array(255).fill(0x2C)];
    t.equal(isAnimatedGif(gif(header(3, 2), frame({data: full}), TRAILER)), false);
    // 注释扩展里的 0x2C 同理
    const noisyComment = [0x21, 0xFE, 0x04, 0x2C, 0x2C, 0x2C, 0x2C, 0x00];
    t.equal(isAnimatedGif(gif(header(3, 2), noisyComment, frame(), noisyComment, TRAILER)), false);
    t.end();
});

test('截断、损坏、不是 GIF：一律不算，也不抛错', t => {
    // 两帧 GIF 从任何位置截断：第二个图像描述块完整出现之前都不算
    const secondFrameAt = header(3, 2).length + frame().length;
    for (let length = 0; length <= TWO_FRAMES.length; length++) {
        const cut = TWO_FRAMES.subarray(0, length);
        t.equal(isAnimatedGif(cut), length >= secondFrameAt + 10, `截到 ${length} 字节`);
    }
    for (let length = 0; length <= WITH_EXTENSIONS.length; length += 7) {
        t.doesNotThrow(() => isAnimatedGif(WITH_EXTENSIONS.subarray(0, length)));
    }
    t.equal(isAnimatedGif(PNG_SIGNATURE), false, 'PNG');
    t.equal(isAnimatedGif(gif(header(3, 2), [0x99, 0x01, 0x02], frame(), frame(), TRAILER)), false, '不认识的块');
    t.equal(isAnimatedGif(gif(header(3, 2), TRAILER, frame(), frame())), false, '结束符之后的不看');
    t.equal(isAnimatedGif(new Uint8Array(0)), false);
    t.equal(isAnimatedGif(null), false);
    t.equal(isAnimatedGif(void 0), false);
    t.equal(isAnimatedGif('GIF89a'), false, '不是字节');
    const badSignature = Uint8Array.from(TWO_FRAMES);
    badSignature[4] = 0x38; // GIF88a
    t.equal(isAnimatedGif(badSignature), false);
    t.end();
});

test('GIF87a 也认', t => {
    const old = Uint8Array.from(TWO_FRAMES);
    old[4] = 0x37;
    t.equal(isAnimatedGif(old), true);
    t.same(gifSize(old), {width: 3, height: 2});
    t.end();
});

test('gifSize 读逻辑屏幕的宽高', t => {
    t.same(gifSize(ONE_FRAME), {width: 3, height: 2});
    t.same(gifSize(WITH_EXTENSIONS), {width: 300, height: 200}, '小端 16 位');
    t.same(gifSize(gif(header(65535, 1))), {width: 65535, height: 1});
    t.same(gifSize(WITH_EXTENSIONS.buffer), {width: 300, height: 200}, 'ArrayBuffer');
    t.same(gifSize(TWO_FRAMES.subarray(0, 10)), {width: 3, height: 2}, '读到高就够');
    t.equal(gifSize(TWO_FRAMES.subarray(0, 9)), null, '截断');
    t.equal(gifSize(PNG_SIGNATURE), null);
    t.equal(gifSize(null), null);
    t.end();
});

test('mediaKindOf：视频看后缀，GIF 要多于一帧', t => {
    t.same(MEDIA_VIDEO_FORMATS, ['mp4', 'webm']);
    t.equal(mediaKindOf('mp4', new Uint8Array(4)), 'video');
    t.equal(mediaKindOf('WEBM', null), 'video', '不分大小写，视频不看字节');
    t.equal(mediaKindOf('gif', TWO_FRAMES), 'gif');
    t.equal(mediaKindOf('GIF', WITH_EXTENSIONS), 'gif');
    t.equal(mediaKindOf('gif', ONE_FRAME), null, '单帧 GIF 还是普通位图');
    t.equal(mediaKindOf('gif', null), null);
    t.equal(mediaKindOf('png', TWO_FRAMES), null, '后缀说了算：标成 png 的不当媒体');
    t.equal(mediaKindOf('svg', null), null);
    t.equal(mediaKindOf(void 0, TWO_FRAMES), null);
    t.end();
});

test('mimeOfMedia', t => {
    t.equal(mimeOfMedia('gif'), 'image/gif');
    t.equal(mimeOfMedia('mp4'), 'video/mp4');
    t.equal(mimeOfMedia('WebM'), 'video/webm');
    t.equal(mimeOfMedia('png'), null);
    t.equal(mimeOfMedia('toString'), null);
    t.equal(mimeOfMedia(null), null);
    t.end();
});
