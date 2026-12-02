/**
 * 积木在文档里怎么存（文档格式 2）：一块积木拆成几条，各自合并。
 *
 *   `<id>`          积木本身：op、sh、m、c、hd、lk、cl
 *   `<id>\u0001at`   挂在哪：{p, s, o?}
 *   `<id>\u0001xy`   顶层坐标：{x, y}，不在顶层是 null
 *   `<id>\u0001f`    字段：{名字: [值, id?, 变量类型?]}，没有字段是 null
 *
 * 为什么拆：一块积木整条存的话，两个人同时改它的不同地方（一个挪、一个改数字、一个点 ➕），合并时
 * 后写的整条盖掉先写的 —— 离线编辑时尤其常见。拆开之后这几件事各写各的键，都留下。
 * 见 docs/collaboration/block-legality-design.md §3.1。
 *
 * 几条都放在原来那张 `blocks` 表里（键带后缀），不另开表：协作服务按表名判断权限，这样不用改服务。
 * 分隔用 \u0001：积木 id 的字符集里有 @ 等符号，但不会有控制字符。
 *
 * 格式 1（整条存）照样能读：哪一部分还没有单独的键，就从积木本身那条里取。每块积木第一次被新版
 * 改动时顺手拆开。
 */
import * as Y from 'yjs';
import {type BlockRecord, stableJson} from './blocks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const SEP = '\u0001';
const AT = `${SEP}at`;
const XY = `${SEP}xy`;
const F = `${SEP}f`;

/** 这个键是不是某块积木的一部分（而不是积木本身）。 */
export const isPartKey = (key: string): boolean => key.includes(SEP);

/** 积木本身那条里的键；格式 1 还会有 p、s、o、x、y、f。 */
const CORE_KEYS = ['op', 'sh', 'm', 'c', 'hd', 'lk', 'cl'] as const;
const LEGACY_KEYS = ['p', 's', 'o', 'x', 'y', 'f'] as const;

type At = {p: string | null; s: string | null; o?: string};

const atOf = (r: BlockRecord): At => {
    const at: At = {p: r.p ?? null, s: r.s ?? null};
    if (r.o !== undefined) {
        at.o = r.o;
    }
    return at;
};
const xyOf = (r: BlockRecord): {x: number; y: number} | null =>
    (r.x !== undefined && r.y !== undefined ? {x: r.x, y: r.y} : null);
const fOf = (r: BlockRecord): BlockRecord['f'] | null => (r.f && Object.keys(r.f).length ? r.f : null);
const coreOf = (r: Any): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const k of CORE_KEYS) {
        if (r[k] !== undefined) {
            out[k] = r[k];
        }
    }
    return out;
};

const same = (a: unknown, b: unknown): boolean => stableJson(a ?? null) === stableJson(b ?? null);

/** 把一块积木的几条拼回一条完整记录。 */
const assemble = (map: Y.Map<Any>, id: string, core: Any): BlockRecord => {
    const rec: Any = coreOf(core);
    const at: At = map.has(id + AT) ? map.get(id + AT) : {p: core.p ?? null, s: core.s ?? null, o: core.o};
    rec.p = at?.p ?? null;
    rec.s = at?.s ?? null;
    if (at?.o !== undefined) {
        rec.o = at.o;
    }
    const xy = map.has(id + XY) ? map.get(id + XY) : (core.x !== undefined ? {x: core.x, y: core.y} : null);
    if (xy) {
        rec.x = xy.x;
        rec.y = xy.y;
    }
    const f = map.has(id + F) ? map.get(id + F) : core.f;
    if (f && Object.keys(f).length) {
        rec.f = f;
    }
    return rec as BlockRecord;
};

/** 读出一个角色的全部积木（完整记录）。只有部分、没有积木本身的（积木被删了，别人同时在改它）不算。 */
export const readBlocks = (map: Y.Map<Any> | undefined): Record<string, BlockRecord> => {
    const out: Record<string, BlockRecord> = {};
    if (!map) {
        return out;
    }
    map.forEach((v, k) => {
        if (!isPartKey(k) && v && typeof v === 'object') {
            out[k] = assemble(map, k, v);
        }
    });
    return out;
};

/** 读一块积木（完整记录），没有就是 undefined。 */
export const readBlock = (map: Y.Map<Any> | undefined, id: string): BlockRecord | undefined => {
    const core = map?.get(id);
    return core && typeof core === 'object' ? assemble(map!, id, core) : undefined;
};

const put = (map: Y.Map<Any>, key: string, value: unknown): void => {
    if (!same(map.get(key), value) || !map.has(key)) {
        map.set(key, value);
    }
};

/** 删掉一块积木（连同它的几部分）。 */
export const removeBlock = (map: Y.Map<Any>, id: string): void => {
    for (const key of [id, id + AT, id + XY, id + F]) {
        if (map.has(key)) {
            map.delete(key);
        }
    }
};

/**
 * 写积木：`now` 是本地现在的样子，`base` 是上次和文档对齐时本地的样子（没有就整块写）。
 *
 * 只写本地改过的部分，没改过的沿用文档：别人刚改、本地还没
 * 落下的部分不被盖掉；派生挪到旁边的积木，只改它的数字时「挂在哪」不被写成挪出后的样子。
 * 亲手挪了顶层积木（坐标变了）时「挂在哪」也以本地为准。
 */
export const writeBlocks = (map: Y.Map<Any>, now: Record<string, BlockRecord>, base?: Record<string, BlockRecord>): void => {
    if (base) {
        for (const id in base) {
            if (!(id in now) && map.has(id)) {
                removeBlock(map, id);
            }
        }
    }
    for (const id in now) {
        const n = now[id];
        const b = base?.[id];
        if (b && same(n, b)) {
            continue;
        }
        const cur = map.get(id);
        const fresh = !b || !cur || typeof cur !== 'object';
        // 格式 1 的整条记录：先把它自己的几部分拆成单独的键，再按部分写
        if (!fresh && LEGACY_KEYS.some(k => cur[k] !== undefined)) {
            const legacy = assemble(map, id, cur);
            if (!map.has(id + AT)) {
                map.set(id + AT, atOf(legacy));
            }
            if (!map.has(id + XY)) {
                map.set(id + XY, xyOf(legacy));
            }
            if (!map.has(id + F)) {
                map.set(id + F, fOf(legacy));
            }
            map.set(id, coreOf(cur));
        }
        if (fresh) {
            put(map, id, coreOf(n));
            put(map, id + AT, atOf(n));
            put(map, id + XY, xyOf(n));
            put(map, id + F, fOf(n));
            continue;
        }
        const moved = !same(xyOf(n), xyOf(b!));
        if (moved || !same(atOf(n), atOf(b!))) {
            put(map, id + AT, atOf(n));
        }
        if (moved) {
            put(map, id + XY, xyOf(n));
        }
        if (!same(fOf(n), fOf(b!))) {
            // 字段再按名字合并：只换本地改过的那几个
            const merged: Any = {...(map.get(id + F) ?? {})};
            const nf: Any = n.f ?? {};
            const bf: Any = b!.f ?? {};
            for (const name of new Set([...Object.keys(nf), ...Object.keys(bf)])) {
                if (!same(nf[name], bf[name])) {
                    if (nf[name] === undefined) {
                        delete merged[name];
                    } else {
                        merged[name] = nf[name];
                    }
                }
            }
            put(map, id + F, Object.keys(merged).length ? merged : null);
        }
        const nc = coreOf(n);
        const bc = coreOf(b!);
        if (!same(nc, bc)) {
            const merged: Any = coreOf(map.get(id));
            for (const group of [['op', 'sh'], ['m'], ['c'], ['hd'], ['lk'], ['cl']]) {
                if (group.some(k => !same(nc[k], bc[k]))) {
                    for (const k of group) {
                        if (nc[k] === undefined) {
                            delete merged[k];
                        } else {
                            merged[k] = nc[k];
                        }
                    }
                }
            }
            put(map, id, merged);
        }
    }
};
