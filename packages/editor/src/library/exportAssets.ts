import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {SEP, folderBase, normalizeFolder} from './folders';
import {getLibrarySnapshot, libraryOf, type EntryView} from './useLibrary';
import {makeZip, type ZipFile} from './zip';
import {t} from '@/i18n';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 把库里的素材存回本地。
 *
 * 存出去的是**原文件的字节**，不是重新编码的东西：画板里画的 SVG 还是那份 SVG，
 * 位图还是那张 PNG，声音还是原来的 WAV / MP3。库本来就是按 md5 存着这些字节的，
 * 转一道手只会掉信息（重编码的位图、重采样的声音），而「导出」这个动作的意思恰恰
 * 是「把我放进去的那个文件还给我」。
 *
 * 一条就是一个文件，多条打成一个 zip（`zip.ts`，无依赖）。zip 里的层级：
 *
 * - **选中的一批**：平铺。选中是一件一件点出来的，把 `道具/机关/齿轮` 那几层原样
 *   套出来，解压完还要往里翻三层才看得见那两个文件。
 * - **一个文件夹 / 整个库**：照库里的层级摆。这时候层级本身就是用户整理出来的信息。
 *
 * 文件和代码片段是只读投影（`gandi.assets` 里的散装文件），它们没有文件夹，整库导出
 * 时各自归到「文件」「片段」一层底下。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/* ---- 名字 ------------------------------------------------------------------ */

/*
 * 文件系统不认这些。
 *
 * 库里的名字是随便起的（造型名可以叫「帧 1/2」），而这些名字马上就要变成磁盘上的
 * 文件名和 zip 里的路径 —— 斜杠会在解压时凭空多出一层目录，冒号在 Windows 上根本
 * 写不进去。控制字符一起清掉。
 */
// eslint-disable-next-line no-control-regex
const INVALID = /[\\/:*?"<>|\u0000-\u001f]/g;

/** 一段名字洗成能当文件名的样子。 */
const safeName = (name: string): string => {
    const cleaned = String(name ?? '').replace(INVALID, '_')
        // Windows 存不下结尾是点或空格的名字（存下了也打不开）。
        .replace(/[.\s]+$/, '')
        .trim();
    // 太长的名字有些文件系统会拒；截断只影响这一次导出，库里的名字不动。
    return cleaned.slice(0, 80) || t('未命名');
};

/** 条目导出后叫什么。库里的名字不带扩展名，扩展名一律从 `dataFormat` 来。 */
export const fileNameOf = (entry: EntryView): string => {
    const base = safeName(entry.name);
    const ext = safeName(entry.dataFormat).toLowerCase();
    return ext ? `${base}.${ext}` : base;
};

/** zip 里已经占掉的路径就往后编号：`蜂蜜.svg` → `蜂蜜 (2).svg`。 */
const freePath = (used: Set<string>, path: string): string => {
    if (!used.has(path.toLowerCase())) {
        used.add(path.toLowerCase());
        return path;
    }
    const at = path.lastIndexOf('.');
    const stem = at === -1 ? path : path.slice(0, at);
    const ext = at === -1 ? '' : path.slice(at);
    for (let n = 2; ; n++) {
        const next = `${stem} (${n})${ext}`;
        if (!used.has(next.toLowerCase())) {
            used.add(next.toLowerCase());
            return next;
        }
    }
};

/** 文件夹路径洗成 zip 里的目录，一段一段来。 */
const safeFolder = (path: string): string =>
    normalizeFolder(path).split(SEP).filter(Boolean).map(safeName)
        .join('/');

/**
 * 作品叫什么。
 *
 * 还没有服务器，作品名就存在这个浏览器里（App.tsx 写的那一条），整库导出的包名用它。
 */
const projectTitle = (): string => {
    try {
        return safeName(window.localStorage.getItem('gandi.projectTitle') || t('作品'));
    } catch {
        return t('作品');
    }
};

/* ---- 字节 ------------------------------------------------------------------ */

/**
 * 一个条目现在的字节，拿不到就是 null。
 *
 * 图片和声音问库要就绪的 Asset（库自己会从活着的造型 / 声音对象上找那份字节）；
 * 文件和片段不是库条目，是 Gandi 的散装资源，按 id 问 VM 要。
 *
 * @param entry 条目。
 * @return 字节，没有就是 null。
 */
export const bytesOf = (entry: EntryView): Uint8Array | null => {
    try {
        if (entry.type === 'file' || entry.type === 'script') {
            const file: Any = (engine.vm as Any).getGandiAssetById?.(entry.id) ?? null;
            const data = file?.asset?.data ?? null;
            return data && data.length ? (data as Uint8Array) : null;
        }
        const asset: Any = libraryOf()?.assetOf?.(entry.id) ?? null;
        return asset?.data?.length ? (asset.data as Uint8Array) : null;
    } catch {
        return null;
    }
};

/* ---- 下载 ------------------------------------------------------------------ */

/**
 * 交给浏览器存。
 *
 * 一个临时的 `<a download>`：浏览器里唯一不用服务端配合、也不会被弹窗拦截的存文件
 * 方式。链接和 blob URL 都多留一会儿再收 —— 锚点在下载真正开始之前被撤掉的话，
 * Chrome 会把这次下载取消掉。
 *
 * @param blob 要存的字节。
 * @param name 存成什么名字。
 */
const download = (blob: Blob, name: string): void => {
    if (!allowTakeOut()) {
        return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => {
        link.remove();
        URL.revokeObjectURL(url);
    }, 10000);
};

/* ---- 一条 ------------------------------------------------------------------ */

/**
 * 存一条素材，原文件原格式。
 *
 * @param entry 要导出的条目。
 * @return 真的存出去了没有。
 */
export const exportEntry = (entry: EntryView): boolean => {
    const bytes = bytesOf(entry);
    if (!bytes) {
        // 跟「用这张图新建角色」说同一句话：这两处遇到的是同一件事。
        toast.warn(entry.pending ? t('素材尚未下载') : t('素材文件缺失'));
        return false;
    }
    download(new Blob([bytes as BlobPart]), fileNameOf(entry));
    return true;
};

/* ---- 一批 ------------------------------------------------------------------ */

/** 打包时按不上号的：分开数，好在最后说清楚跳过的是哪一种。 */
interface Gathered {
    files: ZipFile[];
    pending: number;
    missing: number;
}

/**
 * 收齐字节。
 *
 * @param entries 要导出的条目。
 * @param dirOf 每条在 zip 里落在哪个目录（`''` 就是根）。
 * @return 收到的文件，和两种跳过的计数。
 */
const gather = (entries: readonly EntryView[], dirOf: (entry: EntryView) => string): Gathered => {
    const used = new Set<string>();
    const out: Gathered = {files: [], pending: 0, missing: 0};
    for (const entry of entries) {
        const bytes = bytesOf(entry);
        if (!bytes) {
            if (entry.pending) {
                out.pending += 1;
            } else {
                out.missing += 1;
            }
            continue;
        }
        const name = fileNameOf(entry);
        const dir = dirOf(entry);
        out.files.push({path: freePath(used, dir ? `${dir}/${name}` : name), bytes});
    }
    return out;
};

/** 「导出了 12 项」，有跳过的就把跳过的也说清楚。 */
const reportOf = (got: Gathered): string => {
    const skipped: string[] = [];
    if (got.pending) {
        skipped.push(t('{pending} 项尚未下载', {pending: got.pending}));
    }
    if (got.missing) {
        skipped.push(t('{missing} 项文件缺失', {missing: got.missing}));
    }
    return skipped.length
        ? t('已导出 {n} 项，跳过 {skipped}', {n: got.files.length, skipped: skipped.join('、')})
        : t('已导出 {n} 项', {n: got.files.length});
};

/**
 * 打包并存下来。
 *
 * @param got 收齐的字节。
 * @param zipName 包名，不带 `.zip`。
 * @return 真的存出去了没有。
 */
const shipZip = async (got: Gathered, zipName: string): Promise<boolean> => {
    if (!got.files.length) {
        toast.warn(got.pending ? t('这些素材尚未下载') : t('无可导出的素材'));
        return false;
    }
    // 只剩一条就没必要包一层：包出来只是让人多解压一次。
    if (got.files.length === 1 && !got.pending && !got.missing) {
        const only = got.files[0];
        download(new Blob([only.bytes as BlobPart]), only.path.split('/').pop() ?? only.path);
        toast.success(t('已导出 1 项'));
        return true;
    }
    /*
     * 打包要压缩，几十兆的时候真的要等一会儿；东西少的时候不报，一闪而过的
     * 「正在打包…」比不报还吵。
     */
    const loading = got.files.length > 6 ? toast.loading(t('正在打包…')) : 0;
    const at = loading ? {id: loading} : undefined;
    try {
        download(await makeZip(got.files), `${safeName(zipName)}.zip`);
        toast.success(reportOf(got), at);
        return true;
    } catch (err) {
        toast.error(`打包失败：${err instanceof Error ? err.message : String(err)}`, at);
        return false;
    }
};

/**
 * 存一批选中的素材：平铺进一个 zip。
 *
 * @param entries 选中的条目，按面板里的顺序。
 * @return 真的存出去了没有。
 */
export const exportEntries = async (entries: readonly EntryView[]): Promise<boolean> => {
    if (!entries.length) {
        return false;
    }
    if (entries.length === 1) {
        return exportEntry(entries[0]);
    }
    // 包名说得出里面是什么：第一条的名字加个数目，跟整库导出的包一眼分得开。
    return shipZip(gather(entries, () => ''), t('{p} 等 {length} 项', {p: safeName(entries[0].name), length: entries.length}));
};

/**
 * 存一个文件夹（含子文件夹）：zip 里保留层级，最外面一层是这个文件夹自己。
 *
 * @param path 文件夹路径。
 * @return 真的存出去了没有。
 */
export const exportFolder = async (path: string): Promise<boolean> => {
    const top = folderBase(path);
    const inside = getLibrarySnapshot().entries.filter(
        e => e.folder === path || e.folder.startsWith(`${path}/`)
    );
    if (!inside.length) {
        toast.warn(`「${top}」里没有素材`);
        return false;
    }
    return shipZip(
        gather(inside, e => {
            // 相对这个文件夹的那一截，接在它自己的名字后面。
            const rest = e.folder.slice(path.length).replace(/^\//, '');
            return rest ? `${safeName(top)}/${safeFolder(rest)}` : safeName(top);
        }),
        top
    );
};

/**
 * 整个库：图片和声音照文件夹层级摆，文件和片段各自归一层。
 *
 * @return 真的存出去了没有。
 */
export const exportAll = async (): Promise<boolean> => {
    const entries = getLibrarySnapshot().entries;
    if (!entries.length) {
        toast.warn('库里还没有素材');
        return false;
    }
    return shipZip(
        gather(entries, e => {
            if (e.type === 'file') {
                return t('文件');
            }
            if (e.type === 'script') {
                return t('片段');
            }
            return safeFolder(e.folder);
        }),
        t('{p} 素材', {p: projectTitle()})
    );
};
