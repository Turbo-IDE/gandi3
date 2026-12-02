/**
 * 代码文档可编辑之后的几块纯逻辑：文本现在怎么分段、哪些地方不许改、没改的行怎么认回原积木、草稿的键。
 *
 * 都不碰 Monaco / VM，输入是偏移和字符串，所以能在 Node 里单测（src/codemode/__tests__）。
 *
 * 分段的两条信息来源：
 *  - 跟踪范围（Monaco 装饰）：这段文本原来是哪段脚本。它跟着编辑自己挪，但在段的两头打的字不算进去；
 *  - 文本自己的切法（顶层空行，`dsl/segments.ts` 的 `splitSegments`）：现在这些字实际上是几段。
 * 两者对一遍：一块文本只碰到一个段，这一整块就是那个段（在段尾接着写的语句、段首加的注释都算它的）；
 * 一块文本谁也没碰到，是新写的脚本；一个段的文本没了，是这段脚本被删了 —— 除非同一份文本原样出现在别处
 * （剪切再粘贴），那是挪了个地方，认回来。
 */

export interface Span {start: number; end: number}

export interface TrackedSpan extends Span {
    key: string;
    /** 上一次和积木一致时的文本 */
    base: string;
    /** 不参与「一块文本就是它」的吸收：声明区、游离注释、代码框（它们在代码里不能改） */
    fixed?: boolean;
    /** 在代码框里的脚本：范围只认跟踪的，不和顶层的文本块对 */
    inner?: boolean;
    /** 新写的、还没有积木的段 */
    fresh?: boolean;
}

export interface ScanResult {
    /** 每个段现在的范围；文本没了的段不在里面 */
    ranges: Map<string, Span>;
    /** 文本没了的段 */
    emptied: string[];
    /** 不属于任何段的文本块：新写的脚本 */
    strays: Span[];
}

const isBlank = (text: string, start: number, end: number): boolean => {
    for (let index = start; index < end; index++) {
        const code = text.charCodeAt(index);
        if (code !== 32 && code !== 9 && code !== 10 && code !== 13) return false;
    }
    return true;
};

/** 去掉两头的空白；全是空白返回 null */
export const trimSpan = (text: string, span: Span): Span | null => {
    let start = Math.max(0, span.start);
    let end = Math.min(text.length, span.end);
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    return end > start ? {start, end} : null;
};

/** [from, to) 里没被 covered 盖住的、不是空白的小段 */
const uncovered = (text: string, from: number, to: number, covered: readonly Span[]): Span[] => {
    const result: Span[] = [];
    let cursor = from;
    const push = (start: number, end: number): void => {
        const span = trimSpan(text, {start, end});
        if (span) result.push(span);
    };
    for (const span of [...covered].sort((a, b) => a.start - b.start)) {
        if (span.end <= cursor || span.start >= to) continue;
        if (span.start > cursor) push(cursor, span.start);
        cursor = Math.max(cursor, span.end);
    }
    if (cursor < to) push(cursor, to);
    return result;
};

/**
 * 把文本块和跟踪范围对一遍（见文件头）。chunks 是 `splitSegments(text)` 的结果（顶层空行切出来的块，按先后）。
 */
export const scanSegments = (text: string, chunks: readonly Span[], tracked: readonly TrackedSpan[]): ScanResult => {
    const ranges = new Map<string, Span>();
    const emptied: TrackedSpan[] = [];
    const live: Array<TrackedSpan & Span> = [];
    for (const item of tracked) {
        const span = trimSpan(text, item);
        if (!span) {
            emptied.push(item);
            continue;
        }
        // 代码框里的脚本：范围照跟踪的来（不裁空白：它的文本就是范围里的全部）
        if (item.inner) ranges.set(item.key, {start: item.start, end: item.end});
        else live.push({...item, ...span});
    }
    live.sort((a, b) => a.start - b.start);
    // 每块文本碰到哪些段
    const hits: number[][] = chunks.map(() => []);
    live.forEach((segment, index) => {
        chunks.forEach((chunk, at) => {
            if (segment.start < chunk.end && segment.end > chunk.start) hits[at].push(index);
        });
    });
    const strays: Span[] = [];
    let at = 0;
    while (at < chunks.length) {
        if (!hits[at].length) {
            strays.push({start: chunks[at].start, end: chunks[at].end});
            at++;
            continue;
        }
        // 连在一起的一组：相邻的文本块碰到同一个段，就是一组
        const members = new Set<number>(hits[at]);
        let last = at;
        while (last + 1 < chunks.length && hits[last + 1].some(index => members.has(index))) {
            last++;
            hits[last].forEach(index => members.add(index));
        }
        const group = [...members].map(index => live[index]);
        const from = chunks[at].start;
        const to = chunks[last].end;
        if (group.length === 1 && !group[0].fixed) {
            ranges.set(group[0].key, {start: from, end: to});
        } else {
            // 几个段挤在一块文本里（段之间的空行被删了、或者是代码框）：各认各的跟踪范围，剩下没人认的字是新写的
            for (const segment of group) ranges.set(segment.key, {start: segment.start, end: segment.end});
            for (let index = at; index <= last; index++) {
                strays.push(...uncovered(text, chunks[index].start, chunks[index].end, group));
            }
        }
        at = last + 1;
    }
    // 文本没了的段：先找原样出现在别处的（剪切再粘贴），再找「选中整段重写」的（新文本就贴着它原来的位置，而且只有它一个）
    const gone: string[] = [];
    const pending: TrackedSpan[] = [];
    for (const segment of emptied) {
        const index = segment.fresh ? -1 : strays.findIndex(span => text.slice(span.start, span.end) === segment.base);
        if (index >= 0) {
            ranges.set(segment.key, strays[index]);
            strays.splice(index, 1);
        } else pending.push(segment);
    }
    /** 新文本贴着这个（已经空了的）段原来的位置：中间只隔着空白，而且不到一个空行 */
    const beside = (segment: TrackedSpan, span: Span): boolean => {
        const at = segment.start;
        if (at >= span.start && at <= span.end) return true;
        const from = at < span.start ? at : span.end;
        const to = at < span.start ? span.start : at;
        return isBlank(text, from, to) && text.slice(from, to).split('\n').length <= 2;
    };
    const adoptable = pending.filter(segment => !segment.fixed && !segment.inner && !segment.fresh);
    const taken = new Set<Span>();
    for (const segment of pending) {
        const near = adoptable.includes(segment) ? strays.filter(span => beside(segment, span)) : [];
        const rivals = near.length === 1 ? adoptable.filter(other => other !== segment && beside(other, near[0])) : [];
        if (near.length === 1 && !rivals.length && !taken.has(near[0])) {
            ranges.set(segment.key, near[0]);
            taken.add(near[0]);
        } else gone.push(segment.key);
    }
    return {ranges, emptied: gone, strays: strays.filter(span => !taken.has(span))};
};

/* 只读的地方 ------------------------------------------------------------------ */

export interface Region extends Span {
    /**
     * `locked`：这一段不许改（声明区、游离注释、自检没过的脚本）；
     * `frame`：代码框，只有里面的脚本（open）能改；
     * `open`：代码框里能改的脚本。
     */
    kind: 'locked' | 'frame' | 'open';
    key: string;
}

/**
 * 选区 [start, end] 碰到了哪个不许改的地方；都没碰到是 null。
 *
 * 两头都算碰到：光标贴在只读段的头尾时，退格 / Delete 会吃掉它的第一个或最后一个字。
 */
export const blockedBy = (selection: Span, regions: readonly Region[]): Region | null => {
    for (const region of regions) {
        if (region.kind === 'open' || selection.start > region.end || selection.end < region.start) continue;
        if (region.kind === 'locked') return region;
        const inside = regions.some(open => open.kind === 'open' && selection.start >= open.start && selection.end <= open.end);
        if (!inside) return region;
    }
    return null;
};

/** 一次编辑（按改之前的偏移：从 offset 起删 length 个字再插入）有没有动到不许改的地方 */
export const editBlockedBy = (edit: {offset: number; length: number}, regions: readonly Region[]): Region | null => {
    const end = edit.offset + edit.length;
    for (const region of regions) {
        if (region.kind === 'open') continue;
        // 纯插入贴在边上不算（那是在它旁边写新东西）；删改要真的伸进去才算
        const touches = edit.length ? edit.offset < region.end && end > region.start :
            edit.offset > region.start && edit.offset < region.end;
        if (!touches) continue;
        if (region.kind === 'locked') return region;
        const inside = regions.some(open => open.kind === 'open' && edit.offset >= open.start && end <= open.end);
        if (!inside) return region;
    }
    return null;
};

/* 行锚点 ---------------------------------------------------------------------- */

export interface MapEntry {id: string; start: number; end: number}

/**
 * 段的文本从 before 改成 after：原来的源码映射里，没被改动碰到的条目挪到新文本里的位置，当锚点交给编译器
 * （`CompileOptions.anchors`）—— 没改的语句认回原来那块积木，中间删一句后面的同种积木不跟着错位。
 *
 * edits 是把 before 变成 after 的一组改动（偏移按 before，互不重叠、从前往后，`files/textDiff` 的 `diffEdits`）。
 * 整个包住一处改动的条目（改的是它里面的东西）跟着伸缩；和改动只沾一半的条目丢掉。
 */
export const shiftAnchors = (map: readonly MapEntry[], edits: ReadonlyArray<{offset: number; remove: number; insert: string}>): MapEntry[] => {
    const result: MapEntry[] = [];
    for (const entry of map) {
        let start = entry.start;
        let end = entry.end;
        let keep = true;
        for (const edit of edits) {
            const from = edit.offset;
            const to = edit.offset + edit.remove;
            const grown = edit.insert.length - edit.remove;
            if (to <= entry.start) {
                // 改动整个在它前面（贴着它开头的纯插入也算前面：插进来的字不是它的）
                start += grown;
                end += grown;
                continue;
            }
            if (from >= entry.end) continue;
            if (from >= entry.start && to <= entry.end && !(from === entry.start && to === entry.end)) {
                // 改的是它里面的一部分
                end += grown;
                continue;
            }
            keep = false;
            break;
        }
        if (keep && end > start) result.push({id: entry.id, start, end});
    }
    return result;
};

/* 草稿的键 -------------------------------------------------------------------- */

/** 草稿在 IndexedDB 里的键：作品 + 角色 + 页 + 段。各部分里的分隔符先转掉，拼起来不会串 */
export const draftKey = (project: string, targetId: string, pageId: string, segmentKey: string): string =>
    [project, targetId, pageId, segmentKey].map(part => part.replace(/[\\|]/g, char => (char === '\\' ? '\\\\' : '\\|'))).join('|');

/** 这一页所有草稿的键前缀 */
export const draftPrefix = (project: string, targetId: string, pageId: string): string =>
    `${draftKey(project, targetId, pageId, '')}`;
