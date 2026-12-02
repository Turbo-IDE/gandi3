import type {GifDocument} from '@/files/gifFrames';
import {createFile, currentFiles, freeName, type GandiFile} from '@/files/gandiFiles';
import {canEditMedia, costumeOfSource, mediaFileOf} from '@/files/mediaSource';
import {engine} from '@/vm/engine';
import {storeAsset} from '@/vm/upload';
import {t} from '@/i18n';
import {recordGifWebm} from './exportGifWebm';

/**
 * Save a rendered GIF snapshot next to its source, never overwrite the GIF.
 * 来源是作品里的文件就存成同一处的 .webm 文件；来源是角色的一张 GIF 造型就加成同一个角色的
 * 一张视频造型（舞台上直接能播）。
 */
export const saveGifWebmProject = async (
    sourceId: string, snapshot: GifDocument, signal: AbortSignal, isCurrent: () => boolean
): Promise<GandiFile> => {
    const check = (): void => {
        if (signal.aborted) throw signal.reason;
        if (!isCurrent() || !mediaFileOf(sourceId)) throw new Error(t('文件已不存在'));
        if (!canEditMedia(sourceId)) throw new Error(t('没有编辑权限'));
    };
    check();
    const blob = await recordGifWebm(snapshot, signal);
    check();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Reading the Blob is asynchronous too: source/permissions may have changed.
    check();
    const source = mediaFileOf(sourceId)!;
    const costume = costumeOfSource(sourceId);
    if (costume) {
        const spec = storeAsset(engine.storage.AssetType.ImageBitmap, 'webm', bytes);
        spec.name = source.name;
        spec.bitmapResolution = snapshot.width <= engine.stageWidth && snapshot.height <= engine.stageHeight ? 1 : 2;
        spec.rotationCenterX = snapshot.width / 2;
        spec.rotationCenterY = snapshot.height / 2;
        await engine.vm.addCostume(spec.md5, spec, costume.targetId);
        return {...source, fileName: `${source.name}.webm`, dataFormat: 'webm'};
    }
    const name = freeName(source.name, 'webm', currentFiles(), source);
    return createFile(name, 'File', bytes, source, 'webm');
};
