/**
 * 画布（paint2）和乐谱（sound2）在协作文档里的形状：都是"带 id 的树"，拍平成
 * `id → 记录`，每条记录带父节点和同级次序（design §3.2）。
 *
 * 两个人改同一张造型的不同图形、同一首曲子的不同音符，写的是不同的键，互不覆盖；
 * 改同一个图形的同一个属性，按实体最后写入为准（REQ-PNT-2）。
 *
 * 这里全是纯函数：编辑器的不可变文档 ⇄ 扁平表。和 VM、Yjs 都没有关系，方便无头测。
 */
import {between, reorder} from './order';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface FlatRecord {
    /** 父节点 id；顶层为空串 */
    p: string;
    /** 同级次序 */
    fi: string;
    /** 节点本身（不含子节点） */
    v: Any;
}

export type Flat = Record<string, FlatRecord>;

/* ---- paint2 ------------------------------------------------------------ */

/**
 * 位图节点的 `image` 是 canvas / ImageBitmap，进不了 JSON：换成 dataURI 存，读回来时
 * 由调用方（编辑器那边）解码。没动过的位图带着 `source.dataURI`，直接用它。
 */
export interface PaintCodec {
    encodeImage: (node: Any) => string | null;
}

export const flattenPaint = (doc: Any, codec: PaintCodec, prevFis: Record<string, string> = {}): {flat: Flat; meta: Any} => {
    const flat: Flat = {};
    const walk = (nodes: Any[], parent: string): void => {
        const ids = nodes.map(n => n.id);
        const cur: Record<string, string | undefined> = {};
        for (const id of ids) {
            cur[id] = prevFis[id];
        }
        const changes = reorder(ids, cur);
        for (const n of nodes) {
            const {children, image, ...rest} = n;
            const v: Any = {...rest};
            if (n.kind === 'raster') {
                v.image = null;
                v.dataURI = n.source?.dataURI ?? codec.encodeImage(n);
                delete v.source;
            }
            flat[n.id] = {p: parent, fi: changes[n.id] ?? cur[n.id]!, v};
            if (Array.isArray(children)) {
                walk(children, n.id);
            }
        }
    };
    walk(doc.children ?? [], '');
    const meta: Any = {rotationCentre: doc.rotationCentre};
    if (doc.bitmapResolution !== undefined) {
        meta.bitmapResolution = doc.bitmapResolution;
    }
    return {flat, meta};
};

const byOrder = (flat: Flat) => (a: string, b: string): number => {
    const fa = flat[a].fi;
    const fb = flat[b].fi;
    if (fa !== fb) {
        return fa < fb ? -1 : 1;
    }
    return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * 扁平表 → 树。父节点不在或成环的挂到顶层（确定性，各端一样）。
 * `make(v, children)` 由调用方造节点（位图要解码图片）。
 */
export const unflatten = <T>(flat: Flat, make: (id: string, v: Any, children: T[] | null) => T,
    hasChildren: (v: Any) => boolean): T[] => {
    const kids = new Map<string, string[]>();
    const parentOf = (id: string): string => {
        const p = flat[id].p;
        if (!p || !flat[p]) {
            return '';
        }
        // 环：往上走回到自己
        let cur = p;
        const seen = new Set([id]);
        while (cur) {
            if (seen.has(cur)) {
                return '';
            }
            seen.add(cur);
            const next = flat[cur]?.p;
            cur = next && flat[next] ? next : '';
        }
        return p;
    };
    for (const id of Object.keys(flat)) {
        const p = hasChildren(flat[parentOf(id)]?.v ?? {kind: 'group'}) ? parentOf(id) : '';
        const list = kids.get(p) ?? [];
        list.push(id);
        kids.set(p, list);
    }
    const order = byOrder(flat);
    const build = (parent: string): T[] =>
        (kids.get(parent) ?? []).sort(order).map(id =>
            make(id, flat[id].v, hasChildren(flat[id].v) ? build(id) : null));
    return build('');
};

export const fisOf = (flat: Flat | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const id in flat ?? {}) {
        out[id] = flat![id].fi;
    }
    return out;
};

/* ---- sound2 乐谱 -------------------------------------------------------- */

/**
 * 乐谱拍平成四层：曲子本身（速度、拍号、调……）、轨道、片段、音符。
 * 轨道 / 片段 / 音符各自带父 id 和次序；音符的次序其实无所谓（按 start 排），
 * 但照样给，好让派生结果和本地完全一样。
 */
export const flattenScore = (score: Any, prevFis: Record<string, string> = {}): {meta: Any; flat: Flat} => {
    const flat: Flat = {};
    const {tracks, ...meta} = score;
    const put = (items: Any[], parent: string, kind: string, strip: string): void => {
        const ids = items.map(x => x.id);
        const cur: Record<string, string | undefined> = {};
        for (const id of ids) {
            cur[id] = prevFis[id];
        }
        const changes = reorder(ids, cur);
        for (const item of items) {
            const v: Any = {...item, _k: kind};
            delete v[strip];
            flat[item.id] = {p: parent, fi: changes[item.id] ?? cur[item.id]!, v};
        }
    };
    put(tracks ?? [], '', 'track', 'regions');
    for (const t of tracks ?? []) {
        put(t.regions ?? [], t.id, 'region', 'notes');
        for (const r of t.regions ?? []) {
            put(r.notes ?? [], r.id, 'note', '');
        }
    }
    return {meta, flat};
};

export const unflattenScore = (meta: Any, flat: Flat): Any => {
    const tracks = unflatten<Any>(flat, (_id, v, children) => {
        const {_k, ...rest} = v;
        if (_k === 'track') {
            return {...rest, regions: children ?? []};
        }
        if (_k === 'region') {
            return {...rest, notes: children ?? []};
        }
        return rest;
    }, v => v?._k === 'track' || v?._k === 'region');
    // 顶层只该有轨道；片段 / 音符的父节点没了就丢掉（它们离开轨道没有意义）
    return {...meta, tracks: tracks.filter(t => Array.isArray(t.regions))};
};

/* ---- 三方写 ------------------------------------------------------------ */

const json = (v: unknown): string => JSON.stringify(v, (_k, x) =>
    (x && typeof x === 'object' && !Array.isArray(x)
        ? Object.keys(x).sort().reduce((o: Any, k) => {
            o[k] = x[k];
            return o;
        }, {})
        : x));

export const same = (a: unknown, b: unknown): boolean => json(a) === json(b);

/**
 * 本地这一版（now）和上次对齐时（base）比，把本地改过的写进文档（set / del）。
 * 次序只在本地真的挪过时才换键。
 */
export const diffFlat = (now: Flat, base: Flat | undefined,
    set: (id: string, rec: FlatRecord) => void, del: (id: string) => void): number => {
    let n = 0;
    const b = base ?? {};
    for (const id in b) {
        if (!(id in now)) {
            del(id);
            n++;
        }
    }
    for (const id in now) {
        if (!(id in b) || !same(now[id], b[id])) {
            set(id, now[id]);
            n++;
        }
    }
    return n;
};

export {between};
