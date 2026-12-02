import {engine} from '@/vm/engine';
import {storeAsset} from '@/vm/upload';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {putTrash, getTrash, dropTrash, type AssetMeta, type TrashKind} from './store';

/**
 * 把要删的东西收进回收站，以及把它放回去。
 *
 * 这一层只管「怎么把一个角色 / 造型 / 声音变成一堆字节，再变回来」，存哪儿是
 * {@link ./store} 的事。
 *
 * ## 收的时机
 *
 * **删之前**。角色靠 `vm.exportSprite` 打包，那要求它还在作品里；造型和声音的字节
 * 也只有在它还挂在角色身上时拿得到。所以每一条删除路径都是「先收，收完再删」，
 * 收不下来也照删 —— 用户按的是删除，回收站坏了不该把删除也卡住。
 *
 * ## 放回去
 *
 * 角色走 `vm.addSprite(.sprite3)`，和「上传角色」同一条路：脚本、造型、声音、变量
 * 全在那个包里，回来的是完整的一个角色。重名由 VM 自己改（「角色1」→「角色2」）。
 *
 * 造型和声音要有个落点。原来那个角色还在就放回它身上，不在了就放到当前正在编辑的
 * 角色上，并且说一声 —— 悄悄放到别处比放不回去更让人困惑。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 休眠场景的角色不在 runtime.targets 里：有场景管理器就按「任一场景」找，exportSprite 对它们同样能导出。 */
const targetById = (id: string): Any => {
    const {runtime} = engine.vm;
    return runtime.scenes?.getTargetInAnyScene?.(id) ?? runtime.getTargetById(id);
};

/** 资源的字节。没加载出来的（只有 md5 的那种）拿不到，返回 null。 */
const bytesOf = (asset: Any): Uint8Array | null => {
    const data = asset?.asset?.data ?? asset?.data;
    return data instanceof Uint8Array ? data : null;
};

/**
 * 记下一个要删的角色。
 *
 * @param targetId 角色 id。
 * @return 收进去了没有。
 */
export const rememberSprite = async (targetId: string): Promise<boolean> => {
    const target = targetById(targetId);
    if (!target || target.isStage) {
        return false;
    }
    try {
        const blob: Blob = await engine.vm.exportSprite(targetId);
        // 小图用它此刻的造型，列表里一眼能认出是哪个角色
        const costume = target.getCostumes?.()[target.currentCostume ?? 0];
        const thumb = bytesOf(costume);
        await putTrash({
            kind: 'sprite',
            name: target.getName?.() ?? t('角色'),
            at: Date.now(),
            from: null,
            blob,
            meta: null,
            thumb: thumb ? new Blob([thumb as BlobPart], {type: mimeOf(costume?.dataFormat)}) : null,
            size: blob.size
        });
        return true;
    } catch (err) {
        console.warn('[trash] 收角色失败', err);
        return false;
    }
};

const mimeOf = (dataFormat?: string): string => {
    switch (dataFormat) {
    case 'svg': return 'image/svg+xml';
    case 'png': return 'image/png';
    case 'jpg': case 'jpeg': return 'image/jpeg';
    case 'wav': return 'audio/wav';
    case 'mp3': return 'audio/mpeg';
    default: return 'application/octet-stream';
    }
};

/**
 * 记下一个要删的造型或声音。
 *
 * @param targetId 它挂在哪个角色身上。
 * @param kind 造型还是声音。
 * @param index 在那个角色里的序号。
 * @return 收进去了没有。
 */
export const rememberAsset = async (
    targetId: string, kind: 'costume' | 'sound', index: number
): Promise<boolean> => {
    const target = targetById(targetId);
    if (!target) {
        return false;
    }
    const item = kind === 'costume'
        ? target.getCostumes?.()[index]
        : target.getSounds?.()[index];
    const bytes = bytesOf(item);
    if (!item || !bytes) {
        return false;
    }
    const dataFormat = String(item.dataFormat ?? (kind === 'costume' ? 'png' : 'wav'));
    const meta: AssetMeta = {dataFormat};
    if (item.folder) {
        meta.folder = item.folder;
    }
    if (kind === 'costume') {
        meta.bitmapResolution = item.bitmapResolution;
        meta.rotationCenterX = item.rotationCenterX;
        meta.rotationCenterY = item.rotationCenterY;
    } else {
        meta.rate = item.rate;
        meta.sampleCount = item.sampleCount;
    }
    const blob = new Blob([bytes as BlobPart], {type: mimeOf(dataFormat)});
    try {
        await putTrash({
            kind,
            name: String(item.name ?? (kind === 'costume' ? t('造型') : t('声音'))),
            at: Date.now(),
            from: {targetId, targetName: target.getName?.() ?? ''},
            blob,
            meta,
            thumb: kind === 'costume' ? blob : null,
            size: blob.size
        });
        return true;
    } catch (err) {
        console.warn('[trash] 收资源失败', err);
        return false;
    }
};

/* --- 放回去 ------------------------------------------------------------ */

const assetTypeFor = (kind: TrashKind, dataFormat: string): Any => {
    const {AssetType} = engine.storage;
    if (kind === 'sound') {
        return AssetType.Sound;
    }
    return dataFormat === 'svg' ? AssetType.ImageVector : AssetType.ImageBitmap;
};

/**
 * 把回收站里的一条放回作品里。
 *
 * @param id 回收站里的那条。
 * @param opt 造型 / 声音落到哪个角色；不给就按记下来的那个，它没了就用当前编辑的。
 * @return 放到哪个角色上了（角色这一类返回 null），失败时抛。
 */
export const restoreTrash = async (
    id: string, opt: {targetId?: string} = {}
): Promise<{intoName: string | null; moved: boolean}> => {
    const item = await getTrash(id);
    if (!item) {
        throw new Error(t('该项目已不在回收站中'));
    }
    if (item.kind === 'sprite') {
        await engine.vm.addSprite(await item.blob.arrayBuffer());
        await dropTrash(id);
        return {intoName: null, moved: false};
    }

    const wanted = opt.targetId ?? item.from?.targetId ?? '';
    const back = (wanted && targetById(wanted)) || engine.vm.editingTarget;
    if (!back) {
        throw new Error(t('没有可放回的角色'));
    }
    const moved = back.id !== (item.from?.targetId ?? back.id);
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    const dataFormat = item.meta?.dataFormat ?? (item.kind === 'costume' ? 'png' : 'wav');
    const vmAsset = storeAsset(assetTypeFor(item.kind, dataFormat), dataFormat, bytes) as Any;
    vmAsset.name = item.name;
    // 放回原来的角色才回原来的文件夹：别的角色里没有这个文件夹
    // 原来在根下的写明空串，否则 VM 会按「没说放哪」放进默认文件夹
    if (!moved) {
        vmAsset.folder = item.meta?.folder ?? '';
    }
    if (item.kind === 'costume') {
        vmAsset.bitmapResolution = item.meta?.bitmapResolution;
        vmAsset.rotationCenterX = item.meta?.rotationCenterX;
        vmAsset.rotationCenterY = item.meta?.rotationCenterY;
        await engine.vm.addCostume(vmAsset.md5, vmAsset, back.id);
    } else {
        vmAsset.rate = item.meta?.rate;
        vmAsset.sampleCount = item.meta?.sampleCount;
        await engine.vm.addSound(vmAsset, back.id);
    }
    await dropTrash(id);
    return {intoName: back.getName?.() ?? '', moved};
};

/** 还原并说一声，界面按钮直接用这个。 */
export const restoreAndTell = async (id: string, name: string): Promise<void> => {
    try {
        const {intoName, moved} = await restoreTrash(id);
        if (moved && intoName) {
            toast.info(t('原角色已不存在，「{name}」已放回「{into}」',
                {name, into: intoName}));
        } else {
            toast.success(t('已还原「{name}」', {name}));
        }
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
    }
};
