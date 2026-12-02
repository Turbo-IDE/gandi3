import React, {useEffect, useRef, useState} from 'react';
import {LuArrowUpRight, LuPalette} from 'react-icons/lu';
import {workshopListURL} from './workshop';
import {useDock} from '@/dock/DockContext';
import {openThemePanel, OPEN_THEME_STUDIO_EVENT} from '@/themes/openPanel';
import Preview from '@/themes/Preview';
import {moveTheme, selectTheme, useThemes} from '@/themes/store';
import {useGrabSort} from './useGrabSort';
import {useThemeActions} from '@/themes/useThemeActions';
import {editCurrentTheme} from '@/themes/editCurrent';
import {BLOCK_PALETTE_OPTIONS} from '@/themes/model';
import ContextMenu, {type ContextMenuState} from './ContextMenu';
import './theme-menu.css';
import {listenTouchDown} from './touchDown';
import {t as i18nT} from '@/i18n';

/**
 * 顶栏的主题按钮：和旁边的布局按钮一样，一个图标加下拉箭头，点开是一格格主题卡片，一点就换；
 * 右键一张有另存、改名、导出、分享到创意工坊、删除；最下面通往主题工作室和创意工坊里的主题。
 *
 * 以前是深浅一键切换的日月图标。有了自定义主题之后一键切换没法表达「切到哪一套」，
 * 按钮改成显示当前那套的颜色和名字，菜单照主题工作室的卡片画 —— 看小样比看名字快。
 */
const ThemeMenu: React.FC = () => {
    const dock = useDock();
    const {themes, currentId, current} = useThemes();
    const [open, setOpen] = useState(false);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const {dragId, dropId, press, swallowClick} = useGrabSort(moveTheme);
    const root = useRef<HTMLDivElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const actions = useThemeActions();

    useEffect(() => {
        if (!open) {
            return undefined;
        }
        const close = (e: MouseEvent): void => {
            const target = e.target as HTMLElement | null;
            // 右键菜单挂在 body 上，点它不算「点到外面」：菜单要留着，等人选完。
            if (root.current?.contains(target as Node) || target?.closest?.('.context-menu')) {
                return;
            }
            setOpen(false);
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setOpen(false);
            }
        };
        // 捕获阶段：Blockly 的 mousedown 会 stopPropagation，冒泡阶段收不到。
        window.addEventListener('mousedown', close, true);
        const offTouch = listenTouchDown(close);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('mousedown', close, true);
            offTouch();
            window.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const studio = (): void => {
        setOpen(false);
        openThemePanel(dock, button.current?.getBoundingClientRect() ?? null);
    };

    // 设置对话框里那颗「打开主题工作室」也走这里：它在 dock 外面，够不着 dock。
    useEffect(() => {
        const onOpen = (): void => openThemePanel(dock, button.current?.getBoundingClientRect() ?? null);
        window.addEventListener(OPEN_THEME_STUDIO_EVENT, onOpen);
        return () => window.removeEventListener(OPEN_THEME_STUDIO_EVENT, onOpen);
    }, [dock]);

    return (
        <div className="theme-menu" ref={root}>
            <button
                ref={button}
                type="button"
                className={`theme-btn${open ? ' is-on' : ''}`}
                title={i18nT('主题：{name}', {name: i18nT(current.name)})}
                aria-label={i18nT('主题')}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen(o => !o)}
            >
                <LuPalette />
                {/* 内置主题的名字在 presets.ts 的顶层表里（tm 标记过）；
                    用户自己起的名字查不到键，原样返回。 */}
                <span className="theme-btn-name">{i18nT(current.name)}</span>
                <svg className="theme-btn-caret" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </button>
            {open ? (
                <div className="theme-menu-pop" role="menu">
                    <div className="theme-menu-head">{i18nT('主题')}</div>
                    <div className="theme-menu-grid">
                        {themes.map(t => (
                            <button
                                type="button"
                                key={t.id}
                                role="menuitemradio"
                                aria-checked={t.id === currentId}
                                className={`theme-menu-card${t.id === currentId ? ' is-current' : ''}${t.id === dropId ? ' is-drop' : ''}${t.id === dragId ? ' is-dragging' : ''}`}
                                data-sort-id={t.id}
                                onPointerDown={e => press(e, t.id)}
                                onClickCapture={swallowClick}
                                // 换完不收起：一套套试着看才是这个菜单的用处。
                                onClick={() => selectTheme(t.id)}
                                onContextMenu={e => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setContextMenu({
                                        x: e.clientX,
                                        y: e.clientY,
                                        items: actions.items(t, {currentId, studio})
                                    });
                                }}
                            >
                                <Preview doc={t} className="is-small" />
                                <span className="theme-menu-card-name">
                                    {i18nT(t.name)}
                                    {t.id === currentId ? (
                                        <svg className="theme-menu-card-check" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                                            <path d="M2.5 6.2l2.4 2.4L9.6 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                                        </svg>
                                    ) : null}
                                </span>
                                <span className="theme-menu-card-sub">{t.builtin ? i18nT('内置') : (t.base === 'dark' ? i18nT('深色 · 自定义') : i18nT('浅色 · 自定义'))}</span>
                            </button>
                        ))}
                    </div>
                    {/* 积木配色就在主题菜单里一点即换：高对比度是给看不清的人用的，不该藏在工作室第三页。 */}
                    <div className="theme-menu-palette">
                        <span className="theme-menu-palette-label">{i18nT('积木配色')}</span>
                        <span className="theme-menu-seg" role="radiogroup" aria-label={i18nT('积木配色')}>
                            {BLOCK_PALETTE_OPTIONS.map(o => {
                                const on = (current.blockPalette ?? 'default') === o.value;
                                return (
                                    <button
                                        type="button"
                                        key={o.value}
                                        role="radio"
                                        aria-checked={on}
                                        title={i18nT(o.title)}
                                        className={`theme-menu-seg-item${on ? ' is-on' : ''}`}
                                        onClick={() => {
                                            if (on) {
                                                return;
                                            }
                                            editCurrentTheme('block-palette', doc => {
                                                if (o.value === 'default') {
                                                    delete doc.blockPalette;
                                                } else {
                                                    doc.blockPalette = o.value;
                                                }
                                            });
                                        }}
                                    >{i18nT(o.label)}</button>
                                );
                            })}
                        </span>
                    </div>
                    <div className="theme-menu-sep" />
                    <button type="button" className="theme-menu-studio" role="menuitem" onClick={studio}>{i18nT('主题工作室…')}</button>
                    <a
                        className="theme-menu-studio is-external"
                        role="menuitem"
                        href={workshopListURL('theme')}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setOpen(false)}
                    >
                        {i18nT('获取更多主题')}
                        <LuArrowUpRight aria-hidden="true" />
                    </a>
                </div>
            ) : null}
            {contextMenu ? <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} /> : null}
            {actions.dialogs}
        </div>
    );
};

export default ThemeMenu;
