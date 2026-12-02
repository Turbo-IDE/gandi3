/**
 * WOFF → 原来的 TTF / OTF。
 *
 * 用到它的有两处，而且都**不是**为了给浏览器用 —— 浏览器自己认 WOFF：
 *
 *  - 「文字转路径」要用 opentype.js 解析字形轮廓；
 *  - 造型往外写的时候要把用到的字形打成子集嵌进 SVG（见 io/fontEmbed）。
 *
 * opentype.js 只认 sfnt（TTF / OTF），WOFF 一律解析失败。而我们打包的和从 CDN 取
 * 的字体**全是 WOFF**，所以这两件事对内置字体一直是不成立的。
 *
 * WOFF1 本身很简单：一个头、一张表目录，每张表要么原样要么 zlib 压过。解压用浏览器
 * 自带的 `DecompressionStream`，不额外拉一个库进来。WOFF2 是另一回事（Brotli 加字形
 * 变换），这里不管 —— 认不出来就原样退回去，调用方拿它去 parse 会失败，跟以前一样。
 */

const WOFF = 0x774f4646;
const pad4 = (n: number): number => (n + 3) & ~3;

/** 这段字节是 WOFF1 吗。 */
export const isWoff = (buf: ArrayBuffer): boolean =>
    buf.byteLength > 44 && new DataView(buf).getUint32(0) === WOFF;

const inflate = async (data: Uint8Array): Promise<Uint8Array> => {
    const copy = new Uint8Array(data.length);
    copy.set(data);
    const stream = new Blob([copy.buffer]).stream()
        .pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
};

/**
 * 解开一份 WOFF。
 * @param buf 字体字节。
 * @return 解出来的 sfnt；不是 WOFF1 或者解不开就原样退回。
 */
export const unwoff = async (buf: ArrayBuffer): Promise<ArrayBuffer> => {
    if (!isWoff(buf) || typeof DecompressionStream !== 'function') {
        return buf;
    }
    try {
        const head = new DataView(buf);
        const flavor = head.getUint32(4);
        const count = head.getUint16(12);
        const dir: Array<{tag: number; offset: number; comp: number; orig: number; sum: number}> = [];
        for (let i = 0, at = 44; i < count; i++, at += 20) {
            dir.push({
                tag: head.getUint32(at),
                offset: head.getUint32(at + 4),
                comp: head.getUint32(at + 8),
                orig: head.getUint32(at + 12),
                sum: head.getUint32(at + 16)
            });
        }
        // 表目录按 tag 排序是 sfnt 的规矩，WOFF 里不一定还是这个顺序。
        dir.sort((a, b) => a.tag - b.tag);
        const src = new Uint8Array(buf);
        const tables = await Promise.all(dir.map(one => {
            const raw = src.subarray(one.offset, one.offset + one.comp);
            return one.comp < one.orig ? inflate(raw) : Promise.resolve(raw.slice());
        }));

        let size = 12 + (count * 16);
        for (const table of tables) {
            size += pad4(table.length);
        }
        const out = new Uint8Array(size);
        const view = new DataView(out.buffer);
        view.setUint32(0, flavor);
        view.setUint16(4, count);
        /* 这三个数是给二分查找用的，写错了不影响解析，但照规矩来。 */
        const pow = 2 ** Math.floor(Math.log2(Math.max(1, count)));
        view.setUint16(6, pow * 16);
        view.setUint16(8, Math.log2(pow));
        view.setUint16(10, (count * 16) - (pow * 16));
        let entry = 12;
        let body = 12 + (count * 16);
        for (let i = 0; i < count; i++) {
            view.setUint32(entry, dir[i].tag);
            view.setUint32(entry + 4, dir[i].sum);
            view.setUint32(entry + 8, body);
            view.setUint32(entry + 12, dir[i].orig);
            entry += 16;
            out.set(tables[i], body);
            body += pad4(tables[i].length);
        }
        return out.buffer;
    } catch {
        return buf;
    }
};
