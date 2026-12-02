import type {BlockTable, CommentTable, FrameTable} from '@/dsl/blocks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** A fresh page graph and full procedure context from one local-table enumeration.
 * Keep vmProject.pageState semantics here, not the codeFiles UI selectors: stale
 * frame assignments and the first truthy member assignment are intentional. */
export const sourcePage = (target: Any, fileId: string, external: BlockTable): {
    blocks: BlockTable; comments: CommentTable; frames: FrameTable; roots: string[]; procedureBlocks: BlockTable
} => {
    const all: BlockTable = target.blocks._blocks;
    const stored = target.codeFiles?.files?.length ? target.codeFiles : null;
    const first = stored ? stored.files.slice().sort((a: Any, b: Any) => a.order - b.order)[0].id : `main-${target.id}`;
    const assign: Record<string, string> = stored ? stored.assign : {};
    const roots: string[] = [];
    const legacyRoots: string[] = [];
    const procedureBlocks: BlockTable = {...external};
    for (const key of Object.keys(all)) {
        const block = all[key];
        // Spread creates own data properties, including __proto__, rather than
        // invoking Object.prototype's setter. Local entries overwrite external.
        if (key === '__proto__') Object.defineProperty(procedureBlocks, key,
            {value: block, enumerable: true, configurable: true, writable: true});
        else procedureBlocks[key] = block;
        if (!block.topLevel || block.shadow) continue;
        if (stored) {
            if ((assign[block.id] ?? first) === fileId) roots.push(block.id);
        } else {
            assign[block.id] = first;
            legacyRoots.push(block.id);
        }
    }
    // Object spread also retains enumerable symbols; root selection does not.
    for (const key of Object.getOwnPropertySymbols(all)) {
        if (Object.prototype.propertyIsEnumerable.call(all, key)) Object.defineProperty(procedureBlocks, key,
            {value: (all as Any)[key], enumerable: true, configurable: true, writable: true});
    }
    if (!stored) for (const id of legacyRoots) if ((assign[id] ?? first) === fileId) roots.push(id);
    const blocks: BlockTable = {};
    const pending: Array<string | null> = [...roots];
    while (pending.length) {
        const id = pending.pop();
        if (!id || !all[id] || blocks[id]) continue;
        const block = all[id];
        blocks[id] = block;
        pending.push(block.next ?? null);
        for (const input of Object.values(block.inputs ?? {})) pending.push(input.block, input.shadow);
    }
    const comments = Object.fromEntries(Object.entries(target.comments ?? {}).filter(([, note]) =>
        (note as Any).blockId ? !!blocks[(note as Any).blockId] : (assign[(note as Any).id] ?? first) === fileId
    )) as CommentTable;
    const frames = Object.fromEntries(Object.entries(target.frames?._frames ?? {}).filter(([id, frame]) =>
        (assign[id] ?? (frame as Any).blocks?.map((root: string) => assign[root]).find(Boolean) ?? first) === fileId
    )) as FrameTable;
    return {blocks, comments, frames, roots, procedureBlocks};
};
