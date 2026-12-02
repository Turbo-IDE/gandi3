/**
 * 字体文件的几张小表：只读「转为轮廓」挑字体要用的那几项。
 *
 * opentype.js 能整份解析，可挑字体时要对同一字族的好几份文件各看一眼（MiSans 一份
 * 六兆半、微软雅黑一份二十兆），整份解析一遍太贵。这里只按表目录跳到 name / OS/2 /
 * fvar 读几个字段。
 *
 * 另一件事是**字体集合（.ttc）**：本机的微软雅黑、宋体都是一个文件装好几个字体，
 * opentype.js 不认，`queryLocalFonts` 给的 blob 却是整个集合。`standalone` 把其中
 * 一个拎成能直接解析的单份。
 */

export interface FvarAxis {
    tag: string;
    min: number;
    def: number;
    max: number;
}

export interface FvarInstance {
    /** 子族名，比如 Bold、DemiLight。 */
    name: string;
    /** PostScript 名；老字体的 fvar 里没有这一栏。 */
    psName: string;
    coords: Record<string, number>;
}

export interface SfntInfo {
    /** 这份字体在文件里的起点：单份是 0，集合里是它那份表目录的位置。 */
    offset: number;
    psName: string;
    family: string;
    /** OS/2 的 usWeightClass；没有这张表算 400。 */
    weight: number;
    italic: boolean;
    axes: FvarAxis[];
    instances: FvarInstance[];
}

const tag = (view: DataView, at: number): string =>
    String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/** 是不是字体集合（ttcf）。 */
export const isCollection = (buf: ArrayBuffer): boolean =>
    buf.byteLength >= 12 && tag(new DataView(buf), 0) === 'ttcf';

/** 集合里每份字体的表目录位置；单份字体就是 [0]。 */
export const faceOffsets = (buf: ArrayBuffer): number[] => {
    const view = new DataView(buf);
    if (!isCollection(buf)) {
        return [0];
    }
    const count = view.getUint32(8);
    const out: number[] = [];
    for (let i = 0; i < count && 12 + (i * 4) + 4 <= buf.byteLength; i++) {
        out.push(view.getUint32(12 + (i * 4)));
    }
    return out;
};

const tables = (view: DataView, offset: number): Map<string, {at: number; length: number}> => {
    const out = new Map<string, {at: number; length: number}>();
    const count = view.getUint16(offset + 4);
    for (let i = 0; i < count; i++) {
        const rec = offset + 12 + (i * 16);
        out.set(tag(view, rec), {at: view.getUint32(rec + 8), length: view.getUint32(rec + 12)});
    }
    return out;
};

/** name 表：nameID → 字串（Windows 平台优先，英文优先）。 */
const names = (view: DataView, at: number): Map<number, string> => {
    const count = view.getUint16(at + 2);
    const strings = at + view.getUint16(at + 4);
    const best = new Map<number, {score: number; text: string}>();
    for (let i = 0; i < count; i++) {
        const rec = at + 6 + (i * 12);
        const platform = view.getUint16(rec);
        const language = view.getUint16(rec + 4);
        const id = view.getUint16(rec + 6);
        const length = view.getUint16(rec + 8);
        const start = strings + view.getUint16(rec + 10);
        let text = '';
        let score = 0;
        if (platform === 3 || platform === 0) {
            for (let k = 0; k + 1 < length; k += 2) {
                text += String.fromCharCode(view.getUint16(start + k));
            }
            score = platform === 3 && language === 0x409 ? 3 : 2;
        } else if (platform === 1) {
            for (let k = 0; k < length; k++) {
                text += String.fromCharCode(view.getUint8(start + k));
            }
            score = 1;
        } else {
            continue;
        }
        const had = best.get(id);
        if (!had || had.score < score) {
            best.set(id, {score, text});
        }
    }
    return new Map([...best].map(([id, v]) => [id, v.text]));
};

const fixed = (view: DataView, at: number): number => view.getInt32(at) / 65536;

/** 一张表：所在的视图和起点。 */
type Table = {view: DataView; at: number} | null;

const infoOf = (offset: number, get: (name: string) => Table): SfntInfo | null => {
    try {
        const nameTable = get('name');
        const nameMap = nameTable ? names(nameTable.view, nameTable.at) : new Map<number, string>();
        const os2 = get('OS/2');
        const weight = os2 ? os2.view.getUint16(os2.at + 4) : 400;
        // fsSelection 第 0 位 ITALIC、第 9 位 OBLIQUE。
        const italic = os2 ? (os2.view.getUint16(os2.at + 62) & 0x201) !== 0 : false;
        const axes: FvarAxis[] = [];
        const instances: FvarInstance[] = [];
        const fvar = get('fvar');
        if (fvar) {
            const {view, at} = fvar;
            const axesAt = at + view.getUint16(at + 4);
            const axisCount = view.getUint16(at + 8);
            const axisSize = view.getUint16(at + 10);
            const instanceCount = view.getUint16(at + 12);
            const instanceSize = view.getUint16(at + 14);
            for (let i = 0; i < axisCount; i++) {
                const rec = axesAt + (i * axisSize);
                axes.push({
                    tag: tag(view, rec), min: fixed(view, rec + 4), def: fixed(view, rec + 8), max: fixed(view, rec + 12)
                });
            }
            const instancesAt = axesAt + (axisCount * axisSize);
            for (let i = 0; i < instanceCount; i++) {
                const rec = instancesAt + (i * instanceSize);
                const coords: Record<string, number> = {};
                axes.forEach((axis, k) => {
                    coords[axis.tag] = fixed(view, rec + 4 + (k * 4));
                });
                const psId = instanceSize >= (axisCount * 4) + 6 ? view.getUint16(rec + 4 + (axisCount * 4)) : 0xffff;
                instances.push({
                    name: nameMap.get(view.getUint16(rec)) ?? '',
                    psName: psId !== 0xffff ? nameMap.get(psId) ?? '' : '',
                    coords
                });
            }
        }
        return {
            offset,
            psName: nameMap.get(6) ?? '',
            family: nameMap.get(16) ?? nameMap.get(1) ?? '',
            weight: weight > 0 && weight <= 1000 ? weight : 400,
            italic,
            axes,
            instances
        };
    } catch {
        return null;
    }
};

/**
 * 读一份字体（或集合里的一份）的名字、字重、斜体和可变轴。
 * @param buf 整个文件。
 * @param offset 这份字体的表目录位置（`faceOffsets` 给的）。
 * @return 读不了（不是 sfnt、表坏了）就是 null。
 */
export const sfntInfo = (buf: ArrayBuffer, offset = 0): SfntInfo | null => {
    try {
        const view = new DataView(buf);
        const dir = tables(view, offset);
        return infoOf(offset, name => {
            const hit = dir.get(name);
            return hit ? {view, at: hit.at} : null;
        });
    } catch {
        return null;
    }
};

/**
 * 同上，但从 Blob 按需切片读：本机字体一个字族常有好几份几十兆的文件，挑之前不必
 * 整份读进来。
 * @param blob 整个文件。
 * @return 每份字体（集合里有几份就几条）的信息；读不了的跳过。
 */
export const blobInfos = async (blob: Blob): Promise<SfntInfo[]> => {
    try {
        const head = await blob.slice(0, Math.min(blob.size, 65536)).arrayBuffer();
        const headView = new DataView(head);
        const out: SfntInfo[] = [];
        for (const offset of faceOffsets(head)) {
            const dir = tables(headView, offset);
            const got = new Map<string, Table>();
            for (const name of ['name', 'OS/2', 'fvar']) {
                const hit = dir.get(name);
                if (hit) {
                    // eslint-disable-next-line no-await-in-loop
                    const part = await blob.slice(hit.at, hit.at + hit.length).arrayBuffer();
                    got.set(name, {view: new DataView(part), at: 0});
                }
            }
            const info = infoOf(offset, name => got.get(name) ?? null);
            if (info) {
                out.push(info);
            }
        }
        return out;
    } catch {
        return [];
    }
};

/**
 * 读 cmap，回一个「这个码位有没有字形」的判断。
 *
 * 认浏览器回退到了哪个本机字体时要先问这一句：缺这个字的字体，浏览器也是回退过去
 * 画，像素和真正那个一模一样，只看像素分不出来；整份读进来解析一遍又太贵（本机几百
 * 个字族里大半都会撞上）。只认 Unicode 的 format 4 / 12 两种，别的当没有。
 * @param blob 整个文件。
 * @param offset 这份字体的表目录位置。
 * @return 判断函数；读不了就是 null。
 */
export const blobCmap = async (blob: Blob, offset: number): Promise<((code: number) => boolean) | null> => {
    try {
        const head = await blob.slice(offset, offset + 12 + (16 * 128)).arrayBuffer();
        const dir = tables(new DataView(head), 0);
        const hit = dir.get('cmap');
        if (!hit) {
            return null;
        }
        const view = new DataView(await blob.slice(hit.at, hit.at + hit.length).arrayBuffer());
        const count = view.getUint16(2);
        let best = -1;
        let bestScore = 0;
        for (let i = 0; i < count; i++) {
            const platform = view.getUint16(4 + (i * 8));
            const encoding = view.getUint16(6 + (i * 8));
            const sub = view.getUint32(8 + (i * 8));
            const format = view.getUint16(sub);
            const score = format === 12 && (platform === 3 || platform === 0) ? 3
                : format === 4 && ((platform === 3 && encoding === 1) || platform === 0) ? 2 : 0;
            if (score > bestScore) {
                bestScore = score;
                best = sub;
            }
        }
        if (best < 0) {
            return null;
        }
        if (view.getUint16(best) === 12) {
            const groups = view.getUint32(best + 12);
            return code => {
                let lo = 0;
                let hi = groups - 1;
                while (lo <= hi) {
                    const mid = (lo + hi) >> 1;
                    const at = best + 16 + (mid * 12);
                    if (code < view.getUint32(at)) {
                        hi = mid - 1;
                    } else if (code > view.getUint32(at + 4)) {
                        lo = mid + 1;
                    } else {
                        return view.getUint32(at + 8) + (code - view.getUint32(at)) !== 0;
                    }
                }
                return false;
            };
        }
        const segs = view.getUint16(best + 6) / 2;
        const ends = best + 14;
        const starts = ends + (segs * 2) + 2;
        const deltas = starts + (segs * 2);
        const ranges = deltas + (segs * 2);
        return code => {
            if (code > 0xffff) {
                return false;
            }
            for (let i = 0; i < segs; i++) {
                if (code > view.getUint16(ends + (i * 2))) {
                    continue;
                }
                const start = view.getUint16(starts + (i * 2));
                if (code < start) {
                    return false;
                }
                const delta = view.getInt16(deltas + (i * 2));
                const range = view.getUint16(ranges + (i * 2));
                if (range === 0) {
                    return ((code + delta) & 0xffff) !== 0;
                }
                const at = ranges + (i * 2) + range + ((code - start) * 2);
                const glyph = view.getUint16(at);
                return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
            }
            return false;
        };
    } catch {
        return null;
    }
};

/**
 * 集合里的一份 → 能单独解析的字节。
 *
 * 集合里各份字体的表都按**整个文件**的偏移记，所以不用搬表：抄一份文件，把这一份的
 * 表目录写到最前面就是一份合法的单字体。表目录只有十几行，而所有表目录之后才是表的
 * 数据，覆盖掉文件头不会碰到任何表。
 */
export const standalone = (buf: ArrayBuffer, offset: number): ArrayBuffer => {
    if (offset === 0 && !isCollection(buf)) {
        return buf;
    }
    const view = new DataView(buf);
    const length = 12 + (view.getUint16(offset + 4) * 16);
    const out = buf.slice(0);
    new Uint8Array(out).set(new Uint8Array(buf, offset, length), 0);
    return out;
};
