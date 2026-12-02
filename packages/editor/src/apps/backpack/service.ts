/**
 * 往云背包里放东西的唯一入口：面板上的拖放、角色 / 造型 / 声音 / 积木右键菜单的「放进云背包」都走这里，
 * 所以只有一处要登录、只有一套进度提示、放完只通知一次面板刷新。
 */
import {clientBridge, type BackpackEntry, type BackpackUpload, type HostCloudBackpack} from '@/client/mode';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {putIntoProject, type PutOptions} from './payloads';
import {readBackpackDrop} from './dnd';

/** 宿主给了云背包才有；没给的编辑器里这些入口都不出现。 */
export const cloudBackpack = (): HostCloudBackpack | null => clientBridge()?.cloudBackpack ?? null;

const changed = new Set<() => void>();
/** 背包里的东西变了（放进去了、删了、挪了）。面板据此重拉。 */
export const onBackpackChanged = (fn: () => void): (() => void) => {
    changed.add(fn);
    return () => {
        changed.delete(fn);
    };
};
export const announceBackpackChanged = (): void => {
    for (const fn of [...changed]) {
        fn();
    }
};

/** 面板正开着的文件夹：从别处放进来的东西也落在这儿，和人眼前看到的一致。 */
let openFolder: string | null = null;
export const setOpenBackpackFolder = (folder: string | null): void => {
    openFolder = folder;
};

/**
 * 放进云背包。make 在这里才调（打包角色要几百毫秒，放在提示出来之后做）。
 * 没登录先请人登录；folder 不给就放进面板正开着的那个文件夹。
 */
export const addToBackpack = async (
    make: () => Promise<BackpackUpload[]>, folder: string | null = openFolder
): Promise<boolean> => {
    const host = cloudBackpack();
    if (!host) {
        return false;
    }
    if (!(await host.account().catch(() => null))) {
        await host.signIn().catch(() => undefined);
        if (!(await host.account().catch(() => null))) {
            return false;
        }
    }
    const id = toast.loading(t('正在添加到云背包…'));
    try {
        const items = await make();
        if (!items.length) {
            toast.dismiss(id);
            return false;
        }
        await host.add(items, folder);
        toast.success(items.length === 1
            ? t('已将「{name}」添加到云背包', {name: items[0].name})
            : t('已将 {n} 项添加到云背包', {n: items.length}), {id});
        announceBackpackChanged();
        return true;
    } catch (err) {
        toast.error(t('添加失败：{reason}', {reason: (err as Error)?.message || String(err)}), {id});
        return false;
    }
};

/** 把背包里的一件东西放进作品，带提示。面板上的按钮、各处的拖放落点都走它。 */
export const takeOutOfBackpack = async (entry: BackpackEntry, options: PutOptions = {}): Promise<boolean> => {
    const id = toast.loading(t('正在添加到作品…'));
    try {
        const who = await putIntoProject(entry, options);
        toast.success(entry.kind === 'sprite'
            ? t('已将「{name}」添加到作品', {name: entry.name})
            : t('已将「{name}」添加给 {who}', {name: entry.name, who}), {id});
        return true;
    } catch (err) {
        toast.error(t('添加失败：{reason}', {reason: (err as Error)?.message || String(err)}), {id});
        return false;
    }
};

/**
 * 落点用：这次 drop 是从背包拖来的就接下（交给 takeOutOfBackpack），返回 true；不是返回 false，
 * 落点照它原来的规矩处理。接下以后的事是异步的，调用方同步地 preventDefault 就行。
 */
export const takeBackpackDrop = (
    e: {dataTransfer: DataTransfer | null},
    options: PutOptions = {}
): boolean => {
    const got = readBackpackDrop(e);
    if (!got) {
        return false;
    }
    takeOutOfBackpack(got.entry, options);
    return true;
};
