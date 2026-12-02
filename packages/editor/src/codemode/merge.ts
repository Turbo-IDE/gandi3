/**
 * 行级三方合并：一段脚本的文本，我在代码里改了、积木那边也改了。
 *
 * 底 = 上一次两边一致时的文本，ours = 编辑器里现在的文本，theirs = 积木重印出来的文本。两边改的不是同一处就自动并；
 * 碰到同一处（改动的行区间相交，或者在同一个位置各插了几行）就算冲突，交给人选。纯函数，不碰 Monaco。
 *
 * 仓库里现成的行级差异（files/textDiff 的 Myers）只对外给「把 a 变成 b 的编辑」，不给配对好的行区间；段的文本只有几十行，
 * 这里直接用最长公共子序列。
 */

export interface Hunk {
    /** 底里的行区间 [a0, a1) */
    a0: number;
    a1: number;
    /** 另一边的行区间 [b0, b1) */
    b0: number;
    b1: number;
}

export interface MergeResult {
    /** 合并出来的文本；有冲突时是 ours（没动） */
    text: string;
    conflict: boolean;
}

/** 行数乘积超过这个数就不算了，直接当冲突：一段脚本到不了这么大，到了说明不该在打字路径上跑 */
const MAX_CELLS = 4_000_000;

/** a → b 的行级差异：按先后给出不同的区间。算不了（太大）返回 null */
export const diffLines = (a: readonly string[], b: readonly string[]): Hunk[] | null => {
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    const n = a.length - head - tail;
    const m = b.length - head - tail;
    if (!n && !m) return [];
    if (!n || !m) return [{a0: head, a1: head + n, b0: head, b1: head + m}];
    if (n * m > MAX_CELLS) return null;
    // lcs[i][j] = a[head+i…] 和 b[head+j…] 的最长公共子序列长度
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            lcs[(i * width) + j] = a[head + i] === b[head + j] ? lcs[((i + 1) * width) + j + 1] + 1 :
                Math.max(lcs[((i + 1) * width) + j], lcs[(i * width) + j + 1]);
        }
    }
    const hunks: Hunk[] = [];
    let i = 0;
    let j = 0;
    let open: Hunk | null = null;
    const close = (): void => {
        if (open) {
            open.a1 = head + i;
            open.b1 = head + j;
            hunks.push(open);
            open = null;
        }
    };
    while (i < n || j < m) {
        if (i < n && j < m && a[head + i] === b[head + j]) {
            close();
            i++;
            j++;
            continue;
        }
        if (!open) open = {a0: head + i, a1: head + i, b0: head + j, b1: head + j};
        if (j >= m || (i < n && lcs[((i + 1) * width) + j] >= lcs[(i * width) + j + 1])) i++;
        else j++;
    }
    close();
    return hunks;
};

/**
 * 三方合并。两边的改动在底里的行区间不相交时各取各的；相交、或者在同一处各插了几行，就是冲突。
 * 两边做了一模一样的改动不算冲突。
 */
export const merge3 = (base: string, ours: string, theirs: string): MergeResult => {
    if (ours === theirs || theirs === base) return {text: ours, conflict: false};
    if (ours === base) return {text: theirs, conflict: false};
    const b = base.split('\n');
    const o = ours.split('\n');
    const t = theirs.split('\n');
    const mine = diffLines(b, o);
    const yours = diffLines(b, t);
    if (!mine || !yours) return {text: ours, conflict: true};
    const out: string[] = [];
    let cursor = 0;
    let i = 0;
    let j = 0;
    while (i < mine.length || j < yours.length) {
        const m = mine[i];
        const y = yours[j];
        // 碰上 = 行区间相交；两边在同一个位置各插了几行也算（谁先谁后没有依据）。只是挨着的不算：各改各的行
        const touch = m && y && ((m.a0 < y.a1 && y.a0 < m.a1) || (m.a0 === m.a1 && y.a0 === y.a1 && m.a0 === y.a0));
        if (touch) {
            const same = m.a0 === y.a0 && m.a1 === y.a1 &&
                o.slice(m.b0, m.b1).join('\n') === t.slice(y.b0, y.b1).join('\n');
            if (!same) return {text: ours, conflict: true};
            out.push(...b.slice(cursor, m.a0), ...o.slice(m.b0, m.b1));
            cursor = m.a1;
            i++;
            j++;
            continue;
        }
        // 起点相同时纯插入的那一边排前面（插在这一行之前，另一边改的是这一行）
        const takeMine = m && (!y || m.a0 < y.a0 || (m.a0 === y.a0 && m.a0 === m.a1));
        const hunk = takeMine ? m : y;
        const side = takeMine ? o : t;
        out.push(...b.slice(cursor, hunk.a0), ...side.slice(hunk.b0, hunk.b1));
        cursor = hunk.a1;
        if (takeMine) i++;
        else j++;
    }
    out.push(...b.slice(cursor));
    return {text: out.join('\n'), conflict: false};
};
