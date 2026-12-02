import {targetById} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {makeZip} from '@/library/zip';
import {getFileById, readFileBytes} from './gandiFiles';
import {flushSession} from './fileSession';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 把一张造型、一段声音存成文件。
 *
 * 资源库那边一直有「导出」（见 library/exportAssets），但那是按**库条目**走的；角色身上
 * 的造型和声音不一定进过库，于是造型编辑器里想把一张图拿出去，只能先存进库再导出，或者
 * 干脆去翻 sb3。
 *
 * 存的是原文件原格式：SVG 造型出来就是 `.svg`，位图是 `.png`，声音是 `.wav` —— 不转码，
 * 字节和作品里那一份一模一样。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 交给浏览器存。
 *
 * 锚点和 blob URL 都多留一会儿再收：在下载真正开始之前撤掉的话，Chrome 会把这次下载
 * 取消掉（和 library/exportAssets 里那个是同一份做法）。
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

/** 文件名里不能有的字符换成下划线。 */
const safe = (text: string): string =>
    text.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || t('未命名');

/** 名字里的文件夹去掉：`敌人//跑//起手` 存出来就叫 `起手`。 */
const base = (name: string): string => {
    const parts = String(name).split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(name);
};

/**
 * 把作品里的文件（代码文件、文本、图片…）存回本地，名字和后缀都是作品里那个。
 *
 * 一个就是它自己，几个打成一个 zip（平铺，跟资源库导出选中的一批同一个规矩）。
 * 编辑器里还没落地的改动先写进 VM：存出去的应该是眼前看到的那一份。
 *
 * @param ids 要导出的文件（`GandiFile.id`）。
 * @returns 真的存出去了没有。
 */
export const exportFiles = async (ids: readonly string[]): Promise<boolean> => {
    const files: {path: string; bytes: Uint8Array}[] = [];
    const used = new Set<string>();
    for (const id of ids) {
        flushSession(id);
        const file = getFileById(id);
        const bytes = file ? readFileBytes(id) : null;
        if (!file || !bytes) {
            continue;
        }
        // 不同位置的文件可以同名，平铺进一个包就撞了：后来的那个编号。
        const dot = file.fileName.lastIndexOf('.');
        const stem = safe(dot > 0 ? file.fileName.slice(0, dot) : file.fileName);
        const ext = dot > 0 ? `.${safe(file.fileName.slice(dot + 1))}` : '';
        let path = `${stem}${ext}`;
        for (let n = 2; used.has(path.toLowerCase()); n++) {
            path = `${stem} (${n})${ext}`;
        }
        used.add(path.toLowerCase());
        files.push({path, bytes});
    }
    if (!files.length) {
        toast.warn(t('无法读取此文件'));
        return false;
    }
    if (files.length === 1) {
        download(new Blob([files[0].bytes as BlobPart]), files[0].path);
        return true;
    }
    const first = files[0].path.replace(/\.[^.]*$/, '');
    download(await makeZip(files), `${safe(t('{p} 等 {length} 项', {p: first, length: files.length}))}.zip`);
    return true;
};

/**
 * 存一张造型或一段声音。
 *
 * @param targetId 它属于哪个角色。
 * @param kind 造型还是声音。
 * @param index 它在角色里的序号。
 * @returns 真的存出去了没有。
 */
export const exportAsset = (
    targetId: string, kind: 'costume' | 'sound', index: number
): boolean => {
    const target = targetById(targetId) as Any;
    if (!target) {
        return false;
    }
    const list: Any[] = kind === 'costume' ?
        (target.getCostumes?.() ?? []) : (target.getSounds?.() ?? []);
    const item = list[index];
    const bytes: Uint8Array | undefined = item?.asset?.data;
    if (!item || !bytes || !bytes.length) {
        // 素材还在下载、或者这份作品的文件缺了一块：两种都没有字节可存。
        toast.warn(t('素材文件不存在，无法保存'));
        return false;
    }
    const format = String(item.dataFormat || item.asset?.dataFormat || 'dat');
    download(new Blob([bytes as BlobPart]), `${safe(base(item.name))}.${format}`);
    return true;
};
