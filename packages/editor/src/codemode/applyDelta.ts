/**
 * 把一段脚本编译出来的积木写进 VM：只动这一段的子树。
 *
 * 落地方式照 AI 写页面那条路（agent/vmProject.ts 积木页的 `put`）：直接换 `_blocks` 里的对象、对齐 `_scripts`、注释重建成
 * VM 的 Comment、记进分页表、`resetCache()`，最后发 `['update', …]` + `['add', 新顶层]`，工作区按脚本重建，协作引擎
 * 把这些事件当脏标记。不同的是范围：`put` 比的是整页，这里比的只是一段脚本 —— 别的积木根本不进这个函数。
 *
 * 数据安全的几道闸（任何一道不过，这一段原样放回，不发任何事件）：
 *  1. 写之前：新子树里的 id 不许撞上段外的积木；新子树里的引用（parent / next / 输入）不许指到段外；变量字段的类型
 *     要过 `checkVariableFields`（和 AI 写入同一道，过不了的页积木库装不上）；
 *  2. 写之后：从新的顶层积木走到的，正好是编译出来的那些块（没有孤儿、没有多带）；段外的积木还是原来那些对象；
 *  3. 调用方给的 `verify`（代码文档拿它做「重印再编回去和刚写的一样」）。
 *
 * 每次成功的写入往显示这一页的积木工作区的撤销栈里塞一张票据（写法照 blocks/arrangeApply 的 `commitArrange`）：
 * 切回积木按 Ctrl+Z，就是把这一段换回写之前的样子。
 */
import {alignVariables, checkVariableFields, pageState} from '@/agent/vmProject';
import {forEachWorkspace} from '@/blocks/dragBridge';
import {schemaLabelOf} from '@/blocks/arrangeApply';
import {flushCollab, getCollabState} from '@/collab/session';
import {livePeers} from '@/collab/surfaces';
import {acquireCodeProcedureLease} from './procedureLease';
import type {BlockTable, CommentTable, FrameTable, VmBlock} from '@/dsl/blocks';
import {placeCompiled} from '@/dsl/layout';
import {segmentBlocks, type SegmentCompileResult} from '@/dsl/segments';
import {notifyCodeFilesChanged} from '@/files/codeFiles';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {engine, targetById} from '@/vm/engine';
import {canApplyCode} from './collaboration';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item as object).sort().map(key => [key, (item as Record<string, unknown>)[key]])) : item) ?? 'null';
const clone = <T, >(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** 一段脚本（或者一段文本编出来的几段脚本）在 VM 里的样子 */
export interface Slice {
    blocks: BlockTable;
    comments: CommentTable;
    /** 顶层积木，按文本里的先后 */
    roots: string[];
}

/** Explicit ownership for ONE same-target union; both maps must exactly cover their roots. */
export interface UnionRootPages {
    before: Record<string, string>;
    after: Record<string, string>;
}

/** Existing frames only: full snapshots, with metadata/page fixed and ordered root membership projected. */
export interface UnionFrameMembership {
    before: FrameTable;
    after: FrameTable;
    pages: Record<string, string>;
}

export interface SegmentJob {
    /** 这段文本原来对应的顶层积木；新写的脚本是 null */
    topId: string | null;
    /** One atomic replacement of these scripts on the same target/page; overrides topId. */
    topIds?: string[];
    /** Opt-in cross-page union. Requires topIds and must be the only job in this call. */
    rootPages?: UnionRootPages;
    frameMembership?: UnionFrameMembership;
    compiled: SegmentCompileResult;
    /** 给调用方认回来用，原样带回 */
    tag?: unknown;
}

export interface LandedSegment {
    job: SegmentJob;
    ok: boolean;
    /** 落地后的顶层积木，按文本里的先后；整段删掉了是空的 */
    roots: string[];
    /** 没写进去的原因（已经是给人看的话） */
    error?: string;
    /** 有积木增删（不只是改了字面量 / 下拉） */
    structural: boolean;
    /** 这一段真的改了 VM */
    changed: boolean;
}

export interface LandOptions {
    /**
     * 写进去之后、发事件之前再验一次（这一刻 VM 里已经是新积木）。返回一句话 = 不过，这一段放回原样。
     */
    verify?: (job: SegmentJob, roots: string[]) => string | null;
    /** 不往积木栈里记票据（撤销票据自己重放时） */
    silent?: boolean;
}

export interface LandResult {
    segments: LandedSegment[];
    /** 建了新的变量 / 列表 / 广播：声明区要跟着变 */
    declared: boolean;
    /** 停掉的线程数（见 stopThreadsOf） */
    stopped: number;
}

const pagesOf = (target: Any): {files: Any[]; assign: Record<string, string>} | null =>
    (target.codeFiles?.files?.length ? target.codeFiles : null);

const ownsRoots = (target: Any, roots: string[], map: Record<string, string>): boolean =>
    !!map && typeof map === 'object' && !Array.isArray(map) &&
    Object.keys(map).length === roots.length && new Set(roots).size === roots.length && roots.every(root =>
        Object.prototype.hasOwnProperty.call(map, root) && typeof map[root] === 'string' &&
        pagesOf(target)?.files.some(file => file.id === map[root]));

const rootPageProblem = (target: Any, roots: string[], nextRoots: string[], maps: UnionRootPages): string | null => {
    if (!ownsRoots(target, roots, maps.before) || !ownsRoots(target, nextRoots, maps.after)) {
        return 'atomic union ownership maps must exactly cover roots on existing pages';
    }
    if (roots.some(root => pagesOf(target)?.assign[root] !== maps.before[root] ||
        !pageState(target, maps.before[root]).roots.includes(root))) return 'atomic union root ownership changed';
    return null;
};

const frameOf = (target: Any, rootId: string): Any =>
    (Object.values(target.frames?._frames ?? {}) as Any[]).find(frame => frame.blocks?.includes(rootId)) ?? null;

const frameMembershipProblem = (target: Any, pageId: string, from: Slice, to: Slice,
    projection: UnionFrameMembership, maps?: UnionRootPages): string | null => {
    const {before, after, pages} = projection;
    if (!before || !after || !pages || [before, after, pages].some(value => typeof value !== 'object' || Array.isArray(value)) ||
        stable(Object.keys(before).sort()) !== stable(Object.keys(after).sort()) ||
        stable(Object.keys(before).sort()) !== stable(Object.keys(pages).sort())) return 'invalid atomic frame snapshots';
    const live: FrameTable = target.frames?._frames ?? {};
    const scope = new Set([...from.roots, ...to.roots]);
    const seen = new Set<string>();
    const oldSeen = new Set<string>();
    for (const [id, frame] of Object.entries(live)) {
        if (frame.blocks?.some(root => scope.has(root)) && !before[id]) return 'atomic frame snapshots omit an affected frame';
    }
    for (const id of Object.keys(before)) {
        const a = before[id], b = after[id];
        if (!live[id] || stable(live[id]) !== stable(a) || a.id !== id || b.id !== id ||
            stable({...a, blocks: []}) !== stable({...b, blocks: []}) ||
            !Array.isArray(a.blocks) || !Array.isArray(b.blocks) ||
            !pageState(target, pages[id]).frames[id]) return 'atomic frame metadata or ownership changed';
        if (a.locked || !canApplyCode(target.id, pages[id], false)) return 'atomic frame is locked or read-only';
        // Frame holdings are not necessarily block holdings; check both destination and source ids.
        if (getCollabState().room && livePeers().some(peer => {
            const keys = [`blocks:${target.id}`, `blocks:${target.id}/${pages[id]}`];
            return (peer.holding && keys.includes(peer.holding.key) && peer.holding.ids.includes(id)) ||
                (peer.drag?.kind === 'blocks' && keys.includes(peer.drag.key) &&
                    [(peer.drag.data as {frameId?: string; blockId?: string} | null)?.frameId,
                        (peer.drag.data as {blockId?: string} | null)?.blockId].includes(id));
        })) return 'atomic frame is held by a collaborator';
        if (stable(a.blocks.filter(root => !scope.has(root))) !== stable(b.blocks.filter(root => !scope.has(root)))) {
            return 'atomic frame changed outside membership';
        }
        for (const [frame, slice, ownership] of [[a, from, maps?.before], [b, to, maps?.after]] as const) {
            if (new Set(frame.blocks).size !== frame.blocks.length) return 'atomic frame has duplicate members';
            for (const root of frame.blocks) {
                const block = scope.has(root) ? slice.blocks[root] : target.blocks._blocks[root];
                const page = scope.has(root) ? ownership?.[root] ?? pageId :
                    pagesOf(target)?.assign[root] ?? pages[id];
                if (!block?.topLevel || block.parent || block.shadow || (scope.has(root) && !slice.roots.includes(root)) ||
                    page !== pages[id]) return 'atomic frame members must be independent scripts on its page';
            }
        }
        for (const root of a.blocks) {
            if (oldSeen.has(root) || Object.entries(live).some(([other, frame]) => other !== id && !before[other] && frame.blocks?.includes(root))) {
                return 'atomic frame original member belongs to multiple frames';
            }
            oldSeen.add(root);
        }
        for (const root of b.blocks) {
            if (seen.has(root) || Object.entries(live).some(([other, frame]) => other !== id && !after[other] && frame.blocks?.includes(root))) {
                return 'atomic frame member belongs to multiple frames';
            }
            seen.add(root);
        }
    }
    return null;
};

const sliceOf = (target: Any, roots: string[]): Slice => {
    const blocks: BlockTable = {};
    const comments: CommentTable = {};
    for (const root of roots) {
        const part = segmentBlocks(target.blocks._blocks, root, target.comments ?? {});
        Object.assign(blocks, part.blocks);
        Object.assign(comments, part.comments);
    }
    return {blocks, comments, roots: roots.filter(root => !!blocks[root])};
};

/** VM 里的注释实例和编译出来的注释（普通对象）是不是同一条：只比编译结果里有的那些属性 */
const sameComment = (live: Any, note: Any): boolean => !!live && Object.keys(note).every(key => stable(live[key]) === stable(note[key]));

/**
 * 写之前的检查：编译出来的子树自成一体，不碰段外。返回一句话 = 不能写。
 */
const precheck = (target: Any, stage: Any, old: Slice, next: Slice, compiled: SegmentCompileResult): string | null => {
    const all: BlockTable = target.blocks._blocks;
    for (const [id, block] of Object.entries(next.blocks)) {
        if (block.id !== id) return `block ${id} carries id ${block.id}`;
        if (!old.blocks[id] && all[id]) return `block id ${id} is already used outside this script`;
        const refs = [block.parent, block.next, ...Object.values(block.inputs ?? {}).flatMap(input => [input.block, input.shadow])];
        for (const ref of refs) if (ref && !next.blocks[ref]) return `block ${id} refers to ${ref}, which is outside this script`;
    }
    for (const root of next.roots) {
        if (!next.blocks[root]?.topLevel) return `script root ${root} is missing`;
    }
    for (const block of Object.values(next.blocks)) {
        if (block.topLevel && !block.shadow && !next.roots.includes(block.id)) return `unexpected extra script ${block.id}`;
    }
    for (const id of Object.keys(next.comments)) {
        if (!old.comments[id] && target.comments?.[id]) return `comment id ${id} is already used outside this script`;
    }
    const problems = checkVariableFields(next.blocks, [target, stage], compiled.createdVariables,
        Object.values(compiled.createdBroadcasts), '');
    return problems.length ? problems[0].message : null;
};

/** Only representation differences are ignored; unknown mutation keys remain guarded. */
const procedureSignature = (block: VmBlock): string => {
    const mutation: Record<string, unknown> = {...(block.mutation ?? {})};
    for (const key of ['tagName', 'children', 'colour', 'category', 'description']) delete mutation[key];
    for (const key of ['argumentids', 'argumentnames', 'argumentdefaults', 'argumentoptions', 'targetid']) {
        if (typeof mutation[key] === 'string') {
            try {mutation[key] = JSON.parse(mutation[key] as string);} catch { /* Keep malformed metadata opaque. */ }
        }
    }
    for (const key of ['warp', 'isglobal']) mutation[key] = mutation[key] === true || mutation[key] === 'true';
    mutation.returntype ??= mutation.isreporter === true || mutation.isreporter === 'true' ? 'string' : 'none';
    // Keep inconsistent isreporter metadata significant, but accept legacy implicit values.
    mutation.isreporter = mutation.isreporter === undefined ? mutation.returntype !== 'none' :
        mutation.isreporter === true || mutation.isreporter === 'true';
    return stable(mutation);
};

/**
 * A segment transaction cannot migrate callers on other pages/targets or reshape their connections.
 * Until that transaction exists, NEVER change/remove an existing signature (even with no visible calls:
 * global callers may be in unloaded scenes). Bodies and cosmetic metadata are still editable.
 */
const procedureProblem = (vm: Any, target: Any, old: Slice, next: Slice): string | null => {
    const prototypes = (slice: Slice): VmBlock[] => Object.values(slice.blocks).filter(block => block.opcode === 'procedures_prototype');
    const before = prototypes(old);
    const after = prototypes(next);
    if (getCollabState().room) {
        const codes = new Set<string>();
        const globals = new Set<string>();
        for (const block of [...Object.values(old.blocks), ...Object.values(next.blocks)]) {
            if (block.opcode !== 'procedures_prototype' && !block.opcode.startsWith('procedures_call')) continue;
            const code = block.mutation?.proccode;
            if (typeof code !== 'string') continue;
            codes.add(code);
            if (block.mutation?.isglobal === true || block.mutation?.isglobal === 'true') globals.add(code);
        }
        // Global calls may omit isglobal/targetid in legacy projects. Resolve their owner across loaded
        // and dormant targets, not just the currently visible page. No VM/cache mutation here.
        const owners: Any[] = [...new Set([target, ...(vm.runtime.scenes?.allOriginalTargets?.() ?? []),
            ...(vm.runtime.targets ?? [])])];
        for (const owner of owners) for (const block of Object.values(owner.blocks?._blocks ?? {}) as VmBlock[]) {
            if (block.opcode === 'procedures_prototype' && (block.mutation?.isglobal === true || block.mutation?.isglobal === 'true') &&
                typeof block.mutation?.proccode === 'string' && codes.has(block.mutation.proccode)) globals.add(block.mutation.proccode);
        }
        for (const peer of livePeers()) {
            const key = peer.procEdit?.key;
            if (key && [...codes].some(code => key === `${target.id}\u0000${code}` ||
                (globals.has(code) && key.endsWith(`\u0000${code}`)))) {
                return t('自制积木正在被协作者编辑，原积木未改动；请稍后重试');
            }
        }
    }
    const remaining = after.map(procedureSignature);
    for (const block of before) {
        const index = remaining.indexOf(procedureSignature(block));
        if (index < 0) return t('代码模式暂不支持安全迁移自制积木的签名或删除定义，原积木未改动；请切回积木，通过“编辑积木”对话框修改签名');
        remaining.splice(index, 1);
    }
    return null;
};

/**
 * 新脚本没有位置：第一段沿用原脚本的位置（这段文本原来就是那段脚本，只是顶层积木换了）；别的在这一页找一块不重叠的空处，
 * 用的是 AI 写脚本时那套排法（dsl/layout 的 placeCompiled：只摆没有位置的，已有的脚本当障碍）。
 */
const placeRoots = (target: Any, pageId: string, old: Slice, next: Slice): void => {
    const all: BlockTable = target.blocks._blocks;
    const origin = old.roots[0] ? all[old.roots[0]] : null;
    const first = next.roots[0] ? next.blocks[next.roots[0]] : null;
    if (first && origin) {
        if (first.x === undefined || first.x === null) first.x = origin.x;
        if (first.y === undefined || first.y === null) first.y = origin.y;
    }
    const missing = next.roots.filter(root => next.blocks[root].x === undefined || next.blocks[root].x === null ||
        next.blocks[root].y === undefined || next.blocks[root].y === null);
    if (!missing.length) return;
    const page = pageState(target, pageId);
    // 页上别的积木只拿来量大小、当障碍：顶层的给副本，排布函数就算写坐标也写不到 VM 里的对象上
    const table: BlockTable = {};
    for (const [id, block] of Object.entries(page.blocks)) if (!old.blocks[id]) table[id] = block.topLevel ? {...block} : block;
    const others = page.roots.filter(root => !old.blocks[root]);
    Object.assign(table, next.blocks);
    const comments: CommentTable = Object.fromEntries(Object.entries(page.comments).map(([id, note]) => [id, {...note}]));
    const frames = Object.fromEntries(Object.entries(page.frames).map(([id, frame]) => [id, {...frame}]));
    const coordinates = next.roots.map(root => ({root, x: next.blocks[root].x, y: next.blocks[root].y}));
    try {
        placeCompiled({blocks: table, comments, frames, roots: [...others, ...next.roots],
            placed: [...others.map(() => true), ...next.roots.map(root => !missing.includes(root))],
            explicit: [...others.map(() => true), ...next.roots.map(root => !missing.includes(root))],
            frameInfo: Object.fromEntries(Object.keys(frames).map(id => [id, {fixed: true, sized: true}])),
            labelOf: schemaLabelOf()});
    } catch (error) {
        console.warn('[codemode] 给新脚本找位置失败，放到这一页最下面', error);
    } finally {
        for (const {root, x, y} of coordinates) {
            if (x !== undefined && x !== null) next.blocks[root].x = x;
            if (y !== undefined && y !== null) next.blocks[root].y = y;
        }
    }
    // 排布没给出位置时的兜底：接在这一页最靠下的脚本下面
    let bottom = Math.max(0, ...others.map(root => Number(all[root]?.y) || 0));
    for (const root of missing) {
        const block = next.blocks[root];
        if (typeof block.x !== 'number' || typeof block.y !== 'number' || Number.isNaN(block.x) || Number.isNaN(block.y)) {
            bottom += 240;
            if (block.x === undefined || block.x === null) block.x = 48;
            if (block.y === undefined || block.y === null) block.y = bottom;
        }
    }
};

interface Undo {restore: () => void}

/**
 * 把 VM 里的 from 换成 to。只换 `_blocks` / `_scripts` / 注释 / 分页 / 代码框成员，不清缓存、不发事件（调用方统一做）。
 * 返回怎么放回去：放回去的是原来那些对象本身，所以回滚之后段外看不出这里来过。
 */
const swap = (target: Any, pageId: string, from: Slice, to: Slice, union = false,
    rootPages?: Record<string, string>, assignments?: Record<string, string>, frameMembership?: FrameTable): Undo => {
    const blocks = target.blocks;
    const all: BlockTable = blocks._blocks;
    const savedBlocks = new Map<string, VmBlock | undefined>();
    for (const id of new Set([...Object.keys(from.blocks), ...Object.keys(to.blocks)])) savedBlocks.set(id, all[id]);
    const savedScripts: string[] = blocks._scripts;
    const savedComments = new Map<string, Any>();
    for (const id of new Set([...Object.keys(from.comments), ...Object.keys(to.comments)])) savedComments.set(id, target.comments?.[id]);
    const pages = pagesOf(target);
    const savedAssign = pages ? pages.assign : null;
    const savedFrames = Object.entries(frameMembership ?? {}).map(([id]) => ({frame: target.frames._frames[id],
        members: target.frames._frames[id].blocks}));
    const frame = !frameMembership && from.roots[0] ? frameOf(target, from.roots[0]) : null;
    const savedFrameBlocks: string[] | null = frame ? frame.blocks : null;
    const restore = (): void => {
        for (const [id, block] of savedBlocks) {
            if (block) all[id] = block;
            else delete all[id];
        }
        blocks._scripts = savedScripts;
        for (const [id, note] of savedComments) {
            if (note) target.comments[id] = note;
            else delete target.comments[id];
        }
        if (pages && savedAssign) pages.assign = savedAssign;
        if (frame && savedFrameBlocks) frame.blocks = savedFrameBlocks;
        for (const {frame: original, members} of savedFrames) original.blocks = members;
    };
    try {
        for (const id of Object.keys(from.blocks)) if (!to.blocks[id]) delete all[id];
        for (const [id, block] of Object.entries(to.blocks)) {
            if (!all[id] || stable(all[id]) !== stable(block)) all[id] = block;
        }
        // 顶层积木表：新的顶层放在原来那段的位置上
        const at = from.roots.length ? blocks._scripts.indexOf(from.roots[0]) : -1;
        // Retained roots keep their slots, including every root of a union; only newly introduced
        // roots need an insertion point. Unrelated scripts never lose membership/order.
        const kept: string[] = blocks._scripts.filter((id: string) => union ?
            !from.roots.includes(id) || to.roots.includes(id) : !from.roots.includes(id) && !to.roots.includes(id));
        const fresh = to.roots.filter(root => !kept.includes(root));
        const before = at < 0 ? kept.length : blocks._scripts.slice(0, at).filter((id: string) => kept.includes(id)).length;
        kept.splice(before, 0, ...fresh);
        blocks._scripts = kept;
        for (const id of Object.keys(from.comments)) if (!to.comments[id]) delete target.comments[id];
        for (const note of Object.values(to.comments) as Any[]) {
            if (sameComment(target.comments?.[note.id], note)) continue;
            // 要是 VM 的 Comment 实例：工作区装页、存 sb3 都调它的 toXML（见 vmProject 的 put）
            delete target.comments[note.id];
            target.createComment(note.id, note.blockId ?? null, note.text ?? '', note.x ?? 0, note.y ?? 0,
                note.width ?? 200, note.height ?? 200, !!note.minimized, true);
        }
        if (pages) {
            pages.assign = {...pages.assign};
            for (const root of from.roots) if (!to.roots.includes(root)) delete pages.assign[root];
            // 老作品没有分页表时页 id 是现编的（main-角色）：这种不往表里记，脚本本来就都在唯一的那一页
            if (rootPages) for (const root of to.roots) pages.assign[root] = rootPages[root];
            else if (pages.files.some(file => file.id === pageId)) for (const root of to.roots) pages.assign[root] = pageId;
            if (assignments) pages.assign = {...assignments};
        }
        for (const [id, projected] of Object.entries(frameMembership ?? {})) {
            target.frames._frames[id].blocks = projected.blocks.slice();
        }
        if (frame) {
            // 原脚本在代码框里：换了顶层积木的还在框里原来的位置上，多出来的脚本不进框，删掉的从框里拿走
            const index = frame.blocks.indexOf(from.roots[0]);
            const members: string[] = frame.blocks.filter((id: string) => !from.roots.includes(id));
            if (to.roots[0]) members.splice(Math.min(index, members.length), 0, to.roots[0]);
            frame.blocks = members;
        }
    } catch (error) {
        restore();
        throw error;
    }
    return {restore};
};

/** 写完之后：从顶层积木走到的正好是 to 的那些块，内容一样；注释也一样 */
const postcheck = (target: Any, to: Slice): string | null => {
    const now = sliceOf(target, to.roots);
    const want = Object.keys(to.blocks);
    if (Object.keys(now.blocks).length !== want.length) return `wrote ${want.length} blocks, the script now has ${Object.keys(now.blocks).length}`;
    for (const id of want) {
        if (!now.blocks[id] || stable(now.blocks[id]) !== stable(to.blocks[id])) return `block ${id} did not land as compiled`;
    }
    for (const note of Object.values(to.comments) as Any[]) {
        if (!sameComment(target.comments?.[note.id], note)) return `comment ${note.id} did not land as compiled`;
    }
    return null;
};

/**
 * 这段脚本正在跑的线程怎么办。
 *
 * 只改了字面量 / 下拉：线程照跑。解释执行每一步都回积木表里取，下一次执行到就是新值；编译执行跑的是旧的产物，
 * 要等这段脚本下一次启动才换新的 —— 和在积木里改一个数字是同一个结果（那边也只是 `resetCache()`）。
 * 积木有增删：从这段脚本顶层起的线程停掉，不自动重启。解释执行的线程可能正停在被删掉的那一块上；编译执行的会一直
 * 按旧积木跑下去（一个 forever 就永远是旧的）。别的脚本不受影响。
 */
const stopThreadsOf = (target: Any, roots: Set<string>): number => {
    const runtime = engine.vm.runtime as Any;
    let stopped = 0;
    for (const thread of (runtime.threads ?? []) as Any[]) {
        if (!roots.has(thread.topBlock) || thread.isKilled || thread.target?.sprite !== target.sprite) continue;
        runtime._stopThread(thread);
        stopped++;
    }
    return stopped;
};

/** 发事件：和 vmProject 的 put 发的是同一组，工作区、协作引擎、代码文档都靠它们知道积木变了 */
const announce = (target: Any, touched: Set<string>, newRoots: string[], notes: boolean, frames: boolean, pagesChanged: boolean): void => {
    const vm = engine.vm as Any;
    if (pagesChanged) notifyCodeFilesChanged();
    target.blocks.emitProjectChanged();
    if (touched.size) {
        vm.runtime.emitTargetBlocksChanged(target.id, ['update', Object.fromEntries([...touched].map(id => [id, {}]))]);
        const arrived = newRoots.map(id => target.blocks._blocks[id]).filter(Boolean);
        if (arrived.length) vm.runtime.emitTargetBlocksChanged(target.id, ['add', arrived]);
    }
    if (notes) vm.runtime.emitTargetCommentsChanged?.(target.id, ['update', target.comments]);
    if (frames) vm.runtime.emitTargetFramesChanged?.(target.id, ['update', target.frames?._frames ?? {}]);
    vm.emitTargetsUpdate?.();
};

/** 只认这次创建的实例和用户可见状态；运行时的编译缓存不算用户修改。 */
interface Declaration {
    owner: Any;
    id: string;
    variable: Any;
    snapshot: {id: string; name: string; type: string; isCloud: boolean; targetId: string; value: unknown};
    state: string;
}
interface Step {
    before: Slice;
    after: Slice;
    declarations: Declaration[];
    /** Union tickets also restore the exact script membership/order, guarded against later edits. */
    beforeScripts?: string[];
    afterScripts?: string[];
    rootPages?: UnionRootPages;
    frameMembership?: UnionFrameMembership;
    beforeAssign?: Record<string, string>;
    afterAssign?: Record<string, string>;
}

const variableState = (variable: Any): Declaration['snapshot'] => ({id: variable.id, name: variable.name,
    type: variable.type, isCloud: !!variable.isCloud, targetId: variable.targetId, value: variable.value});
const declarationState = (variable: Any): string => JSON.stringify(variableState(variable), (_key, value) =>
    // NaN / Infinity / undefined 不能在 JSON 里变成 null，误判「没变」会删用户后续值。
    value === undefined ? '\u0000undefined' : typeof value === 'string' ? `\u0000string:${value}` : typeof value === 'number' ?
        `\u0000number:${Object.is(value, -0) ? '-0' : String(value)}` : typeof value === 'bigint' ? `\u0000bigint:${value}` : value);
const variableOwners = (vm: Any, target: Any, stage: Any): Any[] => [...new Set([
    target, stage, ...(vm.runtime.scenes?.allOriginalTargets?.() ?? []), ...(vm.runtime.targets ?? [])
])].filter(Boolean);
const occupiedDeclaration = (vm: Any, target: Any, stage: Any, id: string): boolean =>
    variableOwners(vm, target, stage).some(owner => Object.prototype.hasOwnProperty.call(owner.variables ?? {}, id)) ||
    !!vm.runtime.scenes?.sceneVarIds?.has(id) || !!vm.runtime.scenes?._deletedSceneVars?.has(id) ||
    !!vm.runtime.scenes?.isVariableUsedByUnloaded?.(id) || !!vm.runtime.scenes?.unloadedBroadcastIds?.()?.has(id);

/** 先验整批声明，不能让 createVariable 的「已存在就跳过」变成覆盖 / 回滚删除旧变量。 */
const declarationProblem = (vm: Any, target: Any, stage: Any, compiled: SegmentCompileResult): string | null => {
    const ids = [...compiled.createdVariables.map(entry => entry.id), ...Object.values(compiled.createdBroadcasts)];
    const seen = new Set<string>();
    for (const id of ids) {
        if (!id || seen.has(id) || occupiedDeclaration(vm, target, stage, id)) return `variable id ${id} is already used`;
        seen.add(id);
    }
    if (!stage && (Object.keys(compiled.createdBroadcasts).length || compiled.createdVariables.some(entry => entry.scope === 'stage'))) {
        return 'stage is missing for declarations';
    }
    return null;
};

/** 每次变更前存下各变量表的属性（也含不可枚举的场景占位）；中途抛错也能原对象放回。 */
const declarationUndo = (vm: Any, owner: Any, id: string): Undo => {
    const saved = variableOwners(vm, owner, null).map(target => ({target,
        descriptor: Object.getOwnPropertyDescriptor(target.variables ?? {}, id)}));
    return {restore: () => {
        for (const {target, descriptor} of saved) {
            if (descriptor) Object.defineProperty(target.variables, id, descriptor);
            else delete target.variables[id];
        }
        vm.runtime.invalidateCompiledInstances?.();
    }};
};

const makeDeclaration = (vm: Any, owner: Any, id: string, name: string, type: string, value: unknown,
    undone: Undo[]): Declaration => {
    // 先登记回滚：createVariable / 对齐抛错时，已经创建的那一半也得撤掉。
    undone.push(declarationUndo(vm, owner, id));
    if (Object.prototype.hasOwnProperty.call(owner.variables ?? {}, id)) throw new Error(`variable id ${id} is already used`);
    owner.createVariable(id, name, type, false, true);
    const variable = owner.variables[id];
    if (!variable || variable.id !== id || variable.name !== name || variable.type !== type) throw new Error(`variable ${id} was not created`);
    if (value !== null && value !== undefined) variable.value = clone(value);
    alignVariables(vm, owner, id, 'add');
    if (owner.variables[id] !== variable) throw new Error(`variable ${id} changed during creation`);
    return {owner, id, variable, snapshot: clone(variableState(variable)), state: declarationState(variable)};
};

/** 后续改值、改名、换作用域 / 实例、有其它脚本或监视器引用，都保留用户现在的变量。 */
const canRemoveDeclaration = (vm: Any, declaration: Declaration): boolean => {
    const {owner, id, variable, snapshot} = declaration;
    if (targetById(owner.id) !== owner || owner.variables[id] !== variable || declarationState(variable) !== declaration.state) return false;
    const scenes = vm.runtime.scenes;
    if (scenes?.sceneVarIds?.has(id) || scenes?.isVariableUsedByUnloaded?.(id) || scenes?.unloadedBroadcastIds?.()?.has(id)) return false;
    const owners = variableOwners(vm, owner, null);
    if (owner.isStage && owners.some(other => other.isStage && other.variables?.[id] && other.variables[id] !== variable)) return false;
    const uses = (blocks: Any): boolean => Object.values(blocks ?? {}).some((block: Any) =>
        Object.values(block?.fields ?? {}).some((field: Any) => field?.id === id) ||
        // sensing_of 以及没有 id 的广播菜单按名字读；不猜归属，宁可保留。
        (snapshot.type === '' && block?.opcode === 'sensing_of' && block.fields?.PROPERTY?.value === snapshot.name) ||
        (snapshot.type === 'broadcast_msg' && block?.fields?.BROADCAST_OPTION?.value === snapshot.name) ||
        // 广播名称可由表达式动态计算，不能证明其它发送脚本以后不会用它。
        (snapshot.type === 'broadcast_msg' && ['event_broadcast', 'event_broadcastandwait'].includes(block?.opcode)));
    if (owners.some(other => uses(other.blocks?._blocks)) || uses(vm.runtime.monitorBlocks?._blocks) || vm.runtime._monitorState?.has?.(id)) return false;
    // 卸载快照的 sensing_of / 动态按名字读取无法靠 id 索引证明无引用。
    if (snapshot.type === '' && scenes?.scenes?.some((scene: Any) => scene.state === 'unloaded')) return false;
    return true;
};

const emitDeclaration = (vm: Any, declaration: Declaration, action: 'add' | 'delete'): void => {
    const {owner, id, snapshot} = declaration;
    vm.runtime.invalidateCompiledInstances?.();
    vm.runtime.emitTargetVariablesChanged?.(owner.originalTargetId ?? owner.id, [id, snapshot.type, action, clone(snapshot)]);
};

const sameSlice = (target: Any, want: Slice): boolean => {
    const now = sliceOf(target, want.roots);
    return now.roots.length === want.roots.length && Object.keys(now.blocks).length === Object.keys(want.blocks).length &&
        Object.keys(want.blocks).every(id => now.blocks[id] && stable(now.blocks[id]) === stable(want.blocks[id])) &&
        Object.keys(now.comments).length === Object.keys(want.comments).length &&
        Object.values(want.comments).every(note => sameComment(now.comments[note.id], note));
};

/**
 * 往积木工作区的撤销栈里记一张票据：撤销 = 把这几段换回写之前的样子，重做 = 再换过去。
 *
 * 协作时工作区的撤销是文档的 UndoManager（collab/session 的 wrapWorkspaceUndo），它自己就记着这次写入，不用票据。
 * 票据重放前先核对 VM 里这几段还是它记得的样子：之后又被改过的话不动（否则会把后来的改动冲掉）。
 */
const recordTicket = (targetId: string, pageId: string, steps: Step[]): void => {
    const Blockly = (window as Any).Blockly;
    if (!steps.length || !Blockly?.Events?.fire || getCollabState().room) return;
    const group = Blockly.utils.genUid();
    const ids = new Set(steps.flatMap(step => [...step.before.roots, ...step.after.roots]));
    const affectedPages = new Set([pageId, ...steps.flatMap(step => [
        ...Object.values(step.frameMembership?.pages ?? {}),
        ...Object.values(step.rootPages?.before ?? {}), ...Object.values(step.rootPages?.after ?? {})])]);
    let applied = true;
    const run = (forward: boolean): void => {
        const target = targetById(targetId);
        if (forward === applied || !target || ![...affectedPages].every(page =>
            canApplyCode(targetId, page))) return;
        const vm = engine.vm as Any;
        const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
        const declarations = steps.flatMap(step => step.declarations);
        // 重做必须仍有原主人且所有 id 都空着：undo 留下的后续用户数据也算冲突，整张票据不动。
        if (forward && declarations.some(entry => targetById(entry.owner.id) !== entry.owner ||
            occupiedDeclaration(vm, target, stage, entry.id))) {
            toast.warn(t('此脚本之后又被修改，无法撤销该步骤'));
            return;
        }
        const ordered = forward ? steps : steps.slice().reverse();
        const all: BlockTable = target.blocks._blocks;
        const fits = (step: Step): boolean => {
            const from = forward ? step.before : step.after;
            const to = forward ? step.after : step.before;
            // 现在还是票据记得的样子，而且要放回去的积木的 id 没被别的东西占用
            const scripts = forward ? step.beforeScripts : step.afterScripts;
            const maps = step.rootPages && (forward ? step.rootPages :
                {before: step.rootPages.after, after: step.rootPages.before});
            const assign = forward ? step.beforeAssign : step.afterAssign;
            const projection = step.frameMembership && (forward ? step.frameMembership :
                {before: step.frameMembership.after, after: step.frameMembership.before, pages: step.frameMembership.pages});
            return (!projection || !frameMembershipProblem(target, pageId, from, to, projection, maps)) && (!maps || (!rootPageProblem(target, from.roots, to.roots, maps) &&
                stable(pagesOf(target)?.assign) === stable(assign))) &&
                (!scripts || (stable(target.blocks._scripts) === stable(scripts) &&
                from.roots.every(root => canApplyCode(targetId, maps?.before[root] ?? pageId, root)))) &&
                !(!projection && (!!maps || from.roots.length > 1 || to.roots.length > 1) &&
                    [...from.roots, ...to.roots].some(root => frameOf(target, root))) &&
                sameSlice(target, from) && !procedureProblem(vm, target, from, to) &&
                Object.keys(to.blocks).every(id => !!from.blocks[id] || !all[id]) &&
                Object.keys(to.comments).every(id => !!from.comments[id] || !target.comments?.[id]);
        };
        if (!ordered.every(fits)) {
            toast.warn(t('此脚本之后又被修改，无法撤销该步骤'));
            return;
        }
        const undone: Undo[] = [];
        const touched = new Set<string>();
        const arrived: string[] = [];
        let structural = false;
        const declarationEvents: Array<{entry: Declaration; action: 'add' | 'delete'}> = [];
        const remade: Array<{entry: Declaration; made: Declaration}> = [];
        try {
            if (forward) for (const entry of declarations) {
                const made = makeDeclaration(vm, entry.owner, entry.id, entry.snapshot.name, entry.snapshot.type, entry.snapshot.value, undone);
                remade.push({entry, made});
                declarationEvents.push({entry: made, action: 'add'});
            }
            for (const step of ordered) {
                const from = forward ? step.before : step.after;
                // 每次放进 VM 的都是新的副本：票据里那份不能被之后的编辑改到
                const to = clone(forward ? step.after : step.before);
                undone.push(swap(target, pageId, from, to, !!step.beforeScripts,
                    forward ? step.rootPages?.after : step.rootPages?.before,
                    forward ? step.afterAssign : step.beforeAssign,
                    forward ? step.frameMembership?.after : step.frameMembership?.before));
                const scripts = forward ? step.afterScripts : step.beforeScripts;
                if (scripts) target.blocks._scripts = scripts.slice();
                for (const id of [...Object.keys(from.blocks), ...Object.keys(to.blocks)]) touched.add(id);
                arrived.push(...to.roots.filter(root => !from.roots.includes(root)));
                structural ||= Object.keys(from.blocks).length !== Object.keys(to.blocks).length ||
                    Object.keys(to.blocks).some(id => !from.blocks[id] ||
                        from.blocks[id].parent !== to.blocks[id].parent || from.blocks[id].next !== to.blocks[id].next ||
                        stable(from.blocks[id].inputs ?? {}) !== stable(to.blocks[id].inputs ?? {}));
            }
            // 先撤脚本，再查剩余的所有引用；不能把本票据删掉的脚本误算成后续引用。
            if (!forward) for (const entry of declarations.slice().reverse()) {
                if (!canRemoveDeclaration(vm, entry)) continue;
                undone.push(declarationUndo(vm, entry.owner, entry.id));
                delete entry.owner.variables[entry.id];
                alignVariables(vm, entry.owner, entry.id, 'delete');
                declarationEvents.push({entry, action: 'delete'});
            }
            if (steps.some(step => step.rootPages || step.frameMembership)) target.blocks.resetCache();
        } catch (error) {
            undone.reverse().forEach(item => item.restore());
            console.warn('[codemode] 撤销票据重放失败', error);
            return;
        }
        applied = forward;
        for (const {entry, made} of remade) entry.variable = made.variable;
        if (!steps.some(step => step.rootPages || step.frameMembership)) target.blocks.resetCache();
        declarationEvents.forEach(({entry, action}) => emitDeclaration(vm, entry, action));
        if (structural) stopThreadsOf(target, ids);
        announce(target, touched, arrived, true, true, true);
    };
    forEachWorkspace((ws, id) => {
        if (id !== targetId || ws.isFlyout || ws.options?.readOnly) return;
        // 同一个角色别的页的工作区不记：那里看不到这几段脚本
        if (ws.viewId && ![...affectedPages].some(page => ws.viewId === `${targetId}/${page}`) &&
            ![...ids].some(root => ws.getBlockById?.(root))) return;
        Blockly.Events.fire({
            type: 'gandi_code_edit',
            blockId: undefined as string | undefined,
            workspaceId: ws.id,
            group,
            recordUndo: true,
            isNull: (): boolean => false,
            toJson: (): Any => ({type: 'gandi_code_edit', targetId, pageId}),
            run
        });
    });
};

/**
 * 把几段编译结果写进 VM。每个 job 各自成败；topIds 把同目标同页的多个脚本作为一个原子 job，
 * compiled 必须提供整个 union 的最终 blocks/comments/roots。rootPages opts into ONE same-target,
 * multi-page job with exact before/after ownership; it requires real page metadata. Framed unions
 * require frameMembership full snapshots; only membership changes of existing stationary frames are allowed.
 * verify reads the complete projected union and assignments before the shared ticket/event publication.
 * It is not the front-end MOVE coordinator; callers must reconcile all affected PageDocs themselves.
 * 一段不过就放回原样，别的照写。全部写完再清缓存、发一轮事件、记一张撤销票据。
 */
export const landSegments = (targetId: string, pageId: string, jobs: SegmentJob[], options: LandOptions = {}): LandResult => {
    // Explicit cross-page unions cannot be split into independent jobs (or applied twice).
    if (jobs.some(job => job.rootPages || job.frameMembership) && (jobs.length !== 1 || !jobs[0].topIds)) {
        return {segments: jobs.map(job => ({job, ok: false, roots: job.topIds ?? (job.topId ? [job.topId] : []),
            error: 'explicit multi-page union must be one job with topIds', structural: false, changed: false})), declared: false, stopped: 0};
    }
    const lease = acquireCodeProcedureLease(targetId, pageId, jobs);
    if (!lease.ok) return {segments: jobs.map(job => ({job, ok: false, roots: job.topIds ?? (job.topId ? [job.topId] : []),
        error: lease.error, structural: false, changed: false})), declared: false, stopped: 0};
    try {return landSegmentsWithLease(targetId, pageId, jobs, options);} finally {lease.release();}
};

const landSegmentsWithLease = (targetId: string, pageId: string, jobs: SegmentJob[], options: LandOptions): LandResult => {
    const vm = engine.vm as Any;
    const target = targetById(targetId);
    const result: LandResult = {segments: [], declared: false, stopped: 0};
    if (!target || !canApplyCode(targetId, pageId, false)) {
        const error = !target ? t('角色已不存在') : t('没有编辑积木的权限，代码只读');
        result.segments = jobs.map(job => ({job, ok: false, roots: [], error, structural: false, changed: false}));
        return result;
    }
    const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
    const all: BlockTable = target.blocks._blocks;
    const touched = new Set<string>();
    const arrived: string[] = [];
    const steps: Step[] = [];
    const stopRoots = new Set<string>();
    const createdEvents: Array<() => void> = [];
    let notes = false;
    let frames = false;
    let pagesChanged = false;
    for (const job of jobs) {
        const compiled = job.compiled;
        const roots = job.topIds ?? (job.topId ? [job.topId] : []);
        const fail = (error: string): void => {
            result.segments.push({job, ok: false, roots: roots.slice(), error, structural: false, changed: false});
        };
        const maps = job.rootPages;
        if (maps) {
            const problem = rootPageProblem(target, roots, compiled.roots ?? [], maps);
            if (problem) {fail(problem); continue;}
            if (![...new Set([...Object.values(maps.before), ...Object.values(maps.after)])].every(page =>
                canApplyCode(targetId, page))) {fail(t('没有编辑积木的权限，代码只读')); continue;}
        }
        if (!(roots.length ? roots.every(root => canApplyCode(targetId, maps?.before[root] ?? pageId, root)) : canApplyCode(targetId, pageId, false))) {
            fail(t('没有编辑积木的权限，代码只读'));
            continue;
        }
        if (!compiled.ok || !compiled.blocks) {
            fail(compiled.diagnostics[0]?.message ?? 'not compiled');
            continue;
        }
        if (job.topIds) {
            const page = pageState(target, pageId);
            if (new Set(roots).size !== roots.length || roots.some(root => !all[root]?.topLevel ||
                !target.blocks._scripts.includes(root) || (!maps && !page.roots.includes(root)))) {
                fail('atomic union roots must be distinct existing scripts on this page');
                continue;
            }
            if (!job.frameMembership && (!!maps || roots.length > 1 || compiled.roots.length > 1) &&
                [...roots, ...compiled.roots].some(root => frameOf(target, root))) {
                fail('atomic multi-root replacement of framed scripts is not supported');
                continue;
            }
        }
        const old = sliceOf(target, roots);
        const next: Slice = {blocks: compiled.blocks, comments: compiled.comments ?? {}, roots: compiled.roots.slice()};
        const membership = new Set<string>();
        let unionProblem: string | null = null;
        if (maps || job.frameMembership) for (const root of next.roots) {
            if (next.blocks[root]?.parent || next.blocks[root]?.shadow) unionProblem = 'atomic union roots must be independent non-shadow scripts';
            for (const id of Object.keys(segmentBlocks(next.blocks, root, next.comments).blocks)) {
                if (membership.has(id)) unionProblem = 'atomic union scripts must not share blocks across roots';
                membership.add(id);
            }
        }
        const frameProblem = job.frameMembership ? frameMembershipProblem(target, pageId, old, next, job.frameMembership, maps) : null;
        const problem = unionProblem ?? frameProblem ?? procedureProblem(vm, target, old, next) ?? declarationProblem(vm, target, stage, compiled) ??
            precheck(target, stage, old, next, compiled);
        if (problem) {
            fail(problem);
            continue;
        }
        if (maps) for (const page of new Set(Object.values(maps.after))) {
            placeRoots(target, page,
                {...old, roots: old.roots.filter(root => maps.before[root] === page)},
                {...next, roots: next.roots.filter(root => maps.after[root] === page)});
        }
        else placeRoots(target, pageId, old, next);
        const added = Object.keys(next.blocks).filter(id => !old.blocks[id]);
        const removed = Object.keys(old.blocks).filter(id => !next.blocks[id]);
        const changed = Object.keys(next.blocks).filter(id => old.blocks[id] && stable(old.blocks[id]) !== stable(next.blocks[id]));
        const noteChanged = Object.keys(old.comments).some(id => !next.comments[id]) ||
            (Object.values(next.comments) as Any[]).some(note => !sameComment(old.comments[note.id], note));
        const hasNew = compiled.createdVariables.length > 0 || Object.keys(compiled.createdBroadcasts).length > 0;
        const frameChanged = !!job.frameMembership && stable(job.frameMembership.before) !== stable(job.frameMembership.after);
        const ownershipChanged = !!maps && stable(maps.before) !== stable(maps.after);
        if (!added.length && !removed.length && !changed.length && !noteChanged && !hasNew && !ownershipChanged && !frameChanged) {
            result.segments.push({job, ok: true, roots: next.roots, structural: false, changed: false});
            continue;
        }
        const beforeScripts = job.topIds ? target.blocks._scripts.slice() : undefined;
        const beforeAssign = maps ? {...pagesOf(target)!.assign} : undefined;
        const before: Slice = {blocks: clone(old.blocks), comments: clone(old.comments), roots: old.roots.slice()};
        // 段外的积木：写完要还是这些对象
        const outside = new Map<string, VmBlock>();
        for (const [id, block] of Object.entries(all)) if (!old.blocks[id]) outside.set(id, block);
        const outsideComments = new Map(Object.entries(target.comments ?? {}).filter(([id]) => !old.comments[id]));
        const outsideScripts = target.blocks._scripts.filter((root: string) => !old.roots.includes(root));
        const outsideAssign = Object.entries(pagesOf(target)?.assign ?? {}).filter(([root]) => !old.roots.includes(root));
        // 原脚本在不在代码框里（换了顶层积木、删掉时，框的成员表跟着变）
        const framed = !!(old.roots[0] && frameOf(target, old.roots[0]));
        const madeVariables: Declaration[] = [];
        const declarationUndos: Undo[] = [];
        let undo: Undo | null = null;
        const rollback = (): void => {
            undo?.restore();
            declarationUndos.slice().reverse().forEach(item => item.restore());
        };
        try {
            for (const entry of compiled.createdVariables) {
                const owner = entry.scope === 'stage' ? stage : target;
                madeVariables.push(makeDeclaration(vm, owner, entry.id, entry.name, entry.type, entry.value, declarationUndos));
            }
            for (const [name, id] of Object.entries(compiled.createdBroadcasts)) {
                madeVariables.push(makeDeclaration(vm, stage, id, name, 'broadcast_msg', name, declarationUndos));
            }
            undo = swap(target, pageId, old, next, !!job.topIds, maps?.after, undefined, job.frameMembership?.after);
            let wrong = postcheck(target, next);
            if (!wrong && job.frameMembership && Object.entries(job.frameMembership.after).some(([id, frame]) =>
                stable(target.frames?._frames[id]) !== stable(frame) || !pageState(target, job.frameMembership!.pages[id]).frames[id])) {
                wrong = 'projected union frame membership is off';
            }
            if (!wrong && maps && next.roots.some(root => pagesOf(target)?.assign[root] !== maps.after[root] ||
                !pageState(target, maps.after[root]).roots.includes(root))) wrong = 'projected union page membership is off';
            if (!wrong) {
                for (const [id, block] of outside) {
                    if (all[id] !== block) {
                        wrong = `block ${id} outside this script was touched`;
                        break;
                    }
                }
            }
            if (!wrong && Object.keys(all).length !== outside.size + Object.keys(next.blocks).length) wrong = 'block count is off after writing';
            if (!wrong && job.topIds) {
                if ([...outsideComments].some(([id, note]) => target.comments[id] !== note)) wrong = 'outside comment was touched';
                else if (stable(target.blocks._scripts.filter((root: string) => !next.roots.includes(root))) !== stable(outsideScripts) ||
                    next.roots.some(root => target.blocks._scripts.filter((id: string) => id === root).length !== 1)) {
                    wrong = 'script membership is off after atomic union';
                } else if (outsideAssign.some(([root, page]) => pagesOf(target)?.assign[root] !== page)) {
                    wrong = 'outside page membership was touched';
                }
            }
            // Explicit union cache invalidation is itself pre-publication and rollback guarded.
            if (!wrong && (options.verify || maps || job.frameMembership)) target.blocks.resetCache();
            if (!wrong && options.verify) {
                // verify 要读 VM（重印这一段），缓存得是新的
                wrong = options.verify(job, next.roots);
            }
            if (wrong) {
                rollback();
                target.blocks.resetCache();
                fail(wrong);
                continue;
            }
        } catch (error) {
            rollback();
            target.blocks.resetCache();
            console.warn('[codemode] 写入这一段时出错，已放回原样', error);
            fail(String((error as Error)?.message ?? error));
            continue;
        }
        // Identity-preserving MOVE still changes the execution topology. Numeric / field
        // edits do not stop threads, but changed edges and parentage must invalidate stacks.
        const structural = added.length > 0 || removed.length > 0 || changed.some(id => {
            const previous = old.blocks[id], current = next.blocks[id];
            return previous && current && (previous.parent !== current.parent || previous.next !== current.next ||
                stable(previous.inputs ?? {}) !== stable(current.inputs ?? {}));
        });
        for (const id of [...added, ...removed, ...changed, ...old.roots, ...next.roots]) touched.add(id);
        arrived.push(...next.roots.filter(root => !old.roots.includes(root)));
        if (structural) for (const root of [...old.roots, ...next.roots]) stopRoots.add(root);
        notes ||= noteChanged;
        frames ||= frameChanged || (framed && old.roots[0] !== next.roots[0]);
        pagesChanged ||= ownershipChanged || old.roots.join() !== next.roots.join();
        if (added.length || removed.length || changed.length || noteChanged || madeVariables.length || ownershipChanged || frameChanged) {
            steps.push({before, after: {blocks: clone(next.blocks), comments: clone(next.comments), roots: next.roots.slice()},
                declarations: madeVariables, beforeScripts,
                afterScripts: job.topIds ? target.blocks._scripts.slice() : undefined,
                frameMembership: job.frameMembership ? clone(job.frameMembership) : undefined,
                rootPages: maps ? clone(maps) : undefined, beforeAssign,
                afterAssign: maps ? {...pagesOf(target)!.assign} : undefined});
        }
        for (const entry of madeVariables) {
            result.declared = true;
            createdEvents.push(() => emitDeclaration(vm, entry, 'add'));
        }
        result.segments.push({job, ok: true, roots: next.roots, structural, changed: true});
    }
    if (!result.segments.some(item => item.changed)) return result;
    // A sole explicit union already reset its cache inside the rollback boundary.
    if (!jobs[0]?.rootPages && !jobs[0]?.frameMembership) target.blocks.resetCache();
    result.stopped = stopRoots.size ? stopThreadsOf(target, stopRoots) : 0;
    createdEvents.forEach(emit => emit());
    if (!options.silent) recordTicket(targetId, pageId, steps);
    announce(target, touched, arrived, notes, frames, pagesChanged);
    // 协作里：让同步引擎现在就把这次改动收进文档（不在协作中是空操作）
    void flushCollab().catch(() => undefined);
    return result;
};

/** 只建声明（快速修复「新建变量」）：把一句 `const x = sprite.variable("x", 0);` 的编译结果落进 VM */
export const landDeclarations = (targetId: string, pageId: string, compiled: SegmentCompileResult): boolean => {
    const result = landSegments(targetId, pageId, [{topId: null, compiled}]);
    return result.declared;
};
