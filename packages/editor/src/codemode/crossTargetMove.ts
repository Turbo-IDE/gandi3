/** Two DISTINCT original targets, one silent VM/model boundary and one native replay ticket.
 * Not two landSegments calls. Caller suppresses model/watch/collab observers until land returns.
 * Signature edits are NEVER authorized here: use procedureBackend/procedureMigration instead.
 */
import {engine, targetById} from '@/vm/engine';
import {canApplyCode} from './collaboration';
import {notifyCodeFilesChanged} from '@/files/codeFiles';
import {flushCollab} from '@/collab/session';
import {forEachWorkspace} from '@/blocks/dragBridge';
import type {Slice, UnionRootPages} from './applyDelta';
import type {FrameTable} from '@/dsl/blocks';
import coreSchema from '../dsl/core-schema.json';

// VM objects deliberately retain unknown properties and native Comment instances.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Direction = 'forward' | 'backward';
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' &&
    !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const fail = (message: string): never => {throw new Error(`cross-target move: ${message}`);};
const freeze = <T,>(value: T): T => {
    const pending: Any[] = [value];
    while (pending.length) {const item = pending.pop(); if (!item || typeof item !== 'object' || Object.isFrozen(item)) continue;
        pending.push(...Object.values(item)); Object.freeze(item);}
    return value;
};
export interface CrossTargetMoveSide {
    targetId: string;
    before: Slice;
    after: Slice;
    rootPages: UnionRootPages;
    /** Existing frames only; metadata and ownership cannot travel between targets. */
    frames?: {before: FrameTable; after: FrameTable; pages: Record<string, string>};
}
export interface CrossTargetIdentityProof {
    kind: 'variable' | 'list' | 'broadcast' | 'procedure';
    id: string;
    /** Live identities, NOT equivalent names/JSON. Both must resolve to this SAME object again. */
    binding: object;
}
export interface DestinationDisplacementProof {
    rootId: string;
    parentId: string;
    input: string;
    blockIds: readonly string[];
    commentIds: readonly string[];
}
export interface CrossTargetMoveRequest {
    /** Optional assertion, never deletion authority. Omitted claims are rigorously inferred. */
    destinationDisplacement?: DestinationDisplacementProof;
    source: CrossTargetMoveSide;
    destination: CrossTargetMoveSide;
    identityProofs?: readonly CrossTargetIdentityProof[];
}
interface TargetSnapshot {
    targetId: string; blocks: Record<string, Any>; comments: Record<string, Any>; frames: FrameTable;
    scripts: string[]; assign: Record<string, string>;
}
export interface CrossTargetMovePlan {
    readonly before: readonly TargetSnapshot[];
    readonly after: readonly TargetSnapshot[];
    readonly sides: readonly CrossTargetMoveSide[];
}
export interface CrossTargetMoveTicket {readonly plan: CrossTargetMovePlan; readonly direction: Direction}
export interface CrossTargetMoveAdoption {
    /** Capture both model undo/range/map/status metadata BEFORE anything is staged. */
    capture(): unknown;
    restore(snapshot: unknown): void;
    /** Synchronous, silent; write both models and adopt both segment maps. */
    adopt(direction: Direction, plan: CrossTargetMovePlan): void;
    verify(direction: Direction, plan: CrossTargetMovePlan): string | null;
}
export interface CrossTargetMoveHost {
    vm(): Any;
    target(id: string): Any;
    permitted(targetId: string, pageId: string): boolean;
    /** Resolve actual VM identity; never fall back by name. */
    binding(target: Any, kind: CrossTargetIdentityProof['kind'], id: string): object | null;
    /** Nonthrowing notification only. installTicket links ONE ticket to every visible undo stack. */
    publish(plan: CrossTargetMovePlan, ticket: CrossTargetMoveTicket): void;
    installTicket?(ticket: CrossTargetMoveTicket, replay: (forward: boolean) => string | null): void;
}
export interface CrossTargetMoveLanding {
    readonly ticket: CrossTargetMoveTicket;
    replay(forward: boolean, adoption?: CrossTargetMoveAdoption): string | null;
}
export interface PreparedCrossTargetMove {
    readonly plan: CrossTargetMovePlan;
    land(adoption: CrossTargetMoveAdoption): CrossTargetMoveLanding;
}
const snapshot = (target: Any): TargetSnapshot => clone({targetId: target.id, blocks: target.blocks._blocks,
    comments: target.comments, frames: target.frames?._frames ?? {}, scripts: target.blocks._scripts, assign: target.codeFiles.assign});
const pageIds = (target: Any): string[] => target.codeFiles.files.map((file: Any) => file.id);
const nativeBinding = (target: Any, kind: CrossTargetIdentityProof['kind'], id: string): object | null => {
    if (kind === 'procedure') {
        // Definitions are target-local unless the actual global prototype identity is shared.
        const vm = engine.vm as Any;
        const originals = vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets.filter((item: Any) => item.isOriginal);
        const matches = originals.flatMap((owner: Any) => Object.values(owner.blocks._blocks).filter((block: Any) =>
            block.opcode === 'procedures_prototype' && block.mutation?.proccode === id &&
            (owner === target || block.mutation?.isglobal === true || block.mutation?.isglobal === 'true')));
        return matches.length === 1 ? matches[0] as object : null;
    }
    const stage = target.runtime.getStageForTarget?.(target) ?? target.runtime.getTargetForStage?.();
    const value = target.variables?.[id] ?? stage?.variables?.[id];
    const expected = kind === 'list' ? 'list' : kind === 'broadcast' ? 'broadcast_msg' : '';
    return value?.id === id && value.type === expected ? value : null;
};
const safe = (fn: () => void): void => {try {fn();} catch (error) {console.warn('[codemode] cross-target move notification failed', error);}};
/** Real production authority/notifications; no editingTarget or runtime.targets-only target lookup. */
export const createCrossTargetMoveHost = (): CrossTargetMoveHost => ({
    vm: () => engine.vm, target: targetById, permitted: (id, page) => canApplyCode(id, page), binding: nativeBinding,
    publish(plan, ticket) {
        const vm = engine.vm as Any, runtime = vm.runtime;
        for (const side of plan.sides) safe(() => targetById(side.targetId)?.blocks.resetCache());
        safe(() => runtime.invalidateCompiledInstances?.());
        for (const thread of [...(runtime.threads ?? [])]) if (plan.sides.some(side =>
            side.targetId === (thread.target?.originalTargetId ?? thread.target?.id))) safe(() => runtime._stopThread(thread));
        safe(() => notifyCodeFilesChanged());
        for (let index = 0; index < plan.sides.length; index++) {
            const id = plan.sides[index].targetId, target = targetById(id) as Any;
            const from = (ticket.direction === 'forward' ? plan.before : plan.after)[index];
            const to = (ticket.direction === 'forward' ? plan.after : plan.before)[index];
            const touched = [...new Set([...Object.keys(from.blocks), ...Object.keys(to.blocks)])];
            safe(() => target.blocks.emitProjectChanged());
            safe(() => runtime.emitTargetBlocksChanged(id, ['update', Object.fromEntries(touched.map(key => [key, {}]))]));
            const arrived = to.scripts.filter(root => !from.scripts.includes(root)).map(root => target.blocks._blocks[root]);
            if (arrived.length) safe(() => runtime.emitTargetBlocksChanged(id, ['add', arrived]));
        }
        safe(() => vm.emitTargetsUpdate?.()); safe(() => {void flushCollab().catch(() => undefined);});
    },
    installTicket(ticket, replay) {
        if (typeof window === 'undefined') return;
        const Blockly = (window as Any).Blockly;
        if (!Blockly?.Events?.fire) return;
        const group = `cross-target:${Date.now()}`;
        safe(() => forEachWorkspace((workspace, id) => {
            if (!ticket.plan.sides.some(side => side.targetId === id) || workspace.isFlyout || workspace.options?.readOnly) return;
            Blockly.Events.fire({type: 'gandi_cross_target_move', workspaceId: workspace.id, group, recordUndo: true,
                isNull: () => false, toJson: () => ({type: 'gandi_cross_target_move'}), run: replay, ticket});
        }));
    }
});
/** A complete independent forest, including obscured shadows; attached comments only. */
const validateSlice = (slice: Slice): void => {
    if (new Set(slice.roots).size !== slice.roots.length) fail('duplicate roots');
    const incoming = new Map<string, string>(), reached = new Set<string>(), pending = [...slice.roots];
    for (const [id, block] of Object.entries(slice.blocks)) {
        if (id !== block.id || !!block.topLevel !== slice.roots.includes(id) ||
            (slice.roots.includes(id) && (block.parent || block.shadow))) fail('invalid root/block identity');
        const refs = new Set<string>();
        if (block.next) refs.add(block.next);
        for (const input of Object.values(block.inputs ?? {})) {
            for (const child of new Set([input.block, input.shadow].filter(Boolean)) as Set<string>) {
                if (refs.has(child)) fail('shared input'); refs.add(child);
            }
            if (input.shadow && !slice.blocks[input.shadow]?.shadow) fail('invalid shadow');
        }
        for (const child of refs) {
            if (!slice.blocks[child] || slice.blocks[child].parent !== id || incoming.has(child) || slice.roots.includes(child)) fail('broken/shared graph');
            incoming.set(child, id);
        }
        if (block.comment && (typeof block.comment !== 'string' || slice.comments[block.comment]?.blockId !== id)) fail('missing attached comment');
    }
    while (pending.length) {const id = pending.pop()!; if (reached.has(id)) fail('cyclic/shared graph');
        const block = slice.blocks[id]; if (!block) fail('missing root'); reached.add(id);
        if (block.next) pending.push(block.next);
        for (const input of Object.values(block.inputs ?? {})) pending.push(...new Set([input.block, input.shadow].filter(Boolean)) as Set<string>);
    }
    if (reached.size !== Object.keys(slice.blocks).length) fail('orphan graph');
    for (const [id, comment] of Object.entries(slice.comments)) if (comment.id !== id || !slice.blocks[typeof comment.blockId === 'string' ? comment.blockId : ''] ||
        slice.blocks[comment.blockId!].comment !== id) fail('unowned comment');
};
const mapsValid = (slice: Slice, map: Record<string, string>, pages: string[]): boolean =>
    Object.keys(map).length === slice.roots.length && slice.roots.every(root => Object.prototype.hasOwnProperty.call(map, root) && pages.includes(map[root]));
const subset = (table: Record<string, Any>, keys: string[]): Record<string, Any> => Object.fromEntries(keys.map(key => [key, table[key]]));
/** Infer only one original value-socket replacement, not an arbitrary deletion diff. */
export const inferDestinationDisplacement = (destination: CrossTargetMoveSide,
    movedIds: readonly string[]): DestinationDisplacementProof | null => {
    validateSlice(destination.before); validateSlice(destination.after);
    const {before, after} = destination;
    const removed = Object.keys(before.blocks).filter(id => !after.blocks[id]);
    if (!removed.length) return null;
    const candidates: Array<{parentId: string; input: string; rootId: string}> = [];
    for (const [parentId, parent] of Object.entries(before.blocks)) {
        if (!after.blocks[parentId]) continue;
        for (const [input, slot] of Object.entries(parent.inputs ?? {})) if (slot.block && removed.includes(slot.block)) {
            if (slot.block === slot.shadow || !movedIds.includes(after.blocks[parentId].inputs?.[input]?.block ?? '')) fail('invalid displacement boundary');
            candidates.push({parentId, input, rootId: slot.block});
        }
        if (parent.next && removed.includes(parent.next)) fail('displacement is not a value socket');
    }
    if (candidates.length !== 1) fail('exact single displacement socket required');
    const proof = candidates[0], parent = before.blocks[proof.parentId], root = before.blocks[proof.rootId];
    const schema = coreSchema as Record<string, Any>, spec = schema[parent.opcode], slot = parent.inputs[proof.input];
    const shape = schema[root.opcode]?.shape, inputSpec = spec?.inputs?.[proof.input];
    const arrival = after.blocks[after.blocks[proof.parentId].inputs[proof.input].block!];
    if (slot.name !== proof.input || after.blocks[proof.parentId].inputs[proof.input].name !== proof.input ||
        root.shadow || root.topLevel || root.parent !== proof.parentId || root.next ||
        !['reporter', 'boolean'].includes(shape) || !['number', 'string', 'boolean'].includes(inputSpec?.type) ||
        (inputSpec.type === 'boolean' && (shape !== 'boolean' || schema[arrival.opcode]?.shape !== 'boolean')) ||
        !['reporter', 'boolean'].includes(schema[arrival.opcode]?.shape) || arrival.shadow || arrival.next ||
        parent.mutation || root.mutation || arrival.mutation) fail('unsupported displacement expression/socket');
    const tree = new Set<string>(), pending = [proof.rootId];
    while (pending.length) {
        const id = pending.pop()!; if (tree.has(id)) fail('shared displacement tree'); tree.add(id);
        const block = before.blocks[id]; if (!block) fail('missing displacement tree');
        if (block.next || (!block.shadow && !['reporter', 'boolean'].includes(schema[block.opcode]?.shape)) ||
            block.topLevel || block.mutation) fail('unsupported displacement child tree');
        for (const child of Object.values(block.inputs ?? {})) pending.push(...new Set([child.block, child.shadow].filter(Boolean)) as Set<string>);
    }
    if (stable([...tree].sort()) !== stable(removed.sort()) || (slot.shadow && tree.has(slot.shadow))) fail('displacement subtree mismatch');
    for (const [id, block] of Object.entries(before.blocks)) if (!tree.has(id)) {
        const expected = clone(block);
        if (id === proof.parentId) expected.inputs[proof.input].block = arrival.id;
        if (stable(expected) !== stable(after.blocks[id])) fail('displacement changed retained destination graph/fallback');
    }
    if (stable(before.roots) !== stable(after.roots) || stable(destination.rootPages.before) !== stable(destination.rootPages.after)) fail('displacement root ownership changed');
    const commentIds = Object.keys(before.comments).filter(id => tree.has(before.comments[id].blockId!));
    const removedComments = Object.keys(before.comments).filter(id => !after.comments[id]);
    if (stable(commentIds.sort()) !== stable(removedComments.sort())) fail('displacement comment mismatch');
    return {...proof, blockIds: [...tree].sort(), commentIds};
};
const tickets = new WeakMap<CrossTargetMoveTicket, Direction>();
/** Pure preparation relative to host: reads inventories, never initializes pages, claims leases or emits. */
export const prepareCrossTargetMove = (request: CrossTargetMoveRequest,
    host: CrossTargetMoveHost = createCrossTargetMoveHost()): PreparedCrossTargetMove => {
    if (request.source.targetId === request.destination.targetId) fail('distinct targets required');
    const sides = clone([request.source, request.destination]);
    const vm = host.vm(), runtime = vm.runtime, generation = vm._projectProcessingUniqueId;
    const targets = sides.map(side => host.target(side.targetId));
    if (targets.some(target => !target?.isOriginal || target.runtime !== runtime || !target.blocks?._blocks ||
        !Array.isArray(target.blocks._scripts) || !target.comments || !target.codeFiles?.files?.length || !target.codeFiles.assign)) fail('original target/page inventory unavailable');
    const before = targets.map(snapshot), after = clone(before);
    const proofs = [...(request.identityProofs ?? [])];
    const dependencyChecks: (() => boolean)[] = [];
    for (let index = 0; index < sides.length; index++) {
        const side = sides[index], target = targets[index], old = before[index], next = after[index], pages = pageIds(target);
        validateSlice(side.before); validateSlice(side.after);
        if (!mapsValid(side.before, side.rootPages.before, pages) || !mapsValid(side.after, side.rootPages.after, pages)) fail('exact existing root page maps required');
        if (stable(subset(old.blocks, Object.keys(side.before.blocks))) !== stable(side.before.blocks) ||
            stable(subset(old.comments, Object.keys(side.before.comments))) !== stable(side.before.comments) ||
            side.before.roots.some(root => !old.scripts.includes(root) || old.assign[root] !== side.rootPages.before[root])) fail('stale source slice/ownership');
        for (const [id, block] of Object.entries(old.blocks)) if (!side.before.blocks[id] &&
            [block.parent, block.next, ...Object.values(block.inputs ?? {}).flatMap((input: Any) => [input.block, input.shadow])].some(ref => ref && side.before.blocks[ref])) fail('outside reference into union');
        for (const note of Object.values(old.comments)) if (side.before.blocks[note.blockId] && !side.before.comments[note.id]) fail('omitted attached comment');
        for (const id of Object.keys(side.after.blocks)) if (old.blocks[id] && !side.before.blocks[id]) fail('block collision outside union');
        for (const id of Object.keys(side.after.comments)) if (old.comments[id] && !side.before.comments[id]) fail('comment collision outside union');
        for (const id of Object.keys(side.before.blocks)) delete next.blocks[id];
        for (const id of Object.keys(side.before.comments)) delete next.comments[id];
        Object.assign(next.blocks, clone(side.after.blocks)); Object.assign(next.comments, clone(side.after.comments));
        next.scripts = old.scripts.filter(root => !side.before.roots.includes(root)); next.scripts.push(...side.after.roots);
        for (const root of side.before.roots) delete next.assign[root]; Object.assign(next.assign, side.rootPages.after);
        const projection = side.frames;
        for (const [id, frame] of Object.entries(old.frames)) if (frame.blocks?.some(root => side.before.roots.includes(root)) && !projection?.before[id]) fail('affected frame omitted');
        if (projection) {
            if (stable(Object.keys(projection.before).sort()) !== stable(Object.keys(projection.after).sort()) ||
                stable(Object.keys(projection.before).sort()) !== stable(Object.keys(projection.pages).sort())) fail('invalid frame maps');
            const seen = new Set<string>();
            for (const [id, frame] of Object.entries(projection.before)) {
                const wanted = projection.after[id], page = projection.pages[id];
                if (stable(old.frames[id]) !== stable(frame) || frame.id !== id || wanted.id !== id || frame.locked ||
                    stable({...frame, blocks: []}) !== stable({...wanted, blocks: []}) || !pages.includes(page) || old.assign[id] !== page ||
                    stable(frame.blocks.filter(root => !side.before.roots.includes(root))) !==
                    stable(wanted.blocks.filter(root => !side.after.roots.includes(root)))) fail('frame identity/metadata/ownership changed');
                for (const root of wanted.blocks) {
                    if (seen.has(root) || !next.blocks[root]?.topLevel || next.assign[root] !== page ||
                        Object.entries(old.frames).some(([other, value]) => other !== id && !projection.before[other] && value.blocks.includes(root))) fail('invalid frame membership');
                    seen.add(root);
                }
                next.frames[id] = clone(wanted);
            }
        }
        // No signature authorization token accepted: definitions/prototypes/reporters NEVER enter this union.
        for (const block of [...Object.values(side.before.blocks), ...Object.values(side.after.blocks)]) {
            if (/^(procedures_definition|procedures_prototype|argument_reporter_)/.test(block.opcode)) fail('procedure binding/signature transfer unsupported');
            if (!/^(motion_|looks_|sound_|event_|control_|sensing_|operator_|data_|procedures_call|math_number$|math_integer$|math_whole_number$|math_positive_number$|math_angle$|text$|colour_picker$)/.test(block.opcode)) fail('unknown extension dependency');
        }
    }
    const source = sides[0], destination = sides[1];
    const moved = Object.keys(source.before.blocks).filter(id => !source.after.blocks[id]);
    const displacement = inferDestinationDisplacement(destination, moved);
    const displaced = new Set(displacement?.blockIds ?? []), displacedNotes = new Set(displacement?.commentIds ?? []);
    if (request.destinationDisplacement) {
        const claim = request.destinationDisplacement;
        if (!displacement || stable({...claim, blockIds: [...claim.blockIds].sort(), commentIds: [...claim.commentIds].sort()}) !== stable(displacement)) fail('displacement proof mismatch');
    }
    for (const id of displaced) if (moved.includes(id) || before[0].blocks[id] || source.after.blocks[id] ||
        before[1].scripts.includes(id) || before[1].assign[id] || Object.values(before[1].frames).some(frame => frame.blocks.includes(id))) fail('displacement ownership/collision');
    for (const id of displacedNotes) if (before[0].comments[id] || source.after.comments[id] || destination.after.comments[id]) fail('displacement comment collision');
    if (!moved.length || moved.some(id => !destination.after.blocks[id] || destination.before.blocks[id]) ||
        Object.keys(destination.after.blocks).some(id => !destination.before.blocks[id] && !moved.includes(id)) ||
        Object.keys(destination.before.blocks).some(id => !destination.after.blocks[id] && !displaced.has(id)) ||
        Object.keys(source.after.blocks).some(id => !source.before.blocks[id])) fail('not an identity-preserving move union');
    const payload = (block: Any): Any => {const copy = {...block}; for (const key of ['parent', 'next', 'inputs', 'topLevel', 'x', 'y']) delete copy[key]; return copy;};
    for (const side of sides) for (const [id, old] of Object.entries(side.before.blocks)) {
        if (side === destination && displaced.has(id)) continue;
        const next = side.after.blocks[id] ?? destination.after.blocks[id];
        if (!next || stable(payload(old)) !== stable(payload(next))) fail('union payload changed');
    }
    for (const side of sides) for (const [id, old] of Object.entries(side.before.comments)) {
        if (side === destination && displacedNotes.has(id)) continue;
        const next = side.after.comments[id] ?? destination.after.comments[id];
        if (!next || stable(old) !== stable(next)) fail('union comment changed');
    }
    // Internal transferred child/shadow identities are fixed; only boundary sockets may change.
    for (const id of moved) {
        const old = source.before.blocks[id], next = destination.after.blocks[id];
        if (/^(looks_(switchcostume|costume|switchbackdrop|backdrops)|sound_(play|sounds)|sensing_of|control_create_clone|control_start_as_clone)/.test(next.opcode)) fail('target-local asset or implicit dependency');
        if (stable(old.inputs) !== stable(next.inputs) || (old.next && moved.includes(old.next) && old.next !== next.next)) fail('moved internal graph changed');
        for (const field of Object.values(next.fields ?? {}) as Any[]) {
            if (!field.id && !['VARIABLE', 'LIST', 'BROADCAST_OPTION'].includes(field.name)) continue;
            const kind = field.name === 'VARIABLE' ? 'variable' : field.name === 'LIST' ? 'list' : field.name === 'BROADCAST_OPTION' ? 'broadcast' : null;
            if (!kind || typeof field.id !== 'string') return fail('ambiguous field dependency');
            const a = host.binding(targets[0], kind, field.id), b = host.binding(targets[1], kind, field.id);
            const sharedStage = a && a === b && !targets.some(target => !target.isStage && target.variables?.[field.id] === a);
            const proof = proofs.find(item => item.kind === kind && item.id === field.id && item.binding === a);
            if (!a || a !== b || (!sharedStage && !proof)) fail('target-local or ambiguous data dependency');
            const signature = stable(a);
            dependencyChecks.push(() => host.binding(targets[0], kind, field.id) === a && host.binding(targets[1], kind, field.id) === a && stable(a) === signature);
        }
        if (/^procedures_call/.test(next.opcode)) {
            const id = next.mutation?.proccode;
            if (typeof id !== 'string' || !id) return fail('invalid procedure dependency');
            const a = host.binding(targets[0], 'procedure', id), b = host.binding(targets[1], 'procedure', id);
            if (!a || a !== b || !proofs.some(item => item.kind === 'procedure' && item.id === id && item.binding === a)) fail('procedure exact identity proof required');
            const signature = stable(a);
            dependencyChecks.push(() => host.binding(targets[0], 'procedure', id) === a && host.binding(targets[1], 'procedure', id) === a && stable(a) === signature);
        }
        if (next.mutation && !/^procedures_call/.test(next.opcode)) fail('ambiguous mutation dependency');
    }
    // Comments travel unchanged with their block identity; no clone/copy/delete masquerading as move.
    const oldNotes = Object.fromEntries(Object.entries(source.before.comments).filter(([, note]) => moved.includes(note.blockId!)));
    if (Object.keys(oldNotes).some(id => source.after.comments[id] || destination.before.comments[id]) ||
        stable(oldNotes) !== stable(Object.fromEntries(Object.entries(destination.after.comments).filter(([, note]) => moved.includes(note.blockId!))))) fail('moved comment union changed');
    const plan: CrossTargetMovePlan = freeze({before, after, sides});
    const inventory = targets.map(target => ({blocks: target.blocks, comments: target.comments, frames: target.frames,
        files: target.codeFiles, pages: stable(target.codeFiles.files)}));
    const guard = (wanted: readonly TargetSnapshot[]): void => {
        if (host.vm() !== vm || vm.runtime !== runtime || vm._projectProcessingUniqueId !== generation) fail('project generation changed');
        for (let index = 0; index < targets.length; index++) {
            const target = targets[index], side = sides[index], saved = inventory[index];
            if (host.target(side.targetId) !== target || !target.isOriginal || target.runtime !== runtime || target.blocks !== saved.blocks ||
                target.comments !== saved.comments || target.frames !== saved.frames || target.codeFiles !== saved.files ||
                stable(target.codeFiles.files) !== saved.pages || stable(snapshot(target)) !== stable(wanted[index])) fail('target inventory/snapshot changed');
            const pages = new Set([...Object.values(side.rootPages.before), ...Object.values(side.rootPages.after), ...Object.values(side.frames?.pages ?? {})]);
            if ([...pages].some(page => !host.permitted(side.targetId, page))) fail('page/target locked or permission denied');
        }
        if (dependencyChecks.some(check => !check())) fail('binding identity changed');
    };
    guard(before);
    // Removed native objects leave both live tables; retain them for the shared ticket lifetime.
    const displacedBlocks = subset(targets[1].blocks._blocks, [...displaced]);
    const displacedComments = subset(targets[1].comments, [...displacedNotes]);
    let landing: CrossTargetMoveLanding | undefined;
    const transact = (direction: Direction, adoption: CrossTargetMoveAdoption, ticket?: CrossTargetMoveTicket): CrossTargetMoveTicket => {
        if (ticket && (ticket.plan !== plan || !tickets.has(ticket) || tickets.get(ticket) === direction)) fail('invalid replay ticket');
        const expected = direction === 'forward' ? before : after, wanted = direction === 'forward' ? after : before;
        guard(expected);
        const saved = adoption.capture(), restores: (() => void)[] = [];
        const patch = (object: Any, next: Any): void => {
            const pending: Array<[Any, Any]> = [[object, next]];
            while (pending.length) {
                const [current, wanted] = pending.pop()!, properties = Object.getOwnPropertyDescriptors(current);
                restores.push(() => {for (const key of Object.keys(current)) delete current[key]; Object.defineProperties(current, properties);});
                for (const key of Object.keys(current)) if (!Object.prototype.hasOwnProperty.call(wanted, key)) delete current[key];
                for (const [key, value] of Object.entries(wanted)) {
                    if (current[key] && value && typeof current[key] === 'object' && typeof value === 'object' &&
                        Array.isArray(current[key]) === Array.isArray(value) && current[key] !== value) pending.push([current[key], value]);
                    else current[key] = value;
                }
                if (Array.isArray(current)) current.length = wanted.length;
            }
        };
        try {
            guard(expected); // capture may reenter; authority must still hold before either target swap.
            const liveBlocks = Object.assign({}, targets[0].blocks._blocks, targets[1].blocks._blocks);
            const liveComments = Object.assign({}, targets[0].comments, targets[1].comments);
            for (let index = 0; index < targets.length; index++) {
                const target = targets[index], next = wanted[index];
                const blocks: Record<string, Any> = {}, comments: Record<string, Any> = {};
                for (const [id, value] of Object.entries(next.blocks)) {
                    const current = target.blocks._blocks[id] ?? (moved.includes(id) ? liveBlocks[id] : index === 1 ? displacedBlocks[id] : null);
                    if (current) {if (stable(current) !== stable(value)) patch(current, clone(value)); blocks[id] = current;}
                    else blocks[id] = clone(value);
                }
                for (const [id, value] of Object.entries(next.comments)) {
                    const current = target.comments[id] ?? (oldNotes[id] ? liveComments[id] : index === 1 ? displacedComments[id] : null);
                    if (!current) fail('native comment identity unavailable');
                    if (stable(current) !== stable(value)) patch(current, clone(value)); comments[id] = current;
                }
                patch(target.blocks._blocks, blocks); patch(target.comments, comments);
                if (target.frames?._frames) for (const [id, value] of Object.entries(next.frames)) if (stable(target.frames._frames[id]) !== stable(value)) patch(target.frames._frames[id], clone(value));
                patch(target.blocks._scripts, next.scripts.slice()); patch(target.codeFiles.assign, {...next.assign});
            }
            guard(wanted); adoption.adopt(direction, plan);
            const problem = adoption.verify(direction, plan); if (problem) fail(problem);
            guard(wanted);
            const linked: CrossTargetMoveTicket = ticket ?? Object.freeze({plan, get direction(): Direction {return tickets.get(linked)!;}});
            const previous = ticket && tickets.get(ticket); tickets.set(linked, direction);
            // Ticket installation belongs before the first observer notification, not after land returns.
            // Like publish, this host hook must be nonthrowing; replay is synchronous and shares state.
            if (!ticket) safe(() => host.installTicket?.(linked, forward => {
                if (forward === (linked.direction === 'forward')) return null;
                try {transact(forward ? 'forward' : 'backward', adoption, linked); return null;}
                catch (error) {return error instanceof Error ? error.message : String(error);}
            }));
            try {host.publish(plan, linked);} catch (error) {if (previous) tickets.set(linked, previous); else tickets.delete(linked); throw error;}
            return linked;
        } catch (error) {for (const restore of restores.reverse()) restore(); adoption.restore(saved); throw error;}
    };
    return {plan, land(adoption) {
        if (landing) fail('preparation already landed');
        const ticket = transact('forward', adoption);
        landing = {ticket, replay(forward, replayAdoption = adoption) {
            if (forward === (ticket.direction === 'forward')) return null;
            try {transact(forward ? 'forward' : 'backward', replayAdoption, ticket); return null;}
            catch (error) {return error instanceof Error ? error.message : String(error);}
        }};
        return landing;
    }};
};
