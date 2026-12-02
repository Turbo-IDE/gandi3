/** Signature migrations are whole-project transactions, NOT permission to bypass procedureProblem.
 * The host must suspend VM/model/collab observers, stage its definition body/model edits alongside
 * this transaction, verify the union, then publish one linked ticket. No event-producing VM edit API.
 */
import {claimProcedureEdit, procKey, releaseProcedureEdit} from '@/collab/procLock';
import {collabActive, currentProcEdit, livePeers, onLocalProcEdit} from '@/collab/surfaces';
import {argumentKind, COLOUR_ARGUMENT_DEFAULT, isArgumentSpec} from '@/dsl/blocks';

// VM objects and unknown future mutation properties must round-trip without narrowing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export interface ProcedureMigrationSnapshot {
    targetId: string;
    blocks: Record<string, Any>;
    scripts: string[];
    assign: Record<string, string>;
    /** Included in guards, never rewritten: comments retain their instances and attachment IDs. */
    comments: Record<string, Any>;
}
export interface ProcedureMigrationSlice {
    blocks: Record<string, Any>;
    comments: Record<string, Any>;
    roots: string[];
}
export interface ProcedureMigrationRequest {
    targets: ProcedureMigrationSnapshot[];
    ownerTargetId: string;
    prototypeId: string;
    /** Only prototype and its parameter shadows, with the SAME prototype/definition IDs. */
    template: Record<string, Any>;
    /** New parameter ID -> old parameter ID. Omit for stable IDs; null explicitly adds a slot. */
    parameterMap?: Record<string, string | null>;
    /** Exact compiled definition, composed before validating reporters against the new signature. */
    editedDefinition?: ProcedureMigrationSlice;
    /** Additional explicitly compiled segments; applied after generated caller migrations. */
    unionJobs?: Array<{targetId: string; topId: string; slice: ProcedureMigrationSlice}>;
    /** Explicitly attest that unloaded/loading scene JSON has not been omitted. */
    completeProject: boolean;
}
export interface ProcedureMigrationPlan {
    readonly ownerTargetId: string;
    readonly oldCode: string;
    readonly newCode: string;
    readonly global: boolean;
    readonly before: readonly ProcedureMigrationSnapshot[];
    readonly after: readonly ProcedureMigrationSnapshot[];
    readonly affectedTargetIds: readonly string[];
}
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' &&
    !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const freeze = <T,>(value: T): T => {
    const pending: Any[] = [value];
    while (pending.length) {
        const item = pending.pop();
        if (!item || typeof item !== 'object' || Object.isFrozen(item)) continue;
        pending.push(...Object.values(item)); Object.freeze(item);
    }
    return value;
};
const fail = (message: string): never => {throw new Error(`procedure migration: ${message}`);};
const truth = (value: unknown): boolean => value === true || value === 'true';
const array = (raw: unknown, label: string): Any[] => {
    let parsed: unknown;
    try {parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;} catch {return fail(`invalid ${label}`);}
    if (!Array.isArray(parsed)) return fail(`invalid ${label}`);
    return parsed;
};
const signature = (prototype: Any): {code: string; ids: string[]; names: string[]; types: string[]; global: boolean} => {
    const mutation = prototype?.mutation;
    if (typeof mutation?.proccode !== 'string' || !mutation.proccode.trim()) return fail('missing proccode');
    const code = mutation.proccode as string;
    // Unknown placeholders must not quietly become literal labels.
    const holes = code.match(/(?<!\\)%[a-zA-Z]/g) ?? [];
    if (holes.some(hole => !/^%[nsbcp]$/.test(hole))) return fail('invalid parameter type');
    const ids = array(mutation.argumentids ?? '[]', 'argumentids');
    const names = array(mutation.argumentnames ?? '[]', 'argumentnames');
    if (ids.length !== holes.length || names.length !== ids.length || ids.some(id => typeof id !== 'string' || !id) ||
        names.some(name => typeof name !== 'string') || new Set(ids).size !== ids.length) return fail('inconsistent signature');
    const defaults = array(mutation.argumentdefaults ?? JSON.stringify(ids.map(() => '')), 'argumentdefaults');
    if (defaults.length !== ids.length || defaults.some(item => typeof item !== 'string')) return fail('invalid argumentdefaults');
    if (mutation.argumentoptions !== undefined) {
        const options = array(mutation.argumentoptions, 'argumentoptions');
        // 一项是 null、非空字符串表（下拉菜单），或带 type 的对象（{"type": "colour"}，见 dsl/blocks 的 argumentKind）
        if (options.length !== ids.length || options.some(item => item !== null && !isArgumentSpec(item) &&
            (!Array.isArray(item) || !item.length || item.some(value => typeof value !== 'string')))) return fail('invalid argumentoptions');
    }
    const result = mutation.returntype ?? (truth(mutation.isreporter) ? 'string' : 'none');
    if (!['none', 'string', 'boolean'].includes(result) || (mutation.isreporter !== undefined &&
        truth(mutation.isreporter) !== (result !== 'none'))) return fail('invalid return type');
    for (const key of ['warp', 'isglobal', 'isreporter']) if (mutation[key] !== undefined &&
        ![true, false, 'true', 'false'].includes(mutation[key])) return fail(`invalid ${key}`);
    return {code, ids, names, types: holes.map(hole => hole[1]), global: truth(mutation.isglobal)};
};
const subtree = (blocks: Record<string, Any>, root: string): Set<string> => {
    const found = new Set<string>(); const pending = [root];
    while (pending.length) {
        const id = pending.pop()!;
        if (found.has(id)) continue;
        const block = blocks[id]; if (!block) return fail(`missing block ${id}`);
        found.add(id);
        if (block.next) pending.push(block.next);
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (input.block) pending.push(input.block);
            if (input.shadow) pending.push(input.shadow);
        }
    }
    return found;
};

const validateSlice = (slice: ProcedureMigrationSlice, topId: string): void => {
    if (slice.roots.length !== 1 || slice.roots[0] !== topId || !slice.blocks[topId] ||
        slice.blocks[topId].parent || !slice.blocks[topId].topLevel) return fail('invalid edited roots');
    const parents = new Map<string, string>();
    for (const [id, block] of Object.entries(slice.blocks)) {
        if (block.id !== id || (id !== topId && block.topLevel)) return fail('invalid edited block identity');
        const refs = new Set<string>();
        if (block.next) refs.add(block.next);
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            for (const ref of new Set([input.block, input.shadow].filter(Boolean)) as Set<string>) {
                if (refs.has(ref)) return fail('shared edited input reference');
                refs.add(ref);
            }
            if (input.shadow) {
                if (!slice.blocks[input.shadow]?.shadow) return fail('invalid edited shadow');
            }
        }
        for (const ref of refs) {
            if (!slice.blocks[ref] || slice.blocks[ref].parent !== id || ref === topId || parents.has(ref)) {
                return fail('broken/shared edited reference');
            }
            parents.set(ref, id);
        }
        if (block.comment && slice.comments[block.comment]?.blockId !== id) return fail('broken edited comment');
    }
    if (subtree(slice.blocks, topId).size !== Object.keys(slice.blocks).length || parents.size !== Object.keys(slice.blocks).length - 1) {
        return fail('unowned/cyclic edited blocks');
    }
    for (const [id, note] of Object.entries(slice.comments)) if (note.id !== id || !slice.blocks[note.blockId]) {
        return fail('unowned edited comment');
    }
};
const composeSlice = (target: ProcedureMigrationSnapshot, topId: string, slice: ProcedureMigrationSlice,
    original: ProcedureMigrationSnapshot): void => {
    validateSlice(slice, topId);
    const oldIds = subtree(original.blocks, topId);
    for (const id of Object.keys(slice.blocks)) if (!oldIds.has(id) && (original.blocks[id] ||
        (target.blocks[id] && stable(target.blocks[id]) !== stable(slice.blocks[id])))) return fail('edited block id collision');
    for (const id of Object.keys(slice.comments)) if (target.comments[id] && !oldIds.has(target.comments[id].blockId)) {
        return fail('edited comment id collision');
    }
    const obsoleteRoots = target.scripts.filter(id => id !== topId && oldIds.has(id));
    target.scripts = target.scripts.filter(id => !obsoleteRoots.includes(id));
    for (const id of obsoleteRoots) delete target.assign[id];
    for (const [id, block] of Object.entries(target.blocks)) if (!original.blocks[id] && oldIds.has(block.parent) && !slice.blocks[id]) {
        delete target.blocks[id];
    }
    for (const id of oldIds) delete target.blocks[id];
    for (const [id, note] of Object.entries(target.comments)) if (oldIds.has(note.blockId)) delete target.comments[id];
    Object.assign(target.blocks, clone(slice.blocks)); Object.assign(target.comments, clone(slice.comments));
};
const plans = new WeakSet<ProcedureMigrationPlan>();
/** Pure: no VM/cache/page initialization, ownership claim, events, randomness or caller mutation. */
export const planProcedureMigration = (request: ProcedureMigrationRequest): ProcedureMigrationPlan => {
    if (!request.completeProject) return fail('incomplete project (load all scenes before migrating)');
    const before = clone(request.targets);
    if (new Set(before.map(target => target.targetId)).size !== before.length) return fail('duplicate target');
    const after = clone(before);
    const owner = after.find(target => target.targetId === request.ownerTargetId);
    if (!owner) return fail('missing owner');
    const prototype = owner.blocks[request.prototypeId];
    const definition = owner.blocks[prototype?.parent];
    if (prototype?.opcode !== 'procedures_prototype' || definition?.opcode !== 'procedures_definition' ||
        definition.inputs?.custom_block?.block !== prototype.id) return fail('missing linked definition');
    const replacement = request.template[prototype.id];
    if (replacement?.id !== prototype.id || replacement.opcode !== prototype.opcode || replacement.parent !== prototype.parent ||
        replacement.next || replacement.topLevel) return fail('definition identity changed');
    const from = signature(prototype); const to = signature(replacement);
    const replacementOptions: unknown[] = replacement.mutation.argumentoptions === undefined ? [] :
        array(replacement.mutation.argumentoptions, 'argumentoptions');
    if (from.global !== to.global) return fail('scope changes require a separate migration');
    const shape = (block: Any): string => block.mutation.returntype ?? (truth(block.mutation.isreporter) ? 'string' : 'none');
    if (shape(prototype) !== shape(replacement)) return fail('return shape changes are unsupported');
    for (const target of after) for (const other of Object.values(target.blocks) as Any[]) {
        if (other.opcode !== 'procedures_prototype' || (target === owner && other.id === prototype.id)) continue;
        if ((from.global || target === owner || truth(other.mutation?.isglobal)) &&
            [from.code, to.code].includes(other.mutation?.proccode)) return fail('ambiguous or colliding procedure');
    }
    const mapping = new Map<string, string | null>(); const taken = new Set<string>();
    for (const id of Object.keys(request.parameterMap ?? {})) if (!to.ids.includes(id)) return fail('unknown mapped parameter');
    to.ids.forEach((id, index) => {
        const old = Object.prototype.hasOwnProperty.call(request.parameterMap ?? {}, id) ? request.parameterMap![id] :
            from.ids.includes(id) ? id : null;
        if (old !== null && (!from.ids.includes(old) || taken.has(old))) return fail('invalid/duplicate parameter mapping');
        if (old !== null) {
            taken.add(old);
            if (from.types[from.ids.indexOf(old)] !== to.types[index]) return fail('retained parameter type changed');
        }
        mapping.set(id, old);
    });
    const oldTemplate = subtree(owner.blocks, prototype.id);
    const newTemplate = subtree(request.template, prototype.id);
    if (newTemplate.size !== Object.keys(request.template).length) return fail('template contains unrelated blocks');
    for (const id of newTemplate) {
        const block = request.template[id];
        if (block.id !== id || (id !== prototype.id && (!block.shadow || block.next || block.parent !== prototype.id))) {
            return fail('invalid parameter template');
        }
        if (owner.blocks[id] && !oldTemplate.has(id)) return fail('template id collision');
    }
    for (const id of oldTemplate) if (!newTemplate.has(id)) {
        if (owner.blocks[id].comment || Object.values(owner.comments).some((note: Any) => note.blockId === id)) {
            return fail('removed prototype parameter has a comment');
        }
        delete owner.blocks[id];
    }
    for (const id of newTemplate) {
        const previous = owner.blocks[id]; const next = request.template[id];
        if (next.comment !== undefined && next.comment !== previous?.comment) return fail('template comment changed');
        owner.blocks[id] = {...previous, ...clone(next)};
    }
    if (request.editedDefinition) {
        if (request.editedDefinition.blocks[definition.id]?.opcode !== 'procedures_definition' ||
            request.editedDefinition.blocks[definition.id]?.inputs?.custom_block?.block !== prototype.id) return fail('edited definition identity changed');
        if (stable(request.editedDefinition.blocks[prototype.id]) !== stable(request.template[prototype.id])) {
            return fail('edited prototype differs from template');
        }
        composeSlice(owner, definition.id, request.editedDefinition, before.find(target => target.targetId === owner.targetId)!);
    }
    // Only the signature-only path remaps old reporters. Compiled reporters already name NEW parameters.
    const editedDefinition = owner.blocks[definition.id];
    if (editedDefinition.next) for (const id of subtree(owner.blocks, editedDefinition.next)) {
        const reporter = owner.blocks[id];
        if (!['argument_reporter_string_number', 'argument_reporter_boolean', 'argument_reporter_branch'].includes(reporter.opcode)) continue;
        if (request.editedDefinition) {
            const matches = to.ids.filter((newId, index) => reporter.opcode === 'argument_reporter_branch' ?
                reporter.mutation?.paramid === newId : reporter.fields?.VALUE?.value === to.names[index]);
            if (matches.length !== 1) return fail('invalid/ambiguous new body parameter reporter');
            const type = to.types[to.ids.indexOf(matches[0])];
            if ((reporter.opcode === 'argument_reporter_boolean') !== (type === 'b') ||
                (reporter.opcode === 'argument_reporter_branch') !== (type === 'p' || type === 'c')) return fail('new body reporter type mismatch');
            continue;
        }
        const matches = from.ids.filter((oldId, index) => reporter.opcode === 'argument_reporter_branch' ?
            reporter.mutation?.paramid === oldId : reporter.fields?.VALUE?.value === from.names[index]);
        if (!matches.length) continue;
        if (matches.length !== 1) return fail('ambiguous body parameter reporter');
        const nextId = to.ids.find(newId => mapping.get(newId) === matches[0]);
        if (!nextId) return fail('removed parameter is still used in definition body');
        reporter.fields.VALUE = {...reporter.fields.VALUE, value: to.names[to.ids.indexOf(nextId)]};
        if (reporter.opcode === 'argument_reporter_branch') reporter.mutation = {...reporter.mutation, paramid: nextId};
    }
    const touched = new Set<string>([owner.targetId]);
    for (const target of after) {
        if (!from.global && target !== owner) continue;
        for (const call of Object.values(target.blocks) as Any[]) {
            if (!['procedures_call', 'procedures_call_with_return'].includes(call.opcode) || call.mutation?.proccode !== from.code) continue;
            if (target === owner && request.editedDefinition?.blocks[call.id]) continue;
            const callIds = array(call.mutation.argumentids ?? '[]', 'caller argumentids');
            // Legacy callers may carry per-call IDs: map by position, never by displayed argument name.
            if (callIds.length !== from.ids.length || new Set(callIds).size !== callIds.length ||
                callIds.some(id => typeof id !== 'string' || !id)) return fail('invalid caller signature');
            const inputs: Record<string, Any> = {}; const consumed = new Set<string>();
            const slot = (id: string, type: string): string => type === 'c' ? `SUBSTACK${id}` : id;
            to.ids.forEach((id, index) => {
                const old = mapping.get(id); const type = to.types[index]; const key = slot(id, type);
                if (old !== null && old !== undefined) {
                    const at = from.ids.indexOf(old); const oldKey = slot(callIds[at], from.types[at]);
                    consumed.add(oldKey);
                    if (call.inputs?.[oldKey]) inputs[key] = {...call.inputs[oldKey], name: key};
                } else if (type !== 'b' && type !== 'c') {
                    let shadowId = `${call.id}:param:${id}`; let suffix = 0;
                    while (target.blocks[shadowId]) shadowId = `${call.id}:param:${id}:${++suffix}`;
                    const branch = type === 'p';
                    // 新加的颜色参数直接给调色板；文字框也能用（积木库重画时会换），但存档里会先留一格空文字
                    const colour = !branch && argumentKind(replacementOptions[index]) === 'colour';
                    const fallback = array(replacement.mutation.argumentdefaults ?? JSON.stringify(to.ids.map(() => '')),
                        'argumentdefaults')[index];
                    target.blocks[shadowId] = {id: shadowId, opcode: branch ? 'argument_reporter_branch' : colour ? 'colour_picker' : 'text',
                        fields: branch ? {VALUE: {name: 'VALUE', value: to.names[index]}} :
                            colour ? {COLOUR: {name: 'COLOUR', value: /^#[\da-f]{6}$/i.test(fallback) ? fallback : COLOUR_ARGUMENT_DEFAULT}} :
                                {TEXT: {name: 'TEXT', value: fallback}}, inputs: {}, parent: call.id, next: null, shadow: true, topLevel: false,
                        ...(branch ? {mutation: {tagName: 'mutation', children: [], paramid: id}} : {})};
                    inputs[key] = {name: key, block: shadowId, shadow: shadowId};
                }
                const input = inputs[key];
                if (type === 'p' && input?.shadow) {
                    const reporter = target.blocks[input.shadow];
                    if (reporter?.opcode !== 'argument_reporter_branch') return fail('invalid branch argument');
                    reporter.mutation = {...reporter.mutation, paramid: id};
                    reporter.fields.VALUE = {...reporter.fields.VALUE, value: to.names[index]};
                }
            });
            const expectedSlots = new Set(callIds.map((id, index) => slot(id, from.types[index])));
            for (const [key, input] of Object.entries(call.inputs ?? {}) as [string, Any][]) {
                if (!expectedSlots.has(key)) return fail('unknown caller input');
                if (consumed.has(key)) continue;
                // Preserve removed user blocks AND shadows/comments as detached roots. Undo restores exact connections.
                for (const ref of new Set([input.block, input.shadow].filter(Boolean)) as Set<string>) {
                    const child = target.blocks[ref];
                    if (!child || child.parent !== call.id) return fail('broken caller connection');
                    child.parent = null; child.topLevel = true;
                    if (child.shadow) child.shadow = false;
                    child.x = Number(call.x ?? 0) + 32; child.y = Number(call.y ?? 0) + 32;
                    if (!target.scripts.includes(ref)) target.scripts.push(ref);
                    target.assign[ref] = target.assign[call.id] ?? target.assign[rootOf(target.blocks, call.id)] ?? `main-${target.targetId}`;
                }
            }
            call.inputs = inputs;
            call.mutation = {...call.mutation, ...clone(replacement.mutation)};
            touched.add(target.targetId);
        }
    }
    const jobs = new Set<string>();
    for (const job of request.unionJobs ?? []) {
        const target = after.find(item => item.targetId === job.targetId);
        const original = before.find(item => item.targetId === job.targetId);
        const key = `${job.targetId}\u0000${job.topId}`;
        if (!target || !original || jobs.has(key) || (target === owner && job.topId === definition.id)) return fail('conflicting union job');
        jobs.add(key);
        if (Object.values(job.slice.blocks).some((block: Any) => ['procedures_definition', 'procedures_prototype'].includes(block.opcode))) {
            return fail('additional definition changes unsupported');
        }
        composeSlice(target, job.topId, job.slice, original); touched.add(target.targetId);
    }
    // Union callers must be compiled for the same NEW signature. Never silently guess their old slots.
    for (const target of after) {
        if (!from.global && target !== owner) continue;
        for (const call of Object.values(target.blocks) as Any[]) {
            if (!['procedures_call', 'procedures_call_with_return'].includes(call.opcode)) continue;
            if (from.code !== to.code && call.mutation?.proccode === from.code) return fail('union contains stale procedure call');
            if (call.mutation?.proccode !== to.code) continue;
            const callIds = array(call.mutation.argumentids ?? '[]', 'final caller argumentids');
            if (stable(callIds) !== stable(to.ids) || shape(call) !== shape(replacement)) return fail('union caller signature mismatch');
            const slots = new Set(to.ids.map((id, index) => to.types[index] === 'c' ? `SUBSTACK${id}` : id));
            for (const [key, input] of Object.entries(call.inputs ?? {}) as [string, Any][]) {
                if (!slots.has(key)) return fail('union caller input mismatch');
                for (const ref of new Set([input.block, input.shadow].filter(Boolean))) {
                    if (!target.blocks[ref as string] || target.blocks[ref as string].parent !== call.id) return fail('broken final caller reference');
                }
            }
        }
    }
    const result = freeze({ownerTargetId: owner.targetId, oldCode: from.code, newCode: to.code, global: from.global,
        before, after, affectedTargetIds: [...touched]});
    plans.add(result); return result;
};
const rootOf = (blocks: Record<string, Any>, id: string): string => {
    const seen = new Set<string>();
    while (blocks[id]?.parent) {if (seen.has(id)) return fail('cyclic parent'); seen.add(id); id = blocks[id].parent;}
    return id;
};

/** Capture without initializing codeFiles. Caller must provide every original (including dormant) target. */
export const snapshotProcedureTarget = (target: Any): ProcedureMigrationSnapshot => clone({targetId: target.id,
    blocks: target.blocks._blocks, scripts: target.blocks._scripts ?? [], assign: target.codeFiles?.assign ?? {},
    comments: target.comments ?? {}});
export interface ProcedureMigrationHost {
    /** Fresh whole-project originals, never runtime.targets alone. */
    targets(): Any[];
    /** Check project generation, scene completeness, all affected page/target permissions and collab ownership. */
    guard(plan: ProcedureMigrationPlan): string | null;
    /** Nonthrowing atomic publication: attach ONE linked ticket, update models/pages/collab, invalidate caches, emit. */
    publish(plan: ProcedureMigrationPlan, ticket: ProcedureMigrationTicket): void;
}
export interface ProcedureMigrationTicket {
    readonly plan: ProcedureMigrationPlan;
    readonly direction: 'forward' | 'backward';
}
export interface StagedProcedureMigration {
    verify(): string | null;
    rollback(): void;
    /** Call only inside host's verified atomic landing boundary; publication must be nonthrowing. */
    publish(): ProcedureMigrationTicket;
}
const tickets = new WeakSet<ProcedureMigrationTicket>();
const ticketStates = new WeakMap<ProcedureMigrationTicket, {direction: 'forward' | 'backward'}>();

/** Synchronous only: acquire, stage, verify/publish or rollback before any await or observer release. */
export const stageProcedureMigration = (plan: ProcedureMigrationPlan, host: ProcedureMigrationHost,
    direction: 'forward' | 'backward' = 'forward', ticket?: ProcedureMigrationTicket): StagedProcedureMigration => {
    if (!plans.has(plan)) return fail('unrecognized migration plan');
    if (ticket && (!tickets.has(ticket) || ticket.plan !== plan || ticketStates.get(ticket)?.direction === direction)) {
        return fail('invalid replay ticket');
    }
    if (!ticket && direction !== 'forward') return fail('backward stage requires linked ticket');
    const expected = direction === 'forward' ? plan.before : plan.after;
    const wanted = direction === 'forward' ? plan.after : plan.before;
    const checkAuthority = (): string | null => {
        const problem = host.guard(plan); if (problem) return problem;
        if (collabActive() && livePeers().some(peer => {
            const key = peer.procEdit?.key;
            return key && [plan.oldCode, plan.newCode].some(code => key === procKey(plan.ownerTargetId, code) ||
                (plan.global && key.endsWith(`\u0000${code}`)));
        })) return 'procedure is owned by a collaborator';
        return null;
    };
    const problem = checkAuthority(); if (problem) return fail(problem);
    const targets = host.targets();
    if (stable(targets.map(snapshotProcedureTarget).sort((a, b) => a.targetId.localeCompare(b.targetId))) !==
        stable([...expected].sort((a, b) => a.targetId.localeCompare(b.targetId)))) return fail('stale project snapshot');
    let ownership = currentProcEdit(); let claimed = false;
    if (collabActive()) {
        if (ownership) return fail('local procedure slot already owned');
        let changes = 0; const off = onLocalProcEdit(() => {changes++;});
        let claim: ReturnType<typeof claimProcedureEdit>;
        try {claim = claimProcedureEdit(procKey(plan.ownerTargetId, plan.oldCode));} finally {off();}
        ownership = currentProcEdit();
        if (!claim.ok) return fail(`procedure owned by ${claim.by}`);
        if (changes !== 1 || ownership?.key !== procKey(plan.ownerTargetId, plan.oldCode)) return fail('procedure lease replaced');
        claimed = true;
    }
    const release = (): void => {
        const owned = claimed && currentProcEdit() === ownership;
        claimed = false;
        // Verified publication must not become a failed transaction because an awareness observer throws.
        if (owned) {try {releaseProcedureEdit();} catch { /* ownership was cleared before observers ran */ }}
    };
    const restores: (() => void)[] = [];
    let state: 'staged' | 'rolledback' | 'published' = 'staged';
    const rollback = (): void => {
        if (state !== 'staged') return;
        for (const restore of restores.reverse()) restore(); state = 'rolledback'; release();
    };
    // Save exact original property values (not JSON clones), so failed staging restores nested identities too.
    const patch = (object: Any, next: Any): void => {
        const properties = Object.getOwnPropertyDescriptors(object);
        restores.push(() => {for (const key of Object.keys(object)) delete object[key]; Object.defineProperties(object, properties);});
        for (const key of Object.keys(object)) delete object[key];
        if (Array.isArray(object)) object.length = 0;
        Object.assign(object, clone(next));
    };
    try {
        const authorityBeforeStage = checkAuthority(); if (authorityBeforeStage) return fail(authorityBeforeStage);
        const fresh = host.targets();
        if (fresh.length !== targets.length || fresh.some(target => !targets.includes(target)) ||
            stable(fresh.map(snapshotProcedureTarget).sort((a, b) => a.targetId.localeCompare(b.targetId))) !==
                stable([...expected].sort((a, b) => a.targetId.localeCompare(b.targetId)))) return fail('project changed during lease claim');
        for (const id of plan.affectedTargetIds) {
            const target = targets.find(item => item.id === id); const next = wanted.find(item => item.targetId === id)!;
            const table = target.blocks._blocks; const entries = {...table};
            restores.push(() => {for (const key of Object.keys(table)) delete table[key]; Object.assign(table, entries);});
            for (const key of Object.keys(table)) if (!next.blocks[key]) delete table[key];
            for (const [key, block] of Object.entries(next.blocks)) {
                if (table[key]) {if (stable(table[key]) !== stable(block)) patch(table[key], block);}
                else table[key] = clone(block);
            }
            if (stable(target.comments ?? {}) !== stable(next.comments)) {
                if (!target.comments) return fail('comment inventory unavailable');
                patch(target.comments, next.comments);
            }
            patch(target.blocks._scripts, next.scripts);
            if (!target.codeFiles?.assign && Object.keys(next.assign).length) return fail('page assignments unavailable');
            if (target.codeFiles?.assign) patch(target.codeFiles.assign, next.assign);
        }
        const authority = checkAuthority(); if (authority) return fail(authority);
    } catch (error) {rollback(); throw error;}
    const verify = (): string | null => {
        if (state !== 'staged') return 'transaction is no longer staged';
        if (claimed && currentProcEdit() !== ownership) return 'procedure lease lost';
        const authority = checkAuthority(); if (authority) return authority;
        const actual = host.targets().map(snapshotProcedureTarget).sort((a, b) => a.targetId.localeCompare(b.targetId));
        return stable(actual) === stable([...wanted].sort((a, b) => a.targetId.localeCompare(b.targetId))) ? null :
            'staged project verification failed';
    };
    return {verify, rollback, publish() {
        let error: string | null;
        try {error = verify();} catch (failure) {rollback(); throw failure;}
        if (error) {rollback(); return fail(error);}
        const linked: ProcedureMigrationTicket = ticket ?? Object.freeze({plan,
            get direction(): 'forward' | 'backward' {return ticketStates.get(linked)!.direction;}});
        tickets.add(linked); const previous = ticketStates.get(linked); ticketStates.set(linked, {direction});
        try {host.publish(plan, linked);} catch (error) {
            if (previous) ticketStates.set(linked, previous); else {tickets.delete(linked); ticketStates.delete(linked);}
            rollback(); throw error;
        }
        state = 'published'; release(); return linked;
    }};
};

/** Replays captured objects, not the lossy inverse signature algorithm; host must link every model undo stack. */
export const stageProcedureMigrationReplay = (ticket: ProcedureMigrationTicket, host: ProcedureMigrationHost): StagedProcedureMigration =>
    stageProcedureMigration(ticket.plan, host, ticket.direction === 'forward' ? 'backward' : 'forward', ticket);

/** Exact whole-target matching only, never a subset-based procedureProblem bypass.
 * Compiled body/segment changes are authorized only when captured in this registered joint plan.
 */
export const procedureMigrationMatches = (plan: ProcedureMigrationPlan, targetId: string,
    before: Record<string, Any>, after: Record<string, Any>): boolean => {
    const old = plan.before.find(target => target.targetId === targetId)?.blocks;
    const next = plan.after.find(target => target.targetId === targetId)?.blocks;
    return plans.has(plan) && !!old && !!next && stable(old) === stable(before) && stable(next) === stable(after);
};
