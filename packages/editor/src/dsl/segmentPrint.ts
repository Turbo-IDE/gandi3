/** Print-only page/segment extraction. Compiler dependencies below are erased types. */
import {scriptRoots, type BlockTable, type CommentTable, type FrameTable, type VmBlock, type VmComment} from './blocks';
import type {Schema, SourceMapEntry} from './compiler';
import {printDslWithRanges, type PrintContext, type PrintedSegment, type PrintOptions} from './printer';

/** 一页积木，和打印它要的东西 */
export interface PageSource {
    blocks: BlockTable;
    comments?: CommentTable;
    frames?: FrameTable;
    schema?: Schema;
    /** 舞台 / 角色的变量表（打印声明区用） */
    context?: PrintContext;
}

export interface PageSegment extends PrintedSegment {
    /** 这一段的指纹（脚本：hashSegment；其余：内容的指纹） */
    hash: string;
}

export interface PrintedPage {
    text: string;
    /** 按 start 升序；代码框排在它里面的脚本前面 */
    segments: PageSegment[];
    /** 语句级的源码映射（打印器直接给的，不用编译）。表达式级的见 compileSegment 的 map */
    map: SourceMapEntry[];
    /** 变量 / 列表 / 广播的 id → 文本里的标识符；重印单段时原样传回去 */
    identifiers: Record<string, string>;
    declarations: Array<{id: string; identifier: string; text: string}>;
    /** hat 用掉的形参名，按先后；重印第 n 段时把前 segment.aliasesBefore 个传给 reservedNames（printSegmentOf 替你做） */
    aliases: string[];
    /** 整页里写不出来的积木（有的话对应的段带 problems） */
    missing: Array<{opcode: string; extension: string; count: number}>;
    shared: string[];
}

/** 代码模式的打印选项：不显示位置。要把脚本锚回原积木时由 compileSegment 自己加 @id，文本里不用写 */
export const CODE_MODE_PRINT: PrintOptions = {positions: false, namedExtensions: true};

export const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item as object).sort().map(key => [key, (item as Record<string, unknown>)[key]])) : item) ?? 'null';

/** 字符串 → 53 位指纹（cyrb53）。不是密码学散列：只用来比「变没变」 */
export const hashText = (text: string): string => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
};

/** 注释的单次请求索引。VM 会原地修改注释：只能在同一次同步读/打印中复用，不能跨刷新缓存。 */
export interface SegmentCommentIndex {
    readonly byBlock: ReadonlyMap<string, ReadonlyArray<{order: number; comment: VmComment}>>;
}

export const prepareSegmentComments = (comments: CommentTable = {}): SegmentCommentIndex => {
    const byBlock = new Map<string, Array<{order: number; comment: VmComment}>>();
    let order = 0;
    for (const comment of Object.values(comments)) {
        if (comment.blockId) {
            let entries = byBlock.get(comment.blockId);
            if (!entries) byBlock.set(comment.blockId, entries = []);
            entries.push({order, comment});
        }
        order++;
    }
    return {byBlock};
};

export interface SegmentHashOptions {
    positions?: boolean;
    /** prepareSegmentComments 的单次请求结果；注释/连接改变后必须重新准备。 */
    commentIndex?: SegmentCommentIndex;
}

export type SegmentPrintOptions = PrintOptions & {commentIndex?: SegmentCommentIndex};

/**
 * 一段脚本用到的积木：从顶层积木沿 next、输入（含影子）走到的全部，和挂在这些积木上的注释。
 * 返回的是原表里的对象，没有复制。
 */
export const segmentBlocks = (blocks: BlockTable, topId: string, comments: CommentTable = {}, commentIndex?: SegmentCommentIndex):
    {blocks: BlockTable; comments: CommentTable} => {
    const slice: BlockTable = {};
    const pending: Array<string | null | undefined> = [topId];
    while (pending.length) {
        const id = pending.pop();
        if (!id || slice[id] || !blocks[id]) continue;
        const block = blocks[id];
        slice[id] = block;
        pending.push(block.next);
        for (const input of Object.values(block.inputs ?? {})) pending.push(input.block, input.shadow);
    }
    const attached: CommentTable = {};
    if (commentIndex) {
        const entries: Array<{order: number; comment: VmComment}> = [];
        for (const id of Object.keys(slice)) for (const entry of commentIndex.byBlock.get(id) ?? []) entries.push(entry);
        // Legacy plain-object membership includes inherited names; preserve it even for hostile IDs.
        for (const id of Object.getOwnPropertyNames(Object.prototype)) {
            if (!Object.prototype.hasOwnProperty.call(slice, id) && slice[id]) {
                for (const entry of commentIndex.byBlock.get(id) ?? []) entries.push(entry);
            }
        }
        // Preserve table enumeration/last-write wins, even when two comments have the same id.
        entries.sort((a, b) => a.order - b.order);
        for (const {comment} of entries) attached[comment.id] = comment;
    } else {
        for (const comment of Object.values(comments)) if (comment.blockId && slice[comment.blockId]) attached[comment.id] = comment;
    }
    return {blocks: slice, comments: attached};
};

/**
 * 一段脚本的指纹：这段的每块积木（操作码、连接、字段、输入、mutation……）和挂在上面的注释。
 * 默认不算顶层积木的位置（挪一下脚本不该让文本那一段被当成「变了」）；positions: true 时算。
 */
export const hashSegment = (blocks: BlockTable, topId: string, comments: CommentTable = {},
    options: SegmentHashOptions = {}): string => {
    const slice = segmentBlocks(blocks, topId, comments, options.commentIndex);
    const parts: string[] = [];
    for (const id of Object.keys(slice.blocks).sort()) {
        const block = slice.blocks[id];
        if (id === topId && !options.positions) {
            const {x: _x, y: _y, ...rest} = block;
            parts.push(stable(rest));
        } else parts.push(stable(block));
    }
    for (const id of Object.keys(slice.comments).sort()) parts.push(stable(slice.comments[id]));
    return hashText(parts.join('\n'));
};

const toMap = (statements: Array<{id: string; start: number; end: number}>): SourceMapEntry[] =>
    statements.map(item => ({...item, kind: 'statement' as const}));

/**
 * 整页打印，带段表和语句映射。文本和 printDsl 用同样的选项打出来的一字不差。
 * 有积木写不出来（缺扩展、表坏了）不抛错：那一段带 problems，别的段照常。
 */
export const printPage = (page: PageSource, options: PrintOptions = {}): PrintedPage => {
    const comments = page.comments ?? {};
    const frames = page.frames ?? {};
    const printed = printDslWithRanges(page.blocks, comments, frames, page.schema, page.context ?? {}, options);
    const commentIndex = prepareSegmentComments(comments);
    const segments = printed.segments.map((segment): PageSegment => ({...segment,
        hash: segment.kind === 'script' ? hashSegment(page.blocks, segment.topId as string, comments, {commentIndex}) :
            segment.kind === 'frame' ? hashText(stable(frames[segment.topId as string])) :
                segment.kind === 'note' ? hashText(stable(comments[segment.topId as string])) :
                    hashText(printed.text.slice(segment.start, segment.end))}));
    return {text: printed.text, segments, map: toMap(printed.statements), identifiers: printed.identifiers,
        declarations: printed.declarations, aliases: printed.aliases, missing: printed.missing, shared: printed.shared};
};

export interface PrintedScript {
    /** 这一段脚本的文本（不含声明区，结尾没有换行） */
    text: string;
    hash: string;
    /** 语句级的源码映射，偏移相对这段文本 */
    map: SourceMapEntry[];
    /** 这一段用到的声明；标识符不在传进来的 identifiers 里的，是整页声明区还没有的新声明 */
    declarations: Array<{id: string; identifier: string; text: string}>;
    identifiers: Record<string, string>;
    problems?: PrintedSegment['problems'];
}

/**
 * 只重印一段脚本。page.blocks 传整页的积木表（自制积木的形参名要看整页），options.identifiers 传整页那次打印的名字。
 * 顶层积木不在表里、或者不是脚本时返回 null。
 */
const printSegmentBody = (page: PageSource, topId: string, options: PrintOptions): Omit<PrintedScript, 'hash'> | null => {
    const comments = page.comments ?? {};
    const printed = printDslWithRanges(page.blocks, comments, {}, page.schema, page.context ?? {}, {...options, only: [topId]});
    const segment = printed.segments.find(item => item.kind === 'script' && item.topId === topId);
    if (!segment) return null;
    const plain = printed.text.slice(segment.start, segment.end);
    // 这段脚本在代码框里：整页文本里它每一行都缩进一级（第一行的缩进在段的范围之外），这里照样缩，
    // 重印出来的才和整页里切出来的那一段是同一份文本
    const framed = Object.values(page.frames ?? {}).some(frame => frame.blocks?.includes(topId));
    const breaks: number[] = [];
    if (framed) for (let index = plain.indexOf('\n'); index >= 0; index = plain.indexOf('\n', index + 1)) breaks.push(index);
    const shifted = (offset: number): number => {
        let low = 0, high = breaks.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (breaks[middle] < offset) low = middle + 1;
            else high = middle;
        }
        return offset + low * 4;
    };
    return {text: framed ? plain.split('\n').map((line, index) => index ? `    ${line}` : line).join('\n') : plain,
        map: toMap(printed.statements.filter(item => item.start >= segment.start && item.end <= segment.end)
            .map(item => ({id: item.id, start: shifted(item.start - segment.start), end: shifted(item.end - segment.start)}))),
        declarations: printed.declarations, identifiers: printed.identifiers,
        ...(segment.problems ? {problems: segment.problems} : {})};
};

/** 默认单段打印仍先打印、再计算当前指纹；不接受外部预计算的散列。 */
export const printSegment = (page: PageSource, topId: string, options: SegmentPrintOptions = {}): PrintedScript | null => {
    const {commentIndex, ...printOptions} = options;
    const script = printSegmentBody(page, topId, printOptions);
    return script ? {...script, hash: hashSegment(page.blocks, topId, page.comments ?? {}, {commentIndex})} : null;
};

/**
 * 重印整页里的一段：名字（identifiers）和被占用的形参名（reservedNames）都照 printed 那次整页打印的来，
 * 所以积木没变时，重印出来的和 printed.text 里那一段是同一份文本。这段是那次打印之后才有的新脚本时，形参名按整页全部的算。
 */
export const printSegmentOf = (page: PageSource, printed: PrintedPage, topId: string, options: SegmentPrintOptions = {}): PrintedScript | null => {
    const known = printed.segments.find(item => item.kind === 'script' && item.topId === topId);
    return printSegment(page, topId, {...options, identifiers: printed.identifiers,
        reservedNames: printed.aliases.slice(0, known?.aliasesBefore ?? printed.aliases.length)});
};

/**
 * 内部刷新路径：在同一次同步调用内算指纹，必要时打印，把两者一起返回。
 * previousHash 仅用于决定是否打印，绝不会写进结果；不暴露可复用的 proof / hashOverride。
 * 普通 VM 数据表在这次调用期间不能变更（不支持有副作用的 getter / toJSON / Proxy）；
 * 此处到私有打印器之间没有回调或 await，因此原地修改只能发生在下一次调用之前，届时重新计算。
 * commentIndex 也仅限本次同步刷新请求；注释归属/表改变后必须重新准备。
 * options.positions 只控制文本，和 printSegment 一样，返回指纹始终忽略根位置。
 * 不传 previousHash 可强制重印（例如上下文/声明/框改变）；打印沿用 printed 的命名规则和映射。
 */
export const fingerprintSegmentOf = (page: PageSource, printed: PrintedPage, topId: string, previousHash?: string,
    options: SegmentPrintOptions = {}): {hash: string; script: PrintedScript | null} => {
    const {commentIndex, ...printOptions} = options;
    const hash = hashSegment(page.blocks, topId, page.comments ?? {}, {commentIndex});
    if (hash === previousHash) return {hash, script: null};
    const known = printed.segments.find(item => item.kind === 'script' && item.topId === topId);
    const script = printSegmentBody(page, topId, {...printOptions, identifiers: printed.identifiers,
        reservedNames: printed.aliases.slice(0, known?.aliasesBefore ?? printed.aliases.length)});
    return {hash, script: script ? {...script, hash} : null};
};

/** 这一页有哪些脚本（顶层积木），按积木表的顺序 */
export const pageScripts = (blocks: BlockTable): VmBlock[] => scriptRoots(blocks);
