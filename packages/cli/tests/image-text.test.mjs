import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import {decodePng, pngToText, describePicture} from '../lib/image-text.mjs';

const crcTable = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = bytes => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, body) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
    const tagged = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(tagged));
    return Buffer.concat([head, tagged, tail]);
};
/** An RGBA PNG whose pixels come from paint(x, y) -> [r, g, b, a]; every scanline uses the given filter type. */
const png = (width, height, paint, filter = 0) => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
    const raw = Buffer.alloc((width * 4 + 1) * height);
    let previous = Buffer.alloc(width * 4);
    for (let y = 0; y < height; y++) {
        const line = Buffer.alloc(width * 4);
        for (let x = 0; x < width; x++) line.set(paint(x, y), x * 4);
        raw[y * (width * 4 + 1)] = filter;
        for (let i = 0; i < line.length; i++) {
            const left = i >= 4 ? line[i - 4] : 0, up = previous[i];
            raw[y * (width * 4 + 1) + 1 + i] = (line[i] - (filter === 1 ? left : filter === 2 ? up : 0)) & 255;
        }
        previous = line;
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};

test('a capture turns into a grid and a legend that says where each colour is', () => {
    // white 480x360 with a black 120x90 box whose centre is 60 px right of and 45 px above the picture centre
    const box = (x, y) => x >= 240 && x < 360 && y >= 90 && y < 180 ? [0, 0, 0, 255] : [255, 255, 255, 255];
    for (const filter of [0, 1, 2]) {
        const bytes = png(480, 360, box, filter);
        assert.deepEqual([decodePng(bytes).width, decodePng(bytes).height], [480, 360]);
        const picture = pngToText(bytes, {cols: 80});
        assert.equal(picture.cols, 80);
        assert.equal(picture.text.split('\n').length, picture.rows);
        const [background, black] = picture.legend;
        assert.equal(background.symbol, '.');
        assert.equal(background.colour, '#ffffff');
        assert.equal(black.colour, '#000000');
        // positions are exact to one character cell (6 px wide, 12 px tall here)
        const near = (actual, expected, cell) => assert.ok(Math.abs(actual - expected) <= cell, actual + " vs " + expected);
        near(black.x[0], 0, 6); near(black.x[1], 120, 6); near(black.y[0], 0, 12); near(black.y[1], 90, 12);
        assert.match(describePicture(picture), /A #000000/);
    }
});

test('moving the content moves the legend by the same amount', () => {
    const at = offset => (x, y) => x >= 200 + offset && x < 280 + offset && y >= 140 && y < 220 ? [200, 0, 0, 255] : [255, 255, 255, 0];
    const before = pngToText(png(480, 360, at(0)), {cols: 60}).legend[1];
    const after = pngToText(png(480, 360, at(-120)), {cols: 60}).legend[1];
    assert.deepEqual(after.x.map((value, index) => value - before.x[index]), [-120, -120]);
    assert.deepEqual(after.y, before.y);
});

test('images that are not an 8-bit RGB/RGBA PNG are refused, not guessed', () => {
    assert.throws(() => decodePng(Buffer.from('not a png at all, just text padding to pass the length check')), {code: 'E_IMAGE_FORMAT'});
});
