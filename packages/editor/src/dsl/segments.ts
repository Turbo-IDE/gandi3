/**
 * 按段读写一页积木：一段脚本一段文本。
 *
 * 整页的 printDsl / compileDsl 把一页当成一份文件：一处语法错整页没有产物，编回去时靠位置和先后猜哪段文本对哪段积木。
 * 代码模式（工作区切成文本来改）不能这样：改哪段只重编哪段，没碰的脚本一块都不能动，出错的那段不能连累别的段。
 * 这里是那一层的地基，全是纯函数，不碰 VM、不碰界面：
 *
 *  - printPage     整页打印，同时给出每一段在文本里的范围、每一段的指纹、每条语句对应的积木；
 *  - printSegment  只重印一段（名字沿用整页那次打印定下来的）；
 *  - hashSegment   一段脚本的指纹：积木侧改了哪几段，比指纹就知道；
 *  - compileSegment 只编译一段：以这段自己原来的积木为底，带着 @id 认回原脚本，返回新的子树、差异、诊断和源码映射；
 *  - diagnosePage  一份文本里每一段各自报错（一页多处错误都能看到）。
 */
import type {BlockTable, CommentTable} from './blocks';
import {compileDsl, type CompileOptions, type CompileResult, type SourceMapEntry} from './compiler';
import type {Diagnostic} from './parser';
import {segmentBlocks, stable} from './segmentPrint';

// Keep the established public path; print-only consumers import segmentPrint directly.
export {CODE_MODE_PRINT, hashText, prepareSegmentComments, segmentBlocks, hashSegment, printPage,
    printSegment, printSegmentOf, fingerprintSegmentOf, pageScripts} from './segmentPrint';
export type {PageSource, PageSegment, PrintedPage, SegmentCommentIndex, SegmentHashOptions,
    SegmentPrintOptions, PrintedScript} from './segmentPrint';

export interface SegmentCompileOptions extends Omit<CompileOptions, 'baseBlocks' | 'baseComments' | 'baseFrames' | 'anchors' | 'sourceMap'> {
    /** 底：这段脚本原来的积木。可以直接传整页（或整个角色）的积木表，只会用到 topId 那一段 */
    base?: BlockTable;
    baseComments?: CommentTable;
    /** 这段文本原来对应的顶层积木；新写的脚本不传 */
    topId?: string | null;
    /** 声明区的文本（printPage 的 decl 段）：这段脚本里的标识符靠它认回变量 */
    declarations?: string;
    /** 行锚点，偏移相对这段文本（见 CompileOptions.anchors） */
    anchors?: Array<{start: number; end: number; id: string}>;
    /** 这段文本在整页文本里的位置：给了的话诊断的行号、映射的偏移都换算成整页里的 */
    at?: {offset: number; line: number};
}

export interface SegmentDelta {
    /** 新建的积木 id */
    added: string[];
    /** 原来有、现在没有了的 */
    removed: string[];
    /** 两边都有、内容不一样的 */
    changed: string[];
}

export interface SegmentCompileResult {
    /** 编过了（没有 error 级诊断） */
    ok: boolean;
    /** 这段文本编出来的脚本的顶层积木，按文本里的先后；通常只有一个 */
    roots: string[];
    /** 第一段脚本的顶层积木（对上了 topId 时就是它） */
    rootId: string | null;
    /** 这段文本编出来的全部积木（子树）；没编过是 null */
    blocks: BlockTable | null;
    /** 挂在这些积木上的注释 */
    comments: CommentTable | null;
    /** 和底比出来的差异；没编过是 null */
    delta: SegmentDelta | null;
    commentDelta: SegmentDelta | null;
    diagnostics: Diagnostic[];
    warnings: Diagnostic[];
    notes: string[];
    /** 源码映射（语句和表达式），偏移相对这段文本（给了 at 就是整页里的） */
    map: SourceMapEntry[];
    createdVariables: CompileResult['createdVariables'];
    createdBroadcasts: CompileResult['createdBroadcasts'];
}

/**
 * 声明区里这段文本用得到的那几行。声明区可能有几百行，每编一段都带上全部，解析的开销比这段脚本本身还大。
 * 只在声明区是「一行一条 const 名字 = …;」（打印器写的就是这样）时才挑；有别的写法就原样全带上。
 */
const usedDeclarations = (declarations: string, text: string): string => {
    const lines = declarations.replace(/\s+$/, '').split('\n');
    const names = lines.map(line => /^(?:const|let)\s+([^\s=]+)\s*=.*;\s*$/.exec(line)?.[1]);
    if (names.some(name => name === undefined)) return lines.join('\n');
    return lines.filter((_line, index) => text.includes(names[index] as string)).join('\n');
};

const deltaOf = <T, >(before: Record<string, T>, after: Record<string, T>): SegmentDelta => ({
    added: Object.keys(after).filter(id => !(id in before)),
    removed: Object.keys(before).filter(id => !(id in after)),
    changed: Object.keys(after).filter(id => id in before && stable(before[id]) !== stable(after[id]))
});

/**
 * 只编译一段脚本。
 *
 * 以这段自己原来的积木为底（base + topId），文本前面加一行 `@id(topId)` 把它锚回原脚本，所以：没改的积木 id 不变；
 * 别的脚本不在底里，不可能被动到；语法、语义错只影响这一段（返回诊断，blocks 是 null，原积木由调用方保持不动）。
 * 底里已有的自制积木调用，参数 id 和定义对不上的原样留着（rebindCalls: false）。不自动排位置：新脚本的 x / y 是空的，由调用方摆。
 */
export const compileSegment = (text: string, options: SegmentCompileOptions = {}): SegmentCompileResult => {
    const {base, baseComments, topId, declarations, anchors, at, ...compile} = options;
    const slice = topId && base?.[topId] ? segmentBlocks(base, topId, baseComments ?? {}) : {blocks: {}, comments: {}};
    const needed = declarations ? usedDeclarations(declarations, text) : '';
    const head = `${needed ? `${needed}\n` : ''}${topId && base?.[topId] ? `@id(${JSON.stringify(topId)})\n` : ''}`;
    const headLines = head.split('\n').length - 1;
    const shift = at?.offset ?? 0;
    const firstLine = at?.line ?? 1;
    // 整段删空了：没有东西要编，原来的积木全部算删掉
    if (!text.trim()) {
        return {ok: true, roots: [], rootId: null, blocks: {}, comments: {}, delta: deltaOf(slice.blocks, {}),
            commentDelta: deltaOf(slice.comments, {}), diagnostics: [], warnings: [], notes: [], map: [], createdVariables: [],
            createdBroadcasts: {}};
    }
    const result = compileDsl(head + text, {rebindCalls: false, autoLayout: false, ...compile,
        // 调用的定义在别的脚本里：没单独给的话，底那张表（整页 / 整个角色）就是
        procedureBlocks: compile.procedureBlocks ?? base,
        baseBlocks: slice.blocks, baseComments: slice.comments, baseFrames: {}, sourceMap: true,
        anchors: anchors?.map(item => ({...item, start: item.start + head.length, end: item.end + head.length}))});
    const relocate = (item: Diagnostic): Diagnostic => item.line > headLines ? {...item, line: item.line - headLines + firstLine - 1} :
        // 落在声明区里的诊断（声明冲突之类）：不是这段文本里的位置，指到这段的开头
        {...item, line: firstLine, column: 1};
    const diagnostics = result.diagnostics.map(relocate);
    const warnings = result.warnings.map(relocate);
    const map = (result.map ?? []).filter(item => item.start >= head.length)
        .map(item => ({...item, start: item.start - head.length + shift, end: item.end - head.length + shift}));
    if (!result.blocks || diagnostics.length) {
        return {ok: false, roots: [], rootId: null, blocks: null, comments: null, delta: null, commentDelta: null, diagnostics, warnings,
            notes: result.notes, map: [], createdVariables: [], createdBroadcasts: {}};
    }
    const roots = (result.roots ?? []).filter((id): id is string => !!id);
    const comments = result.comments ?? {};
    return {ok: true, roots, rootId: roots[0] ?? null, blocks: result.blocks, comments,
        delta: deltaOf(slice.blocks, result.blocks), commentDelta: deltaOf(slice.comments, comments),
        diagnostics, warnings, notes: result.notes, map, createdVariables: result.createdVariables, createdBroadcasts: result.createdBroadcasts};
};

/** 文本里的一段：范围和它是什么 */
export interface TextSegment {kind: 'decl' | 'script'; start: number; end: number; line: number}

/**
 * 把一份 DSL 文本切成段：顶层的空行是段的边界（花括号、圆括号、字符串、模板、注释里面的不算），开头连着的声明是声明区。
 * 打印器写出来的文本每段脚本之间正好隔一个空行，所以对打印出来的文本，这样切和段表一致；手写的文本里一段脚本中间
 * 如果空了一行，会被切成两段（各自能编译：没有帽子的那一段就是一串散积木）。只用来分开报错，不用来决定怎么写回。
 */
export const splitSegments = (source: string): TextSegment[] => {
    const chunks: Array<{start: number; end: number}> = [];
    let depth = 0;
    let chunkStart = -1;
    let lastContent = -1;
    // 栈里每一项是一层模板（-1）或一层 `${ }` 表达式（里面未配对的 { 个数）；栈空时才是顶层代码
    const stack: number[] = [];
    const close = (): void => {
        if (chunkStart >= 0) chunks.push({start: chunkStart, end: lastContent + 1});
        chunkStart = -1;
    };
    const touch = (from: number, to = from): void => {
        if (chunkStart < 0) chunkStart = from;
        lastContent = Math.max(lastContent, to);
    };
    const length = source.length;
    for (let index = 0; index < length;) {
        const char = source[index];
        const top = stack.length ? stack[stack.length - 1] : 0;
        if (top === -1) {
            touch(index);
            if (char === '\\') index += 2;
            else if (char === '`') { stack.pop(); index++; }
            else if (char === '$' && source[index + 1] === '{') { stack.push(1); index += 2; }
            else index++;
            continue;
        }
        if (char === '"' || char === '\'') {
            const from = index++;
            while (index < length && source[index] !== char && source[index] !== '\n') index += source[index] === '\\' ? 2 : 1;
            index = Math.min(index + 1, length);
            touch(from, index - 1);
            continue;
        }
        if (char === '`') { touch(index); stack.push(-1); index++; continue; }
        if (char === '/' && source[index + 1] === '/') {
            const end = source.indexOf('\n', index + 2);
            const stop = end < 0 ? length : end;
            touch(index, stop - 1);
            index = stop;
            continue;
        }
        if (char === '/' && source[index + 1] === '*') {
            const end = source.indexOf('*/', index + 2);
            const stop = end < 0 ? length : end + 2;
            touch(index, stop - 1);
            index = stop;
            continue;
        }
        if (stack.length) {
            touch(index);
            if (char === '{') stack[stack.length - 1]++;
            else if (char === '}' && --stack[stack.length - 1] === 0) stack.pop();
            index++;
            continue;
        }
        if (char === '\n') {
            // 顶层的空行：这一段到此为止
            if (depth === 0 && chunkStart >= 0) {
                let next = index + 1;
                while (next < length && (source[next] === ' ' || source[next] === '\t' || source[next] === '\r')) next++;
                if (next >= length || source[next] === '\n') close();
            }
            index++;
            continue;
        }
        if (char === ' ' || char === '\t' || char === '\r') { index++; continue; }
        touch(index);
        if (char === '{' || char === '(' || char === '[') depth++;
        else if (char === '}' || char === ')' || char === ']') depth = Math.max(0, depth - 1);
        index++;
    }
    close();
    const lineAt = (() => {
        let line = 1;
        let cursor = 0;
        return (offset: number): number => {
            for (; cursor < offset; cursor++) if (source[cursor] === '\n') line++;
            return line;
        };
    })();
    const isDeclaration = (chunk: {start: number; end: number}): boolean =>
        /^(?:(?:const|let)\s[^\n]*(?:\n|$))+$/.test(`${source.slice(chunk.start, chunk.end)}\n`.replace(/\r/g, ''));
    return chunks.map((chunk, index): TextSegment => ({kind: index === 0 && isDeclaration(chunk) ? 'decl' : 'script', ...chunk,
        line: lineAt(chunk.start)}));
};

/**
 * 一份文本里每一段各自的诊断：一页多处错误，各报各的（整页 compileDsl 只报得出第一处语法错，而且整页没有产物）。
 * 只检查、不产出积木。带 @id 的段以底里那段脚本为底（和写回时一样宽严）；没带的按新写的脚本检查。
 */
export const diagnosePage = (source: string, options: Omit<SegmentCompileOptions, 'topId' | 'declarations' | 'at' | 'anchors'> = {}):
    {diagnostics: Diagnostic[]; warnings: Diagnostic[]; segments: Array<TextSegment & {ok: boolean}>} => {
    const pieces = splitSegments(source);
    const declarations = pieces.filter(piece => piece.kind === 'decl').map(piece => source.slice(piece.start, piece.end)).join('\n');
    const diagnostics: Diagnostic[] = [];
    const warnings: Diagnostic[] = [];
    const segments: Array<TextSegment & {ok: boolean}> = [];
    const seen = new Set<string>();
    const add = (list: Diagnostic[], item: Diagnostic): void => {
        const key = `${item.code}:${item.line}:${item.column}:${item.message}`;
        if (seen.has(key)) return;
        seen.add(key);
        list.push(item);
    };
    const {base, baseComments, ...compile} = options;
    const head = declarations ? `${declarations}\n` : '';
    const headLines = head.split('\n').length - 1;
    for (const piece of pieces) {
        const text = source.slice(piece.start, piece.end);
        const own = piece.kind === 'decl';
        const baseBlocks: BlockTable = {};
        const baseNotes: CommentTable = {};
        if (!own && base) {
            for (const match of text.matchAll(/@id\(\s*("(?:[^"\\]|\\.)*")\s*\)/g)) {
                let id: unknown = null;
                try { id = JSON.parse(match[1]); } catch { /* 写坏的 @id 由解析器报 */ }
                if (typeof id !== 'string' || !base[id]) continue;
                const slice = segmentBlocks(base, id, baseComments ?? {});
                Object.assign(baseBlocks, slice.blocks);
                Object.assign(baseNotes, slice.comments);
            }
        }
        const lines = own ? 0 : headLines;
        const result = compileDsl(own ? text : head + text, {rebindCalls: false, autoLayout: false,
            ...compile, procedureBlocks: compile.procedureBlocks ?? base, baseBlocks, baseComments: baseNotes, baseFrames: {}});
        const move = (item: Diagnostic): Diagnostic => item.line > lines ? {...item, line: item.line - lines + piece.line - 1} :
            {...item, line: piece.line, column: 1};
        result.diagnostics.forEach(item => add(diagnostics, move(item)));
        result.warnings.forEach(item => add(warnings, move(item)));
        segments.push({...piece, ok: !result.diagnostics.length});
    }
    return {diagnostics, warnings, segments};
};
