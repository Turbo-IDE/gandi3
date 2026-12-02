import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {canEdit} from '@/collab/session';
import {type FileKind} from './fileTypes';
import {displayName} from '@/vm/displayName';

export * from './fileTypes';

/**
 * 作品里的那些散装文件。
 *
 * Gandi 的作品除了造型和声音，还能带一批文本文件：运行时读的 JSON、着色器用
 * 的 GLSL、写扩展用的 JavaScript 和 Python。它们挂在 `runtime.gandi.assets`
 * 上，跟着作品一起存。
 *
 * 每个文件有一个位置：`owner`（角色 id，空 = 根目录）加 `folder`（角色下的文件夹，
 * 如 `武器/近战`）。根目录和 Gandi 2.0 一样，直接放在作品下；旧版扩展按文件名读
 * 的就是根目录里的文件（见 scratch-vm 的 `util/gandi.js`）。
 *
 * 这一层只做一件事：把 VM 那套命令式的接口（抛异常、发事件、直接改数组）包成
 * React 能订阅的样子。所有对文件的改动都走这里，界面永远不直接碰 VM。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface FilePlace {
    /** 角色 id；空字符串 = 根目录。 */
    owner: string;
    /** 角色下的文件夹路径；根目录没有文件夹。 */
    folder: string;
}

export const ROOT_PLACE: FilePlace = {owner: '', folder: ''};

export interface GandiFile extends FilePlace {
    id: string;
    /** 不带扩展名。 */
    name: string;
    /** 带扩展名。 */
    fileName: string;
    /** 角色名/文件夹/文件名；根目录的就是 fileName。给旧版扩展读文件、编辑器顶栏显示用。 */
    path: string;
    kind: FileKind;
    dataFormat: string;
    /** 字节数，列表上显示用。 */
    size: number;
}

/** 每种文件的默认后缀和数量上限。 */
export const FILE_KINDS: {
    kind: FileKind;
    ext: string;
    /** 一个作品里最多几个，不限就是 Infinity。 */
    limit: number;
}[] = [
    {kind: 'JavaScript', ext: 'js', limit: Infinity},
    {kind: 'Python', ext: 'py', limit: Infinity},
    {kind: 'Json', ext: 'json', limit: Infinity},
    {kind: 'GLSL', ext: 'glsl', limit: Infinity},
    /*
     * 扩展只能有一个，而且只能在根目录。
     *
     * 这条限制来自 2.0（file-list 里的 MultipleExtensionFileError）：作品加载
     * 时按名字认扩展文件，两个就不知道该跑哪个；按名字找也只会在根目录里找。
     */
    {kind: 'Extension', ext: 'js', limit: 1},
    /* 其余后缀。`ext` 在这里只是占位，每个文件真正的后缀在它自己的 dataFormat 上。 */
    {kind: 'File', ext: 'txt', limit: Infinity}
];

export const kindOf = (kind: FileKind): typeof FILE_KINDS[number] =>
    FILE_KINDS.find(k => k.kind === kind) ?? FILE_KINDS[0];

/*
 * 文件名里不能有这些。
 *
 * 都是路径分隔符和 Windows 保留字符：这些文件将来会被写进 .sb3 的目录结构里，
 * 名字里带斜杠的会在解包时跑到别处去。
 */
const INVALID = /[\\/:*?"<>|]/;

export const samePlace = (a: FilePlace, b: FilePlace): boolean =>
    a.owner === b.owner && a.folder === b.folder;

/**
 * 名字合不合规矩。重名只在同一个位置里算：别的角色、别的文件夹里的同名文件互不相干。
 */
export const checkName = (
    name: string, ext: string, files: GandiFile[], place: FilePlace, exceptId?: string
): string | null => {
    const trimmed = name.trim();
    if (!trimmed) {
        return t('名称不能为空');
    }
    const bad = trimmed.match(INVALID);
    if (bad) {
        return t('名称中不能包含 {p}', {p: bad[0]});
    }
    if (files.some(f => f.name === trimmed && f.dataFormat === ext && f.id !== exceptId &&
        samePlace(f, place))) {
        return t('已存在同名文件');
    }
    return null;
};

/*
 * 读的是 VM 里的一个数组，React 没法直接订阅。
 *
 * 所以订阅的是「有东西变了」这件事：VM 每次改动都发 GANDI_ASSET_UPDATE，收到
 * 就把版本号加一，快照跟着重算。
 */
let version = 0;
let snapshot: GandiFile[] = [];
const listeners = new Set<() => void>();

const sameFile = (a: GandiFile, b: GandiFile): boolean =>
    a.id === b.id && a.name === b.name && a.fileName === b.fileName && a.path === b.path &&
    a.owner === b.owner && a.folder === b.folder && a.kind === b.kind &&
    a.dataFormat === b.dataFormat && a.size === b.size;

const rebuild = (): void => {
    const raw = (engine.vm.runtime?.gandi?.assets ?? []) as Any[];
    const gandi = engine.vm.runtime?.gandi;
    const next: GandiFile[] = raw.map(file => {
        const dataFormat = String(file.dataFormat ?? '');
        const at = gandi?.placeOf ? gandi.placeOf(file) : ROOT_PLACE;
        return {
            id: String(file.id),
            name: String(file.name ?? ''),
            fileName: `${file.name}.${dataFormat}`,
            path: gandi?.pathOf ? gandi.pathOf(file) : `${file.name}.${dataFormat}`,
            owner: at.owner,
            folder: at.folder,
            kind: (file.assetType?.name ?? guessKind(file.name, dataFormat)) as FileKind,
            dataFormat,
            size: file.asset?.data?.length ?? 0
        };
    });
    /*
     * 一模一样就不换、不通知。
     *
     * 这里听着 targetsUpdate，而作品跑起来时只要有角色在动它就每帧来一次；每次都换一份新数组，
     * 订阅它的 App、文件窗口、角色栏就每帧整棵重画 —— 实测小镇演示从 60 帧掉到 30 帧，
     * 时间全花在 React 上。
     */
    if (next.length === snapshot.length && next.every((file, i) => sameFile(file, snapshot[i]))) {
        return;
    }
    snapshot = next;
    version += 1;
    for (const listener of listeners) {
        listener();
    }
};

/**
 * 从名字和扩展名猜类型。
 *
 * 从作品里读回来的文件不一定带着 assetType（序列化时只存了 dataFormat），而
 * `.js` 既可能是普通脚本也可能是扩展 —— 靠名字分，跟 VM 的加载器一样。
 */
const guessKind = (name: string, dataFormat: string): FileKind => {
    if (dataFormat === 'py') {
        return 'Python';
    }
    if (dataFormat === 'json') {
        return 'Json';
    }
    if (dataFormat === 'glsl') {
        return 'GLSL';
    }
    if (dataFormat === 'js') {
        return String(name).toLowerCase() === 'extension' ? 'Extension' : 'JavaScript';
    }
    return 'File';
};

let wired = false;
const wire = (): void => {
    if (wired) {
        return;
    }
    wired = true;
    engine.vm.runtime?.on?.('GANDI_ASSET_UPDATE', rebuild);
    // 别人（协作里）新建 / 改名 / 删除的文件走的是另一个事件：不订它的话，文件在 VM 里已经有了，
    // 列表和编辑器却不知道，要等下一次别的事把快照带着重建。
    engine.vm.runtime?.on?.('GANDI_ASSET_UPDATE_FROM_SERVER', rebuild);
    // 打开另一个作品时整份换掉，那不走单个文件的增删事件。
    engine.vm.on?.('PROJECT_LOADED', rebuild);
    // 角色被删时它名下的文件挪回根目录，角色改名时路径跟着变。
    engine.vm.on?.('targetsUpdate', rebuild);
    rebuild();
};

export const useGandiFiles = (): GandiFile[] => {
    wire();
    return useSyncExternalStore(
        listener => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        () => {
            void version;
            return snapshot;
        }
    );
};

/** 不是 hook 的读法，给事件处理里用；拿到的是最近一次重建的快照。 */
export const currentFiles = (): GandiFile[] => {
    wire();
    return snapshot;
};

export const getFileById = (id: string): GandiFile | null =>
    currentFiles().find(f => f.id === id) ?? null;

/**
 * 一个文件现在的内容。
 *
 * `getGandiAssetContent` 这个名字骗人：它返回的是 asset 对象，不是内容。直接
 * 往字符串上一转就是「[object Object]」—— 编辑器里真的显示过这六个字。文本要
 * 自己 decodeText 出来。
 *
 * 按 id 读，不按文件名：文件名只在根目录里是唯一的。
 */
export const readFileById = (id: string): string => {
    try {
        const asset = engine.vm.getGandiAssetById(id)?.asset as Any;
        if (!asset) {
            return '';
        }
        return typeof asset === 'string' ? asset : String(asset.decodeText?.() ?? '');
    } catch {
        return '';
    }
};

/** 写回 VM。VM 的 `updateGandiAssetData` 按路径找文件，所以先换成路径。 */
export const writeFileById = (id: string, text: string): void => {
    const file = getFileById(id);
    if (!file) {
        throw new Error(t('文件已不存在'));
    }
    engine.vm.updateGandiAssetData(file.path, text);
};

/** Encoded media must stay bytes; converting through text corrupts binary files. */
export const writeFileBytesById = (id: string, bytes: Uint8Array): void => {
    if (!canEdit('edit.code')) throw new Error(t('没有编辑代码文件的权限'));
    if (!getFileById(id)) {
        throw new Error(t('文件已不存在'));
    }
    engine.vm.updateGandiAssetBytesById(id, bytes);
};

/**
 * 新建一个文件。ext 缺省取这个类型自带的后缀；通用文件（File）的后缀是用户起的，必须给。
 * ody 是文本，或者上传来的原样字节。
 */
export const createFile = (
    name: string, kind: FileKind, body: string | Uint8Array = '', place: FilePlace = ROOT_PLACE, ext?: string
): GandiFile => {
    // This is the local editing entry point, not remote hydration/project loading.
    // Recheck here after Save As dialogs: permissions may change while they are open.
    if (!canEdit('edit.code')) throw new Error(t('没有编辑代码文件的权限'));
    const assetType = engine.storage.AssetType[kind];
    if (!assetType) {
        throw new Error(t('未知的资源类型：{kind}', {kind}));
    }
    const format = ext ?? kindOf(kind).ext;
    const made = engine.vm.createGandiAssetFile(name.trim(), assetType, body, place, format) as Any;
    // createGandiAssetFile 同步发 GANDI_ASSET_UPDATE，快照已经重建过了。
    const file = getFileById(String(made?.id));
    if (!file) {
        throw new Error(t('新建失败'));
    }
    return file;
};

export const deleteFile = (id: string): void => {
    engine.vm.deleteGandiAssetById(id);
};

/**
 * 改名。
 *
 * 走 VM 的 `renameGandiAssetById`，**id 不变**。以前是「照原样新建一个再删掉
 * 旧的」，那样 id 会换 —— 资源面板里的文件投影按 id 认条目，改一次名就丢一次
 * 选中。重名时 VM 会 throw，message 直接给用户看。
 */
export const renameFile = (file: GandiFile, name: string, dataFormat?: string): void => {
    // 给了 dataFormat 就连后缀一起改：字节不动，VM 按新名字 + 新后缀重新推导文件类型。
    engine.vm.renameGandiAssetById(file.id, name.trim(), dataFormat ? {dataFormat} : undefined);
};

/** 文件的字节是不是合法 UTF-8：二进制文件改成文本后缀之前要问这一句，不然编辑器里是一屏乱码。 */
export const isUtf8Content = (id: string): boolean => {
    try {
        const data = (engine.vm.getGandiAssetById(id)?.asset as Any)?.data;
        if (!data) {
            return true;
        }
        new TextDecoder('utf-8', {fatal: true}).decode(data);
        return true;
    } catch {
        return false;
    }
};

/** 挪到别的位置（别的角色、文件夹，或根目录）。id 和内容不变。 */
export const moveFile = (id: string, place: FilePlace): void => {
    engine.vm.moveGandiAssetById(id, place);
};

/** 同一个位置里第一个没被占用的名字：`base`、`base 2`、`base 3`……（带空格，和设计稿一致） */
export const freeName = (
    base: string, ext: string, files: GandiFile[], place: FilePlace, joiner = ' '
): string => {
    const taken = (name: string): boolean =>
        files.some(f => f.name === name && f.dataFormat === ext && samePlace(f, place));
    for (let i = 1; i < 999; i++) {
        const name = i === 1 ? base : `${base}${joiner}${i}`;
        if (!taken(name)) {
            return name;
        }
    }
    return base;
};

/** 一个人读得懂的位置，用在提示里。 */
export const placeLabel = (place: FilePlace): string => {
    // 根目录的文件在界面里就画在舞台下，所以说「舞台」；文档和扩展路径里仍叫根目录。
    if (!place.owner) {
        return t('舞台');
    }
    const target = engine.vm.runtime?.scenes?.getTargetInAnyScene?.(place.owner)
        ?? engine.vm.runtime?.getTargetById?.(place.owner);
    const who = target ? (target.isStage ? t('舞台') : displayName(target.getName(), true)) : '';
    return place.folder ? `${who}/${place.folder}` : who;
};

/*
 * 「在文件编辑器里打开这个文件」的请求。
 *
 * 资源面板点一个文件投影时，文件面板可能还没挂出来（`dock.open('files')` 刚刚
 * 把它打开），所以不能只发事件：请求先记下来，面板挂载时读走；已经挂着的面板
 * 则通过订阅即时切过去。
 */
let pendingOpen: string | null = null;
const openListeners = new Set<(id: string) => void>();

/** 请文件面板选中某个文件（`GandiFile.id`）。 */
export const requestOpenFile = (id: string): void => {
    pendingOpen = id;
    for (const listener of openListeners) {
        listener(id);
    }
};

/** 面板挂载时读走还没被消费的请求，读即清。 */
export const takeOpenFileRequest = (): string | null => {
    const id = pendingOpen;
    pendingOpen = null;
    return id;
};

export const onOpenFileRequest = (fn: (id: string) => void): (() => void) => {
    openListeners.add(fn);
    return () => {
        openListeners.delete(fn);
    };
};

/*
 * 代码文件在文件编辑器里“当前打开的是哪个”。
 *
 * 以前是 FilesPanel 自己的 state；现在选中的动作发生在角色列表的树里，面板只管显示，
 * 所以放在模块里让两边共享，也让协作能把它报给别人。
 */
let openId: string | null = null;
const openChange = new Set<() => void>();

export const getOpenFileId = (): string | null => openId;

export const setOpenFileId = (id: string | null): void => {
    if (openId === id) {
        return;
    }
    openId = id;
    for (const fn of openChange) {
        fn();
    }
};

export const onOpenFileChanged = (fn: () => void): (() => void) => {
    openChange.add(fn);
    return () => {
        openChange.delete(fn);
    };
};

export const useOpenFileId = (): string | null => useSyncExternalStore(
    onOpenFileChanged, () => openId
);

/*
 * 角色栏的复制副本 / 删除撤销要用的三个口子。
 */

/** 删之前记下一个文件的样子（含原样字节），撤销删除时原封不动放回去。 */
export interface FileSnapshot {
    id: string;
    name: string;
    dataFormat: string;
    owner: string;
    folder: string;
    bytes: string | Uint8Array;
}

/** 一个文件此刻的字节：二进制文件原样复制，读不到字节时退回文本。 */
const bytesOf = (id: string): string | Uint8Array => {
    const asset = engine.vm.getGandiAssetById(id)?.asset as Any;
    return asset?.data instanceof Uint8Array ? new Uint8Array(asset.data) : readFileById(id);
};

export const snapshotFile = (id: string): FileSnapshot | null => {
    const file = getFileById(id);
    if (!file) {
        return null;
    }
    return {
        id: file.id,
        name: file.name,
        dataFormat: file.dataFormat,
        owner: file.owner,
        folder: file.folder,
        bytes: bytesOf(id)
    };
};

/** 把删掉的文件按原 id 放回来（见 VM 的 `restoreGandiAsset`）。 */
export const restoreFile = (snapshot: FileSnapshot): GandiFile => {
    engine.vm.restoreGandiAsset({
        id: snapshot.id,
        name: snapshot.name,
        dataFormat: snapshot.dataFormat,
        owner: snapshot.owner,
        folder: snapshot.folder,
        bytes: snapshot.bytes
    });
    const file = getFileById(snapshot.id);
    if (!file) {
        throw new Error(t('新建失败'));
    }
    return file;
};

/**
 * 复制一个文件到 `place`（缺省就在它自己的位置）：新文件、新 id，重名时 `name 2`。
 * 扩展文件一个作品只能有一个，不能复制。
 */
export const duplicateFile = (file: GandiFile, place?: FilePlace): GandiFile => {
    if (file.kind === 'Extension') {
        throw new Error(t('扩展文件不能复制'));
    }
    const to = place ?? {owner: file.owner, folder: file.folder};
    const name = freeName(file.name, file.dataFormat, currentFiles(), to);
    return createFile(name, file.kind, bytesOf(file.id), to, file.dataFormat);
};

/**
 * 一个文件此刻的原始字节（图片、音频、视频的预览，下载用）。没有这个文件或读不到给 null。
 * 返回的就是 VM 里那一份，不要改它。
 */
export const readFileBytes = (id: string): Uint8Array | null => {
    try {
        const asset = engine.vm.getGandiAssetById(id)?.asset as Any;
        if (!asset) {
            return null;
        }
        if (asset.data instanceof Uint8Array) {
            return asset.data;
        }
        if (ArrayBuffer.isView(asset.data)) {
            return new Uint8Array(asset.data.buffer, asset.data.byteOffset, asset.data.byteLength);
        }
        if (typeof asset === 'string') {
            return new TextEncoder().encode(asset);
        }
        return null;
    } catch {
        return null;
    }
};
