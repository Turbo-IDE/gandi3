import React, {useState} from 'react';
import {LuPlus} from 'react-icons/lu';
import './kit.css';

/**
 * 几个编辑界面共用的小控件：缩略图卡片、开关、小签、可折的一节。样子在 kit.css。
 *
 * 文字由调用方翻好了再传进来（`t(...)`）：这里不认识任何一句话。
 */

/** 一格卡片：上面 72 见方的缩略图（children），下面一行名字。选中是描边。 */
export const Card: React.FC<{
    name: React.ReactNode;
    on?: boolean;
    /** 缩略图是像素画（不做平滑）。 */
    pixel?: boolean;
    title?: string;
    disabled?: boolean;
    onClick?: (e: React.MouseEvent) => void;
    onDoubleClick?: (e: React.MouseEvent) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    onPointerEnter?: (e: React.PointerEvent) => void;
    onPointerLeave?: (e: React.PointerEvent) => void;
    /** 焦点在这张卡上时的键（列表的 F2 改名 / Delete 删除，见 ui/listKeys.ts）。 */
    onKeyDown?: (e: React.KeyboardEvent) => void;
    children?: React.ReactNode;
}> = ({name, on, pixel, title, disabled, onClick, onDoubleClick, onContextMenu, onPointerEnter, onPointerLeave, onKeyDown, children}) => (
    <button
        type="button"
        className={`p2-card${on ? ' is-on' : ''}`}
        title={title}
        disabled={disabled}
        aria-pressed={on}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onKeyDown={onKeyDown}
    >
        <span className={`p2-card-art${pixel ? ' is-pixel' : ''}`}>{children}</span>
        <span className="p2-card-name">{name}</span>
    </button>
);

/** 「加一个」：虚线框里一个加号。 */
export const AddCard: React.FC<{
    title: string;
    name?: React.ReactNode;
    disabled?: boolean;
    onClick: (e: React.MouseEvent) => void;
}> = ({title, name, disabled, onClick}) => (
    <button type="button" className="p2-card is-add" title={title} disabled={disabled} onClick={onClick}>
        <span className="p2-card-art"><LuPlus size={18} /></span>
        {name === undefined ? null : <span className="p2-card-name">{name}</span>}
    </button>
);

/** 开关。 */
export const Switch: React.FC<{
    on: boolean;
    onChange: (on: boolean) => void;
    title?: string;
    disabled?: boolean;
}> = ({on, onChange, title, disabled}) => (
    <button
        type="button"
        role="switch"
        aria-checked={on}
        className={`p2-switch${on ? ' is-on' : ''}`}
        title={title}
        disabled={disabled}
        onClick={() => onChange(!on)}
    />
);

/** 小签：一个能点的短词。 */
export const Tag: React.FC<{
    on?: boolean;
    title?: string;
    disabled?: boolean;
    onClick?: (e: React.MouseEvent) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    /** 焦点在这枚签上时的键（列表的 F2 改名 / Delete 删除，见 ui/listKeys.ts）。 */
    onKeyDown?: (e: React.KeyboardEvent) => void;
    children: React.ReactNode;
}> = ({on, title, disabled, onClick, onContextMenu, onKeyDown, children}) => (
    <button
        type="button"
        className={`p2-tag${on ? ' is-on' : ''}`}
        title={title}
        disabled={disabled}
        aria-pressed={on}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
    >{children}</button>
);

/** 小签那一排末尾的输入框：打个新名字回车。 */
export const TagInput: React.FC<{
    placeholder: string;
    onAdd: (name: string) => void;
    disabled?: boolean;
}> = ({placeholder, onAdd, disabled}) => (
    <input
        className="p2-tag-input"
        placeholder={placeholder}
        disabled={disabled}
        onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter') {
                const name = e.currentTarget.value.trim();
                if (name) {
                    e.currentTarget.value = '';
                    onAdd(name);
                }
            } else if (e.key === 'Escape') {
                e.currentTarget.value = '';
                e.currentTarget.blur();
            }
        }}
    />
);

/* 哪几节是收着的：这个人在这台机器上的习惯，不进作品。 */
const FOLD_KEY = 'gandi3.folds';
let folds: Record<string, boolean> | null = null;
const readFolds = (): Record<string, boolean> => {
    if (!folds) {
        try {
            folds = JSON.parse(window.localStorage.getItem(FOLD_KEY) ?? '{}') as Record<string, boolean>;
        } catch {
            folds = {};
        }
    }
    return folds;
};

/**
 * 可折的一节：一行小字标题，点它折起来；收着时标题旁边一句摘要（里面现在是什么值）。
 *
 * 样子就是画板属性卡的分区（.p2-group），只是没有拖动排序的手柄。
 * @param id 存「开没开」用的稳定名字，全编辑器唯一（例如 `tilemap.layer.more`）。
 * @param open 从没点过时是开着还是收着。
 */
export const Fold: React.FC<{
    id: string;
    title: React.ReactNode;
    summary?: React.ReactNode;
    open?: boolean;
    right?: React.ReactNode;
    children?: React.ReactNode;
}> = ({id, title, summary, open: initial = true, right, children}) => {
    const [open, setOpen] = useState(() => readFolds()[id] ?? initial);
    const toggle = (): void => {
        const next = !open;
        setOpen(next);
        readFolds()[id] = next;
        try {
            window.localStorage.setItem(FOLD_KEY, JSON.stringify(readFolds()));
        } catch {
            // 存不进去就只是记不住
        }
    };
    return (
        <div className={`p2-group p2-fold${open ? '' : ' is-collapsed'}`}>
            <div className="p2-group-head">
                <button type="button" className={`p2-group-toggle${open ? ' is-open' : ''}`} aria-expanded={open} onClick={toggle}>
                    <span className="p2-caret">
                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                            <path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </span>
                    <span className="p2-group-title">{title}</span>
                    {!open && summary ? <span className="p2-fold-sum">{summary}</span> : null}
                </button>
                <span className="p2-group-right">{open ? right : null}</span>
            </div>
            {open ? <div className="p2-group-body">{children}</div> : null}
        </div>
    );
};
