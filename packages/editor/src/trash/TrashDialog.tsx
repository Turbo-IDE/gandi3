import React, {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {t, tm} from '@/i18n';
import {clearTrash, dropTrash, MAX_BYTES, MAX_ITEMS, onTrashChanged, trashBytes, trashItems, type TrashItem, type TrashKind} from './store';
import {restoreAndTell} from './bin';
import './trash.css';

/**
 * 回收站那扇窗。
 *
 * 一列，最近删的在最上面：小图、名字、什么时候删的、从哪个角色删的，右边「还原」和
 * 「彻底删除」。底下一条是占用和「清空」。
 *
 * 做成对话框而不是面板：它是「出事了才来一趟」的地方，不值得占一块常驻的屏幕，也
 * 不该出现在面板列表里让人以为是个日常工具。
 */

/** 模块顶层的表，所以用 tm 标记、在渲染处翻（见 i18n/core）。 */
const KIND_LABEL: Record<TrashKind, string> = {
    sprite: tm('角色', '回收站'),
    costume: tm('造型', '回收站'),
    sound: tm('声音', '回收站')
};

const sizeText = (bytes: number): string => {
    if (bytes >= 1024 * 1024) {
        return t('{n} MB', {n: (bytes / 1048576).toFixed(1)});
    }
    if (bytes >= 1024) {
        return t('{n} KB', {n: Math.round(bytes / 1024)});
    }
    return t('{n} 字节', {n: bytes});
};

/** 相对时间，只到「天」这一档 —— 更细没有意义，回收站里的东西不按分钟找。 */
const whenText = (at: number): string => {
    const mins = Math.floor((Date.now() - at) / 60000);
    if (mins < 1) {
        return t('刚刚');
    }
    if (mins < 60) {
        return t('{n} 分钟前', {n: mins});
    }
    const hours = Math.floor(mins / 60);
    if (hours < 24) {
        return t('{n} 小时前', {n: hours});
    }
    return t('{n} 天前', {n: Math.floor(hours / 24)});
};

/** 小图：Blob 变成一个 URL，这一条不在了就收回去。 */
const Thumb: React.FC<{item: TrashItem}> = ({item}) => {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        if (!item.thumb) {
            return;
        }
        const made = URL.createObjectURL(item.thumb);
        setUrl(made);
        return () => {
            URL.revokeObjectURL(made);
            setUrl(null);
        };
    }, [item.thumb]);
    if (item.kind === 'sound') {
        return <span className="trash-thumb is-sound" aria-hidden="true">♪</span>;
    }
    return (
        <span className="trash-thumb">
            {url ? <img src={url} alt="" /> : null}
        </span>
    );
};

const TrashDialog: React.FC<{onClose: () => void}> = ({onClose}) => {
    const items = useSyncExternalStore(onTrashChanged, trashItems);
    const [busy, setBusy] = useState<string | null>(null);
    const [confirmClear, setConfirmClear] = useState(false);
    const box = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const bytes = useMemo(() => trashBytes(items), [items]);

    const restore = async (item: TrashItem): Promise<void> => {
        setBusy(item.id);
        try {
            await restoreAndTell(item.id, item.name);
        } finally {
            setBusy(null);
        }
    };

    return createPortal(
        <div className="trash-backdrop" onPointerDown={e => {
            if (e.target === e.currentTarget) {
                onClose();
            }
        }}>
            <div className="trash-dialog" ref={box} role="dialog" aria-modal="true">
                <header className="trash-head">
                    <span className="trash-title">{t('回收站')}</span>
                    <button type="button" className="trash-x" title={t('关闭')} onClick={onClose}>×</button>
                </header>

                {items.length === 0 ? (
                    <div className="trash-empty">{t('回收站为空')}</div>
                ) : (
                    <div className="trash-list">
                        {items.map(item => (
                            <div className="trash-row" key={item.id}>
                                <Thumb item={item} />
                                <div className="trash-what">
                                    <span className="trash-name">{item.name}</span>
                                    <span className="trash-meta">
                                        {t(KIND_LABEL[item.kind])}
                                        {item.from ? ` · ${t('来自「{name}」', {name: item.from.targetName})}` : ''}
                                        {` · ${whenText(item.at)} · ${sizeText(item.size)}`}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    className="trash-btn"
                                    disabled={busy === item.id}
                                    onClick={() => void restore(item)}
                                >{t('还原')}</button>
                                <button
                                    type="button"
                                    className="trash-btn is-danger"
                                    title={t('从回收站永久删除')}
                                    disabled={busy === item.id}
                                    onClick={() => void dropTrash(item.id)}
                                >{t('删除')}</button>
                            </div>
                        ))}
                    </div>
                )}

                <footer className="trash-foot">
                    <span className="trash-usage">
                        {t('仅保存在此电脑')}
                        {' · '}
                        {t('{n} 项 · {size}', {n: items.length, size: sizeText(bytes)})}
                        {' · '}
                        {t('上限 {n} 项 / {size}', {n: MAX_ITEMS, size: sizeText(MAX_BYTES)})}
                    </span>
                    {confirmClear ? (
                        <>
                            <span className="trash-ask">{t('清空后将无法恢复')}</span>
                            <button
                                type="button"
                                className="trash-btn is-danger"
                                onClick={() => {
                                    void clearTrash();
                                    setConfirmClear(false);
                                }}
                            >{t('确定清空')}</button>
                            <button
                                type="button"
                                className="trash-btn"
                                onClick={() => setConfirmClear(false)}
                            >{t('算了')}</button>
                        </>
                    ) : (
                        <button
                            type="button"
                            className="trash-btn is-danger"
                            disabled={items.length === 0}
                            onClick={() => setConfirmClear(true)}
                        >{t('清空')}</button>
                    )}
                </footer>
            </div>
        </div>,
        document.body
    );
};

export default TrashDialog;
