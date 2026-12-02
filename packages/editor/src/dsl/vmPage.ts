/**
 * 从 VM 里取一页积木，连同打印、编译、自检它要的上下文（schema、变量、广播、别处的自制积木定义、场景表）。
 *
 * segments.ts / selfcheck.ts 是纯函数，输入要有人从 VM 里凑齐；AI 读写页面（agent/vmProject.ts）和代码模式用的必须是
 * 同一份上下文，不然「自检通过」和「真写进去」对的不是同一种情况。凑的办法照 vmProject.ts 的积木页读写。
 */
import {pageState, sceneMenusOf} from '@/agent/vmProject';
import type {BlockTable} from './blocks';
import type {Schema, VariableBinding} from './compiler';
import type {PrintVariable} from './printer';
import {procedureContext} from './procedureContext';
import {runtimeSchema} from './runtimeSchema';
import type {CheckSource} from './selfcheck';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const declared = (owner: Any): PrintVariable[] => Object.entries(owner?.variables ?? {}).map(([id, variable]) => ({
    id, name: (variable as Any).name, type: (variable as Any).type, value: (variable as Any).value}));

const bindings = (owner: Any): Record<string, VariableBinding> => {
    const result: Record<string, VariableBinding> = {};
    for (const [id, item] of Object.entries(owner?.variables ?? {})) {
        if ((item as Any).type !== '' && (item as Any).type !== 'list') continue;
        const name = String((item as Any).name);
        const entry = {id, type: (item as Any).type === 'list' ? 'list' : 'variable'} as const;
        const prior = result[name];
        result[name] = prior ? [...(Array.isArray(prior) ? prior : [prior as typeof entry]), entry] : entry;
    }
    return result;
};

/** 作品里所有的原始角色（含休眠场景的） */
export const originalTargets = (vm: Any): Any[] => vm.runtime.scenes?.allOriginalTargets?.() ??
    vm.runtime.targets.filter((target: Any) => target.isOriginal);

/** 一个角色的积木页 id（没有分页的老作品只有一页） */
export const pageIdsOf = (target: Any): string[] => target.codeFiles?.files?.length ?
    target.codeFiles.files.map((file: Any) => file.id as string) : [`main-${target.id}`];

/**
 * 角色的一页，和它的全部上下文。schema 不传就现取（runtimeSchema 每次重建，一次查很多页时先取好传进来）。
 * 变量、广播按这个角色所在场景的舞台解析。
 */
export const pageSourceOf = (vm: Any, target: Any, pageId: string = pageIdsOf(target)[0], schema: Schema = runtimeSchema()): CheckSource => {
    const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
    const state = pageState(target, pageId);
    const procedureBlocks: BlockTable = procedureContext(target, originalTargets(vm));
    return {blocks: state.blocks, comments: state.comments, frames: state.frames, schema,
        context: {stage: declared(stage), sprite: target === stage ? [] : declared(target)},
        compile: {procedureBlocks, sceneMenus: sceneMenusOf(vm),
            variables: {self: target === stage ? {} : bindings(target), stage: bindings(stage)},
            broadcasts: Object.fromEntries(Object.entries(stage?.variables ?? {}).filter(([, item]) =>
                (item as Any).type === 'broadcast_msg').map(([id, item]) => [(item as Any).name as string, id]))}};
};
