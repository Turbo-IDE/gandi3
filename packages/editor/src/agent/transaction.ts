/**
 * 一批虚拟文件改动：先全部暂存、全部检查，都过了才一起写进作品；任何一处出错，一处都不写。
 *
 * apply_patch 和沙箱脚本（run_sandbox_js）共用这一套。暂存期间 read 看得到本批的改动，
 * 所以脚本可以「写 → 读回来 → 再改」。
 *
 * 真正写入时逐个提交（VM 没有多文件事务）。失败时尽力 CAS 回滚；他人改动、撤权和不支持的恢复会跳过并报告。
 */
import {FileError, createYielder, type FileContent, type VirtualFiles, type MutationReceipt, type RemovalPlan} from './virtualFiles';
import {rollbackReceipts} from './transactionCommit';
import {sha256} from './sha256';

export type Change =
    | {op: 'write'; ref: string; content: string; baseRev: string | null; baseSha256?: string}
    | {op: 'delete'; ref: string; baseRev: string | null}
    | {op: 'move'; ref: string; to: string; content?: string; baseRev: string | null};

export interface StagedFile {
    ref: string;
    /** 读到的原文件（新建的为空） */
    original: FileContent | null;
    content: string | null;
    deleted: boolean;
    baseRev: string | null;
    /** 原地挪到这个路径（能 move 的文件：积木页、文件夹）；content 为 null 表示内容不动 */
    moveTo?: string;
    /** 调用方改的是内容哈希为这个值的那一版（write_files 的 baseSha256）；rev 只因共享依赖变了时据此接着写 */
    baseSha256?: string;
}

export interface TransactionResult {
    dryRun: boolean;
    files: Array<{ref: string; path: string; op: 'create' | 'update' | 'delete' | 'move'; to?: string; rev?: string; sha256?: string;
        diagnostics?: unknown[]; warnings?: unknown[]; notes?: string[]; normalizedEqualsInput?: boolean;
        firstDifference?: {line: number; input: string; normalized: string}}>;
}

/** 预检（check）结果里不阻断的部分：警告和提示，dry-run 也要看得到。 */
const checkExtras = (result: object): {warnings?: unknown[]; notes?: string[]} => {
    const {warnings, notes} = result as {warnings?: unknown[]; notes?: string[]};
    return {...(warnings?.length ? {warnings} : {}), ...(notes?.length ? {notes} : {})};
};

export class Transaction {
    private readonly staged = new Map<string, StagedFile>();
    /** Staged deletions that another deletion of the same batch already performs (aliased views, pages inside a deleted folder). */
    private covered = new Set<string>();
    constructor(private readonly files: VirtualFiles) {}

    /** 暂存区里的文件（按路径或 id 找都行） */
    private find(ref: string): StagedFile | undefined {
        for (const entry of this.staged.values()) {
            if (entry.ref === ref || entry.original?.id === ref || entry.original?.path === ref) return entry;
        }
        return undefined;
    }

    /** 读：本批改过的给改后的内容，没改过的读作品 */
    async read(ref: string): Promise<FileContent> {
        this.files.assertCurrent();
        const entry = this.find(ref);
        if (!entry) return this.files.read(ref);
        if (entry.deleted) throw new FileError('E_NOT_FOUND', `Deleted in this batch: ${ref}`, ref);
        const base = entry.original;
        return {id: base?.id ?? entry.ref, path: base?.path ?? entry.ref, kind: base?.kind ?? 'script',
            encoding: base?.encoding ?? 'utf8', size: entry.content?.length ?? 0, rev: `staged:${entry.ref}`,
            writable: true, content: entry.content ?? ''};
    }

    /**
     * 暂存一处改动。baseRev 对不上（读完之后被别人改过）当场报 E_CONFLICT；
     * 同一个文件在本批里改第二次时，baseRev 可以是第一次的原版本，也可以是读暂存拿到的 staged:… 版本。
     */
    async stage(change: Change): Promise<void> {
        this.files.assertCurrent();
        if (change.op === 'move') {
            // 原地挪：只有能 move 的文件（积木页、积木页文件夹）；其余的由调用方拆成新建 + 删除
            let original: FileContent;
            try { original = await this.files.read(change.ref); } catch (error) { throw error; }
            if (this.find(change.ref)) throw new FileError('E_CONFLICT', `Move a file before changing it in the same batch: ${change.ref}`, change.ref);
            if (change.baseRev !== null && change.baseRev !== original.rev) {
                throw new FileError('E_CONFLICT', `File changed since it was read: ${original.path}`, original.path);
            }
            this.staged.set(original.id, {ref: original.id, original, content: change.content ?? null, deleted: false,
                baseRev: original.rev, moveTo: change.to});
            return;
        }
        const existing = this.find(change.ref);
        if (existing) {
            const staleRev = change.baseRev !== null && change.baseRev !== existing.baseRev &&
                change.baseRev !== `staged:${existing.ref}`;
            if (staleRev) throw new FileError('E_CONFLICT', `Stale baseRev for ${change.ref}`, change.ref);
            if (change.op === 'delete') {
                existing.deleted = true;
                existing.content = null;
            } else {
                existing.deleted = false;
                existing.content = change.content;
            }
            return;
        }
        let original: FileContent | null = null;
        try {
            original = await this.files.read(change.ref);
        } catch (error) {
            if (!(error instanceof FileError) || error.code !== 'E_NOT_FOUND') throw error;
        }
        let rebased: string | null = null;
        if (original) {
            if (change.baseRev === null) throw new FileError('E_CONFLICT', `File already exists: ${change.ref}`, change.ref);
            // the caller says which content it edited: a revision moved only by shared dependencies is not a conflict
            if (change.baseRev !== original.rev && change.op === 'write' && change.baseSha256)
                rebased = this.files.rebasedRev(original.id, change.baseRev, change.baseSha256);
            if (change.baseRev !== original.rev && !rebased) {
                throw new FileError('E_CONFLICT', `File changed since it was read: ${original.path}`, original.path);
            }
            if (!original.writable && change.op === 'write') {
                throw new FileError('E_READ_ONLY', `Read-only virtual file: ${original.path}`, original.path);
            }
        } else if (change.op === 'delete') {
            throw this.files.missing(change.ref);
        } else if (change.baseRev !== null) {
            throw new FileError('E_NOT_FOUND', `No virtual file: ${change.ref}; use baseRev null to create`, change.ref);
        }
        this.staged.set(original?.id ?? change.ref, {ref: original?.id ?? change.ref, original,
            content: change.op === 'write' ? change.content : null, deleted: change.op === 'delete',
            baseRev: rebased ?? change.baseRev, ...(change.op === 'write' && change.baseSha256 ? {baseSha256: change.baseSha256} : {})});
    }

    get size(): number {
        return this.staged.size;
    }

    /** 本批改动的清单（给 dryRun 和调用记录看） */
    summary(): TransactionResult['files'] {
        return [...this.staged.values()].map(entry => ({ref: entry.ref, path: entry.original?.path ?? entry.ref,
            op: entry.deleted ? 'delete' : entry.moveTo ? 'move' : entry.original ? 'update' : 'create',
            ...(entry.moveTo ? {to: entry.moveTo} : {})}));
    }

    /**
     * 检查：积木页之类有检查器的文件按新内容跑一遍；有一处不过，整批不写。
     * 删除要求文件本身支持删除（由 VirtualFiles.remove 判断）。
     */
    async validate(): Promise<TransactionResult['files']> {
        const report: TransactionResult['files'] = [];
        let failed = false;
        // Batch-aware deletion pre-flight: what earlier deletions of this batch already remove counts, so the
        // whole batch fails here (nothing written) instead of half-way through the commit.
        const plan: RemovalPlan = {entities: new Set(), tally: new Map()};
        const folders: string[] = [];
        this.covered = new Set();
        for (const entry of this.staged.values()) {
            const path = entry.original?.path ?? entry.ref;
            if (entry.deleted) {
                const inside = folders.some(folder => path.startsWith(folder));
                // E_READ_ONLY, or the specific reason (last costume, ...); 'duplicate': same costume/sound seen through another view
                const verdict = inside ? 'duplicate' : this.files.checkRemove(entry.ref, plan);
                if (verdict === 'duplicate') this.covered.add(entry.ref);
                else if (entry.original?.kind === 'folder') folders.push(path);
                report.push({ref: entry.ref, path, op: 'delete'});
                continue;
            }
            if (entry.moveTo) {
                if (!this.files.canMove(entry.ref)) throw new FileError('E_READ_ONLY', `This file cannot be moved: ${path}`, path);
                if (entry.content !== null && this.files.hasChecker(entry.ref)) {
                    const result = await this.files.check(entry.ref, entry.content);
                    if (!result.valid) failed = true;
                    report.push({ref: entry.ref, path, op: 'move', to: entry.moveTo, diagnostics: result.diagnostics, ...checkExtras(result)});
                } else report.push({ref: entry.ref, path, op: 'move', to: entry.moveTo});
                continue;
            }
            const op = entry.original ? 'update' : 'create';
            if (entry.original && this.files.hasChecker(entry.ref)) {
                const result = await this.files.check(entry.ref, entry.content ?? '');
                if (!result.valid) failed = true;
                report.push({ref: entry.ref, path, op, diagnostics: result.diagnostics, ...checkExtras(result)});
            } else report.push({ref: entry.ref, path, op});
        }
        if (failed) throw new FileError('E_DSL', 'Validation failed; nothing was written', undefined, report);
        return report;
    }

    /**
     * Deleting a folder after deleting the pages inside it in the same batch: the folder's revision has moved
     * because of this batch's own deletions, so the revision read at staging time no longer matches. If no page is
     * left under the folder, its remaining state is just the empty folder; rebase onto the live revision.
     * Anything still in it (not deleted by this batch) keeps the original revision, so a real conflict still conflicts.
     */
    private async deleteBaseRev(entry: StagedFile, hasEarlierWrites: boolean): Promise<string> {
        const original = entry.original!;
        if (!hasEarlierWrites || original.kind !== 'folder') return original.rev;
        const left = await this.files.list(original.path, {kind: ['blocks']});
        if (left.length) return original.rev;
        return (await this.files.read(original.id)).rev;
    }

    /** Validate first; commit sequentially; rollback only exact states produced by this batch. */
    async commit(dryRun = false): Promise<TransactionResult> {
        this.files.assertCurrent();
        const report = await this.validate();
        this.files.assertCurrent();
        if (dryRun || !this.staged.size) return {dryRun, files: report};
        const done: MutationReceipt[] = [];
        const options = {onCommitted: (receipt: MutationReceipt) => {done.push(receipt);}};
        // which receipt each staged entry produced: a created file has no id or canonical path before its receipt
        const produced = new Map<StagedFile, MutationReceipt>();
        let attemptedIndex = -1;
        // A batch of heavy writes (a score renders and encodes audio) must not hold the editor thread for its whole length.
        const breathe = createYielder();
        try {
            for (const entry of this.staged.values()) {
                this.files.assertCurrent();
                attemptedIndex++;
                if (this.covered.has(entry.ref)) continue; // already deleted through another view or a deleted folder
                if (attemptedIndex > 0) await breathe();
                this.files.assertCurrent();
                const before = done.length;
                if (entry.deleted) {
                    await this.files.remove(entry.ref, await this.deleteBaseRev(entry, done.length > 0), options);
                }
                else if (entry.moveTo) {
                    const moved = await this.files.move(entry.ref, entry.moveTo, entry.original!.rev, options);
                    if (entry.content !== null) await this.files.write(moved.id, entry.content, moved.rev, options);
                } else {
                    let base = entry.original?.rev ?? null;
                    /*
                     * This batch's own earlier writes can move a later file's revision without touching it (declaring a
                     * variable on one page moves the revision of every page). If only shared dependencies moved and the
                     * file still holds exactly what was staged against, write at its current revision.
                     */
                    if (base && entry.original && done.length && this.files.revisionNow(entry.ref) !== base) {
                        const original = entry.original.content;
                        base = this.files.rebasedRev(entry.ref, base, entry.baseSha256 ??
                            sha256(entry.original.encoding === 'base64' ? Uint8Array.from(atob(original), c => c.charCodeAt(0)) : original)) ?? base;
                    }
                    await this.files.write(entry.ref, entry.content ?? '', base, options);
                }
                if (done.length > before) produced.set(entry, done[done.length - 1]);
            }
        } catch (error) {
            const rollback = await rollbackReceipts(this.files, done);
            const cause = error as Partial<FileError>;
            throw new FileError(cause.code ?? 'E_COMMIT', cause.message ?? String(error), cause.path, {
                cause: cause.details,
                transaction: {committed: done.map(item => item.id), rollback,
                    failedOperation: report[attemptedIndex] ?? null,
                    notAttempted: report.slice(attemptedIndex + 1).map(item => item.ref),
                    warning: 'Best-effort CAS rollback; conflicts, permission changes and unsupported resurrection are skipped.'}
            });
        }
        const entries = [...this.staged.values()];
        return {dryRun, files: report.map((item, index) => {
            const receipt = produced.get(entries[index]) ??
                [...done].reverse().find(value => value.id === item.ref || value.path === item.path || value.path === item.to);
            // sha256 of what the file holds now (after normalising): lets a caller that keeps a local copy tell later whether
            // someone else changed it, without reading it back
            return {...item, ...(receipt ? {ref: receipt.id, ...(receipt.postRev ? {rev: receipt.postRev} : {}),
                ...(receipt.postContent !== undefined ? {path: receipt.path, sha256: sha256(receipt.postContent)} : {}),
                ...(receipt.warnings?.length ? {warnings: receipt.warnings} : {}),
                ...(receipt.notes?.length ? {notes: receipt.notes} : {}),
                ...(receipt.normalizedEqualsInput !== undefined ? {normalizedEqualsInput: receipt.normalizedEqualsInput} : {}),
                ...(receipt.firstDifference ? {firstDifference: receipt.firstDifference} : {})} : {})};
        })};
    }
}
