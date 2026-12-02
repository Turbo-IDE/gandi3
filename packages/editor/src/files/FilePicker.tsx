import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {fileLabel, folderOf, listFiles} from './codeFiles';
import {currentFiles} from './gandiFiles';
import FileIcon from './FileIcon';
import {engine} from '@/vm/engine';
import './file-picker.css';
import {t} from '@/i18n';
import {displayName} from '@/vm/displayName';

/**
 * A list of files to pick from, filtered as you type.
 *
 * Two things use it: moving a script to another file, and jumping to a file
 * (Ctrl+P).  They differ only in what they are looking at -- one sprite's
 * files or every sprite's -- and in what happens to the one that is picked.
 */

export interface PickItem {
    /** `page` 是角色的积木页（默认），`code` 是代码文件（JSON、脚本、着色器…）。 */
    kind?: 'page' | 'code';
    /** What is picked.  代码文件没有角色，是空串。 */
    targetId: string;
    fileId: string;
    /** The sprite's name, shown when more than one sprite is in the list. */
    spriteName?: string;
    /** What the page is called; see codeFiles.fileLabel. */
    label: string;
    path: string;
    /** 代码文件的后缀 / 类型，画图标用。 */
    dataFormat?: string;
    fileKind?: import('./gandiFiles').FileKind;
}

/** Every file of every sprite, for jumping around the project. */
export const allFiles = (): PickItem[] => {
    const items: PickItem[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const target of engine.vm.runtime.targets as any[]) {
        if (!target.isOriginal) {
            continue;
        }
        for (const file of listFiles(target.id)) {
            items.push({
                targetId: target.id,
                fileId: file.id,
                spriteName: target.isStage ? t('舞台') : displayName(target.getName(), true),
                label: fileLabel(target.id, file.id),
                path: file.path
            });
        }
    }
    return items;
};

/** 作品里全部代码文件（不是积木页），Ctrl+P 用。 */
export const allCodeFiles = (): PickItem[] => currentFiles().map(file => ({
    kind: 'code' as const,
    targetId: '',
    fileId: file.id,
    label: file.fileName,
    path: file.path,
    dataFormat: file.dataFormat,
    fileKind: file.kind
}));

/** Rough fuzzy match: the letters of the query, in order, anywhere in the text. */
const matches = (text: string, query: string): boolean => {
    if (!query) {
        return true;
    }
    const haystack = text.toLowerCase();
    let at = 0;
    for (const ch of query.toLowerCase()) {
        at = haystack.indexOf(ch, at);
        if (at === -1) {
            return false;
        }
        at += 1;
    }
    return true;
};

const FilePicker: React.FC<{
    title: string;
    items: PickItem[];
    onPick: (item: PickItem) => void;
    onCancel: () => void;
    /** 一项都没有匹配时说什么；默认说积木页（移动积木那里用）。 */
    empty?: string;
}> = ({title, items, onPick, onCancel, empty}) => {
    const [query, setQuery] = useState('');
    const [at, setAt] = useState(0);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        input.current?.focus();
    }, []);

    const shown = useMemo(() => items.filter(item =>
        matches(`${item.spriteName ?? ''} ${item.label} ${item.path}`, query)), [items, query]);

    const index = Math.min(at, Math.max(shown.length - 1, 0));

    return createPortal(
        <div className="file-picker-backdrop" onMouseDown={onCancel}>
            <div className="file-picker" onMouseDown={e => e.stopPropagation()}>
                <div className="file-picker-head">{title}</div>
                <input
                    ref={input}
                    className="file-picker-input"
                    value={query}
                    placeholder={t('输入名字筛选')}
                    onChange={e => {
                        setQuery(e.target.value);
                        setAt(0);
                    }}
                    onKeyDown={e => {
                        // The Enter that finishes typing a Chinese word is not
                        // a choice, and the arrows are the candidate list's
                        // while one is up.
                        if (e.nativeEvent.isComposing || e.keyCode === 229) {
                            return;
                        }
                        if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setAt(Math.min(index + 1, shown.length - 1));
                        } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setAt(Math.max(index - 1, 0));
                        } else if (e.key === 'Enter') {
                            if (shown[index]) {
                                onPick(shown[index]);
                            }
                        } else if (e.key === 'Escape') {
                            onCancel();
                        }
                    }}
                />
                <div className="file-picker-list">
                    {shown.length === 0 ? (
                        <div className="file-picker-empty">{empty ?? t('没有匹配的积木页')}</div>
                    ) : shown.map((item, n) => (
                        <button
                            type="button"
                            key={`${item.kind ?? 'page'}:${item.targetId}:${item.fileId}`}
                            className={`file-picker-item${n === index ? ' is-current' : ''}`}
                            onMouseEnter={() => setAt(n)}
                            onClick={() => onPick(item)}
                        >
                            {item.kind === 'code' ? (
                                <span className="file-picker-icon">
                                    <FileIcon ext={item.dataFormat} fileName={item.label} kind={item.fileKind} />
                                </span>
                            ) : null}
                            <span className="file-picker-name">{item.label}</span>
                            <span className="file-picker-where">
                                {/* A sprite's own page is already named after
                                    the sprite; saying it twice says nothing. */}
                                {[item.spriteName === item.label ? null : item.spriteName,
                                    folderOf(item.path)].filter(Boolean).join(' / ')}
                            </span>
                        </button>
                    ))}
                </div>
            </div>
        </div>,
        document.body
    );
};

export default FilePicker;
