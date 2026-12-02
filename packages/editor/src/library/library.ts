import {deleteParticleEntry, openParticleEntry, renameParticleEntry} from './particleEntries';
import {engine} from '@/vm/engine';
import {canEdit as canEditCollab} from '@/collab/session';
import {toast} from '@/ui/toast';
import type {DockApi} from '@/dock/DockContext';
import {requestOpenSound, setCurrentAsset} from '@/files/currentAsset';
import {openFileByClick} from '@/files/followView';
import {getScenesSnapshot} from '@/scenes/useScenes';
import {switchScene} from '@/scenes/scenes';
import {parseCostumeFile, parseSoundFile} from '@/vm/upload';
import {paletteSourceWorkspace} from '@/blocks/dynamicCategories';
import {blankSprite, isModuleName, moduleName, type SpriteCostumeSpec} from '@/vm/sprites';
import type {LibraryItem} from '@/libraries';
import {
    getLibrarySnapshot, libraryOf, normaliseUsage, refreshLibrary, usagesOf,
    type EntryView, type Usage, type UsageKind
} from './useLibrary';
import {folderBase, folderDepth, folderParent, joinFolder} from './folders';
// canMoveFolder 是「能不能放进去」的唯一一份规则，落点高亮和这里落地前的守门共用它。
import {canMoveFolder} from './LibraryGrid';
import {insertSnippet, insertSnippetIntoTarget, renameSnippet} from './snippets';
import {
    getLibrarySession, presetShare, replaceExpandedPrefix, setExpanded, setFolder,
    setReplacing, setSelectedId
} from './session';
import {t as i18nT} from '@/i18n';
import {displayName} from '@/vm/displayName';

/**
 * 资源库的全部动作：面板、造型条、声音条、角色列表、舞台都从这里叫 VM。
 *
 * 薄薄一层，但两件事只在这里做：(1) 出错一律 `toast.error(err.message)`，VM 的错误
 * 原文直出（「还有 N 处在用」「文件夹不是空的」「不支持的格式」…），调用方不必各自
 * 接；(2) 每个 VM 方法都带守卫 —— 库在另一位实现者手里，方法还没到位时要退化成
 * 一句提示而不是 TypeError。
 *
 * 休眠角色一律通过 VM 的库方法（它内部走 `getTargetInAnyScene`），这里不碰
 * `vm.addCostume / deleteCostume / share*`（只认活动场景 / editingTarget）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const messageOf = (err: unknown): string =>
    (err instanceof Error ? err.message : String(err));

/** 只读投影（Gandi 文件、代码片段）：没有库条目可搬，文件夹动作一律跳过。 */
const isProjectionType = (type: EntryView['type']): boolean =>
    type === 'file' || type === 'script' || type === 'particle';

const fail = (err: unknown): void => {
    toast.error(messageOf(err));
};

/** 库，或者抛一句人话。 */
const need = (): Any => {
    const lib = libraryOf();
    if (!lib) {
        throw new Error(i18nT('资源库尚未就绪'));
    }
    return lib;
};

const method = (lib: Any, name: string): ((...args: Any[]) => Any) => {
    const fn = lib?.[name];
    if (typeof fn !== 'function') {
        throw new Error(i18nT('当前引擎版本尚不支持 {name}', {name}));
    }
    return fn.bind(lib);
};

const targetInAnyScene = (targetId: string): Any | null => {
    try {
        const runtime = engine.vm.runtime;
        return runtime.scenes?.getTargetInAnyScene?.(targetId) ??
            runtime.getTargetById?.(targetId) ?? null;
    } catch {
        return null;
    }
};

/* ---- dock：动作层不在 React 里，面板挂载时把 dock 借过来 ------------------------ */

let dock: DockApi | null = null;

/**
 * `useDock` 只在组件里能用，而「在画板中打开」「定位到用法」要开面板。面板挂载时
 * 把 dock 交给这里；没挂载（别的面板直接调）时只切编辑目标、不开窗，也不报错。
 */
export const bindDock = (api: DockApi | null): void => {
    dock = api;
};

/* ---- 小工具 ---------------------------------------------------------------- */

export const currentTargetId = (): string | null => {
    try {
        return engine.vm.editingTarget?.id ?? null;
    } catch {
        return null;
    }
};

/** 用法名的显示名（去掉导入的老前缀 `A//`），给列表显示；共用函数见 vm/displayName。 */
export const usageBaseName = (name: string): string => displayName(name).trim() || name;

/** 某个角色第 index 个造型 / 声音指着哪个条目；没有就 null。 */
export const libraryIdOfUsage = (targetId: string, kind: UsageKind, index: number): string | null => {
    const target = targetInAnyScene(targetId);
    const list = kind === 'costume' ? target?.sprite?.costumes : target?.sprite?.sounds;
    const item = list?.[index];
    return typeof item?.libraryId === 'string' ? item.libraryId : null;
};

/**
 * 一个造型 / 声音此刻在角色里的下标；找不到 -1。
 *
 * `useIn` 回来的 index 是它加进去那一刻的位置，中间只要有别的动作插进来就不作数了 ——
 * 而按下标的写操作（`moveAsset` 那种改名）改错的是别人的造型。落地前一律拿 itemId
 * 重解一次。
 */
export const indexOfItem = (targetId: string, kind: UsageKind, itemId: string): number => {
    if (!itemId) {
        return -1;
    }
    const target = targetInAnyScene(targetId);
    const at: number = kind === 'costume' ?
        (target?.getCostumeIndexById?.(itemId) ?? -1) :
        (target?.getSoundIndexById?.(itemId) ?? -1);
    return typeof at === 'number' && at >= 0 ? at : -1;
};

export interface TargetChoice {
    id: string;
    label: string;
}

/**
 * 「用到角色…」菜单里列哪些角色：活动场景的舞台和角色在前，别的场景的带场景名。
 * 模块（`#modules/`）没有造型也没有声音，不列。
 */
export const targetChoices = (): TargetChoice[] => {
    const out: TargetChoice[] = [];
    let live: Any[] = [];
    try {
        live = (engine.vm.runtime?.targets ?? []).filter((t: Any) => t?.isOriginal);
    } catch {
        live = [];
    }
    const stage = live.find(t => t.isStage);
    if (stage) {
        out.push({id: stage.id, label: i18nT('舞台')});
    }
    for (const t of live) {
        if (t.isStage) {
            continue;
        }
        const name = String(t.getName?.() ?? t.sprite?.name ?? '');
        if (isModuleName(name)) {
            continue;
        }
        out.push({id: t.id, label: moduleName(name)});
    }
    for (const scene of getScenesSnapshot().scenes) {
        if (scene.isCurrent) {
            continue;
        }
        for (const t of scene.targets) {
            if (isModuleName(t.name)) {
                continue;
            }
            out.push({id: t.id, label: `${t.isStage ? i18nT('舞台') : moduleName(t.name)}（${scene.name}）`});
        }
    }
    return out;
};

/* ---- 条目 ------------------------------------------------------------------ */

export const renameEntry = (id: string, name: string): boolean => {
    const next = name.trim();
    if (!next) {
        return false;
    }
    const entry = getLibrarySnapshot().byId.get(id);
    if (entry?.type === 'script') {
        return renameSnippet(id, next);
    }
    if (entry?.type === 'particle') {
        return renameParticleEntry(id, next);
    }
    if (entry?.type === 'file') {
        return renameFileEntry(id, next);
    }
    if (entry && entry.name === next) {
        return true;
    }
    try {
        method(need(), 'rename')(id, next);
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

export const moveEntry = (id: string, folder: string): boolean => {
    const entry = getLibrarySnapshot().byId.get(id);
    // 文件和代码片段不进文件夹树：它们是只读投影，没有 library 条目可搬。
    if (!entry || isProjectionType(entry.type) || entry.folder === folder) {
        return false;
    }
    try {
        method(need(), 'move')(id, folder);
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/**
 * 一次搬一批（多选）。
 *
 * 自己走 VM 再统一 `refreshLibrary` 一次 —— 逐个调上面那条会把整份 `list()` 重跑 N 遍，
 * 选了两百项就是两百次全表扫描。
 */
export const moveEntries = (ids: readonly string[], folder: string): number => {
    const {byId} = getLibrarySnapshot();
    let lib: Any;
    try {
        lib = need();
        method(lib, 'move');
    } catch (err) {
        fail(err);
        return 0;
    }
    let moved = 0;
    for (const id of ids) {
        const entry = byId.get(id);
        if (!entry || isProjectionType(entry.type) || entry.folder === folder) {
            continue;
        }
        try {
            lib.move(id, folder);
            moved += 1;
        } catch (err) {
            fail(err);
            break;
        }
    }
    if (moved) {
        refreshLibrary();
    }
    return moved;
};

/** 一次给某个角色加一批引用；返回加成功了几条。 */
export const useEntriesIn = async (ids: readonly string[], targetId: string): Promise<number> => {
    const {byId} = getLibrarySnapshot();
    let lib: Any;
    try {
        lib = need();
        method(lib, 'useIn');
    } catch (err) {
        fail(err);
        return 0;
    }
    let added = 0;
    for (const id of ids) {
        const entry = byId.get(id);
        if (!entry) {
            continue;
        }
        // 片段不是造型 / 声音，VM 的 useIn 收不了它；批量里遇到就走放进工作区那条。
        if (entry.type === 'script') {
            // eslint-disable-next-line no-await-in-loop
            if (await insertSnippetIntoTarget(id, targetId)) {
                added += 1;
            }
            continue;
        }
        if (isProjectionType(entry.type)) {
            continue;
        }
        try {
            await lib.useIn(id, targetId);
            added += 1;
        } catch (err) {
            fail(err);
            break;
        }
    }
    if (added) {
        refreshLibrary();
    }
    return added;
};

/* ---- 文件夹 ---------------------------------------------------------------- */

/** 在 `parent` 下建「新建文件夹」「新建文件夹2」…，返回建好的路径。 */
export const createFolder = (parent: string): string | null => {
    const taken = new Set(getLibrarySnapshot().folders);
    let name = i18nT('新建文件夹');
    for (let n = 2; taken.has(joinFolder(parent, name)); n++) {
        name = i18nT('新建文件夹{n}', {n});
    }
    const wanted = joinFolder(parent, name);
    try {
        const made = method(need(), 'createFolder')(wanted);
        const path = typeof made === 'string' && made ? made : wanted;
        if (parent) {
            setExpanded(parent, true);
        }
        refreshLibrary();
        return path;
    } catch (err) {
        fail(err);
        return null;
    }
};

export const renameFolder = (path: string, name: string): boolean => {
    const base = name.trim().replace(/\//g, ' ').trim();
    if (!base) {
        return false;
    }
    const next = joinFolder(folderParent(path), base);
    if (next === path) {
        return true;
    }
    try {
        method(need(), 'renameFolder')(path, next);
        replaceExpandedPrefix(path, next);
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/**
 * 删空文件夹。
 *
 * **VM 只肯删空的**：`removeFolder` 对还有条目或还有子文件夹的目录直接 throw
 * 「文件夹不是空的」。里面有东西时调用方要先决定怎么处置 —— `dissolveFolder`
 * （搬到上一层）或 `removeFolderDeep`（连内容一起删），别指望这一条会代劳。
 */
export const removeFolder = (path: string): boolean => {
    try {
        method(need(), 'removeFolder')(path);
        const {folder} = getLibrarySession();
        if (folder !== 'all' && (folder === path || folder.startsWith(`${path}/`))) {
            setFolder(folderParent(path) || 'all');
        }
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/** 这个文件夹（含子孙）里的条目。 */
export const entriesInFolder = (path: string): EntryView[] =>
    getLibrarySnapshot().entries.filter(e =>
        !isProjectionType(e.type) && (e.folder === path || e.folder.startsWith(`${path}/`)));

/** 这个文件夹底下的全部子文件夹，深的在前（删的时候要从叶子往回删）。 */
export const subfoldersOf = (path: string): string[] =>
    getLibrarySnapshot().folders
        .filter(f => f.startsWith(`${path}/`))
        .sort((a, b) => folderDepth(b) - folderDepth(a));

/**
 * 把整个文件夹搬到 `into` 底下。
 *
 * VM 的 `renameFolder(from, to)` 本来就按前缀重写所有文件夹和条目的路径，所以「换个
 * 父路径」就是搬家 —— 上面那个同名包装只肯改最后一段（它是给「重命名」用的），这里
 * 直接叫 VM。
 */
export const moveFolderInto = (from: string, into: string): boolean => {
    if (!canMoveFolder(from, into)) {
        return false;
    }
    const to = joinFolder(into, folderBase(from));
    // VM 的 renameFolder 撞名不报错，是把两边合并；那不是用户点这一下的意思。
    if (getLibrarySnapshot().folders.includes(to)) {
        toast.warn(`「${into ? folderBase(into) : i18nT('未归类')}」里已经有「${folderBase(from)}」`);
        return false;
    }
    try {
        method(need(), 'renameFolder')(from, to);
        replaceExpandedPrefix(from, to);
        setExpanded(into, true);
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/**
 * 解散一个文件夹：里面的东西搬到上一层，空壳删掉。
 *
 * VM 没有这一步，得自己拆成三下 —— 条目一个个 `move` 到父路径、直接子文件夹各自
 * `renameFolder` 到父路径（前缀重写会把它们的子孙和条目一起带走）、最后 `removeFolder`
 * 那个已经空了的壳。顺序不能反：先删壳只会拿到「文件夹不是空的」。
 */
export const dissolveFolder = (path: string): boolean => {
    const parent = folderParent(path);
    let lib: Any;
    try {
        lib = need();
        method(lib, 'move');
        method(lib, 'renameFolder');
        method(lib, 'removeFolder');
    } catch (err) {
        fail(err);
        return false;
    }
    const snapshot = getLibrarySnapshot();
    /*
     * 搬到一半的路径快照里还没有，自己记着已经占掉的名字 —— 否则两个孩子先后重名到
     * 同一个新路径上，VM 的 renameFolder 会把它们悄悄合并（它撞名不报错）。
     */
    const taken = new Set(snapshot.folders);
    try {
        for (const entry of snapshot.entries) {
            if (!isProjectionType(entry.type) && entry.folder === path) {
                lib.move(entry.id, parent);
            }
        }
        for (const child of snapshot.folders.filter(f => folderParent(f) === path)) {
            const to = joinFolder(parent, freeName(taken, parent, folderBase(child)));
            taken.add(to);
            lib.renameFolder(child, to);
            replaceExpandedPrefix(child, to);
        }
        lib.removeFolder(path);
    } catch (err) {
        fail(err);
        refreshLibrary();
        return false;
    }
    const {folder} = getLibrarySession();
    if (folder !== 'all' && (folder === path || folder.startsWith(`${path}/`))) {
        setFolder(parent || 'all');
    }
    if (parent) {
        setExpanded(parent, true);
    }
    refreshLibrary();
    return true;
};

/** 连里面的条目和子文件夹一起删。`detach` 传给每一条的 `remove`。 */
export const removeFolderDeep = async (path: string, detach: boolean): Promise<boolean> => {
    let stuck = 0;
    for (const entry of entriesInFolder(path)) {
        const result = await deleteEntry(entry.id, detach);
        if (!result || !result.removed) {
            stuck += 1;
        }
    }
    /*
     * 有删不掉的（只剩一个造型的角色，VM 会留着）就别再去删壳了：`removeFolder` 只会
     * 回一句「文件夹不是空的」，那是实现细节，不是用户要听的话。
     */
    if (stuck) {
        toast.warn(`还有 ${stuck} 项没能删掉，文件夹先留着`);
        refreshLibrary();
        return false;
    }
    let lib: Any;
    try {
        lib = need();
        method(lib, 'removeFolder');
    } catch (err) {
        fail(err);
        return false;
    }
    try {
        // 从叶子往回删：VM 只肯删空的，父目录得等自己的孩子先走。
        for (const sub of subfoldersOf(path)) {
            lib.removeFolder(sub);
        }
        lib.removeFolder(path);
    } catch (err) {
        fail(err);
        refreshLibrary();
        return false;
    }
    const {folder} = getLibrarySession();
    if (folder !== 'all' && (folder === path || folder.startsWith(`${path}/`))) {
        setFolder(folderParent(path) || 'all');
    }
    refreshLibrary();
    return true;
};

/** `parent` 底下没被占用的名字：`名字`、`名字2`… */
const freeName = (taken: Set<string>, parent: string, base: string): string => {
    let name = base;
    for (let n = 2; taken.has(joinFolder(parent, name)); n++) {
        name = `${base}${n}`;
    }
    return name;
};

/* ---- 删除 / 替换 ---------------------------------------------------------- */

export interface KeptUsage {
    targetId: string;
    targetName: string;
    sceneName: string | null;
    reason: string;
}

export interface RemoveResult {
    removed: boolean;
    detached: Usage[];
    kept: KeptUsage[];
}

/**
 * 删条目。`detach` = 同时从各角色移除用法；只剩一个造型的角色跳过（`kept`），
 * 那时条目保留、只返回已移除的。有用法又不 detach 时 VM 会拒绝（原文 toast）。
 */
export const deleteEntry = async (id: string, detach: boolean): Promise<RemoveResult | null> => {
    const entry = getLibrarySnapshot().byId.get(id);
    // 片段跟文件同源，删的是同一个 Gandi 资源。
    if (entry?.type === 'file' || entry?.type === 'script') {
        return deleteFileEntry(id) ? {removed: true, detached: [], kept: []} : null;
    }
    // 粒子：删的是粒子扩展里的资源；还挂着它的物体改发火焰（粒子那边管）
    if (entry?.type === 'particle') {
        return deleteParticleEntry(id) ? {removed: true, detached: [], kept: []} : null;
    }
    try {
        const raw = await method(need(), 'remove')(id, {detachUses: detach});
        const detached: Usage[] = [];
        for (const u of (raw?.detached ?? []) as Any[]) {
            const got = normaliseUsage(u);
            if (got) {
                detached.push(got);
            }
        }
        const kept: KeptUsage[] = ((raw?.kept ?? []) as Any[]).map(k => ({
            targetId: String(k?.targetId ?? ''),
            targetName: String(k?.targetName ?? ''),
            sceneName: typeof k?.sceneName === 'string' ? k.sceneName : null,
            reason: String(k?.reason ?? 'lastCostume')
        }));
        if (kept.length) {
            toast.warn(`${kept.map(k => k.targetName).join('、')} 只剩一个造型，未移除`);
        }
        refreshLibrary();
        return {removed: raw?.removed !== false, detached, kept};
    } catch (err) {
        fail(err);
        return null;
    }
};

/** 换文件：所有用法一起换，旋转中心由 VM 按新旧尺寸比例换算。 */
export const replaceEntryFile = async (id: string, file: File): Promise<boolean> => {
    const entry = getLibrarySnapshot().byId.get(id);
    // 换文件只对图片和声音有意义；投影出来的那两类没有可替换的素材。
    if (!entry || (entry.type !== 'image' && entry.type !== 'sound')) {
        return false;
    }
    setReplacing(id, true);
    try {
        const parsed = entry.type === 'image' ?
            await parseCostumeFile(file) :
            await parseSoundFile(file);
        await method(need(), 'replace')(id, parsed.asset);
        refreshLibrary();
        toast.success(i18nT('已替换'));
        return true;
    } catch (err) {
        fail(err);
        return false;
    } finally {
        setReplacing(id, false);
    }
};

/* ---- 导入 ------------------------------------------------------------------ */

const IMAGE_EXT = /\.(svg|png|jpe?g|bmp|gif)$/i;
const SOUND_EXT = /\.(wav|wave|mp3)$/i;

/** 图片还是声音；都不是的（.sprite3、文本）返回 null，导入时跳过。 */
export const kindOfFile = (file: File): 'image' | 'sound' | null => {
    if (file.type.startsWith('image/') || IMAGE_EXT.test(file.name)) {
        return 'image';
    }
    if (file.type.startsWith('audio/') || SOUND_EXT.test(file.name)) {
        return 'sound';
    }
    return null;
};

const baseName = (fileName: string): string => fileName.replace(/\.[^.]+$/, '').trim() || fileName;

/**
 * 把本地文件导进库（不加到任何角色）。
 *
 * 同 md5 已有条目时 VM 返回已有的 id、不新建 —— 这里认出来，选中它并提示「已在库里」。
 */
export const importFiles = async (files: File[], folder: string, guard?: () => void): Promise<void> => {
    guard?.();
    const list = files.filter(f => kindOfFile(f) !== null);
    if (!list.length) {
        toast.warn('没有可导入的图片或声音');
        return;
    }
    let lib: Any;
    try {
        lib = need();
        method(lib, 'add');
    } catch (err) {
        fail(err);
        return;
    }
    const id = toast.loading(i18nT('正在导入 {length} 个文件…', {length: list.length}));
    const before = new Set(getLibrarySnapshot().entries.map(e => e.id));
    let added = 0;
    let dupes = 0;
    let lastId: string | null = null;
    const failed: string[] = [];
    for (const file of list) {
        try {
            const parsed = kindOfFile(file) === 'image' ?
                await parseCostumeFile(file) :
                await parseSoundFile(file);
            guard?.();
            const entryId: string = await lib.add({
                name: baseName(file.name), folder, asset: parsed.asset,
                // 上传的位图已经是 2x（见 vm/upload.ts），不说库会当 1x 再放大一倍
                bitmapResolution: parsed.bitmapResolution
            });
            lastId = entryId;
            if (before.has(entryId)) {
                dupes += 1;
            } else {
                added += 1;
                before.add(entryId);
            }
        } catch (err) {
            console.warn('[library] 导入失败', file.name, err);
            failed.push(file.name);
        }
    }
    refreshLibrary();
    if (lastId) {
        setSelectedId(lastId);
    }
    if (failed.length) {
        toast.error(`${failed.length} 个文件没能导入：${failed.slice(0, 2).join('、')}${
            failed.length > 2 ? i18nT(' 等') : ''}`, {id});
    } else if (!added && dupes) {
        toast.info('已在库里', {id});
    } else {
        toast.success(dupes
            ? i18nT('已导入 {added} 项，{dupes} 项已在资源库中', {added, dupes})
            : i18nT('已导入 {added} 项', {added}), {id});
    }
};

/**
 * 从 Scratch 素材库目录加一条：目录里只有 md5，字节由 VM 自己按 md5 去拉。
 * 成功提示由 LibraryPicker（keepOpen）负责，这里只报错。
 */
export const importCatalogueItem = async (item: LibraryItem, folder: string): Promise<string | null> => {
    const md5ext = String(item.md5ext ?? (item.assetId ? `${item.assetId}.${item.dataFormat ?? 'svg'}` : ''));
    if (!md5ext) {
        toast.error('这一项没有可用的资源');
        return null;
    }
    const dataFormat = String(item.dataFormat ?? md5ext.split('.').pop() ?? '');
    try {
        const id: string = await method(need(), 'add')({
            name: item.name,
            folder,
            md5ext,
            dataFormat,
            // 素材库的 png 已经是 2x：不说的话库会当 1x 再放大一倍，md5 也跟着变、和造型页加的同一张并不到一起
            bitmapResolution: typeof item.bitmapResolution === 'number' ? item.bitmapResolution : undefined
        });
        refreshLibrary();
        setSelectedId(id);
        return id;
    } catch (err) {
        fail(err);
        return null;
    }
};

/* ---- 用法 ------------------------------------------------------------------ */

/** 给某个角色加一个引用；造型名 = 条目名（重名由 VM 去重）。 */
export const useInTarget = async (
    id: string, targetId: string
): Promise<{itemId: string; index: number} | null> => {
    /*
     * 片段走另一条路。
     *
     * VM 的 `useIn` 认的是造型 / 声音（它要往 sprite.costumes / sounds 里塞一条引用），
     * 片段根本不是那种东西 —— 从前递进去只会被拒，「用到角色…」点了没反应。片段的
     * 「用到角色」= 把这段积木放进那个角色的工作区。
     */
    const entry = getLibrarySnapshot().byId.get(id);
    if (entry?.type === 'script') {
        const ok = await insertSnippetIntoTarget(id, targetId);
        if (ok) {
            // 积木落在别人的工作区里，屏幕上多半什么都没变，得说一声。
            const to = targetChoices().find(t => t.id === targetId);
            toast.success(i18nT('已放入「{name}」', {name: to?.label ?? i18nT('角色')}));
        }
        return ok ? {itemId: '', index: 0} : null;
    }
    try {
        const made = await method(need(), 'useIn')(id, targetId);
        refreshLibrary();
        return {itemId: String(made?.itemId ?? ''), index: Number(made?.index) || 0};
    } catch (err) {
        fail(err);
        return null;
    }
};

/** 「改为独立副本」：这一个用法脱离共用，变成自己的条目。 */
export const forkUsage = async (
    targetId: string, kind: UsageKind, itemId: string
): Promise<string | null> => {
    const vm = engine.vm;
    const fn = kind === 'costume' ? vm.forkCostumeUse : vm.forkSoundUse;
    if (typeof fn !== 'function') {
        toast.error('这个版本的引擎还不支持独立副本');
        return null;
    }
    const target = targetInAnyScene(targetId);
    const list: Any[] = (kind === 'costume' ? target?.sprite?.costumes : target?.sprite?.sounds) ?? [];
    const was = list.find(i => i?.id === itemId)?.libraryId ?? null;
    try {
        const made = await fn.call(vm, targetId, itemId);
        const next = typeof made === 'string' ? made : null;
        refreshLibrary();
        if (next && next !== was) {
            toast.success(i18nT('已改为独立副本'));
        } else {
            toast.info('已经是独立副本');
        }
        return next;
    } catch (err) {
        fail(err);
        return null;
    }
};

/** 用法里挑一个开：活动场景且是当前编辑角色的优先，其次活动场景，再其次第一个。 */
const pickUsage = (usages: Usage[]): Usage | null => {
    if (!usages.length) {
        return null;
    }
    const current = getScenesSnapshot().currentId;
    const editing = currentTargetId();
    const live = usages.filter(u => !u.sceneId || !current || u.sceneId === current);
    return live.find(u => u.targetId === editing) ?? live[0] ?? usages[0];
};

/**
 * 定位到一个用法：切到它的角色、把画板 / 声音编辑器翻到它。
 *
 * 休眠场景的先切场景，等 `SCENE_SWITCHED` 再开 —— 切换可能被正在跑的脚本推迟。
 * 下标按 itemId 重新解析：快照里的 index 可能已经过时。
 * `open`：声音面板停在列表页时「选中」不等于「打开」，「在声音编辑器中打开」要请它翻进编辑器。
 */
export const locateUsage = (u: Usage, opts?: {open?: boolean}): void => {
    const open = (): void => {
        const target = targetInAnyScene(u.targetId);
        if (!target) {
            toast.error('角色不存在');
            return;
        }
        let index = u.index;
        if (u.itemId) {
            const found: number = u.kind === 'costume' ?
                (target.getCostumeIndexById?.(u.itemId) ?? -1) :
                (target.getSoundIndexById?.(u.itemId) ?? -1);
            if (found >= 0) {
                index = found;
            }
        }
        try {
            engine.setEditingTarget(u.targetId);
        } catch (err) {
            fail(err);
            return;
        }
        if (u.kind === 'sound' && opts?.open) {
            requestOpenSound(u.targetId, index);
        } else {
            setCurrentAsset(u.targetId, u.kind, index);
        }
        dock?.openBeside(u.kind === 'costume' ? 'costumes' : 'sounds', 'blocks');
    };
    const current = getScenesSnapshot().currentId;
    if (!u.sceneId || !current || u.sceneId === current) {
        open();
        return;
    }
    const vm = engine.vm;
    let done = false;
    const once = (): void => {
        if (done) {
            return;
        }
        done = true;
        vm.off?.('SCENE_SWITCHED', once);
        open();
    };
    vm.on?.('SCENE_SWITCHED', once);
    // 切换被拒或迟迟不来：别让监听器挂一辈子。
    window.setTimeout(() => {
        if (!done) {
            done = true;
            vm.off?.('SCENE_SWITCHED', once);
        }
    }, 4000);
    switchScene(u.sceneId);
};

/**
 * 「在画板中打开」/「在声音编辑器中打开」：开第一个用法，并预置「这次别问，全部更新」。
 * 没有用法的先加到当前角色再开（按钮文案「用到当前角色并打开」）。
 */
export const openInEditor = async (entry: EntryView): Promise<void> => {
    if (entry.type === 'file') {
        openFileEntry(entry.id);
        return;
    }
    if (entry.type === 'script') {
        // 「打开」一段代码片段就是把它放进当前工作区 —— 没有别的可开的东西。
        await useSnippetHere(entry.id);
        return;
    }
    if (entry.type === 'particle') {
        openParticleEntry(entry.id, dock);
        return;
    }
    const kind: UsageKind = entry.type === 'image' ? 'costume' : 'sound';
    let usage = pickUsage(usagesOf(entry.id));
    if (!usage) {
        const targetId = currentTargetId();
        if (!targetId) {
            toast.warn('先选一个角色');
            return;
        }
        const made = await useInTarget(entry.id, targetId);
        if (!made) {
            return;
        }
        usage = {
            targetId,
            targetName: '',
            isStage: false,
            sceneId: getScenesSnapshot().currentId,
            sceneName: null,
            kind,
            index: made.index,
            itemId: made.itemId,
            name: entry.name
        };
    }
    if (usage.itemId) {
        presetShare.set(usage.itemId, 'all');
    }
    locateUsage(usage, {open: true});
};

/* ---- 新建角色 --------------------------------------------------------------- */

const freeSpriteName = (stem: string): string => {
    let taken = new Set<string>();
    try {
        taken = new Set((engine.vm.runtime?.targets ?? []).map((t: Any) => String(t.getName?.() ?? '')));
    } catch {
        taken = new Set();
    }
    if (!taken.has(stem)) {
        return stem;
    }
    for (let n = 2; ; n++) {
        const name = `${stem}${n}`;
        if (!taken.has(name)) {
            return name;
        }
    }
};

/**
 * 用一张图新建角色：空角色模板换上这个条目当唯一造型，落到舞台时带坐标。
 *
 * 位深和旋转中心照第一个用法抄（同一张图各用法本来就一样）；没有用法就不写，
 * 装载时 VM 自己算几何中心。
 */
export const createSpriteFrom = async (entryId: string, at?: {x: number; y: number}): Promise<void> => {
    const entry = getLibrarySnapshot().byId.get(entryId);
    if (!entry || entry.type !== 'image') {
        toast.warn('只有图片能用来新建角色');
        return;
    }
    const costume: SpriteCostumeSpec = {
        assetId: entry.assetId,
        md5ext: entry.md5ext,
        dataFormat: entry.dataFormat,
        name: entry.name,
        libraryId: entry.id
    };
    const first = usagesOf(entryId).find(u => u.kind === 'costume');
    if (first) {
        const target = targetInAnyScene(first.targetId);
        const c = target?.sprite?.costumes?.[first.index];
        if (c && (!first.itemId || c.id === first.itemId)) {
            if (typeof c.bitmapResolution === 'number') {
                costume.bitmapResolution = c.bitmapResolution;
            }
            if (typeof c.rotationCenterX === 'number' && typeof c.rotationCenterY === 'number') {
                costume.rotationCenterX = c.rotationCenterX;
                costume.rotationCenterY = c.rotationCenterY;
            }
        }
    }
    /*
     * 字节只在内存里的条目（本地导入、画板改过、还没保存到服务器的）：sb3 的单角色装载按 md5
     * 去 storage 要字节，两个 web store 都会 404、换成灰色问号造型，保存时 zip 里还没有这个文件。
     * 先把条目的 Asset 塞进 storage 的内置缓存，装载就在本地命中，也永远不碰网络。
     */
    const asset: Any = need().assetOf?.(entryId) ?? null;
    if (!asset?.data?.length) {
        toast.warn(entry.pending ? i18nT('素材尚未下载') : i18nT('素材文件缺失'));
        return;
    }
    try {
        engine.storage.builtinHelper._store(asset.assetType, entry.dataFormat, asset.data, entry.assetId);
    } catch (err) {
        fail(err);
        return;
    }
    try {
        await engine.vm.addSprite(blankSprite(freeSpriteName(entry.name), costume), false, {defaultFolders: true});
        if (at) {
            // addSprite 装完把新角色设为编辑目标；落点坐标就给它。
            const made = engine.vm.editingTarget;
            if (made && !made.isStage && typeof made.setXY === 'function') {
                made.setXY(at.x, at.y);
            }
        }
        refreshLibrary();
    } catch (err) {
        fail(err);
    }
};

/* ---- file 投影：改名走 VM 的按 id 改名，id 不变 ---------------------------------- */

export const renameFileEntry = (id: string, name: string): boolean => {
    const next = name.trim();
    if (!next) {
        return false;
    }
    try {
        const vm = engine.vm;
        if (typeof vm.renameGandiAssetById !== 'function') {
            throw new Error(i18nT('当前引擎版本尚不支持重命名文件'));
        }
        vm.renameGandiAssetById(id, next);
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

export const deleteFileEntry = (id: string): boolean => {
    try {
        engine.vm.deleteGandiAssetById(id);
        refreshLibrary();
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/* ---- script 投影：代码片段 ---------------------------------------------------- */

/**
 * 把一个片段放进当前的积木工作区。
 *
 * 拖到工作区里落下有落点，这条没有 —— 双击瓦片、菜单里点「用到工作区」走的都是它，
 * 积木落在视口左上角往里一点的地方。
 */
export const useSnippetHere = async (
    id: string, at?: {clientX: number; clientY: number}
): Promise<boolean> => {
    /*
     * 问 `paletteSourceWorkspace` 而不是 `Blockly.getMainWorkspace()`。
     *
     * 后者是「最后被注入的那一个」—— 画片段缩略图用的那个离屏工作区就是注入出来的，
     * 而且只有它开着时（还没打开过任何积木面板）它就是 main，积木会落进一块看不见的
     * 画布里，静静地没了。前者只认面板登记过的、用户真在用的那个。
     */
    const ws = paletteSourceWorkspace();
    if (!ws || ws.options?.readOnly || !canEditCollab('edit.blocks')) {
        toast.warn('先打开一个角色的积木');
        return false;
    }
    return insertSnippet(id, ws, at);
};

/** 打开文件：工作区窗口原地变成这个文件（预览）。 */
export const openFileEntry = (id: string): void => {
    openFileByClick(id);
};
