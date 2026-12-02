/** Atomic compiled signature + body PageDoc landing; never a procedureProblem escape hatch.
 * prepare with sourceOf(target,page), the original definition topId and compileSegment result.
 * A non-null preparation MUST replace normal landSegments for that job. Errors MUST NOT fall through.
 * land/adoption/replay are synchronous: no await, events or observer release before verification.
 */
import {engine} from '@/vm/engine';
import {canApplyCode} from './collaboration';
import {forEachWorkspace} from '@/blocks/dragBridge';
import {flushCollab} from '@/collab/session';
import {notifyCodeFilesChanged} from '@/files/codeFiles';
import {selfCheckPage, type CheckSource} from '@/dsl/selfcheck';
import {segmentBlocks, type SegmentCompileResult} from '@/dsl/segments';
import {planProcedureMigration, snapshotProcedureTarget, stageProcedureMigration, stageProcedureMigrationReplay,
    type ProcedureMigrationPlan, type ProcedureMigrationTicket} from './procedureMigration';

// VM objects intentionally preserve unknown mutation properties.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' &&
    !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const fail = (message: string): never => {throw new Error(`procedure backend: ${message}`);};
const originals = (vm: Any): Any[] => {
    const scenes = vm.runtime.scenes;
    if (scenes && (!Array.isArray(scenes.scenes) || typeof scenes.allOriginalTargets !== 'function')) {
        return fail('scene inventory unavailable');
    }
    if (scenes?.scenes.some((scene: Any) => !['live', 'dormant'].includes(scene.state) || typeof scene.json === 'string')) {
        return fail('incomplete project: load all unloaded/loading scenes before migrating');
    }
    const targets = scenes ? scenes.allOriginalTargets() : vm.runtime.targets.filter((target: Any) => target.isOriginal);
    if (!Array.isArray(targets) || targets.some((target: Any) => !target.blocks?._blocks || !Array.isArray(target.blocks._scripts))) {
        return fail('original target inventory unavailable');
    }
    return targets;
};
const normalizedBlock = (block: Any): Any => {
    const next = clone(block);
    delete next.x; delete next.y;
    return next;
};
const ids = (prototype: Any): string[] => JSON.parse(prototype.mutation.argumentids ?? '[]');
const names = (prototype: Any): string[] => JSON.parse(prototype.mutation.argumentnames ?? '[]');
const types = (prototype: Any): string[] => (prototype.mutation.proccode.match(/(?<!\\)%[nsbcp]/g) ?? []).map((hole: string) => hole[1]);

export interface ProcedureModelAdoption {
    /** Capture ALL caller model/segment metadata that adopt may modify, before staging. */
    capture(): unknown;
    /** Restore that exact capture on any staging, adoption or verification failure. Must not throw. */
    restore(snapshot: unknown): void;
    /** Adopt new VM state WITHOUT emitting notifications; backward adopts original source/model. */
    adopt(direction: 'forward' | 'backward', plan: ProcedureMigrationPlan): void;
    /** Round-trip/model consistency checks inside the verified boundary. */
    verify(direction: 'forward' | 'backward', plan: ProcedureMigrationPlan): string | null;
}
export interface ProcedureBackendRequest {
    targetId: string;
    pageId: string;
    topId: string;
    source: CheckSource;
    compiled: SegmentCompileResult;
    /** Other dirty segments compiled against the NEW signature map, included in this same ticket. */
    unionJobs?: Array<{targetId: string; pageId: string; topId: string; source: CheckSource; compiled: SegmentCompileResult}>;
    /** New parameter ID -> old ID/null. Explicit for rename/add/remove without stable IDs. */
    parameterMap?: Record<string, string | null>;
}
export interface ProcedureBackendLanding {
    readonly ticket: ProcedureMigrationTicket;
    /** Same callback for linked Monaco undo AND Blockly; stale/denied replay returns an error, never writes. */
    replay(forward: boolean, adoption?: ProcedureModelAdoption): string | null;
}
export interface PreparedProcedureBackend {
    readonly plan: ProcedureMigrationPlan;
    land(adoption: ProcedureModelAdoption): ProcedureBackendLanding;
}

/** null = no existing signature edit. Throws = migration refused, NEVER try normal landing instead. */
export const prepareProcedureBackend = (request: ProcedureBackendRequest): PreparedProcedureBackend | null => {
    const {source, compiled, topId, targetId, pageId} = request;
    const oldSlice = segmentBlocks(source.blocks, topId, source.comments);
    const beforePrototypes = Object.values(oldSlice.blocks).filter(block => block.opcode === 'procedures_prototype');
    if (!beforePrototypes.length || !compiled.ok || !compiled.blocks) return null;
    const oldProto = beforePrototypes[0];
    const newPrototypes = Object.values(compiled.blocks).filter(block => block.opcode === 'procedures_prototype');
    const replacement = newPrototypes.find(block => block.id === oldProto.id);
    if (replacement && stable(oldProto.mutation) === stable(replacement.mutation) &&
        stable(oldProto.inputs) === stable(replacement.inputs)) return null;
    if (beforePrototypes.length !== 1 || newPrototypes.length !== 1 || !replacement ||
        source.blocks[topId]?.opcode !== 'procedures_definition' || compiled.roots.length !== 1 || compiled.roots[0] !== topId ||
        replacement.parent !== topId) return fail('migration requires stable definition/prototype IDs; deletion/combined definitions unsupported');
    if (compiled.createdVariables.length || Object.keys(compiled.createdBroadcasts).length) {
        return fail('new variable/broadcast declarations are not staged by procedure migration');
    }
    const template: Record<string, Any> = {};
    const pending = [replacement.id];
    while (pending.length) {
        const id = pending.pop()!;
        if (template[id]) continue;
        const block = compiled.blocks[id]; if (!block) return fail('missing parameter template');
        template[id] = block;
        for (const input of Object.values(block.inputs ?? {})) {
            if (input.block) pending.push(input.block);
            if (input.shadow) pending.push(input.shadow);
        }
    }
    let parameterMap = request.parameterMap;
    if (!parameterMap) {
        const oldIds = ids(oldProto); const newIds = ids(replacement);
        const oldNames = names(oldProto); const newNames = names(replacement);
        const oldTypes = types(oldProto); const newTypes = types(replacement);
        parameterMap = {};
        const uniqueNames = new Set(oldNames).size === oldNames.length && new Set(newNames).size === newNames.length;
        const taken = new Set<string>();
        // Compiler IDs are positional at equal arity, and entirely regenerated at changed arity.
        // Actual unique names/types therefore outrank ID equality (notably for reorder).
        if (uniqueNames) for (let index = 0; index < newIds.length; index++) {
            const at = oldNames.indexOf(newNames[index]);
            if (at >= 0 && oldTypes[at] === newTypes[index]) {
                parameterMap[newIds[index]] = oldIds[at]; taken.add(oldIds[at]);
            }
        }
        const unmatched = newIds.filter(id => !Object.prototype.hasOwnProperty.call(parameterMap, id));
        const remaining = oldIds.filter(id => !taken.has(id));
        const pureAddition = uniqueNames && !remaining.length && newIds.length > oldIds.length &&
            unmatched.every(id => !oldNames.includes(newNames[newIds.indexOf(id)]));
        for (const id of unmatched) {
            const index = newIds.indexOf(id);
            if (pureAddition) {parameterMap[id] = null; continue;}
            // Stable IDs can prove a rename only at unchanged arity; never guess rename+add/remove.
            const at = oldIds.indexOf(id);
            if (newIds.length === oldIds.length && at >= 0 && !taken.has(id) && oldTypes[at] === newTypes[index] &&
                (!uniqueNames || !oldNames.includes(newNames[index]))) {
                parameterMap[id] = id; taken.add(id); continue;
            }
            return fail('ambiguous parameter mapping: supply explicit parameterMap');
        }
    }
    const vm = engine.vm as Any; const runtime = vm.runtime; const generation = vm._projectProcessingUniqueId;
    const sceneManager = runtime.scenes; const sceneRecords = sceneManager?.scenes;
    const targets = originals(vm); const owner = targets.find(target => target.id === targetId);
    if (!owner || stable(segmentBlocks(owner.blocks._blocks, topId, owner.comments)) !== stable(oldSlice)) {
        return fail('stale PageDoc source');
    }
    const unionJobs = request.unionJobs ?? [];
    for (const job of unionJobs) {
        const target = targets.find(item => item.id === job.targetId);
        if (!target || !job.compiled.ok || !job.compiled.blocks ||
            stable(segmentBlocks(target.blocks._blocks, job.topId, target.comments)) !==
                stable(segmentBlocks(job.source.blocks, job.topId, job.source.comments))) return fail('stale/invalid union job source');
        if (job.compiled.createdVariables.length || Object.keys(job.compiled.createdBroadcasts).length) {
            return fail('new variable/broadcast declarations are not staged by procedure migration');
        }
    }
    const plan = planProcedureMigration({targets: targets.map(snapshotProcedureTarget), ownerTargetId: targetId,
        prototypeId: oldProto.id, template, parameterMap, completeProject: true,
        editedDefinition: {blocks: compiled.blocks, comments: compiled.comments ?? {}, roots: compiled.roots},
        unionJobs: unionJobs.map(job => ({targetId: job.targetId, topId: job.topId,
            slice: {blocks: job.compiled.blocks!, comments: job.compiled.comments ?? {}, roots: job.compiled.roots}}))});
    // Compiler output must equal the EXACT authorized edited definition slice, not a relaxed subset.
    const desired = plan.after.find(target => target.targetId === targetId)!;
    const desiredSlice = segmentBlocks(desired.blocks, topId, desired.comments);
    const equivalent = (blocks: Record<string, Any>): Any => Object.fromEntries(Object.entries(blocks).map(([id, block]) =>
        [id, normalizedBlock(block)]));
    if (stable(equivalent(desiredSlice.blocks)) !== stable(equivalent(compiled.blocks)) ||
        stable(desiredSlice.comments) !== stable(compiled.comments ?? {})) {
        return fail('compiled edited definition differs from authorized union; original project unchanged');
    }
    for (const job of [request, ...unionJobs]) {
        const next = plan.after.find(target => target.targetId === job.targetId)!;
        const procedureBlocks = Object.assign({}, ...plan.after.map(target => Object.fromEntries(
            Object.entries(target.blocks).filter(([, block]) => block.opcode === 'procedures_prototype' &&
                (target === next || block.mutation?.isglobal === true || block.mutation?.isglobal === 'true')))));
        const slice = segmentBlocks(next.blocks, job.topId, next.comments);
        const check = selfCheckPage({...job.source, blocks: slice.blocks, comments: slice.comments, frames: {},
            compile: {...job.source.compile, procedureBlocks: {...job.source.compile?.procedureBlocks, ...procedureBlocks}}});
        if (check.scripts !== 1 || check.readonly.length) return fail(`compiled edited segment failed selfcheck: ${check.readonly[0]?.detail ?? 'missing segment'}`);
    }
    const guard = (): string | null => {
        if (engine.vm !== vm || vm.runtime !== runtime || vm._projectProcessingUniqueId !== generation ||
            runtime.scenes !== sceneManager || sceneManager?.scenes !== sceneRecords) return 'project generation changed';
        const fresh = originals(vm);
        if (fresh.length !== targets.length || fresh.some(target => !targets.includes(target))) return 'original targets changed';
        for (const id of plan.affectedTargetIds) {
            const target = fresh.find(item => item.id === id);
            const pages = target.codeFiles?.files?.length ? target.codeFiles.files.map((file: Any) => file.id) : [`main-${id}`];
            if (id === targetId && (!pages.includes(pageId) ||
                (target.codeFiles?.assign?.[topId] ?? `main-${id}`) !== pageId)) return 'definition page/ownership changed';
            for (const job of unionJobs.filter(job => job.targetId === id)) {
                if (!pages.includes(job.pageId) || (target.codeFiles?.assign?.[job.topId] ?? `main-${id}`) !== job.pageId) {
                    return 'union page/ownership changed';
                }
            }
            if (!pages.every((page: string) => canApplyCode(id, page))) return 'affected target/page is locked or permission/ownership denied';
        }
        return null;
    };
    let linked: ProcedureBackendLanding;
    let defaultAdoption: ProcedureModelAdoption;
    const safe = (fn: () => void): void => {try {fn();} catch (error) {console.warn('[codemode] migration publication failed', error);}};
    const publish = (_plan: ProcedureMigrationPlan, ticket: ProcedureMigrationTicket): void => {
        for (const id of plan.affectedTargetIds) {
            const target = targets.find(item => item.id === id);
            safe(() => target.blocks.resetCache());
        }
        safe(() => runtime.invalidateCompiledInstances?.());
        for (const thread of runtime.threads ?? []) if (plan.affectedTargetIds.includes(thread.target?.originalTargetId ?? thread.target?.id)) {
            safe(() => runtime._stopThread(thread));
        }
        safe(() => notifyCodeFilesChanged());
        for (const id of plan.affectedTargetIds) {
            const target = targets.find(item => item.id === id);
            const old = plan.before.find(item => item.targetId === id)!; const next = plan.after.find(item => item.targetId === id)!;
            const touched = [...new Set([...Object.keys(old.blocks), ...Object.keys(next.blocks)])];
            safe(() => target.blocks.emitProjectChanged());
            safe(() => runtime.emitTargetBlocksChanged(id, ['update', Object.fromEntries(touched.map(key => [key, {}]))]));
            const from = ticket.direction === 'forward' ? old : next;
            const to = ticket.direction === 'forward' ? next : old;
            const arrived = to.scripts.filter(root => !from.scripts.includes(root)).map(root => target.blocks._blocks[root]).filter(Boolean);
            if (arrived.length) safe(() => runtime.emitTargetBlocksChanged(id, ['add', arrived]));
        }
        safe(() => vm.emitTargetsUpdate?.());
        safe(() => {void flushCollab().catch(() => undefined);});
        // One shared ticket/direction, mirrored into visible Blockly stacks. Replay creates no new ticket.
        if (linked || typeof window === 'undefined') return;
        const Blockly = (window as Any).Blockly;
        if (!Blockly?.Events?.fire) return;
        const group = `procedure:${oldProto.id}:${Date.now()}`;
        safe(() => forEachWorkspace((workspace, id) => {
            if (!id || !plan.affectedTargetIds.includes(id) || workspace.isFlyout || workspace.options?.readOnly) return;
            Blockly.Events.fire({type: 'gandi_procedure_migration', workspaceId: workspace.id,
                group, recordUndo: true, isNull: () => false,
                toJson: () => ({type: 'gandi_procedure_migration', targetId, pageId}),
                run: (forward: boolean) => linked.replay(forward), ticket});
        }));
    };
    const host = {targets: () => originals(vm), guard, publish};
    const transact = (direction: 'forward' | 'backward', adoption: ProcedureModelAdoption,
        ticket?: ProcedureMigrationTicket): ProcedureMigrationTicket => {
        const saved = adoption.capture();
        let staged: ReturnType<typeof stageProcedureMigration> | undefined;
        try {
            staged = ticket ? stageProcedureMigrationReplay(ticket, host) : stageProcedureMigration(plan, host);
            let problem = staged.verify(); if (problem) return fail(problem);
            adoption.adopt(direction, plan);
            problem = adoption.verify(direction, plan) ?? staged.verify();
            if (problem) return fail(problem);
            return staged.publish();
        } catch (error) {staged?.rollback(); adoption.restore(saved); throw error;}
    };
    return {plan, land(adoption) {
        if (linked) return fail('preparation already landed');
        defaultAdoption = adoption;
        const ticket = transact('forward', adoption);
        linked = {ticket, replay(forward, replayAdoption = defaultAdoption) {
            if (forward === (ticket.direction === 'forward')) return null;
            try {transact(forward ? 'forward' : 'backward', replayAdoption, ticket); return null;}
            catch (error) {return error instanceof Error ? error.message : String(error);}
        }};
        return linked;
    }};
};
// No normal landSegments import or generic bypass token; explicit compiled unions only.
// Monaco afterUndo must invoke linked.replay before regular flush, with model metadata adoption hooks.
// Caller owns observer suppression and must NOT refresh/notify from adoption before the verified boundary.
