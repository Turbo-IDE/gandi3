import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

/**
 * 协作面板用的下拉：自己画，不用原生 `<select>` —— 原生选项菜单是操作系统画的，
 * 深色主题下看不清，也跟编辑器其它地方（画板的 Select）长得不一样。
 *
 * 菜单挂到 body 上（不被面板的 overflow 裁掉），fixed 定位；下面放不下就往上弹；
 * 点外面、Esc、窗口缩放、外面滚动都会收起。键盘：打开时 ↑↓ 移动、Enter 选中。
 */
export interface DropdownOption {
    value: string;
    label: string;
}

const Dropdown: React.FC<{
    value: string;
    options: DropdownOption[];
    onChange: (value: string) => void;
    disabled?: boolean;
    title?: string;
}> = ({value, options, onChange, disabled, title}) => {
    const [open, setOpen] = useState(false);
    const [hot, setHot] = useState(-1);
    const btn = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<React.CSSProperties>({});
    const current = options.find(o => o.value === value);

    const place = (): void => {
        const r = btn.current?.getBoundingClientRect();
        if (!r) {
            return;
        }
        const below = window.innerHeight - r.bottom;
        const drop = below >= 180 || below >= r.top;
        const room = Math.max(100, (drop ? below : r.top) - 12);
        setPos(drop
            ? {left: r.left, top: r.bottom + 4, minWidth: r.width, maxHeight: room}
            : {left: r.left, bottom: window.innerHeight - r.top + 4, minWidth: r.width, maxHeight: room});
    };

    const pick = (v: string): void => {
        setOpen(false);
        if (v !== value) {
            onChange(v);
        }
        btn.current?.focus();
    };

    useEffect(() => {
        if (!open) {
            return undefined;
        }
        const onDown = (e: PointerEvent): void => {
            const t = e.target as Node;
            if (!btn.current?.contains(t) && !menu.current?.contains(t)) {
                setOpen(false);
            }
        };
        const onScroll = (e: Event): void => {
            // 菜单自己滚动不算
            if (!menu.current?.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        const close = (): void => setOpen(false);
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', close);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('resize', close);
        };
    }, [open]);

    const onKey = (e: React.KeyboardEvent): void => {
        if (disabled) {
            return;
        }
        if (!open) {
            if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                place();
                setHot(Math.max(0, options.findIndex(o => o.value === value)));
                setOpen(true);
            }
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHot(h => Math.min(options.length - 1, h + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHot(h => Math.max(0, h - 1));
        } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (options[hot]) {
                pick(options[hot].value);
            }
        }
    };

    return (
        <>
            <button
                ref={btn}
                type="button"
                className={`collab-dd${open ? ' is-open' : ''}`}
                disabled={disabled}
                title={title}
                aria-haspopup="listbox"
                aria-expanded={open}
                onKeyDown={onKey}
                onClick={() => {
                    if (!open) {
                        place();
                        setHot(Math.max(0, options.findIndex(o => o.value === value)));
                    }
                    setOpen(o => !o);
                }}
            >
                <span className="collab-dd-value">{current?.label ?? ''}</span>
                <svg className="collab-dd-chev" viewBox="0 0 24 24" width="14" height="14" fill="none"
                    stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" />
                </svg>
            </button>
            {open ? createPortal(
                <div ref={menu} className="collab-dd-menu" style={pos} role="listbox">
                    {options.map((o, i) => (
                        <button
                            type="button"
                            key={o.value}
                            role="option"
                            aria-selected={o.value === value}
                            className={`collab-dd-opt${o.value === value ? ' is-on' : ''}${i === hot ? ' is-hot' : ''}`}
                            onPointerEnter={() => setHot(i)}
                            onClick={() => pick(o.value)}
                        >{o.label}</button>
                    ))}
                </div>,
                document.body
            ) : null}
        </>
    );
};

export default Dropdown;
