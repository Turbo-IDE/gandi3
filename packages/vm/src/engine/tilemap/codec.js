/*
 * 瓦片层的格子 ↔ 存进作品的那一串字符。
 *
 * 一层编成一段二进制再转 base64，写在 project.json 里角色的 `gandi.tilemap` 下面。跟着角色的
 * JSON 走，所以多场景的快照、导出 .sprite3、还原点、复制角色都不用另外照顾它。
 *
 * 格式（小端）：
 *   'T' 'M' 版本(1)
 *   块数 u32
 *   每块：块列 i16、块行 i16、段数 u16，然后每段 [长度 u16, 值 u32]
 * 块内按行存，连着的同一个值算一段。瓦片地图里大片相同的格子很常见，这样比原样存小得多，
 * 一整块同一种瓦片只要 12 个字节。
 */
const Base64Util = require('../../util/base64-util');
const {CHUNK_CELLS, chunkKey} = require('./tile-layer');

const VERSION = 1;

/**
 * @param {TileLayer} layer 要存的层。
 * @returns {string} base64；一个格子都没有时是空串。
 */
const encodeLayer = layer => {
    const chunks = [];
    let bytes = 7;
    for (const chunk of layer.chunks.values()) {
        if (chunk.n === 0) continue;
        const ids = chunk.ids;
        let runs = 1;
        for (let i = 1; i < CHUNK_CELLS; i++) {
            if (ids[i] !== ids[i - 1]) runs++;
        }
        chunks.push({chunk, runs});
        bytes += 6 + (runs * 6);
    }
    if (chunks.length === 0) return '';
    // 按块坐标排：同一张地图每次存出来的字节一样，协作和版本对比才看得出「没变」
    chunks.sort((a, b) => (a.chunk.cy - b.chunk.cy) || (a.chunk.cx - b.chunk.cx));
    const out = new Uint8Array(bytes);
    const view = new DataView(out.buffer);
    out[0] = 0x54;
    out[1] = 0x4D;
    out[2] = VERSION;
    view.setUint32(3, chunks.length, true);
    let at = 7;
    for (const {chunk, runs} of chunks) {
        view.setInt16(at, chunk.cx, true);
        view.setInt16(at + 2, chunk.cy, true);
        view.setUint16(at + 4, runs, true);
        at += 6;
        const ids = chunk.ids;
        let start = 0;
        for (let i = 1; i <= CHUNK_CELLS; i++) {
            if (i === CHUNK_CELLS || ids[i] !== ids[start]) {
                view.setUint16(at, i - start, true);
                view.setUint32(at + 2, ids[start], true);
                at += 6;
                start = i;
            }
        }
    }
    return Base64Util.uint8ArrayToBase64(out);
};

/**
 * 把一串字符读回层里（层原来的格子清掉）。坏数据读到哪儿算哪儿，不抛错 —— 一层读坏了
 * 不该让整个作品打不开。
 * @param {TileLayer} layer 读进哪一层。
 * @param {string} text encodeLayer 存出来的那串。
 * @returns {boolean} 是不是完整读完了。
 */
const decodeLayer = (layer, text) => {
    layer.clear();
    if (typeof text !== 'string' || text.length === 0) return true;
    let data;
    try {
        data = Base64Util.base64ToUint8Array(text);
    } catch (e) {
        return false;
    }
    if (data.length < 7 || data[0] !== 0x54 || data[1] !== 0x4D || data[2] !== VERSION) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint32(3, true);
    let at = 7;
    let complete = true;
    let c0 = Infinity;
    let r0 = Infinity;
    let c1 = -Infinity;
    let r1 = -Infinity;
    for (let k = 0; k < count; k++) {
        if (at + 6 > data.length) {
            complete = false;
            break;
        }
        const cx = view.getInt16(at, true);
        const cy = view.getInt16(at + 2, true);
        const runs = view.getUint16(at + 4, true);
        at += 6;
        if (at + (runs * 6) > data.length) {
            complete = false;
            break;
        }
        const ids = new Uint32Array(CHUNK_CELLS);
        let i = 0;
        let n = 0;
        for (let run = 0; run < runs && i < CHUNK_CELLS; run++) {
            const length = Math.min(view.getUint16(at, true), CHUNK_CELLS - i);
            const value = view.getUint32(at + 2, true);
            at += 6;
            if (value !== 0) {
                ids.fill(value, i, i + length);
                n += length;
            }
            i += length;
        }
        if (n === 0) continue;
        layer.chunks.set(chunkKey(cx, cy), {cx, cy, ids, n, version: 0, owner: layer});
        layer.count += n;
        // 范围先按整块记，标成「要重算」，第一次有人问时再逐格收紧
        const baseC = cx * 32;
        const baseR = cy * 32;
        if (baseC < c0) c0 = baseC;
        if (baseC + 32 > c1) c1 = baseC + 32;
        if (baseR < r0) r0 = baseR;
        if (baseR + 32 > r1) r1 = baseR + 32;
    }
    if (layer.count > 0) {
        layer._bounds = {c0, r0, c1, r1};
        layer._boundsDirty = true;
        layer.boundsVersion++;
        layer.version++;
    }
    return complete;
};

module.exports = {encodeLayer, decodeLayer};
