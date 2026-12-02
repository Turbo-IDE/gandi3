import {isInside, joinPath} from '@/vm/tree';
import {isStageId} from './treePlace';

/**
 * 角色栏里哪些行是展开的。
 *
 * 活在模块里、不在组件里：角色栏会因为项目里任何一点变化重画，打开别的面板也会把它重挂，
 * 一棵每次都忘了开合的树没法用。
 *
 * - 容器（舞台、角色）：舞台是整棵树的根，一个值（每个场景有自己的舞台 id，而用户折叠的是「这棵树」），
 *   默认展开；角色按 id 记。
 * - 文件夹：按「容器 + 路径」记，和行的 RowKey `folder:<容器>:<路径>` 一一对应。
 */

let stageOpen = true;
const stageListeners = new Set<() => void>();
const sprites = new Set<string>();
/** 展开着的文件夹，`<容器>\u0000<路径>`。 */
const folders = new Set<string>();

const folderId = (containerId: string, path: string): string => `${containerId}\u0000${path}`;

export const setStageOpen = (open: boolean): void => {
    if (stageOpen === open) {
        return;
    }
    stageOpen = open;
    stageListeners.forEach(fn => fn());
};

export const isStageOpen = (): boolean => stageOpen;

export const onStageOpenChanged = (fn: () => void): (() => void) => {
    stageListeners.add(fn);
    return () => {
        stageListeners.delete(fn);
    };
};

/** 一个容器（舞台或角色）此刻展开着吗。 */
export const isContainerOpen = (containerId: string): boolean =>
    (isStageId(containerId) ? stageOpen : sprites.has(containerId));

export const setContainerOpen = (containerId: string, open: boolean): void => {
    if (isStageId(containerId)) {
        setStageOpen(open);
    } else if (open) {
        sprites.add(containerId);
    } else {
        sprites.delete(containerId);
    }
};

export const isFolderOpen = (containerId: string, path: string): boolean =>
    folders.has(folderId(containerId, path));

export const setFolderOpen = (containerId: string, path: string, open: boolean): void => {
    if (open) {
        folders.add(folderId(containerId, path));
    } else {
        folders.delete(folderId(containerId, path));
    }
};

/** 把一个文件夹连同它的各级上级都展开（新建、落下、粘贴之后让东西露出来）。 */
export const openFolderChain = (containerId: string, path: string): void => {
    let sofar = '';
    for (const part of path.split('/').filter(Boolean)) {
        sofar = joinPath(sofar, part);
        folders.add(folderId(containerId, sofar));
    }
};

/** 展开容器本身和里面的这个文件夹（空串 = 只展开容器）。 */
export const revealPlaceRow = (containerId: string, folder: string): void => {
    if (containerId) {
        setContainerOpen(containerId, true);
        openFolderChain(containerId, folder);
    }
};

/**
 * 文件夹换了路径（改名、移动、删除时里面的东西上移一级）：展开状态跟着走。
 * `from` 本身和它的所有子孙换成 `to` 下的同名路径；`to` 为 null 表示这个文件夹没了（它自己的展开状态丢掉，
 * 子孙上移到 `parent`）。
 */
export const remapOpenFolders = (containerId: string, from: string, to: string | null, parent = ''): void => {
    const prefix = `${containerId}\u0000`;
    const moved: string[] = [];
    for (const id of [...folders]) {
        if (!id.startsWith(prefix)) {
            continue;
        }
        const path = id.slice(prefix.length);
        if (path === from) {
            folders.delete(id);
            if (to !== null) {
                moved.push(to);
            }
        } else if (isInside(path, from)) {
            folders.delete(id);
            moved.push(joinPath(to ?? parent, path.slice(from.length + 1)));
        }
    }
    for (const path of moved) {
        folders.add(folderId(containerId, path));
    }
};
