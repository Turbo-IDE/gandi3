import {engine} from '@/vm/engine';
import {t as i18nT} from '@/i18n';
import {
    baseName,
    claim,
    commentsOfFile,
    createFile,
    fileLabel,
    framesOfFile,
    getFile,
    listFiles,
    scriptsOfFile
} from './codeFiles';

/**
 * 把一张积木页复制到另一个角色（或同一个角色）里：脚本、脚本上的注释、页上散着的注释、代码框一起过去。
 *
 * 拖放的「移到别的角色」、粘贴、Ctrl+D 都走这里；移动 = 复制过去再删原页，由调用方删。
 *
 * - 空页也复制（得到一张空页）；目标里有同名的页或文件夹就叫「名字 2」，不并进已有的页。
 * - 脚本里用到的变量 / 列表按 VM「把积木拖给别的角色」的规矩处理：全局的照用；原角色私有的，目标角色有
 *   同名同类的就指向它，没有就在目标角色里建一个同名的（值不带过去）。
 * - 自制积木的定义在这一页上就跟着过去；定义在别的页上的不带，目标角色里那几块调用会是未定义的。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const uid = (): string => (window as Any).Blockly?.utils?.genUid?.() ??
    `id${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

/** 目标里没被占用的页路径：同一层有同名的页或文件夹就加「 2」「 3」。 */
const freePath = (targetId: string, wanted: string): string => {
    const folders: string[] = engine.vm.runtime.getTargetById(targetId)?.sprite?.folders ?? [];
    const taken = new Set([...listFiles(targetId).map(file => file.path), ...folders]);
    if (!taken.has(wanted)) {
        return wanted;
    }
    for (let n = 2; ; n++) {
        if (!taken.has(`${wanted} ${n}`)) {
            return `${wanted} ${n}`;
        }
    }
};

/**
 * @param folder 目标里的文件夹，空串是角色的根
 * @returns 新页的 id
 */
export const copyPageTo = async (
    fromTargetId: string, fileId: string, toTargetId: string, folder: string
): Promise<string> => {
    const from = engine.vm.runtime.getTargetById(fromTargetId);
    const to = engine.vm.runtime.getTargetById(toTargetId);
    const file = getFile(fromTargetId, fileId);
    if (!from || !to || !file) {
        // 休眠场景里的角色不在场上，VM 没法往它身上放积木
        throw new Error(i18nT('此项无法直接移至其他角色'));
    }
    const name = baseName(file.path) || fileLabel(fromTargetId, fileId);
    // 整串脚本，不只是每串的头一块
    const blocks = scriptsOfFile(fromTargetId, fileId);
    const before = new Set(Object.keys(to.blocks._blocks));
    let idMap: Record<string, string> = {};
    if (blocks.length > 0) {
        // 抛错的话什么都还没动：原页还在
        idMap = (await engine.vm.shareBlocksToTarget(
            blocks.map((block: Any) => ({...block})), toTargetId, fromTargetId
        )) ?? {};
    }
    const page = createFile(toTargetId, freePath(toTargetId, folder ? `${folder}/${name}` : name));
    const arrived = Object.values(to.blocks._blocks as Record<string, Any>)
        .filter(block => block.topLevel && !before.has(block.id))
        .map(block => block.id as string);

    // 注释：挂在积木上的跟着那块积木，散着的记在新页上
    const loose: string[] = [];
    const copyComment = (comment: Any, blockId: string | null): string => {
        const id = uid();
        to.createComment(id, blockId, comment.text, comment.x, comment.y, comment.width, comment.height,
            comment.minimized);
        return id;
    };
    for (const block of blocks as Any[]) {
        const comment = block.comment ? from.comments?.[block.comment] : null;
        const twin = idMap[block.id] ? to.blocks.getBlock(idMap[block.id]) : null;
        if (twin) {
            // 副本里还留着原角色那条注释的 id，在这个角色里指不到东西
            twin.comment = comment ? copyComment(comment, twin.id) : null;
        }
    }
    for (const commentId of commentsOfFile(fromTargetId, fileId)) {
        const comment = from.comments?.[commentId];
        if (comment) {
            loose.push(copyComment(comment, null));
        }
    }

    // 页上的代码框，框住副本里对应的那几串
    const frames: string[] = [];
    if (from.frames && to.frames) {
        for (const frameId of framesOfFile(fromTargetId, fileId)) {
            const frame = from.frames.getFrame(frameId);
            if (!frame) {
                continue;
            }
            let id = uid();
            while (to.frames.getFrame(id)) {
                id = uid();
            }
            const made = {
                ...frame, id,
                blocks: ((frame.blocks ?? []) as string[]).map(blockId => idMap[blockId]).filter(Boolean)
            };
            to.frames.createFrame(made);
            engine.vm.runtime.emitTargetFramesChanged?.(toTargetId, ['add', id, made]);
            frames.push(id);
        }
    }
    if (arrived.length > 0 || loose.length > 0 || frames.length > 0) {
        claim(toTargetId, page, [...arrived, ...loose, ...frames]);
    }
    engine.vm.emitTargetsUpdate?.();
    return page;
};
