/**
 * 分数索引：列表里的先后用字符串表示，插入只改自己那一项。
 *
 * 字母表是 base62 的有序子集，比较用普通的字符串比较。两端在同一位置插入可能得到
 * 相同的键，所以真正的排序键是 `(fi, id)` —— 碰上了按 id 定先后，各端一致。
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const MID = DIGITS[BASE >> 1];

const digit = (s: string, i: number, fallback: number): number =>
    i < s.length ? DIGITS.indexOf(s[i]) : fallback;

/** a < 结果 < b；a 为空表示最前，b 为空表示最后。 */
export const between = (a: string | null, b: string | null): string => {
    const lo = a ?? '';
    const hi = b ?? '';
    if (hi && lo >= hi) {
        // 调用方给反了（并发下可能出现相等），退而求其次放在 lo 后面
        return lo + MID;
    }
    let out = '';
    for (let i = 0; ; i++) {
        const x = digit(lo, i, 0);
        const y = hi ? digit(hi, i, BASE) : BASE;
        if (y - x > 1) {
            return out + DIGITS[(x + y) >> 1];
        }
        out += DIGITS[x];
        if (y - x === 1) {
            // 下一位从 lo 的下一位到顶
            for (let j = i + 1; ; j++) {
                const xx = digit(lo, j, 0);
                if (BASE - xx > 1) {
                    return out + DIGITS[(xx + BASE) >> 1];
                }
                out += DIGITS[xx];
            }
        }
    }
};

/** 给 n 个元素排好的一串键。 */
export const spread = (n: number): string[] => {
    const out: string[] = [];
    let prev: string | null = null;
    for (let i = 0; i < n; i++) {
        prev = between(prev, null);
        out.push(prev);
    }
    return out;
};

/**
 * 已有的键按新顺序排好后，只给"位置不对"的那几项换键，其余不动 —— 这样一次重排
 * 在文档里只改动几条记录，而不是整张表。
 *
 * `ids` 是想要的顺序，`current` 是现有键（缺的视为需要新键）。返回需要改的那几项。
 */
export const reorder = (ids: string[], current: Record<string, string | undefined>): Record<string, string> => {
    // 找最长递增子序列：这些保持原键
    const keys = ids.map(id => current[id]);
    const n = ids.length;
    const tails: number[] = [];
    const prevIdx = new Array<number>(n).fill(-1);
    for (let i = 0; i < n; i++) {
        const k = keys[i];
        if (k === undefined) {
            continue;
        }
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if ((keys[tails[mid]] as string) < k) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        prevIdx[i] = lo > 0 ? tails[lo - 1] : -1;
        tails[lo] = i;
    }
    const keep = new Set<number>();
    let at = tails.length ? tails[tails.length - 1] : -1;
    while (at !== -1) {
        keep.add(at);
        at = prevIdx[at];
    }
    const out: Record<string, string> = {};
    const final = keys.slice();
    for (let i = 0; i < n; i++) {
        if (keep.has(i)) {
            continue;
        }
        // 左边最近的一个已定键，右边最近的一个保留键
        let left: string | null = null;
        for (let j = i - 1; j >= 0; j--) {
            if (final[j] !== undefined) {
                left = final[j] as string;
                break;
            }
        }
        let right: string | null = null;
        for (let j = i + 1; j < n; j++) {
            if (keep.has(j)) {
                right = keys[j] as string;
                break;
            }
        }
        const k = between(left, right);
        final[i] = k;
        out[ids[i]] = k;
    }
    return out;
};

/** 按 (fi, id) 排序。 */
export const sortByOrder = <T extends {fi?: string}>(entries: [string, T][]): [string, T][] =>
    entries.sort((a, b) => {
        const fa = a[1].fi ?? '';
        const fb = b[1].fi ?? '';
        if (fa !== fb) {
            return fa < fb ? -1 : 1;
        }
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
