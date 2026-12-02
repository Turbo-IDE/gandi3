import {useCallback, useEffect, useRef, useState} from 'react';
import {openFileByClick, openPinnedFile} from '@/files/followView';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {
    checkName, createFile, currentFiles, deleteFile, getFileById,
    isTextExtension, kindForExt, kindOf, moveFile, NO_EXTENSION,
    placeLabel, renameFile, ROOT_PLACE, samePlace, snapshotFile, splitFileName,
    validExtension, type FileKind, type FilePlace, type FileSnapshot, type GandiFile
} from '@/files/gandiFiles';
import {askChoice} from '@/ui/askChoice';
import {checkUploadSizes} from '@/files/uploadCheck';
import {onStageOpenChanged, isStageOpen, revealPlaceRow, setStageOpen} from './treeOpen';
import {currentStageId, placeToContainer} from './treePlace';
import {canEdit} from '@/collab/session';

// 舞台的展开状态和现在这棵树的舞台 id 搬到了 treeOpen / treePlace，别处还从这里取
export {currentStageId, isStageOpen, setStageOpen};

/**
 * 角色列表里代码文件（JSON / GLSL / Python / JS / 扩展 / 其它后缀）的新建、上传、改名、删除、移动。
 *
 * 位置：根目录 `{owner: '', folder: ''}`（界面里叫「舞台」，画在舞台下最外一层）、
 * 角色 `{owner: id, folder: ''}`、角色下的文件夹
 * `{owner: id, folder: '武器/近战'}`。文件夹里造型、声音、积木页、文件混放，哪个文件夹都能放文件。
 *
 * 状态（正在行里填名字的新文件、正在改名的文件）放在这里，树只管画。
 */

/*
 * 舞台下最外一层的文件有两个来源：根目录的（owner 空串）和舞台名下的（owner 是舞台 id），
 * 界面上画在同一层，所以重名要合起来查。数据不合并：旧扩展按 '舞台/ai.py' 读的路径不能变。
 */
const levelPlaces = (place: FilePlace): FilePlace[] => {
    if (place.folder) {
        return [place];
    }
    const stageId = currentStageId();
    if (!stageId) {
        return [place];
    }
    if (!place.owner) {
        return [place, {owner: stageId, folder: ''}];
    }
    return place.owner === stageId ? [place, ROOT_PLACE] : [place];
};

/** 和 `checkName` 一样，只是舞台下最外一层把根目录和舞台名下两个来源一起查。 */
export const checkNameAtLevel = (
    name: string, ext: string, files: GandiFile[], place: FilePlace, exceptId?: string
): string | null => {
    for (const where of levelPlaces(place)) {
        const bad = checkName(name, ext, files, where, exceptId);
        if (bad) {
            return bad;
        }
    }
    return null;
};

/** 同一层里第一个没被占用的名字（`base`、`base 2`……），两个来源一起算。 */
export const freeNameAtLevel = (
    base: string, ext: string, files: GandiFile[], place: FilePlace, exceptId?: string
): string => {
    const places = levelPlaces(place);
    const taken = (name: string): boolean => files.some(f =>
        f.id !== exceptId && f.name === name && f.dataFormat === ext && places.some(p => samePlace(f, p)));
    for (let i = 1; i < 999; i++) {
        const name = i === 1 ? base : `${base} ${i}`;
        if (!taken(name)) {
            return name;
        }
    }
    return base;
};

/**
 * 复制出来的新文件在同一层里撞了名（`duplicateFile` 只在自己的位置里避让）就改成空闲的名字。
 * 返回最终的文件，改不成时原样返回。
 */
export const settleCopyName = (file: GandiFile): GandiFile => {
    const files = currentFiles();
    const clash = checkNameAtLevel(file.name, file.dataFormat, files, {owner: file.owner, folder: file.folder}, file.id);
    if (!clash) {
        return file;
    }
    try {
        renameFile(file, freeNameAtLevel(file.name, file.dataFormat, files, {owner: file.owner, folder: file.folder}, file.id));
    } catch {
        // 改不成就留着 `name 2` 这样的原名：两行同名比丢文件好。
    }
    return getFileById(file.id) ?? file;
};

/** 一次上传代码文件的结果：新建了哪些、替换掉了哪些（快照，撤销时放回来）。 */
export interface CodeUploadResult {
    made: string[];
    replaced: FileSnapshot[];
}

/**
 * 把系统里的文件存成代码文件，放进 `place`。
 *
 * 一个一个来：重名要问一句，同时弹几个框没法答。某个失败只说它自己，不耽误后面的。
 * 不依赖面板状态，角色栏的 hook 和统一上传入口（uploadInto）共用。
 * @param opts.sizeChecked 调用方已经查过大小，不再问第二遍
 * @param opts.open 建好之后在预览里打开（缺省打开）
 */
export const uploadCodeFiles = async (
    picked: File[], place: FilePlace, opts: {sizeChecked?: boolean; open?: boolean} = {}
): Promise<CodeUploadResult> => {
    const result: CodeUploadResult = {made: [], replaced: []};
    if (!canEdit('edit.code')) {
        toast.warn(t('你没有编辑代码文件的权限'));
        return result;
    }
    const reveal = (): void => {
        const at = placeToContainer(place);
        revealPlaceRow(at.containerId, at.folder);
    };
    // 大小检查在最前面、整批一次。
    const list = opts.sizeChecked ? picked : await checkUploadSizes(picked);
    for (const f of list) {
        // 最后一个点后面是后缀；没有点（Makefile、LICENSE）当 .txt 存，名字保持原样。
        const split = splitFileName(f.name);
        const hasExt = split.ext !== '';
        const stem = split.name;
        const ext = hasExt ? split.ext : NO_EXTENSION;
        if (!stem || /[\\/:*?"<>|]/.test(stem)) {
            toast.error(t('文件名无效：{name}', {name: f.name}));
            continue;
        }
        if (!validExtension(ext)) {
            toast.error(t('后缀只能是 1 到 8 个字母或数字：{name}', {name: f.name}));
            continue;
        }
        const asText = !hasExt || isTextExtension(ext);
        const kind = hasExt ? kindForExt(ext) : 'File';
        // 文本后缀的文件必须是合法 UTF-8，不然进编辑器会乱码；二进制原样存字节，不解码。
        let body: string | Uint8Array;
        try {
            const buffer = await f.arrayBuffer();
            body = asText ? new TextDecoder('utf-8', {fatal: true}).decode(buffer) : new Uint8Array(buffer);
        } catch {
            toast.error(t('{name} 不是 UTF-8 文本', {name: f.name}));
            continue;
        }
        // `extension.js` 是扩展专用的名字，只能在根目录，而且一个作品只有一个。
        if (ext === 'js' && stem.toLowerCase() === 'extension') {
            toast.error(t('extension.js 为扩展保留的文件名，请重命名后再上传'));
            continue;
        }
        const now = currentFiles();
        let name = stem;
        const clash = now.find(x => x.name === stem && x.dataFormat === ext &&
            levelPlaces(place).some(p => samePlace(x, p)));
        if (clash) {
            const answer = await askChoice(
                t('「{p}」中已存在 {file}', {p: placeLabel(place), file: clash.fileName}),
                t('替换现有文件，或两者都保留（新文件将命名为 {n}）。', {n: `${freeNameAtLevel(stem, ext, now, place)}.${ext}`}),
                [
                    {key: 'replace', label: t('替换'), primary: true},
                    {key: 'both', label: t('全部保留')},
                    {key: 'skip', label: t('跳过')}
                ],
                'skip'
            );
            if (answer === 'skip') {
                continue;
            }
            if (answer === 'replace') {
                const snap = snapshotFile(clash.id);
                try {
                    deleteFile(clash.id);
                } catch (err) {
                    toast.error((err as Error).message);
                    continue;
                }
                // 这一批里刚传上来的又被后一个同名文件换掉：它不算「原来就有的」，不用放回来
                const mine = result.made.indexOf(clash.id);
                if (mine !== -1) {
                    result.made.splice(mine, 1);
                } else if (snap) {
                    result.replaced.push(snap);
                }
            } else {
                name = freeNameAtLevel(stem, ext, now, place);
            }
        }
        try {
            const made = createFile(name, kind, body, place, ext);
            result.made.push(made.id);
            reveal();
            if (opts.open !== false) {
                openFileByClick(made.id);
            }
        } catch (err) {
            toast.error(`${f.name}：${(err as Error).message}`);
        }
    }
    return result;
};

export interface AddingState {
    place: FilePlace;
    draft: string;
    problem: string | null;
}

export const useCodeFiles = (files: GandiFile[]): {
    adding: AddingState | null;
    renaming: string | null;
    renameProblem: string | null;
    stageExpanded: boolean;
    startAdd: (place: FilePlace) => void;
    setDraft: (draft: string) => void;
    commitAdd: () => void;
    cancelAdd: () => void;
    startRename: (id: string) => void;
    commitRename: (file: GandiFile, name: string) => void;
    cancelRename: () => void;
    remove: (file: GandiFile) => void;
    open: (file: GandiFile) => void;
    openPinned: (file: GandiFile) => void;
    move: (id: string, place: FilePlace) => void;
    upload: (picked: File[], place: FilePlace, sizeChecked?: boolean) => void;
    pick: (place: FilePlace) => void;
    fileInput: React.RefObject<HTMLInputElement>;
    pickPlace: () => FilePlace;
    toggleStage: () => void;
} => {
    const [adding, setAdding] = useState<AddingState | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [renameProblem, setRenameProblem] = useState<string | null>(null);
    const [, tick] = useState(0);
    const fileInput = useRef<HTMLInputElement>(null);
    const pickFor = useRef<FilePlace>(ROOT_PLACE);

    useEffect(() => onStageOpenChanged(() => tick(n => n + 1)), []);

    /** 单击：音频进入声音预览；其他文件在工作区预览，下一次单击替换。 */
    const open = useCallback((file: GandiFile): void => {
        openFileByClick(file.id);
    }, []);

    /** 双击：在工作区那一组里以钉住的标签新开，已开则激活。 */
    const openPinned = useCallback((file: GandiFile): void => {
        openPinnedFile(file.id);
    }, []);

    /** 把一个位置展开让里面的东西露出来（根目录的文件就在舞台下，所以展开舞台）。 */
    const reveal = useCallback((place: FilePlace): void => {
        const at = placeToContainer(place);
        revealPlaceRow(at.containerId, at.folder);
    }, []);

    /** 在树里插一行空的输入框，名字带后缀地填，类型由后缀决定（见 commitAdd）。 */
    const startAdd = (place: FilePlace): void => {
        if (!canEdit('edit.code')) {
            return;
        }
        reveal(place);
        setAdding({place, draft: '', problem: null});
    };

    const commitAdd = (): void => {
        if (!adding) {
            return;
        }
        const typed = adding.draft.trim();
        // 什么都没填就走开：和资源管理器一样当作取消，不报「名字不能是空的」。
        if (!typed) {
            setAdding(null);
            return;
        }
        /*
         * 名字里带点，点后面就是后缀（main.cpp、index.html），文件按这个后缀存；没有点
         * （Makefile、LICENSE）存成 .txt，和上传一致。
         */
        const split = splitFileName(typed);
        const hasExt = split.ext !== '';
        const name = split.name;
        const ext = hasExt ? split.ext : NO_EXTENSION;
        let kind: FileKind = hasExt ? kindForExt(ext) : 'File';
        if (hasExt && !validExtension(ext)) {
            setAdding({...adding, problem: t('后缀只能是 1 到 8 个字母或数字')});
            return;
        }
        // `extension.js` 是扩展文件：只能在根目录，一个作品最多一个。
        if (kind === 'JavaScript' && name.toLowerCase() === 'extension') {
            if (adding.place.owner) {
                setAdding({...adding, problem: t('扩展文件只能放在根目录')});
                return;
            }
            if (files.filter(f => f.kind === 'Extension').length >= kindOf('Extension').limit) {
                setAdding({...adding, problem: t('已存在扩展文件')});
                return;
            }
            kind = 'Extension';
        }
        const bad = checkNameAtLevel(name, ext, files, adding.place);
        if (bad) {
            setAdding({...adding, problem: bad});
            return;
        }
        try {
            const made = createFile(name, kind, '', adding.place, ext);
            setAdding(null);
            reveal(adding.place);
            // 新建之后立刻在右边打开 —— 建完总是要往里写东西的。
            open(made);
        } catch (err) {
            setAdding({...adding, problem: (err as Error).message});
        }
    };

    const commitRename = (file: GandiFile, raw: string): void => {
        const name = raw.trim();
        if (name === file.name) {
            setRenaming(null);
            setRenameProblem(null);
            return;
        }
        const bad = checkNameAtLevel(name, file.dataFormat, files, {owner: file.owner, folder: file.folder}, file.id);
        if (bad) {
            setRenameProblem(bad);
            return;
        }
        try {
            renameFile(file, name);
        } catch (err) {
            // VM 那边还有一道重名检查（大小写、别的类型同名之类），照它说的显示。
            setRenameProblem((err as Error).message);
            return;
        }
        setRenaming(null);
        setRenameProblem(null);
    };

    const remove = (file: GandiFile): void => {
        // eslint-disable-next-line no-alert
        if (!window.confirm(t('删除 {fileName}？', {fileName: file.fileName}))) {
            return;
        }
        deleteFile(file.id);
    };

    const move = (id: string, place: FilePlace): void => {
        const file = getFileById(id);
        if (!file || samePlace(file, place)) {
            return;
        }
        if (file.kind === 'Extension' && place.owner) {
            toast.warn(t('扩展文件只能放在根目录'));
            return;
        }
        const bad = checkNameAtLevel(file.name, file.dataFormat, files, place, file.id);
        if (bad) {
            toast.warn(bad);
            return;
        }
        try {
            moveFile(id, place);
            reveal(place);
        } catch (err) {
            toast.warn((err as Error).message);
        }
    };

    /* 上传 ---------------------------------------------------------------- */

    /** 存成代码文件（规则见 {@link uploadCodeFiles}）；调用方已经查过大小的传 sizeChecked。 */
    const upload = (picked: File[], place: FilePlace, sizeChecked = false): void => {
        void uploadCodeFiles(picked, place, {sizeChecked});
    };

    /** 弹出系统的选文件框；选完的文件由面板交给统一上传入口，落在 `place`（见 {@link pickPlace}）。 */
    const pick = (place: FilePlace): void => {
        pickFor.current = place;
        fileInput.current?.click();
    };

    /** 选文件框是为哪个位置开的。 */
    const pickPlace = (): FilePlace => pickFor.current;

    return {
        adding,
        renaming,
        renameProblem,
        stageExpanded: isStageOpen(),
        startAdd,
        setDraft: draft => setAdding(a => (a ? {...a, draft, problem: null} : a)),
        commitAdd,
        cancelAdd: () => setAdding(null),
        startRename: id => {
            setRenameProblem(null);
            setRenaming(id);
        },
        commitRename,
        cancelRename: () => {
            setRenaming(null);
            setRenameProblem(null);
        },
        remove,
        open,
        openPinned,
        move,
        upload,
        pick,
        fileInput,
        pickPlace,
        toggleStage: () => setStageOpen(!isStageOpen())
    };
};
