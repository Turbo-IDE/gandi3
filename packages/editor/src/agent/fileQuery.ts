/** Read-only AI queries over project virtual sources, never over the host filesystem.
 * Wire a request-scoped VirtualFiles into these functions; legacy VirtualFiles.search is unchanged.
 * Lines/columns are 1-based UTF-16; absolute offsets are 0-based UTF-16 (JS). End positions exclusive. No multiline search.
 * Limits cannot be raised by callers. Cursor is an opaque continuation, not an authority token.
 */
import type {FileSource, FileKind} from './virtualFiles';
import {FileError, budgetClock, createRevisionScope, createYielder, revisionBatch} from './virtualFiles';
import {sha256} from './sha256';
import {hasFoldedLists} from './foldedLists';

export interface FileQuerySource {
    assertCurrent(): void;
    sourceList(): FileSource[];
    revisionNow(source: FileSource): string;
    /** Trusted runtime generation/monotonic revision, never a client-supplied value.
     * Needed to distinguish identical manifests across project swaps or ABA changes.
     */
    getProjectRevision?(): string;
}
export const FILE_QUERY_LIMITS = Object.freeze({files: 10000, page: 500, results: 10000,
    fileChars: 1024 * 1024, scanChars: 4 * 1024 * 1024, lineChars: 65536, fileLines: 65536,
    patternChars: 256, regexChars: 128, pathChars: 4096, patterns: 32, context: 5, previewChars: 512,
    globWork: 16 * 1024 * 1024});
export interface FileFilters {
    /** Slash-separated, case-sensitive virtual paths; leading '/' on a glob is optional. */
    glob?: string;
    include?: string[];
    exclude?: string[];
    /** Raw canonical path prefix, same semantics as legacy list/search. */
    prefix?: string;
    kind?: FileKind | FileKind[];
    sort?: 'path' | 'id';
    limit?: number;
    cursor?: string;
}
export interface FileLocation {id: string; path: string; kind: FileKind; rev: string; writable: boolean}
export interface FindFilesResult {
    files: FileLocation[]; projectRevision: string; total: number;
    hasMore: boolean; truncated: boolean; nextCursor?: string;
}
export interface SearchFilesOptions extends FileFilters {
    query: string;
    syntax?: 'literal' | 'regex' | 'opcode';
    caseSensitive?: boolean;
    mode?: 'matches' | 'files' | 'count';
    context?: number;
}
export interface TextSnippet {line: number; text: string; startColumn: number; endColumn: number; clipped: boolean}
export interface FileMatch extends FileLocation {
    line: number; column: number; endLine: number; endColumn: number;
    startOffset: number; endOffset: number; preview: TextSnippet; context: TextSnippet[];
}
export interface FileCount extends FileLocation {count: number}
export interface SkippedFile {id: string; path: string; reason: 'binary' | 'file-size' | 'line-size' | 'line-count' | 'scan-budget' | 'error';
    /** reason 'error': why this one page could not be read (the other pages are unaffected) */
    message?: string; missingExtensions?: string[]}
/** A scanned block page that uses extensions which are not installed: its text is a read-only preview. */
export interface DegradedFile {id: string; path: string; missingExtensions: string[]}
export interface SearchFilesResult {
    mode: 'matches' | 'files' | 'count'; results: (FileMatch | FileLocation | FileCount)[];
    projectRevision: string; total: number; totalExact: boolean;
    totalMatches?: number; totalMatchesExact?: boolean;
    /** null means scan-budget/oversize prevented determining if another result exists. */
    hasMore: boolean | null; nextCursor?: string; truncated: boolean;
    skipped: SkippedFile[]; scannedFiles: number; scannedChars: number;
    /** Pages scanned as a read-only preview because their extensions are not installed (absent when none). */
    degraded?: DegradedFile[];
    /**
     * Some block page was searched as folded text (a long list declaration prints as a "N items" placeholder comment): list items are not
     * searchable here, so totalExact is false. Read the page with full: true to see them.
     */
    folded?: true; foldedHint?: string;
    limits: typeof FILE_QUERY_LIMITS;
}
const fail = (message: string): never => {throw new FileError('E_QUERY', message);};
const integer = (value: number | undefined, fallback: number, max: number, name: string, min = 1): number => {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result < min || result > max) fail(`${name} must be ${min}..${max}`);
    return result;
};
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

type GlobToken = {type: 'literal'; value: string} | {type: 'one'} | {type: 'star'} | {type: 'deep'} | {type: 'directories'};
/** Bounded dynamic programming, not a backtracking glob-to-RegExp translation.
 * ** is a complete path segment. '\\' escapes *, ?, or backslash; no braces/extglob/classes.
 */
const compileGlob = (pattern: string, budget: {remaining: number}): ((path: string) => boolean) => {
    if (typeof pattern !== 'string' || !pattern || pattern.length > FILE_QUERY_LIMITS.patternChars)
        fail('Invalid or oversized glob');
    if (pattern.startsWith('/')) pattern = pattern.slice(1);
    const tokens: GlobToken[] = [];
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i];
        if (char === '\\') {
            const next = pattern[++i];
            if (!next || !'*?\\'.includes(next)) fail('Glob escape must precede *, ?, or backslash');
            tokens.push({type: 'literal', value: next});
        } else if (char === '*') {
            if (pattern[i + 1] === '*') {
                if ((i > 0 && pattern[i - 1] !== '/') || (i + 2 < pattern.length && pattern[i + 2] !== '/'))
                    fail('** must occupy a complete path segment');
                i++;
                if (pattern[i + 1] === '/') {i++; tokens.push({type: 'directories'});}
                else tokens.push({type: 'deep'});
            } else tokens.push({type: 'star'});
        } else if (char === '?') tokens.push({type: 'one'});
        else tokens.push({type: 'literal', value: char});
    }
    return raw => {
        const path = raw.startsWith('/') ? raw.slice(1) : raw;
        budget.remaining -= (tokens.length + 1) * (path.length + 1);
        if (budget.remaining < 0) throw new FileError('E_QUERY_LIMIT', 'Glob work budget exceeded; narrow prefix/kind');
        let previous = new Uint8Array(path.length + 1); previous[0] = 1;
        for (const token of tokens) {
            const next = new Uint8Array(path.length + 1);
            if (token.type === 'directories') {
                // zero directories, or any prefix ending at a slash
                let reachable = false;
                for (let at = 0; at <= path.length; at++) {
                    reachable ||= !!previous[at];
                    next[at] = previous[at] || (reachable && at > 0 && path[at - 1] === '/' ? 1 : 0);
                }
            } else if (token.type === 'star' || token.type === 'deep') {
                next[0] = previous[0];
                for (let at = 1; at <= path.length; at++) next[at] = previous[at] ||
                    (next[at - 1] && (token.type === 'deep' || path[at - 1] !== '/') ? 1 : 0);
            } else {
                for (let at = 1; at <= path.length; at++) next[at] = previous[at - 1] &&
                    (token.type === 'one' ? path[at - 1] !== '/' : path[at - 1] === token.value) ? 1 : 0;
            }
            previous = next;
        }
        return !!previous[path.length];
    };
};
const normalizedFilters = (options: FileFilters) => {
    if (options.sort !== undefined && options.sort !== 'path' && options.sort !== 'id') fail('Invalid sort');
    if (options.prefix !== undefined && (typeof options.prefix !== 'string' || options.prefix.length > FILE_QUERY_LIMITS.pathChars))
        fail('Invalid prefix');
    const patterns = (value: string[] | undefined) => {
        if (value === undefined) return [];
        if (!Array.isArray(value) || value.length > FILE_QUERY_LIMITS.patterns) fail('Too many glob patterns');
        return [...new Set(value)].sort(compare);
    };
    const kinds = options.kind === undefined ? [] : Array.isArray(options.kind) ? [...new Set(options.kind)].sort(compare) : [options.kind];
    const allowed = ['blocks', 'code', 'script', 'variables', 'svg', 'png', 'pixels', 'audio', 'score',
        'overview', 'guide', 'sprite', 'order', 'rig', 'library', 'folder', 'test', 'scene'];
    if (kinds.some(kind => !allowed.includes(kind))) fail('Invalid file kind');
    const filter = {glob: options.glob ?? '**', include: patterns(options.include), exclude: patterns(options.exclude),
        prefix: options.prefix ?? '', kind: kinds, sort: options.sort ?? 'path'};
    const budget = {remaining: FILE_QUERY_LIMITS.globWork};
    const compile = (pattern: string) => compileGlob(pattern, budget);
    const glob = compile(filter.glob); const include = filter.include.map(compile); const exclude = filter.exclude.map(compile);
    return {filter, test: (file: {path: string; kind: FileKind}) => file.path.startsWith(filter.prefix) &&
        (!kinds.length || kinds.includes(file.kind)) && glob(file.path) &&
        (!include.length || include.some(test => test(file.path))) && !exclude.some(test => test(file.path))};
};
type Locator = Omit<FileLocation, 'rev'>;
interface Manifest {
    /** Only the files the query selected, stamped. */
    entries: {source: FileSource; file: FileLocation}[]; revision: string;
    /** True when the loop released the thread, so a change could have interleaved. */
    yielded: boolean; select?: (file: Locator) => boolean;
}
/*
 * Selection happens before any revision is computed: a stamp of a block page serializes project-wide state,
 * so stamping files the query will discard is the dominant cost of a query on a large project.
 * With a trusted project epoch (getProjectRevision) the snapshot identity is epoch + the (id, path, kind) structure
 * of every file + the revisions of the selected files. Without one, every file is stamped (legacy behaviour).
 */
const manifest = async (files: FileQuerySource, sort: 'path' | 'id', select?: (file: Locator) => boolean): Promise<Manifest> => {
    files.assertCurrent();
    const sources = files.sourceList();
    if (sources.length > FILE_QUERY_LIMITS.files) throw new FileError('E_QUERY_LIMIT', 'Too many virtual files for a bounded snapshot');
    const ids = new Set<string>();
    const rows = sources.map(source => {
        if (ids.has(source.id)) throw new FileError('E_QUERY_SOURCE', 'Duplicate virtual file ID');
        ids.add(source.id);
        if (source.path.length > FILE_QUERY_LIMITS.pathChars) throw new FileError('E_QUERY_LIMIT', 'Virtual path too long');
        const location: Locator = {id: source.id, path: source.path, kind: source.kind,
            writable: !!source.put && source.canWrite?.() !== false};
        return {source, location, chosen: !select || select(location)};
    });
    const trusted = files.getProjectRevision?.();
    const stamped = trusted === undefined ? rows : rows.filter(row => row.chosen);
    const stampedFiles = new Map<string, FileLocation>();
    const breathe = createYielder();
    let yielded = false;
    // One scope for the whole manifest (project-wide digests once, not once per slice); a moved epoch drops it.
    let scope = createRevisionScope();
    for (let at = 0; at < stamped.length;) {
        files.assertCurrent();
        if (trusted !== undefined && files.getProjectRevision?.() !== trusted) scope = createRevisionScope();
        const sliceStart = budgetClock();
        revisionBatch(() => {
            for (; at < stamped.length && (at === 0 || budgetClock() - sliceStart < 8); at++) {
                const row = stamped[at];
                stampedFiles.set(row.source.id, {...row.location, rev: files.revisionNow(row.source)});
            }
        }, scope);
        if (at < stamped.length && await breathe()) yielded = true;
    }
    const entries = rows.filter(row => row.chosen).map(row => ({source: row.source, file: stampedFiles.get(row.source.id)!}))
        .sort((a, b) => sort === 'id' ? compare(a.file.id, b.file.id) :
            compare(a.file.path, b.file.path) || compare(a.file.id, b.file.id));
    const byId = (a: {id: string}, b: {id: string}): number => compare(a.id, b.id);
    const revision = sha256(JSON.stringify(trusted === undefined ?
        [null, [...stampedFiles.values()].sort(byId)] :
        [trusted, rows.map(row => [row.location.id, row.location.path, row.location.kind, row.location.writable]).sort(
            (a, b) => compare(a[0] as string, b[0] as string)), entries.map(entry => entry.file).sort(byId)]));
    return {entries, revision, yielded, select};
};
const verify = async (files: FileQuerySource, initial: Manifest, sort: 'path' | 'id', changedSince = true): Promise<void> => {
    // Nothing could have interleaved with a loop that never released the thread and never awaited a source.
    if (!changedSince && !initial.yielded) return;
    if ((await manifest(files, sort, initial.select)).revision !== initial.revision)
        throw new FileError('E_QUERY_CHANGED', 'Project changed during query; restart without cursor');
};
const startAt = (cursor: string | undefined, snapshot: string, query: string): number => {
    if (cursor === undefined) return 0;
    if (typeof cursor !== 'string' || cursor.length > 1024) throw new FileError('E_QUERY_CURSOR', 'Invalid cursor');
    try {
        const value = JSON.parse(cursor);
        if (value.v !== 1 || !Number.isSafeInteger(value.at) || value.at < 1 || value.at > FILE_QUERY_LIMITS.results ||
            typeof value.snapshot !== 'string' || typeof value.query !== 'string') throw new Error();
        if (value.snapshot !== snapshot) throw new FileError('E_QUERY_CHANGED', 'Cursor project revision changed; restart without cursor');
        if (value.query !== query) throw new FileError('E_QUERY_CURSOR', 'Cursor belongs to another query');
        return value.at;
    } catch (error) {
        if (error instanceof FileError) throw error;
        throw new FileError('E_QUERY_CURSOR', 'Invalid cursor');
    }
};
const cursorFor = (at: number, snapshot: string, query: string): string => JSON.stringify({v: 1, at, snapshot, query});
export const findFiles = async (files: FileQuerySource, options: FileFilters = {}): Promise<FindFilesResult> => {
    const {filter, test} = normalizedFilters(options);
    const limit = integer(options.limit, 100, FILE_QUERY_LIMITS.page, 'limit');
    const snapshot = await manifest(files, filter.sort, test); const query = sha256(JSON.stringify(['find', filter]));
    const at = startAt(options.cursor, snapshot.revision, query);
    const all = snapshot.entries.map(entry => entry.file);
    if (at > all.length) throw new FileError('E_QUERY_CURSOR', 'Cursor position out of range');
    const hasMore = at + limit < all.length;
    await verify(files, snapshot, filter.sort, false);
    return {files: all.slice(at, at + limit), projectRevision: snapshot.revision, total: all.length,
        hasMore, truncated: hasMore, ...(hasMore ? {nextCursor: cursorFor(at + limit, snapshot.revision, query)} : {})};
};

/** Native RegExp is ONLY used with a bounded fixed-width subset. No quantifier, group,
 * alternation, backreference, lookaround, unicode/property escapes or user flags.
 * Supported: literals, . ^ $, character classes, \\d/\\D/\\w/\\W/\\s/\\S, escaped punctuation.
 * This deliberately rejects many valid JS regexes rather than trusting heuristic ReDoS checks.
 */
const matcher = (query: string, syntax: 'literal' | 'regex' | 'opcode', caseSensitive: boolean): RegExp => {
    if (typeof query !== 'string' || !query || query.length > FILE_QUERY_LIMITS.patternChars || /[\r\n]/.test(query))
        fail('Query must be nonempty, single-line and at most 256 UTF-16 units');
    let pattern = '';
    const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (syntax === 'literal') pattern = literal(query);
    else if (syntax === 'opcode') {
        // 操作码 `ext_block` 在页面文字里是 `ext.block`；扩展 id 自己带下划线时（`my_ext_go`）不知道哪个 `_` 是分界，
        // 每个位置各算一种写法。这里的「或」是拿转义过的字面量拼的，不是用户给的正则。
        const spellings = [...new Set([...query].flatMap((char, at) => char === '_' ? [`${query.slice(0, at)}.${query.slice(at + 1)}`] : []))];
        pattern = (spellings.length ? spellings : [query]).map(literal).join('|');
    } else {
        if (query.length > FILE_QUERY_LIMITS.regexChars) fail('Regex exceeds 128 UTF-16 units');
        let inClass = false; let classChars = 0;
        for (let i = 0; i < query.length; i++) {
            const char = query[i];
            if (char === '\\') {
                const next = query[++i];
                if (!next || !'dDwWsS\\.^$*+?{}()|[]/-'.includes(next)) fail('Unsupported regex escape');
                classChars++;
            } else if (inClass) {
                if (char === ']') {if (!classChars) fail('Empty regex class'); inClass = false;}
                else {if (char === '[') fail('Nested regex classes unsupported'); classChars++;}
            } else if (char === '[') {inClass = true; classChars = 0;}
            else if ('*+?{}()|]'.includes(char)) fail('Regex subset forbids quantifiers, groups and alternation');
        }
        if (inClass) fail('Unterminated regex class');
        pattern = query;
    }
    try {return new RegExp(pattern, caseSensitive ? 'g' : 'gi');}
    catch {return fail('Invalid regex');}
};
interface Line {start: number; end: number; number: number}
const linesOf = (content: string): Line[] | null => {
    const lines: Line[] = []; let start = 0;
    for (let at = 0; at < content.length; at++) if (content[at] === '\n' || content[at] === '\r') {
        if (lines.length >= FILE_QUERY_LIMITS.fileLines - 1) return null;
        lines.push({start, end: at, number: lines.length + 1});
        if (content[at] === '\r' && content[at + 1] === '\n') at++;
        start = at + 1;
    }
    lines.push({start, end: content.length, number: lines.length + 1});
    return lines;
};
const snippet = (content: string, line: Line, focus = 0): TextSnippet => {
    const length = line.end - line.start;
    const start = Math.max(0, Math.min(focus - 80, length - FILE_QUERY_LIMITS.previewChars));
    const end = Math.min(length, start + FILE_QUERY_LIMITS.previewChars);
    return {line: line.number, text: content.slice(line.start + start, line.start + end),
        startColumn: start + 1, endColumn: end + 1, clipped: start > 0 || end < length};
};
export const searchFiles = async (files: FileQuerySource, options: SearchFilesOptions): Promise<SearchFilesResult> => {
    const {filter, test} = normalizedFilters(options);
    const limit = integer(options.limit, 100, FILE_QUERY_LIMITS.page, 'limit');
    const context = integer(options.context, 0, FILE_QUERY_LIMITS.context, 'context', 0);
    const mode = options.mode ?? 'matches'; const syntax = options.syntax ?? 'literal';
    if (!['matches', 'files', 'count'].includes(mode) || !['literal', 'regex', 'opcode'].includes(syntax)) fail('Invalid search mode/syntax');
    if (options.caseSensitive !== undefined && typeof options.caseSensitive !== 'boolean') fail('caseSensitive must be boolean');
    const regex = matcher(options.query, syntax, options.caseSensitive ?? false);
    const snapshot = await manifest(files, filter.sort, test);
    const query = sha256(JSON.stringify(['search', filter, options.query, syntax, options.caseSensitive ?? false, mode, context]));
    const at = startAt(options.cursor, snapshot.revision, query);
    const results: SearchFilesResult['results'] = []; const skipped: SkippedFile[] = []; const degraded: DegradedFile[] = [];
    let scannedFiles = 0; let scannedChars = 0; let matches = 0; let capped = false; let incomplete = false;
    let total = 0; let foldedPages = 0;
    const emit = (make: () => SearchFilesResult['results'][number]) => {
        if (total >= at && total < at + limit) results.push(make());
        total++;
    };
    const candidates = snapshot.entries;
    const breathe = createYielder();
    outer: for (const {source, file} of candidates) {
        files.assertCurrent();
        await breathe();
        files.assertCurrent();
        const skip = (reason: SkippedFile['reason']) => {skipped.push({id: file.id, path: file.path, reason});};
        if (file.kind === 'png' || file.kind === 'audio') {skip('binary'); continue;}
        if (scannedChars >= FILE_QUERY_LIMITS.scanChars) {skip('scan-budget'); incomplete = true; continue;}
        let raw: ReturnType<FileSource['get']>;
        let value: string | Uint8Array;
        try {
            raw = source.get();
            // A synchronous getter cannot interleave with anything: the closing verify() covers the whole pass.
            value = typeof (raw as Promise<unknown>)?.then === 'function' ? await raw : raw as string | Uint8Array;
        } catch (error) {
            // One page that cannot be printed (blocks the schema does not know) must not fail the whole search.
            if (!(error instanceof FileError) || error.code !== 'E_UNKNOWN_BLOCK') throw error;
            files.assertCurrent();
            const missing = (error.details as {missing?: Array<{extension: string}>} | undefined)?.missing;
            skipped.push({id: file.id, path: file.path, reason: 'error', message: error.message,
                ...(missing?.length ? {missingExtensions: [...new Set(missing.map(item => item.extension))]} : {})});
            incomplete = true;
            continue;
        }
        files.assertCurrent();
        if (source.kind === 'blocks' && source.extensionNeeds) {
            const needs = source.extensionNeeds();
            if (needs.size) degraded.push({id: file.id, path: file.path, missingExtensions: [...needs.keys()]});
        }
        if (value !== raw) {
            if (files.revisionNow(source) !== file.rev) throw new FileError('E_QUERY_CHANGED', 'File changed during search');
        }
        if (typeof value !== 'string') {skip('binary'); continue;}
        if (value.length > FILE_QUERY_LIMITS.fileChars) {skip('file-size'); incomplete = true; continue;}
        if (scannedChars + value.length > FILE_QUERY_LIMITS.scanChars) {skip('scan-budget'); incomplete = true; continue;}
        scannedChars += value.length; scannedFiles++;
        if (source.kind === 'blocks' && hasFoldedLists(value)) foldedPages++;
        const lines = linesOf(value);
        if (!lines) {skip('line-count'); incomplete = true; continue;}
        let count = 0; let longLine = false;
        for (const line of lines) {
            if (line.end - line.start > FILE_QUERY_LIMITS.lineChars) {longLine = true; incomplete = true; continue;}
            const text = value.slice(line.start, line.end); regex.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = regex.exec(text)) !== null) {
                // One lookahead beyond the result/match cap establishes true hasMore without unbounded allocation.
                if (matches >= FILE_QUERY_LIMITS.results) {capped = true;
                    if (mode === 'count' && count) emit(() => ({...file, count}));
                    if (longLine) skip('line-size');
                    break outer;
                }
                count++; matches++;
                if (mode === 'matches') {
                    const index = match.index; const width = match[0].length;
                    const column = index + 1; const endColumn = column + width;
                    emit(() => ({...file, line: line.number, column, endLine: line.number, endColumn,
                        startOffset: line.start + index, endOffset: line.start + index + width,
                        preview: snippet(value, line, index),
                        context: lines.slice(Math.max(0, line.number - 1 - context), line.number + context)
                            .filter(other => other !== line).map(other => snippet(value, other))}));
                }
                if (mode === 'files') {emit(() => file); break;}
                // Anchors/zero-width class patterns must advance explicitly, including at end of line.
                if (match[0].length === 0) regex.lastIndex = match.index + 1;
            }
            if (mode === 'files' && count) break;
        }
        if (mode === 'count' && count) emit(() => ({...file, count}));
        if (longLine) skip('line-size');
    }
    await verify(files, snapshot, filter.sort);
    if (at > total) throw new FileError('E_QUERY_CURSOR', 'Cursor position out of range');
    const knownMore = at + limit < total;
    const hasMore = knownMore || capped ? true : incomplete ? null : false;
    const exact = !capped && !incomplete && !foldedPages;
    return {mode, results, projectRevision: snapshot.revision,
        total, totalExact: exact,
        ...(mode !== 'files' ? {totalMatches: matches, totalMatchesExact: exact} : {}),
        hasMore, ...(knownMore ? {nextCursor: cursorFor(at + limit, snapshot.revision, query)} : {}),
        truncated: knownMore || capped || incomplete, skipped, scannedFiles, scannedChars,
        ...(degraded.length ? {degraded} : {}),
        ...(foldedPages ? {folded: true as const, foldedHint: `${foldedPages} block page(s) fold long list declarations to [/* N items */]; list items are not searched (read the page with full: true)`} : {}),
        limits: FILE_QUERY_LIMITS};
};

export interface ReadFileLinesOptions {ref: string; startLine?: number; endLine?: number; expectedRev?: string}
/** Optional read_file range proposal. Full projection is still materialized by the source;
 * this is bounded output, not streaming random-access IO. Binary is explicitly unsupported.
 */
export const readFileLines = async (files: FileQuerySource, options: ReadFileLinesOptions) => {
    if (!options.ref) fail('ref is required');
    const startLine = integer(options.startLine, 1, Number.MAX_SAFE_INTEGER, 'startLine');
    const endLine = integer(options.endLine, startLine + 199, Number.MAX_SAFE_INTEGER, 'endLine');
    if (endLine < startLine || endLine - startLine + 1 > FILE_QUERY_LIMITS.page) fail('Range must contain 1..500 lines');
    const snapshot = await manifest(files, 'path', file => file.id === options.ref || file.path === options.ref);
    const entries = snapshot.entries;
    if (!entries.length) throw new FileError('E_NOT_FOUND', 'No virtual file', options.ref);
    if (entries.length !== 1) throw new FileError('E_AMBIGUOUS', 'Ambiguous virtual path; use ID', options.ref);
    const {source, file} = entries[0];
    if (options.expectedRev !== undefined && options.expectedRev !== file.rev) throw new FileError('E_QUERY_CHANGED', 'Read revision changed');
    if (file.kind === 'png' || file.kind === 'audio') throw new FileError('E_ENCODING', 'Line range requires text');
    const content = await source.get(); files.assertCurrent();
    if (typeof content !== 'string') throw new FileError('E_ENCODING', 'Line range requires text');
    if (content.length > FILE_QUERY_LIMITS.fileChars) throw new FileError('E_QUERY_LIMIT', 'File exceeds bounded line reader');
    const lines = linesOf(content);
    if (!lines) throw new FileError('E_QUERY_LIMIT', 'File exceeds bounded line count');
    if (startLine > lines.length) fail('startLine exceeds totalLines');
    const selected = lines.slice(startLine - 1, endLine);
    const first = selected[0]; const last = selected[selected.length - 1];
    if (last.end - first.start > FILE_QUERY_LIMITS.lineChars) throw new FileError('E_QUERY_LIMIT', 'Range exceeds 65536 UTF-16 units');
    await verify(files, snapshot, 'path');
    return {...file, encoding: 'utf8' as const, content: content.slice(first.start, last.end),
        range: {startLine, endLine: last.number, startOffset: first.start, endOffset: last.end,
            totalLines: lines.length, totalChars: content.length, columnUnit: 'utf16' as const},
        hasMore: last.number < lines.length, truncated: startLine > 1 || last.number < lines.length};
};
// Tool-shaped aliases, useful for direct request-scoped wiring.
export {findFiles as find_files, searchFiles as search_files};
