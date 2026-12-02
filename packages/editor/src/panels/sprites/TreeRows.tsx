import React from 'react';
import type {TreeFolder, TreeItem} from '@/vm/tree';
import {baseName as folderBase} from '@/vm/tree';
import {getFileById, kindForExt, splitFileName, type GandiFile} from '@/files/gandiFiles';
import type {AssetItem, AssetKind} from '@/files/assets';
import {targetById} from '@/vm/engine';
import FileIcon from '@/files/FileIcon';
import soundIcon from '@/ui/icons/sound.svg';
import type {Peer} from '@/collab/presence';
import {t, tm} from '@/i18n';
import {pendingCodeDocs, useCodeStateRevision} from '@/codemode/editorState';
import Presence, {presenceOn, type PresenceMap} from './Presence';
import RenameInput, {type RenameView} from './RenameInput';
import Highlight from './Highlight';

/** VM 建的默认文件夹名是作品数据，不随语言变；只有名字正好是这三个时显示译文，用户起的名字原样。 */
const DEFAULT_FOLDER_LABELS: Record<string, string> = {造型: tm('造型'), 声音: tm('声音'), 背景: tm('背景')};
const folderLabel = (name: string): string => (DEFAULT_FOLDER_LABELS[name] ? t(DEFAULT_FOLDER_LABELS[name]) : name);
import PageIcon from './PageIcon';
import {keyOf, type RowKey, type SelView} from './treeSelection';
import {AssetThumb} from '@/vm/assetThumbs';

/**
 * 树里每一种行（文件夹、积木页、造型、声音、代码文件、行内新建）的画法。
 *
 * 这些行在哪一层都一样：舞台下、角色下、文件夹里画的是同一批组件，只有缩进（`at`）不同；
 * 要用的面板状态和动作都从 `TreeCtx` 一次递进来，NodeTree 只管顺序。
 * 角色行不在这里：它要用的状态太多，留在 SpritesPanel 里。
 */

export type DragProps = Pick<React.HTMLAttributes<HTMLElement>, 'draggable' | 'onDragStart' | 'onDragOver' | 'onDrop'>;

export interface RowDnd {
    /** 文件夹行（`path` 为空串时是容器的根，给积木页 / 造型等条目行的「落在旁边」兜底用）。 */
    folder: (containerId: string, path: string, canDrag: boolean) => DragProps;
    page: (item: TreeItem, canDrag: boolean) => DragProps;
    asset: (item: TreeItem, canDrag: boolean) => DragProps;
    code: (item: TreeItem, file: GandiFile, canDrag: boolean) => DragProps;
}

/** 正在这里新建、还没确定名字的一行。 */
export interface AddingRow {
    containerId: string;
    folder: string;
    /** 旧的「根目录」文件（owner 空）：图标要按 extension.js 提示。 */
    root: boolean;
    draft: string;
    problem: string | null;
}

export interface TreeCtx {
    sel: SelView;
    rename: RenameView;
    /** 小写的搜索词；空串是没搜。 */
    query: string;
    presence: PresenceMap;
    peers: Peer[];
    /** 此刻工作区显示的积木页（蓝底）；工作区不在最前或不是编辑目标时是空串。 */
    openPageId: (targetId: string) => string;
    /** 造型 / 声音编辑器此刻开在第几项（蓝底）。 */
    openAssetIndex: (targetId: string, kind: AssetKind) => number | null;
    /** 正在文件编辑器里打开的代码文件。 */
    openCodeId: string | null;
    isOpen: (containerId: string, path: string) => boolean;
    toggle: (containerId: string, path: string) => void;
    openRow: (key: RowKey, opts?: {pin?: boolean}) => void;
    menu: {
        folder: (e: React.MouseEvent, containerId: string, path: string) => void;
        page: (e: React.MouseEvent, item: TreeItem) => void;
        asset: (e: React.MouseEvent, item: TreeItem, asset: AssetItem) => void;
        code: (e: React.MouseEvent, file: GandiFile) => void;
    };
    dnd: RowDnd;
    adding: AddingRow | null;
    onAddDraft: (draft: string) => void;
    onAddCommit: () => void;
    onAddCancel: () => void;
}

/** 说明一行有多深的引导线。 */
export const Guides: React.FC<{depth: number}> = ({depth}) => (
    <span className="sx-guides">
        {Array.from({length: depth}, (_, i) => <span className="sx-guide" key={i} />)}
    </span>
);

/** 声音有多长，按声音编辑器的取整。 */
const seconds = (value?: number): string => (value ? t('{p} 秒', {p: value.toFixed(2)}) : '');

/** 新建行出现时滚进视野；函数本身不变，所以只在挂上去那一刻跑一次，不会每敲一个字都滚。 */
const showAddRow = (el: HTMLElement | null): void => {
    el?.scrollIntoView?.({block: 'nearest'});
};

/** 积木页行在界面上叫什么：角色 / 舞台自己的第一页没起名时叫「积木页」。 */
export const pageLabel = (item: TreeItem): string => item.name || t('积木页');

/* 文件夹 ---------------------------------------------------------------------- */

export interface FolderLocationMode {
    selected: (containerId: string, path: string) => boolean;
    problem: (containerId: string, path: string) => string | null;
    select: (containerId: string, path: string) => void;
    isOpen: (containerId: string, path: string) => boolean;
    toggle: (containerId: string, path: string) => void;
}

export const FolderRow: React.FC<{
    ctx?: TreeCtx;
    location?: FolderLocationMode;
    containerId: string;
    node: TreeFolder;
    at: number;
    open: boolean;
}> = ({ctx, location, containerId, node, at, open}) => {
    if (location) {
        const problem = location.problem(containerId, node.path);
        return <div className={`sx-row is-folder${location.selected(containerId, node.path) ? ' is-selected' : ''}${problem ? ' is-location-disabled' : ''}`}
            role="treeitem" aria-level={at + 1} aria-expanded={open} aria-selected={location.selected(containerId, node.path)}
            aria-disabled={!!problem} tabIndex={0} data-location-target={containerId} data-location-folder={node.path}
            title={problem ?? node.path.split('/').join(' / ')}
            onClick={() => { if (!problem) location.select(containerId, node.path); }}
            onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!problem) location.select(containerId, node.path); }
                if (event.key === 'ArrowRight' && !open || event.key === 'ArrowLeft' && open) { event.preventDefault(); location.toggle(containerId, node.path); }
            }}>
            <Guides depth={at} />
            <span className={`sx-chevron${open ? ' is-turned' : ''}`} role="button" tabIndex={-1}
                aria-label={open ? t('收起') : t('展开')} aria-disabled={false} onClick={event => { event.stopPropagation(); location.toggle(containerId, node.path); }} />
            <span className="sx-icon is-folder" />
            <span className="sx-name"><Highlight text={folderLabel(node.name)} query="" /></span>
        </div>;
    }
    if (!ctx) return null;
    const {sel, rename, query} = ctx;
    const key = keyOf.folder(containerId, node.path);
    const renaming = rename.key === key;
    const inside = presenceOn(ctx.presence, `${containerId}/${node.path}`, true);
    return (
        <div
            className={`sx-row is-folder${inside.length ? ' has-pres' : ''}${sel.cls(key)}`}
            {...sel.attrs(key, at + 1, open)}
            // 落点高亮靠这个属性找到这一行（见 treeDropMarks.ts）。
            data-drop={`folder:${containerId}:${node.path}`}
            title={node.path.split('/').join(' / ')}
            onClick={e => sel.click(e, key, () => ctx.toggle(containerId, node.path))}
            onContextMenu={e => ctx.menu.folder(e, containerId, node.path)}
            {...ctx.dnd.folder(containerId, node.path, !renaming)}
        >
            <Guides depth={at} />
            <span className={`sx-chevron${open ? ' is-turned' : ''}`} onDoubleClick={e => e.stopPropagation()} />
            <span className="sx-icon is-folder" />
            {renaming ? (
                <RenameInput
                    initial={node.name}
                    problem={rename.problem}
                    onCommit={(v, how) => rename.commit(key, v, how)}
                    onCancel={() => rename.cancel(key)}
                />
            ) : <span className="sx-name"><Highlight text={folderLabel(node.name)} query={query} /></span>}
            {open ? null : <Presence peers={ctx.peers} ids={inside} inside />}
            <span className="sx-actions">
                <button
                    type="button"
                    className="sx-action"
                    title={t('在 {p} 中新建', {p: folderBase(node.path)})}
                    onClick={e => {
                        e.stopPropagation();
                        ctx.menu.folder(e, containerId, node.path);
                    }}
                >＋</button>
            </span>
        </div>
    );
};

/* 积木页 ---------------------------------------------------------------------- */

export const PageRow: React.FC<{ctx: TreeCtx; item: TreeItem; at: number}> = ({ctx, item, at}) => {
    const {sel, rename, query} = ctx;
    useCodeStateRevision();
    const pending = pendingCodeDocs().find(doc => doc.targetId === item.targetId && doc.pageId === item.id);
    const key = keyOf.page(item.targetId, item.id);
    const renaming = rename.key === key;
    const here = presenceOn(ctx.presence, item.id, false);
    const label = pageLabel(item);
    return (
        <div
            className={`sx-row is-file is-page${item.isRoot ? ' is-root' : ''}${
                ctx.openPageId(item.targetId) === item.id ? ' is-open' : ''}${
                here.length ? ' has-pres' : ''}${sel.cls(key)}`}
            {...sel.attrs(key, at + 1)}
            title={item.name ? (item.folder ? `${item.folder}/${item.name}` : item.name) : label}
            onClick={e => sel.click(e, key, () => ctx.openRow(key))}
            onDoubleClick={() => ctx.openRow(key, {pin: true})}
            onContextMenu={e => ctx.menu.page(e, item)}
            {...ctx.dnd.page(item, !renaming)}
        >
            <Guides depth={at} />
            <span className="sx-chevron is-empty" />
            <PageIcon root={item.isRoot} />
            {renaming ? (
                <RenameInput
                    initial={item.name}
                    problem={rename.problem}
                    onCommit={(v, how) => rename.commit(key, v, how)}
                    onCancel={() => rename.cancel(key)}
                />
            ) : <span className="sx-name"><Highlight text={label} query={query} /></span>}
            {pending ? <span role="status" aria-label={t('代码有 {n} 段未应用，积木保留上次版本', {n: pending.unappliedCount})}
                title={t('代码有 {n} 段未应用，积木保留上次版本', {n: pending.unappliedCount})}
                style={{flexShrink: 0, width: 6, height: 6, marginRight: 6, borderRadius: '50%', background: 'var(--g-warn)'}} /> : null}
            <Presence peers={ctx.peers} ids={here} />
        </div>
    );
};

/* 造型 / 声音 ----------------------------------------------------------------- */

export const AssetRow: React.FC<{ctx: TreeCtx; item: TreeItem; at: number}> = ({ctx, item, at}) => {
    const {sel, rename, query} = ctx;
    const kind = item.kind as AssetKind;
    // 行里要的缩略图 / 时长不在 TreeItem 上：只取这一个造型 / 声音的（逐行调 listAssets 会把整个列表编码 n 遍）
    const owner = targetById(item.targetId);
    const costume = kind === 'costume' ? owner?.getCostumes?.()[item.index] : null;
    const sound = kind === 'sound' ? owner?.getSounds?.()[item.index] : null;
    if (!costume && !sound) {
        return null;
    }
    const asset: AssetItem = {
        kind,
        id: item.id,
        index: item.index,
        name: item.name,
        rawName: item.rawName ?? item.name,
        folder: item.folder,
        asset: costume?.asset ?? null,
        seconds: sound?.sampleCount && sound.rate ? sound.sampleCount / sound.rate : 0
    };
    const key = keyOf.asset(item.targetId, kind, item.id);
    const renaming = rename.key === key;
    const here = ctx.presence.get(`${kind === 'costume' ? 'c' : 's'}:${item.id}`) ?? [];
    return (
        <div
            className={`sx-row is-asset${here.length ? ' has-pres' : ''}${
                asset.index === ctx.openAssetIndex(item.targetId, kind) ? ' is-open' : ''}${sel.cls(key)}`}
            {...sel.attrs(key, at + 1)}
            title={asset.name}
            onClick={e => sel.click(e, key, () => ctx.openRow(key))}
            onDoubleClick={() => ctx.openRow(key, {pin: true})}
            onContextMenu={e => ctx.menu.asset(e, item, asset)}
            {...ctx.dnd.asset(item, !renaming)}
        >
            <Guides depth={at} />
            <span className="sx-chevron is-empty" />
            {kind === 'costume' ? (
                <span className="sx-chip">
                    <AssetThumb asset={asset.asset} size={64} />
                </span>
            ) : (
                <img className="sx-sound" src={soundIcon} alt="" />
            )}
            {renaming ? (
                <RenameInput
                    initial={asset.name}
                    problem={rename.problem}
                    onCommit={(v, how) => rename.commit(key, v, how)}
                    onCancel={() => rename.cancel(key)}
                />
            ) : <span className="sx-name"><Highlight text={asset.name} query={query} /></span>}
            {kind === 'sound' ? <span className="sx-note">{seconds(asset.seconds)}</span> : null}
            <Presence peers={ctx.peers} ids={here} />
        </div>
    );
};

/* 代码文件 -------------------------------------------------------------------- */

export const CodeRow: React.FC<{ctx: TreeCtx; item: TreeItem; at: number}> = ({ctx, item, at}) => {
    const file = getFileById(item.id);
    if (!file) {
        return null;
    }
    const {sel, rename, query} = ctx;
    const key = keyOf.code(file.id);
    const renaming = rename.key === key;
    const here = presenceOn(ctx.presence, file.id, false);
    return (
        <div
            className={`sx-row is-file is-code${ctx.openCodeId === file.id ? ' is-open' : ''}${
                here.length ? ' has-pres' : ''}${sel.cls(key)}`}
            {...sel.attrs(key, at + 1)}
            title={file.path}
            onClick={e => sel.click(e, key, () => ctx.openRow(key))}
            onDoubleClick={() => ctx.openRow(key, {pin: true})}
            onContextMenu={e => ctx.menu.code(e, file)}
            {...ctx.dnd.code(item, file, !renaming)}
        >
            <Guides depth={at} />
            <span className="sx-chevron is-empty" />
            <FileIcon kind={file.kind} ext={file.dataFormat} fileName={file.fileName} />
            {renaming ? (
                // 输入框里是带后缀的全名，只选中不含后缀的那一段。
                <RenameInput
                    initial={file.fileName}
                    select={[0, file.name.length]}
                    problem={rename.problem}
                    onCommit={(v, how) => rename.commit(key, v, how)}
                    onCancel={() => rename.cancel(key)}
                />
            ) : (
                <span className="sx-name"><Highlight text={file.fileName} query={query} /></span>
            )}
            <Presence peers={ctx.peers} ids={here} />
        </div>
    );
};

/* 行内新建文件 ---------------------------------------------------------------- */

export const AddRow: React.FC<{ctx: TreeCtx; adding: AddingRow; at: number}> = ({ctx, adding, at}) => {
    // 图标跟着输入走：它就是「会建成什么文件」的提示。根目录里的 extension.js 是扩展。
    const typed = splitFileName(adding.draft);
    const shownKind = adding.root && adding.draft.trim().toLowerCase() === 'extension.js' ?
        'Extension' : kindForExt(typed.ext);
    return (
        <div className="sx-row is-file is-adding" ref={showAddRow}>
            <Guides depth={at} />
            <span className="sx-chevron is-empty" />
            <FileIcon kind={shownKind} ext={typed.ext} fileName={adding.draft} />
            <input
                className="sx-rename"
                autoFocus
                value={adding.draft}
                placeholder={t('文件名.后缀')}
                title={adding.problem ?? ''}
                onClick={e => e.stopPropagation()}
                onChange={e => ctx.onAddDraft(e.target.value)}
                onBlur={ctx.onAddCommit}
                onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                        ctx.onAddCommit();
                    } else if (e.key === 'Escape') {
                        ctx.onAddCancel();
                    }
                }}
            />
            {adding.problem ? <span className="sx-problem">{adding.problem}</span> : null}
        </div>
    );
};
