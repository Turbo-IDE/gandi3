import type {GifDocument} from '@/files/gifFrames';
import {engine, targetById} from '@/vm/engine';
import {storeAsset, type VmAsset} from '@/vm/upload';
import {canEdit} from '@/collab/session';
import {holdProblem, listFolders, notifyTreeChanged} from '@/vm/tree';
import {push} from '@/panels/sprites/treeUndo';
import {t} from '@/i18n';

const pngBytes = async (image: ImageData): Promise<Uint8Array> => {
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(t('浏览器无法提供画布'));
    ctx.putImageData(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => {
        if (value) resolve(value); else reject(new Error(t('图片编码失败')));
    }, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
};

/** Explicit conversion only: PNG costumes are independent copies; the GIF stays untouched. */
export const createGifFrameCostumes = async ({snapshot, targetId, baseName, indices, isCurrent, folder}: {
    snapshot: GifDocument; targetId: string; baseName: string; indices?: number[]; isCurrent: () => boolean; folder?: string;
}): Promise<string[]> => {
    const target = targetById(targetId);
    const checkTarget = (): void => {
        if (!canEdit('edit.costumes')) throw new Error(t('没有编辑造型的权限'));
        if (!target || targetById(targetId) !== target) throw new Error(t('角色已不存在'));
    };
    const checkPlace = (): void => {
        checkTarget();
        if (folder !== undefined) {
            if (folder && !listFolders(targetId).includes(folder)) throw new Error(t('文件夹已不存在'));
            const problem = holdProblem(targetId, folder, 'costume');
            if (problem) throw new Error(problem);
        }
    };
    const check = (): void => {
        checkPlace();
        if (!isCurrent()) throw new Error(t('文件已不存在'));
    };
    check();
    const frames = indices ?? snapshot.frames.map((_, at) => at);
    if (!frames.length || frames.some(at => !Number.isInteger(at) || at < 0 || at >= snapshot.frames.length)) {
        throw new Error(t('GIF 没有可用的帧'));
    }
    const specs: VmAsset[] = [];
    for (const at of frames) {
        check();
        const image = snapshot.frames[at].image;
        if (image.width !== snapshot.width || image.height !== snapshot.height) throw new Error(t('GIF 帧尺寸不一致'));
        // eslint-disable-next-line no-await-in-loop
        const bytes = await pngBytes(image);
        check();
        specs.push({...storeAsset(engine.storage.AssetType.ImageBitmap, 'png', bytes),
            ...(folder === undefined ? {} : {folder}),
            name: `${baseName} ${String(at + 1).padStart(3, '0')}`, bitmapResolution: 2,
            rotationCenterX: image.width / 2, rotationCenterY: image.height / 2});
    }
    let ids: string[] = [];
    const remove = (owned: string[]): void => {
        if (targetById(targetId) !== target) return;
        for (const id of [...owned].reverse()) {
            const at = target.getCostumes().findIndex((costume: {id: string}) => costume.id === id);
            if (at >= 0) target.deleteCostume(at);
        }
        engine.vm.emitTargetsUpdate?.(); notifyTreeChanged();
    };
    const add = async (validate: () => void): Promise<string[]> => {
        const owned: string[] = [];
        try {
            for (const spec of specs) {
                validate();
                const id = crypto.randomUUID();
                // IDs survive loadCostume; track only our IDs, never a concurrent collaborator's addition.
                owned.push(id);
                const guard = Object.assign(validate, {committed: (): void => {}});
                // eslint-disable-next-line no-await-in-loop
                await engine.vm.addCostume(spec.md5, {...spec, id}, targetId, undefined, false, {commitGuard: guard});
                validate();
                if (!target.getCostumes().some((costume: {id: string}) => costume.id === id)) throw new Error(t('无法添加 {name}', {name: spec.name}));
            }
            engine.vm.emitTargetsUpdate?.(); notifyTreeChanged();
            return owned;
        } catch (error) { remove(owned); throw error; }
    };
    ids = await add(check);
    push({label: t('创建 {n} 张图片', {n: ids.length}), canRun: () => canEdit('edit.costumes') && targetById(targetId) === target,
        undo: () => { checkTarget(); remove(ids); },
        redo: async () => { ids = await add(checkPlace); }});
    return ids;
};

/** Owned GIFs go to their sprite; root/stage files use the target captured at click time. */
export const gifCostumeDestination = (owner: string | undefined): string | null => {
    const owned = owner ? targetById(owner) : null;
    return owned && !owned.isStage ? owned.id : engine.vm.editingTarget?.id ?? null;
};
