import type {CheckSource} from '@/dsl/selfcheck';

/** Exact (not hashed) acquisition signature. No state survives this synchronous
 * call: VM records can be mutated in place while the print worker is awaited.
 *
 * Local procedure records alias the page graph. Encode only same-ID identities
 * as references, so their complete content is serialized in blocks once. Other
 * pages, external definitions and copied records remain complete original values.
 * Every entry is tagged, including originals: a real block shaped like a
 * reference cannot collide with the encoding. The envelope is outside the source
 * graph, and the original-value table retains ordinary JSON object semantics.
 */
export const printSourceSignature = (source: CheckSource): string => {
    const procedures = source.compile?.procedureBlocks;
    const values: Record<string, unknown> = Object.create(null);
    // 0 resolves to blocks[id]; 1 resolves to the original values[id].
    const tags: Record<string, 0 | 1> = Object.create(null);
    if (procedures) {
        for (const [id, value] of Object.entries(procedures)) {
            // Omitted object properties remain omitted, just like JSON.stringify.
            if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
            if (Object.prototype.hasOwnProperty.call(source.blocks, id) && value === source.blocks[id]) {
                tags[id] = 0;
            } else {
                tags[id] = 1;
                values[id] = value;
            }
        }
    }
    return JSON.stringify({source: {...source,
        ...(procedures ? {compile: {...source.compile, procedureBlocks: {tags, values}}} : {}),
        // Keep the acquisition guard's existing omission exactly: only stage and
        // sprite metadata survive, and only each declaration's value is removed.
        context: {
            stage: source.context?.stage?.map(({value: _initial, ...variable}) => variable),
            sprite: source.context?.sprite?.map(({value: _initial, ...variable}) => variable)
        }
    }});
};
