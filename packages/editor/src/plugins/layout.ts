import type {DockLayout, DockNode, FloatingWindow} from '@/dock/model';
import {PluginApiError, requireFinite, snapshot} from './lifecycle';

/** Validate untrusted plugin layouts before passing them into the React dock tree. */
export const validateLayout = (input: DockLayout): DockLayout => {
    const fail = (message: string): never => { throw new PluginApiError('INVALID_LAYOUT', message); };
    if (!input || !input.root || !Array.isArray(input.floating) || !Array.isArray(input.hidden)) fail('Missing layout fields');
    const ids = new Set<string>();
    const panels = new Set<string>();
    const id = (value: string): void => {
        if (typeof value !== 'string' || !value || ids.has(value)) fail('Node/window IDs must be nonempty and unique');
        ids.add(value);
    };
    const group = (list: string[], active: string, empty: boolean): void => {
        if (!Array.isArray(list) || (!empty && list.length === 0)) fail('Invalid panel group');
        for (const p of list) {
            if (typeof p !== 'string' || !p || panels.has(p)) fail('Panels must occur exactly once');
            panels.add(p);
        }
        if (list.length && !list.includes(active)) fail('Active panel must belong to group');
    };
    const stack: Array<{node: DockNode; depth: number}> = [{node: input.root, depth: 0}];
    let count = 0;
    while (stack.length) {
        const {node, depth} = stack.pop()!;
        if (!node || depth > 64 || ++count > 4096) fail('Layout is too deep/large or cyclic');
        id(node.id);
        if (node.kind === 'group') group(node.panels, node.active, true);
        else if (node.kind === 'split') {
            if (!['row', 'column'].includes(node.direction) || !Array.isArray(node.children) || node.children.length < 2 ||
                !Array.isArray(node.weights) || node.weights.length !== node.children.length ||
                node.weights.some(w => !Number.isFinite(w) || w <= 0) ||
                Math.abs(node.weights.reduce((a, b) => a + b, 0) - 1) > 0.0001) fail('Invalid split weights/children');
            stack.push(...node.children.map(child => ({node: child, depth: depth + 1})));
        } else fail('Unknown layout node kind');
    }
    for (const w of input.floating) {
        id(w.id);
        group(w.panels, w.active, false);
        for (const key of ['x', 'y', 'z'] as const) requireFinite(w[key], key);
        requireFinite(w.width, 'width', 1); requireFinite(w.height, 'height', 1);
        if (w.restore) {
            for (const key of ['x', 'y', 'width', 'height'] as const) requireFinite(w.restore[key], `restore.${key}`, key === 'width' || key === 'height' ? 1 : -Infinity);
        }
        if (w.snap && !['fill', 'left', 'right'].includes(w.snap)) fail('Invalid snap edge');
    }
    for (const p of input.hidden) {
        if (typeof p !== 'string' || !p || panels.has(p)) fail('Invalid or duplicate hidden panel');
        panels.add(p);
    }
    if (input.maximised !== null && (!panels.has(input.maximised) || input.hidden.includes(input.maximised))) fail('Invalid maximised panel');
    if (input.floatScale !== undefined) requireFinite(input.floatScale, 'floatScale', 0.01);
    if (input.locked !== undefined && typeof input.locked !== 'boolean') fail('Invalid lock flag');
    const checkRect = (r: {x: number; y: number; width: number; height: number}): void => {
        if (!r || typeof r !== 'object') fail('Invalid rectangle');
        for (const key of ['x', 'y', 'width', 'height'] as const) requireFinite(r[key], key, key === 'width' || key === 'height' ? 1 : -Infinity);
    };
    const contexts = (value: FloatingWindow['byContext']): void => {
        if (value === undefined) return;
        if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Invalid float contexts');
        for (const state of Object.values(value)) {
            if (!state || !['normal', 'mini', 'hidden'].includes(state.mode)) fail('Invalid float context state');
            if (state?.normal) checkRect(state.normal);
            if (state?.mini) checkRect(state.mini);
        }
    };
    for (const w of input.floating) contexts(w.byContext);
    if (input.places !== undefined) {
        if (!input.places || typeof input.places !== 'object' || Array.isArray(input.places)) fail('Invalid saved placements');
        for (const place of Object.values(input.places)) {
            if (!place || typeof place !== 'object') fail('Invalid placement');
            if (place.kind === 'float') { checkRect(place); contexts(place.byContext); }
            else if (place.kind === 'dock') {
                if (typeof place.groupId !== 'string' || !Number.isInteger(place.index) || place.index < 0 ||
                    !Array.isArray(place.siblings) || place.siblings.some(s => typeof s !== 'string')) fail('Invalid dock placement');
                if (place.slot) {
                    const slot = place.slot;
                    if (typeof slot.splitId !== 'string' || !['row', 'column'].includes(slot.direction) ||
                        !Number.isInteger(slot.index) || slot.index < 0 || !Number.isFinite(slot.weight) || slot.weight <= 0 ||
                        !Array.isArray(slot.neighbours) || slot.neighbours.some(n => !n || typeof n.id !== 'string' || !Number.isFinite(n.weight) || n.weight <= 0)) fail('Invalid saved dock slot');
                }
            } else fail('Unknown placement kind');
        }
    }
    return snapshot(input);
};

export interface TileOptions {
    mode?: 'dock' | 'float';
    /** Omit to arrange every open panel; hidden panels stay hidden. */
    panels?: string[];
    columns?: number;
    gap?: number;
}

/** Pure whole-layout transformation: one commit avoids stale-state multi-write races. */
export const tileLayout = (layout: DockLayout, options: TileOptions, bounds: {width: number; height: number}): DockLayout => {
    const next = snapshot(layout);
    const opened: string[] = [];
    const walk = (node: DockNode): void => {
        if (node.kind === 'group') opened.push(...node.panels);
        else node.children.forEach(walk);
    };
    walk(next.root); next.floating.forEach(w => opened.push(...w.panels));
    const selected = options.panels ?? opened;
    if (!selected.length) return next;
    if (new Set(selected).size !== selected.length || selected.some(p => !opened.includes(p))) {
        throw new PluginApiError('INVALID_ARGUMENT', 'Tile panels must be distinct open panel IDs');
    }
    const columns = options.columns ?? Math.ceil(Math.sqrt(selected.length));
    requireFinite(columns, 'columns', 1);
    if (!Number.isInteger(columns) || columns > selected.length) throw new PluginApiError('INVALID_ARGUMENT', 'Invalid column count');
    const gap = options.gap ?? 8; requireFinite(gap, 'gap', 0);
    const rows = Math.ceil(selected.length / columns);
    const chosen = new Set(selected);
    const prune = (node: DockNode): DockNode | null => {
        if (node.kind === 'group') {
            const panels = node.panels.filter(p => !chosen.has(p));
            return panels.length ? {...node, panels, active: panels.includes(node.active) ? node.active : panels[0]} : null;
        }
        const kept = node.children.map((child, i) => ({node: prune(child), weight: node.weights[i]})).filter(entry => entry.node !== null);
        const children = kept.map(entry => entry.node!);
        const total = kept.reduce((sum, entry) => sum + entry.weight, 0);
        return children.length > 1 ? {...node, children, weights: kept.map(entry => entry.weight / total)} : children[0] ?? null;
    };
    const remaining = prune(next.root);
    next.floating = next.floating.map(w => {
        const panels = w.panels.filter(p => !chosen.has(p));
        return {...w, panels, active: panels.includes(w.active) ? w.active : panels[0]};
    }).filter(w => w.panels.length);
    // UUIDs avoid collisions with stored node IDs and the dock's own counter.
    const uid = (): string => `plugin-layout-${crypto.randomUUID()}`;
    const empty = (): DockNode => ({kind: 'group', id: uid(), panels: [], active: ''});
    if (options.mode === 'float') {
        const width = (bounds.width - gap * (columns + 1)) / columns;
        const height = (bounds.height - gap * (rows + 1)) / rows;
        requireFinite(width, 'tile width', 160); requireFinite(height, 'tile height', 120);
        const maxZ = Math.max(0, ...next.floating.map(w => w.z));
        next.floating.push(...selected.map((p, i): FloatingWindow => ({id: uid(), panels: [p], active: p,
            x: gap + (i % columns) * (width + gap), y: gap + Math.floor(i / columns) * (height + gap), width, height, z: maxZ + i + 1})));
        next.root = remaining ?? empty();
    } else {
        const groups = selected.map((p): DockNode => ({kind: 'group', id: uid(), panels: [p], active: p}));
        const split = (children: DockNode[], direction: 'row' | 'column'): DockNode => children.length === 1 ? children[0] :
            {kind: 'split', id: uid(), direction, children, weights: children.map(() => 1 / children.length)};
        const rowNodes: DockNode[] = [];
        for (let i = 0; i < groups.length; i += columns) rowNodes.push(split(groups.slice(i, i + columns), 'row'));
        const tiled = split(rowNodes, 'column');
        next.root = remaining ? split([remaining, tiled], 'row') : tiled;
    }
    next.maximised = null;
    return validateLayout(next);
};
