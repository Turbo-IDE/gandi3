/**
 * 代码模式从 VM 里取一页积木：`dsl/vmPage.ts` 的 `pageSourceOf` 加一层 schema 缓存，和代码模式自己的打印选项。
 *
 * schema 每次现取要把积木库的定义全走一遍；代码视图开着时每次积木改动都要重新取这一页，所以缓存到「积木定义可能变了」为止
 * （装卸扩展、扩展改了积木信息、换语言）。
 */
import {onSettingsChanged} from '@/settings';
import {engine, targetById} from '@/vm/engine';
import type {Schema} from '@/dsl/compiler';
import {DEFAULT_FOLD_LIMITS} from '@/agent/foldedLists';
import type {PrintOptions} from '@/dsl/printer';
import {runtimeSchema} from '@/dsl/runtimeSchema';
import type {CheckSource} from '@/dsl/selfcheck';
import {CODE_MODE_PRINT} from '@/dsl/segments';
import {originalTargets} from '@/dsl/vmPage';
import {sceneMenusOf} from '@/agent/vmProject';
import {sourcePage} from './sourcePage';
import {procedureContext} from '@/dsl/procedureContext';
import type {VariableBinding} from '@/dsl/compiler';
import type {BlockTable} from '@/dsl/blocks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let cached: Schema | null = null;
let watching = false;
let contexts = new WeakMap<object, {stage: Any; signature: string; compile: NonNullable<CheckSource['compile']>}>();
let procedures = new WeakMap<object, BlockTable>();
/** Unknown project/schema events invalidate all metadata. Procedure events may
 * affect global callers on other targets, so that cache is always cross-target. */
export const invalidateSourceContext = (kind: 'all' | 'procedures' = 'all', _targetId?: string): void => {
    procedures = new WeakMap();
    if (kind === 'all') contexts = new WeakMap();
};
const bindings = (owner: Any): Record<string, VariableBinding> => {
    const result: Record<string, VariableBinding> = {};
    for (const [id, variable] of Object.entries(owner?.variables ?? {}) as Array<[string, Any]>) {
        if (variable.type !== '' && variable.type !== 'list') continue;
        const item = {id, type: variable.type === 'list' ? 'list' : 'variable'} as const;
        const prior = result[variable.name];
        result[variable.name] = prior ? [...(Array.isArray(prior) ? prior : [prior as typeof item]), item] : item;
    }
    return result;
};
const declared = (owner: Any): NonNullable<CheckSource['context']>['stage'] =>
    Object.entries(owner?.variables ?? {}).map(([id, variable]) => ({id, name: (variable as Any).name,
        type: (variable as Any).type, value: (variable as Any).value}));

const SCHEMA_EVENTS = ['EXTENSION_ADDED', 'BLOCKSINFO_UPDATE', 'EXTENSION_FIELD_ADDED', 'EXTENSION_DATA_LOADING', 'PROJECT_LOADED',
    'workspaceUpdate'];

const schemaNow = (): Schema => {
    if (!watching) {
        watching = true;
        const drop = (): void => {
            cached = null;
            invalidateSourceContext();
        };
        const vm = engine.vm as Any;
        for (const name of SCHEMA_EVENTS) {
            vm.on?.(name, drop);
            vm.runtime?.on?.(name, drop);
        }
        for (const name of ['PROJECT_CHANGED', 'SCENES_UPDATE', 'TARGET_VARIABLES_CHANGED']) vm.on?.(name, () => invalidateSourceContext());
        vm.on?.('TARGET_BLOCKS_CHANGED', () => invalidateSourceContext('procedures'));
        let locale = '';
        onSettingsChanged(settings => {
            if (settings.locale !== locale) {
                locale = settings.locale;
                drop();
            }
        });
    }
    // 积木库还没加载时 runtimeSchema 给的是随包的核心 schema（没有扩展）：这种不缓存，等它加载完
    if (!cached) {
        const schema = runtimeSchema();
        if (!(window as Any).Blockly?.Blocks) {
            return schema;
        }
        cached = schema;
    }
    return cached;
};

/** 角色的一页和它的上下文；角色没了是 null。页不在这个角色上时 pageSourceOf 给的是一张空表。 */
export const sourceOf = (targetId: string, pageId: string): CheckSource | null => {
    const target = targetById(targetId);
    if (!target) {
        return null;
    }
    const schema = schemaNow();
    const vm = engine.vm as Any;
    const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
    const signature = declarationSignature(targetId);
    let context = contexts.get(target);
    if (!context || context.stage !== stage || context.signature !== signature) {
        context = {stage, signature, compile: {
            variables: {self: target === stage ? {} : bindings(target), stage: bindings(stage)},
            broadcasts: Object.fromEntries(Object.entries(stage?.variables ?? {}).filter(([, variable]) =>
                (variable as Any).type === 'broadcast_msg').map(([id, variable]) => [(variable as Any).name, id]))}};
        contexts.set(target, context);
    }
    let external = procedures.get(target);
    if (!external) {
        external = procedureContext({blocks: {_blocks: {}}}, originalTargets(vm).filter(owner => owner !== target));
        procedures.set(target, external);
    }
    // Local block table is ALWAYS current: add/delete/reparent must not be hidden
    // behind a declaration/schema signature. Variable values are also read live.
    const state = sourcePage(target, pageId, external);
    return {blocks: state.blocks, comments: state.comments, frames: state.frames, schema,
        context: {stage: declared(stage), sprite: target === stage ? [] : declared(target)},
        compile: {...context.compile, sceneMenus: sceneMenusOf(vm),
            procedureBlocks: state.procedureBlocks}};
};

/**
 * 代码视图里的打印选项：不显示位置，大列表的初始值折起来；别的页上的自制积木定义带上（布尔槽里的调用要看定义的返回类型）。
 */
export const viewPrintOptions = (source: CheckSource): PrintOptions => ({
    ...CODE_MODE_PRINT,
    foldLists: DEFAULT_FOLD_LIMITS,
    sceneMenus: source.compile?.sceneMenus,
    procedures: source.compile?.procedureBlocks
});

/** 自检用的打印选项：和视图一样，但列表不折（折起来的声明编不回原来的初始值，自检只看脚本，声明要是完整的） */
export const checkPrintOptions = (source: CheckSource): PrintOptions => ({
    ...CODE_MODE_PRINT,
    sceneMenus: source.compile?.sceneMenus,
    procedures: source.compile?.procedureBlocks
});

/**
 * 声明区会不会变的签名：这个角色和它的舞台上有哪些变量 / 列表 / 广播（id、名字、类型）。
 * 不看值：值在作品运行时一直变，那不算「积木改了」。直接读角色的变量表，不取整页积木 —— 作品运行时每一轮帧级合并要问一次。
 */
export const declarationSignature = (targetId: string): string => {
    const target = targetById(targetId);
    if (!target) {
        return '';
    }
    const runtime = engine.vm.runtime as Any;
    const stage = runtime.getStageForTarget?.(target) ?? runtime.getTargetForStage();
    const parts: string[] = [];
    for (const owner of target === stage ? [stage] : [stage, target]) {
        for (const [id, item] of Object.entries(owner?.variables ?? {})) {
            parts.push(`${id}\u0001${(item as Any).name}\u0001${(item as Any).type ?? ''}`);
        }
        parts.push('\u0003');
    }
    return parts.join('\u0002');
};
