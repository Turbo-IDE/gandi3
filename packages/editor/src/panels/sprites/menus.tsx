import type {useDock} from '@/dock/DockContext';
import {engine} from '@/vm/engine';
import type {TargetSummary} from '@/vm/useTargets';
import type {SceneSummary} from '@/scenes/useScenes';
import {
    addSprite,
    duplicateSprite,
    exportSprite,
    isModuleName,
    SceneScope,
    setSpriteScenes
} from '@/vm/sprites';
import {
    containerOfFile,
    canHold,
    createFolder,
    defaultFoldersOf,
    joinPath,
    listFolders,
    hasManualOrder,
    listItems,
    moveItem,
    parentOf,
    resetLayerOrder,
    itemColourOf,
    setItemColour,
    type ItemColourKind,
    type TreeItem
} from '@/vm/tree';
import {FOLDER_COLOURS} from './folderIcons';
import {currentStageId, isStageId, placeIn} from './treePlace';
import {
    addRandomBackdrop,
    addRandomCostume,
    addRandomSound,
    addRandomSprite
} from '@/libraries';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {
    baseName,
    createFile,
    fileLabel,
    getFile,
    rootFileId
} from '@/files/codeFiles';
import {
    addAssetInto,
    AssetItem,
    AssetKind,
    duplicateAsset,
    moveAsset
} from '@/files/assets';
import {canPasteInto, copyTo, cutTo, Held, heldName} from '@/files/clipboard';
import {toast} from '@/ui/toast';
import {exportAsset, exportFiles} from '@/files/exportAsset';
import {listEditors} from '@/engine/registry';
import {editorTitle, enginePanelId} from '@/engine/editorIds';
import {getLibrarySnapshot} from '@/library/useLibrary';
import {forkUsage} from '@/library/library';
import {canEdit} from '@/collab/session';
import {type FilePlace, type GandiFile} from '@/files/gandiFiles';
import {canCompare, compareWithSource, getCompareSource, setCompareSource} from '@/files/compare';
import {mediaKindOf} from '@/files/mediaTypes';
import {openMediaInEditor} from '@/files/mediaOpen';
import {keyOf, parseKey, type RowKey} from './treeSelection';
import {duplicateCodes} from './treeOps';
import {containerOf, duplicateRows, moveItemOf, transfer, type MoveItem} from './treeMove';
import {batch} from './treeUndo';
import {t as i18nT} from '@/i18n';
import type {Any, AssetSpot, CodeApi, PastePlace} from './treeTypes';
import {addToBackpack, cloudBackpack} from '@/apps/backpack/service';
import {costumeUpload, soundUpload, spriteUpload} from '@/apps/backpack/payloads';

/**
 * 角色栏的右键菜单：每一种行的菜单怎么拼。
 *
 * 菜单都是在事件里现拼的（不能用 hook），要用的面板状态和动作从 `ctx` 一次递进来；
 * `createMenus(ctx)` 返回的函数和原来写在面板里时一模一样地互相调用。改菜单只动这个文件，
 * 面板里只剩「谁的右键调哪一个」。
 *
 * 不要在这里用 hook，也不要缓存返回的函数：ctx 每次渲染都是新的。
 */

/** 菜单要用的面板上下文：状态的快照、动作、弹窗的开关、文件选择框。 */
export interface MenuCtx {
    dock: ReturnType<typeof useDock>;
    /** 舞台那一项；没有舞台（作品还在装）时是 undefined。 */
    stage: TargetSummary | undefined;
    scenes: SceneSummary[];
    /** 舞台在演的场景。 */
    currentSceneId: string | null;
    /** 编辑器在看的场景。 */
    editingSceneId: string | null;
    /** 代码文件那个 hook：新建 / 上传 / 改名 / 删除 / 打开。 */
    code: CodeApi;
    displayName: (target: TargetSummary) => string;
    isShared: (target: TargetSummary) => boolean;
    askForName: (
        title: string, initial: string, onOk: (name: string) => void, label?: string
    ) => void;
    /** 展开容器和里面的文件夹（新建、上传、挪进去之后，东西得看得见）。 */
    reveal: (containerId: string, folder?: string) => void;
    openCodeFile: (targetId: string, fileId: string, reveal?: boolean) => void;
    openInNewPanel: (targetId: string, fileId: string) => void;
    openPanel: (targetId: string, kind: 'blocks' | 'costumes' | 'sounds' | 'rig') => void;
    openAsset: (targetId: string, asset: AssetItem) => void;
    /** 粘贴：见 treeKeys.ts。 */
    paste: (place: PastePlace) => void;
    /** 「打开」的唯一入口（SpritesPanel 的 openRow）。 */
    openRow: (key: RowKey, opts?: {pin?: boolean}) => void;
    /** 行内改名（F2 同一条路）。 */
    startRename: (key: RowKey) => void;
    /** 删除这些行：代码文件直接删并给撤销 toast，别的先问（见 treeOps.deleteRows）。 */
    deleteKeys: (keys: RowKey[]) => void;
    /** 右键的那一行在选中集合里就是对整个选中集合做，否则只对它自己。 */
    keysFor: (key: RowKey) => RowKey[];
    /** 弹出「移动到…」的位置选择器（也是触屏上拖不动文件时的路）。 */
    moveCodesTo: (ids: string[]) => void;
    setPickingAsset: (spot: AssetSpot | null) => void;
    /** 打开 TurboShare 素材商店（可选：老面板不传就不显示这一项）。 */
    setStoringAsset?: (spot: AssetSpot | null) => void;
    setScoping: (targetId: string | null) => void;
    setFoldering: (what: {id: string; name: string; ids?: string[]} | null) => void;
    /** 开文件夹对话框：`path` 空串是在 `parent` 里新建，不然是编辑它。 */
    setEditingFolder?: (what: {containerId: string; parent: string; path: string} | null) => void;
    setPicking: (on: boolean) => void;
    setNamingModule: (on: boolean) => void;
}

export const heldAsset = (targetId: string, asset: AssetItem): Held => ({
    what: 'asset',
    kind: asset.kind,
    targetId,
    // 按运行名记：两个显示名相同的造型（A//1、B//1）要找得回自己
    assetName: asset.rawName,
    name: asset.name
});

export const holdAsset = (targetId: string, asset: AssetItem) => (): void =>
    copyTo(heldAsset(targetId, asset));

export const cutAsset = (targetId: string, asset: AssetItem) => (): void =>
    cutTo(heldAsset(targetId, asset));

export const heldPage = (targetId: string, fileId: string): Held => ({
    what: 'page',
    targetId,
    fileId,
    name: baseName(getFile(targetId, fileId)?.path ?? '') || fileLabel(targetId, fileId)
});

export const createMenus = (ctx: MenuCtx) => {
    const {
        dock, stage, scenes, currentSceneId, editingSceneId, code, displayName, isShared,
        askForName, reveal, openCodeFile, openInNewPanel, openPanel, openAsset,
        paste, openRow, startRename, deleteKeys, keysFor, moveCodesTo, setPickingAsset, setScoping,
        setFoldering, setEditingFolder, setPicking, setNamingModule, setStoringAsset
    } = ctx;

    /**
     * 「上传…」：每个菜单里唯一的上传入口。选的文件落在 `place`，按类型分流（图片是那里的造型 / 背景，
     * 音频是声音，.sprite3 是新角色，其余是文件，见 uploadInto）。权限各类型自己查，这里不置灰。
     */
    const uploadItem = (place: FilePlace): ContextMenuItem => ({
        label: i18nT('上传…'),
        onClick: () => code.pick(place)
    });

    /** The copy/cut/paste part of a menu, for whatever the menu is about. */
    const clipboardItems = (
        subject: (() => void) | null,
        subjectCut: (() => void) | null,
        place: {targetId: string; kind?: AssetKind; folder?: string}
    ): ContextMenuItem[] => {
        const items: ContextMenuItem[] = [];
        if (subject) {
            // 全编辑器一个叫法：放进剪贴板的是「复制」，原地多出一份的是「创建副本」（duplicateItem）。
            items.push({label: i18nT('复制'), border: true, hint: 'Ctrl+C', onClick: subject});
        }
        if (subjectCut) {
            items.push({label: i18nT('剪切'), hint: 'Ctrl+X', onClick: subjectCut});
        }
        if (canPasteInto(place)) {
            items.push({
                label: i18nT('粘贴「{p}」', {p: heldName()}),
                border: !subject,
                hint: 'Ctrl+V',
                onClick: () => paste(place)
            });
        }
        return items;
    };

    const newFile = (targetId: string, folder: string): void => {
        askForName(i18nT('新建积木页'), '', name => {
            const id = createFile(targetId, joinPath(folder, name));
            reveal(targetId, folder);
            // 刚建出来的页要能看见，工作区不在就添上。
            openCodeFile(targetId, id, true);
        }, folder ?
            i18nT('位于 {folder} 中，存放此角色的一部分脚本', {folder}) :
            i18nT('积木页用于存放此角色的一部分脚本，可随时切换'));
    };

    /** 「按默认顺序排列」：清掉这一层的手动顺序（拖动排出来的），回到默认规则。没排过就灰着。 */
    const defaultOrderItem = (containerId: string, folder: string): ContextMenuItem => ({
        label: i18nT('按默认顺序排列'),
        disabled: !hasManualOrder(containerId, folder),
        onClick: () => resetLayerOrder(containerId, folder)
    });

    /** 「创建副本」：在原地多一份（Ctrl+D 同一条路）。 */
    const duplicateItem = (key: RowKey): ContextMenuItem => ({
        label: i18nT('创建副本'),
        hint: 'Ctrl+D',
        onClick: () => {
            duplicateRows([key]).catch((e: Error) => toast.error(e.message));
        }
    });

    const newFolder = (targetId: string, parent: string): void => {
        if (setEditingFolder) {
            setEditingFolder({containerId: targetId, parent, path: ''});
            return;
        }
        askForName(i18nT('新建文件夹'), '', name => {
            createFolder(targetId, joinPath(parent, name));
            reveal(targetId, parent);
        }, parent ? i18nT('位于 {parent} 中', {parent}) : undefined);
    };

    const noun = (targetId: string, kind: AssetKind): string => {
        if (kind === 'sound') {
            return i18nT('声音');
        }
        return isStageId(targetId) ? i18nT('背景') : i18nT('造型');
    };

    /**
     * 往一个文件夹（或容器的根）里加造型 / 声音：从库里选、随机一个。从电脑上传走菜单里那一项「上传…」。
     *
     * 容器行和文件夹行用的是同一批入口：folder 是空串就落在容器的根，不然就落进这个文件夹。
     */
    const addAssetItems = (
        targetId: string, kind: AssetKind, folder: string
    ): ContextMenuItem[] => {
        const what = noun(targetId, kind);
        const isStage = isStageId(targetId);
        const into = (add: () => Promise<unknown>): void => {
            addAssetInto(targetId, kind, folder, add)
                // 开着，刚加的东西得看得见 —— 否则它落进一个折叠的文件夹，看上去像没加上。
                .then(() => reveal(targetId, folder))
                .catch((e: Error) => toast.error(e.message));
        };
        return [
            {
                label: i18nT('从库中选择{what}', {what}),
                onClick: () => setPickingAsset({targetId, kind, folder})
            },
            {
                label: i18nT('随机一个{what}', {what}),
                onClick: () => into(() => (kind === 'sound' ?
                    addRandomSound(targetId) :
                    (isStage ? addRandomBackdrop(targetId) : addRandomCostume(targetId))))
            },
            ...(setStoringAsset ? [{
                label: i18nT('Assets 商店'),
                onClick: () => setStoringAsset({targetId, kind, folder})
            }] : [])
        ];
    };

    /** 新建一个角色，放进舞台级的某个文件夹（空串 = 根）。 */
    const newSpriteIn = (folder: string): void => {
        addSprite()
            .then(() => {
                const id = engine.vm.editingTarget?.id;
                const stageId = currentStageId();
                if (folder && id && stageId) {
                    moveItem('sprite', stageId, id, folder);
                    reveal(stageId, folder);
                }
            })
            .catch((e: Error) => toast.error(e.message));
    };

    /**
     * 把容器根里散着的造型和声音整理进两个默认文件夹（角色「造型」「声音」，舞台「背景」「声音」）：
     * 没有就先建，一次操作一步撤销。
     */
    const tidyItem = (containerId: string): ContextMenuItem => {
        const loose = listItems(containerId).filter(item =>
            (item.kind === 'costume' || item.kind === 'sound') && item.folder === '');
        const onStage = isStageId(containerId);
        return {
            label: onStage ? i18nT('将背景和声音整理到默认文件夹') : i18nT('将造型和声音整理到默认文件夹'),
            disabled: loose.length === 0,
            onClick: () => {
                const [costumeDir, soundDir] = defaultFoldersOf(containerId);
                batch(onStage ? i18nT('整理背景和声音') : i18nT('整理造型和声音'), () => {
                    const have = listFolders(containerId);
                    const dirOf = (name: string): string => (have.includes(name) ? name : createFolder(containerId, name));
                    const dirs = new Map<string, string>();
                    for (const item of loose) {
                        const want = item.kind === 'costume' ? costumeDir : soundDir;
                        if (!dirs.has(want)) {
                            dirs.set(want, dirOf(want));
                        }
                    }
                    try {
                        for (const item of loose) {
                            moveItem(item.kind, containerId, item.id,
                                dirs.get(item.kind === 'costume' ? costumeDir : soundDir) ?? '');
                        }
                    } catch (err) {
                        // 舞台上叫这个名字的文件夹里已经放了角色：不往里混，说明原因
                        toast.warn((err as Error).message);
                    }
                });
                reveal(containerId, '');
            }
        };
    };

    /**
     * 容器（角色或舞台）的根、或它里面一个文件夹的「新建」那一组：文件、积木页、文件夹、上传、
     * 造型和声音，全在第一层；在文件夹里建的东西，`folder` 就是这个文件夹。
     * 舞台级的文件夹里还能建角色；模块只放代码，没有造型和声音。
     */
    const createItems = (containerId: string, folder: string, withAssets = true): ContextMenuItem[] => {
        const place = placeIn(containerId, folder);
        const editBlocks = canEdit('edit.blocks');
        const isStage = isStageId(containerId);
        const isModule = isModuleName(engine.vm.runtime.getTargetById(containerId)?.getName?.() ?? '');
        // 「新建」这几项收进一个二级菜单：文件、积木页、文件夹（舞台级的文件夹里还有角色）
        const created: ContextMenuItem[] = [
            newFileItem(place),
            {label: i18nT('新建积木页'), disabled: !editBlocks, onClick: () => newFile(containerId, folder)},
            {label: i18nT('新建文件夹'), disabled: !editBlocks, onClick: () => newFolder(containerId, folder)}
        ];
        if (isStage && folder) {
            // 放着舞台背景 / 声音的文件夹不收角色（vm/tree 的 canHold）；灰着不藏，菜单不会每次不一样
            created.push({
                label: i18nT('新建角色'),
                disabled: !canHold(containerId, folder, 'sprite'),
                onClick: () => newSpriteIn(folder)
            });
        }
        const items: ContextMenuItem[] = [{label: i18nT('新建'), children: created}, uploadItem(place)];
        // 角色行的菜单不带「从库中选 / 随机一个」造型和声音：造型、声音页签里有，右键菜单里是重复的
        if (!isModule && withAssets) {
            (['costume', 'sound'] as AssetKind[]).forEach(kind => {
                // 舞台上放角色的文件夹不收背景 / 声音：这几项置灰
                const closed = !canHold(containerId, folder, kind);
                addAssetItems(containerId, kind, folder).forEach((item, i) => {
                    const one = closed ? {...item, disabled: true} : item;
                    items.push(i === 0 ? {...one, border: true} : one);
                });
            });
        }
        return items;
    };

    /**
     * 「移动到文件夹」：右键的行在多选里就把同类的行一起搬。
     *
     * 原来三种行各自只搬右键的那一行，多选了也只动一个。多选时走拖放同一条 `transfer`
     * （一步撤销、搬不动的汇总提示）；它按容器分开搬，因为一个文件夹名在每个容器里各是各的。
     * @returns 是不是多选、已经接手了；只有一行时返回 false，调用方走自己原来的单项路径
     */
    const moveSelectedTo = (key: RowKey, folder: string): boolean => {
        const kind = parseKey(key).kind;
        const items = keysFor(key)
            .filter(k => parseKey(k).kind === kind)
            .map(moveItemOf)
            .filter((item): item is MoveItem => item !== null);
        if (items.length < 2) {
            return false;
        }
        const dest = folder.split('/').map(part => part.trim()).filter(Boolean).join('/');
        const groups = new Map<string, MoveItem[]>();
        for (const item of items) {
            const containerId = containerOf(item);
            groups.set(containerId, [...(groups.get(containerId) ?? []), item]);
        }
        void (async () => {
            for (const [containerId, group] of groups) {
                await transfer(group, {containerId, folder: dest}, false);
                reveal(containerId, dest);
            }
        })();
        return true;
    };

    /** 「标记颜色」：和文件夹同一组色板，当前那一项带勾。 */
    const colourItem = (targetId: string, kind: ItemColourKind, id: string): ContextMenuItem => {
        const now = itemColourOf(targetId, kind, id);
        return {
            label: i18nT('标记颜色'),
            // 颜色存在角色的属性里（和文件夹样式同一处），协作里跟着「编辑积木」的权限走。
            disabled: !canEdit('edit.blocks'),
            children: [
                {label: i18nT('无'), hint: now ? undefined : '✓', onClick: () => setItemColour(targetId, kind, id)},
                ...FOLDER_COLOURS.map(one => ({
                    label: i18nT(one.label),
                    hint: now === one.value ? '✓' : undefined,
                    icon: <span style={{display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: one.value}} />,
                    onClick: () => setItemColour(targetId, kind, id, one.value)
                }))
            ]
        };
    };

    const assetMenu = (targetId: string, asset: AssetItem): ContextMenuItem[] => {
        return [
            {label: i18nT('打开'), hint: 'Enter', onClick: () => openAsset(targetId, asset)},
            ...clipboardItems(
                holdAsset(targetId, asset),
                cutAsset(targetId, asset),
                {targetId, kind: asset.kind, folder: asset.folder}
            ),
            {
                // 紧跟在剪贴板那三项后面：「复制」是放进剪贴板，这一项是在原地多出一份。
                // 造型条、声音列表、资源库、装配里同一件事都叫「创建副本」，这里跟它们一致。
                label: i18nT('创建副本'),
                hint: 'Ctrl+D',
                onClick: () => {
                    duplicateAsset(targetId, asset.kind, asset.index)
                        .catch((e: Error) => toast.error(e.message));
                }
            },
            {
                label: i18nT('重命名'),
                border: true,
                hint: 'F2',
                onClick: () => startRename(keyOf.asset(targetId, asset.kind, asset.id))
            },
            colourItem(targetId, asset.kind, asset.id),
            ...(cloudBackpack() ? [{
                label: i18nT('添加到云背包'),
                onClick: () => addToBackpack(async () => [asset.kind === 'costume'
                    ? await costumeUpload(targetId, asset.index)
                    : await soundUpload(targetId, asset.index)])
            }] : []),
            /*
             * 这份素材别的角色也在用时才给：分开之后画板 / 声音编辑器里的改动只落在
             * 这个角色上。`AssetItem` 只有序号，id 和条目要到 VM 的对象上读；引用数从
             * 快照读（菜单是在事件里拼的，不能用 hook）。
             */
            ...(() => {
                const item = assetObject(targetId, asset);
                if (!item?.id || !item.libraryId) {
                    return [];
                }
                const uses = getLibrarySnapshot().usesOf(item.libraryId);
                if (uses <= 1) {
                    return [];
                }
                const itemId = item.id;
                return [{
                    label: i18nT('改为独立副本'),
                    hint: i18nT('共用 {uses} 处', {uses}),
                    onClick: () => forkUsage(targetId, asset.kind, itemId)
                }];
            })(),
            {
                label: i18nT('移动到文件夹…'),
                onClick: () => askForName(i18nT('移动到文件夹'), asset.folder,
                    folder => {
                        if (!moveSelectedTo(keyOf.asset(targetId, asset.kind, asset.id), folder)) {
                            moveAsset(targetId, asset.kind, asset.index, folder);
                        }
                    },
                    i18nT('留空则移至最外层'))
            },
            {
                // 原文件原格式：SVG 造型出来是 .svg，位图是 .png，声音是 .wav，不转码。
                label: i18nT('导出'),
                onClick: () => {
                    exportAsset(targetId, asset.kind, asset.index);
                }
            },
            {
                label: i18nT('删除'),
                dangerous: true,
                border: true,
                hint: 'Delete',
                onClick: () => deleteKeys(keysFor(keyOf.asset(targetId, asset.kind, asset.id)))
            }
        ];
    };

    /**
     * 一个造型 / 声音在 VM 里的对象：`AssetItem` 只带序号，id 和资源库条目在这儿。
     * 只读两个字段，不算引用数。
     */
    const assetObject = (
        targetId: string, asset: AssetItem
    ): {id: string | null; libraryId: string | null} | null => {
        const target = engine.vm.runtime.getTargetById(targetId);
        const list: Any[] = asset.kind === 'costume'
            ? (target?.getCostumes?.() ?? [])
            : (target?.getSounds?.() ?? []);
        const item = list[asset.index];
        if (!item) {
            return null;
        }
        return {
            id: typeof item.id === 'string' ? item.id : null,
            libraryId: typeof item.libraryId === 'string' ? item.libraryId : null
        };
    };

    /**
     * 「场景 › 移到场景 › 关卡二」的最后一层：把角色送去哪个场景。
     *
     * 送去的是休眠场景时，这边的列表什么都不会变（复制）或者只是少了一行（移动），
     * 所以成功也说一声。
     */
    const sceneMenu = (target: TargetSummary, op: 'copy' | 'move'): ContextMenuItem[] =>
        scenes.filter(scene => scene.id !== currentSceneId).map(scene => ({
            label: scene.name,
            hint: scene.isEntry ? i18nT('入口') : undefined,
            onClick: () => {
                const done: Promise<unknown> = op === 'copy'
                    ? Promise.resolve(engine.vm.copySpriteToScene(target.id, scene.id))
                    : Promise.resolve().then(() => engine.vm.moveSpriteToScene(target.id, scene.id));
                done
                    .then(() => toast.success(
                        `${op === 'copy' ? i18nT('已复制到') : i18nT('已移到')}「${scene.name}」`
                    ))
                    .catch((e: Error) => toast.error(e.message));
            }
        }));

    /**
     * 把新名单交给 VM。
     *
     * 名单里没有当前场景时这个角色马上就从列表上消失了 —— 那是对的，但看着像出了
     * 事，所以只有这一种情况说一声。别的情况角标自己会变，不用再讲一遍。
     */
    const applyScope = (target: TargetSummary, spec: SceneScope): void => {
        if (!setSpriteScenes(target.id, spec)) {
            return;
        }
        const stays = spec === null || spec === '*' ||
            (currentSceneId !== null && spec.includes(currentSceneId));
        if (!stays) {
            toast.success(i18nT('「{p}」不在当前场景了', {p: displayName(target)}));
        }
    };

    /**
     * 把一个此刻不在这里的跨场景角色加进正在编辑的场景。
     *
     * 名单是它现有的那份再添一个 —— 它本来就是「只在这几个场景」的角色，加一个场景
     * 不该把别的都抹掉。
     */
    const joinHere = (target: TargetSummary): void => {
        const here = editingSceneId ?? currentSceneId;
        if (!here) {
            return;
        }
        const had = Array.isArray(target.sceneSet) ? target.sceneSet : [];
        applyScope(target, had.includes(here) ? had : [...had, here]);
    };

    /** 「全部场景」 / 「N 个场景」，没名单就没有这句话。 */
    const scopeHint = (target: TargetSummary): string | undefined => {
        if (!isShared(target)) {
            return undefined;
        }
        return target.sceneSet === '*' ?
            i18nT('全部场景') :
            i18nT('{length} 个场景', {length: (target.sceneSet ?? []).length});
    };

    /*
     * 角色归哪些场景，按它现在的身份给不同的几项，全部摆在第一层。
     *
     * 以前收在「场景 ›」底下，改名单要进三层菜单，而「设为跨场景」是这里最常做的
     * 一件事。所以：单场景角色给「设为跨场景」，跨场景角色给「取消跨场景」，名单
     * 对话框永远在第一层。复制 / 移到别的场景只对单场景角色（和模块）有意义 ——
     * 跨场景角色本来就在那些场景里。
     */
    const sceneItems = (target: TargetSummary, isModule: boolean): ContextMenuItem[] => {
        // 只有一个场景就没有「别的场景」可去，这一组干脆不出现。
        if (scenes.length <= 1) {
            return [];
        }
        const copyMove: ContextMenuItem[] = [
            {label: i18nT('复制到场景'), children: sceneMenu(target, 'copy')},
            {label: i18nT('移到场景'), children: sceneMenu(target, 'move')}
        ];
        // 模块恒为全局，没有名单可改。
        if (isModule) {
            copyMove[0].border = true;
            return copyMove;
        }
        const pick: ContextMenuItem = {
            label: i18nT('在哪些场景出现…'),
            hint: scopeHint(target),
            onClick: () => setScoping(target.id)
        };
        const share: ContextMenuItem = {
            label: i18nT('设为跨场景'),
            border: true,
            hint: i18nT('所有场景'),
            onClick: () => applyScope(target, '*')
        };
        const unshare: ContextMenuItem = {
            label: i18nT('取消跨场景'),
            hint: i18nT('仅保留在当前场景'),
            onClick: () => applyScope(target, null)
        };
        if (target.sceneSet === '*') {
            return [{...unshare, border: true}, {...pick, label: i18nT('只在部分场景出现…'), hint: undefined}];
        }
        if (Array.isArray(target.sceneSet)) {
            return [share, pick, unshare];
        }
        return [share, pick, ...copyMove];
    };

    /*
     * 角色行的菜单。
     *
     * 十四项一屏装不下，所以按「对谁做什么」收成四组，能收进子菜单的都收：
     *
     *   打开 ›   —— 都是「把什么摆到面板上」，行本身双击就是第一项，摆在这里不亏；
     *   新建文件 / 积木页 / 文件夹 / 上传 / 粘贴 —— 往这个角色里添东西，直接摆在第一层；
     *   角色自己的四件事（改名、再来一份、复制走、导出）留在外面，它们最常用；
     *   场景几项 / 文件夹 ›  —— 「这个角色归哪儿」。场景那几项按角色的身份摆在第一层
     *   （见 sceneItems），文件夹名单长，收起来。
     *
     * 复制（把角色放进剪贴板）和粘贴（把剪贴板里的东西放进这个角色）作用的不是
     * 同一个东西，所以 clipboardItems 那两项在这里分开摆。
     */
    const spriteMenu = (target: TargetSummary): ContextMenuItem[] => {
        const isModule = isModuleName(target.name);
        const inFolder = !!target.folder;
        const openInPanel: ContextMenuItem = {
            label: i18nT('在新面板打开'),
            hint: i18nT('双击'),
            onClick: () => openInNewPanel(target.id, rootFileId(target.id))
        };
        // 模块没有造型和声音，一项的子菜单不如直接摆出来。
        const items: ContextMenuItem[] = [
            isModule ? openInPanel : {
                label: i18nT('打开'),
                children: [
                    openInPanel,
                    {
                        label: i18nT('造型'),
                        border: true,
                        onClick: () => openPanel(target.id, 'costumes')
                    },
                    {label: i18nT('声音'), onClick: () => openPanel(target.id, 'sounds')},
                    // 装配是引擎扩展的编辑器，没装引擎扩展时不给这一项
                    {label: i18nT('装配'), onClick: () => openPanel(target.id, 'rig')},
                    // 扩展注册的、每个角色一份的编辑器
                    ...listEditors().filter(e => e.scope === 'sprite').map(e => ({
                        label: editorTitle(e, {subjectId: target.id, name: target.name}),
                        onClick: () => dock.openBeside(enginePanelId(e.id, target.id), 'blocks')
                    }))
                ]
            },
            // 新建的几项摆在第一层：文件、积木页、文件夹、上传，还有造型和声音。
            ...createItems(target.id, '', false).map((item, i) => (i === 0 ? {...item, border: true} : item)),
            // 角色只能复制不能剪切（粘贴出来的是第二个角色）；粘贴是往这个角色里放东西
            ...clipboardItems(
                () => copyTo({what: 'sprite', targetId: target.id, name: displayName(target)}),
                null,
                {targetId: target.id, folder: ''}
            )
        ];
        if (!isModule) {
            items.push(
                {label: i18nT('创建副本'), hint: 'Ctrl+D', onClick: () => duplicateSprite(target.id)},
                {
                    label: i18nT('重命名'),
                    border: true,
                    hint: 'F2',
                    onClick: () => startRename(keyOf.sprite(target.id))
                }
            );
        }
        // 模块也能导出：存成 .sprite3，导入回来还是模块（名字带 #modules/ 前缀），里面的积木页和全局积木都在
        items.push({
            label: i18nT('导出'),
            onClick: () => {
                exportSprite(target.id).catch((e: Error) => toast.error(e.message));
            }
        });
        if (cloudBackpack()) {
            items.push({
                label: i18nT('添加到云背包'),
                onClick: () => addToBackpack(async () => [await spriteUpload(target.id)])
            });
        }
        items.push(...sceneItems(target, isModule));
        if (!isModule) {
            items.push({
                label: i18nT('文件夹'),
                border: scenes.length <= 1,
                children: [
                    {
                        label: i18nT('移动到文件夹…'),
                        onClick: () => setFoldering({
                            id: target.id,
                            name: target.name,
                            ids: keysFor(keyOf.sprite(target.id))
                                .filter(k => parseKey(k).kind === 'sprite')
                                .map(k => parseKey(k).args[0])
                        })
                    },
                    {
                        label: i18nT('移出文件夹'),
                        disabled: !inFolder,
                        onClick: () => moveItem('sprite', currentStageId(), target.id, '')
                    }
                ]
            });
        }
        if (!isModule) {
            items.push({...tidyItem(target.id), border: true});
        }
        items.push({...defaultOrderItem(target.id, ''), border: isModule});
        items.push({
            label: i18nT('删除'),
            dangerous: true,
            border: true,
            hint: 'Delete',
            onClick: () => deleteKeys(keysFor(keyOf.sprite(target.id)))
        });
        return items;
    };

    /**
     * 舞台行和列表空白处共用的菜单（空白处属于舞台的子区域，只是没有三个「打开」）。
     *
     * 舞台是整棵树的根：新建角色 / 文件 / 积木页 / 文件夹、上传、舞台自己的背景和声音、粘贴都落在
     * 舞台根下，全部摆在第一层。
     */
    const stageMenu = (withOpen = true): ContextMenuItem[] => {
        const items: ContextMenuItem[] = [];
        if (withOpen) {
            items.push(
                {
                    label: i18nT('在新面板打开'),
                    onClick: () => stage && openInNewPanel(stage.id, rootFileId(stage.id))
                },
                {label: i18nT('打开背景'), onClick: () => stage && openPanel(stage.id, 'costumes')},
                {label: i18nT('打开声音'), onClick: () => stage && openPanel(stage.id, 'sounds')}
            );
        }
        const sprites = spriteCreationItems();
        sprites.forEach((item, i) => {
            items.push(i === 0 && withOpen ? {...item, border: true} : item);
        });
        if (stage) {
            createItems(stage.id, '').forEach((item, i) => {
                items.push(i === 0 ? {...item, border: true} : item);
            });
            items.push(...clipboardItems(null, null, {targetId: stage.id, folder: ''}));
            items.push({...tidyItem(stage.id), border: true});
            items.push(defaultOrderItem(stage.id, ''));
        }
        return items;
    };

    /**
     * 积木页行的菜单。角色 / 舞台自己的第一页（`item.isRoot`）不能剪切、不能进文件夹、不能删，
     * 菜单里照样列出来但置灰。
     */
    const pageMenu = (item: TreeItem): ContextMenuItem[] => {
        const targetId = item.targetId;
        const root = Boolean(item.isRoot);
        const label = item.name || fileLabel(targetId, item.id);
        return [
            // 菜单里点「打开」就是明确要打开，工作区不在就添上。
            {label: i18nT('打开'), hint: 'Enter', onClick: () => openCodeFile(targetId, item.id, true)},
            ...clipboardItems(
                () => copyTo({what: 'page', targetId, fileId: item.id, name: label}),
                root ? null : () => cutTo({what: 'page', targetId, fileId: item.id, name: label}),
                {targetId, folder: item.folder}
            ),
            duplicateItem(keyOf.page(targetId, item.id)),
            {
                label: i18nT('在新面板打开'),
                onClick: () => openInNewPanel(targetId, item.id)
            },
            {
                label: i18nT('重命名'),
                border: true,
                hint: 'F2',
                onClick: () => startRename(keyOf.page(targetId, item.id))
            },
            {
                label: i18nT('移动到文件夹…'),
                disabled: root,
                onClick: () => askForName(i18nT('移动到文件夹'), item.folder,
                    folder => {
                        if (moveSelectedTo(keyOf.page(targetId, item.id), folder)) {
                            return;
                        }
                        try {
                            moveItem('page', targetId, item.id, folder.replace(/^\/+|\/+$/g, ''));
                            reveal(targetId, folder);
                        } catch (e) {
                            toast.warn((e as Error).message);
                        }
                    },
                    i18nT('留空则移至最外层'))
            },
            {
                label: i18nT('删除'),
                dangerous: true,
                border: true,
                hint: 'Delete',
                disabled: root,
                onClick: () => deleteKeys(keysFor(keyOf.page(targetId, item.id)))
            }
        ];
    };

    /** 在 `place` 里插一行输入框建文件。 */
    const newFileAt = (place: FilePlace): void => {
        // startAdd 自己会展开落点（见 useCodeFiles 的 reveal）
        code.startAdd(place);
    };

    /** 「新建文件」这一项：唯一的新建文件入口，类型由输入的后缀决定。 */
    const newFileItem = (place: FilePlace): ContextMenuItem => ({
        label: i18nT('新建文件'),
        hint: 'Alt+Shift+N',
        // 协作里没有「代码文件」权限就不能建：灰着，不隐藏，菜单不会每次不一样。
        disabled: !canEdit('edit.code'),
        onClick: () => newFileAt(place)
    });

    /** 代码文件行的右键菜单。 */
    const codeFileMenu = (file: GandiFile): ContextMenuItem[] => {
        const key = keyOf.code(file.id);
        const editable = canEdit('edit.code');
        const place = {targetId: containerOfFile(file), folder: file.folder};
        const held = {what: 'code' as const, fileId: file.id, name: file.fileName};
        const clip = clipboardItems(() => copyTo(held), () => cutTo(held), place);
        // 协作里没有编辑代码的权限：剪切 / 粘贴 / 创建副本 / 移动灰着，不隐藏。复制不改作品，照常可用。
        for (const item of clip) {
            if (item.hint !== 'Ctrl+C') {
                item.disabled = !editable;
            }
        }
        const media = mediaKindOf(file.dataFormat);
        const editor = file.dataFormat === 'mid' || file.dataFormat === 'midi' ? 'audio' : media;
        // 视频只能预览，没有对应的编辑器，所以没有这一项
        return [
            {label: i18nT('打开'), hint: 'Enter', onClick: () => openRow(key)},
            {label: i18nT('在新面板打开'), hint: 'Ctrl+Enter', onClick: () => openRow(key, {pin: true})},
            ...(editor === 'image' || editor === 'audio' ? [{
                label: editor === 'image' ? i18nT('用造型打开') : i18nT('用声音打开'), border: true,
                onClick: () => { void openMediaInEditor(file.id, editor); }
            } as ContextMenuItem] : []),
            ...clip,
            {
                label: i18nT('创建副本'), hint: 'Ctrl+D', disabled: !editable || file.kind === 'Extension',
                onClick: () => {
                    duplicateCodes(keysFor(key).filter(k => k.startsWith('code:'))
                        .map(k => decodeURIComponent(k.slice('code:'.length))));
                }
            },
            {
                label: i18nT('移动到…'), disabled: !editable,
                onClick: () => moveCodesTo(keysFor(key).filter(k => k.startsWith('code:'))
                    .map(k => decodeURIComponent(k.slice('code:'.length))))
            },
            {
                label: i18nT('重命名'), border: true, hint: 'F2', disabled: !editable,
                onClick: () => startRename(key)
            },
            colourItem(place.targetId, 'file', file.id),
            {
                label: i18nT('复制路径'),
                onClick: () => {
                    navigator.clipboard?.writeText(file.path)
                        .then(() => toast.info(i18nT('已复制 {path}', {path: file.path})))
                        .catch(() => toast.warn(i18nT('复制失败')));
                }
            },
            {
                // 原文件原名原后缀；选中了几个文件就打成一个 zip。
                label: i18nT('导出'),
                onClick: () => {
                    void exportFiles(keysFor(key).filter(k => k.startsWith('code:'))
                        .map(k => decodeURIComponent(k.slice('code:'.length))));
                }
            },
            // 只对文本文件：图片、音视频比不了。已选的文件就是自己时，「与已选文件比较」也灰着。
            {label: i18nT('选择以比较'), border: true, disabled: !canCompare(file.id), onClick: () => setCompareSource(file.id)},
            {
                label: i18nT('与已选文件比较'),
                disabled: !getCompareSource() || getCompareSource() === file.id || !canCompare(file.id),
                onClick: () => compareWithSource(file.id)
            },
            {
                label: i18nT('删除'), dangerous: true, border: true, hint: 'Delete', disabled: !editable,
                onClick: () => deleteKeys(keysFor(key))
            }
        ];
    };

    /**
     * 文件夹本身属于积木页（edit.blocks），里面的文件属于 edit.code：改文件夹名、删文件夹两边都动，
     * 所以两项都要有；缺一项就灰掉，免得做到一半被服务端撤回。
     */
    const canEditFolder = (): boolean => canEdit('edit.blocks') && canEdit('edit.code');

    /**
     * 文件夹行的菜单：和角色 / 舞台行是同一份「容器菜单」，只是落点是这个文件夹。
     * 删除文件夹不删里面的东西：它们移到上一级，toast 上带「撤销」，所以不再确认。
     */
    const folderMenu = (containerId: string, path: string): ContextMenuItem[] => [
        // 文件夹上不放「从库中选 / 随机一个」造型和声音（反馈 5d14310a）：要加素材去造型、声音页签里加
        ...createItems(containerId, path, false),
        // 复制 / 剪切的是这个文件夹（连里面的东西），粘贴是往它里面放
        ...clipboardItems(
            () => copyTo({what: 'folder', containerId, path, name: baseName(path)}),
            canEditFolder() ? () => cutTo({what: 'folder', containerId, path, name: baseName(path)}) : null,
            {targetId: containerId, folder: path}
        ),
        {...duplicateItem(keyOf.folder(containerId, path)), disabled: !canEditFolder()},
        defaultOrderItem(containerId, path),
        {
            label: i18nT('重命名'),
            border: true,
            hint: 'F2',
            disabled: !canEditFolder(),
            onClick: () => startRename(keyOf.folder(containerId, path))
        },
        ...(setEditingFolder ? [{
            label: i18nT('图标和颜色…'),
            disabled: !canEditFolder(),
            onClick: () => setEditingFolder({containerId, parent: parentOf(path), path})
        }] : []),
        {
            label: i18nT('删除文件夹'),
            dangerous: true,
            hint: 'Delete',
            disabled: !canEditFolder(),
            onClick: () => deleteKeys(keysFor(keyOf.folder(containerId, path)))
        }
    ];

    /** 建一个空造型的角色并选中，随后进入行内重命名（反馈 #685）。 */
    const createBlankSprite = (): void => {
        // Selected, not opened: the editor's own panels follow the
        // selection, and a new window on top of them is a nuisance.
        addSprite()
            .then(id => {
                if (id) {
                    requestAnimationFrame(() => startRename(keyOf.sprite(id)));
                }
            })
            .catch((e: Error) => toast.error(e.message));
    };

    const newSpriteItem = (): ContextMenuItem => ({
        label: i18nT('新建角色'),
        hint: 'Alt+Shift+S',
        onClick: createBlankSprite
    });

    /**
     * 工具条 ➕ 旁边那个 ∨ 的菜单：新建角色就是 ➕ 本身，从库中选、上传、随机各有
     * 自己的按钮，这里只放旁边没有按钮的那件事。
     */
    const newMenu = (): ContextMenuItem[] => [
        {label: i18nT('新建模块'), onClick: () => setNamingModule(true)}
    ];

    /**
     * 工具条「＋ 新建」的完整菜单，一层、不嵌套：新建角色和新建文件排最前，一步到位。
     *
     * `place` 是按当前选中行算出来的位置（treeKeys 的 `filePlaceOf`，和 Alt+Shift+N 同一条规则），
     * 文件、积木页、文件夹、上传都落在那里；根目录（没选中）没有「所属角色」，积木页和文件夹
     * 退回正在编辑的角色 `fallbackId`。复用上面现成的 newFileAt / newFile / newFolder，不另写一份。
     */
    /** 新建 / 导入角色那几项：新建角色、新建模块、从库中选、随机（上传角色文件走「上传…」）。 */
    const spriteCreationItems = (): ContextMenuItem[] => [
        newSpriteItem(),
        {label: i18nT('新建模块'), onClick: () => setNamingModule(true)},
        {label: i18nT('从库中选择角色'), onClick: () => setPicking(true)},
        {
            label: i18nT('随机一个角色'),
            onClick: () => {
                addRandomSprite().catch((e: Error) => toast.error(e.message));
            }
        }
    ];

    const toolbarNewMenu = (place: FilePlace, fallbackId: string): ContextMenuItem[] => {
        const owner = place.owner || fallbackId;
        const folder = place.owner ? place.folder : '';
        const editBlocks = canEdit('edit.blocks');
        return [
            newSpriteItem(),
            newFileItem(place),
            {label: i18nT('新建积木页'), disabled: !owner || !editBlocks, onClick: () => newFile(owner, folder)},
            {label: i18nT('新建文件夹'), disabled: !owner || !editBlocks, onClick: () => newFolder(owner, folder)},
            {label: i18nT('新建模块'), onClick: () => setNamingModule(true)},
            {label: i18nT('从库中选择角色'), border: true, onClick: () => setPicking(true)},
            {
                label: i18nT('随机一个角色'),
                onClick: () => {
                    addRandomSprite().catch((e: Error) => toast.error(e.message));
                }
            },
            // 和工具条右边的上传按钮是同一件事：传到当前选中的位置
            {...uploadItem(place), border: true}
        ];
    };

    /**
     * 列表空白处的右键菜单：和舞台行同一份，只是没有三个「打开」（空白处就是舞台的子区域，
     * 新建的文件落在舞台下）。以前这里弹的是浏览器自己的菜单。
     */
    const blankMenu = (): ContextMenuItem[] => stageMenu(false);

    return {
        noun,
        clipboardItems,
        createBlankSprite,
        newFile,
        newFolder,
        newFileAt,
        addAssetItems,
        assetMenu,
        applyScope,
        joinHere,
        scopeHint,
        spriteMenu,
        stageMenu,
        pageMenu,
        codeFileMenu,
        folderMenu,
        newMenu,
        toolbarNewMenu,
        blankMenu
    };
};
