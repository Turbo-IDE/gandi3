/**
 * 整个作品里每个变量 / 列表被几块积木写、几块积木读：表格的「引用」一列和「未使用」筛选用。
 *
 * refs.ts 的 `scanRefs` 一次只查一个 id（检查器里要逐块列出来）；表格要的是几百个 id 的计数，
 * 逐个查就是几百遍全作品，所以这里一遍扫完建一张表。和 scanRefs 一样扫所有场景的原始角色
 * （休眠场景里的引用也算），作品一改作废，下次要时再扫。两万块积木一遍几毫秒。
 */
import {engine} from '@/vm/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface RefCount {
    reads: number;
    writes: number;
}

const WRITES = new Set([
    'data_setvariableto', 'data_changevariableby', 'data_addtolist', 'data_deleteoflist',
    'data_deletealloflist', 'data_insertatlist', 'data_replaceitemoflist'
]);
const SHOW_HIDE = new Set(['data_showvariable', 'data_hidevariable', 'data_showlist', 'data_hidelist']);

let generation = 1;
let builtFor = 0;
let table = new Map<string, RefCount>();
let watching = false;

const bump = (): void => {
    generation++;
};

const watch = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    const vm = engine.vm as Any;
    vm?.runtime?.on?.('PROJECT_CHANGED', bump);
    vm?.runtime?.on?.('PROJECT_LOADED', bump);
    vm?.on?.('workspaceUpdate', bump);
    vm?.on?.('SCENES_UPDATE', bump);
};

const build = (): void => {
    const rt = (engine.vm as Any)?.runtime;
    const scenes = rt?.scenes;
    const targets: Any[] = scenes?.allOriginalTargets ? scenes.allOriginalTargets() : (rt?.targets ?? []);
    const next = new Map<string, RefCount>();
    for (const target of targets) {
        const blocks = target?.blocks?._blocks;
        if (!blocks) {
            continue;
        }
        for (const id in blocks) {
            const block = blocks[id];
            const op = block?.opcode;
            if (typeof op !== 'string' || !op.startsWith('data_') || SHOW_HIDE.has(op)) {
                continue;
            }
            const f = block.fields?.VARIABLE ?? block.fields?.LIST;
            if (!f?.id) {
                continue;
            }
            let c = next.get(f.id);
            if (!c) {
                c = {reads: 0, writes: 0};
                next.set(f.id, c);
            }
            if (WRITES.has(op)) {
                c.writes++;
            } else {
                c.reads++;
            }
        }
    }
    table = next;
    builtFor = generation;
};

const NONE: RefCount = {reads: 0, writes: 0};

export const refCountOf = (varId: string): RefCount => {
    watch();
    if (builtFor !== generation) {
        build();
    }
    return table.get(varId) ?? NONE;
};

/** 表格按它判断要不要重读计数。 */
export const refGeneration = (): number => generation;
