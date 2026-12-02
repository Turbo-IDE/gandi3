import {engine} from '@/vm/engine';
import {placeIn} from '@/vm/tree';
import type {FilePlace} from '@/files/gandiFiles';

/**
 * 角色栏的「位置」：容器（舞台或角色）+ 容器里的文件夹。
 *
 * 界面里一律用这一对说话；代码文件在 VM 里的位置（owner / folder，根目录是空 owner）只在最后一步
 * 才用 `placeIn` 翻译，不要再在别处拼。
 */

/** 现在这棵树的舞台 id；作品还在装时是空串。 */
export const currentStageId = (): string => {
    const runtime = engine.vm.runtime;
    return (runtime?.getEditingStage?.() ?? runtime?.getTargetForStage?.())?.id ?? '';
};

export const isStageId = (id: string): boolean => Boolean(id) && id === currentStageId();

/** 容器里一个文件夹的代码文件位置；空 owner（旧的根目录）也折回舞台。 */
export {placeIn};

/** 代码文件位置反过来：它是哪个容器里的哪个文件夹（根目录 = 舞台根）。 */
export const placeToContainer = (place: FilePlace): {containerId: string; folder: string} => ({
    containerId: place.owner || currentStageId(),
    folder: place.folder
});

/**
 * 一行拖放落点的标记串，和行上的 `data-drop` 一致：容器本身（角色 / 舞台行）是 `sprite:<id>`，
 * 文件夹是 `folder:<容器>:<路径>`。
 */
export const dropMark = (containerId: string, folder: string): string =>
    (folder ? `folder:${containerId}:${folder}` : `sprite:${containerId}`);
