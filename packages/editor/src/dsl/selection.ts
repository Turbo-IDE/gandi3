import {printDsl, type PrintContext} from './printer';
import type {Schema} from './compiler';
import type {BlockTable, CommentTable, FrameTable, VmBlock} from './blocks';

/** Copy whole stacks, including input shadows, without mutating the VM's block table. */
export const printSelectionDsl = (all: BlockTable, rootIds: string[], positions: Record<string, {x: number; y: number}>,
    comments: CommentTable = {}, schema?: Schema, context: PrintContext = {},
    frame?: {title: string; x: number; y: number; width?: number; height?: number;
        color?: string; locked?: boolean; collapsed?: boolean}): string => {
    const selected: BlockTable = {};
    const roots: VmBlock[] = [];
    const visit = (id: string | null | undefined): void => {
        const pending = [id];
        while (pending.length) {
            const next = pending.pop();
            if (!next || selected[next] || !all[next]) continue;
            const block = all[next];
            selected[next] = {...block, fields: {...block.fields}, inputs: {...block.inputs}};
            pending.push(block.next);
            for (const input of Object.values(block.inputs).reverse()) {
                pending.push(input.shadow, input.block);
            }
        }
    };
    for (const id of rootIds) {
        if (!all[id] || selected[id] || all[id].shadow) continue;
        visit(id);
        roots.push(selected[id]);
    }
    if (!roots.length) return '';
    const originX = frame?.x ?? Math.min(...roots.map(root => positions[root.id]?.x ?? root.x ?? 0));
    const originY = frame?.y ?? Math.min(...roots.map(root => positions[root.id]?.y ?? root.y ?? 0));
    for (const root of roots) {
        root.parent = null;
        root.topLevel = true;
        root.x = (positions[root.id]?.x ?? root.x ?? 0) - originX;
        root.y = (positions[root.id]?.y ?? root.y ?? 0) - originY;
    }
    const ids = new Set(Object.values(selected).flatMap(block =>
        Object.values(block.fields).map(field => field.id).filter((id): id is string => typeof id === 'string')));
    const relevant = (variables: PrintContext['stage']): NonNullable<PrintContext['stage']> =>
        (variables ?? []).filter(variable => ids.has(variable.id));
    const selectedComments = Object.fromEntries(Object.entries(comments).filter(([, note]) =>
        !!note.blockId && !!selected[note.blockId]));
    const frames: FrameTable = frame ? {selection: {id: 'selection', title: frame.title, blocks: roots.map(root => root.id),
        x: 0, y: 0, width: frame.width ?? 400, height: frame.height ?? 300,
        color: frame.color, locked: frame.locked, collapsed: frame.collapsed}} : {};
    return printDsl(selected, false, selectedComments, frames, schema, {
        stage: relevant(context.stage), sprite: relevant(context.sprite)
    });
};
