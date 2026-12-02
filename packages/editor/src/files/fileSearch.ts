import {currentFiles, isTextExtension, readFileById, type GandiFile} from './gandiFiles';
import {getModel} from './fileSession';
import {toLf} from './textDiff';

/**
 * 在文件中搜索：跨作品里所有文本代码文件（所有角色加根目录）找一段文字。
 *
 * 内容取编辑器里正在改的那一份（还没写回 VM 的字也搜得到），没打开过的文件才读 VM。
 * 大文件（超过 1 MB）跳过，单文件和总命中数都有上限，搜的过程每隔几毫秒让出主线程，
 * 新的输入来了（`token.cancelled`）立刻放弃旧的这一轮。
 */

export interface SearchOptions {
    caseSensitive: boolean;
    wholeWord: boolean;
    regex: boolean;
}

export interface SearchHit {
    /** 都从 1 起。 */
    line: number;
    column: number;
    length: number;
    /** 命中所在行（截成一段能看的长度）和命中在这段里的起点。 */
    preview: string;
    previewStart: number;
}

export interface FileResult {
    file: GandiFile;
    hits: SearchHit[];
    /** 这个文件命中数到了上限，后面的没列。 */
    capped: boolean;
}

export interface SearchSummary {
    files: number;
    hits: number;
    /** 因为超过 1 MB 没搜的文件数。 */
    skipped: number;
    /** 总命中数到了上限，提前停了。 */
    truncated: boolean;
}

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_PER_FILE = 100;
export const MAX_TOTAL = 1000;
/** 一行超过这么长（压缩过的脚本）只搜前面这一段，免得一行拖死整轮。 */
const MAX_LINE = 10000;
/** 命中预览的前后各留多少字。 */
const CONTEXT_BEFORE = 24;
const CONTEXT_LENGTH = 140;
/** 每搜这么久让出一次主线程。 */
const SLICE_MS = 10;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 把搜索词编成正则；写错了的正则返回错误说明。 */
export const buildMatcher = (query: string, options: SearchOptions): {re: RegExp} | {error: string} => {
    if (!query) {
        return {error: ''};
    }
    let source = options.regex ? query : escapeRegex(query);
    if (options.wholeWord) {
        source = `\\b(?:${source})\\b`;
    }
    try {
        return {re: new RegExp(source, options.caseSensitive ? 'g' : 'gi')};
    } catch (err) {
        return {error: (err as Error).message.replace(/^Invalid regular expression: /, '')};
    }
};

const textOf = (id: string): string => getModel(id)?.getValue() ?? toLf(readFileById(id));

const previewOf = (line: string, start: number): {preview: string; previewStart: number} => {
    const from = Math.max(0, start - CONTEXT_BEFORE);
    const cut = line.slice(from, from + CONTEXT_LENGTH);
    const lead = from > 0 ? '…' : '';
    return {preview: lead + cut, previewStart: lead.length + (start - from)};
};

/**
 * 跑一轮搜索。每个有命中的文件通过 `onResult` 交出一份结果；`token.cancelled` 变真就停下（返回 null）。
 */
export const searchFiles = async (
    query: string,
    options: SearchOptions,
    token: {cancelled: boolean},
    onResult: (result: FileResult) => void
): Promise<SearchSummary | null> => {
    const matcher = buildMatcher(query, options);
    if (!('re' in matcher)) {
        return {files: 0, hits: 0, skipped: 0, truncated: false};
    }
    const {re} = matcher;
    const files = currentFiles()
        .filter(f => isTextExtension(f.dataFormat))
        .sort((a, b) => a.path.localeCompare(b.path));
    const summary: SearchSummary = {files: 0, hits: 0, skipped: 0, truncated: false};
    let sliceStart = performance.now();
    for (const file of files) {
        if (token.cancelled) {
            return null;
        }
        if (file.size > MAX_FILE_BYTES) {
            summary.skipped += 1;
            continue;
        }
        const lines = textOf(file.id).split('\n');
        const hits: SearchHit[] = [];
        let capped = false;
        for (let i = 0; i < lines.length && !capped; i++) {
            const line = lines[i].length > MAX_LINE ? lines[i].slice(0, MAX_LINE) : lines[i];
            re.lastIndex = 0;
            let m: RegExpExecArray | null = re.exec(line);
            while (m) {
                if (m[0].length === 0) {
                    // 空匹配（比如 ^ 或 a*）没有可显示的内容，也会让 exec 原地打转
                    re.lastIndex += 1;
                } else {
                    hits.push({line: i + 1, column: m.index + 1, length: m[0].length, ...previewOf(line, m.index)});
                    if (hits.length >= MAX_PER_FILE) {
                        capped = true;
                        break;
                    }
                }
                m = re.exec(line);
            }
            if (performance.now() - sliceStart > SLICE_MS) {
                await new Promise<void>(resolve => window.setTimeout(resolve, 0));
                if (token.cancelled) {
                    return null;
                }
                sliceStart = performance.now();
            }
        }
        if (hits.length > 0) {
            const room = MAX_TOTAL - summary.hits;
            const kept = hits.length > room ? hits.slice(0, room) : hits;
            summary.files += 1;
            summary.hits += kept.length;
            onResult({file, hits: kept, capped: capped || kept.length < hits.length});
            if (summary.hits >= MAX_TOTAL) {
                summary.truncated = true;
                break;
            }
        }
    }
    return summary;
};
