import {decodeGif} from '@/files/gifFrames';
import {engine, targetById} from '@/vm/engine';
import {storeAsset, type VmAsset} from '@/vm/upload';
import {mediaBytesOf, mediaKindOfCostume} from '@/vm/mediaCostume';
import {notifyTreeChanged} from '@/vm/tree';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n';
import {costumeChange} from './costumeHistory';

/**
 * 拆开一张 GIF 造型：每一帧变成一张普通的位图造型，排在它原来的位置上，原来那张让位。
 *
 * 和「取消编组」一个意思 —— 拆完就没有那个整体了，帧的延时也就没处放（造型没有时长）。
 * 整件事是造型列表上的一步，在造型窗口里按 Ctrl+Z 撤回来还是那张会动的造型。
 *
 * 帧一律存成两个像素一个舞台单位的 PNG（位图造型的标准）：原来一个像素一个单位的小动图
 * 用最近邻放大一倍，舞台上看到的大小不变。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const framePng = async (image: ImageData, scale: number): Promise<Uint8Array> => {
    const source = document.createElement('canvas');
    source.width = image.width;
    source.height = image.height;
    source.getContext('2d')?.putImageData(image, 0, 0);
    let canvas = source;
    if (scale !== 1) {
        canvas = document.createElement('canvas');
        canvas.width = image.width * scale;
        canvas.height = image.height * scale;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            throw new Error(t('浏览器无法提供画布'));
        }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    }
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => {
        if (value) {
            resolve(value);
        } else {
            reject(new Error(t('图片编码失败')));
        }
    }, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
};

/** 能不能拆：是一张 GIF 动图造型。 */
export const canSplitCostume = (costume: Any): boolean =>
    mediaKindOfCostume(costume) === 'gif' && Boolean(mediaBytesOf(costume));

/**
 * @param targetId 角色。
 * @param costumeId 要拆的那张造型。
 * @param selected 造型条上现在选中的下标（撤销时回到它）。
 * @returns 拆出了几张。
 */
export const splitGifCostume = async (targetId: string, costumeId: string, selected?: number): Promise<number> => {
    if (!canEdit('edit.costumes')) {
        throw new Error(t('没有编辑造型的权限'));
    }
    const target = targetById(targetId);
    const costume = (target?.getCostumes?.() ?? []).find((one: Any) => one.id === costumeId);
    const bytes = mediaBytesOf(costume);
    if (!target || !costume || !bytes || !canSplitCostume(costume)) {
        throw new Error(t('这张造型不是动图'));
    }
    const gif = decodeGif(bytes);
    if (gif.frames.length === 0) {
        throw new Error(t('GIF 没有可用的帧'));
    }
    const resolution: number = costume.bitmapResolution ?? 1;
    const scale = resolution === 1 ? 2 : 1;
    const centreX = (costume.rotationCenterX ?? gif.width / 2) * scale;
    const centreY = (costume.rotationCenterY ?? gif.height / 2) * scale;
    const digits = Math.max(2, String(gif.frames.length).length);
    // 先把帧都编好再动列表：编码要一会儿，中途失败不该留下拆了一半的造型
    const specs: VmAsset[] = [];
    for (let at = 0; at < gif.frames.length; at++) {
        // eslint-disable-next-line no-await-in-loop
        const png = await framePng(gif.frames[at].image, scale);
        specs.push({
            ...storeAsset(engine.storage.AssetType.ImageBitmap, 'png', png),
            name: `${String(costume.name)} ${String(at + 1).padStart(digits, '0')}`,
            bitmapResolution: resolution * scale,
            rotationCenterX: centreX,
            rotationCenterY: centreY
        });
    }
    if (targetById(targetId) !== target || target.getCostumeIndexById(costumeId) < 0) {
        throw new Error(t('造型已被删除'));
    }
    const folder = String(costume.folder ?? '');
    return costumeChange(targetId, t('拆分动图'), async () => {
        const made: string[] = [];
        for (const spec of specs) {
            const id = crypto.randomUUID();
            // eslint-disable-next-line no-await-in-loop
            await engine.vm.addCostume(spec.md5, {...spec, id, folder}, targetId);
            if (target.getCostumeIndexById(id) >= 0) {
                made.push(id);
            }
        }
        // 加进来的都在列表末尾：按顺序挪到原来那张后面
        made.forEach((id, i) => {
            const from = target.getCostumeIndexById(id);
            const to = target.getCostumeIndexById(costumeId) + 1 + i;
            if (from >= 0 && from !== to) {
                engine.vm.reorderCostume(targetId, from, to);
            }
        });
        const wearing = target.currentCostume === target.getCostumeIndexById(costumeId);
        const gone = target.getCostumeIndexById(costumeId);
        if (gone >= 0 && made.length > 0) {
            target.deleteCostume(gone);
            // 原来穿着的就是这张动图：换成它的第一帧，舞台上不跳到别的造型
            if (wearing) {
                target.setCostume(target.getCostumeIndexById(made[0]));
            }
        }
        engine.vm.runtime.emitProjectChanged();
        engine.vm.emitTargetsUpdate?.();
        notifyTreeChanged();
        return made.length;
    }, selected);
};
