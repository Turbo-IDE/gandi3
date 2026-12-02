import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import FileIcon from './FileIcon';
import {folderOf} from './codeFiles';
import {requestGoto} from './gotoRequest';
import {openPinnedFile} from './followView';
import {
    buildMatcher, MAX_PER_FILE, searchFiles,
    type FileResult, type SearchHit, type SearchOptions, type SearchSummary
} from './fileSearch';
import './file-search.css';

/**
 * 在文件中搜索（Ctrl+Shift+F）：输入即搜，结果按文件分组，点一条在钉住的标签里打开并跳到那一处。
 *
 * 样子沿用 Ctrl+P 的那张卡片（file-picker.css）。上一次的搜索词和三个开关记在模块里，
 * 关掉再开还在，Monaco 里选了字就拿它覆盖。
 */

const DEBOUNCE_MS = 180;

let lastQuery = '';
let lastOptions: SearchOptions = {caseSensitive: false, wholeWord: false, regex: false};

interface Row {
    kind: 'file' | 'hit';
    result: FileResult;
    hit?: SearchHit;
    key: string;
}

const Highlighted: React.FC<{hit: SearchHit}> = ({hit}) => (
    <>
        {hit.preview.slice(0, hit.previewStart)}
        <mark className="fsr-mark">{hit.preview.slice(hit.previewStart, hit.previewStart + hit.length)}</mark>
        {hit.preview.slice(hit.previewStart + hit.length)}
    </>
);

const FileSearchDialog: React.FC<{prefill: string; onClose: () => void}> = ({prefill, onClose}) => {
    const [query, setQuery] = useState(prefill || lastQuery);
    const [options, setOptions] = useState<SearchOptions>(lastOptions);
    const [results, setResults] = useState<FileResult[]>([]);
    const [summary, setSummary] = useState<SearchSummary | null>(null);
    const [searching, setSearching] = useState(false);
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [at, setAt] = useState(0);
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);

    useEffect(() => {
        input.current?.focus();
        input.current?.select();
    }, []);

    const matcher = useMemo(() => buildMatcher(query, options), [query, options]);
    const problem = 'error' in matcher ? matcher.error : '';

    // 输入即搜：停手一会儿再跑，新的一轮来了旧的放弃。
    useEffect(() => {
        lastQuery = query;
        lastOptions = options;
        setAt(0);
        setFolded(new Set());
        if (!query || problem) {
            setResults([]);
            setSummary(null);
            setSearching(false);
            return undefined;
        }
        const token = {cancelled: false};
        setSearching(true);
        const timer = window.setTimeout(() => {
            setResults([]);
            setSummary(null);
            const found: FileResult[] = [];
            let queued = 0;
            searchFiles(query, options, token, result => {
                found.push(result);
                // 一批批刷新，别每个文件重画一次
                if (!queued) {
                    queued = window.setTimeout(() => {
                        queued = 0;
                        if (!token.cancelled) {
                            setResults([...found]);
                        }
                    }, 60);
                }
            }).then(done => {
                if (done && !token.cancelled) {
                    window.clearTimeout(queued);
                    setResults([...found]);
                    setSummary(done);
                    setSearching(false);
                }
            });
        }, DEBOUNCE_MS);
        return () => {
            token.cancelled = true;
            window.clearTimeout(timer);
        };
    }, [query, options, problem]);

    const rows = useMemo<Row[]>(() => results.flatMap(result => {
        const fileRow: Row = {kind: 'file', result, key: `f:${result.file.id}`};
        return folded.has(result.file.id)
            ? [fileRow]
            : [fileRow, ...result.hits.map((hit, i) => ({kind: 'hit' as const, result, hit, key: `h:${result.file.id}:${i}`}))];
    }), [results, folded]);

    const index = Math.min(at, Math.max(rows.length - 1, 0));
    useEffect(() => {
        list.current?.querySelector('.is-current')?.scrollIntoView({block: 'nearest'});
    }, [index, rows.length]);

    const open = (row: Row): void => {
        if (row.kind === 'file') {
            setFolded(now => {
                const next = new Set(now);
                if (!next.delete(row.result.file.id)) {
                    next.add(row.result.file.id);
                }
                return next;
            });
            return;
        }
        const hit = row.hit!;
        onClose();
        openPinnedFile(row.result.file.id);
        requestGoto({fileId: row.result.file.id, line: hit.line, column: hit.column, length: hit.length});
    };

    const toggle = (key: keyof SearchOptions) => (): void => {
        setOptions(now => ({...now, [key]: !now[key]}));
        input.current?.focus();
    };

    const total = summary?.hits ?? results.reduce((n, r) => n + r.hits.length, 0);
    const status = problem ? problem :
        !query ? '' :
            searching && results.length === 0 ? t('正在搜索…') :
                total === 0 ? t('没有结果') :
                    summary?.truncated ? t('{n} 个结果，仅列出靠前的部分', {n: total}) :
                        t('{n} 个结果，{files} 个文件', {n: total, files: results.length});

    return createPortal(
        <div className="file-picker-backdrop" onMouseDown={onClose}>
            <div className="file-picker fsr" onMouseDown={e => e.stopPropagation()}>
                <div className="file-picker-head">{t('在文件中搜索')}</div>
                <div className="fsr-bar">
                    <input
                        ref={input}
                        className="file-picker-input fsr-input"
                        value={query}
                        placeholder={t('输入搜索内容')}
                        spellCheck={false}
                        onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => {
                            // 输入法里的回车是选词，方向键是候选框的
                            if (e.nativeEvent.isComposing || e.keyCode === 229) {
                                return;
                            }
                            if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                setAt(Math.min(index + 1, rows.length - 1));
                            } else if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                setAt(Math.max(index - 1, 0));
                            } else if (e.key === 'Enter') {
                                e.preventDefault();
                                if (rows[index]) {
                                    open(rows[index]);
                                }
                            } else if (e.key === 'Escape') {
                                e.preventDefault();
                                e.stopPropagation();
                                onClose();
                            }
                        }}
                    />
                    <button
                        type="button"
                        className={`fsr-opt${options.caseSensitive ? ' is-on' : ''}`}
                        title={t('区分大小写')}
                        aria-pressed={options.caseSensitive}
                        onClick={toggle('caseSensitive')}
                    >Aa</button>
                    <button
                        type="button"
                        className={`fsr-opt${options.wholeWord ? ' is-on' : ''}`}
                        title={t('全字匹配')}
                        aria-pressed={options.wholeWord}
                        onClick={toggle('wholeWord')}
                    ><u>ab</u></button>
                    <button
                        type="button"
                        className={`fsr-opt${options.regex ? ' is-on' : ''}`}
                        title={t('正则表达式')}
                        aria-pressed={options.regex}
                        onClick={toggle('regex')}
                    >.*</button>
                </div>
                <div className={`fsr-status${problem ? ' is-error' : ''}`} role="status">
                    {status}
                    {summary && summary.skipped > 0 ? (
                        <span className="fsr-skip">{t('跳过了 {n} 个超过 1 MB 的文件', {n: summary.skipped})}</span>
                    ) : null}
                </div>
                <div className="file-picker-list fsr-list" ref={list}>
                    {rows.map((row, n) => row.kind === 'file' ? (
                        <button
                            type="button"
                            key={row.key}
                            className={`fsr-file${n === index ? ' is-current' : ''}`}
                            onMouseEnter={() => setAt(n)}
                            onClick={() => open(row)}
                        >
                            <span className="fsr-twisty" aria-hidden>{folded.has(row.result.file.id) ? '›' : '⌄'}</span>
                            <span className="file-picker-icon">
                                <FileIcon ext={row.result.file.dataFormat} fileName={row.result.file.fileName} kind={row.result.file.kind} />
                            </span>
                            <span className="fsr-name">{row.result.file.fileName}</span>
                            <span className="fsr-where">{folderOf(row.result.file.path)}</span>
                            <span className="fsr-count">
                                {row.result.capped ? `${MAX_PER_FILE}+` : row.result.hits.length}
                            </span>
                        </button>
                    ) : (
                        <button
                            type="button"
                            key={row.key}
                            className={`fsr-hit${n === index ? ' is-current' : ''}`}
                            onMouseEnter={() => setAt(n)}
                            onClick={() => open(row)}
                        >
                            <span className="fsr-line">{row.hit!.line}</span>
                            <span className="fsr-preview"><Highlighted hit={row.hit!} /></span>
                        </button>
                    ))}
                </div>
                <div className="fsr-foot" aria-hidden>
                    <span><kbd>↑</kbd><kbd>↓</kbd>{t('选择')}</span>
                    <span><kbd>↵</kbd>{t('打开')}</span>
                    <span><kbd>Esc</kbd>{t('关闭')}</span>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default FileSearchDialog;
