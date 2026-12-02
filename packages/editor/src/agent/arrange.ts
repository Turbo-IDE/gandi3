/**
 * `arrange` 工具：把一页 / 一个角色 / 整个作品的积木脚本一次性重排。
 *
 * 排法在 `dsl/layout`（和编辑器的「整理积木」、AI 写脚本时的自动排位是同一套）；这里只管
 * 找页面、取表、落地：
 *
 *  - 直接写 VM 里的 x/y（积木、注释、框架），不经过 DSL 文本，所以 id、变量、附件都不会动；
 *  - 这个角色此刻正开在编辑器里的话，同时把画出来的积木挪过去，并往工作区撤销栈里塞一条事件
 *    —— 整次排布 Ctrl+Z 一步还原（`blocks/arrangeApply.commitArrange`）；
 *  - 记住最近一次排布，`undo: true` 可以从命令行还原（没开编辑器时用得上）。
 */

import {targetById} from '@/vm/engine';
import {planArrange, invertPlan, type ArrangePlan} from '@/dsl/layout';
import {commitArrange, liveWorkspaceFor, schemaLabelOf} from '@/blocks/arrangeApply';
import {pageState} from './vmProject';
import {FileError} from './virtualFiles';
import {engine} from '@/vm/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface ArrangeArgs {
    ref?: string;
    /** all：整页重排（默认）；lost：只动坐标叠在一起（≥3 串同坐标）的脚本。 */
    mode?: 'all' | 'lost';
    dryRun?: boolean;
    undo?: boolean;
}

interface FileInfo {id: string; path: string; kind: string}

/** 调用方给的权限闸：返回不为 null 就是这页不能动的原因（协作中缺 edit.blocks 等）。 */
export interface ArrangeOptions {
    allow?: (page: FileInfo) => string | null;
}

const MIN_PILE = 3;

let last: Array<{targetId: string; plan: ArrangePlan}> | null = null;

const blockly = (): Any => (window as Any).Blockly;

/** 把 ref 解析成要排的积木页：页（id 或路径）、角色（sprite.json 或目录）、不给就是全部。 */
const pagesFor = (list: FileInfo[], ref: string | undefined): FileInfo[] => {
    const pages = list.filter(file => file.kind === 'blocks');
    if (!ref) {
        return pages;
    }
    const exact = pages.find(file => file.id === ref || file.path === ref);
    if (exact) {
        return [exact];
    }
    const trimmed = ref.replace(/\/+$/, '');
    const sprite = list.find(file => file.kind === 'sprite' &&
        (file.id === ref || file.path === ref || file.path.replace(/\/sprite\.json$/, '') === trimmed));
    const prefix = sprite ? sprite.path.replace(/sprite\.json$/, '') : `${trimmed}/`;
    const found = pages.filter(file => file.path.startsWith(prefix));
    if (!found.length) {
        throw new FileError('E_NOT_FOUND', `No block pages found for ${ref}; use a page path, a sprite path or omit ref`);
    }
    return found;
};

const summary = (plan: ArrangePlan): {moves: number} => ({moves: plan.blocks.length});

const mergePlans = (plans: ArrangePlan[]): ArrangePlan => ({
    blocks: plans.flatMap(plan => plan.blocks),
    comments: plans.flatMap(plan => plan.comments),
    frames: plans.flatMap(plan => plan.frames),
    moved: plans.reduce((sum, plan) => sum + plan.moved, 0),
    groups: plans.reduce((sum, plan) => sum + plan.groups, 0),
    loose: plans.reduce((sum, plan) => sum + plan.loose, 0),
    groupRoots: plans.flatMap(plan => plan.groupRoots),
    bounds: null
});

/**
 * 撤销前的闸：只还原「现在还在排布后位置」的块。排布之后用户手动挪过的，还原会把他的改动一起抹掉，跳过并报告。
 * @param targetId 角色。
 * @param plan 反向计划（from 是排布后的位置）。
 * @param skipped 收集被跳过的项。
 * @returns 过滤后的计划。
 */
const onlyUntouched = (targetId: string, plan: ArrangePlan, skipped: Array<Record<string, unknown>>): ArrangePlan => {
    const target = targetById(targetId) as Any;
    const same = (now: Any, from: {x: number; y: number}): boolean =>
        !!now && Math.round(Number(now.x)) === Math.round(from.x) && Math.round(Number(now.y)) === Math.round(from.y);
    const keep = <T extends {id: string; from: {x: number; y: number}}>(
        moves: T[], kind: string, lookup: (id: string) => Any
    ): T[] => moves.filter(move => {
        const now = lookup(move.id);
        // 找不到（被删了）的也跳过：没东西可还原
        if (same(now, move.from)) {
            return true;
        }
        skipped.push({kind, id: move.id, ...(now ? {now: {x: Number(now.x), y: Number(now.y)}, expected: move.from} : {gone: true})});
        return false;
    });
    return {...plan,
        blocks: keep(plan.blocks, 'script', id => target?.blocks?._blocks?.[id]),
        comments: keep(plan.comments as Array<{id: string; from: {x: number; y: number}}>, 'note',
            id => target?.comments?.[id]) as ArrangePlan['comments'],
        frames: keep(plan.frames, 'frame', id => target?.frames?._frames?.[id])};
};

const commit = (targetId: string, plan: ArrangePlan): void => {
    const target = targetById(targetId);
    const ws = liveWorkspaceFor(blockly(), targetId, plan.blocks[0]?.id);
    commitArrange(blockly(), ws, targetId, plan);
    if (!ws && target && engine.vm.editingTarget === target) {
        // 工作区没认出这批积木（比如开的是别的页）：让编辑器按 VM 重新装一遍
        engine.vm.emitWorkspaceUpdate?.();
    }
};

/**
 * 重排。
 * @param list 当前工程的虚拟文件清单。
 * @param args 参数。
 * @param options 权限闸。
 * @returns 排了多少串、分了几组、每页的情况；dryRun 时只给计划。
 */
export const arrangeProject = (
    list: FileInfo[],
    args: ArrangeArgs,
    options: ArrangeOptions = {}
): Record<string, unknown> => {
    if (args.undo) {
        if (!last) {
            throw new FileError('E_ARRANGE', 'Nothing to undo: no arrange has been run in this editor session');
        }
        const entries = last;
        last = null;
        const skippedMoved: Array<Record<string, unknown>> = [];
        let scripts = 0;
        for (const entry of entries) {
            const inverse = onlyUntouched(entry.targetId, invertPlan(entry.plan), skippedMoved);
            scripts += inverse.blocks.length;
            if (inverse.blocks.length || inverse.comments.length || inverse.frames.length) {
                commit(entry.targetId, inverse);
            }
        }
        return {undone: true, scripts, ...(skippedMoved.length ? {skippedMoved} : {})};
    }
    const mode = args.mode ?? 'all';
    const pages = pagesFor(list, args.ref);
    const perTarget = new Map<string, ArrangePlan[]>();
    const report: Array<Record<string, unknown>> = [];
    const skipped: Array<{page: string; reason: string}> = [];
    const labelOf = schemaLabelOf();
    for (const page of pages) {
        const reason = options.allow?.(page);
        if (reason) {
            skipped.push({page: page.path, reason});
            continue;
        }
        const rest = page.id.slice('blocks:'.length);
        // 角色 id 是随机串，自己可能带冒号：取第一个切出真角色的冒号，不能只切第一个
        let split = rest.indexOf(':');
        for (let at = split; at >= 0; at = rest.indexOf(':', at + 1)) {
            if (targetById(rest.slice(0, at))) {
                split = at;
                break;
            }
        }
        const targetId = rest.slice(0, split);
        const fileId = rest.slice(split + 1);
        const target = targetById(targetId);
        if (!target) {
            continue;
        }
        const state = pageState(target, fileId);
        let unplaced: Set<string> | undefined;
        if (mode === 'lost') {
            const piles = new Map<string, string[]>();
            for (const id of state.roots) {
                const block = state.blocks[id];
                const key = `${block.x ?? 0},${block.y ?? 0}`;
                (piles.get(key) ?? piles.set(key, []).get(key) as string[]).push(id);
            }
            unplaced = new Set([...piles.values()].filter(group => group.length >= MIN_PILE).flat());
        }
        const plan = planArrange(state.blocks, state.comments, state.frames, {
            mode: mode === 'all' ? 'all' : 'new', roots: state.roots, unplaced, labelOf
        });
        (perTarget.get(targetId) ?? perTarget.set(targetId, []).get(targetId) as ArrangePlan[]).push(plan);
        report.push({path: page.path, scripts: state.roots.length, moved: plan.moved, groups: plan.groups,
            loose: plan.loose, ...(plan.bounds ? {bounds: {width: Math.round(plan.bounds.w),
                height: Math.round(plan.bounds.h)}} : {}),
        ...(args.dryRun ? {moves: plan.blocks.slice(0, 50).map(move => ({id: move.id, from: move.from, to: move.to})),
            movesTruncated: plan.blocks.length > 50} : {})});
    }
    const moved = report.reduce((sum, item) => sum + Number(item.moved), 0);
    const groups = report.reduce((sum, item) => sum + Number(item.groups), 0);
    if (!args.dryRun) {
        const entries: Array<{targetId: string; plan: ArrangePlan}> = [];
        for (const [targetId, plans] of perTarget) {
            const plan = mergePlans(plans);
            if (plan.blocks.length || plan.comments.length) {
                commit(targetId, plan);
                entries.push({targetId, plan});
            }
        }
        last = entries.length ? entries : last;
    }
    return {dryRun: !!args.dryRun, mode, pages: report, ...(skipped.length ? {skipped} : {}), scripts: moved, groups, ...summary(mergePlans([...perTarget.values()].flat())),
        undo: args.dryRun ? undefined : 'Ctrl+Z in the editor (one step), or gandi call arrange --json \'{"undo":true}\''};
};
