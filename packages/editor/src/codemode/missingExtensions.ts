import type {CheckSource} from '@/dsl/selfcheck';
import {CORE_CATEGORIES, extensionIdsInSchema, extensionOfOpcode} from '@/dsl/extensionIds';
import {dslExtensionNeeds} from '@/dsl/extensionNeeds';

export interface MissingExtension {id: string; opcodes: string[]}
export interface MissingRegistryEntry {id: string; name: string; hidden?: boolean; promptForUrl?: boolean}
export interface MissingExtensionMatch extends MissingExtension {name: string; installSource: string | null; installed: boolean}

/** Read the VM page, not its possibly failed/placeholder printer output. No guessing core blocks. */
export const missingPageExtensions = (source: CheckSource, registryIds: Iterable<string>): MissingExtension[] => {
    const ids = new Set([...registryIds, ...extensionIdsInSchema(source.schema)]);
    const missing = new Map<string, Set<string>>();
    for (const block of Object.values(source.blocks)) {
        const opcode = block.opcode;
        if (source.schema?.[opcode]) continue;
        const id = extensionOfOpcode(opcode, ids);
        if (!id || CORE_CATEGORIES.has(id) && !ids.has(id)) continue;
        const opcodes = missing.get(id) ?? new Set<string>();
        opcodes.add(opcode);
        missing.set(id, opcodes);
    }
    return [...missing].map(([id, opcodes]) => ({id, opcodes: [...opcodes].sort()})).sort((a, b) => a.id.localeCompare(b.id));
};

/** Only emit identifier calls, then prove the shared safe DSL parser sees exactly the requested ID.
 * Never feed printer text, registry names, URLs or block fields into the installer. */
export const extensionInstallSource = (item: MissingExtension): string | null => {
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(item.id) || item.id.length > 160) return null;
    const opcode = item.opcodes.find(value => value.startsWith(`${item.id}_`) &&
        /^[A-Za-z_$][\w$]*$/.test(value.slice(item.id.length + 1)) && value.length <= 320);
    if (!opcode) return null;
    const source = `${item.id}.${opcode.slice(item.id.length + 1)}();`;
    try {
        const needs = dslExtensionNeeds(source, {}, [item.id]);
        return !needs.sugar.length && needs.missing.size === 1 && needs.missing.get(item.id)?.includes(opcode) ? source : null;
    } catch { return null; }
};

export const matchMissingExtensions = (missing: MissingExtension[], entries: readonly MissingRegistryEntry[],
    loaded: ReadonlySet<string>): MissingExtensionMatch[] => missing.map(item => {
    const entry = entries.find(value => value.id === item.id && !value.hidden && !value.promptForUrl);
    return {...item, name: (entry?.name || item.id).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80),
        installed: loaded.has(item.id), installSource: entry && !loaded.has(item.id) ? extensionInstallSource(item) : null};
});

/** Bounded banner: details never overflow a narrow code panel. */
export const missingExtensionLabel = (items: readonly MissingExtensionMatch[]): string =>
    items.slice(0, 3).map(item => item.name).join('、') + (items.length > 3 ? '…' : '');

export const safeMissingInstallSource = (items: readonly MissingExtensionMatch[]): string | null =>
    items.length > 0 && items.length <= 16 && items.every(item => item.installSource) ?
        items.map(item => item.installSource).join('\n') : null;

export const missingExtensionSignature = (items: readonly MissingExtension[]): string =>
    JSON.stringify(items.map(item => [item.id, item.opcodes]));
