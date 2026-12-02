import {targetById} from '@/vm/engine';
import {fileOfBlock, getFile} from '@/files/codeFiles';

/** Page assignments belong to top-level scripts, not their nested/next blocks. */
export const resolveBlockPage = (targetId: string, blockId: string): string | null => {
    const container = targetById(targetId)?.blocks;
    if (!container) return null;
    const visited = new Set<string>();
    let id = blockId;
    for (;;) {
        if (visited.has(id)) return null;
        visited.add(id);
        const block = container.getBlock?.(id) ?? container._blocks?.[id];
        if (!block) return null;
        if (block.parent) {
            id = block.parent;
            continue;
        }
        const page = fileOfBlock(targetId, id);
        return getFile(targetId, page) ? page : null;
    }
};
