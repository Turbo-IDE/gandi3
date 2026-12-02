/** Pure pair-target identity transfer. Context authority is ID-based, never name remapping. */
import type {CheckSource} from '@/dsl/selfcheck';
import {dynamicShape, isCallbackSlot} from '@/dsl/dynamic';
import {planExpressionMove, planStatementMove, type MoveSnapshot} from './moveTransaction';

export interface TargetMovePair {source: MoveSnapshot; destination: MoveSnapshot}
export interface TargetMoveSocket {parentId: string | null; input?: string; pageId: string}
export interface TargetMovePlan {before: TargetMovePair; after: TargetMovePair; movedIds: string[]}
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const entries = (value: unknown): Array<{id: string; type: string}> => typeof value === 'string' ? [{id: value, type: 'variable'}] :
    Array.isArray(value) ? value.flatMap(entries) : value && typeof value === 'object' && 'id' in value ? [value as {id: string; type: string}] : [];

export const planTargetMove = (before: TargetMovePair, blockId: string, socket: TargetMoveSocket,
    contexts: {source: CheckSource; destination: CheckSource}, expression = false): TargetMovePlan => {
    const fail = (reason: string): never => {throw new Error(reason);};
    const moved = new Set<string>(), pending = [blockId];
    while (pending.length) {
        const id = pending.pop()!;
        if (moved.has(id)) continue;
        const block = before.source.blocks[id];
        if (!block) fail('move-dangling-reference');
        moved.add(id);
        if (block.next) pending.push(block.next);
        for (const slot of Object.values(block.inputs)) for (const child of [slot.block, slot.shadow]) if (child) pending.push(child);
    }
    for (const table of ['blocks', 'comments', 'frames'] as const) {
        if (Object.keys(before.source[table]).some(id => Object.prototype.hasOwnProperty.call(before.destination[table], id))) fail('move-target-identity-collision');
    }
    const stage = (source: CheckSource, id: string, type: string): boolean =>
        Object.values(source.compile?.variables?.stage ?? {}).some(value => entries(value).some(item => item.id === id && item.type === type));
    const local = (source: CheckSource, id: string): boolean =>
        Object.values(source.compile?.variables?.self ?? {}).some(value => entries(value).some(item => item.id === id));
    for (const id of moved) {
        const block = before.source.blocks[id];
        if (/^(?:procedures_|argument_reporter_|ccw_hat_parameter)/.test(block.opcode)) fail('move-target-procedure-or-binder-unsupported');
        const sourceSpec = contexts.source.schema?.[block.opcode], destinationSpec = contexts.destination.schema?.[block.opcode];
        if (!sourceSpec || !destinationSpec || JSON.stringify(sourceSpec) !== JSON.stringify(destinationSpec)) fail('move-target-schema-mismatch');
        const shape = dynamicShape(block.opcode, sourceSpec!, Object.keys(block.inputs), block);
        if (shape?.error || Object.values((shape?.spec ?? sourceSpec!).inputs).some(isCallbackSlot)) fail('move-target-binder-unsupported');
        for (const [name, field] of Object.entries(block.fields)) {
            if (name === 'VARIABLE' || name === 'LIST') {
                const type = name === 'LIST' ? 'list' : 'variable';
                if (!field.id || local(contexts.source, field.id) || local(contexts.destination, field.id) ||
                    !stage(contexts.source, field.id, type) || !stage(contexts.destination, field.id, type)) fail('move-target-local-variable-unsupported');
            } else if (field.id) fail('move-target-field-identity-unsupported');
        }
    }
    // Disjoint graph IDs permit existing exact tree/shadow policies to prove the union;
    // afterwards ownership is split by original target identity, not by page names.
    const union: MoveSnapshot = {blocks: {...clone(before.source.blocks), ...clone(before.destination.blocks)},
        comments: {...clone(before.source.comments), ...clone(before.destination.comments)},
        frames: {...clone(before.source.frames), ...clone(before.destination.frames)},
        scripts: [...before.source.scripts, ...before.destination.scripts], assign: {...before.source.assign, ...before.destination.assign}};
    if (!expression && socket.parentId) {
        const parent = before.destination.blocks[socket.parentId];
        if (!parent) fail('move-destination-missing');
        if (socket.input) {
            const spec = contexts.destination.schema?.[parent.opcode];
            const input = spec && (dynamicShape(parent.opcode, spec, Object.keys(parent.inputs), parent)?.spec ?? spec).inputs[socket.input];
            if (!input || input.type !== 'stack' || isCallbackSlot(input)) fail('move-target-stack-socket-unsupported');
        }
    }
    const afterUnion = expression ? planExpressionMove(union, blockId,
        {parentId: socket.parentId ?? fail('move-expression-destination-missing'), input: socket.input ?? fail('move-expression-destination-missing'), pageId: socket.pageId},
        {schema: contexts.destination.schema!}).after : planStatementMove(union, blockId, socket);
    const source = clone(before.source), destination = clone(before.destination);
    source.blocks = {}; destination.blocks = {}; source.comments = {}; destination.comments = {};
    for (const [id, block] of Object.entries(afterUnion.blocks)) (moved.has(id) || !before.source.blocks[id] ? destination.blocks : source.blocks)[id] = block;
    for (const [id, comment] of Object.entries(afterUnion.comments)) (comment.blockId && moved.has(comment.blockId) || !before.source.comments[id] ? destination.comments : source.comments)[id] = comment;
    source.scripts = before.source.scripts.filter(id => !moved.has(id));
    destination.scripts = afterUnion.scripts.filter(id => !!destination.blocks[id]);
    for (const id of moved) delete source.assign[id];
    for (const id of Object.keys(destination.assign)) if (before.destination.blocks[id] && !destination.blocks[id]) delete destination.assign[id];
    if (!socket.parentId) destination.assign[blockId] = socket.pageId;
    for (const frame of Object.values(source.frames)) frame.blocks = frame.blocks.filter(id => !moved.has(id));
    for (const frame of Object.values(destination.frames)) frame.blocks = frame.blocks.filter(id => !!destination.blocks[id]);
    return {before: clone(before), after: {source, destination}, movedIds: [...moved]};
};
