/**
 * 文件正文的两个小工具：换行符归一、两份文本之间的最小改动。
 *
 * 不依赖 Monaco / React，协作同步层（collab/sync/text）和会话池（fileSession）共用。
 *
 * 为什么要归一换行符：Monaco 的 model 只有一种换行符，混着 `\r\n` 和 `\n` 的文本放进去会被
 * 悄悄改掉，于是「model 里的偏移」和「Y.Text / VM 里的偏移」对不上 —— 协作时别人每打一个字，
 * 本地的字符就插到错的位置，再被整篇重设一遍（光标回到最前面）。所以 model 一律用 LF，
 * 写回 VM 时才按这个文件原来的换行符转回去。
 */

export type Eol = 'LF' | 'CRLF';

/** 所有换行（`\r\n`、单独的 `\r`、`\n`）统一成 `\n`。 */
export const toLf = (text: string): string => (text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text);

/** 这段文本原来用的换行符：CRLF 比单独的 LF 多才算 CRLF；没有换行的默认 LF（平台无关）。 */
export const detectEol = (text: string): Eol => {
    let crlf = 0;
    let lf = 0;
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
        if (i > 0 && text.charCodeAt(i - 1) === 13) {
            crlf += 1;
        } else {
            lf += 1;
        }
    }
    return crlf > lf ? 'CRLF' : 'LF';
};

/** 把 LF 文本按指定换行符写回。 */
export const fromLf = (text: string, eol: Eol): string => (eol === 'CRLF' ? text.replace(/\n/g, '\r\n') : text);

export interface TextEdit {
    /** 旧文本里从哪个偏移开始。 */
    offset: number;
    /** 删掉旧文本里的多少个字符。 */
    remove: number;
    /** 在那里插入的内容。 */
    insert: string;
}

/**
 * 把 `from` 变成 `to` 的最小单段改动（去掉公共前缀和后缀）。两份相同时返回 null。
 *
 * 为什么不是整篇替换：整篇替换会让编辑器的光标、选区、折叠、滚动位置全部作废；只动真正
 * 不同的那一段，其余位置的标记都留在原处。
 */
export const minimalEdit = (from: string, to: string): TextEdit | null => {
    if (from === to) {
        return null;
    }
    const max = Math.min(from.length, to.length);
    let head = 0;
    while (head < max && from.charCodeAt(head) === to.charCodeAt(head)) {
        head += 1;
    }
    // 别把一对代理项劈开：落在高位代理项和低位代理项之间的话退一格。
    if (head > 0 && head < max) {
        const c = from.charCodeAt(head - 1);
        if (c >= 0xd800 && c <= 0xdbff) {
            head -= 1;
        }
    }
    let tail = 0;
    while (tail < max - head &&
        from.charCodeAt(from.length - 1 - tail) === to.charCodeAt(to.length - 1 - tail)) {
        tail += 1;
    }
    if (tail > 0 && tail < max - head) {
        const c = from.charCodeAt(from.length - tail);
        if (c >= 0xdc00 && c <= 0xdfff) {
            tail -= 1;
        }
    }
    return {offset: head, remove: from.length - head - tail, insert: to.slice(head, to.length - tail)};
};

/** 行级差异最多算多少步（改了几百行以上就不细分了，整段替换）。 */
const MAX_LINE_DIFF = 400;

interface Hunk {
    a0: number;
    a1: number;
    b0: number;
    b1: number;
}

/**
 * Myers 最短编辑脚本（行级）。返回各处不同的行区间；差得太多（超过 `maxD` 行）返回 null。
 * 复杂度 O((N+M)·D)：两份只差几处时很快，不会因为文件长就慢。
 */
const myers = (a: string[], b: string[], maxD: number): Hunk[] | null => {
    const n = a.length;
    const m = b.length;
    const max = Math.min(n + m, maxD);
    const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = -1;
    search: for (let d = 0; d <= max; d++) {
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
            let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) {
                x += 1;
                y += 1;
            }
            v[off + k] = x;
            if (x >= n && y >= m) {
                found = d;
                break search;
            }
        }
    }
    if (found < 0) {
        return null;
    }
    const deleted = new Set<number>();
    const inserted = new Set<number>();
    let x = n;
    let y = m;
    for (let d = found; d > 0; d--) {
        const pv = trace[d];
        const k = x - y;
        const insertion = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]);
        const prevK = insertion ? k + 1 : k - 1;
        const prevX = pv[off + prevK];
        const prevY = prevX - prevK;
        const midX = insertion ? prevX : prevX + 1;
        const midY = insertion ? prevY + 1 : prevY;
        while (x > midX && y > midY) {
            x -= 1;
            y -= 1;
        }
        if (insertion) {
            inserted.add(prevY);
        } else {
            deleted.add(prevX);
        }
        x = prevX;
        y = prevY;
    }
    const hunks: Hunk[] = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && !deleted.has(i) && !inserted.has(j)) {
            i += 1;
            j += 1;
            continue;
        }
        const a0 = i;
        const b0 = j;
        while ((i < n && deleted.has(i)) || (j < m && inserted.has(j))) {
            if (i < n && deleted.has(i)) {
                i += 1;
            }
            if (j < m && inserted.has(j)) {
                j += 1;
            }
        }
        hunks.push({a0, a1: i, b0, b1: j});
    }
    return hunks;
};

const toLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * 把 `from` 变成 `to` 的一组改动（偏移都按 `from` 算，互不重叠，从前往后）。
 *
 * 比 `minimalEdit` 细：两处改动离得很远时，中间没变的部分不会被卷进去 —— 否则光标正好落在中间
 * 没变的那段里，整段被替换后光标就被甩到改动的一头。先按行做 Myers 差异，每一块再去掉公共前后缀。
 */
export const diffEdits = (from: string, to: string): TextEdit[] => {
    if (from === to) {
        return [];
    }
    const a = toLines(from);
    const b = toLines(to);
    const hunks = myers(a, b, MAX_LINE_DIFF);
    if (!hunks) {
        const whole = minimalEdit(from, to);
        return whole ? [whole] : [];
    }
    const starts: number[] = [0];
    for (const line of a) {
        starts.push(starts[starts.length - 1] + line.length);
    }
    const edits: TextEdit[] = [];
    for (const h of hunks) {
        const oldText = a.slice(h.a0, h.a1).join('');
        const newText = b.slice(h.b0, h.b1).join('');
        const fine = minimalEdit(oldText, newText);
        if (fine) {
            edits.push({offset: starts[h.a0] + fine.offset, remove: fine.remove, insert: fine.insert});
        }
    }
    return edits;
};

/**
 * 按缩进猜这个文件用空格还是 Tab、缩几格。猜不出来返回 null（交给设置里的默认值）。
 *
 * 只看前 400 行：够判断了，大文件不该为此多花时间。
 */
export const detectIndent = (text: string): {insertSpaces: boolean; tabSize: number} | null => {
    const lines = text.split('\n', 400);
    let tabs = 0;
    let spaces = 0;
    const widths = new Map<number, number>();
    let previous = 0;
    for (const line of lines) {
        if (!line.trim()) {
            continue;
        }
        if (line.charCodeAt(0) === 9) {
            tabs += 1;
            continue;
        }
        let n = 0;
        while (line.charCodeAt(n) === 32) {
            n += 1;
        }
        if (n > 0) {
            spaces += 1;
            const diff = Math.abs(n - previous);
            if (diff > 0) {
                widths.set(diff, (widths.get(diff) ?? 0) + 1);
            }
        }
        previous = n;
    }
    if (tabs === 0 && spaces === 0) {
        return null;
    }
    if (tabs > spaces) {
        return {insertSpaces: false, tabSize: 4};
    }
    // 相邻缩进行的差里最常见的那个，且只认 2、3、4、8。
    let best = 0;
    let bestCount = 0;
    for (const w of [2, 4, 3, 8]) {
        const count = widths.get(w) ?? 0;
        if (count > bestCount) {
            best = w;
            bestCount = count;
        }
    }
    return best ? {insertSpaces: true, tabSize: best} : null;
};
