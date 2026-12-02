import React, {useEffect, useRef, useState} from 'react';

/*
 * 设置里用的几个小控件，抽出来给别的对话框共用（导出对话框、作品设置…），样子都在 settings.css 里。
 * 下拉的行为（键盘、浮层、滚动）只有这一份，不要再写第二份，也不要退回原生 <select>。
 */

/**
 * 下拉选择，自己画的。
 *
 * 原生 `<select>` 的菜单是系统样式，深色界面里弹出来一块白底蓝条，和整个对话框
 * 格格不入，而且每个选项只能放一行字。这里是一颗按钮加一个浮层：浮层用
 * `position: fixed` 按按钮的位置摆，不会被面板的滚动区裁掉；选项可以带一行小字
 * 说明。键盘：上下选、回车 / 空格确认、Esc 关。
 */
export const Select = <T extends string>({value, options, onChange}: {
    value: T;
    options: {value: T; label: string; hint?: string}[];
    onChange: (value: T) => void;
}): React.ReactElement => {
    const button = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [box, setBox] = useState<{top: number; left: number; width: number; up: boolean} | null>(null);
    const [active, setActive] = useState(() => Math.max(0, options.findIndex(x => x.value === value)));
    const current = options.find(x => x.value === value) ?? options[0];
    const show = (): void => {
        const el = button.current;
        if (!el) {
            return;
        }
        const r = el.getBoundingClientRect();
        const need = options.length * 40 + 12;
        const up = r.bottom + need > window.innerHeight - 12 && r.top - need > 12;
        setBox({top: up ? r.top - 6 : r.bottom + 6, left: r.right, width: Math.max(r.width, 200), up});
        setActive(Math.max(0, options.findIndex(x => x.value === value)));
        setOpen(true);
    };
    useEffect(() => {
        if (!open) {
            return undefined;
        }
        const close = (): void => setOpen(false);
        const onDown = (e: PointerEvent): void => {
            const t = e.target as HTMLElement | null;
            if (t?.closest?.('.settings-select-menu') || t === button.current) {
                return;
            }
            close();
        };
        /*
         * 面板一滚动浮层就不在按钮下面了，直接收起 —— 但浮层自己滚不算。
         *
         * 滚动事件一路 capture 到 document 上，和「设置面板滚了」长得一模一样，照单
         * 全收的结果是：鼠标停在展开的菜单上滑一下滚轮，菜单就没了。
         */
        const onScroll = (e: Event): void => {
            if (menu.current?.contains(e.target as Node)) {
                return;
            }
            close();
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('resize', close);
        document.addEventListener('scroll', onScroll, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('resize', close);
            document.removeEventListener('scroll', onScroll, true);
        };
    }, [open]);
    /*
     * 浮层短到不用滚的时候，滚轮别漏到底下的设置面板去。
     *
     * 漏过去面板就滚，面板一滚菜单就关 —— 用户看见的还是「鼠标在菜单上滑滚轮，菜单
     * 没了」。浮层自己能滚时照常滚，滚到头也不往下传（CSS 里的 overscroll-behavior）。
     * 只能用原生监听：React 的 onWheel 是被动的，里面 preventDefault 不算数。
     */
    useEffect(() => {
        const el = menu.current;
        if (!open || !el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            if (el.scrollHeight <= el.clientHeight) {
                e.preventDefault();
            }
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [open, box]);
    const pick = (i: number): void => {
        const option = options[i];
        if (option && option.value !== value) {
            onChange(option.value);
        }
        setOpen(false);
        button.current?.focus();
    };
    const onKey = (e: React.KeyboardEvent): void => {
        if (!open) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                show();
            }
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            setOpen(false);
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive(i => Math.min(options.length - 1, i + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive(i => Math.max(0, i - 1));
        } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            pick(active);
        } else if (e.key === 'Tab') {
            setOpen(false);
        }
    };
    return (
        <>
            <button
                ref={button}
                type="button"
                className={`settings-select${open ? ' is-open' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={() => (open ? setOpen(false) : show())}
                onKeyDown={onKey}
            >
                <span className="settings-select-value">{current?.label}</span>
                <svg className="settings-select-caret" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                    <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </button>
            {open && box ? (
                <div
                    ref={menu}
                    className={`settings-select-menu${box.up ? ' is-up' : ''}`}
                    role="listbox"
                    style={{top: box.top, left: box.left - box.width, width: box.width}}
                >
                    {options.map((option, i) => (
                        <button
                            key={option.value}
                            type="button"
                            role="option"
                            aria-selected={option.value === value}
                            className={`settings-select-option${option.value === value ? ' is-current' : ''}${i === active ? ' is-active' : ''}`}
                            onPointerEnter={() => setActive(i)}
                            onClick={() => pick(i)}
                        >
                            <span className="settings-select-option-label">{option.label}</span>
                            {option.hint ? <span className="settings-select-option-hint">{option.hint}</span> : null}
                            {option.value === value ? (
                                <svg className="settings-select-check" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                                    <path d="M2.5 6.2l2.4 2.4L9.6 3.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                            ) : null}
                        </button>
                    ))}
                </div>
            ) : null}
        </>
    );
};

export const Row: React.FC<{label: string; hint?: string; children: React.ReactNode}> =
    ({label, hint, children}) => (
        <div className="settings-row">
            <div className="settings-label">
                {label}
                {hint ? <span className="settings-hint">{hint}</span> : null}
            </div>
            <div className="settings-control">{children}</div>
        </div>
    );

export const Toggle: React.FC<{on: boolean; onChange: (on: boolean) => void}> = ({on, onChange}) => (
    <button
        type="button"
        className={`settings-toggle${on ? ' is-on' : ''}`}
        aria-pressed={on}
        onClick={() => onChange(!on)}
    ><span /></button>
);
