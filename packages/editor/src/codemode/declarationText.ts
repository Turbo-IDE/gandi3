import {parse} from 'acorn';
import type {PrintVariable} from '@/dsl/printer';
import type {PrintedPage} from '@/dsl/segments';
import type {CheckSource} from '@/dsl/selfcheck';

/** A stale print must never silently bind an alias to a different/new entity. */
export class DeclarationTextError extends Error {
    readonly code = 'E_DECLARATION_CONTEXT';
    constructor(message: string) {
        super(message);
        this.name = 'DeclarationTextError';
    }
}

// Keep exactly the printer's scalar encoding, including its -0 and null defaults.
const scalar = (value: unknown): string => Object.is(value, -0) ? '-0' : JSON.stringify(value) ?? 'null';
const validIdentifier = (name: string): boolean => {
    if (name === '_' || !/^[$_\p{ID_Start}][$_\p{ID_Continue}0-9]*$/u.test(name)) return false;
    try { parse(`const ${name} = 0`, {ecmaVersion: 2020}); return true; }
    catch { return false; }
};

/**
 * Full ORIGINAL declarations for compilation, not the folded view text.
 * Only identities already established by the actual page print are included.
 * Preserve its ordering/aliases; never allocate names or guess an unused entity.
 * Call with a fresh source at the compile boundary: declaration signatures omit
 * live values and cannot be used to cache this text. Lists are serialized once,
 * only when a referenced list actually needs its compiler declaration.
 */
export const declarationText = (source: CheckSource, printed: PrintedPage | null): string => {
    if (!printed) return '';
    const referenced = new Map<string, string>();
    for (const declaration of printed.declarations) {
        if (!Object.prototype.hasOwnProperty.call(printed.identifiers, declaration.id) ||
            printed.identifiers[declaration.id] !== declaration.identifier) {
            throw new DeclarationTextError(`Inconsistent printed declaration: ${JSON.stringify(declaration.id)}`);
        }
        referenced.set(declaration.id, declaration.identifier);
    }
    // Incremental segment printing can register additional aliases before the
    // page's declaration rows have been refreshed. Include those actual IDs too.
    for (const [id, identifier] of Object.entries(printed.identifiers)) referenced.set(id, identifier);
    if (!referenced.size) return '';

    const known = new Map<string, {variable: PrintVariable; scope: 'stage' | 'sprite'}>();
    for (const scope of ['stage', 'sprite'] as const) {
        for (const variable of source.context?.[scope] ?? []) {
            if (!referenced.has(variable.id)) continue;
            if (known.has(variable.id)) {
                throw new DeclarationTextError(`Ambiguous declaration entity: ${JSON.stringify(variable.id)}`);
            }
            known.set(variable.id, {variable, scope});
        }
    }
    const names = new Set<string>();
    const entities = new Set<string>();
    return [...referenced].map(([id, identifier]) => {
        if (typeof identifier !== 'string' || !validIdentifier(identifier) || names.has(identifier)) {
            throw new DeclarationTextError(`Invalid or duplicate declaration alias: ${JSON.stringify(identifier)}`);
        }
        names.add(identifier);
        const entity = known.get(id);
        if (!entity) throw new DeclarationTextError(`Missing declaration entity: ${JSON.stringify(id)}`);
        const {variable, scope} = entity;
        if (typeof variable.name !== 'string' || !['', 'list', 'broadcast_msg'].includes(variable.type)) {
            throw new DeclarationTextError(`Invalid declaration entity: ${JSON.stringify(id)}`);
        }
        const key = JSON.stringify([variable.type === 'broadcast_msg' ? 'stage' : scope, variable.type, variable.name]);
        if (entities.has(key)) throw new DeclarationTextError(`Ambiguous declaration name: ${JSON.stringify(variable.name)}`);
        entities.add(key);
        const kind = variable.type === 'broadcast_msg' ? 'broadcast' : `${scope}.${variable.type === 'list' ? 'list' : 'variable'}`;
        const initial = variable.type === 'broadcast_msg' ? '' : `, ${scalar(variable.value ?? (variable.type === 'list' ? [] : 0))}`;
        return `const ${identifier} = ${kind}(${scalar(variable.name)}${initial});`;
    }).join('\n');
};
