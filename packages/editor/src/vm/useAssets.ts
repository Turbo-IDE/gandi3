import {useCallback, useEffect, useState} from 'react';
import {engine, targetById} from './engine';
import {displayName} from './displayName';

export interface CostumeItem {
    index: number;
    /** 显示名：运行名去掉导入的老前缀（`A//1` → `1`），见 vm/displayName；文件夹是单独的 folder 字段。 */
    name: string;
    /** 运行名（VM 里的 name），脚本引用的就是它；引擎存档的键用它拼（costumeKey）。 */
    rawName: string;
    /** 所在文件夹（路径 / 分隔），空串是造型条的根。 */
    folder: string;
    /**
     * 造型的素材（scratch-storage 的 Asset）。缩略图拿它交给 vm/assetThumbs 的 AssetThumb 去缩，
     * 要原图的（洋葱皮）自己 encodeDataURI。画板保存会换一个新对象，所以也拿它判「图变了没」。
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    asset: any | null;
    /** 造型对象的 id（sb3 里的那个）；老对象没有时 null。 */
    id: string | null;
    /** 资源库条目；没建库（打包模式）时 null。 */
    libraryId: string | null;
}

export interface SoundItem {
    index: number;
    /** 显示名，见 CostumeItem.name。 */
    name: string;
    rawName: string;
    sampleCount: number;
    rate: number;
    /** 声音对象的 id（`sound.id`，不是 soundBank 的播放器 id）。 */
    id: string | null;
    libraryId: string | null;
}

/*
 * 上一次交出去的列表：逐项（index, name, md5, id, libraryId）都一样就还给同一个数组。
 * 下游（造型树、时间轴）拿引用做 memo 和 effect 依赖，数组一换整棵重画。
 */
const lastCostumes = new Map<string, CostumeItem[]>();
const lastSounds = new Map<string, SoundItem[]>();

const sameCostumes = (a: CostumeItem[], b: CostumeItem[]): boolean =>
    a.length === b.length && a.every((x, i) => {
        const y = b[i];
        return x.index === y.index && x.rawName === y.rawName && x.folder === y.folder && x.asset === y.asset && x.id === y.id &&
            x.libraryId === y.libraryId;
    });

const sameSounds = (a: SoundItem[], b: SoundItem[]): boolean =>
    a.length === b.length && a.every((x, i) => {
        const y = b[i];
        return x.index === y.index && x.rawName === y.rawName && x.sampleCount === y.sampleCount && x.rate === y.rate &&
            x.id === y.id && x.libraryId === y.libraryId;
    });

/**
 * 现在这个角色有哪些造型 —— 直接问 VM，同步的。
 *
 * 单独拎出来是因为它要被当成 useState 的初始值用：造型本来就已经在内存里了，
 * 「先给一个空数组、等 effect 跑完再填上」纯粹是 hook 写法带出来的一帧假象，
 * 而下游（画板）把「空数组」读成了「这个角色还没有造型」。不知道和没有是两回事，
 * 这里干脆不让「不知道」这个状态存在。
 */
const readCostumes = (targetId: string | null): CostumeItem[] => {
    if (!targetId) {
        return [];
    }
    const target = targetById(targetId);
    if (!target) {
        return [];
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list: CostumeItem[] = target.getCostumes().map((c: any, index: number) => ({
        index,
        name: displayName(c.name),
        rawName: c.name,
        folder: typeof c.folder === 'string' ? c.folder : '',
        asset: c.asset ?? null,
        id: typeof c.id === 'string' ? c.id : null,
        libraryId: typeof c.libraryId === 'string' ? c.libraryId : null
    }));
    const was = lastCostumes.get(targetId);
    if (was && sameCostumes(was, list)) {
        return was;
    }
    lastCostumes.set(targetId, list);
    return list;
};

/**
 * One sprite's costumes, kept current.
 *
 * Assets can change because of something happening in another panel -- a
 * costume dragged in from a second sprite's costume list, most of all -- so
 * this watches the VM rather than reading once.
 *
 * 第一帧就是真的：初始值同步读 VM，换角色那一帧也当场重读（见 readCostumes）。
 * 列表没变（同一个数组引用）就不 setState，角色跑动时这里一次渲染都不触发。
 */
export const useCostumes = (targetId: string | null): CostumeItem[] => {
    const [items, setItems] = useState<{targetId: string | null; list: CostumeItem[]}>(
        () => ({targetId, list: readCostumes(targetId)})
    );

    const refresh = useCallback(() => {
        const list = readCostumes(targetId);
        setItems(was => (was.targetId === targetId && was.list === list ? was : {targetId, list}));
    }, [targetId]);

    useEffect(() => {
        refresh();
        // targetsUpdate covers costume adds and removes; it is what the sprite
        // pane already listens to, and it fires for every target.
        engine.vm.on('targetsUpdate', refresh);
        return () => {
            engine.vm.off('targetsUpdate', refresh);
        };
    }, [refresh]);

    /*
     * 角色刚换过、effect 还没跑：这一帧就按新角色算，别把上一个角色的造型交出去。
     *
     * effect 紧接着会把同样的结果落进 state，所以最多多算一次 —— 换角色才发生，
     * 不是每次渲染。
     */
    return items.targetId === targetId ? items.list : readCostumes(targetId);
};

/** 同上，声音也是同步读，理由见 readCostumes。 */
const readSounds = (targetId: string | null): SoundItem[] => {
    if (!targetId) {
        return [];
    }
    const target = targetById(targetId);
    if (!target) {
        return [];
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list: SoundItem[] = target.getSounds().map((s: any, index: number) => ({
        index,
        name: displayName(s.name),
        rawName: s.name,
        sampleCount: s.sampleCount ?? 0,
        rate: s.rate ?? 0,
        id: typeof s.id === 'string' ? s.id : null,
        libraryId: typeof s.libraryId === 'string' ? s.libraryId : null
    }));
    const was = lastSounds.get(targetId);
    if (was && sameSounds(was, list)) {
        return was;
    }
    lastSounds.set(targetId, list);
    return list;
};

/** The same, for sounds. */
export const useSounds = (targetId: string | null): SoundItem[] => {
    const [items, setItems] = useState<{targetId: string | null; list: SoundItem[]}>(
        () => ({targetId, list: readSounds(targetId)})
    );

    const refresh = useCallback(() => {
        const list = readSounds(targetId);
        setItems(was => (was.targetId === targetId && was.list === list ? was : {targetId, list}));
    }, [targetId]);

    useEffect(() => {
        refresh();
        engine.vm.on('targetsUpdate', refresh);
        return () => {
            engine.vm.off('targetsUpdate', refresh);
        };
    }, [refresh]);

    // 换角色那一帧就按新角色算，同 useCostumes。
    return items.targetId === targetId ? items.list : readSounds(targetId);
};
