import type {BlockTable} from './blocks';

interface TargetBlocks {blocks?: {_blocks?: BlockTable}}

/**
 * Only global prototypes from other targets are visible to this target's DSL.
 *
 * Calls in other targets that no local definition of theirs explains must be calls of a global procedure (even one
 * whose definition here was just deleted), so they come along too: rebuilding a global definition has to keep their
 * argument ids (the compiler adopts them, or warns W_STALE_CALL_IDS when they disagree).
 */
export const procedureContext = (target: TargetBlocks, targets: TargetBlocks[] = []): BlockTable => {
    const result: BlockTable = {};
    const calls: Array<{block: BlockTable[string]; locals: Set<string>}> = [];
    for (const owner of targets) {
        if (owner === target) continue;
        // 这个角色自己有同名的局部过程时，它的调用调的是局部的那个，不算
        const locals = new Set<string>();
        for (const block of Object.values(owner.blocks?._blocks ?? {})) {
            if (block.opcode === 'procedures_prototype') {
                if (block.mutation?.isglobal === 'true' || block.mutation?.isglobal === true) {
                    result[block.id] = block;
                } else locals.add(String(block.mutation?.proccode));
            } else if (block.opcode === 'procedures_call' || block.opcode === 'procedures_call_with_return') {
                calls.push({block, locals});
            }
        }
    }
    for (const {block, locals} of calls) {
        const code = String(block.mutation?.proccode);
        if (!locals.has(code)) result[block.id] = block;
    }
    return {...result, ...target.blocks?._blocks};
};
