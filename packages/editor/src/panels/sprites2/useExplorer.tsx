import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useDock} from '@/dock/DockContext';
import {installShareToSprite, onShareHover} from '@/blocks/shareToSprite';
import {engine, targetById} from '@/vm/engine';
import {useTargets, type TargetSummary} from '@/vm/useTargets';
import {useScenes} from '@/scenes/useScenes';
import {deleteSprite, dormantCostumeUrl, getSharedSprites, isModuleName, moduleName} from '@/vm/sprites';
import {canEdit} from '@/collab/session';
import {usePeers} from '@/collab/usePeers';
import {containerOfFile, hiddenRootPageOf, listFolders, listItems, parentOf, type TreeItem} from '@/vm/tree';
import {folderOf, isRootFile, listFiles, onCodeFilesChanged, rootFileId} from '@/files/codeFiles';
import {noteOpened} from '@/files/QuickOpen';
import {onCurrentFileChanged, setCurrentFile} from '@/files/currentFile';
import {listAssets, onAssetFoldersChanged, type AssetItem, type AssetKind} from '@/files/assets';
import {onCurrentAssetChanged, setCurrentAsset} from '@/files/currentAsset';
import {onClipboardChanged} from '@/files/clipboard';
import {getFileById, useGandiFiles, type FilePlace} from '@/files/gandiFiles';
import {useFollowView} from '@/files/followView';
import {panelId} from '@/panels/registry';
import {highlightTarget} from '@/stage/highlightEvents';
import type {ContextMenuItem, ContextMenuState} from '@/ui/ContextMenu';
import {setSetting, useSettings, type SpritesDensity, type SpritesGuides, type SpritesIndent} from '@/settings';
import {t} from '@/i18n';
import {createMenus} from '../sprites/menus';
import {useTreeDnd} from '../sprites/treeDnd';
import {filePlaceOf, makePaste, useTreeKeys, type TreeKeysCtx} from '../sprites/treeKeys';
import {
    dropMissing, focusKey, getSel, keyOf, makeSelView, parseKey, pendingFocusKey, requestFocus,
    rowElement, selectOnly, useSelectAddedSprite, useTreeSel, type RowKey
} from '../sprites/treeSelection';
import {canRenameRow, deleteRows, renameRow} from '../sprites/treeOps';
import {
    isContainerOpen, isFolderOpen, isStageOpen, openFolderChain, revealPlaceRow, setContainerOpen,
    setFolderOpen, setStageOpen
} from '../sprites/treeOpen';
import {placeToContainer} from '../sprites/treePlace';
import {bindReveal} from '../sprites/reveal';
import {shownRowOf, shownView} from '../sprites/shownRow';
import {isOnItem, presenceOf} from '../sprites/Presence';
import {useCodeFiles} from '../sprites/useCodeFiles';
import type {RenameView} from '../sprites/RenameInput';
import type {AssetSpot} from '../sprites/treeTypes';

import {displayName as shownName} from '@/vm/displayName';
/**
 * 角色栏（新版）的接线：面板状态 + 旧逻辑模块（选中、键盘、拖放、菜单、改名、展开、reveal、presence）
 * 拼成一个对象，界面组件（StageHeader / Tree / Row / Dialogs）只读它。
 *
 * 行为全部来自 `panels/sprites/` 里那些与界面无关的模块，这里不重写任何一条规则；新旧两套界面
 * 共用同一份选中、展开、撤销状态，所以来回切换时树不会变样。
 */

/** 「跨场景」那一组是不是展开的。活在模块里：切场景会把面板重挂，而这一组恰恰不该跟着动。 */
let sharedOpen = true;

export interface AskName {
    title: string;
    label?: string;
    initial?: string;
    onOk: (name: string) => void;
}

export const useExplorer = () => {
    const dock = useDock();
    const {
        spritesDensity: density, spritesGuides: guides, spritesIndent: indent, spritesIndentScale: indentScale,
        spritesStickyRows: stickyRows, spritesFolderClick: folderClick, spritesAssetExt: assetExt
    } = useSettings();
    const {targets, editingTargetId} = useTargets();
    useSelectAddedSprite(targets, editingTargetId);
    const peers = usePeers();
    const {scenes, currentId: currentSceneId, editingId: editingSceneId} = useScenes();
    // 积木在运行时切场景不动编辑器：两者分家时只说一句是哪儿在演（见 Dialogs 里那一小枚）。
    const stagePlaying = (editingSceneId && currentSceneId && editingSceneId !== currentSceneId) ?
        (scenes.find(s => s.id === currentSceneId) ?? null) : null;

    // 记录都在 VM 上，这几条订阅只是让面板知道该重画了。
    const [tick, setTick] = useState(0);
    useEffect(() => {
        const bump = (): void => setTick(n => n + 1);
        const offs = [
            onCodeFilesChanged(bump), onCurrentFileChanged(bump), onAssetFoldersChanged(bump),
            onCurrentAssetChanged(bump), onClipboardChanged(bump)
        ];
        return () => offs.forEach(off => off());
    }, []);
    const [, redrawTick] = useState(0);
    const redraw = (): void => redrawTick(n => n + 1);

    // 从工作区拖出来的积木是 Blockly 自己的拖动，不走 dragover：悬在哪一行由 shareToSprite 告诉我们。
    const [shareHover, setShareHover] = useState<string | null>(null);
    // 悬在某个积木页那一行上时，落点是那一页，不是角色。
    const [sharePage, setSharePage] = useState<string | null>(null);
    useEffect(() => {
        installShareToSprite();
        return onShareHover((targetId, pageId) => {
            setShareHover(targetId);
            setSharePage(pageId);
        });
    }, []);

    const [query, setQuery] = useState('');
    const search = query.trim().toLowerCase();
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [picking, setPicking] = useState(false);
    const [namingModule, setNamingModule] = useState(false);
    const [foldering, setFoldering] = useState<{id: string; name: string; ids?: string[]} | null>(null);
    const [editingFolder, setEditingFolder] = useState<{containerId: string; parent: string; path: string} | null>(null);
    const [asking, setAsking] = useState<AskName | null>(null);
    const [scoping, setScoping] = useState<string | null>(null);
    const [pickingAsset, setPickingAsset] = useState<AssetSpot | null>(null);
    const [storingAsset, setStoringAsset] = useState<AssetSpot | null>(null);
    const [renaming, setRenaming] = useState<{key: RowKey; problem: string | null} | null>(null);
    const [moving, setMoving] = useState<string[] | null>(null);

    const codeFiles = useGandiFiles();
    const code = useCodeFiles(codeFiles);
    // 工作区换成文件 / 换回积木时名字的强调色要跟着换行（见下面的 shown）
    const followView = useFollowView();

    const stage = targets.find(one => one.isStage);
    const stageRef = useRef(stage);
    stageRef.current = stage;
    const sprites = targets.filter(one => !one.isStage);

    const displayName = (target: TargetSummary): string =>
        (isModuleName(target.name) ? moduleName(target.name) : shownName(target.name, true));

    /** 有场景名单的角色（模块恒为全部场景，那是它的身份，不算）。 */
    const isShared = (target: TargetSummary): boolean =>
        target.sceneSet !== null && !isModuleName(target.name);

    const sceneNamesOf = (target: TargetSummary): string[] => {
        if (target.sceneSet === '*') {
            return scenes.map(scene => scene.name);
        }
        const wanted = new Set(target.sceneSet ?? []);
        return scenes.filter(scene => wanted.has(scene.id)).map(scene => scene.name);
    };

    /* 搜索 -------------------------------------------------------------------- */

    const itemText = (item: TreeItem): string => {
        if (item.kind === 'file') {
            return item.fileName ?? item.name;
        }
        return item.kind === 'page' && !item.name ? t('积木页') : item.name;
    };

    const containerHits = (id: string): boolean => {
        // 不画出来的根页不算命中：不然搜「积木页」每个角色都留下，里面却什么都没有。
        const hidden = hiddenRootPageOf(id);
        return listItems(id).some(item => item.kind !== 'sprite' && !(item.kind === 'page' && item.id === hidden) &&
            itemText(item).toLowerCase().includes(search)) ||
            listFolders(id).some(path => path.toLowerCase().includes(search));
    };

    /** 角色留不留：自己的名字命中，或者里面有东西命中。 */
    const hits = (target: TargetSummary): boolean =>
        !search || displayName(target).toLowerCase().includes(search) || containerHits(target.id);

    const shared = useMemo(
        () => sprites.filter(target => isShared(target) && hits(target)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [targets, search, codeFiles, tick]
    );

    /*
     * 名单里没有当前场景的跨场景角色：它们不在 runtime.targets 里，targetsUpdate 不会提，
     * 所以从 getSharedSprites 补成只读的行 —— 不画的话，把角色挪出当前场景就等于弄丢。
     */
    const absentShared = useMemo(() => {
        const present = new Set(targets.map(one => one.id));
        return getSharedSprites()
            .filter(one => !present.has(one.id) && !isModuleName(one.name))
            .filter(one => !search || one.name.toLowerCase().includes(search))
            .map(one => ({
                id: one.id, name: one.name, folder: '', isStage: false,
                costumeUrl: dormantCostumeUrl(one.id), costumeCount: 0, soundCount: 0,
                x: 0, y: 0, size: 100, direction: 90, visible: true, sceneSet: one.sceneSet
            } as TargetSummary));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [targets, scenes, currentSceneId, search]);

    const modules = sprites.filter(target => isModuleName(target.name) && hits(target));

    /* 谁在看哪一行 -------------------------------------------------------------- */

    const presence = useMemo(
        () => presenceOf(peers, (tid, fid) => {
            const page = listFiles(tid).find(f => f.id === fid);
            return page ? folderOf(page.path) : '';
        }, fid => {
            const file = codeFiles.find(f => f.id === fid);
            return file && file.folder ? {owner: containerOfFile(file), folder: file.folder} : null;
        }, (tid, kind, id) => {
            const target = targetById(tid);
            const list = kind === 'costume' ? target?.getCostumes?.() : target?.getSounds?.();
            const item = (list ?? []).find((one: {id: string}) => one.id === id);
            return item ? (item.folder ?? '') : null;
        }, tid => {
            const one = targetById(tid);
            const stageId = stageRef.current?.id;
            return one && !one.isStage && stageId ? {container: stageId, folder: String(one.folder ?? '')} : null;
        }),
        // tick：造型 / 声音改名、挪文件夹之后头像要跟着换位置。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [peers, codeFiles, tick]
    );

    /** 这个人落在这个角色里的某个具体一项上：头像画在那一项上，角色行不重复。 */
    const peerElsewhere = (clientId: number, targetId: string): boolean => {
        const peer = peers.find(p => p.clientId === clientId);
        if (!peer?.where || (peer.where.target ?? null) !== targetId || !isOnItem(peer)) {
            return false;
        }
        // 他在的那一页没有自己的行（没起名的根页 = 角色本身）：头像画在容器行上。
        return !(peer.where.page && peer.where.page === hiddenRootPageOf(targetId));
    };

    /** 一行的键此刻该落在哪一行上：不单独画出来的根页就是它的容器行（角色行 / 舞台标题栏）。 */
    const shownKey = (key: RowKey): RowKey => {
        const {kind, args} = parseKey(key);
        return kind === 'page' && hiddenRootPageOf(args[0]) === args[1] ? keyOf.sprite(args[0]) : key;
    };

    /*
     * 树里只有一行是「正在看的」（名字用强调色）：工作区此刻真正显示的那个东西，见 shownRow.ts。
     * 整行的底色是另一回事，只跟选中集合走（treeSelection）；编辑目标角色只有名字 500 字重。
     */
    const {openPageId, openAssetIndex, openCodeId} =
        shownView(shownRowOf(dock.layout, followView, editingTargetId));
    /** 工作区正显示着这个角色 / 舞台没起名的根页：它没有自己的行，「当前打开」画在容器行的名字上。 */
    const isRootOpen = (tid: string): boolean => {
        const hidden = hiddenRootPageOf(tid);
        return hidden !== null && openPageId(tid) === hidden;
    };

    /* 选中与焦点 ---------------------------------------------------------------- */

    const selState = useTreeSel();
    const listRef = useRef<HTMLDivElement | null>(null);
    const sel = makeSelView(selState, () => listRef.current);

    /* 打开 --------------------------------------------------------------------- */

    const openMenu = (e: React.MouseEvent, items: ContextMenuItem[]): void => {
        e.preventDefault();
        e.stopPropagation();
        // 键盘点出来的（Tab 到 ⋮ 再回车）没有指针位置：开在按钮下面。
        if (e.clientX === 0 && e.clientY === 0 && e.currentTarget) {
            const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu({x: box.left, y: box.bottom, items, scope: 'sprite.explorer'});
            return;
        }
        setMenu({x: e.clientX, y: e.clientY, items, scope: 'sprite.explorer'});
    };

    /** 菜单贴着按钮开（「＋」「⋮」「新建」），不跟指针：不然会盖住按钮自己。 */
    const openMenuUnder = (e: React.MouseEvent, items: ContextMenuItem[]): void => {
        e.preventDefault();
        e.stopPropagation();
        const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setMenu({x: box.left, y: box.bottom + 2, items});
    };

    const openPanel = (targetId: string, kind: 'blocks' | 'costumes' | 'sounds' | 'rig'): void => {
        dock.openBeside(panelId(kind, targetId), 'blocks');
    };

    /**
     * 打开一个积木页：工作区切过去，角色跟着选中。
     * @param show 明确要求打开时才把工作区弄到眼前；只是换目标的话不动用户摆好的布局。
     */
    const openCodeFile = (targetId: string, fileId: string, show = false): void => {
        noteOpened(targetId, fileId);
        setCurrentFile(targetId, fileId);
        engine.setEditingTarget(targetId);
        if (show) {
            dock.openBeside('blocks', 'blocks');
        }
    };

    const floatPanel = (panel: string): void => {
        const root = document.querySelector('.dock-root')?.getBoundingClientRect();
        const width = Math.min(560, Math.max(320, (root?.width ?? 900) * 0.42));
        const height = Math.min(520, Math.max(280, (root?.height ?? 700) * 0.55));
        dock.float(panel, {
            x: Math.round(((root?.width ?? 900) - width) / 2),
            y: Math.round(((root?.height ?? 700) - height) / 3),
            width: Math.round(width),
            height: Math.round(height)
        });
    };

    const openInNewPanel = (targetId: string, fileId: string): void => {
        noteOpened(targetId, fileId);
        floatPanel(panelId('blocks', targetId, fileId));
    };

    const openAsset = (targetId: string, asset: AssetItem): void => {
        engine.setEditingTarget(targetId);
        setCurrentAsset(targetId, asset.kind, asset.index);
        dock.openBeside(asset.kind === 'costume' ? 'costumes' : 'sounds', 'blocks');
    };

    const openAssetInWindow = (targetId: string, asset: AssetItem): void => {
        engine.setEditingTarget(targetId);
        setCurrentAsset(targetId, asset.kind, asset.index);
        floatPanel(panelId(asset.kind === 'costume' ? 'costumes' : 'sounds', targetId));
    };

    /**
     * 选一个角色（或舞台）当编辑目标，并打开它自己的那一页（根页）：根页就是「角色本身」，
     * 别的页各有各的行，要看哪一页点哪一行。
     */
    const selectSprite = (id: string): void => {
        engine.setEditingTarget(id);
        // 就算已经在这一页上也要叫一声：让文件预览窗口变回积木视图（见 files/followView）
        setCurrentFile(id, rootFileId(id));
        if (!targetById(id)?.isStage) {
            highlightTarget(id);
        }
    };

    /**
     * 单击角色行：选中，并展开 / 收起。展开着却还不是编辑目标的只选中、不收起；
     * 双击的第二下、点吸顶的那一行（`keep`）也不翻转。舞台标题栏只选中，折叠归它的箭头管。
     */
    const clickSprite = (id: string, detail = 1, keep = false): void => {
        selectSprite(id);
        // 单击只是切换到这个角色：想展开点箭头、按 →，或者双击。常常只是想换个角色看积木，
        // 每点一下就摊开一片造型和文件，很烦。
        if (detail !== 2 || keep || targetById(id)?.isStage) {
            return;
        }
        setContainerOpen(id, !isContainerOpen(id));
        redraw();
    };

    const setExpanded = (key: RowKey, open: boolean): void => {
        const {kind, args} = parseKey(key);
        if (kind === 'sprite') {
            setContainerOpen(args[0], open);
        } else if (kind === 'folder') {
            setFolderOpen(args[0], args[1], open);
        } else if (kind === 'group' && args[0] === '*') {
            sharedOpen = open;
        } else {
            return;
        }
        redraw();
    };

    /**
     * 「打开」一行的唯一入口：单击、双击、Enter、Space、Ctrl+Enter、菜单的「打开」都走这里。
     * `pin` 是固定新开（双击 / Ctrl+Enter）；容器行没有「打开」，就是展开 / 折叠。
     */
    const openRow = (key: RowKey, opts: {pin?: boolean; detail?: number; keep?: boolean} = {}): void => {
        const pin = Boolean(opts.pin);
        const {kind, args} = parseKey(key);
        if (kind === 'sprite') {
            if (pin) {
                selectSprite(args[0]);
                openInNewPanel(args[0], rootFileId(args[0]));
                return;
            }
            clickSprite(args[0], opts.detail ?? 1, opts.keep);
        } else if (kind === 'page') {
            if (pin) {
                openInNewPanel(args[0], args[1]);
            } else {
                openCodeFile(args[0], args[1], true);
            }
        } else if (kind === 'code') {
            const file = getFileById(args[0]);
            if (file) {
                (pin ? code.openPinned : code.open)(file);
            }
        } else if (kind === 'asset') {
            const asset = listAssets(args[0], args[1] as AssetKind).find(a => a.id === args[2]);
            if (asset) {
                (pin ? openAssetInWindow : openAsset)(args[0], asset);
            }
        } else if (!opts.keep) {
            setExpanded(key, rowElement(listRef.current, key)?.getAttribute('aria-expanded') !== 'true');
        }
    };

    /** 展开容器和里面的文件夹，让刚放进去的东西看得见。 */
    const reveal = (containerId: string, folder = ''): void => {
        revealPlaceRow(containerId, folder);
        redraw();
    };

    // 「在角色栏中显示」（路径条、标签菜单）：展开祖先、选中、滚进视野、把焦点给树。
    useEffect(() => bindReveal(target => {
        const stageId = stageRef.current?.id ?? '';
        const ownerId = target.ownerId || stageId;
        const owner = targetById(ownerId);
        if (!owner) {
            return;
        }
        setStageOpen(true);
        if (!owner.isStage) {
            openFolderChain(stageId, String(owner.folder ?? ''));
        }
        if (target.kind !== 'owner') {
            setContainerOpen(ownerId, true);
            openFolderChain(ownerId, target.kind === 'folder' ? parentOf(target.folder) : target.folder);
        }
        const key = target.kind === 'owner' ? keyOf.sprite(ownerId) :
            target.kind === 'folder' ? keyOf.folder(ownerId, target.folder) : keyOf.code(target.fileId);
        setQuery('');
        requestFocus(key);
        redrawTick(n => n + 1);
    }), []);

    /* 改名 --------------------------------------------------------------------- */

    const startRename = (key: RowKey): void => {
        if (!canRenameRow(key)) {
            return;
        }
        const {kind} = parseKey(key);
        if ((kind === 'code' && !canEdit('edit.code')) ||
            (kind === 'folder' && !(canEdit('edit.blocks') && canEdit('edit.code')))) {
            return;
        }
        setRenaming({key, problem: null});
    };

    const rename: RenameView = {
        key: renaming?.key ?? null,
        problem: renaming?.problem ?? null,
        commit: (key, raw, how) => {
            const result = renameRow(key, raw);
            if (result.error) {
                setRenaming({key, problem: result.error});
                return;
            }
            setRenaming(null);
            if (result.key !== key) {
                selectOnly(result.key);
            }
            // 回车确认后焦点还给这一行；失焦确认的焦点已经在别处，不抢。
            if (how === 'enter') {
                requestFocus(result.key);
            }
        },
        cancel: key => {
            setRenaming(null);
            requestFocus(key);
        }
    };

    /** 菜单 / 对话框关掉之后没人接走焦点，就还给树里的焦点行：不然树的快捷键收不到了。 */
    const restoreFocus = (): void => {
        window.setTimeout(() => {
            const here = document.activeElement;
            const wanted = getSel().focus;
            if ((!here || here === document.body) && wanted) {
                rowElement(listRef.current, wanted)?.focus({preventScroll: true});
            }
        }, 60);
    };

    /** 右键的行在选中集合里就对整个集合做，否则只对它自己。 */
    const keysFor = (key: RowKey): RowKey[] => {
        const now = getSel();
        return now.set.has(key) && now.set.size > 1 ? [...now.set] : [key];
    };

    /* 菜单、键盘、拖放：三个旧模块各管各的，这里只接线 --------------------------------- */

    const paste = makePaste({reveal});
    // 先于 menus 定义：菜单里的「删除」要它，而它要菜单给的量词（noun）。
    const deleteKeys = (keys: RowKey[]): void => deleteRows(keys, menus.noun);
    const menus = createMenus({
        dock, stage, scenes, currentSceneId, editingSceneId, code, displayName, isShared,
        askForName: (title, initial, onOk, label) => setAsking({title, initial, label, onOk}),
        reveal, openCodeFile, openInNewPanel, openPanel, openAsset, paste,
        openRow, startRename, deleteKeys, keysFor,
        moveCodesTo: ids => {
            if (ids.length > 0) {
                setMoving(ids);
            }
        },
        setPickingAsset, setStoringAsset, setScoping, setFoldering, setEditingFolder, setPicking, setNamingModule
    });

    /** 一行的右键菜单（ContextMenu 键 / Shift+F10 也弹它）。 */
    const menuFor = (key: RowKey): ContextMenuItem[] | null => {
        const {kind, args} = parseKey(key);
        if (kind === 'sprite') {
            const target = targets.find(one => one.id === args[0]);
            return !target ? null : (target.isStage ? stageMenuItems() : menus.spriteMenu(target));
        }
        if (kind === 'page') {
            const item = listItems(args[0]).find(one => one.kind === 'page' && one.id === args[1]);
            return item ? menus.pageMenu(item) : null;
        }
        if (kind === 'code') {
            const file = getFileById(args[0]);
            return file ? menus.codeFileMenu(file) : null;
        }
        if (kind === 'folder') {
            return menus.folderMenu(args[0], args[1]);
        }
        if (kind === 'asset') {
            const asset = listAssets(args[0], args[1] as AssetKind).find(a => a.id === args[2]);
            return asset ? menus.assetMenu(args[0], asset) : null;
        }
        return null;
    };

    /** 显示密度、导航线和缩进（工具条的「显示」按钮、舞台标题栏的「⋮」共用）：当前那一项行尾打勾。 */
    const densityItems = (): ContextMenuItem[] => [
        ...([
            ['compact', t('紧凑')], ['cozy', t('舒适')], ['roomy', t('宽松')]
        ] as [SpritesDensity, string][]).map(([value, label]) => ({
            label,
            hint: value === density ? '✓' : undefined,
            onClick: () => setSetting('spritesDensity', value)
        })),
        ...([
            ['line', t('竖线')], ['branch', t('分支线')], ['none', t('不显示线')]
        ] as [SpritesGuides, string][]).map(([value, label], i) => ({
            label,
            border: i === 0,
            hint: value === guides ? '✓' : undefined,
            onClick: () => setSetting('spritesGuides', value)
        })),
        ...([
            ['even', t('等宽缩进')], ['narrow', t('非等宽缩进')]
        ] as [SpritesIndent, string][]).map(([value, label], i) => ({
            label,
            border: i === 0,
            hint: value === indent ? '✓' : undefined,
            onClick: () => setSetting('spritesIndent', value)
        }))
    ];

    /** 舞台标题栏的菜单：舞台那一份，底下把显示密度/导航线/缩进收进二级菜单，外加「切换到旧版界面」（#721）。 */
    const stageMenuItems = (): ContextMenuItem[] => [
        ...menus.stageMenu(),
        {label: t('列表显示'), border: true, children: densityItems()},
        {label: t('切换到旧版界面'), border: true, onClick: () => setSetting('spritesPanelStyle', 'classic')}
    ];

    /** 休眠的跨场景角色（此刻不在当前场景）：只有把它弄回来的几条路。 */
    const absentMenu = (target: TargetSummary): ContextMenuItem[] => [
        {label: t('加入当前场景'), onClick: () => menus.joinHere(target)},
        {label: t('设为跨场景'), hint: t('所有场景'), onClick: () => menus.applyScope(target, '*')},
        {label: t('在哪些场景出现…'), hint: menus.scopeHint(target), onClick: () => setScoping(target.id)},
        {
            label: t('删除'),
            dangerous: true,
            border: true,
            onClick: () => {
                // eslint-disable-next-line no-alert
                if (window.confirm(t('删除角色「{p}」？', {p: displayName(target)}))) {
                    deleteSprite(target.id);
                }
            }
        }
    ];

    /** 「新建」菜单：位置按当前焦点行算，和 Alt+Shift+N 同一条规则。 */
    const newMenuItems = (): ContextMenuItem[] => {
        const focus = getSel().focus;
        const key = focus && rowElement(listRef.current, focus) ? focus : null;
        return menus.toolbarNewMenu(filePlaceOf(key), stage?.id ?? '');
    };

    /** 工具条的上传按钮：传到当前焦点行的位置，和「新建」菜单里的「上传…」是同一件事。 */
    const uploadHere = (): void => {
        const focus = getSel().focus;
        code.pick(filePlaceOf(focus && rowElement(listRef.current, focus) ? focus : null));
    };

    const keyCtx = useRef<TreeKeysCtx>(null as unknown as TreeKeysCtx);
    keyCtx.current = {
        list: () => listRef.current,
        spriteName: id => {
            const target = targets.find(one => one.id === id);
            return target ? displayName(target) : '';
        },
        openRow,
        setExpanded,
        startRename,
        rowMenu: key => {
            const items = menuFor(key);
            const el = rowElement(listRef.current, key);
            if (items && el) {
                const box = el.getBoundingClientRect();
                setMenu({x: box.left + 32, y: box.bottom - 2, items});
            }
        },
        newFileAt: (place: FilePlace) => menus.newFileAt(place),
        newSprite: () => menus.createBlankSprite(),
        deleteKeys,
        paste
    };
    const {onKeyDown, onFocus} = useTreeKeys(keyCtx);

    // 行被删 / 折叠 / 过滤掉之后不留悬空的键；该把焦点放回某一行的（改名结束、删除之后）这时候放。
    useLayoutEffect(() => {
        const list = listRef.current;
        dropMissing(key => Boolean(rowElement(list, key)));
        // 要去的是一个没有自己那一行的根页（比如把它的名字清空之后）：改成它的容器行。
        const asked = pendingFocusKey();
        const wanted = asked ? shownKey(asked) : null;
        if (wanted && !renaming) {
            const el = rowElement(list, wanted);
            if (el) {
                pendingFocusKey(true);
                selectOnly(wanted);
                focusKey(wanted);
                el.focus({preventScroll: true});
                el.scrollIntoView({block: 'nearest'});
            }
        }
    });

    const dnd = useTreeDnd({
        targets, code, isShared, reveal,
        openSharedGroup: () => {
            sharedOpen = true;
        },
        redraw,
        isSpriteOpen: id => isContainerOpen(id),
        // 多选里拖起其中一个代码文件，就把选中的全部代码文件一起带走。
        codeSelection: () => [...getSel().set].filter(k => k.startsWith('code:')).map(k => parseKey(k).args[0]),
        // 积木页同理：同一个角色里选中的那几页一起走（主积木页不能移动，不带）。
        pageSelection: targetId => [...getSel().set].map(parseKey)
            .filter(k => k.kind === 'page' && k.args[0] === targetId && !isRootFile(targetId, k.args[1]))
            .map(k => k.args[1])
    });
    const {marks} = dnd;
    const setList = useCallback((el: HTMLDivElement | null): void => {
        listRef.current = el;
        marks.attach(el);
    }, [marks]);

    const scopingTarget = scoping ?
        (targets.find(target => target.id === scoping) ??
            absentShared.find(target => target.id === scoping) ?? null) : null;

    const addingAt = code.adding ? placeToContainer(code.adding.place) : null;
    const stageOpen = isStageOpen() || Boolean(search);

    return {
        dock, targets, stage, sprites, editingTargetId, peers, scenes, currentSceneId, stagePlaying,
        query, setQuery, search, hits, containerHits, itemText,
        shared, absentShared, modules, displayName, isShared, sceneNamesOf,
        presence, peerElsewhere, shareHover, sharePage,
        openPageId, isRootOpen, openAssetIndex, openCodeId,
        sel, selState, listRef, setList, onKeyDown, onFocus,
        rename, renamingKey: renaming?.key ?? null, startRename,
        menu, setMenu, openMenu, openMenuUnder, menus, menuFor, stageMenuItems, absentMenu, newMenuItems,
        uploadHere,
        density, guides, indent, indentScale, stickyRows, folderClick, assetExt, densityItems,
        openRow, setExpanded, reveal, restoreFocus, redraw,
        stageOpen,
        sharedOpen: () => sharedOpen,
        isSpriteOpen: (id: string) => isContainerOpen(id) || Boolean(search),
        isFolderOpen: (cid: string, path: string) => isFolderOpen(cid, path) || Boolean(search),
        dnd, marks,
        code,
        adding: code.adding && addingAt ? {
            containerId: addingAt.containerId,
            folder: addingAt.folder,
            root: !code.adding.place.owner,
            draft: code.adding.draft,
            problem: code.adding.problem
        } : null,
        // 对话框和文件选择框（Dialogs.tsx）
        picking, setPicking, namingModule, setNamingModule, foldering, setFoldering, editingFolder, setEditingFolder, asking, setAsking,
        scoping, setScoping, scopingTarget, pickingAsset, setPickingAsset, moving, setMoving,
        storingAsset, setStoringAsset,
        stageRef
    };
};

export type Explorer = ReturnType<typeof useExplorer>;
