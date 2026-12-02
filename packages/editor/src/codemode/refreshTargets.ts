import type {BlockTable} from '@/dsl/blocks';

/** undefined roots means a conservative page scan, never an empty affected set. */
export interface RefreshHint {roots?: ReadonlySet<string>}
interface Location {root: string; page: string}
interface TargetGraph {blocks?: {_blocks?: BlockTable}; codeFiles?: {files?: Array<{id: string; order: number}>; assign?: Record<string, string>}; id: string}
interface Indexed {target: TargetGraph; locations: Map<string, Location>; opcodes: Map<string, string>}
export interface RoutedChange {pages: Map<string, Set<string>> | null; procedures: boolean}

const locationOf = (target: TargetGraph, id: string): Location | null => {
    const table = target.blocks?._blocks ?? {};
    const seen = new Set<string>();
    let block = table[id];
    while (block?.parent) {
        if (seen.has(block.id)) return null;
        seen.add(block.id);
        block = table[block.parent];
    }
    if (!block?.topLevel || block.shadow) return null;
    const first = target.codeFiles?.files?.slice().sort((a, b) => a.order - b.order)[0]?.id ?? `main-${target.id}`;
    return {root: block.id, page: target.codeFiles?.assign?.[block.id] ?? first};
};
const procedure = (opcode?: string): boolean => !!opcode?.startsWith('procedures_');

/** VM emits [kind, payload], NOT Blockly events. Keep the previous ownership of
 * deleted/detached children; changed records also name both parents of a MOVE. */
export class RefreshTargets {
    private readonly targets = new Map<string, Indexed>();
    clear(): void {this.targets.clear();}
    remember(target: TargetGraph): void {
        const locations = new Map<string, Location>();
        const opcodes = new Map<string, string>();
        const table = target.blocks?._blocks ?? {};
        const visited = new Set<string>();
        for (const block of Object.values(table)) {
            opcodes.set(block.id, block.opcode);
            if (visited.has(block.id)) continue;
            const path: string[] = [];
            let cursor: BlockTable[string] | undefined = block;
            while (cursor && !visited.has(cursor.id)) {
                visited.add(cursor.id); path.push(cursor.id);
                if (!cursor.parent) break;
                cursor = table[cursor.parent];
            }
            const location = cursor ? locations.get(cursor.id) ?? (!cursor.parent ? locationOf(target, cursor.id) : null) : null;
            if (location) for (const id of path) locations.set(id, location);
        }
        this.targets.set(target.id, {target, locations, opcodes});
    }
    route(target: TargetGraph, change: unknown): RoutedChange {
        const prior = this.targets.get(target.id);
        const fallback = (): RoutedChange => {this.remember(target); return {pages: null, procedures: true};};
        if (!prior || prior.target !== target || !Array.isArray(change)) return fallback();
        const [kind, payload] = change;
        let ids: string[];
        if (kind === 'update' && payload && typeof payload === 'object' && !Array.isArray(payload)) ids = Object.keys(payload);
        else if (kind === 'add' && Array.isArray(payload) && payload.every(block => typeof block?.id === 'string')) ids = payload.map(block => block.id);
        else if (kind === 'delete' && typeof payload === 'string') ids = [payload];
        else if (kind === 'deleteInput' && typeof payload?.id === 'string') ids = [payload.id];
        else if (kind === 'remote' && !payload?.comments && !payload?.frames && Array.isArray(payload?.changed) && Array.isArray(payload?.removed) &&
            [...payload.changed, ...payload.removed].every(id => typeof id === 'string')) ids = [...payload.changed, ...payload.removed];
        else return fallback();
        if (!ids.length) return fallback();
        // Index once: a remote update can name every block in a long chain.
        this.remember(target);
        const current = this.targets.get(target.id)!;
        const pages = new Map<string, Set<string>>();
        let procedures = false;
        for (const id of ids) {
            const before = prior.locations.get(id);
            const after = current.locations.get(id);
            if (!before && !after) return fallback();
            for (const location of [before, after]) {
                if (!location) continue;
                const roots = pages.get(location.page) ?? new Set<string>();
                roots.add(location.root); pages.set(location.page, roots);
            }
            procedures ||= procedure(prior.opcodes.get(id)) || procedure(target.blocks?._blocks?.[id]?.opcode);
        }
        return {pages, procedures};
    }
}

export const mergeRefreshHint = (before: RefreshHint | undefined, next: RefreshHint): RefreshHint =>
    !before ? next : (!before.roots || !next.roots ? {} : {roots: new Set([...before.roots, ...next.roots])});
