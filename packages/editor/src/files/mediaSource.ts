import {getFileById, readFileBytes, writeFileBytesById, type GandiFile} from './gandiFiles';
import {engine, targetById} from '@/vm/engine';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n';

/**
 * 造型窗口「正在改的那个图片文件」可以是两种东西：
 *
 *   - 作品里的一个文件（id 就是文件 id）；
 *   - 角色的一张 GIF 造型（id 形如 `costume:<角色 id>/<造型 id>`）。
 *
 * 帧编辑（GIF 时间轴、逐帧改、补间、存回去）只认「一个 id、读得出字节、写得回字节」，
 * 所以给造型套一层文件的样子，两种来源走同一套编辑器。读写在这里分叉：文件走 gandiFiles，
 * 造型走 VM 的 updateCostumeMediaById（字节原样换掉，舞台上那张皮肤跟着换）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PREFIX = 'costume:';

export interface CostumeRef {
    targetId: string;
    costumeId: string;
}

/** 文件的样子，多一个「其实是哪张造型」。 */
export interface MediaFile extends GandiFile {
    costume?: CostumeRef;
}

export const costumeSourceId = (targetId: string, costumeId: string): string =>
    `${PREFIX}${encodeURIComponent(targetId)}/${encodeURIComponent(costumeId)}`;

export const costumeOfSource = (id: string | null | undefined): CostumeRef | null => {
    if (!id || !id.startsWith(PREFIX)) {
        return null;
    }
    const [targetId, costumeId] = id.slice(PREFIX.length).split('/').map(decodeURIComponent);
    return targetId && costumeId ? {targetId, costumeId} : null;
};

const costumeRecord = (ref: CostumeRef): {target: Any; costume: Any} | null => {
    const target = targetById(ref.targetId);
    const costume = (target?.getCostumes?.() ?? []).find((one: Any) => one.id === ref.costumeId);
    return target && costume ? {target, costume} : null;
};

export const mediaFileOf = (id: string): MediaFile | null => {
    const ref = costumeOfSource(id);
    if (!ref) {
        return getFileById(id);
    }
    const found = costumeRecord(ref);
    if (!found) {
        return null;
    }
    const {target, costume} = found;
    const dataFormat = String(costume.dataFormat ?? '').toLowerCase();
    const name = String(costume.name ?? '');
    return {
        id,
        name,
        fileName: `${name}.${dataFormat}`,
        path: `${String(target.getName?.() ?? '')}/${name}`,
        kind: 'File',
        dataFormat,
        size: costume.asset?.data?.length ?? 0,
        owner: ref.targetId,
        folder: String(costume.folder ?? ''),
        costume: ref
    };
};

/** 同一份内容每次返回同一个数组对象：调用方拿它比「是不是还是我读的那一份」。 */
export const readMediaBytes = (id: string): Uint8Array | null => {
    const ref = costumeOfSource(id);
    if (!ref) {
        return readFileBytes(id);
    }
    return costumeRecord(ref)?.costume.asset?.data ?? null;
};

export const writeMediaBytes = (id: string, bytes: Uint8Array): void => {
    const ref = costumeOfSource(id);
    if (!ref) {
        writeFileBytesById(id, bytes);
        return;
    }
    if (!canEdit('edit.costumes')) {
        throw new Error(t('没有编辑造型的权限'));
    }
    const found = costumeRecord(ref);
    if (!found) {
        throw new Error(t('造型已被删除'));
    }
    const {costume} = found;
    engine.vm.updateCostumeMediaById(
        ref.targetId, ref.costumeId, bytes, String(costume.dataFormat),
        costume.rotationCenterX, costume.rotationCenterY, costume.bitmapResolution ?? 1
    );
};

/** 改这个来源要的权限：文件是「编辑代码文件」，造型是「编辑造型」。 */
export const canEditMedia = (id: string): boolean =>
    canEdit(costumeOfSource(id) ? 'edit.costumes' : 'edit.code');
