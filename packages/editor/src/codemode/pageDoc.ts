/**
 * 一页积木的代码文档：Monaco model + 段表。
 *
 * 积木是唯一的真相，文本是它按「一段脚本一段文本」对出来的投影。这里记着每一段在文本里的位置（Monaco 的跟踪范围，
 * 文本怎么改它自己跟着挪）和那一刻这段积木的指纹。
 *
 * 两个方向：
 *  - 积木 → 文本（`refresh()`）：重算指纹比出哪几段变了，只重印那几段、只替换那几段的文本。没变的段一个字不动。
 *  - 文本 → 积木（`flush()`）：用户停手后，把文本和段表对一遍（`scan.ts`），文本和上次一致时不一样的段各自编译
 *    （`dsl/segments` 的 `compileSegment`，带着这段原来的积木当底），编过的写进 VM（`applyDelta.ts`，只动这一段的子树），
 *    没编过的留着上一次的积木、挂上诊断。没碰过的段根本不进编译器。
 *
 * 两边同时改了同一段：按行三方合并（`merge.ts`），并不了就在这一段上挂「冲突」，等人选。
 * 自己刚写进 VM 的改动会再从 VM 的事件绕回来：那时指纹已经对上了，`refresh()` 什么都不做，用户的排版原样留着。
 *
 * 一页一个文档，几个窗口看同一页时共用（`acquireDoc` / `releaseDoc`）。文档自己不听 VM 事件，由 `watch.ts` 来叫 `refresh()`。
 */
import type {editor as MonacoEditor, IPosition, IRange} from 'monaco-editor';
import {dslTokens} from '@/dsl/parser';
import {planTargetMove, type TargetMovePair} from './targetMovePlan';
import {createCrossTargetMoveHost, prepareCrossTargetMove, type CrossTargetMoveLanding, type CrossTargetMoveAdoption} from './crossTargetMove';
import {isRestoringCodeMoveSource, planExpressionMove, planStatementMove, registerMoveBackend, type MoveRequest, type MoveSnapshot, type PreparedMove} from './moveTransaction';
import {t} from '@/i18n';
import {targetById} from '@/vm/engine';
import type {SourceMapEntry} from '@/dsl/compiler';
import type {Diagnostic} from '@/dsl/parser';
import {fingerprintSegmentsOf} from '../dsl/segmentBatch';
import {compileSegment, hashSegment, hashText, pageScripts, prepareSegmentComments, printPage, printSegmentOf, segmentBlocks, splitSegments,
    type PrintedPage, type SegmentCompileResult} from '@/dsl/segments';
import {checkSegment, selfCheckPage, type CheckSource, type PageCheck, type SegmentCheck} from '@/dsl/selfcheck';
import type {BlockTable, CommentTable} from '@/dsl/blocks';
import {diffEdits} from '@/files/textDiff';
import {toast} from '@/ui/toast';
import {canApplyCode} from './collaboration';
import {checkSourceSignature, startLargeCheckBatch} from './checkWorker';
import {declarationText} from './declarationText';
import {startLargeCompile} from './compileWorker';
import {printLargePage} from './printWorker';
import {printSourceSignature} from './printSnapshot';
import {landSegments, type SegmentJob} from './applyDelta';
import {prepareProcedureBackend, type PreparedProcedureBackend, type ProcedureBackendLanding, type ProcedureModelAdoption} from './procedureBackend';
import {probeProcedureHistory, startsProcedureHistoryReplay, walkProcedureHistory, restoreProcedureHistory,
    procedureHistoryFits, type ProcedureHistory} from './procedureUnion';
import {draftPlaceOf, loadDrafts, saveDrafts, type Draft as StoredDraft} from './drafts';
import {DSL_LANGUAGE} from './language';
import {merge3} from './merge';
import {describeDiagnostic, diagnosticDetail} from './messages';
import {editBlockedBy, scanSegments, shiftAnchors, trimSpan, type Region} from './scan';
import {checkPrintOptions, declarationSignature, sourceOf, viewPrintOptions} from './source';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Monaco = typeof import('monaco-editor');

export type SegmentKind = 'decl' | 'script' | 'frame' | 'note';

/**
 * 一段现在的状态：
 *  - `synced`   文本和积木一致；
 *  - `dirty`    改过，还没应用；
 *  - `error`    改过，没编过（或者没能写进去）：积木停在上一次成功的样子；
 *  - `conflict` 我改过，积木那边也改了，合并不了；
 *  - `readonly` 不能在代码里改（声明区、游离注释、代码框、往返自检没过的脚本）。
 */
export type SegmentState = 'synced' | 'dirty' | 'error' | 'conflict' | 'readonly';

/** 段上的一条诊断。位置相对这一段：第几行（1 起）、第几列（第一行的列从段的起点算） */
export interface SegmentDiagnostic {
    line: number;
    column: number;
    code: string;
    severity: 'error' | 'warning';
    /** 界面上的一句短话 */
    message: string;
    /** 悬停里的全文（短话、编译器原文、建议） */
    detail: string;
    /** 编译器给的修改建议（原文） */
    fix?: string;
}

/** 文档里的一段 */
export interface DocSegment {
    /** 这一段的身份：`种类:顶层 id`（脚本是顶层积木 id，代码框是框 id，游离注释是注释 id，声明区是空的）；新写的、还没有积木的是 `new:序号` */
    readonly key: string;
    readonly kind: SegmentKind;
    readonly topId: string | null;
    /** 脚本在代码框里时，那个框的 id */
    frameId?: string;
    /** 上一次和积木一致时这段积木的指纹 */
    hash: string;
    /** 上一次和积木一致时这段的文本（代码框的含它里面的脚本）。用户写的排版原样留着，所以不一定是打印器的写法 */
    text: string;
    /** 那一刻打印器打出来的写法；和 text 一样时不记 */
    canon?: string;
    /** 语句 ↔ 积木，偏移相对这一段的开头 */
    map: SourceMapEntry[];
    /** 有积木写不成文本（缺扩展、同一块被两处引用、嵌套太深）：这一段的文本里对应的位置是 `_` */
    problems?: {missing: string[]; shared: string[]; tooDeep?: boolean};
    /** 往返自检的结论；还没查到这一段（或者它刚变过）时没有 */
    check?: SegmentCheck;
    /** Monaco 里跟踪这一段范围的装饰 id：这一段在，它就不换 */
    readonly decoration: string;
    /** 新写的脚本，还没有积木 */
    fresh?: boolean;
    /** 上一次编译这一段的诊断 */
    diagnostics?: SegmentDiagnostic[];
    /** 上一次没编过（或没写进去）的那份文本：文本没再变就不重编 */
    failed?: string;
    /** 冲突：积木那边现在的样子 */
    conflict?: {text: string; hash: string; map: SourceMapEntry[]};
    /** 文本被删空了：下一次应用时删掉这段脚本 */
    gone?: boolean;
    /** 代码框：它自己的那些字（开头、脚本之间、结尾），按先后。这些字在代码里不能改 */
    pieces?: string[];
}

export interface RefreshResult {
    /**
     * 这次是怎么更新的：`none` 什么都没变；`segments` 只重印了变了的几段脚本；`page` 重印了整页再按段对
     * （有段增删、声明变了、代码框变了）；`reset` 整篇换掉（上一次打印失败、段表对不上）。
     */
    path: 'none' | 'segments' | 'page' | 'reset';
    /** 文本被换掉的段 */
    changed: string[];
    added: string[];
    removed: string[];
    /** 发给 Monaco 的编辑数 */
    edits: number;
}

/** 文档的同步状态，状态栏和切回积木时的提示条用 */
export interface DocStatus {
    /** `pending`：有输入，还没到应用的时候；`unapplied`：有段没应用上（出错 / 冲突）；`synced`：都一致 */
    phase: 'synced' | 'pending' | 'unapplied';
    /** 没应用上的段，按文本里的先后 */
    unapplied: Array<{key: string; state: 'error' | 'conflict' | 'dirty'; line: number; message: string}>;
    scripts: number;
    readonly: number;
}

export interface FlushResult {
    /** 写进积木的段数 */
    applied: number;
    /** 没编过 / 没写进去的段数 */
    failed: number;
    /** 这次删掉的脚本数 */
    deleted: number;
}

type Listener = (result: RefreshResult) => void;

interface Draft {
    key: string;
    kind: SegmentKind;
    topId: string | null;
    frameId?: string;
    hash: string;
    text: string;
    map: SourceMapEntry[];
    problems?: DocSegment['problems'];
    /** 在整页文本里的位置 */
    start: number;
    end: number;
}

/** 顶层的一块：声明区、不在框里的脚本、游离注释各自一块；代码框连同它里面的脚本是一块 */
interface Piece<T> {head: T; children: T[]}

interface Edit {
    start: number;
    end: number;
    text: string;
    /** 这次编辑写进去的文本里，哪些段落在哪（偏移相对写进去的文本） */
    places: Array<{segment: DocSegment; offset: number; length: number}>;
}

/** 一次「不是用户打的字」的写入：积木那边改了、把只读的地方恢复原样。用户按撤销时跳过它（见 afterUndo） */
interface ExternalWrite {
    /** 写之前、之后 model 的 alternativeVersionId：撤销 / 重做回到某个版本时靠它认出刚撤掉的是哪一次写入 */
    before: number;
    after: number;
    /** 这次写入之后各段该有的文本 */
    items: Array<{key: string; text: string}>;
    /** 这次写入增删了段（别处新建 / 删除了脚本）：撤销跳不过去，见 afterUndo */
    structural?: boolean;
}

/** 在代码里删掉的脚本：同一份文本再出现（撤销、剪切后粘贴到别处）时把原来的积木原样放回去，id 和位置都不变 */
interface Tomb {
    text: string;
    canon: string;
    topId: string;
    blocks: BlockTable;
    comments: CommentTable;
}

const keyOf = (kind: SegmentKind, topId: string | null): string => `${kind}:${topId ?? ''}`;
const canonOf = (segment: DocSegment): string => segment.canon ?? segment.text;
const clone = <T, >(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const moveTokens = dslTokens;
interface MoveSide {source: CheckSource; page: PrintedPage; compiled: SegmentCompileResult; roots: string[]; declarations: string}
interface LinkedMove {before: number; after: number; old: MoveSide; next: MoveSide; aborted?: boolean}
interface CrossMoveEntry {doc: PageDoc; before: number; after: number; old: MoveSide; next: MoveSide}
interface CrossMove {entries: CrossMoveEntry[]; old: MoveSnapshot; next: MoveSnapshot; aborted?: boolean; targetLanding?: CrossTargetMoveLanding; targetAdoption?: CrossTargetMoveAdoption}
interface ProcedureEntry {doc: PageDoc; before: number; after: number; history: ProcedureHistory; old: MoveSide; next?: MoveSide}
interface LinkedProcedure {entries: ProcedureEntry[]; landing?: ProcedureBackendLanding; adoption: ProcedureModelAdoption}

const draftsOf = (page: PrintedPage): Draft[] => {
    const drafts = page.segments.map((segment): Draft => ({
        key: keyOf(segment.kind, segment.topId), kind: segment.kind, topId: segment.topId,
        ...(segment.frameId ? {frameId: segment.frameId} : {}), hash: segment.hash,
        text: page.text.slice(segment.start, segment.end), map: [],
        ...(segment.problems ? {problems: segment.problems} : {}), start: segment.start, end: segment.end}));
    // 语句映射分给各段脚本：两边都按 start 排好了，脚本之间不重叠，走一遍就够
    const scripts = drafts.filter(draft => draft.kind === 'script');
    let index = 0;
    for (const entry of page.map) {
        while (index < scripts.length && scripts[index].end <= entry.start) index++;
        const script = scripts[index];
        if (script && entry.start >= script.start && entry.end <= script.end) {
            script.map.push({...entry, start: entry.start - script.start, end: entry.end - script.start});
        }
    }
    return drafts;
};

const piecesOf = <T extends {kind: SegmentKind; topId: string | null; frameId?: string}>(list: readonly T[]): Array<Piece<T>> => {
    const pieces: Array<Piece<T>> = [];
    const frames = new Map<string, Piece<T>>();
    for (const item of list) {
        const frame = item.kind === 'script' && item.frameId ? frames.get(item.frameId) : undefined;
        if (frame) {
            frame.children.push(item);
            continue;
        }
        const piece = {head: item, children: []};
        pieces.push(piece);
        if (item.kind === 'frame' && item.topId) frames.set(item.topId, piece);
    }
    return pieces;
};

/** 代码框自己的那些字：整块文本里去掉每段脚本之后剩下的几截（n 段脚本 → n + 1 截） */
const frameGaps = (text: string, start: number, children: ReadonlyArray<{start: number; end: number}>): string[] => {
    const gaps: string[] = [];
    let cursor = 0;
    for (const child of children) {
        gaps.push(text.slice(cursor, Math.max(cursor, child.start - start)));
        cursor = child.end - start;
    }
    gaps.push(text.slice(cursor));
    return gaps;
};

const freeNotes = (source: CheckSource): string => {
    const notes = Object.values(source.comments ?? {}).filter(note => !note.blockId);
    return notes.length ? hashText(JSON.stringify(notes)) : '';
};

const framesSignature = (source: CheckSource): string => {
    const frames = source.frames ?? {};
    return Object.keys(frames).length ? hashText(JSON.stringify(frames)) : '';
};

const hex = (text: string): string => Array.from(new TextEncoder().encode(text)).map(byte => byte.toString(16).padStart(2, '0')).join('');

/** 自检结论在界面上的一句话 */
export const describeCheck = (check: SegmentCheck): string => {
    if (check.status === 'ok') return '';
    if (check.reason === 'unprintable') {
        return check.category === 'unprintable missing' ? t('部分积木无法转换为代码：扩展未安装') :
            check.category === 'unprintable too-deep' ? t('嵌套层级过深，无法转换为代码') : t('部分积木无法转换为代码：积木表不一致');
    }
    return check.reason === 'compile-error' ? t('此代码无法还原为原积木') : t('此代码还原后与原积木不一致');
};

const unprintable = (segment: DocSegment): SegmentCheck => {
    const {missing, shared, tooDeep} = segment.problems as NonNullable<DocSegment['problems']>;
    return {topId: segment.topId as string, status: 'readonly', reason: 'unprintable',
        category: `unprintable ${missing.length ? 'missing' : shared.length ? 'shared' : 'too-deep'}`,
        detail: missing.length ? `not in the schema: ${missing.join(', ')}` : shared.length ?
            `referenced from two places: ${shared.join(', ')}` : tooDeep ? 'nested too deep to print' : ''};
};

const idle = (run: (remaining: () => number) => void): number => {
    const w = window as Any;
    if (typeof w.requestIdleCallback === 'function') {
        return w.requestIdleCallback((deadline: {timeRemaining: () => number}) => run(() => deadline.timeRemaining()), {timeout: 1500});
    }
    const started = performance.now();
    return window.setTimeout(() => run(() => Math.max(0, 12 - (performance.now() - started))), 60);
};

/** 停手多久之后把改动应用到积木 */
export const APPLY_DELAY_MS = 400;
/** 没应用的修改多久往浏览器里存一次 */
const DRAFT_INTERVAL_MS = 1000;
const MAX_TOMBS = 40;
const MAX_EXTERNAL = 200;
const MARKER_OWNER = 'gandi-dsl';

const stateListeners = new Set<() => void>();
/** 任何一份代码文档的同步状态变了（脏段数、出错、冲突）。切回积木时的提示条靠它 */
export const onCodeStateChanged = (fn: () => void): (() => void) => {
    stateListeners.add(fn);
    return () => {
        stateListeners.delete(fn);
    };
};

export class PageDoc {
    readonly model: MonacoEditor.ITextModel;
    /** 有几个视图挂着它（见 acquireDoc） */
    holders = 0;
    /** 积木那边有改动、而这时没有视图看着它：下次看到时先 refresh */
    stale = false;
    /** 整页打印不出来时的原因；这时文档里只有一行说明，段表是空的 */
    broken: string | null = null;
    /** 干了多少活（探针和排查用） */
    readonly stats = {refreshes: 0, pagePrints: 0, segmentPrints: 0, edits: 0, resets: 0, repaired: 0, checks: 0,
        flushes: 0, compiles: 0, landed: 0, merges: 0, conflicts: 0, healed: 0};
    /** 上一次写进积木时停掉的线程数（探针看运行中编辑的行为） */
    lastStopped = 0;

    private list: DocSegment[] = [];
    private byKey = new Map<string, DocSegment>();
    /** 上一次整页打印：重印单段时名字照它的来 */
    private printed: PrintedPage | null = null;
    private declarations = '';
    private frames = '';
    private notes = '';
    private marks: string[] = [];
    private listeners = new Set<Listener>();
    private willExternalListeners = new Set<() => void>();
    private didExternalListeners = new Set<(version: number) => void>();
    private checkListeners = new Set<() => void>();
    private editListeners = new Set<() => void>();
    private viewers = new Set<() => boolean>();
    private checking = 0;
    private largeCompiles = new Map<DocSegment, {revision: number; text: string; declarations: string; context: string;
        cancel: () => void; result?: SegmentCompileResult | null}>();
    /** NEW-signature peer results belong to the signature owner, never to a peer's ordinary flush. */
    private procedureCompiles = new Map<DocSegment, {doc: PageDoc; revision: number; ownerRevision: number;
        text: string; context: string; cancel: () => void; result?: SegmentCompileResult | null}>();
    private procedureLocalResults = new Map<DocSegment, {text: string; context: string; result: SegmentCompileResult}>();
    private largeCheck: {cancel: () => void; revision: number} | null = null;
    private checkRun: {revision: number; source: CheckSource; declarations: string; texts: Map<string, string>} | null = null;
    private revision = 0;
    private disposed = false;

    /** 自己正在写 model：这期间的内容变化不是用户打的字 */
    private writing = 0;
    /** 有还没处理的用户输入 */
    private touched = false;
    private applyTimer = 0;
    private flushing = false;
    private external: ExternalWrite[] = [];
    private crossed: ExternalWrite[] = [];
    private freshCounter = 0;
    private tombs: Tomb[] = [];
    /** 不许改的地方，按上一次内容变化之后的偏移。下一次内容变化时拿它判断这次编辑有没有伸进去 */
    private regionCache: Region[] = [];
    private editable = true;
    private draftTimer = 0;
    private draftSignature = '';
    private draftsLoaded = false;
    private readonly draftPlace: ReturnType<typeof draftPlaceOf>;
    private readonly draftLoad: Promise<void>;
    private draftSaving: Promise<void> = Promise.resolve();
    private contentListener: {dispose: () => void} | null = null;
    private unregisterMove: (() => void) | null = null;
    private moving = false;
    private linkedMoves: LinkedMove[] = [];
    private crossMoves: CrossMove[] = [];
    private linkedProcedures: LinkedProcedure[] = [];
    get isDisposed(): boolean {return this.disposed || this.model.isDisposed();}
    /** Native linked undo needs every participating model even when its views close. */
    get retainedByMove(): boolean {return this.crossMoves.length > 0 || this.linkedProcedures.length > 0;}

    constructor(private readonly monaco: Monaco, readonly targetId: string, readonly pageId: string,
        initial?: {source: CheckSource; page?: PrintedPage}) {
        const uri = monaco.Uri.from({scheme: 'gandi-codemode', path: `/${hex(targetId)}/${hex(pageId)}.gdsl`});
        const existing = monaco.editor.getModel(uri);
        if (existing && !existing.isDisposed()) throw new Error('codemode model ownership collision: live model already exists');
        this.model = monaco.editor.createModel('', DSL_LANGUAGE, uri);
        this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
        this.model.updateOptions({insertSpaces: true, tabSize: 4, indentSize: 4, trimAutoWhitespace: true});
        this.rebuild(initial?.source, initial?.page);
        this.draftPlace = draftPlaceOf(targetId, pageId);
        this.contentListener = this.model.onDidChangeContent(event => this.onContent(event));
        this.draftLoad = this.loadStoredDrafts();
        if (typeof registerMoveBackend === 'function') {
            this.unregisterMove = registerMoveBackend(this, {prepare: request => this.prepareMove(request)});
        }
    }

    /** Stage source authority before capture; callers must release the staging holder on cancel/drop.
     * Large-page workers and persisted draft restoration finish here, never in the synchronous backend. */
    async preloadMoveSource(pageId: string, signal?: AbortSignal, sourceTargetId = this.targetId): Promise<() => void> {
        const source = await acquireDocAsync(this.monaco, sourceTargetId, pageId, signal);
        try {
            await source.draftLoad;
            if (signal?.aborted) throw new DOMException('Move was cancelled', 'AbortError');
            let released = false;
            return () => {if (!released) {released = true; releaseDoc(source);}};
        } catch (error) {releaseDoc(source); throw error;}
    }

    /* 读 -------------------------------------------------------------------- */

    /** 段表，按文本里的先后；代码框排在它里面的脚本前面 */
    get segments(): readonly DocSegment[] {
        return this.list;
    }

    /** 脚本段的个数（新写的、还没有积木的不算） */
    get scriptCount(): number {
        let count = 0;
        for (const segment of this.list) if (segment.kind === 'script' && segment.topId) count++;
        return count;
    }

    segmentOf(key: string): DocSegment | null {
        return this.byKey.get(key) ?? null;
    }

    /** 顶层积木 id → 那段脚本 */
    scriptOf(topId: string): DocSegment | null {
        return this.byKey.get(keyOf('script', topId)) ?? null;
    }

    /** 这一段现在在文本里的范围 */
    rangeOf(segment: DocSegment): IRange | null {
        return this.model.getDecorationRange(segment.decoration);
    }

    /** 这一段现在的文本 */
    textOf(segment: DocSegment): string {
        const range = this.rangeOf(segment);
        return range ? this.model.getValueInRange(range) : '';
    }

    /** 这个位置落在哪一段里；落在代码框里的脚本上时给的是脚本，不是框。段与段之间的空行不属于任何一段 */
    segmentAt(position: IPosition): DocSegment | null {
        let found: DocSegment | null = null;
        for (const segment of this.list) {
            const range = this.rangeOf(segment);
            if (!range) continue;
            if (range.startLineNumber > position.lineNumber) break;
            if (this.monaco.Range.containsPosition(range, position)) found = segment;
        }
        return found;
    }

    /** 这个位置上的语句是哪块积木（语句级：落在一条语句里就是它；不在任何语句里是 null） */
    blockAt(position: IPosition): string | null {
        const segment = this.segmentAt(position);
        const range = segment && this.rangeOf(segment);
        if (!segment || !range || segment.kind !== 'script') return null;
        const offset = this.model.getOffsetAt(position) - this.model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn});
        let best: SourceMapEntry | null = null;
        for (const entry of segment.map) {
            if (entry.start <= offset && offset <= entry.end && (!best || entry.end - entry.start <= best.end - best.start)) best = entry;
        }
        return best?.id ?? null;
    }

    /** 这段脚本的自检结论（进入代码视图后在空闲时间里查，没查到时是 null） */
    checkOf(topId: string): SegmentCheck | null {
        return this.scriptOf(topId)?.check ?? null;
    }

    /** 立刻把这一页整个自检一遍（不分片，开发时用；平时的结论看各段的 check） */
    selfCheck(): PageCheck | null {
        const source = sourceOf(this.targetId, this.pageId);
        return source ? selfCheckPage(source, checkPrintOptions(source)) : null;
    }

    get isEditable(): boolean {return this.editable;}

    /** A watcher must retain events while atomic model/VM adoption suppresses refresh. */
    get isRefreshDeferred(): boolean {return this.moving;}

    /** Public action guard: view editability and per-segment safety are both required. */
    canEditSegment(segment: DocSegment): boolean {
        return this.editable && this.list.includes(segment) && !segment.gone && !this.lockedReason(segment);
    }

    /** 这一段为什么不能在代码里改；能改是 null */
    lockedReason(segment: DocSegment): string | null {
        if (segment.kind === 'decl') return t('声明区由积木中的变量决定，无法在此处修改');
        if (segment.kind === 'note') return t('游离注释需在积木视图中修改');
        if (segment.kind === 'frame') return t('代码框的标题和范围需在积木视图中修改');
        if (!canApplyCode(this.targetId, this.pageId, segment.topId ?? false)) return t('没有编辑积木的权限，代码只读');
        if (segment.fresh) return null;
        const check = segment.problems ? unprintable(segment) : segment.check;
        return check?.status === 'readonly' ? describeCheck(check) : null;
    }

    stateOf(segment: DocSegment): SegmentState {
        if (this.lockedReason(segment)) return 'readonly';
        if (segment.conflict) return 'conflict';
        return this.stateFromText(segment, this.textOf(segment));
    }

    /** Only after the caller's current permission/self-check guard; never caches authority. */
    private stateFromText(segment: DocSegment, text: string): SegmentState {
        if (segment.conflict) return 'conflict';
        if (segment.gone) return 'dirty';
        if (segment.failed !== undefined && segment.failed === text) return 'error';
        return text === segment.text ? 'synced' : 'dirty';
    }

    /** 状态栏、提示条看的汇总 */
    status(): DocStatus {
        const unapplied: DocStatus['unapplied'] = [];
        let readonly = 0;
        let readonlyPending = false;
        for (const segment of this.list) {
            if (segment.kind !== 'script') continue;
            let state = this.stateOf(segment);
            if (state === 'readonly') {
                readonly++;
                // Read-only is an authority gate, not proof that local text was applied.
                state = this.stateFromText(segment, this.textOf(segment));
                if (state !== 'synced') readonlyPending = true;
            }
            if (state === 'synced') continue;
            const range = this.rangeOf(segment);
            const first = segment.diagnostics?.find(item => item.severity === 'error');
            unapplied.push({key: segment.key, state: state as 'error' | 'conflict' | 'dirty',
                line: (range?.startLineNumber ?? 1) + (first ? first.line - 1 : 0),
                message: state === 'conflict' ? t('此脚本已在别处被修改') : first?.message ?? ''});
        }
        const pending = !readonlyPending && this.editable && (this.touched || this.applyTimer);
        return {phase: pending ? 'pending' : unapplied.length ? 'unapplied' : 'synced',
            unapplied, scripts: this.scriptCount, readonly};
    }

    /** 还没应用到积木的段数（出错、冲突、改了还没应用的） */
    get unappliedCount(): number {
        let count = 0;
        for (const segment of this.list) {
            if (segment.kind !== 'script') continue;
            // Count unapplied facts without traversing permission or self-check authority.
            const state = this.stateFromText(segment, this.textOf(segment));
            if (state === 'error' || state === 'conflict' || state === 'dirty') count++;
        }
        return count;
    }

    /** 这一页的草稿是不是已经从浏览器里读回来了（探针等它） */
    get draftsReady(): boolean {
        return this.draftsLoaded;
    }

    /* 订阅 ------------------------------------------------------------------ */

    /** 段表变了（文本被换、有段增删） */
    onSegmentsChanged(fn: Listener): () => void {
        this.listeners.add(fn);
        return () => {
            this.listeners.delete(fn);
        };
    }

    /** Bracket external refresh adoption before maps/ranges change and after changed(). */
    onWillExternalUpdate(fn: () => void): () => void {
        this.willExternalListeners.add(fn);
        return () => {this.willExternalListeners.delete(fn);};
    }

    onDidExternalUpdate(fn: (version: number) => void): () => void {
        this.didExternalListeners.add(fn);
        return () => {this.didExternalListeners.delete(fn);};
    }

    onChecksChanged(fn: () => void): () => void {
        this.checkListeners.add(fn);
        return () => {
            this.checkListeners.delete(fn);
        };
    }

    /** 同步状态变了（有输入、应用完了、出错、冲突、丢弃） */
    onStateChanged(fn: () => void): () => void {
        this.editListeners.add(fn);
        return () => {
            this.editListeners.delete(fn);
        };
    }

    /** 视图登记「我现在看得见吗」：没有一个视图看得见时，积木的改动只记一笔，不重印 */
    watchedBy(visible: () => boolean): () => void {
        this.viewers.add(visible);
        return () => {
            this.viewers.delete(visible);
        };
    }

    get visible(): boolean {
        for (const visible of this.viewers) if (visible()) return true;
        return false;
    }

    /** 声明区的签名对得上吗（协作里别人改变量名只来一条 targetsUpdate，用它判断要不要 refresh） */
    declarationsCurrent(): boolean {
        return declarationSignature(this.targetId) === this.declarations;
    }

    /** 没有改积木的权限时整份只读：文本改了也不应用 */
    setEditable(editable: boolean): void {
        if (this.editable === editable) return;
        this.editable = editable;
        if (!editable) {
            // 撤权只暂停写入，不清掉用户尚未应用的字；新插入的脚本也先纳入草稿。
            window.clearTimeout(this.applyTimer);
            this.applyTimer = 0;
            this.scan();
            this.queueDrafts();
        } else if (this.touched || this.unappliedCount > 0) {
            this.touch();
        }
        this.notifyState();
    }

    /** Awareness may change a segment lease without changing VM/text revisions. */
    refreshLocks(): void {
        this.renderMarks(true);
        if (this.editable && !this.applyTimer && (this.touched || this.unappliedCount > 0)) {
            this.applyTimer = window.setTimeout(() => { this.applyTimer = 0; this.flush(); }, APPLY_DELAY_MS);
        }
    }

    private notifyState(): void {
        for (const listener of this.editListeners) listener();
        for (const listener of stateListeners) listener();
    }

    /* 跟着积木更新 ---------------------------------------------------------- */

    /** 文档里有只在本地的东西吗：改了没应用的、新写的、冲突的，或者用户排过版的段（文本不是打印器的写法） */
    private get hasLocal(): boolean {
        for (const segment of this.list) {
            if (segment.fresh || segment.conflict || segment.gone || segment.canon !== undefined) return true;
            if (segment.kind === 'script' && this.textOf(segment) !== segment.text) return true;
        }
        return false;
    }

    // One bounded snapshot of scan inputs, not a VM hash/authority cache. Never reuse on time alone.
    private refreshScan?: {version: number; tracked: Array<{segment: DocSegment; key: string; kind: SegmentKind; text: string; fresh?: boolean;
        gone?: boolean; frameId?: string; start?: number; end?: number}>};

    /**
     * 积木那边可能改了：比出哪几段变了，只换那几段的文本。
     * `full` 跳过「只重印变了的脚本」那条近路（积木定义变了：指纹没变，打印出来的文本也可能不一样）。
     */
    refresh(options: {full?: boolean; roots?: ReadonlySet<string>} = {}): RefreshResult {
        const none: RefreshResult = {path: 'none', changed: [], added: [], removed: [], edits: 0};
        // Capture precedes Blockly unplug; transient detach is not an external edit.
        if (this.disposed || this.moving || isRestoringCodeMoveSource(this.targetId, this.pageId)) return none;
        for (const listener of this.willExternalListeners) {try {listener();} catch { /* A view cannot abort refresh. */ }}
        try {
            this.stale = false;
            this.stats.refreshes++;
            let result: RefreshResult;
            try {
                const source = sourceOf(this.targetId, this.pageId);
                if (!source) return none;
                // 变量表变了（建了变量、改了名）、积木定义变了：之前没编过的段可能现在能编了，重新试
                const retry = options.full || declarationSignature(this.targetId) !== this.declarations;
                if (this.broken === null && this.printed) {
                    const cached = this.refreshScan;
                    const version = this.model.getVersionId();
                    const current = cached?.version === version && cached.tracked.length === this.list.length &&
                        cached.tracked.every((item, index) => {
                            const segment = this.list[index];
                            if (item.segment !== segment || item.key !== segment.key || item.kind !== segment.kind ||
                                item.text !== segment.text || item.fresh !== segment.fresh ||
                                item.gone !== segment.gone || item.frameId !== segment.frameId) return false;
                            const at = this.offsetsOf(segment);
                            return item.start === at?.start && item.end === at?.end;
                        });
                    if (!current) {
                        // Decoration/segment changes without a model edit also invalidate the scan.
                        // Clear first: a failed scan must never validate a later refresh.
                        this.refreshScan = undefined;
                        this.scan();
                        this.refreshScan = {version: this.model.getVersionId(), tracked: this.list.map(segment => {
                            const at = this.offsetsOf(segment);
                            return {segment, key: segment.key, kind: segment.kind, text: segment.text, fresh: segment.fresh, gone: segment.gone,
                                frameId: segment.frameId, start: at?.start, end: at?.end};
                        })};
                    }
                }
                result = (this.broken === null && !options.full ? this.refreshSegments(source, options.roots, !retry) : null) ??
                    (this.broken === null && this.printed ? (this.hasLocal ? this.refreshStructure(source) : this.refreshPage(source)) :
                        this.rebuildKeeping(source));
                if (retry) this.retryFailed();
            } catch (error) {
                result = this.fail(error);
            }
            if (result.path !== 'none') this.changed(result);
            return result;
        } finally {
            const version = this.model.getVersionId();
            for (const listener of this.didExternalListeners) {try {listener(version);} catch { /* Isolate each view. */ }}
        }
    }

    /**
     * 积木那边这一段变成了 theirs。没在改的段：换成新文本。正在改的段：三方合并，并得了就写进去（还是脏的，等着应用），
     * 并不了就挂上冲突，文本不动。返回要写的编辑（不用写是 null）。
     */
    private incoming(segment: DocSegment, at: {start: number; end: number}, theirs: {text: string; hash: string; map: SourceMapEntry[];
        problems?: DocSegment['problems']}, changed: string[], records: ExternalWrite['items']): Edit | null {
        const current = this.model.getValueInRange(this.rangeAt(at.start, at.end));
        const dirty = segment.kind === 'script' && (current !== segment.text || !!segment.conflict);
        const adopt = (): void => {
            segment.hash = theirs.hash;
            segment.problems = theirs.problems;
            segment.check = undefined;
        };
        if (!dirty) {
            adopt();
            if (theirs.text === canonOf(segment) && current === segment.text) return null;
            segment.text = theirs.text;
            segment.canon = undefined;
            segment.map = theirs.map;
            segment.diagnostics = undefined;
            segment.failed = undefined;
            if (theirs.text === current) return null;
            changed.push(segment.key);
            records.push({key: segment.key, text: theirs.text});
            return {start: at.start, end: at.end, text: theirs.text, places: [{segment, offset: 0, length: theirs.text.length}]};
        }
        // 写法没变（只是积木的位置、被盖住的值之类变了，或者那边又改回去了）：我的文本接着改，指纹换成新的
        if (theirs.text === canonOf(segment)) {
            adopt();
            segment.conflict = undefined;
            return null;
        }
        const merged = merge3(canonOf(segment), current, theirs.text);
        if (merged.conflict) {
            this.stats.conflicts++;
            segment.conflict = {text: theirs.text, hash: theirs.hash, map: theirs.map};
            segment.problems = theirs.problems;
            return null;
        }
        this.stats.merges++;
        adopt();
        segment.conflict = undefined;
        segment.text = theirs.text;
        segment.canon = undefined;
        segment.map = theirs.map;
        segment.failed = undefined;
        segment.diagnostics = undefined;
        // 合并出来的文本和积木不一样：还是脏的，等下一次应用
        this.touch();
        if (merged.text === current) return null;
        changed.push(segment.key);
        records.push({key: segment.key, text: merged.text});
        return {start: at.start, end: at.end, text: merged.text, places: [{segment, offset: 0, length: merged.text.length}]};
    }

    /** 近路：段没有增删，声明、代码框、游离注释都没变 —— 只重印指纹变了的那几段脚本 */
    private refreshSegments(source: CheckSource, affectedRoots?: ReadonlySet<string>, deferRegionsToChanged = false): RefreshResult | null {
        const printed = this.printed;
        if (!printed) return null;
        if (declarationSignature(this.targetId) !== this.declarations || framesSignature(source) !== this.frames ||
            freeNotes(source) !== this.notes) return null;
        const roots = pageScripts(source.blocks);
        if (roots.length !== this.scriptCount || roots.some(root => !this.byKey.has(keyOf('script', root.id)))) return null;
        // Hints are only valid for existing page roots after all structural guards passed.
        const knownRoots = new Set(roots.map(root => root.id));
        const scoped = affectedRoots?.size && [...affectedRoots].every(id => knownRoots.has(id)) ? affectedRoots : undefined;
        const comments = source.comments ?? {};
        // VM comment tables mutate in place: share only within this synchronous source operation.
        const commentIndex = prepareSegmentComments(comments);
        const options = {...viewPrintOptions(source), commentIndex};
        const stale: Array<{segment: DocSegment; script: ReturnType<typeof printSegmentOf>}> = [];
        const candidates = this.list.filter(segment => segment.kind === 'script' && !!segment.topId &&
            (!scoped || scoped.has(segment.topId)));
        const requests = candidates.map(segment => ({topId: segment.topId!, previousHash: segment.conflict?.hash ?? segment.hash}));
        const results = fingerprintSegmentsOf(source, printed, requests, options);
        for (let index = 0; index < candidates.length; index++) {
            if (results[index].hash !== requests[index].previousHash) {
                stale.push({segment: candidates[index], script: results[index].script});
            }
        }
        if (!stale.length) return {path: 'none', changed: [], added: [], removed: [], edits: 0};
        const edits: Edit[] = [];
        const changed: string[] = [];
        const records: ExternalWrite['items'] = [];
        // Only stale framed scripts can need frame-text maintenance. Snapshot before incoming/touch
        // callbacks, as before, but do not read every script for an unframed refresh.
        const loose = stale.some(({segment}) => {
            const frame = segment.frameId ? this.byKey.get(keyOf('frame', segment.frameId)) : undefined;
            return !!frame && !!this.offsetsOf(frame);
        }) && this.hasLocal;
        const todo: Array<() => void> = [];
        for (const {segment, script} of stale) {
            this.stats.segmentPrints++;
            // 这段用到了声明区里还没有的名字：声明区也要动，交给整页那条路
            if (!script || script.declarations.some(item => printed.identifiers[item.id] !== item.identifier)) return null;
            const at = this.offsetsOf(segment);
            if (!at) return null;
            todo.push(() => {
                const before = segment.text;
                const edit = this.incoming(segment, at, script, changed, records);
                if (edit) edits.push(edit);
                // 代码框记着的是整块的文本：里面这一段换了，它的也跟着换（文档里有本地改动时框的文本不再逐字维护，见 heal）
                const frame = segment.frameId ? this.byKey.get(keyOf('frame', segment.frameId)) : undefined;
                const frameAt = frame && this.offsetsOf(frame);
                if (frame && frameAt && edit && !loose && edit.text === segment.text) {
                    const inner = at.start - frameAt.start;
                    frame.text = frame.text.slice(0, inner) + edit.text + frame.text.slice(inner + before.length);
                }
            });
        }
        // 先按改之前的位置把代码框的文本算好，再动 model。从后往前：同一个框里换了几段时，前面的偏移才不受后面的影响
        todo.reverse().forEach(run => run());
        // The refresh caller opts in only when retryFailed() cannot publish between this
        // return and changed(). No external work follows commit here; changed recomputes
        // regions using fresh locks after all native write/repair callbacks have run.
        this.commit(edits, 'sync', records, false, deferRegionsToChanged);
        return {path: 'segments', changed, added: [], removed: [], edits: edits.length};
    }

    /** 整页重印，再按段对：留下的段照原来的先后，新的段插在它前一段后面，没了的段删掉，变了的段换文本 */
    private refreshPage(source: CheckSource): RefreshResult {
        const page = printPage(source, viewPrintOptions(source));
        this.stats.pagePrints++;
        const drafts = draftsOf(page);
        const fresh = piecesOf(drafts);
        const old = piecesOf(this.list);
        const freshByKey = new Map(fresh.map(piece => [piece.head.key, piece]));
        const oldByKey = new Map(old.map(piece => [piece.head.key, piece]));
        const edits: Edit[] = [];
        const result: RefreshResult = {path: 'page', changed: [], added: [], removed: [], edits: 0};
        const dropped: DocSegment[] = [];
        const made: Array<{draft: Draft; holder: {segment?: DocSegment}}> = [];
        /** 草稿 → 待建的段（装饰要等编辑落地之后才知道范围，先占个位） */
        const pending = (draft: Draft): {segment?: DocSegment} => {
            const holder: {segment?: DocSegment} = {};
            made.push({draft, holder});
            return holder;
        };
        const later: Array<{edit: Edit; holders: Array<{holder: {segment?: DocSegment}; offset: number; length: number}>}> = [];
        const insert = (edit: Edit, pieces: Array<Piece<Draft>>, lead: string, tail: string, joint: string): void => {
            const holders: Array<{holder: {segment?: DocSegment}; offset: number; length: number}> = [];
            let text = lead;
            pieces.forEach((piece, index) => {
                if (index) text += joint;
                const base = text.length;
                for (const draft of [piece.head, ...piece.children]) {
                    holders.push({holder: pending(draft), offset: base + draft.start - piece.head.start, length: draft.end - draft.start});
                    result.added.push(draft.key);
                }
                text += piece.head.text;
            });
            edit.text = text + tail;
            later.push({edit, holders});
        };

        // 新的先后：留下的照旧，新的块插在「新打印里它前面那一块」的后面
        const kept = old.filter(piece => freshByKey.has(piece.head.key));
        const order: Array<{old?: Piece<DocSegment>; fresh: Piece<Draft>}> = kept.map(piece =>
            ({old: piece, fresh: freshByKey.get(piece.head.key) as Piece<Draft>}));
        let previous: string | null = null;
        for (const piece of fresh) {
            if (!oldByKey.has(piece.head.key)) {
                const after = previous === null ? -1 : order.findIndex(item => item.fresh.head.key === previous);
                order.splice(after + 1, 0, {fresh: piece});
            }
            previous = piece.head.key;
        }

        // 留下的块之间的空当：原来夹着的块删掉，新来的块写进去
        const removedBefore = new Map<string | null, Array<Piece<DocSegment>>>();
        let anchor: string | null = null;
        for (const piece of old) {
            if (freshByKey.has(piece.head.key)) {
                anchor = piece.head.key;
                continue;
            }
            removedBefore.set(anchor, [...(removedBefore.get(anchor) ?? []), piece]);
            for (const segment of [piece.head, ...piece.children]) {
                dropped.push(segment);
                result.removed.push(segment.key);
            }
        }
        const length = this.model.getValueLength();
        if (!kept.length) {
            const added = order.map(item => item.fresh);
            if (length || added.length) {
                const edit: Edit = {start: 0, end: length, text: '', places: []};
                insert(edit, added, '', added.length ? '\n' : '', '\n\n');
                edits.push(edit);
            }
        } else {
            let index = 0;
            let last: Piece<DocSegment> | null = null;
            const gap = (next: Piece<DocSegment> | null, added: Array<Piece<Draft>>): void => {
                const removed = removedBefore.get(last ? last.head.key : null) ?? [];
                if (!removed.length && !added.length) return;
                const lastAt = last && this.offsetsOf(last.head);
                const nextAt = next && this.offsetsOf(next.head);
                const firstGone = removed.length ? this.offsetsOf(removed[0].head) : null;
                const lastGone = removed.length ? this.offsetsOf(removed[removed.length - 1].head) : null;
                if (lastAt) {
                    // 接在前一块后面：`\n\n新块`；夹着的旧块连同它们前面的空行一起换掉
                    const edit: Edit = {start: lastAt.end, end: lastGone ? lastGone.end : lastAt.end, text: '', places: []};
                    insert(edit, added, added.length ? '\n\n' : '', '', '\n\n');
                    edits.push(edit);
                } else if (nextAt) {
                    // 排在最前面：`新块\n\n`
                    const edit: Edit = {start: firstGone ? firstGone.start : nextAt.start, end: nextAt.start, text: '', places: []};
                    insert(edit, added, '', added.length ? '\n\n' : '', '\n\n');
                    edits.push(edit);
                }
            };
            while (index <= order.length) {
                const added: Array<Piece<Draft>> = [];
                while (index < order.length && !order[index].old) added.push(order[index++].fresh);
                const next = index < order.length ? order[index].old as Piece<DocSegment> : null;
                gap(next, added);
                if (!next) break;
                this.reconcile(next, order[index].fresh, edits, result, dropped, pending, later);
                last = next;
                index++;
            }
        }

        // 位置都是改之前的：先全部算完再动 model
        edits.sort((a, b) => a.start - b.start || a.end - b.end);
        // 新段先建装饰（范围随便放在开头，编辑落地之后摆到位）
        const created = this.model.deltaDecorations([], made.map(item => ({range: new this.monaco.Range(1, 1, 1, 1),
            options: item.draft.frameId ? INNER_DECORATION : SEGMENT_DECORATION})));
        made.forEach((item, index) => {
            const draft = item.draft;
            item.holder.segment = {key: draft.key, kind: draft.kind, topId: draft.topId, ...(draft.frameId ? {frameId: draft.frameId} : {}),
                hash: draft.hash, text: draft.text, map: draft.map, ...(draft.problems ? {problems: draft.problems} : {}),
                decoration: created[index]};
        });
        for (const item of later) {
            for (const entry of item.holders) {
                item.edit.places.push({segment: entry.holder.segment as DocSegment, offset: entry.offset, length: entry.length});
            }
        }
        // 新的段表：照新的先后，代码框后面跟着它里面的脚本
        const next: DocSegment[] = [];
        const madeByKey = new Map(made.map(item => [item.draft.key, item.holder.segment as DocSegment]));
        const gone = new Set(dropped);
        for (const item of order) {
            for (const draft of [item.fresh.head, ...item.fresh.children]) {
                const existing = this.byKey.get(draft.key);
                const segment = existing && !gone.has(existing) ? existing : madeByKey.get(draft.key);
                if (segment) next.push(segment);
            }
        }
        this.list = next;
        this.byKey = new Map(next.map(segment => [segment.key, segment]));
        this.rememberGaps(drafts);
        this.commit(edits, 'sync', next.filter(segment => segment.kind !== 'frame').map(segment => ({key: segment.key, text: segment.text})), true);
        if (dropped.length) this.model.deltaDecorations(dropped.map(segment => segment.decoration), []);
        this.remember(source, page);
        result.edits = edits.length;
        return result.edits || result.added.length || result.removed.length ? result :
            {path: 'none', changed: [], added: [], removed: [], edits: 0};
    }

    /** 两边都有的一块：内容变了就换文本。代码框只有里面几段脚本变了时逐段换，框本身变了才整块换 */
    private reconcile(old: Piece<DocSegment>, fresh: Piece<Draft>, edits: Edit[], result: RefreshResult, dropped: DocSegment[],
        pending: (draft: Draft) => {segment?: DocSegment},
        later: Array<{edit: Edit; holders: Array<{holder: {segment?: DocSegment}; offset: number; length: number}>}>): void {
        const head = old.head;
        const at = this.offsetsOf(head);
        const adopt = (segment: DocSegment, draft: Draft): void => {
            if (segment.hash !== draft.hash || segment.text !== draft.text) segment.check = undefined;
            segment.hash = draft.hash;
            segment.text = draft.text;
            segment.canon = undefined;
            segment.map = draft.map;
            segment.problems = draft.problems;
            segment.frameId = draft.frameId;
        };
        if (!at) return;
        const sameChildren = old.children.length === fresh.children.length &&
            old.children.every((child, index) => child.key === fresh.children[index].key);
        if (head.kind === 'frame' && fresh.head.text !== head.text && sameChildren) {
            // 把里面每段脚本换成新的之后，整块是不是就等于新打印的？是的话框本身没变，逐段换
            let spliced = '';
            let cursor = 0;
            const inner = old.children.map(child => this.offsetsOf(child));
            let ok = inner.every(Boolean);
            for (let index = 0; ok && index < inner.length; index++) {
                const from = (inner[index] as {start: number}).start - at.start;
                const to = (inner[index] as {end: number}).end - at.start;
                if (from < cursor) ok = false;
                spliced += head.text.slice(cursor, from) + fresh.children[index].text;
                cursor = to;
            }
            if (ok && spliced + head.text.slice(cursor) === fresh.head.text) {
                old.children.forEach((child, index) => {
                    const draft = fresh.children[index];
                    const where = inner[index] as {start: number; end: number};
                    if (child.text !== draft.text) {
                        edits.push({start: where.start, end: where.end, text: draft.text,
                            places: [{segment: child, offset: 0, length: draft.text.length}]});
                        result.changed.push(child.key);
                    }
                    adopt(child, draft);
                });
                adopt(head, fresh.head);
                return;
            }
        }
        if (fresh.head.text === head.text && sameChildren) {
            adopt(head, fresh.head);
            old.children.forEach((child, index) => adopt(child, fresh.children[index]));
            return;
        }
        // 整块换：这一块自己留着（装饰不换），里面的脚本段重建
        const edit: Edit = {start: at.start, end: at.end, text: fresh.head.text,
            places: [{segment: head, offset: 0, length: fresh.head.text.length}]};
        const holders: Array<{holder: {segment?: DocSegment}; offset: number; length: number}> = [];
        for (const child of old.children) {
            dropped.push(child);
            if (!fresh.children.some(draft => draft.key === child.key)) result.removed.push(child.key);
        }
        for (const draft of fresh.children) {
            holders.push({holder: pending(draft), offset: draft.start - fresh.head.start, length: draft.end - draft.start});
            if (old.children.some(child => child.key === draft.key)) result.changed.push(draft.key);
            else result.added.push(draft.key);
        }
        if (holders.length) later.push({edit, holders});
        edits.push(edit);
        result.changed.push(head.key);
        adopt(head, fresh.head);
    }

    /**
     * 文档里有本地的东西（改了没应用的、新写的、排过版的）时的整页那条路：只按「哪些顶层的块多了、少了、变了」动文本，
     * 本地的文本一个字不碰。代码框本身变了（成员、标题）这里处理不了，整篇重来并把本地的修改放回去。
     */
    private refreshStructure(source: CheckSource): RefreshResult {
        const page = printPage(source, viewPrintOptions(source));
        this.stats.pagePrints++;
        const drafts = draftsOf(page);
        const fresh = piecesOf(drafts);
        const old = piecesOf(this.list.filter(segment => !segment.fresh));
        const freshByKey = new Map(fresh.map(piece => [piece.head.key, piece]));
        const oldByKey = new Map(old.map(piece => [piece.head.key, piece]));
        // 代码框：框自己的字和成员都没变才留在这条路上
        for (const piece of fresh) {
            if (piece.head.kind !== 'frame') continue;
            const mine = oldByKey.get(piece.head.key);
            const gaps = frameGaps(piece.head.text, piece.head.start, piece.children);
            if (!mine || mine.children.length !== piece.children.length || mine.children.some((child, index) => child.key !== piece.children[index].key) ||
                JSON.stringify(mine.head.pieces ?? null) !== JSON.stringify(gaps)) return this.rebuildKeeping(source);
        }
        for (const piece of old) if (piece.head.kind === 'frame' && !freshByKey.has(piece.head.key)) return this.rebuildKeeping(source);

        const result: RefreshResult = {path: 'page', changed: [], added: [], removed: [], edits: 0};
        const edits: Edit[] = [];
        const records: ExternalWrite['items'] = [];
        const dropped: DocSegment[] = [];
        const text = this.model.getValue();
        const draftByKey = new Map(drafts.map(draft => [draft.key, draft]));
        let orphaned = 0;
        // 没了的块：没在改的删掉文本；正在改的脚本留成「新脚本」
        for (const piece of old) {
            if (freshByKey.has(piece.head.key)) continue;
            const segment = piece.head;
            const at = this.offsetsOf(segment);
            const dirty = segment.kind === 'script' && !segment.gone &&
                (!!segment.conflict || (!!at && text.slice(at.start, at.end) !== segment.text));
            if (dirty) {
                this.replaceSegment(segment, {key: `new:${++this.freshCounter}`, topId: null, fresh: true, text: '', hash: '', map: [],
                    canon: undefined, conflict: undefined, check: undefined, failed: undefined, diagnostics: undefined});
                orphaned++;
                this.touch();
            } else {
                if (at && !segment.gone) edits.push({...this.removalOf(text, at), text: '', places: []});
                dropped.push(segment);
            }
            result.removed.push(segment.key);
        }
        // 留下的：声明区、游离注释、脚本（含代码框里的）各自对一遍
        for (const segment of this.list) {
            if (segment.fresh || segment.kind === 'frame' || dropped.includes(segment)) continue;
            const draft = draftByKey.get(segment.key);
            const at = this.offsetsOf(segment);
            if (!draft || !at) continue;
            segment.frameId = draft.frameId;
            if (draft.hash === (segment.conflict?.hash ?? segment.hash) && draft.text === (segment.conflict?.text ?? canonOf(segment))) continue;
            const edit = this.incoming(segment, at, draft, result.changed, records);
            if (edit) edits.push(edit);
        }
        // 新来的块：插在新打印里它前面那一块的后面
        const made: Array<{draft: Draft; holder: {segment?: DocSegment}}> = [];
        const inserts = new Map<string | null, {edit: Edit; holders: Array<{holder: {segment?: DocSegment}; offset: number; length: number}>}>();
        const anchorOf = new Map<string, string | null>();
        let previous: string | null = null;
        for (const piece of fresh) {
            const key = piece.head.key;
            if (oldByKey.has(key)) {
                previous = key;
                continue;
            }
            // 接在同一个锚点后面的几块合成一次编辑
            const anchor = previous !== null && anchorOf.has(previous) ? anchorOf.get(previous) as string | null : previous;
            anchorOf.set(key, anchor);
            previous = key;
            const anchorSegment = anchor === null ? null : this.byKey.get(anchor);
            const anchorAt = anchorSegment ? this.offsetsOf(anchorSegment) : null;
            let slot = inserts.get(anchor);
            if (!slot) {
                const where = anchorAt ? anchorAt.end : 0;
                slot = {edit: {start: where, end: where, text: '', places: []}, holders: []};
                inserts.set(anchor, slot);
                edits.push(slot.edit);
            }
            const lead = anchorAt || slot.edit.text ? '\n\n' : '';
            const base = slot.edit.text.length + lead.length;
            slot.edit.text += lead + piece.head.text;
            for (const draft of [piece.head, ...piece.children]) {
                const holder: {segment?: DocSegment} = {};
                made.push({draft, holder});
                slot.holders.push({holder, offset: base + draft.start - piece.head.start, length: draft.end - draft.start});
                result.added.push(draft.key);
            }
        }
        // 插在最前面的那一组后面要和原来的第一块隔开
        const leading = inserts.get(null);
        if (leading && !leading.edit.start && trimSpan(text, {start: 0, end: text.length})) leading.edit.text += '\n\n';
        const created = this.model.deltaDecorations([], made.map(item => ({range: new this.monaco.Range(1, 1, 1, 1),
            options: item.draft.frameId ? INNER_DECORATION : SEGMENT_DECORATION})));
        made.forEach((item, index) => {
            const draft = item.draft;
            item.holder.segment = {key: draft.key, kind: draft.kind, topId: draft.topId, ...(draft.frameId ? {frameId: draft.frameId} : {}),
                hash: draft.hash, text: draft.text, map: draft.map, ...(draft.problems ? {problems: draft.problems} : {}),
                decoration: created[index]};
            records.push({key: draft.key, text: draft.text});
        });
        for (const slot of inserts.values()) {
            for (const entry of slot.holders) {
                slot.edit.places.push({segment: entry.holder.segment as DocSegment, offset: entry.offset, length: entry.length});
            }
        }
        const gone = new Set(dropped);
        this.list = [...this.list.filter(segment => !gone.has(segment)), ...made.map(item => item.holder.segment as DocSegment)];
        this.byKey = new Map(this.list.map(segment => [segment.key, segment]));
        this.commit(this.mergeTouching(edits), 'sync', records, result.added.length > 0 || dropped.length > 0);
        if (dropped.length) this.model.deltaDecorations(dropped.map(segment => segment.decoration), []);
        this.resort();
        this.remember(source, page);
        if (orphaned) toast.info(t('有 {n} 段正在编辑的脚本已在积木中被删除，其修改内容将保留为新脚本', {n: orphaned}));
        result.edits = edits.length;
        return result.edits || result.added.length || result.removed.length || orphaned ? result :
            {path: 'none', changed: [], added: [], removed: [], edits: 0};
    }

    /** 整篇重来：第一次打印、上一次打印失败之后、段表对不上时 */
    private rebuild(given?: CheckSource, preprinted?: PrintedPage): RefreshResult {
        const removed = this.list.map(segment => segment.key);
        try {
            const source = given ?? sourceOf(this.targetId, this.pageId);
            if (!source) return this.fail(new Error('target is gone'));
            const page = preprinted ?? printPage(source, viewPrintOptions(source));
            this.stats.pagePrints++;
            const drafts = draftsOf(page);
            this.replaceAll(page.text);
            const ids = this.model.deltaDecorations([], drafts.map(draft => ({range: this.rangeAt(draft.start, draft.end),
                options: draft.frameId ? INNER_DECORATION : SEGMENT_DECORATION})));
            this.list = drafts.map((draft, index): DocSegment => ({key: draft.key, kind: draft.kind, topId: draft.topId,
                ...(draft.frameId ? {frameId: draft.frameId} : {}), hash: draft.hash, text: draft.text, map: draft.map,
                ...(draft.problems ? {problems: draft.problems} : {}), decoration: ids[index]}));
            this.byKey = new Map(this.list.map(segment => [segment.key, segment]));
            this.rememberGaps(drafts);
            this.broken = null;
            this.remember(source, page);
            this.stats.resets++;
            this.cacheRegions();
            return {path: 'reset', changed: [], added: this.list.map(segment => segment.key), removed, edits: 1};
        } catch (error) {
            return this.fail(error);
        }
    }

    /** 整篇重来，但把本地没应用的修改带过去（和刷新后从浏览器里恢复草稿走同一条路） */
    private rebuildKeeping(source?: CheckSource): RefreshResult {
        const kept = this.broken === null ? this.localDrafts() : [];
        const result = this.rebuild(source);
        if (kept.length && this.broken === null) this.restoreDrafts(kept);
        return result;
    }

    /** 打印抛错：不让视图白屏，文档里留一行说明，下次 refresh 再整篇重来 */
    private fail(error: unknown): RefreshResult {
        const removed = this.list.map(segment => segment.key);
        const message = String((error as Error)?.message ?? error);
        console.warn('[codemode] 这一页打印不出来', error);
        this.broken = message;
        this.printed = null;
        this.replaceAll(`// ${t('此页无法转换为代码：{reason}', {reason: message.replace(/\s+/g, ' ')})}\n`);
        this.list = [];
        this.byKey = new Map();
        this.cacheRegions();
        return {path: 'reset', changed: [], added: [], removed, edits: 1};
    }

    private remember(source: CheckSource, page: PrintedPage): void {
        this.printed = page;
        this.declarations = declarationSignature(this.targetId);
        this.frames = framesSignature(source);
        this.notes = freeNotes(source);
    }

    /** 每个代码框自己的那些字（见 DocSegment.pieces），照这次整页打印的记下 */
    private rememberGaps(drafts: Draft[]): void {
        for (const piece of piecesOf(drafts)) {
            const frame = piece.head.kind === 'frame' ? this.byKey.get(piece.head.key) : undefined;
            if (frame) frame.pieces = frameGaps(piece.head.text, piece.head.start, piece.children);
        }
    }

    /* Same-page identity-preserving statement moves -------------------------- */

    private moveSide(source: CheckSource, roots: string[]): MoveSide {
        const page = printPage(source, viewPrintOptions(source));
        const blocks: BlockTable = {}, comments: CommentTable = {};
        const declarations = this.declarationsFor(source);
        for (const root of roots) {
            const part = segmentBlocks(source.blocks, root, source.comments ?? {});
            Object.assign(blocks, part.blocks); Object.assign(comments, part.comments);
            const script = printSegmentOf(source, page, root, viewPrintOptions(source));
            if (!script || script.problems || checkSegment(source, root, script.text, declarations).status !== 'ok') {
                throw new Error('move-roundtrip-lossy');
            }
        }
        const compiled: SegmentCompileResult = {ok: true, roots: roots.slice(), rootId: roots[0] ?? null,
            blocks: clone(blocks), comments: clone(comments), delta: null, commentDelta: null,
            diagnostics: [], warnings: [], notes: [], map: [], createdVariables: [], createdBroadcasts: {}};
        return {source: {...source, blocks: clone(source.blocks), comments: clone(source.comments ?? {}),
            frames: clone(source.frames ?? {})}, page, compiled, roots: roots.slice(), declarations: declarationSignature(this.targetId)};
    }

    /** Preserve full existing frame metadata, changing independent-root membership only. */
    private projectMoveFrames(before: MoveSnapshot, next: MoveSnapshot, gap?: {frameId: string; blockId: string; at: number}): MoveSnapshot {
        const result = clone(next);
        result.frames = clone(before.frames);
        for (const frame of Object.values(result.frames)) {
            frame.blocks = frame.blocks.filter(root => result.blocks[root]?.topLevel && !result.blocks[root]?.parent &&
                (before.assign[root] ?? null) === (result.assign[root] ?? null));
        }
        if (gap) {
            const frame = result.frames[gap.frameId];
            if (!frame || frame.locked || !result.blocks[gap.blockId]?.topLevel) throw new Error('move-frame-locked-or-invalid');
            for (const other of Object.values(result.frames)) other.blocks = other.blocks.filter(root => root !== gap.blockId);
            const following = this.list.find(script => script.frameId === gap.frameId && (this.offsetsOf(script)?.start ?? -1) > gap.at);
            const index = following?.topId ? frame.blocks.indexOf(following.topId) : -1;
            frame.blocks.splice(index < 0 ? frame.blocks.length : index, 0, gap.blockId);
            // Coordinates belong to the proven snapshot; landing must not invent them.
            // Existing geometry is retained. Full-page proof also checks that this
            // newly detached rank does not reorder the frame or unrelated scripts.
            const neighbors = frame.blocks.filter(id => id !== gap.blockId);
            const neighbor = following?.topId ? result.blocks[following.topId] : result.blocks[neighbors[neighbors.length - 1] ?? ''];
            result.blocks[gap.blockId].x ??= neighbor?.x ?? frame.x;
            result.blocks[gap.blockId].y ??= (neighbor?.y ?? frame.y) + (following ? -1 : 1);
        }
        return result;
    }

    /** Only whitespace strictly in an existing frame body is a standalone landing. */
    private moveFrameGap(start: number, end: number): DocSegment | null {
        if (start !== end) return null;
        return this.list.find(frame => {
            if (frame.kind !== 'frame') return false;
            const at = this.offsetsOf(frame);
            const children = this.list.filter(script => script.kind === 'script' && script.frameId === frame.topId)
                .map(script => this.offsetsOf(script));
            if (!at || !children.length || children.some(span => !span)) return false;
            const spans = children.map(span => span!).sort((a, b) => a.start - b.start);
            // Locate the body opener next to the first script, not a '{' in the title.
            const open = at.start + frame.text.lastIndexOf('{', spans[0].start - at.start - 1);
            const close = at.start + frame.text.lastIndexOf('}');
            if (open < at.start || start <= open || start >= close ||
                spans.some(span => start >= span.start && start <= span.end)) return false;
            const preceding = spans.filter(span => span.end < start);
            const left = preceding[preceding.length - 1]?.end ?? open + 1;
            const right = spans.find(span => span.start > start)?.start ?? close;
            return /^\s*$/.test(frame.text.slice(left - at.start, right - at.start));
        }) ?? null;
    }

    private moveFrameMembership(from: MoveSide, to: MoveSide): SegmentJob['frameMembership'] {
        const scope = new Set([...from.roots, ...to.roots]);
        const ids = [...new Set([...Object.values(from.source.frames ?? {}), ...Object.values(to.source.frames ?? {})]
            .filter(frame => frame.blocks.some(root => scope.has(root))).map(frame => frame.id))];
        if (!ids.length) return undefined;
        if (ids.some(id => from.source.frames?.[id]?.locked || to.source.frames?.[id]?.locked)) throw new Error('move-frame-locked');
        if (ids.some(id => !from.source.frames?.[id] || !to.source.frames?.[id])) throw new Error('move-frame-migration-unsupported');
        return {before: Object.fromEntries(ids.map(id => [id, clone(from.source.frames![id])])),
            after: Object.fromEntries(ids.map(id => [id, clone(to.source.frames![id])])),
            pages: Object.fromEntries(ids.map(id => [id, this.pageId]))};
    }

    /** Adopt a proven projection, never setValue: the move remains one user undo step. */
    private adoptMove(side: MoveSide): void {
        if (this.model.getValue() !== side.page.text) throw new Error('move-model-readback-mismatch');
        const drafts = draftsOf(side.page);
        const ids = this.model.deltaDecorations(this.list.map(segment => segment.decoration), drafts.map(draft => ({
            range: this.rangeAt(draft.start, draft.end), options: SEGMENT_DECORATION})));
        this.list = drafts.map((draft, index): DocSegment => ({key: draft.key, kind: draft.kind, topId: draft.topId,
            hash: draft.hash, text: draft.text, map: draft.map, decoration: ids[index],
            ...(draft.frameId ? {frameId: draft.frameId} : {}),
            ...(draft.problems ? {problems: draft.problems} : {}),
            ...(draft.kind === 'script' && draft.topId && side.roots?.includes(draft.topId) ?
                {check: {topId: draft.topId, status: 'ok' as const}} : {})}));
        this.byKey = new Map(this.list.map(segment => [segment.key, segment]));
        this.remember(side.source, side.page);
        this.touched = false;
        window.clearTimeout(this.applyTimer); this.applyTimer = 0;
        this.revision++; this.checkRun = null;
        this.cacheRegions();
    }

    private moveFits(side: MoveSide): boolean {
        const live = sourceOf(this.targetId, this.pageId);
        return !!live && pageScripts(live.blocks).map(root => root.id).sort().join('\u0000') ===
            pageScripts(side.source.blocks).map(root => root.id).sort().join('\u0000') &&
            pageScripts(side.source.blocks).every(root => hashSegment(live.blocks, root.id, live.comments ?? {}, {positions: true}) ===
                hashSegment(side.source.blocks, root.id, side.source.comments ?? {}, {positions: true})) &&
            framesSignature(live) === framesSignature(side.source) && freeNotes(live) === freeNotes(side.source) &&
            this.declarationsCurrent() && declarationSignature(this.targetId) === side.declarations;
    }

    private landMove(from: MoveSide, to: MoveSide, silent: boolean): void {
        if (!this.editable || !this.moveFits(from) || !canApplyCode(this.targetId, this.pageId, false) ||
            from.roots.some(root => !canApplyCode(this.targetId, this.pageId, root))) throw new Error('move-stale-or-locked');
        const landed = landSegments(this.targetId, this.pageId, [{topId: null, topIds: from.roots.slice(), compiled: clone(to.compiled),
            frameMembership: this.moveFrameMembership(from, to)}], {
            silent, verify: () => {
                if (!this.moveFits(to)) return 'move-graph-readback-mismatch';
                if (this.model.getValue() !== to.page.text) return 'move-model-readback-mismatch';
                // OLD roots were authorized before staging. A consumed standalone root
                // is now nested, so it is no longer a script scope. Exactly replaced
                // descendants may be gone. Authorize every NEW root and prove the entire
                // compiled union, including surviving OLD descendants, belongs to them.
                if (!canApplyCode(this.targetId, this.pageId, false) ||
                    to.roots.some(root => !canApplyCode(this.targetId, this.pageId, root))) return 'move-locked';
                const oldBlocks = from.compiled.blocks, newBlocks = to.compiled.blocks;
                if (!oldBlocks || !newBlocks) return 'move-graph-readback-mismatch';
                const covered = new Set(to.roots.flatMap(root => Object.keys(segmentBlocks(newBlocks, root).blocks)));
                if (to.compiled.roots.length !== to.roots.length ||
                    to.compiled.roots.some(root => !to.roots.includes(root)) ||
                    from.roots.some(root => !covered.has(root)) ||
                    Object.keys(newBlocks).some(id => !covered.has(id)) ||
                    [...covered].some(id => !newBlocks[id]) ||
                    Object.keys(oldBlocks).some(id => !covered.has(id) && !!to.source.blocks[id])) {
                    return 'move-graph-readback-mismatch';
                }
                this.adoptMove(to); // BEFORE landing publishes VM events.
                return null;
            }});
        if (landed.segments.length !== 1 || !landed.segments[0].ok) throw new Error(landed.segments[0]?.error ?? 'move-land-failed');
        this.lastStopped = landed.stopped;
    }

    /** Replacement sockets come from a canonical compiler map, never guessed input names. */
    private expressionMove(request: MoveRequest, source: CheckSource, destination: DocSegment,
        sameSource: boolean): MoveSnapshot {
        const at = this.offsetsOf(destination)!;
        const start = request.insertion.start - at.start, end = request.insertion.end - at.start;
        const compile = (text: string, base: BlockTable) => compileSegment(text, {base, baseComments: source.comments,
            topId: destination.topId!, declarations: this.declarationsFor(source), schema: source.schema,
            ...source.compile, anchors: destination.map});
        const baseline = compile(destination.text, source.blocks);
        if (!baseline.ok) throw new Error('move-expression-map-missing');
        const replacement = destination.text.slice(0, start) + request.insertion.text + destination.text.slice(end);
        const candidateCompile = compile(replacement, source.blocks);
        if (!candidateCompile.ok || !candidateCompile.blocks) throw new Error('move-expression-map-missing');
        const inserted = candidateCompile.map.filter(entry => entry.kind === 'expression' && entry.start === start && entry.end === start + request.insertion.text.length);
        const matches = new Map<string, MoveSnapshot>();
        for (const owner of Object.values(source.blocks)) for (const input of Object.keys(owner.inputs)) {
            const ownerSpan = baseline.map.find(entry => entry.id === owner.id);
            if (!ownerSpan || ownerSpan.start > start || ownerSpan.end < end) continue;
            const mappedOwner = candidateCompile.map.find(entry => entry.kind === ownerSpan.kind && entry.start === ownerSpan.start &&
                entry.end === ownerSpan.end + request.insertion.text.length - (end - start));
            if (!mappedOwner || !inserted.some(span => candidateCompile.blocks![mappedOwner.id]?.inputs[input]?.block === span.id)) continue;
            try {
                const snapshot = planExpressionMove(request.expected, request.token.blockId,
                    {parentId: owner.id, input, pageId: this.pageId}, {schema: source.schema!}).after;
                const projected = this.crossProjection(source, snapshot);
                const page = printPage(projected, viewPrintOptions(projected));
                const printed = printSegmentOf(projected, page, destination.topId!, viewPrintOptions(projected));
                if (!printed) continue;
                let candidate = destination.text.slice(0, start) + request.insertion.text + destination.text.slice(end);
                if (sameSource) {
                    const sourceSpan = baseline.map.find(entry => entry.kind === 'expression' && entry.id === request.token.blockId);
                    const oldParent = request.expected.blocks[request.token.blockId].parent;
                    if (!oldParent || !sourceSpan || !(sourceSpan.end <= start || sourceSpan.start >= end)) continue;
                    // Print a source-only fallback projection to recover even literal shadows
                    // (literals intentionally have no expression map in the compiler).
                    const restored = clone(request.expected);
                    const sourceSlot = Object.values(restored.blocks[oldParent].inputs).find(s => s.block === request.token.blockId)!;
                    sourceSlot.block = sourceSlot.shadow;
                    const restoredProjection = this.crossProjection(source, restored);
                    const restoredPage = printPage(restoredProjection, viewPrintOptions(restoredProjection));
                    const restoredText = printSegmentOf(restoredProjection, restoredPage, destination.topId!, viewPrintOptions(restoredProjection))?.text;
                    if (!restoredText || !restoredText.startsWith(destination.text.slice(0, sourceSpan.start)) ||
                        !restoredText.endsWith(destination.text.slice(sourceSpan.end))) continue;
                    const fallbackText = restoredText.slice(sourceSpan.start, restoredText.length - (destination.text.length - sourceSpan.end));
                    const shift = sourceSpan.start >= end ? request.insertion.text.length - (end - start) : 0;
                    candidate = candidate.slice(0, sourceSpan.start + shift) + fallbackText + candidate.slice(sourceSpan.end + shift);
                }
                if (moveTokens(candidate) === moveTokens(printed.text)) matches.set(`${owner.id}/${input}`, snapshot);
            } catch { /* Shape, binder, fallback, comment and identity proofs remain mandatory. */ }
        }
        if (matches.size !== 1) throw new Error('move-expression-boundary-ambiguous-or-invalid');
        return [...matches.values()][0];
    }

    private prepareMove(request: MoveRequest): PreparedMove | string {
        if (request.token.sourceTargetId !== this.targetId) return this.prepareTargetMove(request);
        if (request.token.sourcePageId !== this.pageId) return this.prepareCrossMove(request);
        if (this.moving || this.flushing || !this.editable || !this.draftsLoaded || this.hasLocal) return 'move-document-not-synced';
        const source = sourceOf(this.targetId, this.pageId);
        const {start, end, text} = request.insertion;
        const expression = start !== end;
        if (!source) return 'move-source-missing';
        const frameGap = this.moveFrameGap(start, end);
        const destination = frameGap ? null : this.segmentAt(this.model.getPositionAt(start));
        // A page gap must be strictly outside every segment (endpoints still mean script sockets).
        const pageGap = !!frameGap || (!destination && this.list.every(segment => {
            const at = this.offsetsOf(segment);
            return !!at && (start < at.start || start > at.end);
        }));
        if (!pageGap && (!destination || destination.kind !== 'script' || !destination.topId ||
            this.stateOf(destination) !== 'synced')) return 'move-destination-boundary-unsupported';
        const sourceSegment = this.list.find(segment => segment.kind === 'script' && segment.topId &&
            !!segmentBlocks(source.blocks, segment.topId).blocks[request.token.blockId]);
        if (!sourceSegment?.topId) return 'move-source-not-on-page';
        const topLevelGap = pageGap && source.blocks[request.token.blockId]?.topLevel === true;
        if (destination && !destination.map.some(entry => entry.kind === 'statement')) return 'move-destination-map-missing';
        try {
            const beforePage = printPage(source, viewPrintOptions(source));
            if (request.destinationText !== beforePage.text) return 'move-noncanonical-document-unsupported';
            if (pageGap && !frameGap) {
                const pieces = beforePage.segments.filter(segment => !segment.frameId);
                const preceding = pieces.filter(segment => segment.end < start);
                const left = preceding[preceding.length - 1];
                const right = pieces.find(segment => segment.start > start);
                if (start !== end || !left || !right || !['script', 'frame'].includes(left.kind) ||
                    !['script', 'frame'].includes(right.kind) || !/^\s*$/.test(beforePage.text.slice(left.end, right.start))) {
                    return 'move-destination-boundary-unsupported';
                }
            }
            let selected: {snapshot: MoveSnapshot; projected: CheckSource};
            if (expression) {
                if (!destination) return 'move-expression-destination-missing';
                const snapshot = this.expressionMove(request, source, destination, sourceSegment === destination);
                selected = {snapshot, projected: this.crossProjection(source, snapshot)};
            } else {
            const sourceAt = this.offsetsOf(sourceSegment)!;
            let cut: {start: number; end: number} | null = null;
            if (topLevelGap) {
                if (sourceSegment.topId !== request.token.blockId || !sourceSegment.map.some(entry =>
                    entry.kind === 'statement' && entry.id === request.token.blockId)) return 'move-source-span-unsupported';
                cut = {start: 0, end: sourceSegment.text.length};
            } else if (sourceSegment === destination || pageGap) {
                // Blockly moves the selected statement AND its next suffix, not just one line.
                // Use exact mapped statement bounds; never locate repeated text with indexOf.
                const chain: SourceMapEntry[] = [];
                const seen = new Set<string>();
                for (let id: string | null = request.token.blockId; id; id = source.blocks[id]?.next ?? null) {
                    if (seen.has(id)) return 'move-source-cycle';
                    seen.add(id);
                    const entry = sourceSegment.map.find(item => item.kind === 'statement' && item.id === id);
                    if (!entry) return 'move-source-span-unsupported';
                    chain.push(entry);
                }
                const first = chain[0], last = chain[chain.length - 1];
                if (!first || chain.some(entry => entry.start < first.start || entry.end > last.end)) return 'move-source-span-unsupported';
                let finish = last.end;
                if (sourceSegment.text[finish] === ';') finish++;
                cut = {start: first.start, end: finish};
            }
            const at = destination ? this.offsetsOf(destination)! : {start: 0};
            const relative = start - at.start;
            const original = pageGap ? beforePage.text : destination!.text;
            const removal = cut && {start: cut.start + (pageGap ? sourceAt.start : 0),
                end: cut.end + (pageGap ? sourceAt.start : 0)};
            if (removal && relative >= removal.start && relative <= removal.end) return 'move-into-source-span';
            const reduced = removal ? original.slice(0, removal.start) + original.slice(removal.end) : original;
            const insertAt = removal && relative > removal.end ? relative - (removal.end - removal.start) : relative;
            const candidate = reduced.slice(0, insertAt) + text + reduced.slice(insertAt);
            const meaning = moveTokens(candidate);
            const sockets: Array<{parentId: string | null; input?: string; pageId: string}> = pageGap ?
                [{parentId: null, pageId: this.pageId}] : [];
            for (const entry of destination?.map.filter(item => item.kind === 'statement') ?? []) {
                const parent = source.blocks[entry.id];
                if (!parent) continue;
                // Source-map bounds prevent a matching identical statement elsewhere stealing the drop.
                if (relative >= entry.end && /^[;\s]*$/.test(destination!.text.slice(entry.end, relative))) {
                    sockets.push({parentId: parent.id, pageId: this.pageId});
                }
                if (relative <= entry.start && /^\s*$/.test(destination!.text.slice(relative, entry.start)) && parent.parent) {
                    const owner = source.blocks[parent.parent];
                    if (owner?.next === parent.id) sockets.push({parentId: owner.id, pageId: this.pageId});
                    else for (const [input, slot] of Object.entries(owner?.inputs ?? {})) {
                        if (slot.block === parent.id && !slot.shadow) sockets.push({parentId: owner.id, input, pageId: this.pageId});
                    }
                }
                // Empty body or body-end sockets: only stack inputs, then token proof chooses the exact body.
                if (relative >= entry.start && relative <= entry.end) for (const input of Object.keys(parent.inputs)) {
                    if (!/^SUBSTACK\d*$/.test(input) || parent.inputs[input].shadow) continue;
                    let tail = parent.inputs[input].block;
                    if (!tail) sockets.push({parentId: parent.id, input, pageId: this.pageId});
                    else {
                        const seen = new Set<string>();
                        while (tail && source.blocks[tail]?.next && !seen.has(tail)) {seen.add(tail); tail = source.blocks[tail].next ?? null;}
                        if (tail) sockets.push({parentId: tail, pageId: this.pageId});
                    }
                }
            }
            const matches = new Map<string, {snapshot: MoveSnapshot; projected: CheckSource}>();
            for (const socket of sockets) {
                try {
                    const planned = planStatementMove(request.expected, request.token.blockId, socket);
                    // Root relocation is not a detach: preserve root/page identities and their ordering.
                    if (topLevelGap) {planned.scripts = request.expected.scripts.slice(); planned.assign = clone(request.expected.assign);}
                    const snapshot = this.projectMoveFrames(request.expected, planned,
                        frameGap?.topId ? {frameId: frameGap.topId, blockId: request.token.blockId, at: start} : undefined);
                    if (topLevelGap && sourceSegment.frameId && !frameGap) {
                        for (const frame of Object.values(snapshot.frames)) frame.blocks = frame.blocks.filter(id => id !== request.token.blockId);
                    }
                    const placements: Array<{x: number; y: number} | null> = [null];
                    if (topLevelGap) {
                        placements.length = 0;
                        const neighbors = beforePage.segments.filter(segment => segment.kind === 'script' &&
                            segment.topId !== request.token.blockId && (!frameGap || segment.frameId === frameGap.topId));
                        const preceding = neighbors.filter(segment => segment.end < start);
                        const left = preceding[preceding.length - 1];
                        const right = neighbors.find(segment => segment.start > start);
                        const a = left?.topId ? snapshot.blocks[left.topId] : undefined;
                        const b = right?.topId ? snapshot.blocks[right.topId] : undefined;
                        const rank = (block: typeof a) => ({x: block?.x ?? 0, y: block?.y ?? 0});
                        const lo = rank(a), hi = rank(b), root = snapshot.blocks[request.token.blockId];
                        if (a && b && lo.y < hi.y) placements.push({x: root.x ?? 0, y: lo.y / 2 + hi.y / 2});
                        if (a && b && lo.y === hi.y && lo.x < hi.x) placements.push({x: lo.x / 2 + hi.x / 2, y: lo.y});
                        if (!a && b) placements.push({x: root.x ?? 0, y: hi.y - 1});
                        if (a && !b) placements.push({x: root.x ?? 0, y: lo.y + 1});
                        // Equal ranks (or rounded midpoints) need no unrelated coordinate drift: refuse.
                        const compare = (u: {x: number; y: number}, v: {x: number; y: number}) => u.y - v.y || u.x - v.x;
                        for (let index = placements.length - 1; index >= 0; index--) {
                            const placement = placements[index]!;
                            if ((a && compare(lo, placement) >= 0) || (b && compare(placement, hi) >= 0)) placements.splice(index, 1);
                        }
                        if (!placements.length) continue;
                    }
                    for (const placement of placements) {
                        if (placement) {
                            if (!Number.isFinite(placement.x) || !Number.isFinite(placement.y)) continue;
                            Object.assign(snapshot.blocks[request.token.blockId], placement);
                        }
                        const projected = this.crossProjection(source, snapshot);
                        const printed = pageGap ? printPage(projected, viewPrintOptions(projected)) :
                            printSegmentOf(projected, beforePage, destination!.topId!, viewPrintOptions(projected));
                        if (printed && moveTokens(printed.text) === meaning && (!topLevelGap || printed.text !== beforePage.text)) {
                            matches.set(JSON.stringify(socket), {snapshot, projected}); break;
                        }
                    }
                } catch { /* Invalid sockets (cycle, value, shared graph) are not candidates. */ }
            }
            if (matches.size !== 1) return 'move-destination-boundary-ambiguous-or-invalid';
            selected = [...matches.values()][0];
            }
            const oldRoots = [...new Set([sourceSegment.topId, ...(destination?.topId ? [destination.topId] : [])])];
            const roots = [...new Set([...oldRoots, ...(pageGap ? [request.token.blockId] : [])])]
                .filter(id => selected.snapshot.blocks[id]?.topLevel);
            const old = this.moveSide(source, oldRoots), next = this.moveSide(selected.projected, roots);
            let modelWritten = false, landed = false;
            let record: LinkedMove;
            return {
                verifiedDuringStage: true,
                stage: () => {
                    this.moving = true;
                    const before = this.model.getAlternativeVersionId();
                    this.write(diffEdits(request.destinationText, next.page.text).map(edit => ({
                        range: this.rangeAt(edit.offset, edit.offset + edit.remove), text: edit.insert})), 'user');
                    modelWritten = true;
                    record = {before, after: this.model.getAlternativeVersionId(), old, next};
                    this.linkedMoves.push(record); // Install linked history before VM publication.
                    this.landMove(old, next, false); landed = true;
                },
                verify: () => landed ? null : 'move-not-landed',
                rollback: () => {
                    if (landed) return; // stage verified and published through landSegments; no fallible post-stage work.
                    if (modelWritten) {
                        record.aborted = true;
                        if (!this.linkedMoves.includes(record)) this.linkedMoves.push(record);
                        this.writing++; try {(this.model as Any).undo();} finally {this.writing--;}
                    }
                    this.adoptMove(old); this.moving = false;
                },
                publish: () => {
                    this.moving = false;
                    // UI callbacks are not allowed to convert a committed transaction into failure.
                    try {this.renderMarks(); this.notifyState(); this.queueDrafts();
                        for (const listener of this.listeners) listener({path: 'page', changed: roots.map(id => keyOf('script', id)),
                            added: roots.filter(id => !oldRoots.includes(id)).map(id => keyOf('script', id)),
                            removed: oldRoots.filter(id => !roots.includes(id)).map(id => keyOf('script', id)), edits: 1});
                    } catch (error) {console.warn('[codemode] move notification failed', error);}
                }
            } as PreparedMove;
        } catch (error) {return error instanceof Error ? error.message : 'move-prepare-failed';}
    }

    /** Root ownership, not the old page's block keys, defines each projected page. */
    private crossProjection(source: CheckSource, snapshot: MoveSnapshot): CheckSource {
        const target = targetById(this.targetId) as Any;
        const first = target?.codeFiles?.files?.[0]?.id;
        const blocks: BlockTable = {}, comments: CommentTable = {};
        for (const root of snapshot.scripts) {
            if ((snapshot.assign[root] ?? first) !== this.pageId) continue;
            const part = segmentBlocks(snapshot.blocks, root, snapshot.comments);
            Object.assign(blocks, part.blocks); Object.assign(comments, part.comments);
        }
        // Free notes never travel with a script.
        for (const [id, note] of Object.entries(source.comments ?? {})) if (!note.blockId) comments[id] = clone(note);
        return {...source, blocks, comments, frames: Object.fromEntries(Object.keys(source.frames ?? {}).map(id =>
            [id, clone(snapshot.frames[id])]))};
    }

    private crossSnapshotFits(snapshot: MoveSnapshot): boolean {
        const target = targetById(this.targetId) as Any;
        const stable = (value: unknown): string => JSON.stringify(value, (_key, item) =>
            item && typeof item === 'object' && !Array.isArray(item) ?
                Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
        return !!target && stable({blocks: target.blocks._blocks, comments: target.comments ?? {},
            frames: target.frames?._frames ?? {}, scripts: [...(target.blocks._scripts ?? [])].sort(), assign: target.codeFiles?.assign ?? {}}) === stable({...snapshot, scripts: snapshot.scripts.slice().sort()});
    }

    private landCrossMove(record: CrossMove, undo: boolean): void {
        if (record.targetLanding) {
            const error = record.targetLanding.replay(!undo, record.targetAdoption);
            if (error) throw new Error(error);
            return;
        }
        const fromSnapshot = undo ? record.next : record.old, toSnapshot = undo ? record.old : record.next;
        const sides = record.entries.map(entry => ({entry, from: undo ? entry.next : entry.old, to: undo ? entry.old : entry.next}));
        // Script scopes are stage-specific: a consumed OLD root is now a descendant,
        // and a relocated root belongs to its NEW page. Never authorize either on
        // the wrong graph/page (including linked undo, which reverses these sides).
        const permitted = (after: boolean): boolean => sides.every(({entry, from, to}) => entry.doc.editable &&
            canApplyCode(entry.doc.targetId, entry.doc.pageId, false) &&
            (after ? to : from).roots.every(root => canApplyCode(entry.doc.targetId, entry.doc.pageId, root)));
        const unionFits = (after: boolean): boolean => {
            const snapshot = after ? toSnapshot : fromSnapshot;
            const first = (targetById(this.targetId) as Any)?.codeFiles?.files?.[0]?.id;
            const covered = new Set<string>(), owned = new Set<string>();
            for (const {entry, from, to} of sides) {
                const side = after ? to : from;
                if (!side.compiled.blocks || side.compiled.roots.length !== side.roots.length ||
                    side.compiled.roots.some(root => !side.roots.includes(root))) return false;
                const closure = new Set<string>();
                for (const root of side.roots) {
                    const block = snapshot.blocks[root];
                    if (owned.has(root) || !block?.topLevel || block.parent || block.shadow ||
                        !snapshot.scripts.includes(root) || (snapshot.assign[root] ?? first) !== entry.doc.pageId) return false;
                    owned.add(root);
                    for (const id of Object.keys(segmentBlocks(side.compiled.blocks!, root).blocks)) closure.add(id);
                }
                if (Object.keys(side.compiled.blocks!).length !== closure.size) return false;
                for (const id of closure) {
                    if (covered.has(id) || JSON.stringify(side.compiled.blocks![id]) !== JSON.stringify(snapshot.blocks[id])) return false;
                    covered.add(id);
                }
            }
            if (after) {
                const live = (targetById(this.targetId) as Any)?.blocks?._blocks;
                // Surviving OLD IDs must be inside an authorized NEW closure. Only
                // exact planned replacement deletions may disappear, not moved roots.
                for (const {from} of sides) for (const id of Object.keys(from.compiled.blocks!)) {
                    if (!covered.has(id) && (snapshot.blocks[id] || live?.[id])) return false;
                }
            }
            return true;
        };
        if (!this.crossSnapshotFits(fromSnapshot) || !permitted(false) || !unionFits(false) || sides.some(({entry, from}) => !entry.doc.moveFits(from))) {
            throw new Error('move-stale-or-locked');
        }
        const roots = sides.flatMap(({from}) => from.roots), nextRoots = sides.flatMap(({to}) => to.roots);
        const compiled = clone(sides[0].to.compiled);
        compiled.roots = nextRoots; compiled.rootId = nextRoots[0] ?? null; compiled.blocks = {}; compiled.comments = {};
        for (const {to} of sides) {Object.assign(compiled.blocks, to.compiled.blocks); Object.assign(compiled.comments, to.compiled.comments);}
        const memberships = sides.map(({entry, from, to}) => entry.doc.moveFrameMembership(from, to)).filter(item => !!item);
        const frameMembership = memberships.length ? {before: Object.assign({}, ...memberships.map(item => item!.before)),
            after: Object.assign({}, ...memberships.map(item => item!.after)), pages: Object.assign({}, ...memberships.map(item => item!.pages))} : undefined;
        const landed = landSegments(this.targetId, this.pageId, [{topId: null, topIds: roots, compiled, frameMembership,
            rootPages: {before: Object.fromEntries(sides.flatMap(({entry, from}) => from.roots.map(root => [root, entry.doc.pageId]))),
                after: Object.fromEntries(sides.flatMap(({entry, to}) => to.roots.map(root => [root, entry.doc.pageId])))}}], {
            silent: true, verify: () => {
                if (!permitted(true) || !unionFits(true) || !this.crossSnapshotFits(toSnapshot)) return 'move-graph-readback-mismatch';
                if (sides.some(({entry, to}) => !entry.doc.moveFits(to) || entry.doc.model.getValue() !== to.page.text)) return 'move-model-readback-mismatch';
                for (const {entry, to} of sides) entry.doc.adoptMove(to);
                return null;
            }});
        if (landed.segments.length !== 1 || !landed.segments[0].ok) throw new Error(landed.segments[0]?.error ?? 'move-land-failed');
        for (const {entry} of sides) entry.doc.lastStopped = landed.stopped;
    }

    /** Distinct target move: pair planning, exact context round trips, ONE joint landing. */
    private prepareTargetMove(request: MoveRequest): PreparedMove | string {
        const peer = docOf(request.token.sourceTargetId, request.token.sourcePageId);
        if (!peer) return 'move-source-document-requires-preload';
        const docs = [peer, this];
        if (docs.some(doc => doc.disposed || doc.model.isDisposed() || doc.broken || doc.moving || doc.flushing ||
            !doc.editable || !doc.draftsLoaded || doc.hasLocal || doc.status().phase !== 'synced')) return 'move-document-not-synced';
        const sources = docs.map(doc => sourceOf(doc.targetId, doc.pageId));
        if (sources.some(source => !source)) return 'move-source-missing';
        const sourceSegment = peer.list.find(segment => segment.kind === 'script' && segment.topId &&
            segmentBlocks(sources[0]!.blocks, segment.topId).blocks[request.token.blockId]);
        if (!sourceSegment?.topId || !peer.canEditSegment(sourceSegment)) return 'move-source-not-on-page-or-locked';
        const {start, end, text} = request.insertion, expression = start !== end;
        const frameGap = this.moveFrameGap(start, end);
        const destination = frameGap ? null : this.segmentAt(this.model.getPositionAt(start));
        const gap = !!frameGap || (!destination && this.list.every(segment => {const at = this.offsetsOf(segment); return !!at && (start < at.start || start > at.end);}));
        if (!gap && (!destination?.topId || destination.kind !== 'script' || this.stateOf(destination) !== 'synced' || !this.canEditSegment(destination))) return 'move-destination-boundary-unsupported';
        try {
            const pages = sources.map(source => printPage(source!, viewPrintOptions(source!)));
            if (docs.some((doc, i) => doc.model.getValue() !== pages[i].text)) return 'move-noncanonical-document-unsupported';
            const target = targetById(this.targetId) as Any;
            const before: TargetMovePair = {source: clone(request.expected), destination: clone({blocks: target.blocks._blocks,
                comments: target.comments ?? {}, frames: target.frames?._frames ?? {}, scripts: target.blocks._scripts, assign: target.codeFiles.assign})};
            const at = destination ? this.offsetsOf(destination)! : {start: 0};
            const relative = start - at.start, original = gap ? pages[1].text : destination!.text;
            const meaning = moveTokens(original.slice(0, relative) + text + original.slice(end - at.start));
            const sockets: Array<{parentId: string | null; input?: string; pageId: string}> = gap && !expression ? [{parentId: null, pageId: this.pageId}] : [];
            if (expression && destination) {
                const baseline = compileSegment(destination.text, {base: sources[1]!.blocks, baseComments: sources[1]!.comments,
                    topId: destination.topId!, declarations: this.declarationsFor(sources[1]!), schema: sources[1]!.schema,
                    ...sources[1]!.compile, anchors: destination.map});
                const replaced = original.slice(0, relative) + text + original.slice(end - at.start);
                const candidate = compileSegment(replaced, {base: sources[1]!.blocks, baseComments: sources[1]!.comments,
                    topId: destination.topId!, declarations: this.declarationsFor(sources[1]!), schema: sources[1]!.schema, ...sources[1]!.compile, anchors: destination.map});
                if (!baseline.ok || !candidate.ok) return 'move-expression-map-missing';
                const inserted = candidate.map.filter(span => span.kind === 'expression' && span.start === relative && span.end === relative + text.length);
                for (const owner of Object.values(sources[1]!.blocks)) {
                    const span = baseline.map.find(item => item.id === owner.id);
                    if (!span || span.start > relative || span.end < end - at.start) continue;
                    const mapped = candidate.map.find(item => item.kind === span.kind && item.start === span.start && item.end === span.end + text.length - (end - start));
                    if (!mapped) continue;
                    for (const input of Object.keys(owner.inputs)) if (inserted.some(item => candidate.blocks?.[mapped.id]?.inputs[input]?.block === item.id)) sockets.push({parentId: owner.id, input, pageId: this.pageId});
                }
            } else for (const entry of destination?.map.filter(item => item.kind === 'statement') ?? []) {
                const parent = sources[1]!.blocks[entry.id]; if (!parent) continue;
                if (relative >= entry.end && /^[;\s]*$/.test(original.slice(entry.end, relative))) sockets.push({parentId: parent.id, pageId: this.pageId});
                if (relative <= entry.start && /^\s*$/.test(original.slice(relative, entry.start)) && parent.parent) {
                    const owner = sources[1]!.blocks[parent.parent];
                    if (owner?.next === parent.id) sockets.push({parentId: owner.id, pageId: this.pageId});
                    else for (const [input, slot] of Object.entries(owner?.inputs ?? {})) if (slot.block === parent.id && !slot.shadow) sockets.push({parentId: owner.id, input, pageId: this.pageId});
                }
                if (relative >= entry.start && relative <= entry.end) for (const input of Object.keys(parent.inputs)) {
                    if (sources[1]!.schema?.[parent.opcode]?.inputs[input]?.type !== 'stack' || parent.inputs[input].shadow) continue;
                    let tail = parent.inputs[input].block; const seen = new Set<string>();
                    while (tail && sources[1]!.blocks[tail]?.next && !seen.has(tail)) {seen.add(tail); tail = sources[1]!.blocks[tail].next ?? null;}
                    sockets.push(tail ? {parentId: tail, pageId: this.pageId} : {parentId: parent.id, input, pageId: this.pageId});
                }
            }
            const matches = new Map<string, TargetMovePair>();
            for (const socket of sockets) try {
                const pair = planTargetMove(before, request.token.blockId, socket, {source: sources[0]!, destination: sources[1]!}, expression).after;
                pair.destination = this.projectMoveFrames(before.destination, pair.destination,
                    frameGap?.topId ? {frameId: frameGap.topId, blockId: request.token.blockId, at: start} : undefined);
                if (gap) {pair.destination.blocks[request.token.blockId].x ??= before.source.blocks[sourceSegment.topId].x ?? 0;
                    pair.destination.blocks[request.token.blockId].y ??= before.source.blocks[sourceSegment.topId].y ?? 0;}
                const projected = this.crossProjection(sources[1]!, pair.destination), page = printPage(projected, viewPrintOptions(projected));
                const printed = gap ? page : printSegmentOf(projected, page, destination!.topId!, viewPrintOptions(projected));
                if (printed && moveTokens(printed.text) === meaning) matches.set(JSON.stringify(socket), pair);
            } catch { /* Reject ambiguity, local identities and unsafe shape policies. */ }
            if (matches.size !== 1) return 'move-target-boundary-ambiguous-or-invalid';
            const next = [...matches.values()][0];
            const roots = [[sourceSegment.topId], destination?.topId ? [destination.topId] : []];
            const entries = docs.map((doc, i): CrossMoveEntry => {
                const snapshot = i === 0 ? next.source : next.destination;
                const projection = doc.crossProjection(sources[i]!, snapshot);
                const afterRoots = i === 0 ? roots[0].filter(id => !!snapshot.blocks[id]?.topLevel) : [...roots[1], ...(gap ? [request.token.blockId] : [])];
                return {doc, before: doc.model.getAlternativeVersionId(), after: 0, old: doc.moveSide(sources[i]!, roots[i]), next: doc.moveSide(projection, afterRoots)};
            });
            const sides = entries.map(entry => ({targetId: entry.doc.targetId,
                before: {roots: entry.old.roots, blocks: entry.old.compiled.blocks!, comments: entry.old.compiled.comments!},
                after: {roots: entry.next.roots, blocks: entry.next.compiled.blocks!, comments: entry.next.compiled.comments!},
                rootPages: {before: Object.fromEntries(entry.old.roots.map(id => [id, entry.doc.pageId])), after: Object.fromEntries(entry.next.roots.map(id => [id, entry.doc.pageId]))},
                frames: entry.doc.moveFrameMembership(entry.old, entry.next)}));
            const nativeHost = createCrossTargetMoveHost();
            const prepared = prepareCrossTargetMove({source: sides[0], destination: sides[1]}, {
                ...nativeHost, installTicket: (ticket, replay) => nativeHost.installTicket?.(ticket, forward => {
                    if (entries.some(entry => entry.doc.disposed || entry.doc.model.isDisposed() || entry.doc.hasLocal)) return 'move-peer-history-changed';
                    for (const entry of entries) entry.doc.moving = true;
                    try {return replay(forward);} finally {for (const entry of entries) {entry.doc.moving = false; entry.doc.crossNotify();}}
                })});
            const record: CrossMove = {entries, old: before.source, next: next.source};
            let landed = false, initial = true;
            const adoption: CrossTargetMoveAdoption = {
                capture: () => entries.map(entry => ({version: entry.doc.model.getAlternativeVersionId(), side: initial ? entry.old :
                    entry.doc.model.getValue() === entry.next.page.text ? entry.next : entry.old})),
                restore: saved => {for (const [i, entry] of entries.entries()) {
                    const item = (saved as Array<{version: number; side: MoveSide}>)[i];
                    if (entry.doc.model.getAlternativeVersionId() !== item.version) {entry.doc.writing++; try {(entry.doc.model as Any)[item.version === entry.before ? 'undo' : 'redo']();} finally {entry.doc.writing--;}}
                    entry.doc.adoptMove(item.side);
                }},
                adopt: direction => {
                    for (const entry of entries) {
                        const side = direction === 'forward' ? entry.next : entry.old;
                        if (initial) {entry.doc.write(diffEdits(entry.old.page.text, side.page.text).map(edit => ({range: entry.doc.rangeAt(edit.offset, edit.offset + edit.remove), text: edit.insert})), 'user');
                            entry.after = entry.doc.model.getAlternativeVersionId();}
                        else if (entry.doc.model.getValue() !== side.page.text) {
                            const from = direction === 'forward' ? entry.old : entry.next;
                            if (entry.doc.hasLocal || entry.doc.model.getValue() !== from.page.text ||
                                entry.doc.model.getAlternativeVersionId() !== (direction === 'forward' ? entry.before : entry.after)) throw new Error('move-peer-history-changed');
                            entry.doc.writing++; try {(entry.doc.model as Any)[direction === 'forward' ? 'redo' : 'undo']();} finally {entry.doc.writing--;}
                        }
                        entry.doc.adoptMove(side);
                    }
                },
                verify: direction => entries.every(entry => {const side = direction === 'forward' ? entry.next : entry.old;
                    return entry.doc.moveFits(side) && entry.doc.model.getValue() === side.page.text;}) ? null : 'move-model-or-context-readback-mismatch'
            };
            record.targetAdoption = adoption;
            return {verifiedDuringStage: true, stage: () => {
                if (entries.some(entry => entry.doc.model.getAlternativeVersionId() !== entry.before || entry.doc.hasLocal)) throw new Error('move-changed-during-prepare');
                for (const entry of entries) {entry.doc.moving = true; entry.doc.crossMoves.push(record);}
                record.targetLanding = prepared.land(adoption); initial = false; landed = true;
            }, verify: () => landed ? null : 'move-not-landed', rollback: () => {
                if (landed) return; record.aborted = true;
                for (const entry of entries) {entry.after ||= entry.doc.model.getAlternativeVersionId(); entry.doc.moving = false;}
            }, publish: () => {for (const entry of entries) {entry.doc.moving = false; entry.doc.crossNotify();}}};
        } catch (error) {return error instanceof Error ? error.message : 'move-target-prepare-failed';}
    }

    private prepareCrossMove(request: MoveRequest): PreparedMove | string {
        let peer = docOf(this.targetId, request.token.sourcePageId);
        if (!peer) {
            const source = sourceOf(this.targetId, request.token.sourcePageId);
            if (!source || Object.keys(source.blocks).length > 5000) return 'move-source-document-requires-preload';
            // Draft restoration is async even for small pages. Acquisition belongs to
            // preloadMoveSource BEFORE capture, never to this synchronous restored commit.
            return 'move-source-document-requires-preload';
        }
        const docs = [peer, this];
        if (docs.some(doc => doc.disposed || doc.model.isDisposed() || doc.broken || doc.moving || doc.flushing ||
            !doc.editable || !doc.draftsLoaded || doc.hasLocal || doc.status().phase !== 'synced')) return 'move-document-not-synced';
        const sources = docs.map(doc => sourceOf(doc.targetId, doc.pageId));
        if (sources.some(source => !source)) return 'move-source-missing';
        const {start, end, text} = request.insertion;
        const expression = start !== end;
        const frameGap = this.moveFrameGap(start, end);
        const destination = frameGap ? null : this.segmentAt(this.model.getPositionAt(start));
        const gap = !!frameGap || (!destination && this.list.every(segment => {const at = this.offsetsOf(segment); return !!at && (start < at.start || start > at.end);}));
        if (!gap && (!destination?.topId || destination.kind !== 'script' || this.stateOf(destination) !== 'synced')) return 'move-destination-boundary-unsupported';
        const sourceSegment = peer.list.find(segment => segment.kind === 'script' && segment.topId &&
            segmentBlocks(sources[0]!.blocks, segment.topId).blocks[request.token.blockId]);
        if (!sourceSegment?.topId) return 'move-source-not-on-page';
        if (!peer.canEditSegment(sourceSegment) || (destination && !this.canEditSegment(destination))) return 'move-stale-or-locked';
        try {
            const pages = sources.map(source => printPage(source!, viewPrintOptions(source!)));
            if (docs.some((doc, i) => doc.model.getValue() !== pages[i].text)) return 'move-noncanonical-document-unsupported';
            let next: MoveSnapshot;
            if (expression) {
                if (!destination) return 'move-expression-destination-missing';
                next = this.expressionMove(request, sources[1]!, destination, false);
            } else {
            const at = destination ? this.offsetsOf(destination)! : {start: 0};
            const relative = start - at.start, original = gap ? pages[1].text : destination!.text;
            const meaning = moveTokens(original.slice(0, relative) + text + original.slice(relative));
            const sockets: Array<{parentId: string | null; input?: string; pageId: string}> = gap ? [{parentId: null, pageId: this.pageId}] : [];
            for (const entry of destination?.map.filter(item => item.kind === 'statement') ?? []) {
                const parent = sources[1]!.blocks[entry.id]; if (!parent) continue;
                if (relative >= entry.end && /^[;\s]*$/.test(destination!.text.slice(entry.end, relative))) sockets.push({parentId: parent.id, pageId: this.pageId});
                if (relative <= entry.start && /^\s*$/.test(destination!.text.slice(relative, entry.start)) && parent.parent) {
                    const owner = sources[1]!.blocks[parent.parent];
                    if (owner?.next === parent.id) sockets.push({parentId: owner.id, pageId: this.pageId});
                    else for (const [input, slot] of Object.entries(owner?.inputs ?? {})) if (slot.block === parent.id && !slot.shadow) sockets.push({parentId: owner.id, input, pageId: this.pageId});
                }
                if (relative >= entry.start && relative <= entry.end) for (const input of Object.keys(parent.inputs)) {
                    if (!/^SUBSTACK\d*$/.test(input) || parent.inputs[input].shadow) continue;
                    let tail = parent.inputs[input].block; const seen = new Set<string>();
                    while (tail && sources[1]!.blocks[tail]?.next && !seen.has(tail)) {seen.add(tail); tail = sources[1]!.blocks[tail].next ?? null;}
                    sockets.push(tail ? {parentId: tail, pageId: this.pageId} : {parentId: parent.id, input, pageId: this.pageId});
                }
            }
            const matches = new Map<string, MoveSnapshot>();
            for (const socket of sockets) try {
                const snapshot = this.projectMoveFrames(request.expected, planStatementMove(request.expected, request.token.blockId, socket),
                    frameGap?.topId ? {frameId: frameGap.topId, blockId: request.token.blockId, at: start} : undefined);
                const projected = this.crossProjection(sources[1]!, snapshot), page = printPage(projected, viewPrintOptions(projected));
                const printed = gap ? page : printSegmentOf(projected, page, destination!.topId!, viewPrintOptions(projected));
                if (printed && moveTokens(printed.text) === meaning) matches.set(JSON.stringify(socket), snapshot);
            } catch { /* Invalid or lossy sockets are never candidates. */ }
            if (matches.size !== 1) return 'move-destination-boundary-ambiguous-or-invalid';
            next = [...matches.values()][0];
            }
            if (gap) {
                // Fix new-root coordinates before proof/landing; landSegments must not
                // invent geometry after the captured next snapshot has been established.
                const moved = next.blocks[request.token.blockId], origin = request.expected.blocks[sourceSegment.topId];
                moved.x ??= origin.x ?? 0; moved.y ??= origin.y ?? 0;
            }
            const oldRoots = [[sourceSegment.topId], destination?.topId ? [destination.topId] : []];
            const entries = docs.map((doc, i): CrossMoveEntry => {
                const projection = doc.crossProjection(sources[i]!, next);
                const roots = i === 0 ? oldRoots[i].filter(root => next.blocks[root]?.topLevel && (next.assign[root] ?? (targetById(this.targetId) as Any)?.codeFiles?.files?.[0]?.id) === doc.pageId) :
                    [...oldRoots[i], ...(gap ? [request.token.blockId] : [])];
                return {doc, before: doc.model.getAlternativeVersionId(), after: 0,
                    old: doc.moveSide(sources[i]!, oldRoots[i]), next: doc.moveSide(projection, roots)};
            });
            const record: CrossMove = {entries, old: clone(request.expected), next};
            const versions = docs.map(doc => doc.model.getVersionId()); let landed = false;
            return {verifiedDuringStage: true, stage: () => {
                if (docs.some((doc, i) => doc.model.getVersionId() !== versions[i] || doc.hasLocal) || !this.crossSnapshotFits(record.old)) throw new Error('move-changed-during-prepare');
                for (const entry of entries) {entry.doc.moving = true; entry.doc.crossMoves.push(record);}
                for (const entry of entries) {
                    entry.doc.write(diffEdits(entry.old.page.text, entry.next.page.text).map(edit => ({range: entry.doc.rangeAt(edit.offset, edit.offset + edit.remove), text: edit.insert})), 'user');
                    entry.after = entry.doc.model.getAlternativeVersionId();
                }
                this.landCrossMove(record, false); landed = true;
            }, verify: () => landed ? null : 'move-not-landed', rollback: () => {
                if (landed) return; record.aborted = true;
                for (const entry of entries) {
                    entry.after ||= entry.doc.model.getAlternativeVersionId();
                    if (entry.doc.model.getAlternativeVersionId() !== entry.before) {entry.doc.writing++; try {(entry.doc.model as Any).undo();} finally {entry.doc.writing--;}}
                    entry.doc.adoptMove(entry.old); entry.doc.moving = false;
                }
            }, publish: () => {for (const entry of entries) {entry.doc.moving = false; entry.doc.crossNotify();}}};
        } catch (error) {return error instanceof Error ? error.message : 'move-prepare-failed';}
    }

    private crossNotify(): void {
        try {this.renderMarks(); this.notifyState(); this.queueDrafts();
            for (const listener of this.listeners) listener({path: 'page', changed: this.list.map(segment => segment.key), added: [], removed: [], edits: 1});
        } catch (error) {console.warn('[codemode] move notification failed', error);}
    }

    private crossMoveContent(event: MonacoEditor.IModelContentChangedEvent): boolean {
        const version = this.model.getAlternativeVersionId(), observedText = this.model.getValue();
        const undo = !!event.isUndoing;
        // A new branch can reuse an undone move's BEFORE alternative version.
        // Match the newest document boundary AND its exact post-history text.
        const record = [...this.crossMoves].reverse().find(item => item.entries.some(entry => entry.doc === this &&
            entry.before !== entry.after && (undo ? entry.before : entry.after) === version &&
            (undo ? entry.old : entry.next).page.text === observedText));
        if (!record) return false;
        const peers = record.entries.filter(entry => entry.doc !== this);
        const moved: PageDoc[] = [];
        const inverse = (doc: PageDoc): void => {doc.writing++; try {(doc.model as Any)[undo ? 'redo' : 'undo']();} finally {doc.writing--;}};
        const sideOf = (entry: CrossMoveEntry): MoveSide => record.aborted ? entry.old : undo ? entry.next : entry.old;
        const restore = (): boolean => {
            for (const entry of [...peers].reverse().concat(record.entries.filter(entry => entry.doc === this))) {
                const doc = entry.doc, side = sideOf(entry);
                if (doc.disposed || doc.model.isDisposed() || (doc !== this && !moved.includes(doc))) continue;
                if (doc.model.getValue() !== side.page.text) inverse(doc);
                // Do not overwrite a peer's independent edit or adopt mismatched text.
                if (doc.model.getValue() !== side.page.text ||
                    doc.model.getAlternativeVersionId() !== (record.aborted || !undo ? entry.before : entry.after)) return false;
            }
            for (const entry of record.entries) if (!entry.doc.disposed && !entry.doc.model.isDisposed() &&
                entry.doc.model.getValue() === sideOf(entry).page.text) entry.doc.adoptMove(sideOf(entry));
            return true;
        };
        const finish = (): void => {for (const entry of record.entries) {
            entry.doc.moving = false; if (!entry.doc.disposed && !entry.doc.model.isDisposed()) entry.doc.crossNotify();
        }};
        let deferred = false;
        for (const entry of record.entries) entry.doc.moving = true;
        try {
            if (record.aborted) throw new Error('move-aborted');
            if (peers.some(entry => entry.doc.disposed || entry.doc.model.isDisposed() || entry.doc.hasLocal ||
                entry.doc.model.getAlternativeVersionId() !== (undo ? entry.after : entry.before) ||
                entry.doc.model.getValue() !== (undo ? entry.next : entry.old).page.text)) throw new Error('move-peer-history-changed');
            for (const entry of peers) {entry.doc.writing++; try {
                moved.push(entry.doc); (entry.doc.model as Any)[undo ? 'undo' : 'redo']();
                if (entry.doc.model.getAlternativeVersionId() !== (undo ? entry.before : entry.after) ||
                    entry.doc.model.getValue() !== (undo ? entry.old : entry.next).page.text) throw new Error('move-peer-history-readback-mismatch');
            } finally {entry.doc.writing--;}}
            this.landCrossMove(record, undo);
        } catch (error) {
            // Peers have free undo services, but the originating model is locked
            // inside its synchronous native event. Keep ALL docs suspended until
            // its inverse can run after that event returns.
            if (!restore()) {
                deferred = true;
                const fence = record.entries.map(entry => ({doc: entry.doc, model: entry.doc.model,
                    revision: entry.doc.revision, generation: entry.doc.crossMoves.length,
                    version: entry.doc.model.getVersionId(), alternative: entry.doc.model.getAlternativeVersionId(),
                    text: entry.doc.model.getValue()}));
                queueMicrotask(() => {
                    try {
                        if (this.disposed || this.model.isDisposed()) return;
                        const unchanged = fence.every(saved => !saved.doc.disposed && !saved.model.isDisposed() &&
                            saved.doc.model === saved.model && saved.doc.revision === saved.revision &&
                            saved.doc.crossMoves.length === saved.generation && saved.doc.crossMoves.includes(record) &&
                            saved.model.getVersionId() === saved.version && saved.model.getAlternativeVersionId() === saved.alternative &&
                            saved.model.getValue() === saved.text);
                        if (!unchanged || this.model.getAlternativeVersionId() !== version || this.model.getValue() !== observedText || !restore()) {
                            this.broken = 'move-model-readback-mismatch';
                            console.warn('[codemode] linked cross-page history rollback refused');
                        }
                    } catch (rollbackError) {
                        this.broken = 'move-model-readback-mismatch';
                        console.warn('[codemode] linked cross-page history rollback failed', rollbackError);
                    } finally {finish();}
                });
            }
            if (!record.aborted) console.warn('[codemode] linked cross-page undo/redo refused', error);
        } finally {if (!deferred) finish();}
        return true;
    }

    private linkedMoveContent(event: MonacoEditor.IModelContentChangedEvent): boolean {
        if (!event.isUndoing && !event.isRedoing) return false;
        if (this.crossMoves.length && this.crossMoveContent(event)) return true;
        const version = this.model.getAlternativeVersionId();
        // Undo then a new move reuses the BEFORE alternative version of the
        // discarded redo branch. The newest record owns that history boundary.
        const record = [...this.linkedMoves].reverse().find(item => event.isUndoing ? item.before === version : item.after === version);
        if (!record) return false;
        const from = record.aborted ? record.old : event.isUndoing ? record.next : record.old;
        const to = event.isUndoing ? record.old : record.next;
        const observedText = this.model.getValue();
        const notify = (): void => {this.renderMarks(); this.notifyState(); this.queueDrafts();};
        const restore = (): boolean => {
            if (this.model.getValue() !== from.page.text) {
                this.writing++;
                try {if (event.isUndoing) (this.model as Any).redo(); else (this.model as Any).undo();}
                finally {this.writing--;}
            }
            if (this.model.getValue() !== from.page.text) return false;
            this.adoptMove(from);
            return true;
        };
        let deferred = false;
        this.moving = true;
        try {
            if (record.aborted) throw new Error('move-aborted');
            this.landMove(from, to, true);
        } catch (error) {
            // Native Monaco locks its undo service while emitting this event.
            // Its inverse may be refused until the originating undo/redo returns.
            // Never adopt mismatched text, and keep ordinary flushing suspended.
            if (!restore()) {
                deferred = true;
                queueMicrotask(() => {
                    try {
                        if (this.disposed || this.model.isDisposed()) return;
                        if (this.model.getAlternativeVersionId() !== version || this.model.getValue() !== observedText || !restore()) {
                            this.broken = 'move-model-readback-mismatch';
                            console.warn('[codemode] linked move history rollback refused');
                        }
                    } catch (rollbackError) {
                        this.broken = 'move-model-readback-mismatch';
                        console.warn('[codemode] linked move history rollback failed', rollbackError);
                    } finally {this.moving = false; if (!this.disposed) notify();}
                });
            }
            if (!record.aborted) console.warn('[codemode] linked move undo/redo refused', error);
        } finally {if (!deferred) this.moving = false;}
        if (!deferred) notify();
        return true; // never schedule ordinary per-segment flush for the union.
    }

    /** Verified dirty-slice union; keep the VM/model boundary synchronous and observer-silent. */
    private landProcedure(prepared: PreparedProcedureBackend,
        dirty: Map<PageDoc, {version: number; text: string; jobs: SegmentJob[]}>): void {
        const participants = [...docs.values()].filter(doc => prepared.plan.affectedTargetIds.includes(doc.targetId));
        if (!participants.includes(this)) participants.push(this);
        const entries: ProcedureEntry[] = participants.map(doc => {
            const proof = dirty.get(doc);
            if (doc.isDisposed || doc.stale || doc.broken || !doc.editable || !doc.draftsLoaded || doc.moving ||
                (doc !== this && doc.flushing) || doc.largeCompiles.size || doc.largeCheck ||
                (proof && (proof.version !== doc.model.getVersionId() || proof.text !== doc.model.getValue())) ||
                doc.list.some(item => item.conflict || item.gone || (doc.textOf(item) !== item.text &&
                    !proof?.jobs.some(job => job.tag === item && job.compiled.ok)))) {
                throw new Error('procedure-document-not-synced-or-worker-pending');
            }
            const source = sourceOf(doc.targetId, doc.pageId);
            if (!source) throw new Error('procedure-page-unavailable');
            const old = doc.moveSide(source, pageScripts(source.blocks).map(root => root.id));
            // Restore ALL original segment slices, preserving untouched gaps/frame wrappers.
            // A proof only authorizes its successfully compiled dirty scripts, never an arbitrary doc.
            let baseline = doc.model.getValue();
            const replacements = doc.list.filter(item => doc.textOf(item) !== item.text)
                .map(item => ({item, at: doc.offsetsOf(item)})).sort((a, b) => (b.at?.start ?? -1) - (a.at?.start ?? -1));
            for (const {item, at} of replacements) {
                if (!at) throw new Error('procedure-segment-range-unavailable');
                baseline = baseline.slice(0, at.start) + item.text + baseline.slice(at.end);
            }
            if (baseline !== old.page.text) throw new Error('procedure-noncanonical-document-unsupported');
            let history: ProcedureHistory;
            doc.writing++;
            try {history = probeProcedureHistory(doc.model, old.page.text);} finally {doc.writing--;}
            return {doc, old, history, before: history.states[0].version, after: 0};
        });
        let initial = true;
        const inventoryFits = (): boolean => [...docs.values()].filter(doc => prepared.plan.affectedTargetIds.includes(doc.targetId))
            .every(doc => participants.includes(doc)) && entries.every(entry => !entry.doc.isDisposed);
        const record: LinkedProcedure = {entries, adoption: {
            capture: () => {
                if (!inventoryFits()) throw new Error('procedure-open-document-inventory-changed');
                return entries.map(entry => {
                    const doc = entry.doc;
                    if (!doc.editable || !doc.draftsLoaded || doc.stale || doc.broken || doc.largeCompiles.size || doc.largeCheck ||
                        !canApplyCode(doc.targetId, doc.pageId, false)) {
                        throw new Error('procedure-document-stale-draft-or-locked');
                    }
                    const checkpoint = entry.history.states.find(state => state.text === doc.model.getValue() &&
                        state.version === doc.model.getAlternativeVersionId());
                    if (!checkpoint || (!initial && !procedureHistoryFits(doc.model, entry.history, false) &&
                        !procedureHistoryFits(doc.model, entry.history, true) &&
                        !startsProcedureHistoryReplay(doc.model, entry.history, false) &&
                        !startsProcedureHistoryReplay(doc.model, entry.history, true))) throw new Error('procedure-peer-history-changed');
                    return {entry, checkpoint,
                        list: doc.list.map(item => ({item: {...item}, at: doc.offsetsOf(item)!})), printed: doc.printed,
                        declarations: doc.declarations, frames: doc.frames, notes: doc.notes,
                        touched: doc.touched, revision: doc.revision, checkRun: doc.checkRun};
                });
            },
            restore: saved => {
                for (const snapshot of saved as Any[]) {
                    const doc = snapshot.entry.doc as PageDoc;
                    try {
                        doc.writing++;
                        try {restoreProcedureHistory(doc.model, snapshot.entry.history, snapshot.checkpoint);}
                        finally {doc.writing--;}
                        const ids = doc.model.deltaDecorations(doc.list.map(item => item.decoration), snapshot.list.map(({at}: Any) =>
                            ({range: doc.rangeAt(at.start, at.end), options: SEGMENT_DECORATION})));
                        doc.list = snapshot.list.map(({item}: Any, index: number) => ({...item, decoration: ids[index]}));
                        doc.byKey = new Map(doc.list.map(item => [item.key, item]));
                        for (const key of ['printed', 'declarations', 'frames', 'notes', 'touched', 'revision', 'checkRun'] as const) {
                            (doc as Any)[key] = snapshot[key];
                        }
                        doc.cacheRegions();
                    } catch (error) {console.warn('[codemode] procedure model rollback failed', error);}
                }
            },
            adopt: direction => {
                for (const entry of entries) {
                    const doc = entry.doc;
                    if (initial) {
                        const source = sourceOf(doc.targetId, doc.pageId);
                        if (!source) throw new Error('procedure-page-unavailable');
                        entry.next = doc.moveSide(source, pageScripts(source.blocks).map(root => root.id));
                        // Same-page callers are generated too: diff from the edited model, not
                        // from the old VM page, so signature typing is never overwritten.
                        doc.write(diffEdits(doc.model.getValue(), entry.next.page.text).map(edit =>
                            ({range: doc.rangeAt(edit.offset, edit.offset + edit.remove), text: edit.insert})), 'user');
                        doc.model.pushStackElement();
                        entry.after = doc.model.getAlternativeVersionId();
                        const endpoint = {text: doc.model.getValue(), version: entry.after};
                        if (entry.history.states[entry.history.states.length - 1].version !== endpoint.version) {
                            entry.history = {states: [...entry.history.states, endpoint]};
                        }
                        doc.writing++;
                        try {entry.history = probeProcedureHistory(doc.model, entry.old.page.text);} finally {doc.writing--;}
                        entry.before = entry.history.states[0].version;
                    } else {
                        doc.writing++;
                        try {walkProcedureHistory(doc.model, entry.history, direction === 'forward');}
                        finally {doc.writing--;}
                    }
                    doc.adoptMove(direction === 'forward' ? entry.next! : entry.old);
                }
            },
            verify: direction => {
                if (!inventoryFits()) return 'procedure-open-document-inventory-changed';
                for (const entry of entries) {
                    const side = direction === 'forward' ? entry.next! : entry.old;
                    if (!entry.doc.moveFits(side) || entry.doc.model.getValue() !== side.page.text ||
                        !procedureHistoryFits(entry.doc.model, entry.history, direction === 'forward') ||
                        !canApplyCode(entry.doc.targetId, entry.doc.pageId, false)) return 'procedure-model-readback-or-lock-mismatch';
                }
                return null;
            }
        }};
        for (const entry of entries) {entry.doc.moving = true; entry.doc.linkedProcedures.push(record);}
        try {
            record.landing = prepared.land(record.adoption); initial = false;
            const replay = record.landing.replay.bind(record.landing);
            record.landing.replay = (forward, adoption) => {
                const held = entries.map(entry => ({doc: entry.doc, moving: entry.doc.moving}));
                for (const {doc} of held) doc.moving = true;
                try {return replay(forward, adoption);}
                finally {
                    for (const {doc, moving} of held) doc.moving = moving;
                    for (const {doc, moving} of held) if (!moving) doc.crossNotify();
                }
            };
        }
        catch (error) {
            for (const entry of entries) entry.doc.linkedProcedures = entry.doc.linkedProcedures.filter(item => item !== record);
            throw error;
        } finally {for (const entry of entries) entry.doc.moving = false;}
        for (const entry of entries) entry.doc.crossNotify();
    }

    private procedureContent(event: MonacoEditor.IModelContentChangedEvent): boolean {
        if (!event.isUndoing && !event.isRedoing) return false;
        // An undone migration and a new branch can share the same BEFORE version.
        // The newest record owns that boundary, not the abandoned redo branch.
        const forward = !!event.isRedoing;
        // An inactive procedure ticket must not swallow a newer MOVE sharing its baseline.
        const record = [...this.linkedProcedures].reverse().find(item => item.landing &&
            forward !== (item.landing.ticket.direction === 'forward') && item.entries.some(entry => entry.doc === this && entry.next &&
                startsProcedureHistoryReplay(this.model, entry.history, forward)));
        if (!record?.landing) return false;
        const entries = record.entries;
        const endpoint = (entry: typeof entries[number], direction: boolean) =>
            entry.history.states[direction ? entry.history.states.length - 1 : 0];
        const fits = (entry: typeof entries[number], direction: boolean): boolean =>
            !entry.doc.isDisposed && procedureHistoryFits(entry.doc.model, entry.history, direction);
        const finish = (): void => {
            for (const entry of entries) entry.doc.moving = false;
            for (const entry of entries) if (!entry.doc.isDisposed) entry.doc.crossNotify();
        };
        const failClosed = (error: unknown): void => {
            for (const entry of entries) if (!entry.doc.isDisposed) entry.doc.broken = 'procedure-model-readback-mismatch';
            console.warn('[codemode] linked procedure history rollback failed', error);
        };
        const fence = () => entries.map(entry => ({entry, model: entry.doc.model, revision: entry.doc.revision,
            generation: entry.doc.linkedProcedures.length, version: entry.doc.model.getVersionId(),
            text: entry.doc.model.getValue(), alternative: entry.doc.model.getAlternativeVersionId()}));
        const unchanged = (saved: ReturnType<typeof fence>): boolean => saved.every(({entry, model, revision, generation, version, text, alternative}) =>
            !entry.doc.isDisposed && entry.doc.model === model && entry.doc.revision === revision &&
            entry.doc.linkedProcedures.length === generation && entry.doc.linkedProcedures.includes(record) &&
            model.getVersionId() === version && model.getValue() === text && model.getAlternativeVersionId() === alternative);
        const restore = (): boolean => {
            // Staged rollback restores the first native event checkpoint. Reverse
            // that event too, without clearing or writing over any native history.
            // Peers must already be at their staged rollback endpoints. Never
            // consume independent peer history to hide a failed backend rollback.
            if (entries.some(entry => entry.doc !== this && !fits(entry, !forward))) return false;
            const entry = entries.find(item => item.doc === this)!;
            if (entry.doc.isDisposed) return false;
            entry.doc.writing++;
            try {restoreProcedureHistory(entry.doc.model, entry.history, endpoint(entry, !forward));}
            catch {return false;}
            finally {entry.doc.writing--;}
            return entries.every(item => fits(item, !forward) && item.doc.moveFits(forward ? item.old : item.next!));
        };
        const attempt = (): boolean => {
            let problem: string | null = 'procedure-peer-history-changed';
            if (entries.every(entry => !entry.doc.isDisposed && !entry.doc.broken &&
                (entry.doc === this || fits(entry, !forward)))) {
                try {problem = record.landing!.replay(forward);}
                catch (error) {problem = String(error);}
                for (const entry of entries) entry.doc.moving = true;
                if (!problem && entries.some(entry => !fits(entry, forward) ||
                    !entry.doc.moveFits(forward ? entry.next! : entry.old))) {
                    failClosed('procedure replay endpoint mismatch');
                    return true; // Unknown VM state: do not silently inverse just the models.
                }
            }
            if (!problem) return true;
            console.warn('[codemode] linked procedure undo/redo refused', problem);
            return restore();
        };
        for (const entry of entries) entry.doc.moving = true;
        const defer = (action: () => boolean): void => {
            const saved = fence();
            queueMicrotask(() => {
                try {if (!unchanged(saved) || !action()) failClosed('procedure deferred replay/rollback fenced');}
                catch (error) {failClosed(error);}
                finally {finish();}
            });
        };
        // Multi-unit owner replay needs the initiating native undo service again.
        // Monaco keeps it locked until this synchronous content event returns.
        const initiating = entries.find(entry => entry.doc === this)!;
        if (!fits(initiating, forward)) defer(attempt);
        else {
            let restored = false;
            try {restored = attempt();} catch (error) {failClosed(error); restored = true;}
            if (restored) finish();
            else defer(restore);
        }
        return true; // Never fall through to ordinary per-segment landing.
    }

    /* 改 model -------------------------------------------------------------- */

    private rangeAt(start: number, end: number): IRange {
        const from = this.model.getPositionAt(start);
        const to = this.model.getPositionAt(end);
        return new this.monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
    }

    private offsetsOf(segment: DocSegment): {start: number; end: number} | null {
        const range = this.model.getDecorationRange(segment.decoration);
        if (!range) return null;
        return {start: this.model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn}),
            end: this.model.getOffsetAt({lineNumber: range.endLineNumber, column: range.endColumn})};
    }

    /**
     * 写进 model 的唯一入口。三种写法：
     *  - `user`：替用户做的编辑（格式化、丢弃修改、选冲突的一边）。进撤销栈，Ctrl+Z 能找回；
     *  - `sync`：不是用户的意思（积木那边改了、只读的地方被恢复）。也进撤销栈 —— 不进的话栈里早先的记录位置全错 ——
     *    但记下它是哪一次，用户按撤销撤到它时自动跳过去再放回来（afterUndo），所以用户撤不掉别处对积木的改动；
     *  - `reset`：整篇换掉，撤销栈清空。
     */
    private write(edits: Array<{range: IRange; text: string}>, mode: 'user' | 'sync' | 'reset', items: ExternalWrite['items'] = [],
        structural = false): void {
        if (!edits.length) return;
        this.writing++;
        try {
            if (mode === 'reset') {
                this.model.setValue(edits[0].text);
                this.external = [];
                this.crossed = [];
            } else {
                this.model.pushStackElement();
                const before = this.model.getAlternativeVersionId();
                this.model.pushEditOperations(null, edits.map(edit => ({range: edit.range, text: edit.text, forceMoveMarkers: false})), () => null);
                this.model.pushStackElement();
                if (mode === 'sync') {
                    this.external.push({before, after: this.model.getAlternativeVersionId(), items, ...(structural ? {structural} : {})});
                    if (this.external.length > MAX_EXTERNAL) this.external.shift();
                }
            }
        } finally {
            this.writing--;
        }
        this.stats.edits += edits.length;
    }

    private replaceAll(text: string): void {
        // setValue 会把 model 上的装饰全部清掉，手里的 id 作废
        this.marks = [];
        this.write([{range: this.model.getFullModelRange(), text}], 'reset');
        this.monaco.editor.setModelMarkers(this.model, MARKER_OWNER, []);
    }

    /** 起点相同的两处编辑（一处纯插入、一处删除）并成一处：Monaco 不收重叠的编辑 */
    private mergeTouching(edits: Edit[]): Edit[] {
        const sorted = edits.slice().sort((a, b) => a.start - b.start || a.end - b.end);
        const merged: Edit[] = [];
        for (const edit of sorted) {
            const last = merged[merged.length - 1];
            if (last && last.start === last.end && edit.start === last.start) {
                merged[merged.length - 1] = {start: last.start, end: edit.end, text: last.text + edit.text,
                    places: [...last.places, ...edit.places.map(place => ({...place, offset: place.offset + last.text.length}))]};
            } else merged.push(edit);
        }
        return merged;
    }

    /** 删掉一块文本连同它前面的空行（它排在最前面时删它后面的） */
    private removalOf(text: string, at: {start: number; end: number}): {start: number; end: number} {
        let before = at.start;
        while (before > 0 && /\s/.test(text[before - 1])) before--;
        if (before > 0) return {start: before, end: at.end};
        let after = at.end;
        while (after < text.length && /\s/.test(text[after])) after++;
        return {start: at.start, end: after};
    }

    /**
     * 一批互不重叠的编辑（位置都是改之前的）一次写进去，然后把每一段的跟踪范围对一遍：被换掉的段摆到新文本上；
     * 没碰的段 Monaco 自己会挪，这里只核对，对不上的摆正。最后核对被写到的段，对不上就整篇重来。
     *
     * 整段替换在写的时候拆成这一段里真正不同的几处：没变的字不动，光标和段的跟踪范围都留在原处。
     */
    private commit(edits: Edit[], mode: 'user' | 'sync', items: ExternalWrite['items'] = [], structural = false,
        deferRegionsToChanged = false): void {
        if (!edits.length) return;
        edits.sort((a, b) => a.start - b.start || a.end - b.end);
        // 没被这批编辑写到的段：按「前面的编辑一共让文本长了多少」算出它该在哪
        const placed = new Map<DocSegment, string>();
        for (const edit of edits) {
            for (const place of edit.places) placed.set(place.segment, edit.text.slice(place.offset, place.offset + place.length));
        }
        const before = new Map<DocSegment, {start: number; end: number}>();
        for (const segment of this.list) {
            if (placed.has(segment)) continue;
            const at = this.offsetsOf(segment);
            if (at) before.set(segment, at);
        }
        const fine: Array<{range: IRange; text: string}> = [];
        for (const edit of edits) {
            const current = this.model.getValueInRange(this.rangeAt(edit.start, edit.end));
            if (!current || !edit.text) {
                fine.push({range: this.rangeAt(edit.start, edit.end), text: edit.text});
                continue;
            }
            for (const part of diffEdits(current, edit.text)) {
                fine.push({range: this.rangeAt(edit.start + part.offset, edit.start + part.offset + part.remove), text: part.insert});
            }
        }
        this.write(fine, mode, items, structural);
        const expected = new Map<DocSegment, {start: number; end: number}>();
        let delta = 0;
        const shifts: Array<{start: number; end: number; delta: number}> = [];
        for (const edit of edits) {
            for (const place of edit.places) {
                expected.set(place.segment, {start: edit.start + delta + place.offset, end: edit.start + delta + place.offset + place.length});
            }
            const grown = edit.text.length - (edit.end - edit.start);
            shifts.push({start: edit.start, end: edit.end, delta: grown});
            delta += grown;
        }
        const shift = (offset: number, edge: 'start' | 'end'): number => {
            let moved = offset;
            for (const item of shifts) {
                if (item.end > offset) break;
                // 正好插在一段的末尾：那是接在它后面的新内容，不算进这一段
                if (edge === 'end' && item.start === item.end && item.end === offset) continue;
                moved += item.delta;
            }
            return moved;
        };
        for (const [segment, at] of before) expected.set(segment, {start: shift(at.start, 'start'), end: shift(at.end, 'end')});
        const fixes: Array<{id: string; range: IRange}> = [];
        for (const segment of this.list) {
            const want = expected.get(segment);
            if (!want) continue;
            const now = this.offsetsOf(segment);
            if (!now || now.start !== want.start || now.end !== want.end) {
                fixes.push({id: segment.decoration, range: this.rangeAt(want.start, want.end)});
                if (!placed.has(segment)) this.stats.repaired++;
            }
        }
        if (fixes.length) this.moveDecorations(fixes);
        for (const [segment, text] of placed) {
            if (!this.list.includes(segment)) continue;
            const range = this.rangeOf(segment);
            if (!range || this.model.getValueInRange(range) !== text) {
                console.warn('[codemode] 段表和文本对不上，整篇重来', segment.key);
                this.rebuildKeeping();
                return;
            }
        }
        // Opt-in only for a sync-refresh caller that immediately reaches changed(),
        // without an intervening callback, await, region read, or user-edit operation.
        // Native write/decoration callbacks above have already run; changed() must
        // compute regions from live authority, never reuse guards from this commit.
        // In particular, retryFailed()/touch() can notify listeners: those paths
        // must retain the default cache. User commits always retain it as well.
        if (!deferRegionsToChanged || mode !== 'sync') this.cacheRegions();
    }

    /** 挪装饰，id 不换（别的地方拿 id 当这一段的句柄） */
    private moveDecorations(fixes: Array<{id: string; range: IRange}>): void {
        (this.model as Any).changeDecorations((accessor: {changeDecoration: (id: string, range: IRange) => void}) => {
            for (const fix of fixes) accessor.changeDecoration(fix.id, fix.range);
        });
    }

    /** 换掉一段的身份（顶层积木换了、新脚本有了积木、脚本没了留成新脚本）：跟踪范围不换 */
    private replaceSegment(segment: DocSegment, patch: Partial<DocSegment>): DocSegment {
        const next = {...segment, ...patch} as DocSegment;
        for (const key of Object.keys(next) as Array<keyof DocSegment>) if (next[key] === undefined) delete next[key];
        const index = this.list.indexOf(segment);
        if (index >= 0) this.list[index] = next;
        if (this.byKey.get(segment.key) === segment) this.byKey.delete(segment.key);
        this.byKey.set(next.key, next);
        return next;
    }

    private dropSegment(segment: DocSegment): void {
        this.list = this.list.filter(item => item !== segment);
        if (this.byKey.get(segment.key) === segment) this.byKey.delete(segment.key);
        this.model.deltaDecorations([segment.decoration], []);
    }

    /** 段表按文本里的先后排好（代码框排在它里面的脚本前面） */
    private resort(): void {
        const at = new Map<DocSegment, number>();
        for (const segment of this.list) at.set(segment, (this.offsetsOf(segment)?.start ?? 0) * 2 + (segment.kind === 'frame' ? 0 : 1));
        this.list.sort((a, b) => (at.get(a) as number) - (at.get(b) as number));
    }

    /* 用户的输入 ------------------------------------------------------------ */

    private onContent(event: MonacoEditor.IModelContentChangedEvent): void {
        if (this.writing || this.disposed) return;
        if (event.isFlush) return;
        if (this.linkedProcedures.length && this.procedureContent(event)) return;
        if (this.linkedMoveContent(event)) return;
        if (event.isUndoing) queueMicrotask(() => this.afterUndo());
        // 这次编辑伸进了不许改的地方（整篇替换、多光标的另一头）：马上恢复，不等停手
        if (!event.isUndoing && !event.isRedoing && this.regionCache.length) {
            const regions = this.regionCache;
            if (event.changes.some(change => editBlockedBy({offset: change.rangeOffset, length: change.rangeLength}, regions))) {
                queueMicrotask(() => this.healNow());
            }
        }
        this.cacheRegions();
        this.touch();
    }

    /** 记一笔「有输入」，停手 APPLY_DELAY_MS 之后应用 */
    private touch(): void {
        this.touched = true;
        window.clearTimeout(this.applyTimer);
        this.applyTimer = window.setTimeout(() => {
            this.applyTimer = 0;
            this.flush();
        }, APPLY_DELAY_MS);
        this.queueDrafts();
        this.notifyState();
    }

    /**
     * 用户按了撤销。撤掉的要是一次「不是用户的意思」的写入（积木那边改了），那不该由这次撤销撤掉：
     * 再往下撤一步（用户自己的上一次修改），然后把跳过的那些写入放回来。
     */
    private afterUndo(): void {
        if (this.disposed) return;
        const version = this.model.getAlternativeVersionId();
        const index = this.external.findIndex(item => item.before === version);
        if (index < 0) {
            if (this.crossed.length) this.replay();
            return;
        }
        const model = this.model as Any;
        const hit = this.external.slice(index);
        if (hit.some(item => item.structural)) {
            // 那次写入增删过段：撤过去的话文本里的段和积木对不上（删掉的脚本的字回来了、新脚本的字没了）。放回去，撤销到此为止
            this.writing++;
            try {
                model.redo?.();
            } finally {
                this.writing--;
            }
            this.scan();
            this.cacheRegions();
            return;
        }
        // 它和排在它后面的写入都不在栈里了
        this.crossed.unshift(...this.external.splice(index));
        if (typeof model.canUndo === 'function' && !model.canUndo()) {
            this.replay();
            return;
        }
        model.undo();
        // 下面没有可撤的了（版本没动）：直接放回来。撤动了的话上面那次内容变化会再来一遍 afterUndo
        if (this.model.getAlternativeVersionId() === version) this.replay();
    }

    /** 把撤销时跳过的那些写入放回来：各段回到那次写入之后该有的文本 */
    private replay(): void {
        const records = this.crossed;
        this.crossed = [];
        if (!records.length || this.broken !== null) return;
        this.scan();
        const wanted = new Map<string, string>();
        for (const record of records) for (const item of record.items) wanted.set(item.key, item.text);
        const edits: Edit[] = [];
        const items: ExternalWrite['items'] = [];
        for (const [key, text] of wanted) {
            const segment = this.byKey.get(key);
            const at = segment && this.offsetsOf(segment);
            if (!segment || !at) continue;
            if (this.model.getValue().slice(at.start, at.end) === text) continue;
            edits.push({start: at.start, end: at.end, text, places: [{segment, offset: 0, length: text.length}]});
            items.push({key, text});
        }
        this.commit(edits, 'sync', items);
        this.renderMarks();
        this.notifyState();
    }

    /* 文本 → 段表 ----------------------------------------------------------- */

    /**
     * 把文本和段表对一遍（见 scan.ts）：在段的两头写的字归进那一段，不属于任何段的文本建成「新写的脚本」，
     * 文本没了的段标上 gone。只挪跟踪范围，不改文本、不碰积木。
     */
    private scan(): void {
        if (this.broken !== null) return;
        const text = this.model.getValue();
        const tracked = this.list.map(segment => {
            const at = this.offsetsOf(segment) ?? {start: 0, end: 0};
            return {key: segment.key, start: at.start, end: at.end, base: segment.text, fixed: segment.kind !== 'script',
                inner: !!segment.frameId, fresh: !!segment.fresh};
        });
        const result = scanSegments(text, splitSegments(text), tracked);
        const fixes: Array<{id: string; range: IRange}> = [];
        const emptied = new Set(result.emptied);
        const stale: DocSegment[] = [];
        tracked.forEach((item, index) => {
            const segment = this.list[index];
            const range = result.ranges.get(item.key);
            segment.gone = !range && emptied.has(item.key) ? true : undefined;
            if (!segment.gone) delete segment.gone;
            if (range && (range.start !== item.start || range.end !== item.end)) {
                fixes.push({id: segment.decoration, range: this.rangeAt(range.start, range.end)});
            }
            // 新写的段被删空了：它本来就没有积木，直接不要
            if (segment.gone && segment.fresh) stale.push(segment);
        });
        if (fixes.length) this.moveDecorations(fixes);
        for (const segment of stale) this.dropSegment(segment);
        if (result.strays.length) {
            const created = this.model.deltaDecorations([], result.strays.map(span => ({range: this.rangeAt(span.start, span.end),
                options: SEGMENT_DECORATION})));
            result.strays.forEach((_span, index) => {
                const segment: DocSegment = {key: `new:${++this.freshCounter}`, kind: 'script', topId: null, hash: '', text: '', map: [],
                    decoration: created[index], fresh: true};
                this.list.push(segment);
                this.byKey.set(segment.key, segment);
            });
        }
        if (fixes.length || stale.length || result.strays.length) this.resort();
    }

    /**
     * 不许改的地方被改了（整篇替换之类绕过了光标那一关）：恢复原样。声明区、游离注释、自检没过的脚本整段恢复；
     * 代码框只恢复它自己的那些字，里面的脚本不动。返回恢复了几处。
     */
    private heal(): number {
        if (this.broken !== null) return 0;
        const text = this.model.getValue();
        const edits: Edit[] = [];
        const items: ExternalWrite['items'] = [];
        for (const segment of this.list) {
            if (!this.lockedReason(segment)) continue;
            // A remote lease can arrive after typing. Keep that local draft;
            // protected regions prevent further edits and commit gates prevent landing.
            if (segment.kind === 'script' && !segment.problems && segment.check?.status !== 'readonly' &&
                !canApplyCode(this.targetId, this.pageId, segment.topId ?? false)) continue;
            const at = this.offsetsOf(segment);
            if (segment.gone || !at) {
                // 整段都没了：没有地方可以原样放回去，整篇重来（本地的修改带过去）
                this.rebuildKeeping();
                return 1;
            }
            if (segment.kind === 'frame') {
                const children = this.list.filter(child => child.frameId === segment.topId && child.kind === 'script');
                const gaps = segment.pieces;
                if (!gaps || gaps.length !== children.length + 1 || children.some(child => child.gone)) continue;
                let cursor = at.start;
                for (let index = 0; index <= children.length; index++) {
                    const child = index < children.length ? this.offsetsOf(children[index]) : null;
                    const end = child ? child.start : at.end;
                    if (end < cursor) break;
                    if (text.slice(cursor, end) !== gaps[index]) edits.push({start: cursor, end, text: gaps[index], places: []});
                    if (!child) break;
                    cursor = child.end;
                }
                continue;
            }
            if (text.slice(at.start, at.end) === segment.text) continue;
            edits.push({start: at.start, end: at.end, text: segment.text, places: [{segment, offset: 0, length: segment.text.length}]});
            items.push({key: segment.key, text: segment.text});
            segment.failed = undefined;
            segment.diagnostics = undefined;
            segment.conflict = undefined;
        }
        if (!edits.length) return 0;
        this.stats.healed += edits.length;
        this.commit(edits, 'sync', items);
        return edits.length;
    }

    private healNow(): void {
        if (this.disposed || this.flushing) return;
        this.scan();
        if (this.heal()) {
            toast.info(t('此处无法在代码中修改，已还原'));
            this.renderMarks();
            this.notifyState();
        }
    }

    /** 不许改的地方（给视图判断光标落在哪、给 onContent 判断一次编辑伸没伸进去）。偏移是现在的 */
    regions(): Region[] {
        return this.regionCache;
    }

    private cacheRegions(): void {
        const regions: Region[] = [];
        for (const segment of this.list) {
            const at = this.offsetsOf(segment);
            if (!at) continue;
            if (segment.kind === 'frame') regions.push({...at, kind: 'frame', key: segment.key});
            else if (this.lockedReason(segment)) regions.push({...at, kind: 'locked', key: segment.key});
            // 能改的脚本都记成 open：落在代码框范围里的选区，要整个在某段 open 里才放行
            else if (segment.kind === 'script') regions.push({...at, kind: 'open', key: segment.key});
        }
        this.regionCache = regions;
    }

    /* 文本 → 积木 ----------------------------------------------------------- */

    /** 完整的声明区文本（编译要用；视图里大列表的初始值是折起来的） */
    private declarationsFor(source: CheckSource): string {
        const text = declarationText(source, this.printed);
        // A repaired/fresh binding context can retry the exact preserved draft.
        for (const segment of this.list) {
            if (!segment.diagnostics?.some(item => item.code === 'E_DECLARATION_CONTEXT')) continue;
            segment.diagnostics = segment.diagnostics.filter(item => item.code !== 'E_DECLARATION_CONTEXT');
            segment.failed = undefined;
        }
        return text;
    }

    /** Declaration binding failure is a diagnostic, not a readonly round-trip failure:
     * readonly healing would replace the user's text and omit it from saved drafts. */
    private declarationFailure(error: unknown): number {
        if ((error as {code?: unknown})?.code !== 'E_DECLARATION_CONTEXT') return 0;
        const detail = String((error as Error).message);
        let failed = 0;
        this.checkRun = null;
        for (const segment of this.list) {
            if (segment.kind !== 'script' || segment.problems) continue;
            const text = this.textOf(segment);
            segment.failed = text;
            segment.diagnostics = [{line: 1, column: 1, code: 'E_DECLARATION_CONTEXT', severity: 'error',
                message: t('此代码无法还原为原积木'), detail}];
            failed++;
        }
        return failed;
    }

    private toDiagnostics(list: Diagnostic[]): SegmentDiagnostic[] {
        return list.map(item => ({line: Math.max(1, item.line), column: Math.max(1, item.column), code: item.code,
            severity: item.severity === 'warning' ? 'warning' : 'error', message: describeDiagnostic(item), detail: diagnosticDetail(item),
            ...(item.fix ? {fix: item.fix} : {})}));
    }

    /** 之前没编过的段重新试一次（变量表、积木定义变了） */
    private retryFailed(): void {
        let any = false;
        for (const segment of this.list) {
            if (segment.failed !== undefined) {
                segment.failed = undefined;
                any = true;
            }
        }
        if (any) this.touch();
    }

    /**
     * 把改动应用到积木：现在就做，不等停手（Ctrl+S、编辑器失焦、切走之前调）。
     *
     * 先把这一轮要改的全部编译好，再一起写进 VM：编不过的段不写（积木留在上一次成功的样子），写的时候每段各自成败。
     */
    flush(): FlushResult {
        const result: FlushResult = {applied: 0, failed: 0, deleted: 0};
        window.clearTimeout(this.applyTimer);
        this.applyTimer = 0;
        if (this.disposed || this.flushing || this.moving || this.broken !== null) return result;
        // 事件合并仍有调度窗口，不能只看 stale；写前总核对指纹，避免盖掉刚落地的远端修改。
        this.refresh();
        for (const [segment, task] of this.largeCompiles) {
            if (!this.list.includes(segment) || task.revision !== this.revision || this.textOf(segment) !== task.text) {
                task.cancel(); this.largeCompiles.delete(segment);
            }
        }
        for (const [segment, task] of this.procedureCompiles) {
            if (task.doc.isDisposed || !task.doc.list.includes(segment) || task.ownerRevision !== this.revision ||
                task.revision !== task.doc.revision || task.doc.textOf(segment) !== task.text) {
                task.cancel(); this.procedureCompiles.delete(segment);
            }
        }
        for (const segment of this.procedureLocalResults.keys()) {
            if (!this.list.includes(segment) || this.textOf(segment) === segment.text) this.procedureLocalResults.delete(segment);
        }
        window.clearTimeout(this.applyTimer);
        this.applyTimer = 0;
        if (!this.touched && !this.list.some(segment => segment.gone)) return result;
        if (!this.editable || !canApplyCode(this.targetId, this.pageId, false)) {
            this.scan();
            this.queueDrafts();
            this.notifyState();
            return result;
        }
        this.touched = false;
        this.flushing = true;
        this.stats.flushes++;
        let declared = false;
        try {
            this.scan();
            this.heal();
            const source = sourceOf(this.targetId, this.pageId);
            if (!source || this.broken !== null) return result;
            const declarations = this.declarationsFor(source);
            const comments = source.comments ?? {};
            const commentIndex = prepareSegmentComments(comments);
            const jobs: SegmentJob[] = [];
            const verified = new Map<string, {text: string; map: SourceMapEntry[]}>();
            const buried: Tomb[] = [];
            let procedureBlocks = {...source.compile?.procedureBlocks};
            const ordered = this.list.slice().sort((a, b) =>
                Number(source.blocks[b.topId ?? '']?.opcode === 'procedures_definition') -
                Number(source.blocks[a.topId ?? '']?.opcode === 'procedures_definition'));
            for (const segment of ordered) {
                if (segment.kind !== 'script' || segment.conflict) continue;
                const text = this.textOf(segment);
                if (!segment.gone && text === segment.text) {
                    if (segment.failed !== undefined) segment.failed = undefined;
                    continue;
                }
                if (!segment.gone && segment.failed === text) continue;
                // 还没自检过的段：现在查。查出来不能往返的不许改，文本放回去
                if (segment.topId && !segment.problems && !segment.check) {
                    if (Object.keys(segmentBlocks(source.blocks, segment.topId).blocks).length > 5000) {
                        // Pending edits must not pull a huge round-trip back onto the UI thread.
                        this.touched = true;
                        this.scheduleCheck();
                        continue;
                    }
                    segment.check = checkSegment(source, segment.topId, canonOf(segment), declarations);
                    this.stats.checks++;
                }
                if (this.lockedReason(segment)) continue;
                let base: BlockTable = source.blocks;
                let baseComments: CommentTable = comments;
                let topId = segment.topId;
                if (!topId && !segment.gone) {
                    // 这份文本是刚才在代码里删掉的那段脚本：拿原来的积木当底，id 和位置都认回来
                    const tomb = this.tombs.find(item => (item.text === text || item.canon === text) &&
                        Object.keys(item.blocks).every(id => !source.blocks[id]) && !buried.some(other => other.topId === item.topId));
                    if (tomb) {
                        base = tomb.blocks;
                        baseComments = tomb.comments;
                        topId = tomb.topId;
                    }
                }
                const anchors = segment.topId && !segment.gone ? shiftAnchors(segment.map, diffEdits(segment.text, text)) : undefined;
                let compiled: SegmentCompileResult;
                try {
                    const options = {base, baseComments, topId, declarations, schema: source.schema,
                        ...source.compile, procedureBlocks, ...(anchors?.length ? {anchors} : {})};
                    // Exact serialized input, not a hash: schema/procedure/base changes cannot alias a cached result.
                    const context = JSON.stringify(options);
                    // Retain every local result while the union waits (including huge dirty callers).
                    const saved = this.procedureLocalResults.get(segment);
                    if (saved && saved.text === text && saved.context === context) compiled = saved.result;
                    else if (!segment.gone && topId && Object.keys(segmentBlocks(base, topId).blocks).length > 5000) {
                        let ticket = this.largeCompiles.get(segment);
                        if (ticket && (ticket.revision !== this.revision || ticket.text !== text || ticket.declarations !== declarations || ticket.context !== context)) {
                            ticket.cancel(); this.largeCompiles.delete(segment); ticket = undefined;
                        }
                        if (!ticket) {
                            const next: {revision: number; text: string; declarations: string; context: string; cancel: () => void;
                                result?: SegmentCompileResult | null} = {revision: this.revision, text, declarations, context, cancel: () => {}};
                            this.largeCompiles.set(segment, next);
                            next.cancel = startLargeCompile(text, options, output => {
                                if (this.disposed || this.largeCompiles.get(segment) !== next) return;
                                this.refresh();
                                if (this.revision !== next.revision || this.textOf(segment) !== next.text) {
                                    this.largeCompiles.delete(segment); this.touch(); return;
                                }
                                next.result = output;
                                this.touch();
                            });
                            this.touched = true;
                            continue;
                        }
                        if (ticket.result === undefined) {this.touched = true; continue;}
                        this.largeCompiles.delete(segment);
                        if (ticket.result === null) throw new Error('Large-script compile worker could not complete; blocks are unchanged.');
                        compiled = ticket.result;
                    } else compiled = compileSegment(segment.gone ? '' : text, options);
                    if (compiled.ok) this.procedureLocalResults.set(segment, {text, context, result: compiled});
                } catch (error) {
                    compiled = {ok: false, roots: [], rootId: null, blocks: null, comments: null, delta: null, commentDelta: null,
                        diagnostics: [{code: 'E_INTERNAL', message: String((error as Error)?.message ?? error), line: 1, column: 1, severity: 'error'}],
                        warnings: [], notes: [], map: [], createdVariables: [], createdBroadcasts: {}};
                }
                this.stats.compiles++;
                if (!compiled.ok) {
                    segment.failed = text;
                    segment.diagnostics = this.toDiagnostics([...compiled.diagnostics, ...compiled.warnings]);
                    result.failed++;
                    continue;
                }
                if (segment.topId && source.blocks[segment.topId]) {
                    const slice = segmentBlocks(source.blocks, segment.topId, comments, commentIndex);
                    buried.push({text: segment.text, canon: canonOf(segment), topId: segment.topId, blocks: clone(slice.blocks),
                        comments: clone(slice.comments)});
                }
                jobs.push({topId: segment.topId, compiled, tag: segment});
                if (source.blocks[segment.topId ?? '']?.opcode === 'procedures_definition' && compiled.blocks) {
                    const prior = segmentBlocks(source.blocks, segment.topId!, comments);
                    for (const id of Object.keys(prior.blocks)) delete procedureBlocks[id];
                    procedureBlocks = {...procedureBlocks, ...compiled.blocks};
                }
            }
            const refused = new Set<SegmentJob>();
            const procedures = new Map<SegmentJob, PreparedProcedureBackend>();
            const reject = (job: SegmentJob, error: unknown): void => {
                const segment = job.tag as DocSegment;
                segment.failed = this.textOf(segment);
                segment.diagnostics = [{line: 1, column: 1, code: 'E_APPLY', severity: 'error',
                    message: describeDiagnostic({code: 'E_APPLY', message: '', line: 1, column: 1, severity: 'error'}),
                    detail: error instanceof Error ? error.message : String(error)}];
                result.failed++;
            };
            // A refused signature union MUST NOT fall through to ordinary landing.
            for (const job of jobs) {
                if (!job.topId || source.blocks[job.topId]?.opcode !== 'procedures_definition') continue;
                try {
                    const prepared = prepareProcedureBackend({targetId: this.targetId, pageId: this.pageId,
                        topId: job.topId, source, compiled: job.compiled, unionJobs: jobs.filter(other => other !== job).map(other => {
                            if (!other.topId) throw new Error('procedure-new-script-union-unsupported');
                            return {targetId: this.targetId, pageId: this.pageId, topId: other.topId, source, compiled: other.compiled};
                        })});
                    if (prepared) procedures.set(job, prepared);
                } catch (error) {for (const other of jobs) refused.add(other); reject(job, error);}
            }
            for (const [job, candidate] of procedures) {
                for (const other of jobs) refused.add(other);
                // Worker waiting is not a refusal: leave the signature retryable and block ALL ordinary landing.
                if (this.touched || this.largeCompiles.size || this.largeCheck) {this.touched = true; continue;}
                let waiting = false;
                const usedTasks = new Set<DocSegment>();
                try {
                    if (procedures.size !== 1 || result.failed || this.touched || this.largeCompiles.size || this.largeCheck ||
                        this.list.some(item => item.kind === 'script' && (item.gone || item.conflict ||
                            (this.textOf(item) !== item.text && !jobs.some(other => other.tag === item))))) {
                        throw new Error('procedure-union-incomplete-or-worker-pending');
                    }
                    const dirty = new Map<PageDoc, {version: number; text: string; jobs: SegmentJob[]}>([[this,
                        {version: this.model.getVersionId(), text: this.model.getValue(), jobs}]]);
                    const unionJobs = jobs.filter(other => other !== job).map(other => ({targetId: this.targetId,
                        pageId: this.pageId, topId: other.topId!, source, compiled: other.compiled}));
                    for (const doc of docs.values()) {
                        if (doc === this || !candidate.plan.affectedTargetIds.includes(doc.targetId)) continue;
                        if (doc.isDisposed || doc.stale || doc.broken || !doc.editable || !doc.draftsLoaded || doc.moving ||
                            doc.flushing || doc.largeCompiles.size || doc.largeCheck ||
                            doc.list.some(item => item.conflict || item.gone)) throw new Error('procedure-peer-not-synced-or-worker-pending');
                        const pending = doc.list.filter(item => doc.textOf(item) !== item.text);
                        if (!pending.length) continue;
                        const peerSource = sourceOf(doc.targetId, doc.pageId);
                        if (!peerSource || !canApplyCode(doc.targetId, doc.pageId, false)) throw new Error('procedure-peer-source-or-permission-unavailable');
                        const peerJobs: SegmentJob[] = [];
                        for (const item of pending) {
                            if (item.kind !== 'script' || !item.topId || doc.lockedReason(item) ||
                                peerSource.blocks[item.topId]?.opcode === 'procedures_definition') throw new Error('procedure-peer-dirty-definition-or-locked');
                            const peerContext = {...peerSource.compile?.procedureBlocks};
                            for (const id of Object.keys(segmentBlocks(source.blocks, job.topId!).blocks)) delete peerContext[id];
                            Object.assign(peerContext, job.compiled.blocks);
                            const anchors = shiftAnchors(item.map, diffEdits(item.text, doc.textOf(item)));
                            const text = doc.textOf(item);
                            const options = {base: peerSource.blocks,
                                baseComments: peerSource.comments, topId: item.topId, declarations: doc.declarationsFor(peerSource),
                                schema: peerSource.schema, ...peerSource.compile, procedureBlocks: peerContext,
                                ...(anchors.length ? {anchors} : {})};
                            let compiled: SegmentCompileResult;
                            if (Object.keys(segmentBlocks(peerSource.blocks, item.topId).blocks).length > 5000) {
                                usedTasks.add(item);
                                const context = JSON.stringify(options);
                                let task = this.procedureCompiles.get(item);
                                if (task && (task.doc !== doc || task.revision !== doc.revision ||
                                    task.ownerRevision !== this.revision || task.text !== text || task.context !== context)) {
                                    task.cancel(); this.procedureCompiles.delete(item); task = undefined;
                                }
                                if (!task) {
                                    const next = {doc, revision: doc.revision, ownerRevision: this.revision,
                                        text, context, cancel: () => {}, result: undefined as SegmentCompileResult | null | undefined};
                                    this.procedureCompiles.set(item, next);
                                    next.cancel = startLargeCompile(text, options, output => {
                                        if (this.disposed || this.procedureCompiles.get(item) !== next) return;
                                        // Results are consumed ONLY by a fresh flush, with source/schema/permission revalidation.
                                        next.result = output; this.touch();
                                    });
                                    task = next;
                                }
                                if (task.result === undefined) {waiting = true; continue;}
                                if (task.result === null) throw new Error('procedure-peer-large-compile-worker-failed');
                                compiled = task.result;
                            } else compiled = compileSegment(text, options);
                            if (!compiled.ok) throw new Error('procedure-peer-dirty-compile-invalid');
                            peerJobs.push({topId: item.topId, compiled, tag: item});
                            unionJobs.push({targetId: doc.targetId, pageId: doc.pageId, topId: item.topId, source: peerSource, compiled});
                        }
                        dirty.set(doc, {version: doc.model.getVersionId(), text: doc.model.getValue(), jobs: peerJobs});
                    }
                    for (const [item, task] of this.procedureCompiles) {
                        if (!usedTasks.has(item)) {task.cancel(); this.procedureCompiles.delete(item);}
                    }
                    if (waiting) {this.touched = true; continue;}
                    // All tasks validated against this flush's sources; remove them before synchronous model adoption.
                    for (const task of this.procedureCompiles.values()) task.cancel();
                    this.procedureCompiles.clear();
                    const prepared = prepareProcedureBackend({targetId: this.targetId, pageId: this.pageId,
                        topId: job.topId!, source, compiled: job.compiled, unionJobs});
                    if (!prepared) throw new Error('procedure-union-signature-changed-during-prepare');
                    this.landProcedure(prepared, dirty);
                    result.applied += jobs.length; this.stats.landed += jobs.length;
                } catch (error) {
                    for (const task of this.procedureCompiles.values()) task.cancel();
                    this.procedureCompiles.clear();
                    reject(job, error);
                }
            }
            if (!this.touched) {
                this.procedureLocalResults.clear();
                for (const task of this.procedureCompiles.values()) task.cancel();
                this.procedureCompiles.clear();
            }
            // Failed/pending definitions may contain a new signature: never land callers against old context.
            const incompleteDefinition = ordered.some(item => source.blocks[item.topId ?? '']?.opcode === 'procedures_definition' &&
                (item.gone || this.textOf(item) !== item.text) && !jobs.some(job => job.tag === item));
            const ordinary = incompleteDefinition ? [] : jobs.filter(job => !refused.has(job));
            if (ordinary.length) {
                const landed = landSegments(this.targetId, this.pageId, ordinary, {verify: (job, roots) => this.verify(job, roots, declarations, verified)});
                this.lastStopped = landed.stopped;
                declared = landed.declared;
                const after = sourceOf(this.targetId, this.pageId);
                const removals: Edit[] = [];
                for (const item of landed.segments) {
                    const segment = item.job.tag as DocSegment;
                    const tomb = buried.find(entry => entry.topId === segment.topId);
                    if (!item.ok) {
                        segment.failed = this.textOf(segment);
                        segment.diagnostics = [{line: 1, column: 1, code: 'E_APPLY', severity: 'error',
                            message: describeDiagnostic({code: 'E_APPLY', message: '', line: 1, column: 1, severity: 'error'}),
                            detail: item.error ?? ''}];
                        result.failed++;
                        continue;
                    }
                    if (item.changed) this.stats.landed++;
                    result.applied++;
                    // 原来的顶层积木不在了（整段删了、换了帽子）：记下来，同一份文本再出现时原样放回去
                    if (tomb && !item.roots.includes(tomb.topId)) {
                        this.tombs = [tomb, ...this.tombs.filter(entry => entry.topId !== tomb.topId)].slice(0, MAX_TOMBS);
                    }
                    if (segment.gone || !item.roots.length) result.deleted += segment.topId ? 1 : 0;
                    const removal = this.landed(segment, item.job.compiled, item.roots, after, verified);
                    if (removal) removals.push(removal);
                }
                if (removals.length) this.commit(removals, 'user');
                this.revision++;
                this.checkRun = null;
            }
            if (result.deleted) {
                toast.info(result.deleted > 1 ? t('已删除 {n} 段脚本', {n: result.deleted}) : t('已删除脚本'), {
                    action: {label: t('撤销'), run: () => this.undoText()}});
            }
        } catch (error) {
            if ((error as {code?: unknown})?.code === 'E_DECLARATION_CONTEXT') result.failed += this.declarationFailure(error);
            console.warn('[codemode] 应用修改时出错', error);
        } finally {
            this.flushing = false;
        }
        this.resort();
        this.cacheRegions();
        this.renderMarks();
        this.queueDrafts();
        this.notifyState();
        // 建了新变量：声明区要跟着长出来。别的改动等 VM 的事件绕回来（那时指纹已经对上，什么都不会动）
        if (declared) this.refresh();
        return result;
    }

    /** 写进 VM 之后、发事件之前：这一段重印出来、再编回去，要和刚写的一模一样 */
    private verify(_job: SegmentJob, roots: string[], declarations: string, verified: Map<string, {text: string; map: SourceMapEntry[]}>): string | null {
        const printed = this.printed;
        const source = sourceOf(this.targetId, this.pageId);
        if (!printed || !source) return 'the page is gone';
        const commentIndex = prepareSegmentComments(source.comments ?? {});
        const options = {...viewPrintOptions(source), commentIndex};
        for (const root of roots) {
            let script: ReturnType<typeof printSegmentOf>;
            try {
                script = printSegmentOf(source, printed, root, options);
            } catch (error) {
                return `cannot print it back: ${String((error as Error)?.message ?? error)}`;
            }
            if (!script || script.problems) return 'the new blocks cannot be printed back as code';
            // 这一段用到了声明区里还没有的名字（刚建的变量）：带上它们的声明再编
            const extra = script.declarations.filter(item => printed.identifiers[item.id] !== item.identifier).map(item => item.text);
            const check = checkSegment(source, root, script.text, [declarations, ...extra].filter(Boolean).join('\n'));
            if (check.status !== 'ok') return `does not read back the same: ${check.detail ?? check.category ?? ''}`;
            verified.set(root, {text: script.text, map: script.map});
        }
        return null;
    }

    /**
     * 一段写进去了：段表跟上。文本不动（用户的排版留着），底换成现在的文本，指纹换成新积木的。
     * 一段文本编出了几段脚本（写了第二个帽子）就拆成几段；编出来没有积木的（只有声明、只有注释）另行处理。
     * 返回要从文本里拿掉的范围（声明已经建成变量，那一行不该留在脚本区）。
     */
    private landed(segment: DocSegment, compiled: SegmentCompileResult, roots: string[], source: CheckSource | null,
        verified: Map<string, {text: string; map: SourceMapEntry[]}>): Edit | null {
        const at = this.offsetsOf(segment);
        const warnings = this.toDiagnostics(compiled.warnings);
        const text = at ? this.model.getValue().slice(at.start, at.end) : '';
        if (segment.gone || !at) {
            this.dropSegment(segment);
            return null;
        }
        if (!roots.length) {
            const declaredOnly = compiled.createdVariables.length > 0 || Object.keys(compiled.createdBroadcasts).length > 0;
            if (declaredOnly) {
                this.dropSegment(segment);
                return {...this.removalOf(this.model.getValue(), at), text: '', places: []};
            }
            // 只有注释之类：没有积木，留成一段「新写的」，文本记成已经处理过
            this.replaceSegment(segment, {key: segment.fresh ? segment.key : `new:${++this.freshCounter}`, topId: null, fresh: true, text,
                canon: undefined, hash: '', map: [], check: undefined, failed: undefined, conflict: undefined, problems: undefined,
                diagnostics: warnings.length ? warnings : undefined});
            return null;
        }
        const blocks = source?.blocks ?? {};
        const comments = source?.comments ?? {};
        const commentIndex = prepareSegmentComments(comments);
        const make = (root: string, part: string, offset: number): Partial<DocSegment> => {
            const canon = verified.get(root)?.text ?? part;
            return {key: keyOf('script', root), topId: root, fresh: undefined, gone: undefined, text: part, canon: canon === part ? undefined : canon,
                hash: hashSegment(blocks, root, comments, {commentIndex}),
                map: compiled.map.filter(entry => entry.start >= offset && entry.end <= offset + part.length)
                    .map(entry => ({...entry, start: entry.start - offset, end: entry.end - offset})),
                check: {topId: root, status: 'ok'}, failed: undefined, conflict: undefined, problems: undefined};
        };
        if (roots.length === 1) {
            this.replaceSegment(segment, {...make(roots[0], text, 0), diagnostics: warnings.length ? warnings : undefined});
            return null;
        }
        // 几段脚本：按每段顶层语句的结尾切开
        const cuts: Array<{start: number; end: number}> = [];
        let cursor = 0;
        roots.forEach((root, index) => {
            const entry = compiled.map.find(item => item.id === root && item.kind === 'statement');
            let end = index === roots.length - 1 || !entry ? text.length : entry.end;
            if (index < roots.length - 1) {
                // 语句后面的分号、行尾的空白算它的
                while (end < text.length && (text[end] === ';' || text[end] === ' ' || text[end] === '\t')) end++;
            }
            let start = cursor;
            while (start < end && /\s/.test(text[start])) start++;
            cuts.push({start, end});
            cursor = end;
        });
        const extra = this.model.deltaDecorations([], cuts.slice(1).map(cut => ({range: this.rangeAt(at.start + cut.start, at.start + cut.end),
            options: SEGMENT_DECORATION})));
        this.moveDecorations([{id: segment.decoration, range: this.rangeAt(at.start + cuts[0].start, at.start + cuts[0].end)}]);
        const lineOf = (offset: number): number => text.slice(0, offset).split('\n').length;
        const share = (cut: {start: number; end: number}): SegmentDiagnostic[] | undefined => {
            const first = lineOf(cut.start);
            const last = lineOf(cut.end);
            const mine = warnings.filter(item => item.line >= first && item.line <= last).map(item => ({...item, line: item.line - first + 1}));
            return mine.length ? mine : undefined;
        };
        this.replaceSegment(segment, {...make(roots[0], text.slice(cuts[0].start, cuts[0].end), cuts[0].start), diagnostics: share(cuts[0])});
        roots.slice(1).forEach((root, index) => {
            const cut = cuts[index + 1];
            // 多出来的脚本不在原来那个代码框里（框的成员表没有它）
            const made = {...make(root, text.slice(cut.start, cut.end), cut.start), kind: 'script', decoration: extra[index],
                diagnostics: share(cut)} as DocSegment;
            for (const key of Object.keys(made) as Array<keyof DocSegment>) if (made[key] === undefined) delete made[key];
            this.list.push(made);
            this.byKey.set(made.key, made);
        });
        return null;
    }

    /** 撤销文本里的上一步，并马上应用（「已删除脚本　撤销」用） */
    undoText(): void {
        (this.model as Any).undo?.();
        this.flush();
    }

    /* 丢弃、冲突、格式化 ---------------------------------------------------- */

    /**
     * 丢弃没应用的修改：这些段的文本回到和积木一致的样子（冲突的回到积木那边现在的样子，新写的删掉）。
     * 进撤销栈，在代码里按 Ctrl+Z 能找回。不给 keys 就是全部。返回丢弃了几段。
     */
    discard(keys?: string[]): number {
        if (this.broken !== null) return 0;
        this.scan();
        const text = this.model.getValue();
        const edits: Edit[] = [];
        let count = 0;
        for (const segment of this.list.slice()) {
            if (segment.kind !== 'script' || (keys && !keys.includes(segment.key))) continue;
            const state = this.stateOf(segment);
            if (state !== 'error' && state !== 'conflict' && state !== 'dirty') continue;
            const at = this.offsetsOf(segment);
            if (!at) continue;
            count++;
            if (segment.fresh) {
                edits.push({...this.removalOf(text, at), text: '', places: []});
                this.dropSegment(segment);
                continue;
            }
            if (segment.conflict) {
                segment.text = segment.conflict.text;
                segment.canon = undefined;
                segment.hash = segment.conflict.hash;
                segment.map = segment.conflict.map;
                segment.check = undefined;
            }
            segment.conflict = undefined;
            segment.failed = undefined;
            segment.diagnostics = undefined;
            segment.gone = undefined;
            const want = segment.text;
            if (text.slice(at.start, at.end) !== want) {
                edits.push({start: at.start, end: at.end, text: want, places: [{segment, offset: 0, length: want.length}]});
            }
        }
        this.commit(this.mergeTouching(edits), 'user');
        window.clearTimeout(this.applyTimer);
        this.applyTimer = 0;
        this.touched = false;
        this.cacheRegions();
        this.renderMarks();
        this.queueDrafts();
        // 只丢了其中几段：剩下的照常等着应用
        if (keys && this.unappliedCount) this.touch();
        else this.notifyState();
        this.scheduleCheck();
        return count;
    }

    /** 冲突的那一段，两边各是什么 */
    conflictOf(key: string): {mine: string; theirs: string} | null {
        const segment = this.byKey.get(key);
        return segment?.conflict ? {mine: this.textOf(segment), theirs: segment.conflict.text} : null;
    }

    /**
     * 冲突选一边。`mine`：留我的文本，下一次应用以我为准（积木那边这一段的改动被盖掉）；
     * `theirs`：换成积木现在的样子（我的文本在撤销栈里，Ctrl+Z 能找回）。
     */
    resolve(key: string, side: 'mine' | 'theirs'): void {
        if (side === 'mine' && (!this.editable || !canApplyCode(this.targetId, this.pageId, false))) return;
        this.refresh();
        const segment = this.byKey.get(key);
        const at = segment && this.offsetsOf(segment);
        if (!segment?.conflict || !at) return;
        const theirs = segment.conflict;
        segment.conflict = undefined;
        segment.text = theirs.text;
        segment.canon = undefined;
        segment.hash = theirs.hash;
        segment.map = theirs.map;
        segment.check = undefined;
        segment.failed = undefined;
        segment.diagnostics = undefined;
        if (side === 'theirs') {
            this.commit([{start: at.start, end: at.end, text: theirs.text, places: [{segment, offset: 0, length: theirs.text.length}]}], 'user');
            this.renderMarks();
            this.queueDrafts();
            this.notifyState();
            this.scheduleCheck();
            return;
        }
        this.touch();
        this.flush();
    }

    /**
     * 规范化重印：这些段（不给就是全部）的文本换成打印器的写法。先把改动应用了再印；没应用上的段不动。
     * 返回要做的编辑，由调用方交给 Monaco（格式化命令自己会把它们放进撤销栈）。
     */
    formatEdits(within?: IRange): Array<{range: IRange; text: string}> {
        if (!this.editable || !canApplyCode(this.targetId, this.pageId, false)) return [];
        this.flush();
        const edits: Array<{range: IRange; text: string}> = [];
        for (const segment of this.list) {
            if (segment.kind !== 'script' || !segment.topId || segment.canon === undefined || this.stateOf(segment) !== 'synced') continue;
            const range = this.rangeOf(segment);
            if (!range || (within && !this.monaco.Range.areIntersectingOrTouching(range, within))) continue;
            edits.push({range, text: segment.canon});
        }
        return edits;
    }

    /* 草稿 ------------------------------------------------------------------ */

    /** 现在没应用的修改 */
    private localDrafts(): StoredDraft[] {
        const drafts: StoredDraft[] = [];
        let fresh = 0;
        for (const segment of this.list) {
            // Persistence is independent of write authority: a remote lease or revoked
            // permission must never remove an existing unsynced draft from IndexedDB.
            if (segment.kind !== 'script') continue;
            const text = this.textOf(segment);
            if (segment.fresh) {
                // 新写的段：有字、而且不是已经处理过的（只有注释的那种）才算
                if (text.trim() && text !== segment.text) drafts.push({segment: `new:${++fresh}`, topId: null, text, base: ''});
                continue;
            }
            if (text === segment.text && !segment.conflict && !segment.gone) continue;
            drafts.push({segment: segment.key, topId: segment.topId, text, base: segment.conflict ? '' : segment.hash});
        }
        return drafts;
    }

    private queueDrafts(): void {
        if (this.draftTimer || this.disposed) return;
        this.draftTimer = window.setTimeout(() => {
            this.draftTimer = 0;
            void this.saveDraftsNow();
        }, DRAFT_INTERVAL_MS);
    }

    /** 把没应用的修改存进浏览器（没有就清掉）。和上一次存的一样就不写 */
    async saveDraftsNow(): Promise<void> {
        if (this.disposed || this.broken !== null) return;
        await this.draftLoad;
        if (this.disposed || this.broken !== null || !this.draftPlace) return;
        this.scan();
        const drafts = this.localDrafts();
        const signature = JSON.stringify(drafts);
        const place = this.draftPlace;
        // 串行提交，旧的一次不能晚于新的一次落库；失败不记签名，下次还有机会重试。
        this.draftSaving = this.draftSaving.then(async () => {
            if (signature !== this.draftSignature && await saveDrafts(place, drafts)) this.draftSignature = signature;
        });
        await this.draftSaving;
    }

    private async loadStoredDrafts(): Promise<void> {
        const place = this.draftPlace;
        const drafts = place ? await loadDrafts(place) : [];
        if (this.disposed) return;
        this.draftsLoaded = true;
        if (!drafts.length || this.broken !== null) return;
        this.draftSignature = JSON.stringify(drafts);
        const restored = this.restoreDrafts(drafts);
        if (restored.count) {
            toast.info(restored.conflicts ? t('已恢复 {n} 处未应用的修改，其中 {m} 处对应的积木已发生变化', {n: restored.count, m: restored.conflicts}) :
                t('已恢复 {n} 处未应用的修改', {n: restored.count}));
        }
    }

    /**
     * 把草稿放回文档：对着的那段积木还是写草稿时的样子（指纹一样）就放回去当成改了没应用的；不一样就挂成冲突让人选；
     * 那段脚本没了、或者本来就是新写的，接在文档最后当新脚本。
     */
    private restoreDrafts(drafts: StoredDraft[]): {count: number; conflicts: number} {
        const edits: Edit[] = [];
        const loose: string[] = [];
        let count = 0;
        let conflicts = 0;
        for (const draft of drafts) {
            const segment = draft.topId ? this.scriptOf(draft.topId) : null;
            const at = segment && this.offsetsOf(segment);
            if (!segment || !at || this.lockedReason(segment)) {
                if (draft.text.trim()) loose.push(draft.text);
                continue;
            }
            if (draft.text === segment.text) continue;
            count++;
            if (draft.base !== segment.hash) {
                conflicts++;
                segment.conflict = {text: segment.text, hash: segment.hash, map: segment.map};
            }
            edits.push({start: at.start, end: at.end, text: draft.text, places: [{segment, offset: 0, length: draft.text.length}]});
        }
        if (loose.length) {
            const end = this.model.getValueLength();
            const text = this.model.getValue();
            edits.push({start: end, end, text: `${text.endsWith('\n') || !text ? '\n' : '\n\n'}${loose.join('\n\n')}\n`, places: []});
            count += loose.length;
        }
        if (!edits.length) return {count: 0, conflicts: 0};
        this.commit(edits, 'user');
        this.scan();
        this.touch();
        this.renderMarks();
        return {count, conflicts};
    }

    /* 标记与自检 ------------------------------------------------------------ */

    private changed(result: RefreshResult): void {
        this.revision++;
        this.checkRun = null;
        this.renderMarks(true);
        for (const listener of this.listeners) listener(result);
        this.queueDrafts();
        this.notifyState();
        this.scheduleCheck();
    }

    /**
     * 段上的标记：不能改的段行号旁边一条灰线、整段底色压暗、第一行后面一句原因；没编过的一条红线；冲突的一条黄线；
     * 改了还没应用的一条淡蓝线。诊断画成 Monaco 的波浪线（markers）。
     */
    private renderMarks(refreshRegions = false): void {
        if (this.disposed || this.broken !== null) {
            if (refreshRegions) this.cacheRegions();
            return;
        }
        // Internal adjacent region/render callers only: no authority survives this
        // segment pass or Monaco event publication. Read offsets BEFORE the guard;
        // even synchronous model-read wrappers can change permissions in tests.
        const regions: Region[] | null = refreshRegions ? [] : null;
        const marks: MonacoEditor.IModelDeltaDecoration[] = [];
        const markers: MonacoEditor.IMarkerData[] = [];
        const severity = this.monaco.MarkerSeverity;
        for (const segment of this.list) {
            const range = this.rangeOf(segment);
            if (!range) continue;
            const at = regions ? {start: this.model.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn}),
                end: this.model.getOffsetAt({lineNumber: range.endLineNumber, column: range.endColumn})} : null;
            const reason = this.lockedReason(segment);
            if (regions && at) {
                if (segment.kind === 'frame') regions.push({...at, kind: 'frame', key: segment.key});
                else if (reason) regions.push({...at, kind: 'locked', key: segment.key});
                else if (segment.kind === 'script') regions.push({...at, kind: 'open', key: segment.key});
            }
            const lines = new this.monaco.Range(range.startLineNumber, 1, range.endLineNumber, 1);
            if (reason) {
                // 声明区、代码框是结构，不是「出了问题的段」：只压暗，不画线
                const odd = segment.kind === 'script';
                const check = segment.problems ? unprintable(segment) : segment.check;
                marks.push({range: lines, options: {isWholeLine: true, className: segment.kind === 'frame' ? undefined : 'cm-readonly-line',
                    ...(odd ? {linesDecorationsClassName: 'cm-readonly-mark',
                        linesDecorationsTooltip: check?.detail ? `${reason}\n${check.detail}` : reason} : {})}});
                if (odd) {
                    const column = this.model.getLineMaxColumn(range.startLineNumber);
                    marks.push({range: new this.monaco.Range(range.startLineNumber, column, range.startLineNumber, column), options: {
                        showIfCollapsed: true,
                        after: {content: `  // ${t('只读：{reason}', {reason})}`, inlineClassName: 'cm-problem-note'}}});
                }
                continue;
            }
            if (segment.kind !== 'script') continue;
            // The guard above belongs only to this synchronous segment pass. Reuse its
            // result and this range's text for state and diagnostics, not for later actions.
            const text = this.model.getValueInRange(range);
            const state = this.stateFromText(segment, text);
            if (state === 'error' || state === 'conflict' || state === 'dirty') {
                marks.push({range: lines, options: {isWholeLine: true,
                    linesDecorationsClassName: state === 'error' ? 'cm-error-mark' : state === 'conflict' ? 'cm-conflict-mark' : 'cm-dirty-mark',
                    linesDecorationsTooltip: state === 'error' ? t('这段代码尚未应用到积木') : state === 'conflict' ? t('此脚本已在别处被修改') :
                        t('已修改，尚未应用')}});
            }
            // 诊断只在它说的那份文本还在时画：文本又变了，行列就对不上了
            const current = segment.failed !== undefined ? segment.failed === text : text === segment.text;
            if (!segment.diagnostics || !current) continue;
            for (const item of segment.diagnostics) {
                const line = Math.min(range.startLineNumber + item.line - 1, range.endLineNumber);
                const column = Math.min(item.line === 1 ? range.startColumn + item.column - 1 : item.column, this.model.getLineMaxColumn(line));
                const word = this.model.getWordAtPosition({lineNumber: line, column});
                const end = word && word.endColumn > column ? word.endColumn : Math.min(column + 1, this.model.getLineMaxColumn(line));
                markers.push({severity: item.severity === 'error' ? severity.Error : item.code === 'W_GANDI_ONLY' ? severity.Info : severity.Warning,
                    message: item.detail || item.message, code: item.code, source: 'Gandi DSL',
                    startLineNumber: line, startColumn: end > column ? column : Math.max(1, column - 1), endLineNumber: line, endColumn: end});
            }
        }
        // Publish region feedback before native decoration/marker listeners run.
        // Those listeners can mutate graph/permissions; no guard result is reused
        // after either publication (public action guards always check afresh).
        if (regions) this.regionCache = regions;
        this.marks = this.model.deltaDecorations(this.marks, marks);
        this.monaco.editor.setModelMarkers(this.model, MARKER_OWNER, markers);
    }

    /** 这个范围里的诊断（快速修复用）：哪一段、哪一条 */
    diagnosticsAt(where: IRange): Array<{segment: DocSegment; diagnostic: SegmentDiagnostic; line: number; column: number}> {
        const found: Array<{segment: DocSegment; diagnostic: SegmentDiagnostic; line: number; column: number}> = [];
        for (const segment of this.list) {
            const range = this.rangeOf(segment);
            if (!range || !segment.diagnostics || range.endLineNumber < where.startLineNumber || range.startLineNumber > where.endLineNumber) continue;
            for (const diagnostic of segment.diagnostics) {
                const line = range.startLineNumber + diagnostic.line - 1;
                if (line < where.startLineNumber || line > where.endLineNumber) continue;
                found.push({segment, diagnostic, line, column: diagnostic.line === 1 ? range.startColumn + diagnostic.column - 1 : diagnostic.column});
            }
        }
        return found;
    }

    /**
     * 快速修复「新建变量 / 列表 / 广播」：把一句声明编译了建进 VM（和在脚本区写一行声明是同一条路），声明区随后自己长出来，
     * 之前因为它没编过的段跟着重试。
     */
    declare(statement: string): boolean {
        const source = sourceOf(this.targetId, this.pageId);
        if (!source || !this.editable || !canApplyCode(this.targetId, this.pageId, false)) return false;
        let declarations: string;
        try {declarations = this.declarationsFor(source);}
        catch (error) {
            if ((error as {code?: unknown})?.code !== 'E_DECLARATION_CONTEXT') throw error;
            this.declarationFailure(error);
            this.cacheRegions(); this.renderMarks(); this.queueDrafts(); this.notifyState();
            return false;
        }
        const compiled = compileSegment(statement, {base: source.blocks, baseComments: source.comments ?? {}, topId: null,
            declarations, schema: source.schema, ...source.compile});
        if (!compiled.ok || compiled.roots.length) return false;
        const landed = landSegments(this.targetId, this.pageId, [{topId: null, compiled}]);
        if (landed.declared) this.refresh();
        return landed.declared;
    }

    /** 空闲时间里把还没查过的段查一遍（往返自检），一次查几段，查完画标记 */
    scheduleCheck(): void {
        if (this.largeCheck && this.largeCheck.revision !== this.revision) {
            this.largeCheck.cancel();
            this.largeCheck = null;
        }
        if (this.checking || this.largeCheck || this.disposed || this.broken !== null) return;
        if (!this.list.some(segment => segment.kind === 'script' && segment.topId && !segment.check)) return;
        this.checking = idle(remaining => {
            this.checking = 0;
            if (this.disposed) return;
            let touched = false;
            try {
                if (!this.checkRun || this.checkRun.revision !== this.revision || Object.keys(this.checkRun.source.blocks).length > 5000) {
                    const source = sourceOf(this.targetId, this.pageId);
                    if (!source) return;
                    // 自检要完整的声明（视图里大列表是折起来的），所以另打一遍；脚本的文本和视图里的是同一份
                    this.checkRun = {revision: this.revision, source,
                        declarations: this.declarationsFor(source),
                        texts: new Map(this.list.filter(segment => segment.kind === 'script' && segment.topId)
                            .map(segment => [segment.topId as string, canonOf(segment)]))};
                }
                const run = this.checkRun;
                const largePage = Object.keys(run.source.blocks).length > 5000;
                if (largePage) {
                    const source = run.source;
                    const pending = this.list.filter(segment => segment.kind === 'script' && segment.topId && !segment.check);
                    const checks = pending.filter(segment => !segment.problems && run.texts.has(segment.topId!));
                    for (const segment of pending) if (!checks.includes(segment)) {
                        segment.check = segment.problems ? unprintable(segment) :
                            {topId: segment.topId!, status: 'readonly', reason: 'unprintable', category: 'unprintable shared', detail: 'not on the page'};
                        this.stats.checks++; touched = true;
                    }
                    if (checks.length) {
                        const revision = this.revision;
                        const signature = checkSourceSignature(source); // Before postMessage, while the complete graph is intact.
                        const snapshots = new Map(checks.map(segment => [segment, this.textOf(segment)]));
                        const declarations = run.declarations;
                        const ticket = {revision, cancel: () => undefined as void};
                        this.largeCheck = ticket;
                        ticket.cancel = startLargeCheckBatch(source,
                            checks.map(segment => ({topId: segment.topId!, text: run.texts.get(segment.topId!)!})), declarations, results => {
                                if (this.largeCheck !== ticket) return;
                                this.largeCheck = null;
                                if (this.disposed) return;
                                this.refresh(); // VM may have changed inside the watch interval.
                                if (this.disposed || this.broken !== null) return;
                                const latest = sourceOf(this.targetId, this.pageId);
                                if (!latest || this.revision !== revision || checkSourceSignature(latest) !== signature) {
                                    this.checkRun = null;
                                    this.scheduleCheck();
                                    return;
                                }
                                let adopted = false;
                                for (const result of results) {
                                    const segment = checks.find(item => item.topId === result.topId);
                                    if (!segment || !this.list.includes(segment) || this.textOf(segment) !== snapshots.get(segment) ||
                                        segment.check || !canApplyCode(this.targetId, this.pageId, segment.topId!)) continue;
                                    segment.check = result; this.stats.checks++; adopted = true;
                                }
                                if (adopted) {
                                    this.cacheRegions(); this.renderMarks();
                                    for (const listener of this.checkListeners) listener();
                                    if (this.touched && this.editable) this.touch();
                                }
                                // A lost permission must not spin workers against the same pending checks.
                                if (checks.every(segment => canApplyCode(this.targetId, this.pageId, segment.topId!))) this.scheduleCheck();
                            });
                    }
                }
                let first = true;
                for (const segment of largePage ? [] : this.list) {
                    if (segment.kind !== 'script' || !segment.topId || segment.check) continue;
                    if (!first && remaining() < 4) break;
                    first = false;
                    const text = run.texts.get(segment.topId);
                    segment.check = segment.problems ? unprintable(segment) : text === undefined ?
                        {topId: segment.topId, status: 'readonly', reason: 'unprintable', category: 'unprintable shared', detail: 'not on the page'} :
                        checkSegment(run.source, segment.topId, text, run.declarations);
                    this.stats.checks++;
                    touched = true;
                }
            } catch (error) {
                if ((error as {code?: unknown})?.code === 'E_DECLARATION_CONTEXT') {
                    this.declarationFailure(error);
                    this.cacheRegions();
                    this.renderMarks();
                    this.queueDrafts();
                    this.notifyState();
                    for (const listener of this.checkListeners) listener();
                }
                console.warn('[codemode] 自检出错', error);
                return; // Do not spin idle retries against the same broken binding context.
            }
            if (touched) {
                this.cacheRegions();
                this.renderMarks();
                for (const listener of this.checkListeners) listener();
            }
            this.scheduleCheck();
        });
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const record of this.linkedProcedures) for (const entry of record.entries) {
            entry.doc.linkedProcedures = entry.doc.linkedProcedures.filter(item => item !== record);
        }
        this.linkedProcedures = [];
        this.unregisterMove?.(); this.unregisterMove = null;
        this.linkedMoves = [];
        // Dead-target/project sweeps invalidate every shared ticket, including peers.
        for (const record of this.crossMoves) for (const entry of record.entries) {
            entry.doc.crossMoves = entry.doc.crossMoves.filter(item => item !== record);
        }
        this.crossMoves = [];
        for (const task of this.largeCompiles.values()) task.cancel();
        this.largeCompiles.clear();
        for (const task of this.procedureCompiles.values()) task.cancel();
        this.procedureCompiles.clear();
        this.procedureLocalResults.clear();
        this.largeCheck?.cancel();
        this.largeCheck = null;
        const w = window as Any;
        if (this.checking) (typeof w.cancelIdleCallback === 'function' ? w.cancelIdleCallback : window.clearTimeout)(this.checking);
        window.clearTimeout(this.applyTimer);
        window.clearTimeout(this.draftTimer);
        this.contentListener?.dispose();
        this.listeners.clear();
        this.willExternalListeners.clear();
        this.didExternalListeners.clear();
        this.checkListeners.clear();
        this.editListeners.clear();
        this.viewers.clear();
        if (!this.model.isDisposed()) {
            this.monaco.editor.setModelMarkers(this.model, MARKER_OWNER, []);
            this.model.dispose();
        }
    }
}

const SEGMENT_DECORATION: MonacoEditor.IModelDecorationOptions = {
    // 段的两头不跟着长：在段的边上打的字先算段外的，scan() 再按文本自己的切法决定它归谁
    stickiness: 1
};

const INNER_DECORATION: MonacoEditor.IModelDecorationOptions = {
    // 代码框里的脚本：两头跟着长。框自己的字不能改，贴着脚本头尾打的字只能是这段脚本的
    stickiness: 0
};

/* 文档池 -------------------------------------------------------------------- */

const docs = new Map<string, PageDoc>();
const poolListeners = new Set<() => void>();
const poolKey = (targetId: string, pageId: string): string => `${targetId}\u0000${pageId}`;

/** 取这一页的文档（没有就建）。用完 `releaseDoc` */
export const acquireDocAsync = async (monaco: Monaco, targetId: string, pageId: string, signal?: AbortSignal): Promise<PageDoc> => {
    if (signal?.aborted) throw new DOMException('Code view was closed', 'AbortError');
    const key = poolKey(targetId, pageId);
    if (docs.has(key)) return acquireDoc(monaco, targetId, pageId);
    let source = sourceOf(targetId, pageId);
    if (!source) return acquireDoc(monaco, targetId, pageId);
    // Reuse the whole current source only on this synchronous path: no await may
    // separate the threshold read from constructor printing for this target/page.
    if (Object.keys(source.blocks).length <= 5000) return acquireDocFromSource(monaco, targetId, pageId, {source});
    for (;;) {
        const signature = printSourceSignature(source);
        const page = await printLargePage(source, viewPrintOptions(source), signal);
        if (signal?.aborted) throw new DOMException('Code view was closed', 'AbortError');
        if (docs.has(key)) return acquireDoc(monaco, targetId, pageId);
        const latest = sourceOf(targetId, pageId);
        if (!latest) return acquireDoc(monaco, targetId, pageId);
        if (printSourceSignature(latest) !== signature) {source = latest; continue;}
        if (!page) throw new Error('Large-page print worker could not complete; blocks are unchanged.');
        const doc = new PageDoc(monaco, targetId, pageId, {source: latest, page});
        docs.set(key, doc); doc.holders++;
        for (const listener of poolListeners) listener();
        return doc;
    }
};

export const acquireDoc = (monaco: Monaco, targetId: string, pageId: string): PageDoc =>
    acquireDocFromSource(monaco, targetId, pageId);

// Internal only: public acquisition must always obtain its own source authority.
const acquireDocFromSource = (monaco: Monaco, targetId: string, pageId: string,
    initial?: {source: CheckSource; page?: PrintedPage}): PageDoc => {
    const key = poolKey(targetId, pageId);
    let doc = docs.get(key);
    if (doc?.isDisposed) {docs.delete(key); doc = undefined;}
    if (!doc) {
        doc = new PageDoc(monaco, targetId, pageId, initial);
        docs.set(key, doc);
        for (const listener of poolListeners) listener();
    }
    doc.holders++;
    return doc;
};

/**
 * 视图放手。最后一个视图放手时：都应用了的文档销毁（文本不存盘，下次打开重新从积木打印）；
 * 还有没应用的修改的留在池里 —— 切回积木、切走角色之后回来，改到一半的东西还在。
 */
export const releaseDoc = (doc: PageDoc): void => {
    if (doc.isDisposed) return;
    doc.holders--;
    if (doc.holders > 0 || doc.retainedByMove) return;
    doc.flush();
    void doc.saveDraftsNow();
    if (doc.unappliedCount > 0 && doc.broken === null) {
        for (const listener of stateListeners) listener();
        return;
    }
    dropDoc(doc);
};

const dropDoc = (doc: PageDoc): void => {
    const key = poolKey(doc.targetId, doc.pageId);
    if (docs.get(key) === doc) docs.delete(key);
    doc.dispose();
    for (const listener of poolListeners) listener();
    for (const listener of stateListeners) listener();
};

/** 没有视图挂着、留在池里只是因为有没应用的修改的文档：角色没了、作品换了、修改处理完了就放掉 */
export const sweepDocs = (alive: (doc: PageDoc) => boolean): void => {
    for (const doc of [...docs.values()]) {
        if (doc.holders <= 0 && (!alive(doc) || (!doc.retainedByMove && doc.unappliedCount === 0))) dropDoc(doc);
    }
};

/** 现在开着的文档 */
export const openDocs = (): PageDoc[] => [...docs.values()];

/** 这一页的文档（开着、或者因为有没应用的修改留着的）；没有是 null */
export const docOf = (targetId: string, pageId: string): PageDoc | null => docs.get(poolKey(targetId, pageId)) ?? null;

/** 这个 model 是哪份文档的（语言服务按 model 找文档） */
export const docOfModel = (model: unknown): PageDoc | null => {
    for (const doc of docs.values()) if (doc.model === model) return doc;
    return null;
};

/** 文档池里多了 / 少了文档（watch.ts 用它决定要不要听 VM 事件） */
export const onDocsChanged = (fn: () => void): (() => void) => {
    poolListeners.add(fn);
    return () => {
        poolListeners.delete(fn);
    };
};

// Module-local ownership registries cannot be replaced while live views hold their models.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
