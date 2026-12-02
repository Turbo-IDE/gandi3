/** Short-lived awareness lease for a code submission, never a signature migration. */
import {claimProcedureEdit, procKey, releaseProcedureEdit} from '@/collab/procLock';
import {collabActive, currentProcEdit, onLocalProcEdit} from '@/collab/surfaces';
import {t} from '@/i18n';
import {targetById} from '@/vm/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Block = Record<string, any>;
type Job = {topId?: string | null; topIds?: string[]; compiled: {blocks?: Record<string, Block> | null}};
type Lease = {ok: true; release(): void} | {ok: false; error: string};

const stable = (value: unknown): string => JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item) ?
        Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item) ?? 'null';
const noLease = (): Lease => ({ok: true, release() { /* Offline or body-only submission. */ }});

/** Read a subtree without pageState/listFiles (which may initialize shared legacy metadata). */
const subtree = (all: Record<string, Block>, roots: string[]): Record<string, Block> => {
    const out: Record<string, Block> = {};
    const pending = [...roots];
    while (pending.length) {
        const id = pending.pop()!;
        if (Object.prototype.hasOwnProperty.call(out, id) || !Object.prototype.hasOwnProperty.call(all, id)) continue;
        const block = out[id] = all[id];
        if (block.next) pending.push(block.next);
        for (const input of Object.values(block.inputs ?? {}) as Block[]) {
            if (input.block) pending.push(input.block);
            if (input.shadow) pending.push(input.shadow);
        }
    }
    return out;
};

/** Exact metadata, NOT applyDelta's normalized semantic signature. Cosmetic edits need a lease too. */
const definitions = (blocks: Record<string, Block>): {code: unknown; metadata: string}[] =>
    Object.values(blocks).filter(block => block.opcode === 'procedures_prototype').map(prototype => {
        const metadata = (block: Block): unknown => ({opcode: block.opcode, mutation: block.mutation,
            fields: block.fields, inputs: block.inputs});
        const definition = blocks[prototype.parent];
        // Parameter reporters are part of the definition line, but definition.next is its BODY.
        const inputs: Record<string, unknown> = {};
        const pending = [prototype.id];
        while (pending.length) {
            const id = pending.pop()!;
            if (Object.prototype.hasOwnProperty.call(inputs, id) || !Object.prototype.hasOwnProperty.call(blocks, id)) continue;
            const block = blocks[id];
            inputs[id] = metadata(block);
            for (const input of Object.values(block.inputs ?? {}) as Block[]) {
                if (input.block) pending.push(input.block);
                if (input.shadow) pending.push(input.shadow);
            }
        }
        return {code: prototype.mutation?.proccode, metadata: stable({
            definition: definition?.opcode === 'procedures_definition' ? metadata(definition) : null, inputs})};
    });

/**
 * Acquire immediately before landSegments; release in finally, with no await in between.
 * A single awareness slot cannot represent multiple keys or borrow a Blockly dialog's ownership.
 * applyDelta still independently rejects existing-signature migrations/removal and remote claims.
 */
export const acquireCodeProcedureLease = (targetId: string, pageId: string, jobs: Job[]): Lease => {
    if (!collabActive()) return noLease();
    const target = targetById(targetId);
    const pages = target?.codeFiles;
    const exists = pages?.files?.length ? pages.files.some((file: {id: string}) => file.id === pageId) :
        pageId === `main-${targetId}`;
    if (!target || !exists) return {ok: false, error: t('积木页已不存在，原积木未改动')};
    const all: Record<string, Block> = target.blocks?._blocks ?? {};
    const keys = new Set<string>();
    for (const job of jobs) {
        const roots = job.topIds ?? (job.topId ? [job.topId] : []);
        const before = definitions(subtree(all, roots));
        const after = definitions(job.compiled.blocks ?? {});
        // Multiset comparison also handles atomic script unions/reordering without claiming bodies.
        for (const old of before) {
            const at = after.findIndex(next => next.metadata === old.metadata);
            if (at >= 0) {after.splice(at, 1); continue;}
            if (typeof old.code !== 'string' || !old.code) return {ok: false,
                error: t('自制积木定义信息不完整，原积木未改动')};
            keys.add(procKey(targetId, old.code));
        }
        for (const next of after) {
            if (typeof next.code !== 'string' || !next.code) return {ok: false,
                error: t('自制积木定义信息不完整，原积木未改动')};
            // Blockly uses the definition's owner target for GLOBAL definitions too, not targetid.
            keys.add(procKey(targetId, next.code));
        }
    }
    if (!keys.size) return noLease();
    if (keys.size > 1) return {ok: false,
        error: t('一次只能提交一个自制积木的定义修改，原积木未改动；请分开提交')};
    if (currentProcEdit()) return {ok: false,
        error: t('本窗口正在编辑另一个自制积木，原积木未改动；请先结束积木定义编辑')};
    const key = [...keys][0];
    let changes = 0;
    const off = onLocalProcEdit(() => {changes++;});
    let claim: ReturnType<typeof claimProcedureEdit>;
    try {claim = claimProcedureEdit(key);} finally {off();}
    if (!claim.ok) return {ok: false, error: t('{name} 正在编辑这个积木', {name: claim.by})};
    const owned = currentProcEdit();
    // Synchronous awareness listeners may have replaced/released the claim. Do not release theirs.
    if (changes !== 1 || !owned || owned.key !== key) return {ok: false,
        error: t('自制积木定义编辑占用已改变，原积木未改动；请重试')};
    let released = false;
    return {ok: true, release() {
        if (released) return;
        released = true;
        if (currentProcEdit() === owned) releaseProcedureEdit();
    }};
};
