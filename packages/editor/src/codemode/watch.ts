/** Coalesce VM event bursts on a frame-sized deadline, without postponing the
 * first event. Remote merges still run in a microtask before local autosave. */
import {onCodeFilesChanged} from '@/files/codeFiles';
import {engine, targetById} from '@/vm/engine';
import {onDocsChanged, openDocs} from './pageDoc';
import {isRestoringCodeMoveSource} from './moveTransaction';
import {mergeRefreshHint, RefreshTargets, type RefreshHint} from './refreshTargets';
import {invalidateSourceContext} from './source';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const WAIT_MS = 16;
const routing = new RefreshTargets();
let timer = 0;
let allBlocks = false;
let full = false;
let hints = new Map<string, Map<string, RefreshHint> | null>();
const remoteTargets = new Set<string>();
let remoteQueued = false;
let watchRevision = 0;
const remember = (): void => {
    for (const id of new Set(openDocs().map(doc => doc.targetId))) {
        const target = targetById(id);
        if (target) routing.remember(target);
    }
};
const flush = (): void => {
    timer = 0;
    const wantFull = full;
    const all = allBlocks;
    const incoming = hints;
    full = false; allBlocks = false; hints = new Map();
    for (const doc of openDocs()) {
        // Temporary unplug is not a deletion. Retain the pending conservative
        // refresh until strict restoration/atomic publication finishes.
        if (doc.isRefreshDeferred || isRestoringCodeMoveSource(doc.targetId, doc.pageId)) {
            hints.set(doc.targetId, null);
            full ||= wantFull;
            continue;
        }
        const targetHints = incoming.get(doc.targetId);
        const affected = all || targetHints === null || targetHints?.has(doc.pageId);
        if (!affected && !wantFull && doc.declarationsCurrent()) continue;
        if (!doc.visible && !doc.unappliedCount) {doc.stale = true; continue;}
        const options: {full?: boolean; roots?: ReadonlySet<string>} = {
            full: wantFull, roots: all ? undefined : targetHints?.get(doc.pageId)?.roots};
        doc.refresh(options);
    }
    if (all || wantFull) remember();
    if (hints.size && !timer) timer = window.setTimeout(flush, WAIT_MS);
};
const queue = (): void => {if (!timer) timer = window.setTimeout(flush, WAIT_MS);};
const onBlocks = (targetId?: unknown, change?: unknown): void => {
    const id = typeof targetId === 'string' ? targetId : undefined;
    const target = id && targetById(id);
    if (!id || !target) {allBlocks = true; invalidateSourceContext();}
    else {
        const routed = routing.route(target, change);
        invalidateSourceContext('procedures', id);
        if (routed.procedures) {allBlocks = true; full = true;}
        if (routed.pages === null) hints.set(id, null);
        else if (hints.get(id) !== null) {
            const pages = hints.get(id) ?? new Map<string, RefreshHint>();
            for (const [page, roots] of routed.pages) pages.set(page, mergeRefreshHint(pages.get(page), {roots}));
            hints.set(id, pages);
        }
    }
    queue();
    if (!id || !Array.isArray(change) || change[0] !== 'remote') return;
    remoteTargets.add(id);
    if (remoteQueued) return;
    remoteQueued = true;
    const revision = watchRevision;
    queueMicrotask(() => {
        if (revision !== watchRevision) return;
        remoteQueued = false;
        const incoming = new Set(remoteTargets); remoteTargets.clear();
        const wantFull = full;
        const docs = openDocs().filter(doc => incoming.has(doc.targetId));
        const captured = new Map<string, Map<string, RefreshHint> | null>();
        // Detach every exact target map before refresh invokes view callbacks.
        // Global/full and unattributed target requests remain timer-owned: an
        // immediate merge of some documents cannot discharge their authority.
        for (const id of incoming) {
            const pending = hints.get(id);
            if (pending !== undefined) captured.set(id, pending);
            if (pending) hints.delete(id);
        }
        const consumed = new Map<string, Set<string>>();
        for (const doc of docs) {
            if (revision !== watchRevision) return;
            if (doc.isRefreshDeferred || isRestoringCodeMoveSource(doc.targetId, doc.pageId)) {
                // Even an unproven page must eventually get the conservative
                // merge skipped here; a hold is not a no-change assertion.
                if (captured.get(doc.targetId) !== null) {
                    const pending = captured.get(doc.targetId) ?? new Map<string, RefreshHint>();
                    pending.set(doc.pageId, {}); captured.set(doc.targetId, pending);
                }
                continue;
            }
            // Remote reconciliation is always an unhinted page barrier before
            // local apply. Routes discharge queued work, not proof that another
            // root cannot have changed; only the ordinary timer uses root hints.
            if (doc.visible || doc.unappliedCount) doc.refresh({full: wantFull});
            else doc.stale = true;
            const pages = consumed.get(doc.targetId) ?? new Set<string>();
            pages.add(doc.pageId); consumed.set(doc.targetId, pages);
        }
        if (revision !== watchRevision) return;
        // Retain held/not-open pages, merging into (never erasing) callback
        // events. Hidden pages were handled by stale, as in the timer path.
        for (const [id, pending] of captured) {
            if (!pending || hints.get(id) === null) continue;
            const remaining = new Map([...pending].filter(([page]) => !consumed.get(id)?.has(page)));
            if (!remaining.size) continue;
            const next = hints.get(id) ?? new Map<string, RefreshHint>();
            for (const [page, hint] of remaining) next.set(page, mergeRefreshHint(next.get(page), hint));
            hints.set(id, next);
        }
    });
};
const onProject = (): void => {allBlocks = true; invalidateSourceContext(); queue();};
const onFull = (): void => {full = true; invalidateSourceContext(); queue();};
const onTargets = (): void => queue();
const BLOCK_EVENTS = ['PROJECT_CHANGED', 'workspaceUpdate', 'SCENES_UPDATE'];
const SCHEMA_EVENTS = ['EXTENSION_ADDED', 'BLOCKSINFO_UPDATE', 'EXTENSION_FIELD_ADDED', 'EXTENSION_DATA_LOADING', 'PROJECT_LOADED'];
let off: (() => void) | null = null;
const sync = (): void => {
    const wanted = openDocs().length > 0;
    if (wanted === Boolean(off)) return;
    if (!wanted) {off?.(); off = null; return;}
    remember();
    const vm = engine.vm as Any;
    vm.on('TARGET_BLOCKS_CHANGED', onBlocks);
    for (const name of BLOCK_EVENTS) vm.on(name, onProject);
    for (const name of SCHEMA_EVENTS) {vm.on(name, onFull); vm.runtime.on(name, onFull);}
    vm.on('targetsUpdate', onTargets);
    const offFiles = onCodeFilesChanged(onProject);
    off = () => {
        vm.off('TARGET_BLOCKS_CHANGED', onBlocks);
        for (const name of BLOCK_EVENTS) vm.off(name, onProject);
        for (const name of SCHEMA_EVENTS) {vm.off(name, onFull); vm.runtime.off(name, onFull);}
        vm.off('targetsUpdate', onTargets); offFiles();
        window.clearTimeout(timer); timer = 0; allBlocks = false; full = false;
        hints.clear(); routing.clear(); remoteTargets.clear(); remoteQueued = false; watchRevision++;
    };
};
let installed = false;
export const installDocWatch = (): void => {
    if (installed) return;
    installed = true; onDocsChanged(sync); sync();
};
