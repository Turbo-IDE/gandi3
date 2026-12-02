/**
 * Alt external drops are MOVEs, never snippet copies followed by two flush jobs.
 * Capture runs before unplug; commit runs ONLY after core restored and drained Events.
 * No default writer: PageDoc's per-segment flush cannot atomically transfer identities
 * across scripts or link two Monaco undo stacks. Unsupported hosts refuse unchanged.
 */
import type {BlockTable, CommentTable, FrameTable, VmBlock} from '@/dsl/blocks';
import type {BlockSpec, Schema} from '@/dsl/compiler';
import {dynamicShape, isCallbackSlot, variadicOf} from '@/dsl/dynamic';
import * as engineHost from '@/vm/engine';
import {canApplyCode} from './collaboration';
import {declarationSignature} from './source';
import type {PageDoc} from './pageDoc';

// Blockly and VM host objects have no shared public structural type.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any;
const {targetById} = engineHost;
export interface MoveInsertion {start: number; end: number; text: string}
export interface MoveSnapshot {
    blocks: BlockTable; comments: CommentTable; frames: FrameTable;
    scripts: string[]; assign: Record<string, string>;
}
export interface MoveToken {readonly sourceTargetId: string; readonly sourcePageId: string; readonly blockId: string}
export type MoveResult = {ok: true} | {ok: false; error: string};
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item) ?
        Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const freeze = <T,>(value: T): T => {
    const pending: Host[] = [value];
    while (pending.length) {
        const item = pending.pop();
        if (!item || typeof item !== 'object' || Object.isFrozen(item)) continue;
        pending.push(...Object.values(item)); Object.freeze(item);
    }
    return value;
};
const snapshotOf = (target: Host): MoveSnapshot => clone({blocks: target.blocks._blocks,
    comments: target.comments ?? {}, frames: target.frames?._frames ?? {},
    scripts: target.blocks._scripts ?? [], assign: target.codeFiles?.assign ?? {}});
interface MoveContext {vm: Host; runtime: Host; generation: unknown}
// Offline planner/test hosts may omit engine entirely. Once a real engine exists,
// missing VM/runtime/generation or a non-original target is never authority.
const moveContext = (): MoveContext | null => {
    const engine = engineHost.engine;
    if (engine === undefined) return null;
    const vm = engine?.vm, runtime = vm?.runtime;
    if (!vm || !runtime || !Number.isFinite(vm._projectProcessingUniqueId)) throw new Error('move-context-unavailable');
    return {vm, runtime, generation: vm._projectProcessingUniqueId};
};
const contextMatches = (context: MoveContext | null, target: Host): boolean => {
    const current = moveContext();
    return context === null ? current === null : !!current && current.vm === context.vm &&
        current.runtime === context.runtime && current.generation === context.generation &&
        target?.isOriginal === true && target.runtime === context.runtime;
};
interface Captured {target: Host; context: MoveContext | null; workspace: Host; viewId: string;
    snapshot: MoveSnapshot; signature: string; declarations: string}
const sourceMatches = (token: MoveToken, saved: Captured): boolean =>
    targetById(token.sourceTargetId) === saved.target && contextMatches(saved.context, saved.target) &&
    saved.workspace.documentId === token.sourceTargetId && saved.workspace.viewId === saved.viewId &&
    (saved.workspace.__collabPage === undefined || saved.workspace.__collabPage === token.sourcePageId) &&
    declarationSignature(token.sourceTargetId) === saved.declarations;
const captured = new WeakMap<MoveToken, Captured>();
const restoringMoves = new Set<MoveToken>();
/** Ignore the temporary unplug projection until the source has been strictly restored. */
export const isRestoringCodeMoveSource = (targetId: string, pageId: string): boolean =>
    [...restoringMoves].some(token => token.sourceTargetId === targetId && token.sourcePageId === pageId);
/** A latched external move restores its source before one atomic ownership commit. */
export const isRestoringCodeMove = (targetId: string, pageId: string, blockId: string): boolean =>
    [...restoringMoves].some(token => token.sourceTargetId === targetId && token.sourcePageId === pageId && token.blockId === blockId);

/** Opaque single-use identity; source authority is never inferred from editingTarget. */
export const captureMove = (block: Host): MoveToken | null => {
    try {
        const ws = block?.workspace;
        if (!ws || ws.isFlyout || ws.options?.readOnly || typeof ws.documentId !== 'string' || typeof block.id !== 'string') return null;
        const targetId = ws.documentId;
        const prefix = `${targetId}/`;
        const pageId = ws.__collabPage ?? (typeof ws.viewId === 'string' && ws.viewId.startsWith(prefix) ? ws.viewId.slice(prefix.length) : null);
        if (typeof pageId !== 'string' || !pageId || !canApplyCode(targetId, pageId)) return null;
        const target = targetById(targetId) as Host;
        const context = moveContext();
        if (!contextMatches(context, target)) return null;
        const live = target?.blocks?._blocks?.[block.id];
        if (!live || live.shadow || ws.getBlockById?.(block.id) !== block) return null;
        const snapshot = freeze(snapshotOf(target));
        const token: MoveToken = Object.freeze({sourceTargetId: targetId, sourcePageId: pageId, blockId: block.id});
        restoringMoves.add(token);
        captured.set(token, {target, context, workspace: ws, viewId: ws.viewId, snapshot, signature: stable(snapshot),
            declarations: declarationSignature(targetId)});
        return token;
    } catch { return null; }
};

export interface MoveRequest {
    readonly token: MoveToken;
    readonly expected: MoveSnapshot;
    readonly destination: PageDoc;
    readonly insertion: Readonly<MoveInsertion>;
    readonly destinationText: string;
    readonly destinationVersion: number;
}
/**
 * Mandatory all-or-nothing backend contract. prepare is read-only, synchronous,
 * compiles the source/destination UNION with their full identifier/procedure context,
 * and rejects unsupported shapes, missing declarations and lossy round trips.
 * stage silently stages BOTH VM and models (suspending PageDoc flush/watchers),
 * preserving original objects for rollback. verify checks graph/comments/IDs/model
 * text before any publication. rollback restores VM AND model/table/undo metadata.
 * publish must be non-throwing and install ONE linked undo/redo transaction before
 * releasing suppression/emitting events. Undo rechecks both locks and expected
 * snapshots; it must not run two independent PageDoc flushes. No async adapters.
 */
export interface PreparedMove {
    /** stage performs all verification and authority checks inside the VM landing
     * boundary before emitting, including VM/runtime/project generation and original
     * source/destination target identities. No fallible work may follow successful stage. */
    verifiedDuringStage?: boolean;
    stage(): void;
    verify(): string | null;
    rollback(): void;
    publish(): void;
}
export interface MoveBackend {prepare(request: MoveRequest): PreparedMove | string}
const backends = new WeakMap<PageDoc, MoveBackend>();
/** Scope adapters to a document; disposing an older adapter cannot remove a newer one. */
export const registerMoveBackend = (doc: PageDoc, backend: MoveBackend): (() => void) => {
    backends.set(doc, backend);
    return () => {if (backends.get(doc) === backend) backends.delete(doc);};
};

/** Absolute offsets refer to the UNEDITED destination model. Never insert a snippet first. */
export const commitMove = (token: MoveToken | null, destinationDoc: PageDoc, insertion: MoveInsertion): MoveResult => {
    const fail = (error: string): MoveResult => ({ok: false, error});
    const saved = token && captured.get(token);
    if (!saved || !token) return fail('move-token-invalid');
    captured.delete(token); restoringMoves.delete(token); // A rejected/stale drop cannot be retried against a different target.
    try {
        const target = targetById(token.sourceTargetId);
        if (!sourceMatches(token, saved) || stable(snapshotOf(target)) !== saved.signature) {
            return fail('move-source-not-restored-or-changed');
        }
        const restored = saved.workspace.getBlockById?.(token.blockId);
        if (!restored || restored.workspace !== saved.workspace ||
            (restored.getParent?.()?.id ?? null) !== (saved.snapshot.blocks[token.blockId].parent ?? null)) {
            return fail('move-workspace-not-restored');
        }
        if (!canApplyCode(token.sourceTargetId, token.sourcePageId) ||
            !canApplyCode(destinationDoc.targetId, destinationDoc.pageId)) return fail('move-locked');
        if (destinationDoc.model.isDisposed() || destinationDoc.broken || destinationDoc.status().phase !== 'synced') return fail('move-destination-not-synced');
        const text = destinationDoc.model.getValue();
        if (!Number.isSafeInteger(insertion.start) || !Number.isSafeInteger(insertion.end) || insertion.start < 0 ||
            insertion.end < insertion.start || insertion.end > text.length || typeof insertion.text !== 'string' || !insertion.text.trim()) {
            return fail('move-insertion-invalid');
        }
        const backend = backends.get(destinationDoc);
        if (!backend) return fail('move-atomic-backend-unavailable');
        const destinationTargetId = destinationDoc.targetId, destinationPageId = destinationDoc.pageId;
        const destinationTarget = targetById(destinationTargetId);
        if (!destinationTarget || !contextMatches(saved.context, destinationTarget)) return fail('move-destination-context-changed');
        const version = destinationDoc.model.getVersionId();
        const prepared = backend.prepare(Object.freeze({token, expected: saved.snapshot, destination: destinationDoc,
            insertion: Object.freeze({...insertion}), destinationText: text, destinationVersion: version}));
        if (typeof prepared === 'string') return fail(prepared);
        // Preparation cannot authorize a stale model or changes to source/permissions.
        if (!sourceMatches(token, saved) || stable(snapshotOf(target)) !== saved.signature ||
            destinationDoc.targetId !== destinationTargetId || destinationDoc.pageId !== destinationPageId ||
            targetById(destinationTargetId) !== destinationTarget || !contextMatches(saved.context, destinationTarget) ||
            destinationDoc.model.getVersionId() !== version ||
            !canApplyCode(token.sourceTargetId, token.sourcePageId) || !canApplyCode(destinationDoc.targetId, destinationDoc.pageId)) {
            return fail('move-changed-during-prepare');
        }
        try {
            prepared.stage();
            if (!prepared.verifiedDuringStage) {
                const error = prepared.verify();
                if (error) throw new Error(error);
                if (!canApplyCode(token.sourceTargetId, token.sourcePageId) || !canApplyCode(destinationDoc.targetId, destinationDoc.pageId)) throw new Error('move-locked');
            }
            prepared.publish();
            return {ok: true};
        } catch (error) {
            try {prepared.rollback();} catch {return fail('move-backend-rollback-failed');}
            return fail(error instanceof Error ? error.message : 'move-commit-failed');
        }
    } catch (error) {return fail(error instanceof Error ? error.message : 'move-commit-failed');}
};

/** Restore only coordinate keys proven to have been fabricated by the queued unplug Move. */
export const restoreMoveSource = (token: MoveToken | null, block: Host,
    detachedCoordinate?: {x: number; y: number} | null): boolean => {
    const saved = token && captured.get(token);
    if (!saved || !token) return false;
    try {
        const target = targetById(token.sourceTargetId) as Host;
        if (!sourceMatches(token, saved) || block !== saved.workspace.getBlockById?.(token.blockId) ||
            block.workspace !== saved.workspace ||
            (block.getParent?.()?.id ?? null) !== (saved.snapshot.blocks[token.blockId].parent ?? null) ||
            !canApplyCode(token.sourceTargetId, token.sourcePageId)) return false;
        const current = snapshotOf(target);
        if (stable(current) === saved.signature) return true;
        const original = saved.snapshot.blocks[token.blockId];
        const live = target.blocks._blocks[token.blockId];
        if (!original.parent || !detachedCoordinate ||
            live.x !== detachedCoordinate.x || live.y !== detachedCoordinate.y) return false;
        const candidate = current.blocks[token.blockId];
        for (const key of ['x', 'y']) {
            if (Object.prototype.hasOwnProperty.call(original, key)) candidate[key] = original[key];
            else delete candidate[key];
        }
        // Any remote graph, ownership, comment or unrelated coordinate change remains a refusal.
        if (stable(current) !== saved.signature) return false;
        for (const key of ['x', 'y']) {
            if (Object.prototype.hasOwnProperty.call(original, key)) live[key] = original[key];
            else delete live[key];
        }
        return stable(snapshotOf(target)) === saved.signature;
    } catch {return false;}
};

/** Explicit cancellation releases capture memory without editing either representation. */
export const cancelMove = (token: MoveToken | null): void => {
    if (token) {captured.delete(token); restoringMoves.delete(token);}
};

/**
 * Lossless same-target union planner for a statement suffix/hat into a next/body
 * socket. Not a DSL-offset mapper: the backend must compile/verify that the text
 * insertion means THIS socket before using it. Reporter replacement requires a
 * separate proven detach/shadow policy and is deliberately refused here.
 */
export const planStatementMove = (before: MoveSnapshot, blockId: string, destination:
    {parentId: string | null; input?: string; pageId: string}): MoveSnapshot => {
    const next = clone(before), all = next.blocks, root = all[blockId];
    if (!root || root.shadow) throw new Error('move-root-invalid');
    const ids = new Set<string>(), pending = [blockId];
    while (pending.length) {
        const id = pending.pop()!;
        if (ids.has(id)) continue;
        const block = all[id];
        if (!block) throw new Error('move-dangling-reference');
        ids.add(id);
        if (block.next) pending.push(block.next);
        for (const input of Object.values(block.inputs)) for (const child of [input.block, input.shadow]) if (child) pending.push(child);
    }
    if (destination.parentId && ids.has(destination.parentId)) throw new Error('move-into-own-subtree');
    // A shared/dangling graph is not a tree: moving it would silently steal data.
    const incoming: Array<{owner: string; child: string}> = [];
    for (const block of Object.values(all)) {
        for (const child of [block.next, ...Object.values(block.inputs).flatMap(input => [input.block, input.shadow])]) {
            if (child && ids.has(child) && !ids.has(block.id)) incoming.push({owner: block.id, child});
        }
    }
    if (incoming.length !== (root.parent ? 1 : 0) || incoming.some(edge => edge.owner !== root.parent || edge.child !== blockId)) {
        throw new Error('move-shared-or-invalid-parent');
    }
    if (root.parent && !all[root.parent]) throw new Error('move-parent-missing');
    // Refuse reporter/value detach: its shadow restoration is shape-specific.
    const sourceParent = root.parent ? all[root.parent] : null;
    if (sourceParent) {
        if (sourceParent.next === blockId) sourceParent.next = null;
        else {
            const slot = Object.values(sourceParent.inputs).find(input => input.block === blockId);
            if (!slot || slot.shadow) throw new Error('move-source-socket-unsupported');
            slot.block = null;
        }
    }
    const parent = destination.parentId ? all[destination.parentId] : null;
    if (destination.parentId && !parent) throw new Error('move-destination-missing');
    let following: string | null = null;
    if (parent) {
        if (destination.input) {
            const slot = parent.inputs[destination.input];
            if (!slot || slot.shadow) throw new Error('move-destination-socket-unsupported');
            following = slot.block; slot.block = blockId;
        } else {following = parent.next ?? null; parent.next = blockId;}
    }
    root.parent = parent?.id ?? null; root.topLevel = !parent;
    if (following) {
        const seen = new Set<string>(); let tail = root;
        while (tail.next) {
            if (seen.has(tail.id)) throw new Error('move-cycle');
            seen.add(tail.id); tail = all[tail.next];
            if (!tail) throw new Error('move-dangling-reference');
        }
        if (ids.has(following) || !all[following]) throw new Error('move-invalid-following');
        tail.next = following; all[following].parent = tail.id;
    }
    next.scripts = before.scripts.filter(id => id !== blockId);
    if (!parent) next.scripts.push(blockId);
    delete next.assign[blockId];
    if (!parent) next.assign[blockId] = destination.pageId;
    for (const frame of Object.values(next.frames)) frame.blocks = frame.blocks.filter(id => id !== blockId);
    return next;
};

export interface ExpressionSocketProof {
    type: 'number' | 'string' | 'boolean' | 'stack';
    /** Explicit absence policy, not an inference from a socket name or shape. */
    nullable: boolean;
    binder?: boolean;
}
export interface ExpressionMoveOptions {
    schema: Schema;
    /** For mutation-defined procedure arguments / extension sockets not in schema.
     * Return a reason string to refuse. The proof must describe the actual owner. */
    resolveInput?: (owner: VmBlock, input: string, snapshot: MoveSnapshot) => ExpressionSocketProof | string;
    resolveShape?: (block: VmBlock, snapshot: MoveSnapshot) => 'reporter' | 'boolean' | string;
}
export interface ExpressionMoveDestination {parentId: string; input: string; pageId: string}
export interface ExpressionMovePlan {
    before: MoveSnapshot;
    after: MoveSnapshot;
    source: {parentId: string | null; input: string | null};
    destination: ExpressionMoveDestination;
    removedBlockIds: string[];
    removedCommentIds: string[];
}

/** Pure full-target planner; throws a stable move-* reason before changing anything.
 * Backend integration: map the compiled replacement expression to its EXACT owner
 * id/input name (not a guessed input or a text offset), then use plan.after for the
 * existing atomic stage/verify/publish contract and plan.before for linked undo.
 * Schema must include the source, destination and all target pages; resolvers are
 * read-only proofs for mutation-dependent shapes, never authorization to copy IDs.
 */
export const planExpressionMove = (before: MoveSnapshot, blockId: string,
    destination: ExpressionMoveDestination, options: ExpressionMoveOptions): ExpressionMovePlan => {
    const refuse = (reason: string): never => {throw new Error(reason);};
    if (!options?.schema) refuse('move-schema-missing');
    const all = before.blocks;
    if (!all || !before.comments || !before.frames || !Array.isArray(before.scripts) || !before.assign) refuse('move-snapshot-invalid');
    const own = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);
    const get = (id: string): VmBlock => own(all, id) && all[id] || refuse('move-dangling-reference');
    const root = get(blockId);
    if (root.shadow) refuse('move-root-invalid');
    if (!destination.parentId || !destination.input || !destination.pageId) refuse('move-destination-invalid');
    const parent = get(destination.parentId);
    const edges = new Map<string, string[]>(), incoming = new Map<string, {owner: string; input: string | null; shadow: boolean}>();
    // Active shadow == fallback is ONE edge, not a shared subtree. Every other
    // duplicate edge, including two different slots on one owner, is unsafe.
    for (const [id, block] of Object.entries(all)) {
        if (!block || block.id !== id || !block.inputs || !block.fields) refuse('move-block-data-invalid');
        const children: string[] = [];
        const edge = (child: string | null | undefined, input: string | null, shadow: boolean): void => {
            if (child == null) return;
            if (typeof child !== 'string' || !child) refuse('move-reference-invalid');
            const target = get(child);
            if (incoming.has(child)) refuse('move-shared-or-invalid-parent');
            if ((target.parent ?? null) !== id || target.topLevel === true || (shadow && !target.shadow)) refuse('move-shared-or-invalid-parent');
            incoming.set(child, {owner: id, input, shadow}); children.push(child);
        };
        edge(block.next, null, false);
        for (const [name, slot] of Object.entries(block.inputs)) {
            if (!slot || slot.name !== name || !own(slot, 'block') || !own(slot, 'shadow')) refuse('move-input-data-invalid');
            edge(slot.block, name, slot.block === slot.shadow && slot.shadow !== null);
            if (slot.shadow !== slot.block) edge(slot.shadow, name, true);
        }
        edges.set(id, children);
    }
    // Kahn traversal is finite even for cycles and validates the entire target,
    // including hidden fallbacks and pages not presently mounted in Blockly.
    const ready = Object.keys(all).filter(id => !incoming.has(id)), queue = [...ready];
    for (let i = 0; i < queue.length; i++) for (const child of edges.get(queue[i])!) queue.push(child);
    if (queue.length !== Object.keys(all).length) refuse('move-cycle');
    const scripts = new Set(before.scripts);
    if (scripts.size !== before.scripts.length || before.scripts.some(id => !own(all, id) || incoming.has(id) || all[id].shadow)) refuse('move-scripts-invalid');
    for (const id of ready) if (all[id].parent != null || all[id].shadow || !scripts.has(id)) refuse('move-orphan-or-invalid-root');
    const subtree = (id: string): Set<string> => {
        const ids = new Set<string>(), pending = [id];
        while (pending.length) {const child = pending.pop()!; ids.add(child); for (const descendant of edges.get(child)!) pending.push(descendant);}
        return ids;
    };
    for (const [id, comment] of Object.entries(before.comments)) {
        if (!comment || comment.id !== id || (comment.blockId != null && !own(all, comment.blockId))) refuse('move-comment-data-invalid');
    }
    for (const block of Object.values(all)) {
        if (block.comment != null && (typeof block.comment !== 'string' || !own(before.comments, block.comment) ||
            before.comments[block.comment].blockId !== block.id)) refuse('move-comment-data-invalid');
    }
    for (const frame of Object.values(before.frames)) if (!frame || !Array.isArray(frame.blocks)) refuse('move-frame-data-invalid');
    const moved = subtree(blockId);
    if (moved.has(parent.id)) refuse('move-into-own-subtree');
    const specOf = (block: VmBlock): BlockSpec => {
        const schema = options?.schema;
        const spec = schema && own(schema, block.opcode) && schema[block.opcode];
        if (!spec || !spec.inputs || !spec.fields) return refuse('move-schema-missing');
        // dynamicShape expands in loops. Refuse unbounded / huge declarations
        // before calling it, rather than letting corrupt mutation allocate forever.
        const groups = variadicOf(block.opcode, spec);
        if (groups?.some(group => !Number.isSafeInteger(group.max) || group.max < 0 || group.max > 10000 ||
            !Number.isSafeInteger(group.min) || !Number.isSafeInteger(group.start) || group.min < 0 ||
            group.start < group.min || group.start > group.max || !Array.isArray(group.slots) || !group.slots.length ||
            group.slots.some(slot => typeof slot.name !== 'string' || !slot.name ||
                (slot.stride !== undefined && (!Number.isSafeInteger(slot.stride) || slot.stride <= 0))))) refuse('move-dynamic-schema-unbounded');
        if (block.mutation?.argtypes !== undefined && (!groups?.some(group => group.types?.length) ||
            typeof block.mutation.argtypes !== 'string' || !/^[snb]*$/.test(block.mutation.argtypes))) refuse('move-dynamic-mutation-invalid');
        // dynamicShape does not interpret this extension-specific per-slot type
        // vector. The caller must supply an exact socket resolver rather than
        // treating the group's static default as proof of the current type.
        if (block.mutation?.dynamicargtypes !== undefined) refuse('move-dynamic-socket-proof-required');
        for (const group of groups ?? []) {
            const raw = block.mutation?.[group.mutation.count === 'dynargs' ? 'dynamicargids' : group.mutation.count];
            if (raw === undefined) continue;
            if (group.mutation.count === 'dynargs') {
                let ids: unknown;
                try {ids = typeof raw === 'string' ? JSON.parse(raw) : raw;} catch {return refuse('move-dynamic-mutation-invalid');}
                if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) refuse('move-dynamic-mutation-invalid');
            } else if (String(raw).split(';').some(part => !/^\d+$/.test(part) || !Number.isSafeInteger(Number(part)))) refuse('move-dynamic-mutation-invalid');
        }
        const dynamic = dynamicShape(block.opcode, spec, Object.keys(block.inputs), block);
        if (dynamic?.error) refuse('move-dynamic-shape-invalid');
        return dynamic?.spec ?? spec;
    };
    const shapeOf = (block: VmBlock): 'reporter' | 'boolean' => {
        if (block.opcode === 'procedures_definition' || block.opcode === 'procedures_prototype' ||
            block.opcode === 'ccw_hat_parameter') refuse('move-procedure-binder-unsupported');
        let shape: string;
        if (options.resolveShape) shape = options.resolveShape(block, before);
        else if (block.opcode === 'procedures_call' || block.opcode === 'procedures_call_with_return') {
            const mutation = block.mutation;
            const type = mutation?.returntype ?? (mutation?.isreporter === true || mutation?.isreporter === 'true' ? 'string' : undefined);
            shape = type === 'boolean' ? 'boolean' : type === 'string' ? 'reporter' : 'move-procedure-return-unknown';
        } else shape = specOf(block).shape;
        if (shape !== 'reporter' && shape !== 'boolean') return refuse(shape.startsWith('move-') ? shape : 'move-expression-shape-unsupported');
        if (block.next != null) refuse('move-expression-next-unsupported');
        return shape;
    };
    const socketOf = (owner: VmBlock, name: string): ExpressionSocketProof => {
        let proof: ExpressionSocketProof | string;
        if (options.resolveInput) proof = options.resolveInput(owner, name, before);
        else {
            const spec = specOf(owner), input = own(spec.inputs, name) && spec.inputs[name];
            if (!input) return refuse('move-socket-schema-missing');
            proof = {type: input.type, nullable: input.required === false, binder: isCallbackSlot(input)};
        }
        if (typeof proof === 'string') return refuse(proof);
        if (!proof || !['number', 'string', 'boolean', 'stack'].includes(proof.type) || typeof proof.nullable !== 'boolean') refuse('move-socket-proof-invalid');
        if (proof.binder || owner.opcode === 'procedures_definition' || owner.opcode === 'procedures_prototype') refuse('move-procedure-binder-unsupported');
        if (proof.type === 'stack') refuse('move-expression-socket-unsupported');
        return proof;
    };
    const fits = (shape: 'reporter' | 'boolean', socket: ExpressionSocketProof): void => {
        if (socket.type === 'boolean' && shape !== 'boolean') refuse('move-expression-shape-incompatible');
    };
    const fallbackFits = (id: string | null, proof: ExpressionSocketProof): void => {
        if (!id) return;
        const shape = specOf(get(id)).shape;
        if (!['shadow', 'reporter', 'boolean'].includes(shape) || (proof.type === 'boolean' && shape !== 'boolean')) refuse('move-fallback-shape-incompatible');
    };
    const shape = shapeOf(root), sourceEdge = incoming.get(blockId);
    let sourceInput: string | null = null;
    if (sourceEdge) {
        if (sourceEdge.shadow || sourceEdge.input === null) refuse('move-source-socket-unsupported');
        const inputName = sourceEdge.input ?? refuse('move-source-socket-unsupported');
        sourceInput = inputName;
        const owner = get(sourceEdge.owner), slot = owner.inputs[inputName], proof = socketOf(owner, inputName);
        fits(shape, proof);
        fallbackFits(slot.shadow, proof);
        if (slot.block !== blockId || slot.shadow === blockId) refuse('move-source-shadow-unsupported');
        if (!slot.shadow && !proof.nullable) refuse('move-source-socket-not-nullable');
    }
    const slot = (own(parent.inputs, destination.input) ? parent.inputs[destination.input] : undefined) ?? refuse('move-destination-socket-missing');
    if (sourceEdge?.owner === parent.id && sourceInput === destination.input) refuse('move-same-socket');
    const destinationProof = socketOf(parent, destination.input);
    fits(shape, destinationProof); fallbackFits(slot.shadow, destinationProof);
    const removed = slot.block && slot.block !== slot.shadow ? subtree(slot.block) : new Set<string>();
    if ([...removed].some(id => moved.has(id)) || removed.has(sourceEdge?.owner ?? '')) refuse('move-overlapping-subtrees');
    const after = clone(before);
    if (sourceEdge && sourceInput) {
        const sourceSlot = after.blocks[sourceEdge.owner].inputs[sourceInput];
        sourceSlot.block = sourceSlot.shadow; // Restore EXACT hidden fallback ID/value.
    }
    after.blocks[parent.id].inputs[destination.input].block = blockId;
    after.blocks[blockId].parent = parent.id; after.blocks[blockId].topLevel = false;
    for (const id of removed) delete after.blocks[id];
    const removedComments: string[] = [];
    for (const [id, comment] of Object.entries(before.comments)) {
        if (comment.blockId && removed.has(comment.blockId)) {removedComments.push(id); delete after.comments[id];}
    }
    after.scripts = after.scripts.filter(id => id !== blockId && !removed.has(id));
    delete after.assign[blockId];
    for (const id of removed) delete after.assign[id];
    for (const frame of Object.values(after.frames)) frame.blocks = frame.blocks.filter(id => id !== blockId && !removed.has(id));
    return {before: clone(before), after, source: {parentId: sourceEdge?.owner ?? null, input: sourceInput},
        destination: {...destination}, removedBlockIds: [...removed], removedCommentIds: removedComments};
};
