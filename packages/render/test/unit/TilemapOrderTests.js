/* eslint-disable max-len */
// 地图层按前后画（TilemapRenderer._buildChunk / _drawOrdered）。随机地图核对按前后画的次序：任意两块画出来重叠的瓦片，(行, 列) 大的必须后画；每块正好画一次。
// 也核对按行遮挡把一层切成几段画时，几段连起来同样成立。
const tap = require('tap');
const path = '../../src/tilemap/';
const TilemapRenderer = require(`${path}TilemapRenderer.js`);
const {CHUNK_SIZE, SLOT_SHIFT} = require(`${path}TilemapSkin.js`);

const buffers = new Map();
let bound = null;
const gl = {
    ARRAY_BUFFER: 1,
    STATIC_DRAW: 2,
    createBuffer: () => ({}),
    bindBuffer: (t, b) => {
        bound = b;
    },
    bufferData: (t, data) => {
        buffers.set(bound, new Uint8Array(data).slice());
    },
    bufferSubData: (t, o, data) => {
        buffers.get(bound).set(new Uint8Array(data), o);
    }
};
const renderer = new TilemapRenderer({gl});

let seed = 12345;
const rand = n => {
    // mulberry32
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) % n);
};

const runCase = (label, opts) => {
    const {chunksW, chunksH, tiles: tileCount, maxSpan, slots, region, iso} = opts;
    const TW = 64; const TH = 32;
    const W = chunksW * CHUNK_SIZE;
    const H = chunksH * CHUNK_SIZE;
    const grid = new Map(); // "c,r" -> tile
    const tiles = [];
    for (let k = 0; k < tileCount; k++) {
        const c = region ? region[0] + rand(region[2]) : rand(W);
        const r = region ? region[1] + rand(region[3]) : rand(H);
        if (grid.has(`${c},${r}`)) continue;
        const tile = {c, r, w: 1 + rand(maxSpan), h: 1 + rand(maxSpan), tall: rand(4) * TH, slot: rand(slots), index: tiles.length + 1};
        grid.set(`${c},${r}`, tile);
        tiles.push(tile);
    }
    const maxReach = iso ? 3 * TH : (maxSpan - 1) * 32;
    const source = {
        iso: Boolean(iso),
        atlases: Array.from({length: slots}, () => ({tileWidth: 32, tileHeight: 32, overhang: maxReach, hasAnimation: false}))
    };
    const chunks = [];
    for (let cy = 0; cy < chunksH; cy++) {
        for (let cx = 0; cx < chunksW; cx++) {
            const ids = new Uint32Array(CHUNK_SIZE * CHUNK_SIZE);
            let n = 0;
            for (const t of tiles) {
                if (Math.floor(t.c / CHUNK_SIZE) === cx && Math.floor(t.r / CHUNK_SIZE) === cy) {
                    ids[((t.r % CHUNK_SIZE) << 5) | (t.c % CHUNK_SIZE)] = ((t.slot << SLOT_SHIFT) | t.index) >>> 0;
                    n++;
                }
            }
            chunks.push({cx, cy, chunk: {ids, n, version: 1}});
        }
    }
    const byIndex = new Map(tiles.map(t => [t.index, t]));
    const items = [];
    const gridArr = new Array(chunksW * chunksH).fill(null);
    for (const {cx, cy, chunk} of chunks) {
        if (chunk.n === 0) continue;
        const entry = renderer._buildChunk(chunk, null, source, true);
        const item = {entry, cx, cy, base: iso ? (cx + cy) * CHUNK_SIZE : cy * CHUNK_SIZE};
        items.push(item);
        gridArr[(cy * chunksW) + cx] = item;
    }
    const check = windows => {
        const drawn = [];
        for (const [from, to] of windows) {
            renderer._drawOrdered(items, gridArr, chunksW, 0, 0, iso ? (CHUNK_SIZE * 2) - 1 : CHUNK_SIZE, from, to, (item, slot, first, count) => {
                const bytes = buffers.get(item.entry.buffer);
                const view = new DataView(bytes.buffer);
                for (let i = first; i < first + count; i++) {
                    const o = i * 8;
                    const t = byIndex.get(view.getUint32(o + 4, true) & 0xffff);
                    if (!t || t.slot !== slot || t.c !== bytes[o] + (item.cx * 32) || t.r !== bytes[o + 1] + (item.cy * 32)) {
                        throw new Error(`${label}: instance mismatch`);
                    }
                    drawn.push(t);
                }
            }, iso ? {iso: true, staggered: false, reach: maxReach, tileWidth: TW, tileHeight: TH, pitch: TH} :
                {iso: false, staggered: false, reach: maxReach, tileWidth: 32, tileHeight: 32, pitch: 32});
        }
        if (drawn.length !== tiles.length || new Set(drawn).size !== tiles.length) {
            return `drew ${drawn.length} (${new Set(drawn).size} distinct) of ${tiles.length}`;
        }
        const pos = new Map(drawn.map((t, i) => [t, i]));
        let bad = 0;
        let example = '';
        for (let i = 0; i < tiles.length; i++) {
            for (let j = i + 1; j < tiles.length; j++) {
                const a = tiles[i];
                const b = tiles[j];
                let overlap;
                let front;
                if (iso) {
                    // 画面上的矩形：宽一格，底边在菱形底，往上高出 tall
                    const box = t => {
                        const x = (t.c - t.r) * TW / 2;
                        const y = (t.c + t.r) * TH / 2;
                        return [x - (TW / 2), y - t.tall, x + (TW / 2), y + TH];
                    };
                    const p = box(a);
                    const q = box(b);
                    overlap = p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];
                    front = ((a.c + a.r) - (b.c + b.r) || a.c - b.c) > 0 ? a : b;
                } else {
                    overlap = a.c < b.c + b.w && b.c < a.c + a.w && a.r < b.r + b.h && b.r < a.r + a.h;
                    front = (a.r - b.r || a.c - b.c) > 0 ? a : b;
                }
                if (!overlap) continue;
                const back = front === a ? b : a;
                if (pos.get(front) < pos.get(back)) {
                    bad++;
                    if (!example) example = `(${back.c},${back.r} s${back.slot}) drawn after (${front.c},${front.r} s${front.slot})`;
                }
            }
        }
        return bad ? `${bad} wrong pairs, e.g. ${example}` : null;
    };
    const cut1 = 10 + rand(H - 20);
    const cut2 = cut1 + rand(H - cut1);
    const results = {
        whole: check([[-Infinity, Infinity]]),
        sliced: check([[-Infinity, cut1], [cut1, cut2], [cut2, Infinity]])
    };
    tap.equal(results.whole, null, `${label}: whole layer`);
    tap.equal(results.sliced, null, `${label}: sliced by rows`);
};

for (let k = 0; k < 30; k++) {
    runCase(`dense ${k}`, {chunksW: 3, chunksH: 3, tiles: 900, maxSpan: 3 + rand(3), slots: 1 + rand(4)});
}
for (let k = 0; k < 20; k++) {
    // 只在中间那块的中间摆：中间块该整块画（free），别的空着
    runCase(`center ${k}`, {chunksW: 3, chunksH: 3, tiles: 200, maxSpan: 3, slots: 3, region: [40, 40, 14, 14]});
}
for (let k = 0; k < 20; k++) {
    // 贴着块的边摆
    runCase(`edges ${k}`, {chunksW: 4, chunksH: 2, tiles: 400, maxSpan: 4, slots: 3, region: [28, 26, 44, 12]});
}
for (let k = 0; k < 20; k++) {
    runCase(`iso ${k}`, {chunksW: 3, chunksH: 3, tiles: 700, maxSpan: 1, slots: 1 + rand(3), iso: true});
}
for (let k = 0; k < 10; k++) {
    runCase(`iso edges ${k}`, {chunksW: 3, chunksH: 3, tiles: 300, maxSpan: 1, slots: 3, iso: true, region: [26, 26, 44, 44]});
}
