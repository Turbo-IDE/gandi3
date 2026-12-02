import React, {useEffect, useMemo, useRef, useState} from 'react';
import {LuFolder, LuFolderOpen, LuFolderPlus} from 'react-icons/lu';
import type {CostumeItem} from '@/vm/useAssets';
import {AssetThumb} from '@/vm/assetThumbs';
import {displayName} from '@/vm/displayName';
import {
    deleteAsset, deleteAssetFolder, duplicateAsset, listAssetFolders, moveAsset, onAssetFoldersChanged, renameAsset
} from '@/files/assets';
import {
    baseName, createFolder, enginePath, folderFromEngine, isInside, joinPath, parentOf,
    renameFolder as renameFolderIn, SEP
} from '@/vm/tree';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import NameDialog from '@/ui/NameDialog';
import {Icon} from './icons';
import {t} from '@/i18n';

/**
 * 装配编辑器左边那块：这个角色的造型，按文件夹管。
 *
 * 就是一个文件管理器 —— 文件夹可以新建、改名、展开收起，造型能拖进文件夹、右键移到
 * 别处。文件夹同时是「物体」的边界：一个文件夹标成物体，里面（含子文件夹）的造型就共
 * 用一份刚体、材质这样的设置；没标的归默认物体。灯、发射器、碰撞体不看它 —— 那些挂在
 * 文件夹上、各级相加。点一张造型就看那一张。
 *
 * 文件夹是造型自己的 folder 字段（路径用 / 分隔），名字是纯名字。给引擎数据层的那一头（物体标记、
 * 角标、选中的组）仍是存档里的写法：文件夹各级用 // 连，造型用「全名」（见 vm/tree 的 costumeKey），
 * 所以传进来的 `costumes[].name` 是全名，在这里按 folder 剥出纯名字显示。
 */

/** 用户输入的文件夹名只能是一层：斜杠是路径分隔符，换成短横线。 */
const oneLevel = (name: string): string => name.trim().split(SEP).filter(Boolean).join('-');

/** 造型的纯名字：全名去掉文件夹前缀。 */
const pureName = (c: CostumeItem): string => {
    const prefix = c.folder ? `${enginePath(c.folder)}//` : '';
    return displayName(prefix && c.name.startsWith(prefix) ? c.name.slice(prefix.length) : c.name);
};

interface Props {
    targetId: string;
    costumes: CostumeItem[];
    selected: number;
    onSelect: (index: number) => void;
    /** 标成物体的文件夹 */
    marks: string[];
    onMark: (folder: string, on: boolean) => void;
    /**
     * 显不显示「设为物体」。
     *
     * 一列的那些（碰撞体、光源、发射器）沿文件夹链一路相加，任何文件夹放了都生效，
     * 不需要先标成物体；标记只对**一份**的那种节（刚体、材质）还有意义 —— 那些得有
     * 唯一归属。所以只配一列的页（碰撞页）把它关掉，少一个要解释的概念。
     */
    showMark?: boolean;
    /**
     * 行右边再挂一块自己的东西（碰撞页拿它写「这一层有几件碰撞箱」）。
     *
     * 不传就是原来的样子。传了也不顶掉序号那一栏，两者并排 —— 序号是造型的身份，
     * 积木按它切造型，不能被别的东西挤掉。
     */
    badge?: (ref: {kind: 'folder' | 'costume'; name: string; index?: number}) => React.ReactNode;
    /** 选中的是哪个文件夹（碰撞页里「正在编辑这一组」）。 */
    selectedFolder?: string | null;
    /** 点文件夹那一行时叫一声；不传就只展开收起。 */
    onSelectFolder?: (folder: string) => void;
    /**
     * 给根目录也画一行（碰撞页要：根目录也是一组，可以选中、可以挂角标）。
     *
     * 传了之后不在任何文件夹里的造型缩进到它下面 —— 它是那些造型的父节点，不是排在
     * 它们后面的一行。不传就是原来的样子：根目录不占一行。
     */
    rootLabel?: string;
}

/**
 * 原地改名的输入框：回车或失焦确认，Esc 取消；输入法选词的回车不算确认。
 * `onDone(null)` 是取消。
 */
const InlineName: React.FC<{initial: string; onDone: (name: string | null) => void}> = ({initial, onDone}) => {
    const done = useRef(false);
    const finish = (name: string | null): void => {
        if (!done.current) {
            done.current = true;
            onDone(name);
        }
    };
    return (
        <input
            className="p2-layer-rename"
            autoFocus
            defaultValue={initial}
            onClick={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            onContextMenu={e => e.stopPropagation()}
            onFocus={e => e.currentTarget.select()}
            onBlur={e => finish(e.currentTarget.value)}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                    return;
                }
                if (e.key === 'Enter') {
                    finish(e.currentTarget.value);
                } else if (e.key === 'Escape') {
                    finish(null);
                }
            }}
        />
    );
};

const CostumeTree: React.FC<Props> = ({
    targetId, costumes, selected, onSelect, marks, onMark, badge, selectedFolder, onSelectFolder, rootLabel,
    showMark = true
}) => {
    const [gen, setGen] = useState(0);
    useEffect(() => onAssetFoldersChanged(() => setGen(n => n + 1)), []);
    const folders = useMemo(() => listAssetFolders(targetId, 'costume'), [targetId, costumes, gen]);
    const markPaths = useMemo(() => marks.map(folderFromEngine), [marks]);
    const selectedPath = selectedFolder == null ? null : folderFromEngine(selectedFolder);
    const [closed, setClosed] = useState<Set<string>>(() => new Set());
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    /** 原地改名中的那一行：造型按下标，文件夹按路径。 */
    const [editing, setEditing] = useState<{kind: 'costume'; index: number} | {kind: 'folder'; path: string} | null>(null);
    const [asking, setAsking] = useState<{title: string; initial: string; ok: (name: string) => void} | null>(null);
    const [dropOn, setDropOn] = useState<string | null>(null);

    const byFolder = useMemo(() => {
        const map = new Map<string, CostumeItem[]>();
        for (const c of costumes) {
            const f = c.folder ?? '';
            const list = map.get(f) ?? [];
            list.push(c);
            map.set(f, list);
        }
        return map;
    }, [costumes]);
    const countIn = (folder: string): number =>
        costumes.filter(c => {
            const f = c.folder ?? '';
            return f === folder || isInside(f, folder);
        }).length;

    const newFolder = (parent: string, then?: (made: string) => void): void => setAsking({
        title: t('新建文件夹'),
        initial: t('新文件夹'),
        ok: name => {
            const base = oneLevel(name);
            if (!base) {
                return;
            }
            const made = createFolder(targetId, joinPath(parent, base));
            if (made) {
                then?.(made);
            }
        }
    });
    const renameFolder = (folder: string): void => setEditing({kind: 'folder', path: folder});
    const renameCostume = (c: CostumeItem): void => setEditing({kind: 'costume', index: c.index});
    const commitFolder = (folder: string, name: string): void => {
        const base = oneLevel(name);
        if (base && base !== baseName(folder)) {
            renameFolderIn(targetId, folder, joinPath(parentOf(folder), base));
        }
    };
    const commitCostume = (c: CostumeItem, name: string): void => {
        const base = name.trim();
        if (base && base !== pureName(c)) {
            renameAsset(targetId, 'costume', c.index, base);
        }
    };

    const moveMenu = (c: CostumeItem): ContextMenuItem[] => {
        const at = c.folder ?? '';
        const items: ContextMenuItem[] = [{
            label: t('根目录'),
            icon: <LuFolder size={14} />,
            disabled: at === '',
            onClick: () => moveAsset(targetId, 'costume', c.index, '')
        }];
        for (const f of folders) {
            items.push({
                label: `${'　'.repeat(f.split(SEP).length - 1)}${baseName(f)}`,
                icon: <LuFolder size={14} />,
                disabled: at === f,
                onClick: () => moveAsset(targetId, 'costume', c.index, f)
            });
        }
        items.push({
            label: t('新建文件夹并移入'),
            icon: <LuFolderPlus size={14} />,
            border: true,
            onClick: () => newFolder(at, made => moveAsset(targetId, 'costume', c.index, made))
        });
        return items;
    };
    const costumeMenu = (c: CostumeItem): ContextMenuItem[] => [
        {label: t('重命名…'), onClick: () => renameCostume(c)},
        {label: t('移到'), children: moveMenu(c)},
        {label: t('创建副本'), border: true, onClick: () => void duplicateAsset(targetId, 'costume', c.index)},
        {
            label: t('删除'),
            dangerous: true,
            onClick: () => deleteAsset(targetId, 'costume', c.index)
        }
    ];
    const folderMenu = (f: string): ContextMenuItem[] => [
        ...(showMark ? [{label: markPaths.includes(f) ? t('取消设为物体') : t('设为物体'), onClick: () => onMark(enginePath(f), !markPaths.includes(f))}] : []),
        {label: t('重命名…'), border: true, onClick: () => renameFolder(f)},
        {label: t('新建子文件夹…'), onClick: () => newFolder(f)},
        {
            label: t('删除文件夹'),
            dangerous: true,
            border: true,
            onClick: () => deleteAssetFolder(targetId, 'costume', f)
        }
    ];

    const toggle = (f: string): void => setClosed(was => {
        const next = new Set(was);
        if (next.has(f)) {
            next.delete(f);
        } else {
            next.add(f);
        }
        return next;
    });

    /* ---- 拖造型进文件夹 ---- */
    const MIME = 'application/x-gandi-rig-costume';
    const dropProps = (folder: string): React.HTMLAttributes<HTMLDivElement> => ({
        onDragOver: e => {
            if (e.dataTransfer.types.includes(MIME)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDropOn(folder);
            }
        },
        onDragLeave: () => setDropOn(was => (was === folder ? null : was)),
        onDrop: e => {
            const raw = e.dataTransfer.getData(MIME);
            setDropOn(null);
            if (!raw) {
                return;
            }
            e.preventDefault();
            moveAsset(targetId, 'costume', Number(raw), folder);
        }
    });

    const costumeRow = (c: CostumeItem, depth: number): React.ReactNode => (
        <div
            key={c.index}
            className={`p2-layer rig-row rig-costume${c.index === selected ? ' is-on' : ''}`}
            style={{paddingLeft: 8 + depth * 16}}
            role="button"
            tabIndex={0}
            draggable
            onDragStart={e => {
                e.dataTransfer.setData(MIME, String(c.index));
                e.dataTransfer.effectAllowed = 'move';
            }}
            onClick={() => onSelect(c.index)}
            onContextMenu={e => {
                e.preventDefault();
                setMenu({x: e.clientX, y: e.clientY, items: costumeMenu(c)});
            }}
        >
            <span className="rig-thumb"><AssetThumb asset={c.asset} size={64} /></span>
            {editing?.kind === 'costume' && editing.index === c.index ? (
                <InlineName
                    initial={pureName(c)}
                    onDone={name => {
                        setEditing(null);
                        if (name !== null) {
                            commitCostume(c, name);
                        }
                    }}
                />
            ) : <span className="p2-layer-name">{pureName(c)}</span>}
            {badge?.({kind: 'costume', name: c.name, index: c.index})}
            <span className="rig-count">{c.index + 1}</span>
        </div>
    );

    /** 一行文件夹。根目录走同一份，只是名字是给的那个、也没有「设为物体」。 */
    const folderRow = (f: string, depth: number, label?: string): React.ReactNode => {
        const open = !closed.has(f);
        const marked = markPaths.includes(f);
        const isRoot = label !== undefined;
        return (
            <div
                className={[
                    'p2-layer rig-row rig-folder',
                    marked ? 'is-marked' : '',
                    dropOn === f ? 'is-drop' : '',
                    selectedPath === f ? 'is-on' : ''
                ].filter(Boolean).join(' ')}
                style={{paddingLeft: 8 + depth * 16}}
                role="button"
                tabIndex={0}
                onClick={() => (onSelectFolder ? onSelectFolder(enginePath(f)) : toggle(f))}
                onContextMenu={isRoot ? undefined : (e => {
                    e.preventDefault();
                    setMenu({x: e.clientX, y: e.clientY, items: folderMenu(f)});
                })}
                {...dropProps(f)}
            >
                <span
                    className={`p2-caret${open ? ' is-open' : ''}`}
                    role={onSelectFolder ? 'button' : undefined}
                    onClick={onSelectFolder ? (e => {
                        // 这一档里点整行是「选中这一组」，展开收起归三角管
                        e.stopPropagation();
                        toggle(f);
                    }) : undefined}
                ><Icon icon="chevron" /></span>
                <span className="p2-layer-icon" style={{color: marked ? 'var(--g-accent)' : undefined}}>
                    {open ? <LuFolderOpen size={15} /> : <LuFolder size={15} />}
                </span>
                {editing?.kind === 'folder' && editing.path === f && !isRoot ? (
                    <InlineName
                        initial={baseName(f)}
                        onDone={name => {
                            setEditing(null);
                            if (name !== null) {
                                commitFolder(f, name);
                            }
                        }}
                    />
                ) : <span className="p2-layer-name">{isRoot ? label : baseName(f)}</span>}
                {badge?.({kind: 'folder', name: enginePath(f)})}
                <span className="rig-count">{countIn(f)}</span>
                {/* 根目录没有「设为物体」：不在任何文件夹里的造型本来就归默认物体 */}
                {isRoot || !showMark ? null : (
                    <button
                        type="button"
                        className={`rig-mark${marked ? ' is-on' : ''}`}
                        title={marked ? t('此文件夹是一个物体：刚体、材质等单份设置归属于它') : t('将此文件夹设为物体（仅影响刚体、材质等单份设置）')}
                        onClick={e => {
                            e.stopPropagation();
                            onMark(enginePath(f), !marked);
                        }}
                    >{marked ? t('物体') : t('设为物体')}</button>
                )}
            </div>
        );
    };

    const render = (folder: string, depth: number): React.ReactNode => {
        const subs = folders.filter(f => parentOf(f) === folder);
        const here = byFolder.get(folder) ?? [];
        return (
            <>
                {subs.map(f => (
                    <React.Fragment key={f}>
                        {folderRow(f, depth)}
                        {closed.has(f) ? null : render(f, depth + 1)}
                    </React.Fragment>
                ))}
                {here.map(c => costumeRow(c, depth))}
            </>
        );
    };

    return (
        <div className="p2-layers rig-tree-card">
            <div className="p2-layers-head">
                <span className="p2-layers-title">{t('造型')}</span>
                <span className="eng-chip">{costumes.length}</span>
                <span style={{marginLeft: 'auto'}} />
                <button type="button" className="rig-icon-btn" title={t('新建文件夹')} aria-label={t('新建文件夹')} onClick={() => newFolder('')}><LuFolderPlus size={15} /></button>
            </div>
            <div className={`p2-layers-list rig-tree${dropOn === '' ? ' is-drop' : ''}`} {...dropProps('')}>
                {rootLabel === undefined ? render('', 0) : (
                    <>
                        {folderRow('', 0, rootLabel)}
                        {closed.has('') ? null : render('', 1)}
                    </>
                )}
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            {asking ? (
                <NameDialog
                    title={asking.title}
                    initial={asking.initial}
                    onOk={name => {
                        setAsking(null);
                        asking.ok(name);
                    }}
                    onCancel={() => setAsking(null)}
                />
            ) : null}
        </div>
    );
};

export default CostumeTree;
