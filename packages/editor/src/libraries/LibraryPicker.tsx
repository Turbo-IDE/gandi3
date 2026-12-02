import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LibraryItem, prefetchLibraryItem, thumbnailFallbackUrl, thumbnailUrl} from './index';
import {catalogueBytes, playPreview, previewKey, stopPreview, waveOf, cachedWave} from './preview';
import type {Thumb} from '@/sound2/render/thumb';
import {toast} from '@/ui/toast';
import searchIcon from '@/ui/icons/search.svg';
import './picker.css';
import {t as i18nT, tm} from '@/i18n';

/** 鼠标停多久才试听。扫过一整排时不该一路乱响，停下来才是「想听这一条」。 */
const HOVER_MS = 180;

/**
 * 分类标签：目录里的标签是英文原词，界面上只给这张表里有的。
 *
 * 目录里的标签混着画师名（alex eben meyer、ipzy）和同义词（alphabet / letters、nonbinary /
 * non-binary），按出现次数直接取前几个，一排里就会冒出几个人名、几个译不了的词（#539）。
 * 这张表是四个目录里常用的分类，按次数排序后取前 14 个（不到 3 条的不列）；搜索仍然认目录里
 * 所有的原词，也认这里的译名。
 * 语境「素材标签」是为了不和积木分类撞键（运动 = Motion、游戏 = Game 已另有译文）。
 */
const TAG_LABELS = new Map<string, string>(Object.entries({
    animals: tm('动物', '素材标签'),
    people: tm('人物', '素材标签'),
    fantasy: tm('奇幻', '素材标签'),
    letters: tm('字母', '素材标签'),
    dance: tm('舞蹈', '素材标签'),
    sports: tm('运动', '素材标签'),
    food: tm('食物', '素材标签'),
    things: tm('物品', '素材标签'),
    flying: tm('飞行', '素材标签'),
    fashion: tm('时尚', '素材标签'),
    emotions: tm('表情', '素材标签'),
    underwater: tm('水下', '素材标签'),
    space: tm('太空', '素材标签'),
    music: tm('音乐', '素材标签'),
    outdoors: tm('户外', '素材标签'),
    indoors: tm('室内', '素材标签'),
    nature: tm('自然', '素材标签'),
    city: tm('城市', '素材标签'),
    patterns: tm('图案', '素材标签'),
    effects: tm('效果', '素材标签'),
    instruments: tm('乐器', '素材标签'),
    notes: tm('音符', '素材标签'),
    loops: tm('可循环', '素材标签'),
    electronic: tm('电子', '素材标签'),
    percussion: tm('打击乐', '素材标签'),
    drums: tm('鼓', '素材标签'),
    human: tm('人类', '素材标签'),
    voice: tm('人声', '素材标签'),
    wacky: tm('古怪', '素材标签'),
    games: tm('游戏', '素材标签'),
    cartoon: tm('卡通', '素材标签'),
    hiphop: tm('嘻哈', '素材标签'),
    transportation: tm('交通', '素材标签'),
    ambience: tm('环境', '素材标签')
}));

const tagLabel = (tag: string): string => i18nT(TAG_LABELS.get(tag) ?? tag);

/**
 * A thumbnail the mirror does not have, retried against Scratch's own host.
 *
 * Storage gets this fallback for nothing -- it is a list of stores tried in
 * order -- but a thumbnail is an `img`, which has one source and an `error`
 * event.  Retrying once and then giving up is the point of the flag: without
 * it, a picture neither host has swaps its source forever.
 */
const onThumbnailError = (item: LibraryItem) =>
    (e: React.SyntheticEvent<HTMLImageElement>): void => {
        const img = e.currentTarget;
        if (img.dataset.retried) {
            return;
        }
        img.dataset.retried = 'yes';
        img.src = thumbnailFallbackUrl(item);
    };

/**
 * 声音瓦片上的波形：瓦片进入视野才去算（见 preview 的 `waveOf`），算出来之前、
 * 或者这条声音解不出来时，还是那个音符。
 */
const SoundWave: React.FC<{item: LibraryItem}> = ({item}) => {
    const holder = useRef<HTMLSpanElement>(null);
    const [thumb, setThumb] = useState<Thumb | null>(() => cachedWave(item) ?? null);

    useEffect(() => {
        const node = holder.current;
        if (thumb || !node) {
            return undefined;
        }
        let gone = false;
        let seen = false;
        const watch = new IntersectionObserver(entries => {
            seen = entries.some(one => one.isIntersecting);
            if (seen) {
                watch.disconnect();
                void waveOf(item, () => gone).then(found => {
                    if (!gone && found) {
                        setThumb(found);
                    }
                });
            }
        });
        watch.observe(node);
        return () => {
            gone = true;
            watch.disconnect();
        };
    }, [item, thumb]);

    const d = useMemo(() => {
        if (!thumb) {
            return '';
        }
        const scale = thumb.peak > 0 ? 14 / thumb.peak : 0;
        let path = '';
        for (let i = 0; i < thumb.min.length; i++) {
            let top = 16 - (thumb.max[i] * scale);
            let bottom = 16 - (thumb.min[i] * scale);
            if (bottom - top < 1) {
                top = 15.5;
                bottom = 16.5;
            }
            path += `M${i + 0.5} ${top.toFixed(1)}V${bottom.toFixed(1)}`;
        }
        return path;
    }, [thumb]);

    return (
        <span ref={holder} className="picker-wave-slot">
            {thumb ? (
                <svg className="picker-wave" viewBox={`0 0 ${thumb.min.length} 32`} preserveAspectRatio="none" aria-hidden="true">
                    <path d={d} vectorEffect="non-scaling-stroke" />
                </svg>
            ) : <span className="picker-note">{'♪'}</span>}
        </span>
    );
};

/**
 * 这一批是不是声音。
 *
 * 从条目自己看出来，而不是让六处调用方各传一个开关：声音目录的条目带采样率，造型和
 * 背景带旋转中心，角色带一整串造型。少一个开关，就少一处「忘了传」—— 角色面板那条路
 * 原本就忘了说「声音没有缩略图」，于是一格格地去拉根本不存在的图。
 */
const isSoundCatalogue = (items: LibraryItem[]): boolean =>
    items.length > 0 && typeof items[0].rate === 'number' && !items[0].costumes;

/**
 * Choosing a sprite, costume, backdrop or sound from the stock library.
 *
 * One chooser for all four, because they differ only in what a tile shows: the
 * catalogues are the same shape and so is the act of picking from them.
 *
 * Tags come from the items themselves rather than a list written here, so a
 * catalogue that gains a category gains a filter for it.
 *
 * It is drawn into the page rather than into the panel that opened it.  A panel
 * here can be a narrow column or a small floating window, and a chooser that
 * filled it would be unreadable -- which is exactly what happened when this was
 * a box inside the panel.  Being its own layer also means it can come up with
 * an animation of its own instead of shoving the panel's contents aside.
 */
const LibraryPicker: React.FC<{
    title: string;
    items: LibraryItem[];
    /** Sounds have no picture worth showing; 不传就按目录自己判断。 */
    showThumbnails?: boolean;
    /** 可以返回 Promise：`keepOpen` 时等它落地再说「已加入资源库」。 */
    onPick: (item: LibraryItem) => void | Promise<unknown>;
    onClose: () => void;
    /**
     * 选中之后不关。
     *
     * 往资源库里导素材是「连点几个」的事，每点一个就关一次，第二个还要重新打开、
     * 重新搜。给角色加造型仍是选一个就走，那条路不传这个。
     */
    keepOpen?: boolean;
}> = ({title, items, showThumbnails, onPick, onClose, keepOpen = false}) => {
    const [query, setQuery] = useState('');
    const [tag, setTag] = useState<string | null>(null);

    const sounds = useMemo(() => isSoundCatalogue(items), [items]);
    const withArt = showThumbnails ?? !sounds;

    /*
     * 试听：正在响（或正在下）的是哪一条。
     *
     * 'loading' 是必要的一态 —— 素材是现取的，第一次听一条要等网络，没有这个态的话
     * 从按下到出声中间那一截就是「点了没反应」。
     */
    const [preview, setPreview] = useState<{key: string; state: 'loading' | 'playing'} | null>(null);
    /*
     * 同一份信息的 ref。
     *
     * 鼠标移开要问「我正在听的就是这一条吗」，而那是个事件回调，读 state 读到的是上一次
     * 渲染那份；写在 `setPreview` 的更新函数里又等于往纯函数里塞副作用（严格模式会跑两遍）。
     */
    const playing = useRef<string | null>(null);
    /** 悬停等待中的那个定时器。 */
    const hover = useRef<number | null>(null);
    /** 已经报过「放不出来」的，一条只烦一次。 */
    const warned = useRef(new Set<string>());

    const cancelHover = useCallback(() => {
        if (hover.current !== null) {
            window.clearTimeout(hover.current);
            hover.current = null;
        }
    }, []);

    const stopPlay = useCallback(() => {
        cancelHover();
        playing.current = null;
        stopPreview();
        setPreview(null);
    }, [cancelHover]);

    /** 这一次试听已经不是当下这一条了（被抢掉、或者早就停了）。 */
    const done = useCallback((key: string) => {
        if (playing.current !== key) {
            return;
        }
        playing.current = null;
        setPreview(now => (now && now.key === key ? null : now));
    }, []);

    const startPlay = useCallback((item: LibraryItem) => {
        const key = previewKey(item);
        cancelHover();
        playing.current = key;
        setPreview({key, state: 'loading'});
        // 自然放完：手可能还停在这一条上，但它已经不响了。
        void playPreview(key, () => catalogueBytes(item), () => done(key)).then(result => {
            if (result === 'stale' || playing.current !== key) {
                return;
            }
            if (result === 'ok') {
                setPreview({key, state: 'playing'});
                return;
            }
            done(key);
            if (!warned.current.has(key)) {
                warned.current.add(key);
                toast.warn('这个声音取不下来');
            }
        });
    }, [cancelHover, done]);

    /** 悬停：停够 `HOVER_MS` 才真去取、去响。 */
    const onTileEnter = useCallback((item: LibraryItem) => {
        cancelHover();
        hover.current = window.setTimeout(() => {
            hover.current = null;
            startPlay(item);
        }, HOVER_MS);
    }, [cancelHover, startPlay]);

    /** 造型 / 背景 / 角色：停够 `HOVER_MS` 就先把文件下起来，点下去时多半已经到了。 */
    const onArtEnter = useCallback((item: LibraryItem) => {
        cancelHover();
        hover.current = window.setTimeout(() => {
            hover.current = null;
            void prefetchLibraryItem(item);
        }, HOVER_MS);
    }, [cancelHover]);

    const onTileLeave = useCallback((item: LibraryItem) => {
        cancelHover();
        if (playing.current === previewKey(item)) {
            stopPlay();
        }
    }, [cancelHover, stopPlay]);

    /** 空格：键盘上的「试听 / 停」。 */
    const onTileKey = useCallback((e: React.KeyboardEvent, item: LibraryItem) => {
        if (e.key !== ' ') {
            return;
        }
        // 瓦片是个 button，空格默认等于点它一下 —— 那是「选这一条」，不是试听。
        e.preventDefault();
        if (playing.current === previewKey(item)) {
            stopPlay();
        } else {
            startPlay(item);
        }
    }, [startPlay, stopPlay]);

    // 换分类、改搜索词：听着的那一条多半已经滚出视野了，停掉。
    useEffect(() => {
        stopPlay();
    }, [tag, query, stopPlay]);

    // 关掉弹框（或者整个面板没了）也要停干净：AudioContext 是全局的，没人替它收尾。
    useEffect(() => () => {
        if (hover.current !== null) {
            window.clearTimeout(hover.current);
        }
        stopPreview();
    }, []);

    const pick = (item: LibraryItem): void => {
        stopPlay();
        if (!keepOpen) {
            onPick(item);
            return;
        }
        // 失败由调用方自己 toast（library.ts 的约定：出错 toast 后返回 null），这里只报成功。
        Promise.resolve(onPick(item))
            .then(result => {
                if (result !== null && result !== false) {
                    toast.success(i18nT('已添加到资源库'));
                }
            })
            .catch(() => undefined);
    };

    const tags = useMemo(() => {
        const counts = new Map<string, number>();
        for (const item of items) {
            for (const t of item.tags ?? []) {
                if (TAG_LABELS.has(t)) {
                    counts.set(t, (counts.get(t) ?? 0) + 1);
                }
            }
        }
        return [...counts.entries()]
            // 只有一两条的分类（背景库里的「游戏」「食物」）点进去几乎是空的，不占位置
            .filter(([, count]) => count >= 3)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 14)
            .map(([name, count]) => ({name, count}));
    }, [items]);

    const shown = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return items.filter(item => {
            if (tag && !(item.tags ?? []).includes(tag)) {
                return false;
            }
            if (!needle) {
                return true;
            }
            // 译名也认：中文界面里搜「动物」要能搜到。
            const tags = item.tags ?? [];
            return `${item.name} ${tags.join(' ')} ${tags.map(t => (TAG_LABELS.has(t) ? tagLabel(t) : '')).join(' ')}`
                .toLowerCase()
                .includes(needle);
        });
    }, [items, query, tag]);

    // Escape closes it, as it does every other layer over the editor.
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return createPortal(
        <div className="picker-backdrop" onMouseDown={onClose}>
            <div
                className="picker"
                role="dialog"
                aria-label={title}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="picker-head">
                <span className="picker-title">{title}</span>
                <div className="picker-search">
                    <input
                        placeholder={i18nT('搜索')}
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                        autoFocus
                    />
                    <img src={searchIcon} alt="" />
                </div>
                <button
                    type="button"
                    className="picker-close"
                    onClick={onClose}
                    aria-label={i18nT('关闭')}
                >×</button>
            </div>

                <div className="picker-tags">
                <button
                    type="button"
                    className={`picker-tag${tag === null ? ' is-on' : ''}`}
                    onClick={() => setTag(null)}
                >{i18nT('全部({length})', {length: items.length})}</button>
                {tags.map(t => (
                    <button
                        key={t.name}
                        type="button"
                        className={`picker-tag${tag === t.name ? ' is-on' : ''}`}
                        onClick={() => setTag(t.name)}
                    >{tagLabel(t.name)}({t.count})</button>
                ))}
            </div>

                <div className="picker-grid">
                {shown.map(item => {
                    const state = sounds && preview?.key === previewKey(item) ? preview.state : null;
                    return (
                        <button
                            key={`${item.name}-${item.md5ext ?? item.assetId ?? ''}`}
                            type="button"
                            className={`picker-item${state ? ` is-${state}` : ''}`}
                            title={item.name}
                            onClick={() => pick(item)}
                            onMouseEnter={sounds ? () => onTileEnter(item) : () => onArtEnter(item)}
                            onMouseLeave={sounds ? () => onTileLeave(item) : cancelHover}
                            onKeyDown={sounds ? e => onTileKey(e, item) : undefined}
                        >
                            <span className="picker-art">
                                {withArt ? (
                                    <img
                                        src={thumbnailUrl(item)}
                                        alt=""
                                        loading="lazy"
                                        onError={onThumbnailError(item)}
                                    />
                                ) : state === 'playing' ? (
                                    /* 三根跳动的条：正在响，跟静着的音符一眼分得开。 */
                                    <span className="picker-bars" aria-hidden="true">
                                        <i /><i /><i />
                                    </span>
                                ) : (
                                    <SoundWave item={item} />
                                )}
                            </span>
                            <span className="picker-name">{item.name}</span>
                        </button>
                    );
                })}
                {shown.length === 0 ? (
                    <div className="picker-empty">{i18nT('没有符合条件的结果')}</div>
                ) : null}
                </div>
            </div>
        </div>,
        document.body
    );
};

export default LibraryPicker;
