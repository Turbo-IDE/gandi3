import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {uploadCostume, uploadSound} from '@/vm/upload';
import {toast} from '@/ui/toast';
import searchIcon from '@/ui/icons/search.svg';
import {t as i18nT} from '@/i18n';
import {
    ASSET_CATEGORIES,
    AssetCategory,
    StoreAsset,
    fetchAssetList,
    filterAssets,
    getAssetFileUrl,
    getAssetFormat,
    getAssetMimeType,
    getAssetTitle,
    isImageFormat
} from './turboshare-assets';
import './asset-store.css';

/** 单条素材上限，和 Turbo-IDE 一致。 */
const MAX_ASSET_BYTES = 20 * 1024 * 1024;

const CATEGORY_LABELS: Record<AssetCategory, string> = {
    all: i18nT('全部'),
    sprite: i18nT('角色'),
    background: i18nT('背景'),
    music: i18nT('音乐'),
    sfx: i18nT('音效'),
    ui: i18nT('界面')
};

const categoryLabel = (category: AssetCategory): string => {
    const labels: Record<AssetCategory, string> = {
        all: i18nT('全部'),
        sprite: i18nT('角色'),
        background: i18nT('背景'),
        music: i18nT('音乐'),
        sfx: i18nT('音效'),
        ui: i18nT('界面')
    };
    return labels[category] ?? CATEGORY_LABELS[category] ?? category;
};

export type StoreKind = 'costume' | 'sound' | 'backdrop';

/**
 * TurboShare 素材商店：一张覆盖整页的窗口，左边网格、右边预览。
 *
 * 和 `libraries/LibraryPicker` 同一套「画进页面、压暗背景、中间弹出」的做法，但数据来自
 * TurboShare 的远端目录。选中后「添加」把字节取回来，交给 `uploadCostume / uploadSound`
 * ——图片加成造型（舞台上就是背景），音频加成声音。
 */
const AssetStoreModal: React.FC<{
    kind: StoreKind;
    targetId: string;
    onClose: () => void;
}> = ({kind, targetId, onClose}) => {
    const [assets, setAssets] = useState<StoreAsset[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [query, setQuery] = useState('');
    const [category, setCategory] = useState<AssetCategory>('all');
    const [selected, setSelected] = useState<StoreAsset | null>(null);
    const [inserting, setInserting] = useState(false);
    const [status, setStatus] = useState('');

    const sound = kind === 'sound';

    // 关掉弹框后到达的异步结果不该再 setState（React 会警告「unmounted」）。
    const alive = useRef(true);
    useEffect(() => () => {
        alive.current = false;
    }, []);

    const load = useCallback((force = false): void => {
        setLoading(true);
        setError('');
        void fetchAssetList(force).then(result => {
            if (!alive.current) {
                return;
            }
            setAssets(result.assets);
            setError(result.error);
            setLoading(false);
        });
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    // 关掉弹框：Esc。
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    /** 目录 + 关键词/分类筛，再按当前要加的种类（图片 / 音频）收一次。 */
    const shown = useMemo(() => {
        const list = filterAssets(assets, query, category).filter(asset => {
            const image = isImageFormat(getAssetFormat(asset));
            return sound ? !image : image;
        });
        return list;
    }, [assets, query, category, sound]);

    const targetLabel = sound ? i18nT('声音') : kind === 'backdrop' ? i18nT('背景') : i18nT('造型');

    const insert = async (): Promise<void> => {
        if (!selected || inserting) {
            return;
        }
        if (!targetId) {
            toast.warn(i18nT('请先选择一个角色或舞台'));
            return;
        }
        setInserting(true);
        setStatus('');
        try {
            const format = getAssetFormat(selected);
            const res = await fetch(getAssetFileUrl(selected));
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const blob = await res.blob();
            if (blob.size > MAX_ASSET_BYTES) {
                throw new Error(i18nT('素材超过 20 MB'));
            }
            const ext = format || (blob.type.split('/')[1] ?? 'png');
            const base = getAssetTitle(selected).replace(/\.[^.]+$/, '').slice(0, 100) || 'Asset';
            const file = new File([blob], `${base}.${ext}`, {
                type: getAssetMimeType(format) || blob.type
            });
            if (sound) {
                await uploadSound(file, targetId);
            } else {
                await uploadCostume(file, targetId);
            }
            toast.success(i18nT('已添加「{name}」', {name: base}));
            if (!alive.current) {
                return;
            }
            setStatus(i18nT('已添加到{target}', {target: targetLabel}));
            setSelected(null);
        } catch (err) {
            if (alive.current) {
                toast.error(i18nT('添加失败：{message}', {message: (err as Error).message}));
            }
        } finally {
            if (alive.current) {
                setInserting(false);
            }
        }
    };

    return createPortal(
        <div className="store-backdrop" onMouseDown={onClose}>
            <div
                className="store"
                role="dialog"
                aria-modal="true"
                aria-label={i18nT('Assets 商店')}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="store-head">
                    <span className="store-title">{i18nT('Assets 商店')}</span>
                    <div className="store-search">
                        <input
                            placeholder={i18nT('搜索素材')}
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            autoFocus
                        />
                        <img src={searchIcon} alt="" />
                    </div>
                    <a
                        className="store-upload"
                        href="https://turboshare.org.uk/#upload"
                        target="_blank"
                        rel="noopener noreferrer"
                    >{i18nT('上传素材')}</a>
                    <button
                        type="button"
                        className="store-close"
                        onClick={onClose}
                        aria-label={i18nT('关闭')}
                    >×</button>
                </div>

                <div className="store-cats">
                    {ASSET_CATEGORIES.map(cat => (
                        <button
                            key={cat}
                            type="button"
                            className={`store-cat${category === cat ? ' is-on' : ''}`}
                            onClick={() => setCategory(cat)}
                        >{categoryLabel(cat)}</button>
                    ))}
                </div>

                {status ? <p className="store-status" role="status">{status}</p> : null}

                <div className="store-columns">
                    <div className="store-grid-wrap">
                        {loading ? (
                            <div className="store-state">{i18nT('正在加载素材…')}</div>
                        ) : error ? (
                            <div className="store-state">
                                <span>{i18nT('无法加载素材商店。')}</span>
                                <button type="button" className="store-retry" onClick={() => load(true)}>
                                    {i18nT('重试')}
                                </button>
                            </div>
                        ) : shown.length === 0 ? (
                            <div className="store-state">{i18nT('没有找到素材。')}</div>
                        ) : (
                            <div className="store-grid">
                                {shown.map((asset, index) => {
                                    const image = isImageFormat(getAssetFormat(asset));
                                    const on = selected === asset;
                                    return (
                                        <button
                                            key={`${asset.assetId || 'a'}-${index}`}
                                            type="button"
                                            className={`store-card${on ? ' is-on' : ''}`}
                                            onClick={() => setSelected(asset)}
                                        >
                                            <span className="store-card-media">
                                                {image ? (
                                                    <img
                                                        className="store-card-img"
                                                        src={getAssetFileUrl(asset)}
                                                        alt=""
                                                        loading="lazy"
                                                    />
                                                ) : (
                                                    <span className="store-card-note">{'♪'}</span>
                                                )}
                                            </span>
                                            <span className="store-card-title">{getAssetTitle(asset)}</span>
                                            {asset.author ? (
                                                <span className="store-card-author">{String(asset.author)}</span>
                                            ) : null}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    <div className="store-preview">
                        {selected ? (
                            <>
                                <div className="store-preview-media">
                                    {isImageFormat(getAssetFormat(selected)) ? (
                                        <img
                                            className="store-preview-img"
                                            src={getAssetFileUrl(selected)}
                                            alt={getAssetTitle(selected)}
                                        />
                                    ) : (
                                        <audio
                                            className="store-preview-audio"
                                            controls
                                            src={getAssetFileUrl(selected)}
                                        />
                                    )}
                                </div>
                                <strong className="store-preview-title">{getAssetTitle(selected)}</strong>
                                {selected.author ? (
                                    <span className="store-preview-author">{String(selected.author)}</span>
                                ) : null}
                                <div className="store-preview-buttons">
                                    <button
                                        type="button"
                                        className="store-add"
                                        disabled={inserting || !targetId}
                                        onClick={() => { void insert(); }}
                                    >{inserting ? i18nT('添加中…') : i18nT('添加到{target}', {target: targetLabel})}</button>
                                </div>
                            </>
                        ) : (
                            <div className="store-preview-none">{i18nT('选择一项素材以预览。')}</div>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default AssetStoreModal;