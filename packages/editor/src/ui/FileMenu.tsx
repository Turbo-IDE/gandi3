import React, {useEffect, useRef, useState} from 'react';
import './file-menu.css';
import {listenTouchDown} from './touchDown';

export interface FileMenuItem {
    label: string;
    onClick: () => void;
    danger?: boolean;
    /** 右边灰着写的快捷键，比如 `Ctrl+S`。 */
    shortcut?: string;
    /** 这一项起新的一组：上面画一条分隔线。 */
    group?: boolean;
}

/**
 * The 文件 menu, as 2.0 has it: a label in the bar that drops a short list.
 *
 * It closes on any click outside itself, including one that lands on another
 * menu, so two cannot be open at once.  `Esc` closes it too.
 */
const FileMenu: React.FC<{label: string; items: FileMenuItem[]}> = ({label, items}) => {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) {
            return;
        }
        const close = (e: MouseEvent): void => {
            if (!root.current?.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        /*
         * Esc 收起来。
         *
         * 设置页那张「改不了的键」的表白纸黑字写着「Esc：关掉眼前这一层」，顶栏的
         * 主题菜单、场景胶囊也都照做 —— 只有这张单子从前只能用鼠标点外面关掉，跟
         * 旁边几个不是一个脾气。收起之后把焦点送回触发器：用键盘退出来的人手还停
         * 在这颗按钮上，焦点不该掉到页面上不知道哪儿去。
         */
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setOpen(false);
                trigger.current?.focus();
            }
        };
        // 捕获阶段：点进 Blockly 工作区也要能关，而它会 stopPropagation。
        window.addEventListener('mousedown', close, true);
        const offTouch = listenTouchDown(close);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('mousedown', close, true);
            offTouch();
            window.removeEventListener('keydown', onKey);
        };
    }, [open]);

    return (
        <div className="file-menu" ref={root}>
            <button
                ref={trigger}
                type="button"
                className={`app-action${open ? ' is-open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >{label}</button>
            {open ? (
                <div className="file-menu-list">
                    {items.map((item, i) => (
                        <React.Fragment key={item.label}>
                            {item.group && i > 0 ? <div className="file-menu-sep" role="separator" /> : null}
                            <button
                                type="button"
                                className={item.danger ? 'is-danger' : ''}
                                onClick={() => {
                                    setOpen(false);
                                    item.onClick();
                                }}
                            >
                                <span>{item.label}</span>
                                {item.shortcut ? <kbd className="file-menu-key">{item.shortcut}</kbd> : null}
                            </button>
                        </React.Fragment>
                    ))}
                </div>
            ) : null}
        </div>
    );
};

export default FileMenu;
