import {getParticleSnapshot, openParticleEditor, particleController} from '@/particles/store';
import type {EntryView} from './useLibrary';

/**
 * 粒子效果在资源库里的投影。
 *
 * 粒子效果不是库条目：它存在粒子扩展的作品配置里，和代码片段投影 Gandi 文件是一个道理 ——
 * 库只是把它们列出来，改名、删除、打开都转给粒子那边（控制器名字带 Effect 的那组接口）。
 * 内置模板不进库：它们不是这个作品的东西，在粒子编辑器的第一屏里照着新建。
 */

const PREFIX = 'particle:';

export const isParticleEntryId = (id: string): boolean => id.startsWith(PREFIX);

/** 库条目 id → 粒子资源 id。 */
export const particleIdOf = (entryId: string): string => entryId.slice(PREFIX.length);

/**
 * 引用数见 particleUseCount。和图片、声音的引用数同一个意思：0 就是「未使用」，瓦片变暗。
 */
export const particleEntries = (): EntryView[] => {
    const assets = getParticleSnapshot().assets;
    if (assets.length === 0) {
        return [];
    }
    // 一次扫完全部效果（逐个问是「效果数 × 全部积木」，#349）；老的粒子包没有这个接口，退回逐个问
    let counts: Map<string, number> | null = null;
    try {
        counts = particleController()?.effectUseCounts?.() ?? null;
    } catch {
        counts = null;
    }
    return assets.map(a => toEntry(a, counts ? counts.get(a.id) ?? 0 : particleUseCount(`${PREFIX}${a.id}`)));
};

/**
 * 一个效果有几处在用：挂着它的角色 + 场景里摆的 + 积木里用了它的角色。
 * 只数挂在角色身上的话，摆在场景里的「下雪」、只在积木里放的「爆炸」都显示 0，会被当成没用到删掉。
 */
export const particleUseCount = (entryId: string): number => {
    try {
        const c = particleController();
        const u = c?.effectUsage?.(particleIdOf(entryId));
        if (u) {
            return (u.sprites?.length ?? 0) + (Number(u.scene) || 0) + (u.blocks?.length ?? 0);
        }
        return c?.rigAssetCounts?.()?.get(particleIdOf(entryId)) ?? 0;
    } catch {
        return 0;
    }
};

const toEntry = (a: ReturnType<typeof getParticleSnapshot>['assets'][number], uses: number): EntryView => ({
    id: `${PREFIX}${a.id}`,
    name: a.name,
    folder: '',
    type: 'particle',
    assetId: a.id,
    dataFormat: '',
    md5ext: '',
    meta: {emitters: a.layers.length, rev: a.rev},
    uses,
    size: 0,
    pending: false,
    broken: false
});

export const renameParticleEntry = (entryId: string, name: string): boolean =>
    Boolean(particleController()?.renameEffect?.(particleIdOf(entryId), name));

export const deleteParticleEntry = (entryId: string): boolean =>
    Boolean(particleController()?.deleteEffect?.(particleIdOf(entryId)));

/** 几个角色挂着它（删除确认里说一声）。 */
export const particleUsers = (entryId: string): {name: string; count: number}[] => {
    try {
        return particleController()?.effectUsage?.(particleIdOf(entryId))?.sprites ?? [];
    } catch {
        return [];
    }
};

export const duplicateParticleEntry = (entryId: string): string | null => {
    try {
        return particleController()?.duplicateEffect?.(particleIdOf(entryId)) ?? null;
    } catch {
        return null;
    }
};

interface DockLike {
    openBeside: (panel: string, beside: string, opts?: {activate?: boolean}) => void;
}

export const openParticleEntry = (entryId: string, dock: DockLike | null): void => {
    openParticleEditor(particleIdOf(entryId), dock);
};

/** 缩略图：粒子扩展离屏画一张静帧（按效果的版本号缓存）。 */
export const particleThumb = (entry: EntryView, size = 96): Promise<string> | null => {
    const c = particleController();
    const effect = c?.effect?.(entry.assetId);
    if (!c?.thumbnail || !effect) {
        return null;
    }
    try {
        return Promise.resolve(c.thumbnail(effect, size));
    } catch {
        return null;
    }
};
