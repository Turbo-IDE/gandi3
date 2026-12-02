import {engine, targetById} from '@/vm/engine';
import {deleteSprite, isModuleName} from '@/vm/sprites';
import {
    isImageFile, isSoundFile, isVideoCostumeFile, parseCostumeFiles, parseSoundFile, uploadSprite, type VmAsset
} from '@/vm/upload';
import {ensureFolder, holdProblem, normalizePath, notifyTreeChanged, placeIn} from '@/vm/tree';
import {
    deleteFile, getFileById, restoreFile, snapshotFile, type FileSnapshot
} from '@/files/gandiFiles';
import type {AssetKind} from '@/files/assets';
import {checkUploadSizes} from '@/files/uploadCheck';
import {canEdit} from '@/collab/session';
import {toast} from '@/ui/toast';
import {t as i18nT} from '@/i18n';
import {uploadCodeFiles} from './useCodeFiles';
import {currentStageId} from './treePlace';
import {keyOf, requestFocus, type RowKey} from './treeSelection';
import {push} from './treeUndo';

/**
 * 角色栏的统一上传入口：工具条的上传按钮、各菜单里的「上传…」、从系统拖文件进来，都走这一个函数。
 *
 * 传到哪就是哪的东西，按文件类型分流：
 *   - 图片（svg / png / jpg / bmp / gif）→ 落点那个角色的造型；落点是舞台就是背景。
 *   - GIF 动图、视频（mp4 / webm）→ 也是造型，一张会动的：原字节原样存着，舞台上直接播放。
 *   - 音频（mp3 / wav）→ 落点那个角色 / 舞台的声音。
 *   - .sprite3 / .sprite2 → 新建角色（落点是舞台的文件夹就放进去）。
 *   - 其余任何类型 → 代码文件，落在这个位置。
 * 图片不建角色，也没有别的「用图片建角色」入口：没有造型的角色是合法的，先新建角色，再把图片传进去。
 *
 * 造型 / 声音没有指明文件夹（落在角色行、舞台上）时由 VM 按默认规则放（还留着「造型」「背景」「声音」
 * 默认文件夹就进去）。整次上传记成一步撤销。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 落点：容器（角色或舞台）和它里面的文件夹（空串 = 容器的根）。 */
export interface UploadPlace {
    containerId: string;
    folder: string;
}

export interface UploadCtx {
    /** 展开容器和里面的文件夹，让刚传上来的东西看得见（面板要重画，所以由面板给）。 */
    reveal: (containerId: string, folder?: string) => void;
}

export type UploadKind = 'image' | 'sound' | 'sprite' | 'file';

/** 一个文件传上来会变成什么。 */
export const uploadKindOf = (file: File): UploadKind => {
    // 视频和图片一样是造型（一张会动的），见 vm/upload 的 parseMediaCostume
    if (isImageFile(file) || isVideoCostumeFile(file)) {
        return 'image';
    }
    if (isSoundFile(file)) {
        return 'sound';
    }
    return /\.sprite[23]$/i.test(file.name) ? 'sprite' : 'file';
};

const assetsOf = (targetId: string, kind: AssetKind): Any[] => {
    const target = targetById(targetId);
    return ((kind === 'costume' ? target?.sprite?.costumes : target?.sprite?.sounds) ?? []) as Any[];
};

/** 加进来的一张造型 / 一个声音：`spec` 是没交给 VM 的那份（重做时再用），`id` 是它现在在 VM 里的 id。 */
interface MadeAsset {
    kind: AssetKind;
    spec: VmAsset;
    id: string;
}

/**
 * 把一份解析好的素材交给 `targetId`，落进 `folder`（空串 = 让 VM 按默认规则放）。返回它的 id。
 *
 * 不走 vm/tree 的 moveItem：那会给每一张各记一步「移动」，而这里整次上传只该有一步。
 */
const addAsset = async (targetId: string, kind: AssetKind, spec: VmAsset, folder: string): Promise<string> => {
    const before = new Set(assetsOf(targetId, kind).map(one => one.id));
    // VM 会把交给它的对象直接当成造型（加 id、皮肤），所以给它一份副本，原样的留着重做用
    const item: Any = {...spec};
    if (folder) {
        // 指明了文件夹：先明说放根下，不然 VM 会先放进默认文件夹（没有还会建一个），白建一个空的
        item.folder = '';
    }
    try {
        if (kind === 'costume') {
            await engine.vm.addCostume(spec.md5, item, targetId);
        } else {
            await engine.vm.addSound(item, targetId);
        }
    } catch (err) {
        // VM 找不到角色时拒绝得没有原因
        throw err instanceof Error ? err : new Error(i18nT('无法添加 {name}', {name: spec.name}));
    }
    const made = assetsOf(targetId, kind).find(one => !before.has(one.id));
    if (!made) {
        throw new Error(i18nT('无法添加 {name}', {name: spec.name}));
    }
    if (folder) {
        ensureFolder(targetId, folder);
        // 先让资源库按「在根下」认下这一条再挪：库拿用法的文件夹当条目的初始文件夹，不该把角色里的文件夹带进库
        const library: Any = (engine.vm.runtime as Any).library;
        if (library && !library.disabled) {
            library.flushNow?.();
        }
        if (kind === 'costume') {
            engine.vm.setCostumeFolder(targetId, made.id, folder);
        } else {
            engine.vm.setSoundFolder(targetId, made.id, folder);
        }
    }
    return String(made.id);
};

const removeAsset = (targetId: string, kind: AssetKind, id: string): void => {
    const target = targetById(targetId);
    const index = assetsOf(targetId, kind).findIndex(one => one.id === id);
    if (!target || index < 0) {
        return;
    }
    if (kind === 'costume') {
        target.deleteCostume(index);
    } else {
        target.deleteSound(index);
    }
};

/** 把一个角色文件加成新角色，放进舞台的 `folder`。返回新角色的 id；没建成是空串。 */
const addSpriteFile = async (file: File, stageId: string, folder: string): Promise<string> => {
    const before = new Set((engine.vm.runtime.targets as Any[]).map(one => one.id));
    await uploadSprite(file);
    // 新角色是刚建出来的编辑目标
    const id: string = engine.vm.editingTarget?.id ?? '';
    if (!id || before.has(id)) {
        return '';
    }
    if (folder && stageId) {
        ensureFolder(stageId, folder);
        engine.vm.setSpriteFolder(id, folder);
    }
    return id;
};

const say = (err: unknown): void => {
    toast.error(err instanceof Error ? err.message : String(err));
};

/**
 * 把系统里的文件传到 `place`。大小检查整批一次；某个文件失败只说它自己，不耽误后面的。
 * 做完展开落点、选中传上来的第一项。
 */
export const uploadInto = async (all: File[], place: UploadPlace, ctx: UploadCtx): Promise<void> => {
    if (all.length === 0) {
        return;
    }
    const files = await checkUploadSizes(all);
    if (files.length === 0) {
        return;
    }
    const stageId = currentStageId();
    // 落点的容器等大小确认框答完可能已经没了（协作里被别人删了）：退到舞台
    const known = Boolean(targetById(place.containerId));
    const containerId = known ? place.containerId : stageId;
    const container = targetById(containerId);
    if (!container) {
        return;
    }
    const folder = known ? normalizePath(place.folder) : '';
    const onStage = Boolean(container.isStage);
    // 模块只放代码，没有造型和声音：图片和音频在它里面照普通文件存
    const codeOnly = isModuleName(String(container.getName?.() ?? ''));

    const kindOf = (file: File): UploadKind => {
        const kind = uploadKindOf(file);
        return codeOnly && (kind === 'image' || kind === 'sound') ? 'file' : kind;
    };
    const media = files.filter(file => kindOf(file) === 'image' || kindOf(file) === 'sound');
    const spriteFiles = files.filter(file => kindOf(file) === 'sprite');
    const rest = files.filter(file => kindOf(file) === 'file');

    // 舞台上放角色的文件夹不收背景 / 声音，放着背景 / 声音的不收角色：退到舞台根，说一句
    let assetFolder = folder;
    if (media.length > 0 && folder) {
        const why = holdProblem(containerId, folder, 'costume');
        if (why) {
            toast.warn(i18nT('{why}，已放到舞台下', {why}));
            assetFolder = '';
        }
    }
    // 角色只在舞台这一层：落点在某个角色里时，新角色放舞台根
    let spriteFolder = onStage ? folder : '';
    if (spriteFiles.length > 0 && spriteFolder) {
        const why = holdProblem(stageId, spriteFolder, 'sprite');
        if (why) {
            toast.warn(i18nT('{why}，已放到舞台下', {why}));
            spriteFolder = '';
        }
    }

    const assets: MadeAsset[] = [];
    const sprites: {file: File; id: string}[] = [];
    let first: RowKey | null = null;

    for (const file of media) {
        const kind: AssetKind = kindOf(file) === 'image' ? 'costume' : 'sound';
        try {
            const specs = kind === 'costume' ? await parseCostumeFiles(file) : [await parseSoundFile(file)];
            for (const spec of specs) {
                const id = await addAsset(containerId, kind, spec, assetFolder);
                assets.push({kind, spec, id});
                first = first ?? keyOf.asset(containerId, kind, id);
            }
        } catch (err) {
            say(err);
        }
    }
    for (const file of spriteFiles) {
        try {
            const id = await addSpriteFile(file, stageId, spriteFolder);
            if (id) {
                sprites.push({file, id});
                first = first ?? keyOf.sprite(id);
            }
        } catch (err) {
            say(err);
        }
    }
    const codePlace = placeIn(containerId, folder);
    const code = rest.length > 0 ?
        await uploadCodeFiles(rest, codePlace, {sizeChecked: true}) : {made: [], replaced: []};
    if (code.made.length > 0) {
        first = first ?? keyOf.code(code.made[0]);
    }

    const total = assets.length + sprites.length + code.made.length;
    if (total === 0) {
        return;
    }

    /* 一步撤销 ------------------------------------------------------------------- */

    let codeSnaps: FileSnapshot[] = [];
    const usesCode = code.made.length > 0 || code.replaced.length > 0;
    push({
        label: i18nT('上传 {name}', {
            name: files.length === 1 ? files[0].name : i18nT('{n} 项', {n: total})
        }),
        canRun: () => !usesCode || canEdit('edit.code'),
        undo: () => {
            for (const one of [...sprites].reverse()) {
                if (one.id && targetById(one.id)) {
                    deleteSprite(one.id);
                }
            }
            for (const one of [...assets].reverse()) {
                removeAsset(containerId, one.kind, one.id);
            }
            // 删之前重新拍快照：撤销之前用户可能改过内容，重做放回来的得是最新的
            codeSnaps = code.made
                .map(id => snapshotFile(id))
                .filter((snap): snap is FileSnapshot => snap !== null);
            for (const snap of codeSnaps) {
                deleteFile(snap.id);
            }
            for (const snap of code.replaced) {
                if (!getFileById(snap.id)) {
                    restoreFile(snap);
                }
            }
            engine.vm.emitTargetsUpdate?.();
            notifyTreeChanged();
        },
        redo: async () => {
            try {
                for (const snap of code.replaced) {
                    if (getFileById(snap.id)) {
                        deleteFile(snap.id);
                    }
                }
                for (const snap of codeSnaps) {
                    restoreFile(snap);
                }
            } catch (err) {
                // 重做是异步的，抛出去没人接：在这里说
                say(err);
            }
            // 造型 / 声音、角色重新加一遍，到手的是新 id
            for (const one of assets) {
                try {
                    one.id = await addAsset(containerId, one.kind, one.spec, assetFolder);
                } catch (err) {
                    say(err);
                }
            }
            for (const one of sprites) {
                try {
                    one.id = await addSpriteFile(one.file, stageId, spriteFolder);
                } catch (err) {
                    say(err);
                }
            }
            notifyTreeChanged();
        }
    });

    /* 展开落点、选中第一项 --------------------------------------------------------- */

    if (assets.length > 0) {
        // 没指明文件夹的由 VM 放进了默认文件夹（或根下）：按它实际在的地方展开
        const head = assetsOf(containerId, assets[0].kind).find(one => one.id === assets[0].id);
        ctx.reveal(containerId, String(head?.folder ?? ''));
    }
    if (sprites.length > 0) {
        ctx.reveal(stageId, spriteFolder);
    }
    if (code.made.length > 0) {
        ctx.reveal(containerId, folder);
    }
    notifyTreeChanged();
    if (first) {
        requestFocus(first);
    }
};
