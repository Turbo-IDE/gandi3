import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {engine} from '@/vm/engine';
import {listFolders} from '@/vm/tree';
import {currentFiles, getFileById, placeLabel, ROOT_PLACE, type FilePlace} from '@/files/gandiFiles';
import '@/files/file-picker.css';
import {t} from '@/i18n';
import {displayName} from '@/vm/displayName';

/**
 * 「移动到…」：挑一个位置（舞台 / 角色 / 它们下面的文件夹）。
 *
 * 触屏上 HTML5 拖放基本不触发，键盘用户也拖不了，这是代码文件换位置的另一条路；样子和 Ctrl+P
 * 的 FilePicker 一样（输入筛选、上下键、回车）。扩展文件只能待在根目录（界面里就是「舞台」这一项），所以挑的是它时只剩这一项。
 */

interface Spot {
    place: FilePlace;
    name: string;
    where: string;
}

/** 此刻所有能放文件的位置。 */
const allSpots = (onlyRoot: boolean): Spot[] => {
    // 根目录的文件就画在舞台下：「舞台」这一项就是它，舞台名下的文件夹作为它的子项。
    const spots: Spot[] = [{place: ROOT_PLACE, name: t('舞台'), where: ''}];
    if (onlyRoot) {
        return spots;
    }
    const targets = (engine.vm.runtime.targets as Array<{id: string; isOriginal: boolean; isStage: boolean; getName: () => string}>)
        .filter(target => target.isOriginal)
        .sort((a, b) => Number(b.isStage) - Number(a.isStage));
    const files = currentFiles();
    for (const target of targets) {
        const who = target.isStage ? t('舞台') : displayName(target.getName(), true);
        if (!target.isStage) {
            spots.push({place: {owner: target.id, folder: ''}, name: who, where: ''});
        }
        // 文件夹：积木页的、空的、只有代码文件用到的，连同它们的上级。
        const paths = new Set<string>(listFolders(target.id));
        for (const file of files) {
            if (file.owner === target.id && file.folder) {
                paths.add(file.folder);
            }
        }
        for (const path of [...paths]) {
            const parts = path.split('/');
            for (let i = 1; i < parts.length; i++) {
                paths.add(parts.slice(0, i).join('/'));
            }
        }
        for (const path of [...paths].sort()) {
            spots.push({
                place: {owner: target.id, folder: path},
                name: path.slice(path.lastIndexOf('/') + 1),
                where: placeLabel({owner: target.id, folder: path})
            });
        }
    }
    return spots;
};

const MoveToDialog: React.FC<{
    ids: string[];
    onPick: (place: FilePlace) => void;
    onCancel: () => void;
}> = ({ids, onPick, onCancel}) => {
    const [query, setQuery] = useState('');
    const [at, setAt] = useState(0);
    const input = useRef<HTMLInputElement>(null);
    const onlyRoot = ids.some(id => getFileById(id)?.kind === 'Extension');
    const spots = useMemo(() => allSpots(onlyRoot), [onlyRoot]);

    useEffect(() => {
        input.current?.focus();
    }, []);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        return spots.filter(spot => !q || `${spot.name} ${spot.where}`.toLowerCase().includes(q));
    }, [spots, query]);
    const index = Math.min(at, Math.max(shown.length - 1, 0));
    const title = ids.length === 1 ?
        t('移动 {name} 到…', {name: getFileById(ids[0])?.fileName ?? ''}) :
        t('移动 {n} 个文件到…', {n: ids.length});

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
                                onPick(shown[index].place);
                            }
                        } else if (e.key === 'Escape') {
                            onCancel();
                        }
                    }}
                />
                <div className="file-picker-list" data-move-to>
                    {shown.length === 0 ? (
                        <div className="file-picker-empty">{t('没有匹配的位置')}</div>
                    ) : shown.map((spot, n) => (
                        <button
                            type="button"
                            key={`${spot.place.owner}:${spot.place.folder}`}
                            className={`file-picker-item${n === index ? ' is-current' : ''}`}
                            onMouseEnter={() => setAt(n)}
                            onClick={() => onPick(spot.place)}
                        >
                            <span className="file-picker-name">{spot.name}</span>
                            <span className="file-picker-where">{spot.where}</span>
                        </button>
                    ))}
                </div>
            </div>
        </div>,
        document.body
    );
};

export default MoveToDialog;
