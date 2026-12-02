/** Slice an already revision-checked UTF-8 VFS read; never invent a revision for partial content. */
import {FileError, type FileContent} from './virtualFiles';

export interface FileReadRange {offset?: number; limit?: number}
export const sliceFileRead = (file: FileContent, range: FileReadRange): FileContent & {
    partial?: boolean; range?: {startLine: number; endLine: number; totalLines: number; hasMore: boolean};
} => {
    if (range.offset === undefined && range.limit === undefined) return file;
    if (file.encoding !== 'utf8') throw new FileError('E_BINARY_RANGE', 'Line ranges only apply to UTF-8 files', file.path);
    const offset = range.offset ?? 1;
    const limit = range.limit ?? 200;
    if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 2000) {
        throw new FileError('E_ARGS', 'offset must be a positive line number; limit must be 1..2000', file.path);
    }
    const lines = file.content.split(/\r\n|\n|\r/);
    if (offset > lines.length) throw new FileError('E_RANGE', `offset ${offset} exceeds total lines ${lines.length}`, file.path,
        {totalLines: lines.length});
    const endLine = Math.min(lines.length, offset + limit - 1);
    const content = lines.slice(offset - 1, endLine).join('\n');
    if (content.length > 1_000_000) throw new FileError('E_READ_LIMIT', 'Requested line range exceeds one million UTF-16 units',
        file.path, {fix: 'Request a smaller limit or search_files to locate bounded previews'});
    return {...file, content, partial: offset !== 1 || endLine < lines.length,
        range: {startLine: offset, endLine, totalLines: lines.length, hasMore: endLine < lines.length}};
};
