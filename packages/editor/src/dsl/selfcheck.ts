/**
 * 往返自检：一页积木打印成文本、再带着原积木编回去，逐块比。
 *
 * 代码模式进入一页时用它决定哪些段能改：打印再编译和原积木一字不差的段才可编辑；差一点的（文本表达不了的旧数据、
 * 表本身不一致的）标只读并说明原因 —— 宁可不让改，也不能让「看了一眼代码」悄悄改掉积木。
 * 全是纯函数：输入是积木表和上下文，不碰 VM。
 */
import type {BlockTable, CommentTable, FrameTable, VmBlock} from './blocks';
import {compileDsl, type CompileOptions} from './compiler';
import {DslPrintError, printDsl, type PrintOptions} from './printer';
import {CODE_MODE_PRINT, compileSegment, printPage, printSegmentOf, segmentBlocks, type PageSource, type PrintedPage} from './segments';

/** 自检要的全部输入：一页积木 + 编译它要的上下文（变量、广播、别处的自制积木定义……） */
export interface CheckSource extends PageSource {
    compile?: Pick<CompileOptions, 'procedureBlocks' | 'variables' | 'broadcasts' | 'dynamicOptions' | 'sceneMenus'>;
}

/**
 * 只读的原因：
 *  - unprintable    这一段有积木写不成文本（缺扩展、同一块被两处引用、嵌套太深）
 *  - compile-error  打印出来的文本编不回去
 *  - blocks-differ  编回去的积木和原来的不一样（多了 / 少了 / 改了）
 */
export type ReadonlyReason = 'unprintable' | 'compile-error' | 'blocks-differ';

/** 一处差异：哪块积木、怎么不一样 */
export interface BlockDifference {
    id: string;
    opcode: string;
    kind: 'added' | 'removed' | 'changed' | 'comment';
    shadow: boolean;
    /** changed：哪几个属性不一样 */
    keys?: string[];
    before?: string;
    after?: string;
}

export interface SegmentCheck {
    topId: string;
    status: 'ok' | 'readonly';
    reason?: ReadonlyReason;
    /**
     * 归类用的短标签，同一类问题标签相同：`added shadow text`、`removed block operator_add`、`changed procedures_call.inputs+mutation`、
     * `comment text`、`error E_PROC`、`unprintable missing` / `shared` / `too-deep`、`root`。界面要显示时自己换成当前语言的说法。
     */
    category?: string;
    /** 第一处差异或报错的原文（英文，给开发者 / 悬停里看） */
    detail?: string;
    /** 被改动的积木数（含多出、丢掉的；注释的差异也算） */
    changed?: number;
    differences?: BlockDifference[];
}

export interface PageCheck {
    /** 这一页的脚本段数 */
    scripts: number;
    /** 往返全等的段数 */
    identical: number;
    /** 只读的段 */
    readonly: SegmentCheck[];
    /** 每一段的结论，按文本里的先后 */
    segments: SegmentCheck[];
    /** 只读段里被改动的积木总数（编不回去的段不计） */
    changedBlocks: number;
    /** 自检用的那份打印结果（代码模式可以直接拿来显示） */
    page: PrintedPage;
}

const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item as object).sort().map(key => [key, (item as Record<string, unknown>)[key]])) : item) ?? 'null';
const clip = (text: string, limit = 160): string => text.length > limit ? `${text.slice(0, limit)}…` : text;

/** 两张积木表逐块比（键的先后不算差异） */
export const diffBlocks = (before: BlockTable, after: BlockTable): BlockDifference[] => {
    const result: BlockDifference[] = [];
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const a: VmBlock | undefined = before[id];
        const b: VmBlock | undefined = after[id];
        if (a && b) {
            if (stable(a) === stable(b)) continue;
            const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(key => stable(a[key]) !== stable(b[key]));
            result.push({id, opcode: a.opcode, kind: 'changed', shadow: !!a.shadow, keys,
                before: clip(stable(Object.fromEntries(keys.map(key => [key, a[key]])))),
                after: clip(stable(Object.fromEntries(keys.map(key => [key, b[key]]))))});
        } else {
            const block = (a ?? b) as VmBlock;
            result.push({id, opcode: block.opcode, kind: a ? 'removed' : 'added', shadow: !!block.shadow});
        }
    }
    return result;
};

const diffComments = (before: CommentTable, after: CommentTable): BlockDifference[] => {
    const result: BlockDifference[] = [];
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const a = before[id];
        const b = after[id];
        if (a && b && stable(a) === stable(b)) continue;
        const keys = a && b ? Object.keys({...a, ...b}).filter(key => stable(a[key]) !== stable(b[key])) : [a ? 'removed' : 'added'];
        result.push({id, opcode: 'comment', kind: 'comment', shadow: false, keys,
            ...(a && b ? {before: clip(stable(Object.fromEntries(keys.map(key => [key, a[key]])))),
                after: clip(stable(Object.fromEntries(keys.map(key => [key, b[key]]))))} : {})});
    }
    return result;
};

/** 差异的归类标签（见 SegmentCheck.category） */
export const categoryOf = (item: BlockDifference): string => item.kind === 'added' ? `added ${item.shadow ? 'shadow' : 'block'} ${item.opcode}` :
    item.kind === 'removed' ? `removed ${item.shadow ? 'shadow' : 'block'} ${item.opcode}` :
        item.kind === 'comment' ? `comment ${(item.keys ?? []).join('+')}` : `changed ${item.opcode}.${(item.keys ?? []).join('+')}`;

const describe = (item: BlockDifference): string => item.kind === 'changed' || (item.kind === 'comment' && item.before) ?
    `${categoryOf(item)}: ${item.before} -> ${item.after} (${item.id})` : `${categoryOf(item)} (${item.id})`;

const readonly = (topId: string, reason: ReadonlyReason, category: string, detail: string, differences?: BlockDifference[]): SegmentCheck =>
    ({topId, status: 'readonly', reason, category, detail, ...(differences ? {changed: differences.length, differences} : {})});

/**
 * 检查一段脚本：text 是它在文本里的那一段（printPage 里切出来的），declarations 是同一次打印的声明区。
 * 和代码模式写回走同一个 compileSegment，所以「自检通过」就等于「原样应用一次，零块变化」。
 */
export const checkSegment = (source: CheckSource, topId: string, text: string, declarations: string): SegmentCheck => {
    const compiled = compileSegment(text, {base: source.blocks, baseComments: source.comments ?? {}, topId, declarations,
        schema: source.schema, ...source.compile});
    if (!compiled.ok || !compiled.blocks) {
        const first = compiled.diagnostics[0];
        return readonly(topId, 'compile-error', `error ${first?.code ?? 'E_INTERNAL'}`,
            first ? `${first.code} line ${first.line}: ${first.message}` : 'no output');
    }
    const slice = segmentBlocks(source.blocks, topId, source.comments ?? {});
    const differences = [...diffBlocks(slice.blocks, compiled.blocks), ...diffComments(slice.comments, compiled.comments ?? {})];
    if (compiled.rootId !== topId && !differences.length) {
        return readonly(topId, 'blocks-differ', 'root', `compiled root is ${compiled.rootId}`);
    }
    if (differences.length) return readonly(topId, 'blocks-differ', categoryOf(differences[0]), describe(differences[0]), differences);
    return {topId, status: 'ok'};
};

/**
 * 一页的往返自检（按段）：用代码模式的打印选项（不显示位置）打印整页，每段脚本单独编回去和原积木比。
 * 返回每段 ok / readonly(原因)。options 可以换打印选项（比如 CLI 的写法：{positions: true}）。
 */
export const selfCheckPage = (source: CheckSource, options: PrintOptions = CODE_MODE_PRINT): PageCheck => {
    const page = printPage(source, {procedures: source.compile?.procedureBlocks, ...options});
    const declarations = page.segments.filter(segment => segment.kind === 'decl')
        .map(segment => page.text.slice(segment.start, segment.end)).join('\n');
    const segments: SegmentCheck[] = [];
    for (const segment of page.segments) {
        if (segment.kind !== 'script' || !segment.topId) continue;
        if (segment.problems) {
            const {missing, shared, tooDeep} = segment.problems;
            segments.push(readonly(segment.topId, 'unprintable', `unprintable ${missing.length ? 'missing' : shared.length ? 'shared' : 'too-deep'}`,
                missing.length ? `not in the schema: ${missing.join(', ')}` : shared.length ? `referenced from two places: ${shared.join(', ')}` :
                    tooDeep ? 'nested too deep to print' : ''));
            continue;
        }
        segments.push(checkSegment(source, segment.topId, page.text.slice(segment.start, segment.end), declarations));
    }
    const failed = segments.filter(item => item.status === 'readonly');
    return {scripts: segments.length, identical: segments.length - failed.length, readonly: failed, segments,
        changedBlocks: failed.reduce((count, item) => count + (item.changed ?? 0), 0), page};
};

export interface WholePageCheck {
    /** 打印 → 整页带底编译 → 逐块比，全等 */
    ok: boolean;
    /** 打印不出来 / 编不回去时的报错 */
    error?: string;
    /** 被改动的积木、注释、代码框数 */
    changed: number;
    differences: BlockDifference[];
    /** 代码框的差异（框 id → 哪几个属性） */
    frames: Array<{id: string; keys: string[]}>;
}

/**
 * 整页的往返自检：CLI / MCP 读一页再原样写回走的那条路（printDsl → compileDsl 带底）。options 是打印选项；
 * {positions: false} 可以验「文本里没有位置也能认回每段脚本」。
 */
export const selfCheckWholePage = (source: CheckSource, options: PrintOptions = {}): WholePageCheck => {
    const comments = source.comments ?? {};
    const frames: FrameTable = source.frames ?? {};
    let text: string;
    try {
        text = printDsl(source.blocks, false, comments, frames, source.schema, source.context ?? {},
            {procedures: source.compile?.procedureBlocks, ...options});
    } catch (error) {
        return {ok: false, error: error instanceof DslPrintError ? `E_UNKNOWN_BLOCK ${error.message}` : String((error as Error)?.message ?? error),
            changed: 0, differences: [], frames: []};
    }
    const compiled = compileDsl(text, {baseBlocks: source.blocks, baseComments: comments, baseFrames: frames, schema: source.schema,
        ...source.compile});
    if (!compiled.blocks || compiled.diagnostics.length) {
        const first = compiled.diagnostics[0];
        return {ok: false, error: first ? `${first.code} line ${first.line}: ${first.message}` : 'no output', changed: 0, differences: [], frames: []};
    }
    const differences = [...diffBlocks(source.blocks, compiled.blocks), ...diffComments(comments, compiled.comments ?? {})];
    const frameDifferences: Array<{id: string; keys: string[]}> = [];
    for (const id of new Set([...Object.keys(frames), ...Object.keys(compiled.frames ?? {})])) {
        const a = frames[id];
        const b = compiled.frames?.[id];
        if (a && b && stable(a) === stable(b)) continue;
        frameDifferences.push({id, keys: a && b ? Object.keys({...a, ...b}).filter(key => stable(a[key]) !== stable(b[key])) : [a ? 'removed' : 'added']});
    }
    return {ok: !differences.length && !frameDifferences.length, changed: differences.length + frameDifferences.length, differences,
        frames: frameDifferences};
};

/** 单独重印一段和整页里切出来的那一段是不是同一份文本（代码模式靠「只重印变了的那段」更新文本，两者必须一致） */
export const segmentPrintMatchesPage = (source: CheckSource, page: PrintedPage, topId: string, options: PrintOptions = CODE_MODE_PRINT): boolean => {
    const segment = page.segments.find(item => item.kind === 'script' && item.topId === topId);
    const alone = printSegmentOf(source, page, topId, {procedures: source.compile?.procedureBlocks, ...options});
    return !!segment && !!alone && alone.text === page.text.slice(segment.start, segment.end);
};
