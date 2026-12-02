/**
 * A stage capture as text, for agents that cannot open an image: a character grid of the picture plus a legend that says
 * which colour each letter is and where it sits. Built from the pixels of the same PNG `gandi view` saves, so whatever the
 * picture shows (camera, layering, effects) the text shows too. No dependency: the PNG is decoded with node:zlib.
 */
import zlib from 'node:zlib';

const fail = message => Object.assign(new Error(message), {code: 'E_IMAGE_FORMAT'});

/** 8-bit RGB / RGBA, non-interlaced: what a canvas produces. Returns RGBA pixels. */
export const decodePng = bytes => {
    if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw fail('Not a PNG image');
    let width = 0, height = 0, channels = 0;
    const data = [];
    for (let at = 8; at + 12 <= bytes.length;) {
        const length = bytes.readUInt32BE(at);
        const type = bytes.toString('latin1', at + 4, at + 8);
        const body = bytes.subarray(at + 8, at + 8 + length);
        if (type === 'IHDR') {
            width = body.readUInt32BE(0); height = body.readUInt32BE(4);
            const depth = body[8], colour = body[9], interlace = body[12];
            if (depth !== 8 || (colour !== 6 && colour !== 2) || interlace !== 0) throw fail('Only 8-bit RGB/RGBA non-interlaced PNG can be turned into text');
            channels = colour === 6 ? 4 : 3;
        } else if (type === 'IDAT') data.push(body);
        else if (type === 'IEND') break;
        at += 12 + length;
    }
    if (!width || !height || !data.length) throw fail('PNG has no image data');
    const raw = zlib.inflateSync(Buffer.concat(data));
    const stride = width * channels;
    if (raw.length < (stride + 1) * height) throw fail('PNG image data is truncated');
    const pixels = Buffer.alloc(width * height * 4);
    let previous = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
        for (let x = 0; x < stride; x++) {
            const left = x >= channels ? line[x - channels] : 0, up = previous[x], corner = x >= channels ? previous[x - channels] : 0;
            let add = 0;
            if (filter === 1) add = left;
            else if (filter === 2) add = up;
            else if (filter === 3) add = (left + up) >> 1;
            else if (filter === 4) {
                const estimate = left + up - corner;
                const dl = Math.abs(estimate - left), du = Math.abs(estimate - up), dc = Math.abs(estimate - corner);
                add = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
            } else if (filter !== 0) throw fail('PNG uses an unknown filter');
            line[x] = (line[x] + add) & 255;
        }
        for (let x = 0; x < width; x++) {
            const from = x * channels, to = (y * width + x) * 4;
            pixels[to] = line[from]; pixels[to + 1] = line[from + 1]; pixels[to + 2] = line[from + 2];
            pixels[to + 3] = channels === 4 ? line[from + 3] : 255;
        }
        previous = line;
    }
    return {width, height, pixels};
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const hex = value => Math.round(value).toString(16).padStart(2, '0');

/**
 * @param {Buffer} bytes PNG bytes
 * @param {{cols?: number}} [options] grid width in characters (20..160, default 80); a character is about twice as tall as wide
 * @returns {{text: string, cols: number, rows: number, width: number, height: number, legend: object[]}}
 */
export const pngToText = (bytes, options = {}) => {
    const {width, height, pixels} = decodePng(bytes);
    const cols = Math.min(160, Math.max(20, Math.round(options.cols ?? 80)));
    const rows = Math.max(4, Math.round(cols * height / width / 2));
    // each cell takes the colour most of its pixels have (averaging would invent colours along every edge);
    // colours are bucketed to 3 bits per channel so anti-aliasing does not produce hundreds of letters
    const cells = new Array(cols * rows);
    const buckets = new Map();
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
            const x0 = Math.floor(col * width / cols), x1 = Math.max(x0 + 1, Math.floor((col + 1) * width / cols));
            const y0 = Math.floor(row * height / rows), y1 = Math.max(y0 + 1, Math.floor((row + 1) * height / rows));
            const votes = new Map();
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
                const at = (y * width + x) * 4, alpha = pixels[at + 3] / 255;
                // capture is over a white page: blend transparency onto white
                const r = pixels[at] * alpha + 255 * (1 - alpha), g = pixels[at + 1] * alpha + 255 * (1 - alpha), b = pixels[at + 2] * alpha + 255 * (1 - alpha);
                const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
                const vote = votes.get(key) ?? {count: 0, r: 0, g: 0, b: 0};
                vote.count++; vote.r += r; vote.g += g; vote.b += b;
                votes.set(key, vote);
            }
            let best = -1, bestVote = null;
            for (const [key, vote] of votes) if (!bestVote || vote.count > bestVote.count) { best = key; bestVote = vote; }
            cells[row * cols + col] = best;
            const bucket = buckets.get(best) ?? {key: best, cells: 0, r: 0, g: 0, b: 0, pixels: 0, left: cols, right: -1, top: rows, bottom: -1};
            bucket.cells++; bucket.r += bestVote.r; bucket.g += bestVote.g; bucket.b += bestVote.b; bucket.pixels += bestVote.count;
            bucket.left = Math.min(bucket.left, col); bucket.right = Math.max(bucket.right, col);
            bucket.top = Math.min(bucket.top, row); bucket.bottom = Math.max(bucket.bottom, row);
            buckets.set(best, bucket);
        }
    }
    const ranked = [...buckets.values()].sort((a, b) => b.cells - a.cells);
    const symbols = new Map(ranked.map((bucket, index) => [bucket.key, index === 0 ? '.' : LETTERS[index - 1] ?? '?']));
    const lines = [];
    for (let row = 0; row < rows; row++) {
        let line = '';
        for (let col = 0; col < cols; col++) line += symbols.get(cells[row * cols + col]);
        lines.push(line);
    }
    // where each colour sits, in stage-style coordinates of the picture: origin at the centre, x right, y up, in image pixels
    const unitX = width / cols, unitY = height / rows;
    const legend = ranked.map((bucket, index) => ({
        symbol: symbols.get(bucket.key), background: index === 0,
        colour: `#${hex(bucket.r / bucket.pixels)}${hex(bucket.g / bucket.pixels)}${hex(bucket.b / bucket.pixels)}`,
        share: Math.round(bucket.cells / (cols * rows) * 1000) / 10,
        x: [Math.round(bucket.left * unitX - width / 2), Math.round((bucket.right + 1) * unitX - width / 2)],
        y: [Math.round(height / 2 - (bucket.bottom + 1) * unitY), Math.round(height / 2 - bucket.top * unitY)]
    }));
    return {text: lines.join('\n'), cols, rows, width, height, legend};
};

/** The grid and its legend as one printable block. */
export const describePicture = picture => [
    `Picture ${picture.width}x${picture.height} px as ${picture.cols}x${picture.rows} characters (each character about ${Math.round(picture.width / picture.cols)}x${Math.round(picture.height / picture.rows)} px).`,
    'Top-left of the grid is the top-left of the picture. "." is the most common colour (usually the background).',
    picture.text,
    'Legend: symbol colour share-of-picture   extent x[left..right] y[bottom..top], origin at the picture centre, x right, y up, in px',
    ...picture.legend.slice(0, 30).map(item =>
        `  ${item.symbol} ${item.colour} ${String(item.share).padStart(5)}%   x[${item.x[0]}..${item.x[1]}] y[${item.y[0]}..${item.y[1]}]${item.background ? '   (background)' : ''}`),
    ...(picture.legend.length > 30 ? [`  ... ${picture.legend.length - 30} more colours with a tiny share`] : [])
].join('\n');
