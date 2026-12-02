import React from 'react';
import {LuChevronRight, LuEllipsisVertical, LuEye, LuEyeOff, LuPlus} from 'react-icons/lu';
import {containerOfFile, folderOrderKey, folderStyleOf, itemColourOf, orderKeyOf, parentOf, type TreeFolder, type TreeItem} from '@/vm/tree';
import {targetById} from '@/vm/engine';
import {engine} from '@/vm/engine';
import type {TargetSummary} from '@/vm/useTargets';
import {isModuleName} from '@/vm/sprites';
import {getFileById, kindForExt, splitFileName} from '@/files/gandiFiles';
import type {AssetItem, AssetKind} from '@/files/assets';
import FileIcon from '@/files/FileIcon';
import {FolderGlyph} from '../sprites/folderIcons';
import type {Peer} from '@/collab/presence';
import {t} from '@/i18n';
import {presenceOn} from '../sprites/Presence';
import RenameInput from '../sprites/RenameInput';
import Highlight from '../sprites/Highlight';
import PageIcon from '../sprites/PageIcon';
import {dropSide, startTreeDrag, treeType, type DropSpot} from '../sprites/treeDnd';
import type {AddingRow, DragProps} from '../sprites/TreeRows';
import {keyOf, type RowKey} from '../sprites/treeSelection';
import type {Explorer} from './useExplorer';
import {AssetThumb} from '@/vm/assetThumbs';

/**
 * 树里唯一的一种行。
 *
 * 不管是角色、文件夹、积木页、造型、声音、代码文件、「跨场景」组还是休眠的角色，结构都是
 * [缩进][箭头位][图标位][名字][行尾区]（三个宽度相等），高度、字号、字重一样；各种行只在三处不同：
 * 图标位里放什么、行尾区里放什么、点它 / 拖它 / 右键它调哪一个旧逻辑模块的函数。
 * 这三处在 `specOf` 里按 kind 分，外壳只有一份。
 *
 * 键盘（treeKeys）靠 `data-key` / `role` / `aria-level` / `aria-expanded` 和 DOM 顺序认行，
 * 首字母跳转读 `.sx-name` 的文字，所以名字那一格同时带着旧类名。
 */

export type RowNode =
    | {kind: 'sprite'; target: TargetSummary; depth: number; open: boolean}
    | {kind: 'absent'; target: TargetSummary; depth: number}
    | {kind: 'group'; depth: number; open: boolean; empty: boolean; inside: number[]}
    | {kind: 'folder'; containerId: string; folder: TreeFolder; depth: number; open: boolean}
    | {kind: 'page' | 'asset' | 'code'; item: TreeItem; depth: number}
    | {kind: 'adding'; adding: AddingRow; depth: number};

/** 吸顶的容器行最多叠几层（再深的照常跟着滚走）。 */
export const STICKY_DEPTH = 3;

/** 舞台标题栏是第 1 层，树的第一层从 2 开始：键盘的「← 回上一级」「同级全选」按这个数。 */
const levelOf = (depth: number): number => depth + 2;

/* 行尾的头像 ------------------------------------------------------------------ */

const MAX_FACES = 3;

/** 谁在看这一行。`inside`：人在它里面的某一项上（这一行折着），画得更淡。 */
export const Avatars: React.FC<{peers: Peer[]; ids: number[]; inside?: boolean}> = ({peers, ids, inside}) => {
    const who = ids.map(id => peers.find(p => p.clientId === id)).filter((p): p is Peer => Boolean(p));
    if (!who.length) {
        return null;
    }
    const shown = who.length > MAX_FACES ? who.slice(0, MAX_FACES - 1) : who;
    const names = who.map(p => p.name).join('、');
    return (
        <span
            className={`sp2-faces${inside ? ' is-inside' : ''}`}
            title={inside ? t('{names} 位于其中', {names}) : t('{names} 正在这里', {names})}
        >
            {shown.map(p => (
                <span key={p.clientId} className="sp2-face" style={{background: p.colour}}>
                    {p.avatar ? <img src={p.avatar} alt="" draggable={false} /> : (Array.from(p.name.trim())[0] ?? '?')}
                </span>
            ))}
            {who.length > MAX_FACES ? <span className="sp2-face is-more">+{who.length - (MAX_FACES - 1)}</span> : null}
        </span>
    );
};

/** 声音有多长，按声音编辑器的取整。 */
const seconds = (value: number): string => (value ? t('{p} 秒', {p: value.toFixed(2)}) : '');

/** 点了一个吸顶中的容器行：先滚回它本来的位置。返回它刚才是不是吸着的。 */
const unstick = (row: HTMLElement): boolean => {
    if (!row.hasAttribute('data-stuck')) {
        return false;
    }
    const block = row.parentElement;
    const list = row.closest('.sp2-list');
    if (!block || !list) {
        return false;
    }
    list.scrollTop += block.getBoundingClientRect().top - row.getBoundingClientRect().top;
    return true;
};

/** 行尾的小按钮：悬停 / 聚焦才出现；自己的点击和双击不算在行上。 */
const Act: React.FC<{
    title: string;
    on?: boolean;
    /** 眼睛：常驻，不等悬停。 */
    eye?: boolean;
    onClick: (e: React.MouseEvent) => void;
    children: React.ReactNode;
}> = ({title, on, eye, onClick, children}) => (
    <button
        type="button"
        className={`sp2-act${eye ? ' is-eye' : ''}${on ? ' is-on' : ''}`}
        title={title}
        aria-label={title}
        onDoubleClick={e => e.stopPropagation()}
        onClick={e => {
            e.stopPropagation();
            onClick(e);
        }}
    >{children}</button>
);

interface Spec {
    key: RowKey | null;
    /** undefined = 不是可展开的行。 */
    expanded?: boolean;
    cls?: string;
    title: string;
    icon: React.ReactNode;
    label: string;
    /** 改名框里的初值（缺省就是 label）和默认选中的范围。 */
    renameInitial?: string;
    renameSelect?: [number, number];
    /** 代替名字的内容（行内新建的输入框）。 */
    body?: React.ReactNode;
    tail?: React.ReactNode;
    attrs?: Record<string, string | undefined>;
    /** 条目的标记颜色：整行铺浅一档的底。 */
    hue?: string;
    drag?: DragProps;
    /** 单击（没有按 Ctrl / Shift）。`stuck`：点的是吸顶中的行，已经滚回去了，这一下不翻转展开。 */
    open?: (e: React.MouseEvent, stuck: boolean) => void;
    /** 双击：固定新开。 */
    pin?: () => void;
    menu?: (e: React.MouseEvent) => void;
}

const specOf = (x: Explorer, node: RowNode): Spec | null => {
    const {dnd} = x;
    switch (node.kind) {
    case 'sprite': {
        const {target, open} = node;
        const isModule = isModuleName(target.name);
        const key = keyOf.sprite(target.id);
        const name = x.displayName(target);
        const people = x.presence.get(`t:${target.id}`) ?? [];
        const here = people.filter(id => !x.peerElsewhere(id, target.id));
        // 收起时，在它里面某一项上的人淡淡地留在这一行上：那一项看不见，不能让人凭空消失。
        const inside = open ? [] : people.filter(id => !here.includes(id));
        const scope = x.menus.scopeHint(target);
        return {
            key,
            expanded: open,
            // is-open：工作区正显示它没起名的根页（那一页没有自己的行），名字用和别的页行一样的强调色。
            // 工作区在看文件时它不带（那时强调色在文件那一行上）。
            cls: `${x.isRootOpen(target.id) ? ' is-open' : ''}${
                x.shareHover === target.id ? ' is-drop' : ''}`,
            title: name,
            icon: isModule ?
                <FileIcon slot="module" /> :
                <span className="sp2-thumb is-sprite">
                    {target.costumeUrl ? <img src={target.costumeUrl} alt="" draggable={false} /> : null}
                </span>,
            label: name,
            attrs: {'data-share-target': target.id, 'data-drop': `sprite:${target.id}`},
            drag: {
                draggable: x.renamingKey !== key,
                onDragStart: e => startTreeDrag(e, {what: 'sprite', targetId: target.id}),
                onDragOver: e => {
                    // 角色落在角色上：落在上下边缘是排顺序；其余的东西落在这个角色的根上。
                    if (e.dataTransfer.types.includes(treeType('sprite'))) {
                        const side = dropSide(e, true);
                        dnd.allow(e, side === 'into' ? `sprite:${target.id}` : `sprite#${target.id}|${side}`,
                            treeType('sprite'));
                    }
                    dnd.overInto(e, target.id, '');
                    if (!open) {
                        dnd.armSprite(target.id);
                    }
                },
                onDrop: e => {
                    const side = dropSide(e, true);
                    if (side === 'into' || !e.dataTransfer.types.includes(treeType('sprite'))) {
                        dnd.dropInto(e, target.id, '');
                    } else {
                        dnd.dropSpriteBeside(e, target, side);
                    }
                }
            },
            open: (e, stuck) => x.openRow(key, {detail: e.detail, keep: stuck}),
            menu: e => x.openMenu(e, x.menus.spriteMenu(target)),
            tail: (
                <>
                    {scope ? <SceneTag x={x} target={target} label={scope} /> : null}
                    <Avatars peers={x.peers} ids={here} />
                    <Avatars peers={x.peers} ids={inside} inside />
                    {isModule ? null : (
                        // 这只眼睛常驻（暗色）：显示着的和隐藏着的各一个图标，一眼看出谁被藏起来了。
                        <Act
                            title={target.visible ? t('隐藏') : t('显示')}
                            eye
                            on={!target.visible}
                            // 目标是第二个参数：塞进对象里的话 VM 改的是当前选中的那个角色。
                            onClick={() => engine.vm.postSpriteInfo({visible: !target.visible}, target.id)}
                        >{target.visible ? <LuEye size={14} /> : <LuEyeOff size={14} />}</Act>
                    )}
                    <Act title={t('更多')} onClick={e => x.openMenuUnder(e, x.menus.spriteMenu(target))}>
                        <LuEllipsisVertical size={14} />
                    </Act>
                </>
            )
        };
    }
    case 'absent': {
        // 此刻不在当前场景的跨场景角色：引擎里是休眠的，只读 —— 点不开、拖不动，右键只有把它弄回来的几条路。
        const {target} = node;
        const name = x.displayName(target);
        const scope = x.menus.scopeHint(target);
        return {
            key: null,
            cls: ' is-dim',
            title: t('{p}（不在当前场景）', {p: name}),
            icon: (
                <span className="sp2-thumb is-sprite">
                    {target.costumeUrl ? <img src={target.costumeUrl} alt="" draggable={false} /> : null}
                </span>
            ),
            label: name,
            menu: e => x.openMenu(e, x.absentMenu(target)),
            tail: scope ? <SceneTag x={x} target={target} label={scope} /> : null
        };
    }
    case 'group': {
        const key = keyOf.group('*');
        return {
            key,
            expanded: node.open,
            cls: node.empty ? ' is-dim' : '',
            title: t('切换场景时保留在舞台上的角色。将角色拖入此处可设为跨场景，拖回上方普通角色区可恢复为单场景'),
            icon: <FileIcon slot="scenes" />,
            label: t('跨场景'),
            attrs: {'data-drop': 'group:*'},
            drag: {
                onDragOver: e => dnd.allow(e, 'group:*', treeType('sprite')),
                onDrop: dnd.dropSpriteInShared
            },
            open: (_e, stuck) => {
                if (!stuck && x.folderClick !== 'double') {
                    x.setExpanded(key, !node.open);
                }
            },
            pin: x.folderClick === 'double' ? () => {
                x.setExpanded(key, !node.open);
            } : undefined,
            tail: node.open ? null : <Avatars peers={x.peers} ids={node.inside} inside />
        };
    }
    case 'folder': {
        const {containerId, folder, open} = node;
        const key = keyOf.folder(containerId, folder.path);
        const inside = presenceOn(x.presence, `${containerId}/${folder.path}`, true);
        return {
            key,
            expanded: open,
            title: folder.path.split('/').join(' / '),
            icon: <FolderGlyph open={open} style={folderStyleOf(containerId, folder.path)} />,
            label: folder.name,
            // 落点高亮靠这个属性找到这一行（见 treeDropMarks）。
            attrs: {'data-drop': `folder:${containerId}:${folder.path}`},
            drag: dnd.rowDnd.folder(containerId, folder.path, x.renamingKey !== key),
            open: (_e, stuck) => {
                if (!stuck && x.folderClick !== 'double') {
                    x.setExpanded(key, !x.isFolderOpen(containerId, folder.path));
                }
            },
            pin: x.folderClick === 'double' ? () => {
                x.setExpanded(key, !x.isFolderOpen(containerId, folder.path));
            } : undefined,
            menu: e => x.openMenu(e, x.menus.folderMenu(containerId, folder.path)),
            tail: (
                <>
                    {open ? null : <Avatars peers={x.peers} ids={inside} inside />}
                    <Act
                        title={t('在 {p} 中新建', {p: folder.name})}
                        onClick={() => x.menus.newFileAt({owner: containerId, folder: folder.path})}
                    ><LuPlus size={14} /></Act>
                    <Act
                        title={t('更多')}
                        onClick={e => x.openMenuUnder(e, x.menus.folderMenu(containerId, folder.path))}
                    ><LuEllipsisVertical size={14} /></Act>
                </>
            )
        };
    }
    case 'page': {
        const {item} = node;
        const key = keyOf.page(item.targetId, item.id);
        const label = item.name || t('积木页');
        return {
            key,
            cls: `${x.openPageId(item.targetId) === item.id ? ' is-open' : ''}${
                x.sharePage === item.id ? ' is-drop' : ''}`,
            // 从工作区拖出来的积木松在这一行上，就复制到这一页（同一个角色的别的页也行）。
            attrs: {'data-share-target': item.targetId, 'data-share-page': item.id},
            title: item.name ? (item.folder ? `${item.folder}/${item.name}` : item.name) : label,
            icon: <PageIcon root={item.isRoot} />,
            label,
            renameInitial: item.name,
            drag: dnd.rowDnd.page(item, x.renamingKey !== key),
            open: () => x.openRow(key),
            pin: () => x.openRow(key, {pin: true}),
            menu: e => x.openMenu(e, x.menus.pageMenu(item)),
            tail: <Avatars peers={x.peers} ids={presenceOn(x.presence, item.id, false)} />
        };
    }
    case 'asset': {
        const {item} = node;
        const kind = item.kind as AssetKind;
        const owner = targetById(item.targetId);
        const costume = kind === 'costume' ? owner?.getCostumes?.()[item.index] : null;
        const sound = kind === 'sound' ? owner?.getSounds?.()[item.index] : null;
        if (!costume && !sound) {
            return null;
        }
        const asset: AssetItem = {
            kind, id: item.id, index: item.index, name: item.name, rawName: item.rawName ?? item.name, folder: item.folder, asset: costume?.asset ?? null,
            seconds: sound?.sampleCount && sound.rate ? sound.sampleCount / sound.rate : 0
        };
        const key = keyOf.asset(item.targetId, kind, item.id);
        return {
            key,
            cls: asset.index === x.openAssetIndex(item.targetId, kind) ? ' is-open' : '',
            title: asset.name,
            icon: kind === 'costume' ?
                <span className="sp2-thumb"><AssetThumb asset={costume?.asset} size={64} /></span> :
                <FileIcon slot="sound" />,
            label: x.assetExt && (costume ?? sound)?.dataFormat ? `${asset.name}.${(costume ?? sound)?.dataFormat}` : asset.name,
            renameInitial: asset.name,
            hue: itemColourOf(item.targetId, kind, item.id),
            drag: dnd.rowDnd.asset(item, x.renamingKey !== key),
            open: () => x.openRow(key),
            pin: () => x.openRow(key, {pin: true}),
            menu: e => x.openMenu(e, x.menus.assetMenu(item.targetId, asset)),
            tail: (
                <>
                    {kind === 'sound' ? <span className="sp2-meta">{seconds(asset.seconds ?? 0)}</span> : (
                        // 造型 / 背景的编号（「下一个造型」「造型编号」按它走）：拖动排序后数组跟着树里的先后重排，编号实时变。
                        <span className="sp2-num">#{asset.index + 1}</span>
                    )}
                    <Avatars peers={x.peers} ids={x.presence.get(`${kind === 'costume' ? 'c' : 's'}:${item.id}`) ?? []} />
                </>
            )
        };
    }
    case 'code': {
        const {item} = node;
        const file = getFileById(item.id);
        if (!file) {
            return null;
        }
        const key = keyOf.code(file.id);
        return {
            key,
            cls: x.openCodeId === file.id ? ' is-open' : '',
            title: file.path,
            icon: <FileIcon kind={file.kind} ext={file.dataFormat} fileName={file.fileName} />,
            label: file.fileName,
            hue: itemColourOf(containerOfFile(file), 'file', file.id),
            // 输入框里是带后缀的全名，只选中不含后缀的那一段。
            renameSelect: [0, file.name.length],
            drag: dnd.rowDnd.code(item, file, x.renamingKey !== key),
            open: () => x.openRow(key),
            pin: () => x.openRow(key, {pin: true}),
            menu: e => x.openMenu(e, x.menus.codeFileMenu(file)),
            tail: <Avatars peers={x.peers} ids={presenceOn(x.presence, file.id, false)} />
        };
    }
    default: {
        // 行内新建：图标跟着输入走，它就是「会建成什么文件」的提示。根目录里的 extension.js 是扩展。
        const {adding} = node;
        const typed = splitFileName(adding.draft);
        const shown = adding.root && adding.draft.trim().toLowerCase() === 'extension.js' ?
            'Extension' : kindForExt(typed.ext);
        return {
            key: null,
            cls: ' is-adding',
            title: '',
            icon: <FileIcon kind={shown} ext={typed.ext} fileName={adding.draft} />,
            label: '',
            body: (
                <>
                    <input
                        className="sx-rename"
                        autoFocus
                        value={adding.draft}
                        placeholder={t('文件名.后缀')}
                        title={adding.problem ?? ''}
                        spellCheck={false}
                        onClick={e => e.stopPropagation()}
                        onChange={e => x.code.setDraft(e.target.value)}
                        onBlur={x.code.commitAdd}
                        onKeyDown={e => {
                            e.stopPropagation();
                            if (e.nativeEvent.isComposing || e.keyCode === 229) {
                                return;
                            }
                            if (e.key === 'Enter') {
                                x.code.commitAdd();
                            } else if (e.key === 'Escape') {
                                x.code.cancelAdd();
                            }
                        }}
                    />
                    {adding.problem ? <span className="sx-problem">{adding.problem}</span> : null}
                </>
            )
        };
    }
    }
};

/**
 * 这一行作为树里拖放的落点是什么：在哪一层（能排在它前 / 后）、里面能不能放东西。
 * 「跨场景」组和休眠角色不是落点（它们有自己的拖放含义）。
 */
const spotOf = (x: Explorer, node: RowNode): DropSpot | null => {
    const sortable = !x.search;
    switch (node.kind) {
    case 'sprite': {
        const {target} = node;
        const special = isModuleName(target.name) || x.isShared(target);
        return {
            // 模块和跨场景角色不在舞台那一层的顺序里
            layer: special || !x.stage ? undefined :
                {containerId: x.stage.id, folder: target.folder ?? '', key: orderKeyOf({kind: 'sprite', id: target.id})},
            holds: {containerId: target.id, folder: ''},
            sortable,
            special,
            depth: node.depth,
            open: node.open
        };
    }
    case 'folder':
        return {
            layer: {
                containerId: node.containerId, folder: parentOf(node.folder.path),
                key: folderOrderKey(node.folder.path)
            },
            holds: {containerId: node.containerId, folder: node.folder.path},
            sortable,
            depth: node.depth,
            open: node.open
        };
    case 'page':
    case 'asset':
    case 'code':
        return {
            layer: {containerId: node.item.containerId, folder: node.item.folder, key: orderKeyOf(node.item)},
            sortable,
            depth: node.depth
        };
    default:
        return null;
    }
};

/**
 * 展开容器子树末尾那条缝的落点：排在这个容器之后（和它同级）。展开着的容器行下边缘说的是
 * 「里面的第一个」，所以「它后面」得有自己的落点。不在任何顺序里的行（模块、跨场景角色、组）没有。
 */
export const gapSpotOf = (x: Explorer, node: RowNode): DropSpot | null => {
    const spot = node.kind === 'sprite' || node.kind === 'folder' ? spotOf(x, node) : null;
    return spot?.layer && !spot.special ? {layer: spot.layer, sortable: spot.sortable, depth: node.depth, edge: 'after'} : null;
};

/** 跨场景角色行尾的「全部场景 / 3 个场景」：点它直接开名单对话框，这是改名单最短的一条路。 */
const SceneTag: React.FC<{x: Explorer; target: TargetSummary; label: string}> = ({x, target, label}) => (
    <span
        className="sp2-tag"
        title={t('{p} · 点击改名单', {p: x.sceneNamesOf(target).join('、')})}
        onClick={e => {
            e.stopPropagation();
            x.setScoping(target.id);
        }}
        onDoubleClick={e => e.stopPropagation()}
    >{label}</span>
);

/** 新建行出现时滚进视野；函数本身不变，所以只在挂上去那一刻跑一次。 */
const showOnMount = (el: HTMLElement | null): void => {
    el?.scrollIntoView?.({block: 'nearest'});
};

const Row: React.FC<{x: Explorer; node: RowNode}> = ({x, node}) => {
    const spec = specOf(x, node);
    if (!spec) {
        return null;
    }
    const {key, expanded} = spec;
    const container = expanded !== undefined;
    const renaming = key !== null && x.rename.key === key;
    const sticky = x.stickyRows && expanded === true && node.depth < STICKY_DEPTH;
    /*
     * 树里自己的拖动（拖 = 移动，Ctrl = 复制，上下边缘 = 排在旁边）先问一遍；不归它管的
     * （资源库、系统文件、造型条 / 声音列表拖来的，角色和「跨场景」组之间的）才轮到这一行原来的处理。
     */
    const spot = spec.drag && key ? spotOf(x, node) : null;
    const drag = spec.drag && spot && key ? {
        ...spec.drag,
        onDragStart: (e: React.DragEvent<HTMLElement>): void => {
            spec.drag?.onDragStart?.(e);
            x.dnd.beginFlight(e, key);
        },
        onDragOver: (e: React.DragEvent<HTMLElement>): void => {
            if (!x.dnd.flightOver(e, spot)) {
                spec.drag?.onDragOver?.(e);
            }
        },
        onDrop: (e: React.DragEvent<HTMLElement>): void => {
            if (!x.dnd.flightDrop(e, spot)) {
                spec.drag?.onDrop?.(e);
            }
        }
    } : spec.drag;
    return (
        <div
            className={`sp2-row is-${node.kind}${spec.cls ?? ''}${sticky ? ' is-sticky' : ''}${spec.hue ? ' is-hued' : ''}${
                key ? x.sel.cls(key) : ''}`}
            style={{'--sp2-d': node.depth, ...(spec.hue ? {'--sp2-hue': spec.hue} : {})} as React.CSSProperties}
            {...(key ? x.sel.attrs(key, levelOf(node.depth), expanded) : {})}
            {...spec.attrs}
            ref={node.kind === 'adding' ? showOnMount : undefined}
            title={spec.title || undefined}
            onClick={key ? e => {
                const stuck = container && !(e.ctrlKey || e.metaKey || e.shiftKey) && unstick(e.currentTarget);
                x.sel.click(e, key, () => spec.open?.(e, stuck));
            } : undefined}
            onDoubleClick={spec.pin}
            onContextMenu={spec.menu}
            {...drag}
        >
            {container && key ? (
                <span
                    className={`sp2-twist${expanded ? ' is-open' : ''}`}
                    title={expanded ? t('收起') : t('展开')}
                    onDoubleClick={e => e.stopPropagation()}
                    onClick={e => {
                        e.stopPropagation();
                        x.setExpanded(key, !expanded);
                    }}
                ><LuChevronRight size={14} /></span>
            ) : <span className="sp2-twist" />}
            <span className="sp2-icon">{spec.icon}</span>
            {spec.body ?? (renaming && key ? (
                <RenameInput
                    initial={spec.renameInitial ?? spec.label}
                    select={spec.renameSelect}
                    problem={x.rename.problem}
                    onCommit={(value, how) => x.rename.commit(key, value, how)}
                    onCancel={() => x.rename.cancel(key)}
                />
            ) : (
                <span className="sp2-name sx-name"><Highlight text={spec.label} query={x.search} /></span>
            ))}
            {spec.tail ? <span className="sp2-tail">{spec.tail}</span> : null}
        </div>
    );
};

export default Row;
