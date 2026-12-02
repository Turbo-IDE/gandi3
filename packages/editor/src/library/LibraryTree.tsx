import React, {useMemo, useState} from 'react';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {icons} from './bits';
import {childrenOf, folderBase, folderDepth, folderParent} from './folders';
import {
    hasAssetType, hasLibraryType, readAssetDrop, readLibraryDrop, readLibraryIds,
    type AssetDragPayload
} from './dnd';
import type {EntryType} from './useLibrary';
import {
    FOLDER_MIME, ROOT_DROP, canMoveFolder, folderDragInFlight, readFolderDrop, startFolderDrag
} from './LibraryGrid';
import type {LibrarySnapshot} from './useLibrary';
import type {FolderScope} from './session';
import {t} from '@/i18n';

/**
 * 左树：全部资源 / 文件夹 / 未归类 / 新建文件夹。
 *
 * 只有文件夹，没有叶子 —— 条目在网格里。行高 26、缩进 0 / 16 / 34、右侧计数，照稿子。
 * 网格现在自己就按文件夹分段全铺出来，所以点这里**不再是把网格切成只看一层**，而是
 * 「跳过去」：展开那一段并滚到它。树留着是因为文件夹一多的时候，它比在网格里翻要快。
 *
 * 文件夹行也是拖放落点：库里的图片 / 声音瓦片落上来是移动条目（多选就是一串），角色面板 /
 * 造型条拖来的造型（`application/x-gandi-asset`）落上来是移动**它的条目**，网格里拖起来的
 * 一整段（`application/x-gandi-library-folder`）落上来是把那个文件夹搬进这里。
 *
 * 「全部资源」和「未归类」两行接的是**根**：一个子文件夹拖到这两行上就回到顶层。没有这
 * 一档的话，进了文件夹的文件夹就只能一层层往里搬，再也出不来。
 */

/** SpritesPanel / Timeline / SoundList 拖用法时的载荷：形状定义在 dnd.ts，这里只读。 */
export type {AssetDragPayload};

export interface LibraryTreeProps {
    snapshot: LibrarySnapshot;
    folder: FolderScope;
    /** 折叠起来的文件夹；默认全展开，所以记的是反面（见 session.ts）。 */
    collapsed: Set<string>;
    renamingPath: string | null;
    onSelect: (folder: FolderScope) => void;
    onToggle: (path: string) => void;
    onNewFolder: () => void;
    onFolderMenu: (e: React.MouseEvent, path: string) => void;
    onRenameCommit: (path: string, name: string) => void;
    onRenameCancel: () => void;
    onDropEntry: (entryIds: string[], folder: string) => void;
    onDropUsage: (payload: AssetDragPayload, folder: string) => void;
    onDropFolder: (from: string, into: string) => void;
    /** 这个文件夹里（含子文件夹）有哪些条目，见 LibraryGrid 的同名项。 */
    folderEntries?: (path: string) => {
        id: string; type: EntryType; name: string; assetId?: string; dataFormat?: string;
    }[];
}

/** 缩进：顶层文件夹 16，二层 34，再深每层 +18。 */
const indentOf = (depth: number): number => (depth <= 0 ? 0 : (depth === 1 ? 16 : 34 + ((depth - 2) * 18)));

const carriesMovable = (e: React.DragEvent): boolean =>
    hasLibraryType(e, 'image') || hasLibraryType(e, 'sound') || hasAssetType(e) ||
    Array.from(e.dataTransfer.types).includes(FOLDER_MIME);

const carriesFolder = (e: React.DragEvent): boolean =>
    Array.from(e.dataTransfer.types).includes(FOLDER_MIME);

/**
 * 紧凑模式的下拉里列的项：和树一样的内容，缩进用全角空格顶出来。
 * 给 LibraryPanel 用；放这里是让树和下拉永远说一样的话。
 */
export const folderMenuItems = (
    snapshot: LibrarySnapshot,
    current: FolderScope,
    onSelect: (folder: FolderScope) => void,
    onNewFolder: () => void
): ContextMenuItem[] => {
    const {counts, folders} = snapshot;
    const items: ContextMenuItem[] = [{
        label: t('全部资源'),
        hint: `${counts.image + counts.sound}`,
        disabled: current === 'all',
        onClick: () => onSelect('all')
    }];
    for (const path of folders) {
        items.push({
            label: `${'　'.repeat(folderDepth(path) - 1)}${folderBase(path)}`,
            hint: `${counts.byFolder.get(path) ?? 0}`,
            disabled: current === path,
            onClick: () => onSelect(path)
        });
    }
    items.push({
        label: t('未归类'),
        hint: `${counts.byFolder.get('') ?? 0}`,
        disabled: current === '',
        onClick: () => onSelect('')
    });
    items.push({label: t('新建文件夹'), border: true, onClick: onNewFolder});
    return items;
};

const LibraryTree: React.FC<LibraryTreeProps> = ({
    snapshot, folder, collapsed, renamingPath,
    onSelect, onToggle, onNewFolder, onFolderMenu, onRenameCommit, onRenameCancel,
    onDropEntry, onDropUsage, onDropFolder, folderEntries
}) => {
    const {folders, counts} = snapshot;
    /** 拖着东西正悬在哪个文件夹上。 */
    const [dropPath, setDropPath] = useState<string | null>(null);
    /** 正在被拖走的那个文件夹；dragover 期间读不到载荷内容。 */
    const [dragFolder, setDragFolder] = useState<string | null>(null);

    /** 哪些文件夹有子文件夹：没有的不画箭头，画个空位。 */
    const hasChildren = useMemo(() => {
        const set = new Set<string>();
        for (const f of folders) {
            const parent = folderParent(f);
            if (parent) {
                set.add(parent);
            }
        }
        return set;
    }, [folders]);

    /**
     * `key` 是高亮用的键，`path` 是真要落进去的路径 ——「全部资源」那一行两者不一样
     * （`ROOT_DROP` / `''`），否则它会和下面的「未归类」一起亮。
     *
     * 拖着的是哪个文件夹问 `folderDragInFlight()` 而不是本组件的 state：起拖的可能是
     * 网格的段头，那份 state 在另一个组件里 —— 从前正是这一点让「文件夹里的文件夹拖
     * 不出来」，因为跨组件时这里永远读到 null。
     */
    const dropProps = (path: string, key = path): Pick<React.HTMLAttributes<HTMLElement>,
        'onDragOver' | 'onDragLeave' | 'onDrop'> => ({
        onDragOver: e => {
            if (!carriesMovable(e)) {
                return;
            }
            const from = folderDragInFlight();
            if (carriesFolder(e) && !(from && canMoveFolder(from, path))) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            if (dropPath !== key) {
                setDropPath(key);
            }
        },
        onDragLeave: e => {
            // 从行挪到它自己的孩子上也会来一次 dragleave，那不算离开。
            const to = e.relatedTarget as Node | null;
            if (to && e.currentTarget.contains(to)) {
                return;
            }
            setDropPath(prev => (prev === key ? null : prev));
        },
        onDrop: e => {
            if (!carriesMovable(e)) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            setDropPath(null);
            const from = readFolderDrop(e);
            if (from) {
                if (canMoveFolder(from, path)) {
                    onDropFolder(from, path);
                }
                return;
            }
            const lib = readLibraryDrop(e);
            if (lib) {
                // 文件和片段是只读投影，没有文件夹。
                if (lib.type !== 'file' && lib.type !== 'script' && lib.type !== 'particle') {
                    onDropEntry(readLibraryIds(e), path);
                }
                return;
            }
            const usage = readAssetDrop(e);
            if (usage) {
                onDropUsage(usage, path);
            }
        }
    });

    const renameInput = (path: string): React.ReactNode => (
        <input
            className="lib-row-rename"
            defaultValue={folderBase(path)}
            autoFocus
            aria-label={t('文件夹名')}
            onClick={e => e.stopPropagation()}
            onMouseDown={e => e.stopPropagation()}
            onFocus={e => e.target.select()}
            onBlur={e => {
                const next = e.target.value.trim();
                if (next && next !== folderBase(path)) {
                    onRenameCommit(path, next);
                } else {
                    onRenameCancel();
                }
            }}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    (e.target as HTMLInputElement).blur();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onRenameCancel();
                }
            }}
        />
    );

    const rows = (parent: string, depth: number): React.ReactNode[] =>
        childrenOf(folders, parent).flatMap(path => {
            const open = !collapsed.has(path);
            const kids = hasChildren.has(path);
            const on = folder === path;
            const row = (
                <div
                    key={path}
                    role="treeitem"
                    aria-selected={on}
                    aria-expanded={kids ? open : undefined}
                    aria-level={depth + 1}
                    draggable={renamingPath !== path}
                    // 点一下拿到焦点：面板的键表按焦点所在的那一行认 F2 / Delete 对哪个文件夹
                    data-lib-folder={path}
                    tabIndex={-1}
                    className={`lib-row${on ? ' is-on' : ''}${dropPath === path ? ' is-drop' : ''}${
                        dragFolder === path ? ' is-dragging' : ''}`}
                    style={{paddingLeft: 8 + indentOf(depth)}}
                    title={path}
                    onClick={() => onSelect(path)}
                    onContextMenu={e => onFolderMenu(e, path)}
                    onDragStart={e => {
                        startFolderDrag(e, path, folderEntries?.(path) ?? []);
                        setDragFolder(path);
                    }}
                    onDragEnd={() => setDragFolder(null)}
                    {...dropProps(path)}
                >
                    {kids ? (
                        <button
                            type="button"
                            className={`lib-arrow${open ? ' is-open' : ''}`}
                            aria-label={open ? t('收起') : t('展开')}
                            tabIndex={-1}
                            draggable={false}
                            onClick={e => {
                                e.stopPropagation();
                                onToggle(path);
                            }}
                        >{icons.chevron}</button>
                    ) : <span className="lib-arrow-blank" />}
                    {renamingPath === path ? renameInput(path) : (
                        <span className="lib-row-name">{folderBase(path)}</span>
                    )}
                    <span className="lib-row-n">{counts.byFolder.get(path) ?? 0}</span>
                </div>
            );
            return kids && open ? [row, ...rows(path, depth + 1)] : [row];
        });

    const rootOn = folder === '';
    return (
        <div className="lib-tree" role="tree" aria-label={t('文件夹')}>
            <div
                role="treeitem"
                aria-selected={folder === 'all'}
                aria-expanded
                aria-level={1}
                className={`lib-row${folder === 'all' ? ' is-on' : ''}${
                    dropPath === ROOT_DROP ? ' is-drop' : ''}`}
                title={t('拖到此处，移至顶层')}
                onClick={() => onSelect('all')}
                {...dropProps('', ROOT_DROP)}
            >
                <span className="lib-row-icon">{icons.all}</span>
                <span className="lib-row-name">{t('全部资源')}</span>
                <span className="lib-row-n">{counts.image + counts.sound}</span>
            </div>
            {rows('', 1)}
            <div
                role="treeitem"
                aria-selected={rootOn}
                aria-level={2}
                className={`lib-row is-dim${rootOn ? ' is-on' : ''}${dropPath === '' ? ' is-drop' : ''}`}
                style={{paddingLeft: 8 + indentOf(1)}}
                title={t('没放进任何文件夹的')}
                onClick={() => onSelect('')}
                {...dropProps('')}
            >
                <span className="lib-arrow-blank" />
                <span className="lib-row-name">{t('未归类')}</span>
                <span className="lib-row-n">{counts.byFolder.get('') ?? 0}</span>
            </div>
            <div className="lib-tree-spacer" />
            <button type="button" className="lib-row lib-row-new" onClick={onNewFolder}>
                <span className="lib-arrow">{icons.plus}</span>
                <span className="lib-row-name">{t('新建文件夹')}</span>
            </button>
        </div>
    );
};

export default LibraryTree;
