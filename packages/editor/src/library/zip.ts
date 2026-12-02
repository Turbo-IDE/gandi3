/**
 * 一个只会「写」的 zip 打包器。
 *
 * 为什么不引一个压缩库：这套编辑器除 React 外不加新依赖（声音编辑器的分轨导出也
 * 是为这条规矩才选的逐个下载）。而**写**一个 zip 只是两种记录头加一张 CRC 表 ——
 * 难的是读，读要认各家写出来的各种花样。
 *
 * 压缩交给浏览器自己的 `CompressionStream('deflate-raw')`，那正是 zip 的 8 号方法；
 * 没有它、或者压完没变小（PNG / MP3 里面本来就是压过的），就按 0 号方法原样存 ——
 * 两种方法每个解压程序都认。
 *
 * 不写 ZIP64，也不写数据描述符：单个文件、整包都限在 4GB 以内，条目数限在 65535 ——
 * 素材库里是几十 KB 到几 MB 的东西，真撞上这些上限的那天，问题也不在这一层。
 */

export interface ZipFile {
    /** zip 里的路径，`/` 分隔；中间的目录不必单独列出来。 */
    path: string;
    bytes: Uint8Array;
}

/* ---- CRC-32 ---------------------------------------------------------------- */

let table: Uint32Array | null = null;

/** zip 用的那张表（多项式 0xEDB88320）。头一次要用时才算。 */
const crcTable = (): Uint32Array => {
    if (table) {
        return table;
    }
    const made = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let bit = 0; bit < 8; bit++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        made[i] = c >>> 0;
    }
    table = made;
    return made;
};

const crc32 = (bytes: Uint8Array): number => {
    const t = crcTable();
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
};

/* ---- 记录头 ---------------------------------------------------------------- */

/**
 * zip 的时间字段还是 1980 年那一套：日期和时间各挤在 16 位里，秒只有 2 秒精度。
 * 1980 年以前的时间表示不了，那就按下限写 —— 系统时钟不对不该让整包打不开。
 */
const dosStamp = (at: Date): {time: number; date: number} => {
    const year = Math.max(0, at.getFullYear() - 1980);
    return {
        time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1),
        date: (year << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
    };
};

interface Stored {
    method: number;
    crc: number;
    csize: number;
    usize: number;
    offset: number;
    time: number;
    date: number;
}

/*
 * 名字一律按 UTF-8 写，并且打上标志位 11（0x0800）说「我是 UTF-8」。
 * 不打这一位的话，中文名字在 Windows 的资源管理器里会按本地代码页解，解出来是乱码。
 */
const UTF8_NAME = 0x0800;

const localHeader = (name: Uint8Array, r: Stored): Uint8Array => {
    const out = new Uint8Array(30 + name.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, UTF8_NAME, true);
    v.setUint16(8, r.method, true);
    v.setUint16(10, r.time, true);
    v.setUint16(12, r.date, true);
    v.setUint32(14, r.crc, true);
    v.setUint32(18, r.csize, true);
    v.setUint32(22, r.usize, true);
    v.setUint16(26, name.length, true);
    out.set(name, 30);
    return out;
};

const centralHeader = (name: Uint8Array, r: Stored): Uint8Array => {
    const out = new Uint8Array(46 + name.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, 0x02014b50, true);
    // 「谁写的」按 MS-DOS / 通用写，外部属性也就跟着是 0：解压出来的东西按解压程序
    // 自己的默认权限落地，这正是要的 —— 编辑器里的素材没有 Unix 权限位可言。
    v.setUint16(4, 20, true);
    v.setUint16(6, 20, true);
    v.setUint16(8, UTF8_NAME, true);
    v.setUint16(10, r.method, true);
    v.setUint16(12, r.time, true);
    v.setUint16(14, r.date, true);
    v.setUint32(16, r.crc, true);
    v.setUint32(20, r.csize, true);
    v.setUint32(24, r.usize, true);
    v.setUint16(28, name.length, true);
    v.setUint32(42, r.offset, true);
    out.set(name, 46);
    return out;
};

const endRecord = (count: number, size: number, offset: number): Uint8Array => {
    const out = new Uint8Array(22);
    const v = new DataView(out.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, count, true);
    v.setUint16(10, count, true);
    v.setUint32(12, size, true);
    v.setUint32(16, offset, true);
    return out;
};

/* ---- 压缩 ------------------------------------------------------------------ */

/** 这些格式里面已经是压过的了，再 deflate 一遍只是白花时间。 */
const ALREADY_PACKED = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'mp3', 'ogg', 'zip', 'woff', 'woff2']);

const extensionOf = (path: string): string => {
    const at = path.lastIndexOf('.');
    return at === -1 ? '' : path.slice(at + 1).toLowerCase();
};

/**
 * deflate 一段字节。
 *
 * 用 Blob 的流推过去，读那一端交给 `Response` —— 手写读写两端要小心背压死锁，
 * 而这样写没有那回事。
 */
const deflateRaw = async (bytes: Uint8Array): Promise<Uint8Array> => {
    const packed = new Blob([bytes as BlobPart]).stream()
        .pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(packed).arrayBuffer());
};

/** 一份要写进去的字节：压得动就压，压不动就原样。 */
const bodyOf = async (file: ZipFile): Promise<{method: number; bytes: Uint8Array}> => {
    const store = {method: 0, bytes: file.bytes};
    if (
        file.bytes.length < 256 ||
        ALREADY_PACKED.has(extensionOf(file.path)) ||
        typeof CompressionStream !== 'function'
    ) {
        return store;
    }
    try {
        const packed = await deflateRaw(file.bytes);
        // 压完反而更大的（已经压过的、或者随机字节）按原样存。
        return packed.length < file.bytes.length ? {method: 8, bytes: packed} : store;
    } catch {
        // 压不了不算错，原样存就是了。
        return store;
    }
};

/* ---- 打包 ------------------------------------------------------------------ */

/**
 * 打一个 zip。
 *
 * 路径重名的由调用方负责错开 —— 这一层照单全收，两条同名记录写进去也是合法的 zip，
 * 只是解压出来会互相覆盖。
 *
 * @param files 要装进去的文件。
 * @param at 记在每条记录上的时间，缺省是现在。
 * @return 一个 `application/zip` 的 Blob。
 */
export const makeZip = async (files: ZipFile[], at: Date = new Date()): Promise<Blob> => {
    const encoder = new TextEncoder();
    const stamp = dosStamp(at);
    const parts: BlobPart[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const file of files) {
        const name = encoder.encode(file.path);
        const body = await bodyOf(file);
        const record: Stored = {
            method: body.method,
            crc: crc32(file.bytes),
            csize: body.bytes.length,
            usize: file.bytes.length,
            offset,
            time: stamp.time,
            date: stamp.date
        };
        const head = localHeader(name, record);
        parts.push(head as BlobPart, body.bytes as BlobPart);
        central.push(centralHeader(name, record));
        offset += head.length + body.bytes.length;
    }
    let size = 0;
    for (const one of central) {
        parts.push(one as BlobPart);
        size += one.length;
    }
    parts.push(endRecord(files.length, size, offset) as BlobPart);
    return new Blob(parts, {type: 'application/zip'});
};
