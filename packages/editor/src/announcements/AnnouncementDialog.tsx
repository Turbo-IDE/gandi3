import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t, useLocale} from '@/i18n';
import {type Announcement, isAnnouncementSeen, textOf} from './store';
import {renderMarkdown} from './markdown';
import ImageViewer, {type ViewerImage} from './ImageViewer';
import {useExit} from './useExit';
import './announcements.css';

/**
 * 公告：左边一列全部公告（从新到旧），右边是选中的那一条。
 *
 * 骨架照设置对话框：同样的面板、同样暗一档的左栏、同样的选中记号，看着是一家的。
 * 强调色只留给「知道了」这一个按钮和未读的小点。
 *
 * 挂到 body 上，理由同 ConfirmDialog。
 */
const AnnouncementDialog: React.FC<{
    items: Announcement[];
    /** 先选中哪一条；不给就是最新的。 */
    initial?: string;
    onClose: () => void;
}> = ({items, initial, onClose: closed}) => {
    // 关的时候先播退场动画（见 announcements.css 的 is-closing），播完才真的卸掉
    const [closing, onClose] = useExit(closed, 200);
    const locale = useLocale();
    const [current, setCurrent] = useState(() => initial ?? items[0]?.id);
    // 打开时没看过的；点开过的在这一次里就不再画点
    const [unread, setUnread] = useState(() => new Set(items.filter(a => !isAnnouncementSeen(a.id)).map(a => a.id)));
    const ok = useRef<HTMLButtonElement>(null);
    const [viewer, setViewer] = useState<{images: ViewerImage[]; index: number} | null>(null);
    const pane = useRef<HTMLDivElement>(null);
    const item = items.find(a => a.id === current) ?? items[0];

    useEffect(() => {
        ok.current?.focus();
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            // 看图时 Esc 归看图的（它先注册在捕获阶段之后，所以这里自己让开）
            if (e.key === 'Escape' && !viewer) {
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose, viewer]);

    /** 正文里点到图：把这一条里所有的图交给看图，从点的那张开始。 */
    const openImage = (e: React.MouseEvent | React.KeyboardEvent): void => {
        const target = e.target as HTMLElement;
        if (!(target instanceof HTMLImageElement) || !target.classList.contains('notice-img')) {
            return;
        }
        if ('key' in e && e.key !== 'Enter' && e.key !== ' ') {
            return;
        }
        e.preventDefault();
        const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLImageElement>('img.notice-img')];
        setViewer({images: all.map(img => ({src: img.src, alt: img.alt})), index: Math.max(0, all.indexOf(target))});
    };

    useEffect(() => {
        if (!item) {
            return;
        }
        pane.current?.scrollTo({top: 0});
        setUnread(prev => {
            if (!prev.has(item.id)) {
                return prev;
            }
            const next = new Set(prev);
            next.delete(item.id);
            return next;
        });
    }, [item]);

    // 换语言时正文跟着换
    const body = useMemo(() => (item ? renderMarkdown(textOf(item.content), item.base) : null), [item, locale]);

    if (!item) {
        return null;
    }
    const tag = textOf(item.tag);
    const author = textOf(item.author);

    return createPortal(
        <div className={`notice-backdrop${closing ? ' is-closing' : ''}`} onMouseDown={onClose}>
            <div
                className="notice"
                role="dialog"
                aria-modal="true"
                aria-labelledby="notice-title"
                onMouseDown={e => e.stopPropagation()}
            >
                <aside className="notice-side">
                    <div className="notice-side-head">{t('公告')}</div>
                    <div className="notice-list" role="listbox" aria-label={t('公告')}>
                        {items.map(a => (
                            <button
                                key={a.id}
                                type="button"
                                role="option"
                                aria-selected={a.id === item.id}
                                className={`notice-entry${a.id === item.id ? ' is-on' : ''}`}
                                onClick={() => setCurrent(a.id)}
                            >
                                <span className="notice-entry-title">{textOf(a.title)}</span>
                                <span className="notice-entry-meta">
                                    {a.date}
                                    {a.tag ? <span className="notice-entry-tag">{textOf(a.tag)}</span> : null}
                                </span>
                                {unread.has(a.id) ? <span className="notice-unread" aria-label={t('未读')} /> : null}
                            </button>
                        ))}
                    </div>
                </aside>
                <section className="notice-main">
                    <button type="button" className="notice-close" aria-label={t('关闭')} onClick={onClose}>×</button>
                    <div className="notice-pane" ref={pane}>
                        <header className="notice-header">
                            <div className="notice-meta">
                                {tag ? <span className="notice-tag">{tag}</span> : null}
                                <time dateTime={item.date}>{item.date}</time>
                                {author ? <span className="notice-author">{author}</span> : null}
                            </div>
                            <h2 id="notice-title" className="notice-title">{textOf(item.title)}</h2>
                        </header>
                        <div className="notice-content" onClick={openImage} onKeyDown={openImage}>{body}</div>
                    </div>
                    <footer className="notice-foot">
                        {item.link ? (
                            <a className="notice-link" href={item.link.href} target="_blank" rel="noopener noreferrer">
                                {textOf(item.link.label)}
                                <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                                    <path d="M3.5 8.5l5-5M4.5 3.5h4v4" />
                                </svg>
                            </a>
                        ) : null}
                        <button ref={ok} type="button" className="notice-ok" onClick={onClose}>{t('知道了')}</button>
                    </footer>
                </section>
            </div>
            {viewer ? (
                <ImageViewer
                    images={viewer.images}
                    index={viewer.index}
                    onIndex={index => setViewer({...viewer, index})}
                    onClose={() => setViewer(null)}
                />
            ) : null}
        </div>,
        document.body
    );
};

export default AnnouncementDialog;
