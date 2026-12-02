/** Exact, sequential UTF-8 replacements over existing revision-checked virtual files. */
import {FileError, type CheckResult, type FileContent, type MutationReceipt, type VirtualFiles} from './virtualFiles';
import {sha256} from './sha256';

export const EXACT_EDIT_LIMITS = Object.freeze({textBytes: 512 * 1024, fileBytes: 1024 * 1024,
    inputBytes: 1024 * 1024, edits: 50, diffBytes: 64 * 1024, diffLines: 500});
export interface ExactEdit {oldText: string; newText: string; replaceAll?: boolean}
export interface EditFileArgs {ref: string; baseRev: string; edits: ExactEdit[]; dryRun?: boolean}
export interface EditFileHooks {beforeCommit?(content: string, file: FileContent): Promise<void> | void}
export interface DiffInput {bytes: number; sha256: string; lines: number; endsWithNewline: boolean}
export interface ExactDiff {
    /** One honest contiguous line span, including unchanged interior lines; not a minimal edit script. */
    algorithm: 'contiguous-line-span'; minimal: false; changed: boolean; truncated: boolean;
    before: DiffInput; after: DiffInput;
    hunks: Array<{oldStart: number; oldLines: number; newStart: number; newLines: number;
        /** Strings retain their original line endings, including CRLF and missing final newline. */
        removed: string[]; added: string[];
        omitted: {removedLines: number; addedLines: number; marker: string | null}}>;
}
export interface EditCount {index: number; replacements: number; mode: 'unique' | 'all-nonoverlapping'}
interface EditResultBase {
    id: string; path: string; baseRev: string; dryRun: boolean; committed: boolean;
    valid: boolean; check: CheckResult | null; checkDiagnostics: {total: number; returned: number; truncated: boolean} | null;
    edits: EditCount[]; plannedDiff: ExactDiff;
}
export interface EditPreview extends EditResultBase {
    dryRun: true; committed: false; postRev: null; actualDiff: null; projectionDiff: null;
    desiredMatchesActual: null; projectionSideEffects: null;
}
export interface EditCommitted extends EditResultBase {
    dryRun: false; committed: true; postRev: string; actualDiff: ExactDiff; projectionDiff: ExactDiff;
    desiredMatchesActual: boolean; projectionSideEffects: boolean;
    /** DSL compile warnings / notes of a blocks page (only present when there are any) */
    warnings?: unknown[]; notes?: string[]; normalizedEqualsInput?: boolean;
    firstDifference?: {line: number; input: string; normalized: string};
}
export type EditFileResult = EditPreview | EditCommitted;

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;
const fail = (code: string, message: string, path?: string, details?: unknown): never => {
    throw new FileError(code, message, path, details);
};
const utf8 = (text: string, path?: string): void => {
    // TextEncoder silently substitutes lone surrogates; exact UTF-8 editing must not do so.
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = text.charCodeAt(++i);
            if (!(next >= 0xdc00 && next <= 0xdfff)) fail('E_ENCODING', 'Text contains an unpaired surrogate', path);
        } else if (unit >= 0xdc00 && unit <= 0xdfff) fail('E_ENCODING', 'Text contains an unpaired surrogate', path);
    }
};
const cap = (text: string, maximum: number, label: string, path?: string): number => {
    // Avoid allocating encoded copies of obviously oversized strings.
    if (text.length > maximum) fail('E_EDIT_LIMIT', `${label} exceeds ${maximum} UTF-8 bytes`, path);
    utf8(text, path);
    const bytes = byteLength(text);
    if (bytes > maximum) fail('E_EDIT_LIMIT', `${label} exceeds ${maximum} UTF-8 bytes`, path);
    return bytes;
};
const validate = (args: EditFileArgs): EditFileArgs => {
    if (!args || typeof args !== 'object' || typeof args.ref !== 'string' || !args.ref ||
        typeof args.baseRev !== 'string' || !args.baseRev)
        fail('E_ARGS', 'ref and nonempty string baseRev are required; creation is not supported');
    if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') fail('E_ARGS', 'dryRun must be boolean', args.ref);
    if (!Array.isArray(args.edits) || args.edits.length < 1 || args.edits.length > EXACT_EDIT_LIMITS.edits)
        fail('E_ARGS', 'edits must contain 1..50 replacements', args.ref);
    let total = 0;
    const edits = args.edits.map((edit, index) => {
        if (!edit || typeof edit.oldText !== 'string' || !edit.oldText || typeof edit.newText !== 'string' ||
            (edit.replaceAll !== undefined && typeof edit.replaceAll !== 'boolean'))
            fail('E_ARGS', `Edit ${index} requires nonempty oldText, string newText and optional boolean replaceAll`, args.ref);
        total += cap(edit.oldText, EXACT_EDIT_LIMITS.textBytes, 'oldText', args.ref) +
            cap(edit.newText, EXACT_EDIT_LIMITS.textBytes, 'newText', args.ref);
        if (total > EXACT_EDIT_LIMITS.inputBytes) fail('E_EDIT_LIMIT', 'Combined edit text exceeds 1 MiB', args.ref);
        return {oldText: edit.oldText, newText: edit.newText, replaceAll: edit.replaceAll === true};
    });
    // Own the request before the first await: callers cannot change the plan while a hook is pending.
    return {ref: args.ref, baseRev: args.baseRev, edits, dryRun: args.dryRun === true};
};
const prepare = (before: string, edits: ExactEdit[], path: string): {content: string; counts: EditCount[]} => {
    let content = before;
    const counts: EditCount[] = [];
    edits.forEach((edit, index) => {
        const first = content.indexOf(edit.oldText);
        if (first < 0) fail('E_MATCH', `Edit ${index}: oldText was not found`, path, {index, reason: 'not-found', matches: 0});
        // Advance one UTF-16 unit, not oldText.length, so aa in aaa is ambiguous.
        if (!edit.replaceAll && content.indexOf(edit.oldText, first + 1) >= 0)
            fail('E_MATCH', `Edit ${index}: oldText is ambiguous (including overlapping occurrences)`, path,
                {index, reason: 'ambiguous', matchesAtLeast: 2});
        let count = 1;
        if (edit.replaceAll) {
            for (let at = first + edit.oldText.length; (at = content.indexOf(edit.oldText, at)) >= 0;
                at += edit.oldText.length) count++;
        }
        const nextBytes = byteLength(content) + count * (byteLength(edit.newText) - byteLength(edit.oldText));
        if (nextBytes > EXACT_EDIT_LIMITS.fileBytes) fail('E_EDIT_LIMIT', `Edit ${index}: result exceeds 1 MiB`, path);
        if (edit.replaceAll) content = content.split(edit.oldText).join(edit.newText);
        else content = content.slice(0, first) + edit.newText + content.slice(first + edit.oldText.length);
        counts.push({index, replacements: count, mode: edit.replaceAll ? 'all-nonoverlapping' : 'unique'});
    });
    return {content, counts};
};
const linesOf = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
const inputInfo = (text: string, lines: string[]): DiffInput => ({bytes: byteLength(text), sha256: sha256(text),
    lines: lines.length, endsWithNewline: /[\r\n]$/.test(text)});
const diff = (before: string, after: string, maximumBytes: number, maximumLines: number): ExactDiff => {
    const oldLines = linesOf(before); const newLines = linesOf(after);
    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
    let suffix = 0;
    while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix &&
        oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
    const removedCount = oldLines.length - prefix - suffix; const addedCount = newLines.length - prefix - suffix;
    const result: ExactDiff = {algorithm: 'contiguous-line-span', minimal: false, changed: before !== after,
        truncated: false, before: inputInfo(before, oldLines), after: inputInfo(after, newLines), hunks: []};
    if (!result.changed) return result;
    const hunk: ExactDiff['hunks'][number] = {oldStart: prefix + 1, oldLines: removedCount,
        newStart: prefix + 1, newLines: addedCount, removed: [], added: [],
        omitted: {removedLines: removedCount, addedLines: addedCount, marker: '… omitted …'}};
    result.hunks.push(hunk);
    // Budget JSON-escaped UTF-8, not raw text (control characters can expand sixfold).
    let available = maximumBytes - byteLength(JSON.stringify(result)) - 128;
    let remaining = maximumLines;
    let oldAt = 0; let newAt = 0; let oldBlocked = false; let newBlocked = false;
    while (remaining > 0 && ((!oldBlocked && oldAt < removedCount) || (!newBlocked && newAt < addedCount))) {
        for (const side of ['removed', 'added'] as const) {
            const at = side === 'removed' ? oldAt : newAt;
            const count = side === 'removed' ? removedCount : addedCount;
            const blocked = side === 'removed' ? oldBlocked : newBlocked;
            if (blocked || at >= count || remaining === 0) continue;
            const line = (side === 'removed' ? oldLines : newLines)[prefix + at];
            const size = byteLength(JSON.stringify(line)) + 1;
            if (size > available) {
                if (side === 'removed') oldBlocked = true; else newBlocked = true;
                continue;
            }
            hunk[side].push(line); available -= size; remaining--;
            if (side === 'removed') oldAt++; else newAt++;
        }
    }
    hunk.omitted.removedLines -= oldAt; hunk.omitted.addedLines -= newAt;
    result.truncated = hunk.omitted.removedLines > 0 || hunk.omitted.addedLines > 0;
    if (!result.truncated) hunk.omitted.marker = null;
    return result;
};
const assertUnchanged = (files: VirtualFiles, file: FileContent): void => {
    files.assertCurrent();
    const rev = files.revisionNow(file.id);
    if (rev !== file.rev) fail('E_CONFLICT', 'File or shared dependencies changed; read again and reapply the edit', file.path,
        {expectedRev: file.rev, actualRev: rev, cas: 'full-state', retry: 'read file and reapply'});
    const source = files.sourceList().find(candidate => candidate.id === file.id);
    if (!source?.put) fail('E_READ_ONLY', 'Exact edit requires an existing writable file', file.path);
    if (source?.canWrite?.() === false) fail('E_PERM', 'Editing unavailable', file.path);
};
const receiptSummary = (receipt: MutationReceipt) => ({op: receipt.op, id: receipt.id, path: receipt.path,
    baseRev: receipt.before?.rev ?? null, postRev: receipt.postRev,
    ...(typeof receipt.postContent === 'string' ? {bytes: byteLength(receipt.postContent), sha256: sha256(receipt.postContent)} : {})});

/** No creation, installation, evaluation, normalization or automatic conflict retry. */
export async function editFile(files: VirtualFiles, request: EditFileArgs, hooks: EditFileHooks = {}): Promise<EditFileResult> {
    files.assertCurrent();
    const args = validate(request);
    const before = await files.read(args.ref);
    files.assertCurrent();
    // Stale revisions take precedence over preparation/match errors and all hooks/checkers.
    if (before.rev !== args.baseRev) fail('E_CONFLICT', 'Stale baseRev; read again and reapply the intended edit', before.path,
        {expectedRev: args.baseRev, actualRev: before.rev, cas: 'full-state', retry: 'read file and reapply'});
    assertUnchanged(files, before);
    if (before.encoding !== 'utf8') fail('E_ENCODING', 'Exact edit only supports UTF-8 text files', before.path);
    cap(before.content, EXACT_EDIT_LIMITS.fileBytes, 'File', before.path);
    const planned = prepare(before.content, args.edits, before.path);
    const partitions = args.dryRun ? 1 : 3;
    // All three diffs together fit below 64 KiB / 500 displayed lines, including JSON metadata.
    const diffBytes = Math.floor((EXACT_EDIT_LIMITS.diffBytes - 4096) / partitions);
    const diffLines = Math.floor(EXACT_EDIT_LIMITS.diffLines / partitions);
    const plannedDiff = diff(before.content, planned.content, diffBytes, diffLines);
    let check: CheckResult | null = null;
    if (before.kind === 'blocks' || files.hasChecker(before.id)) check = await files.check(before.id, planned.content);
    assertUnchanged(files, before);
    // Keep the verdict from the FULL checker result, but never return an unbounded diagnostic list.
    let returnedCheck: CheckResult | null = null;
    let checkDiagnostics: EditResultBase['checkDiagnostics'] = null;
    if (check) {
        const diagnostics: CheckResult['diagnostics'] = [];
        let budget = 8192;
        for (const item of check.diagnostics.slice(0, 50)) {
            const diagnostic = {code: item.code.slice(0, 100), message: item.message.slice(0, 500),
                ...(item.line !== undefined ? {line: item.line} : {}),
                ...(item.column !== undefined ? {column: item.column} : {}), severity: item.severity,
                ...(item.path ? {path: item.path.slice(0, 256)} : {})};
            const size = byteLength(JSON.stringify(diagnostic));
            if (size > budget) break;
            budget -= size; diagnostics.push(diagnostic as CheckResult['diagnostics'][number]);
        }
        returnedCheck = {valid: check.valid, diagnostics};
        checkDiagnostics = {total: check.diagnostics.length, returned: diagnostics.length,
            truncated: diagnostics.length < check.diagnostics.length || check.diagnostics.some(item =>
                item.message.length > 500 || item.code.length > 100 || (item.path?.length ?? 0) > 256 || !!item.fix)};
    }
    const common: EditResultBase = {id: before.id, path: before.path, baseRev: before.rev,
        dryRun: args.dryRun === true, committed: false, valid: check?.valid ?? true,
        check: returnedCheck, checkDiagnostics, edits: planned.counts, plannedDiff};
    if (args.dryRun) return {...common, dryRun: true, committed: false, postRev: null,
        actualDiff: null, projectionDiff: null, desiredMatchesActual: null, projectionSideEffects: null};
    if (check && !check.valid) fail('E_CHECK', 'Planned blocks/text failed validation; no edit was committed', before.path,
        {...common, committed: false});
    if (hooks.beforeCommit) {
        await hooks.beforeCommit(planned.content, {...before});
        assertUnchanged(files, before);
    }
    let receipt: MutationReceipt | undefined;
    // DSL warnings / notes the compiler produced for this write (blocks pages only; absent otherwise)
    let outcome: Record<string, unknown> = {};
    const committedResult = (owned: MutationReceipt): EditCommitted => {
        if (typeof owned.postContent !== 'string' || !owned.postRev)
            fail('E_CAS_PROTOCOL', 'Write receipt did not retain exact UTF-8 post-content/revision', owned.path);
        const actual = owned.postContent as string;
        return {...common, id: owned.id, path: owned.path, dryRun: false, committed: true, postRev: owned.postRev!,
            actualDiff: diff(before.content, actual, diffBytes, diffLines),
            projectionDiff: diff(planned.content, actual, diffBytes, diffLines),
            desiredMatchesActual: planned.content === actual, projectionSideEffects: planned.content !== actual, ...outcome};
    };
    try {
        // Keep the original revision. VFS rechecks permission, cancellation and full CAS at its commit boundary.
        const written = await files.write(before.id, planned.content, before.rev, {onCommitted: owned => {
            // Own these scalar receipt facts before observers/reentrant code can alter the shared receipt object.
            receipt = {...owned, before: owned.before ? {...owned.before} : null};
        }});
        for (const key of ['warnings', 'notes', 'normalizedEqualsInput', 'firstDifference'] as const)
            if (key in written) outcome[key] = (written as unknown as Record<string, unknown>)[key];
        files.assertCurrent();
        if (!receipt) fail('E_CAS_PROTOCOL', 'Write completed without a synchronous commit receipt', before.path);
        if (typeof receipt!.postContent !== 'string' || !receipt!.postRev)
            fail('E_CAS_PROTOCOL', 'Write receipt did not retain exact UTF-8 post-content/revision', receipt!.path);
        cap(receipt!.postContent as string, EXACT_EDIT_LIMITS.fileBytes, 'Written file', receipt!.path);
        return committedResult(receipt!);
    } catch (error) {
        if (!receipt) throw error;
        // Mutation has happened: retain ownership facts even when put, observers or cancellation fail afterward.
        // Never pretend to roll back and never read a later human edit to manufacture the actual diff.
        let preview: EditCommitted | null = null;
        try {preview = committedResult(receipt);} catch { /* The raw receipt still identifies the owned commit. */ }
        const original = error instanceof FileError ? error : null;
        throw new FileError(original?.code ?? 'E_COMMITTED',
            `Edit was committed, but completion failed: ${error instanceof Error ? error.message : String(error)}`,
            receipt.path, {committed: true, rollback: 'not-attempted', commitReceipt: receiptSummary(receipt),
                preview, originalDetails: original?.details});
    }
}
