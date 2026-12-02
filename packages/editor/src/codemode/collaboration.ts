/**
 * Code mode shares blocks, never text: the Monaco model/drafts stay local.
 * Recheck canApplyCode at the actual VM commit AND before choosing "mine";
 * a view's readOnly option is feedback, not an authority boundary.
 */
import type {editor as MonacoEditor} from 'monaco-editor';
import {pageState} from '@/agent/vmProject';
import {collabPresence, getCollabState, onCollabState} from '@/collab/session';
import type {Peer} from '@/collab/presence';
import {currentHolding, livePeers, onLivePeers, reportHolding, selfClient} from '@/collab/surfaces';
import type {LivePeer} from '@/collab/surfaces';
import {reportEditorPage} from '@/collab/where';
import {pageOfFrame} from '@/files/codeFiles';
import {t} from '@/i18n';
import {targetById} from '@/vm/engine';
import type {PageDoc} from './pageDoc';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blocksSurface = (key: string, targetId: string, pageId: string): boolean =>
    key === `blocks:${targetId}` || key === `blocks:${targetId}/${pageId}`;

/** Read-only: unlike filesOf/listFiles this must not create legacy page metadata. */
const pageExists = (target: Any, pageId: string): boolean => target.codeFiles?.files?.length ?
    target.codeFiles.files.some((file: Any) => file.id === pageId) : pageId === `main-${target.id}`;

interface ScriptScope {blockIds: Set<string>; ids: Set<string>; procedures: Set<string>; locked: boolean}

/** Fresh per call: visit only this script, never clone/filter the entire page graph. */
const scriptScope = (target: Any, pageId: string, scriptId: string, room: boolean): ScriptScope | null => {
    const all = target.blocks?._blocks;
    const root = all?.[scriptId];
    const files = target.codeFiles?.files;
    const first = files?.length ? files.reduce((a: Any, b: Any) => b.order < a.order ? b : a).id : `main-${target.id}`;
    if (!root || root.id !== scriptId || !root.topLevel || root.shadow || root.parent ||
        (target.codeFiles?.assign?.[scriptId] ?? first) !== pageId) return null;
    const blockIds = new Set<string>();
    const procedures = new Set<string>();
    let locked = false;
    const pending = [scriptId];
    while (pending.length) {
        const id = pending.pop()!;
        if (blockIds.has(id)) continue;
        const block = all[id];
        if (!block || block.id !== id) return null;
        blockIds.add(id);
        locked ||= !!block.locked;
        if (room && block.opcode === 'procedures_prototype') procedures.add(`${target.id}\u0000${block.mutation?.proccode ?? ''}`);
        const add = (child: Any): boolean => {
            if (child === null || child === undefined || child === '') return true;
            if (typeof child !== 'string' || !all[child] || all[child].parent !== id || all[child].topLevel) return false;
            pending.push(child);
            return true;
        };
        if (!add(block.next) || (block.inputs != null && (typeof block.inputs !== 'object' || Array.isArray(block.inputs)))) return null;
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (!input || typeof input !== 'object' || Array.isArray(input) || !add(input.block) || !add(input.shadow)) return null;
        }
    }
    // Offline only block/frame lock bits are authority: no frame/comment drag ids
    // are consumed. Still read every frame's lock afresh, but do not traverse the
    // membership lists of unlocked frames (often the entire page's scripts).
    const ids = room ? new Set(blockIds) : blockIds;
    const frames = target.frames?._frames ?? {};
    for (const id of Object.keys(frames)) {
        const frame = frames[id];
        if (!room && !frame.locked) continue;
        if (!Array.isArray(frame.blocks) || !frame.blocks.some((blockId: string) => blockIds.has(blockId))) continue;
        // The API handles deleted frame assignments and the first existing source script.
        // Avoid filesOf's legacy metadata creation when no page records exist.
        const owner = files?.length ? pageOfFrame(target.id, {...frame, id}) : first;
        if (owner !== pageId) continue;
        locked ||= !!frame.locked;
        if (room) ids.add(id);
    }
    if (room) for (const [id, comment] of Object.entries(target.comments ?? {}) as Array<[string, Any]>) {
        if (comment.blockId && blockIds.has(comment.blockId)) ids.add(id);
    }
    return {blockIds, ids, procedures, locked};
};

const heldInScope = (targetId: string, pageId: string, ids: Set<string>, peers: readonly LivePeer[]): boolean => {
    const mine = currentHolding();
    return peers.some(peer => {
        const held = peer.holding;
        if (!held || !blocksSurface(held.key, targetId, pageId) || !held.ids.some(id => ids.has(id))) return false;
        const ordered = Number.isFinite(held.at) && Number.isFinite(mine?.at) &&
            !!mine && blocksSurface(mine.key, targetId, pageId) && mine.ids.some(id => ids.has(id));
        return !ordered || held.at! < mine!.at! || (held.at === mine!.at && peer.clientId < selfClient());
    });
};

/**
 * Default conservative page gate; a script id narrows to its complete subtree.
 * false checks only target/page authority. If an element in the scope is locked/held,
 * do not let a whole script replacement bypass that lock. No edit.code check:
 * this projection writes the SAME blocks tables as Blockly (edit.blocks).
 * Offline editing is allowed; joining/fatal transitions are not.
 */
export const canApplyCode = (targetId: string, pageId: string, scriptId?: string | null | false): boolean => {
    const state = getCollabState();
    if (state.joining || state.fatal || (state.room && !state.perms.includes('edit.blocks'))) return false;
    const target = targetById(targetId);
    if (!target || !pageExists(target, pageId)) return false;
    if (target.locked || target.blocks?.locked) return false;
    if (scriptId === false) return true;
    if (scriptId) {
        const scope = scriptScope(target, pageId, scriptId, !!state.room);
        if (!scope || scope.locked) return false;
        if (!state.room) return true;
        const peers = livePeers();
        if (heldInScope(targetId, pageId, scope.blockIds, peers)) return false;
        return !peers.some(peer => (peer.procEdit && scope.procedures.has(peer.procEdit.key)) ||
            (peer.drag?.kind === 'blocks' && blocksSurface(peer.drag.key, targetId, pageId) &&
                scope.ids.has((peer.drag.data as {blockId?: string} | null)?.blockId ?? '')));
    }
    const page = pageState(target, pageId);
    if (Object.values(page.blocks).some(block => !!(block as Any).locked) ||
        Object.values(page.frames).some(frame => !!(frame as Any).locked)) return false;
    if (!state.room) return true;
    const ids = new Set([...Object.keys(page.blocks), ...Object.keys(page.frames), ...Object.keys(page.comments)]);
    const procedures = new Set(Object.values(page.blocks).filter(block => block.opcode === 'procedures_prototype')
        .map(block => `${targetId}\u0000${(block as Any).mutation?.proccode ?? ''}`));
    if (isCodeScriptHeld(targetId, pageId, scriptId)) return false;
    for (const peer of livePeers()) {
        if (peer.procEdit && procedures.has(peer.procEdit.key)) return false;
        const drag = peer.drag;
        // Drag data is the existing Blockly awareness payload, not a text cursor.
        if (drag?.kind === 'blocks' && blocksSurface(drag.key, targetId, pageId) &&
            ids.has((drag.data as {blockId?: string} | null)?.blockId ?? '')) return false;
    }
    return true;
};

/** Blockly consumes remote code holdings without treating its own locked blocks as leases. */
export const isCodeScriptHeld = (targetId: string, pageId: string, scriptId?: string | null | false): boolean => {
    if (!getCollabState().room || scriptId === false) return false;
    const target = targetById(targetId);
    if (!target) return false;
    if (scriptId) {
        if (!pageExists(target, pageId)) return false;
        const scope = scriptScope(target, pageId, scriptId, true);
        return !!scope && heldInScope(targetId, pageId, scope.blockIds, livePeers());
    }
    const page = pageState(target, pageId);
    const ids = new Set<string>();
    const pending = scriptId ? [scriptId] : Object.keys(page.blocks);
    while (pending.length) {
        const id = pending.pop()!;
        if (ids.has(id)) continue;
        const block = page.blocks[id];
        if (!block) continue;
        ids.add(id);
        if (block.next) pending.push(block.next);
        for (const input of Object.values(block.inputs ?? {})) {
            if (input.block) pending.push(input.block);
            if (input.shadow) pending.push(input.shadow);
        }
    }
    const mine = currentHolding();
    return livePeers().some(peer => {
        const held = peer.holding;
        if (!held || !blocksSurface(held.key, targetId, pageId) || !held.ids.some(id => ids.has(id))) return false;
        const ordered = Number.isFinite(held.at) && Number.isFinite(mine?.at) &&
            !!mine && blocksSurface(mine.key, targetId, pageId) && mine.ids.some(id => ids.has(id));
        return !ordered || held.at! < mine!.at! || (held.at === mine!.at && peer.clientId < selfClient());
    });
};

export interface CodeLocation {target: string; page: string; script: string | null}
export interface CodePresence {clientId: number; name: string; script: string | null}

/** Map ONLY stable script ids. where.view/pointer coordinates are never text offsets. */
export const mapCodePresence = (peers: readonly Peer[], doc: Pick<PageDoc, 'targetId' | 'pageId' | 'scriptOf'>): CodePresence[] => {
    const out: CodePresence[] = [];
    for (const peer of peers) {
        const where = peer.where;
        const code = where?.pages?.codemode as Partial<CodeLocation> | null | undefined;
        if (code && typeof code.target === 'string' && typeof code.page === 'string') {
            // A pinned code view can differ from the global editing target.
            // Explicit code location takes priority; never also mark its old page.
            if (code.target === doc.targetId && code.page === doc.pageId) {
                out.push({clientId: peer.clientId, name: peer.name,
                    script: typeof code.script === 'string' && doc.scriptOf(code.script) ? code.script : null});
            }
            continue;
        }
        // Existing where has only a block page and viewport. Fall back to a
        // page marker, and do not mark a costume/sound/file view on that target.
        if (where?.target !== doc.targetId || where.page !== doc.pageId || where.file ||
            (where.focus && !blocksSurface(where.focus, doc.targetId, doc.pageId))) continue;
        out.push({clientId: peer.clientId, name: peer.name, script: null});
    }
    return out;
};

let locationOwner: MonacoEditor.IStandaloneCodeEditor | null = null;
let codeHolding: ReturnType<typeof currentHolding> = null;
const releaseCodeHolding = (): void => {
    const held = currentHolding();
    if (codeHolding && held?.key === codeHolding.key && JSON.stringify(held.ids) === JSON.stringify(codeHolding.ids)) reportHolding(null);
    codeHolding = null;
};
let attachmentId = 0;

/**
 * Attach AFTER editor.setModel(doc.model); dispose BEFORE changing models.
 * This deliberately uses a non-character overlay, no remote caret/selection,
 * Y.Text, fileSession binding, second text model, or shared draft cache.
 */
export const attachCodeCollaboration = (editor: MonacoEditor.IStandaloneCodeEditor, doc: PageDoc,
    isVisible: () => boolean): (() => void) => {
    let disposed = false;
    let watching: ReturnType<typeof collabPresence> = null;
    let offPresence: (() => void) | null = null;
    const node = document.createElement('div');
    node.className = 'codemode-presence';
    node.setAttribute('role', 'status');
    node.style.cssText = 'position:absolute;top:8px;right:14px;max-width:60%;pointer-events:none;' +
        'color:var(--g-text);background:var(--g-panel);padding:4px 8px;border-radius:calc(6px * var(--g-radius));font-size:12px;';
    const widget: MonacoEditor.IOverlayWidget = {getId: () => `gandi-codemode-presence-${id}`,
        getDomNode: () => node, getPosition: () => null};
    const id = ++attachmentId;
    editor.addOverlayWidget(widget);
    const attached = (): boolean => !disposed && editor.getModel() === doc.model;
    const publish = (): void => {
        if (!attached() || !isVisible() || !editor.hasTextFocus() || !getCollabState().room) {
            if (locationOwner === editor) {
                locationOwner = null;
                releaseCodeHolding();
                reportEditorPage('codemode', null);
            }
            return;
        }
        locationOwner = editor;
        const position = editor.getPosition();
        const segment = position ? doc.segmentAt(position) : null;
        const script = segment?.kind === 'script' ? segment.topId : null;
        if (script && canApplyCode(doc.targetId, doc.pageId, script)) {
            const key = `blocks:${doc.targetId}/${doc.pageId}`;
            const next = {key, ids: [script], at: codeHolding?.key === key && codeHolding.ids[0] === script ?
                codeHolding.at : Date.now()};
            reportHolding(next);
            codeHolding = next;
        } else releaseCodeHolding();
        reportEditorPage('codemode', {target: doc.targetId, page: doc.pageId,
            script: segment?.kind === 'script' ? segment.topId : null} satisfies CodeLocation);
    };
    const paint = (): void => {
        if (!attached()) return;
        const presence = collabPresence();
        if (presence !== watching) {
            offPresence?.();
            watching = presence;
            offPresence = presence?.onChange(paint) ?? null;
        }
        const editable = !doc.broken && canApplyCode(doc.targetId, doc.pageId, false);
        doc.setEditable(editable);
        doc.refreshLocks();
        editor.updateOptions({readOnly: !editable});
        const peers = isVisible() && getCollabState().room ? mapCodePresence(presence?.getPeers() ?? [], doc) : [];
        // textContent is intentional: awareness names are untrusted strings.
        node.textContent = peers.map(peer => peer.script ? t('{name} 在此脚本', {name: peer.name}) :
            t('{name} 在此积木页', {name: peer.name})).join(' · ');
        node.style.display = peers.length ? '' : 'none';
        publish();
    };
    const offs = [onCollabState(paint), onLivePeers(paint), doc.onSegmentsChanged(paint), doc.onStateChanged(paint)];
    const events = [editor.onDidChangeCursorPosition(publish), editor.onDidFocusEditorText(publish),
        editor.onDidBlurEditorText(publish), editor.onDidLayoutChange(paint), editor.onDidChangeModel(paint)];
    paint();
    return () => {
        if (disposed) return;
        disposed = true;
        offs.forEach(off => off());
        events.forEach(event => event.dispose());
        offPresence?.();
        editor.removeOverlayWidget(widget);
        node.remove();
        if (locationOwner === editor) {
            locationOwner = null;
            releaseCodeHolding();
            reportEditorPage('codemode', null);
        }
    };
};
