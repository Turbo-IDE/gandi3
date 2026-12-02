import React, {useState} from 'react';
import './pick-cards.css';

/**
 * 选东西的卡片：一张图、名字在下面一行。粒子编辑器（样子、力场、子粒子、层、效果）、光与粒子页（灯的预设、
 * 场景风格、效果）、瓦片地图都用这一种。
 *
 *     <PickCards cols={4}>
 *         <PickCard name={t('空白')} blank onClick={…}><LuPlus size={22} /></PickCard>
 *         <PickCard name="火焰" selected onClick={…} live={() => <Live … />}><img src={thumb} alt="" /></PickCard>
 *     </PickCards>
 *
 * - 卡片里放什么由调用方定（<img>、<canvas>、图标）；图会铺满那一格。
 * - `blank`：第一张「空白 / 新建」那种，没有底、一道描边。
 * - `selected`：选中是 2px 强调色描边，不是填色。
 * - `live`：鼠标停上去时盖在图上面的东西（真的放起来的预览）。只在悬停的那一张上渲染，全页同时只有一个。
 * - `tag`：图右下角的小签（「移动时才出」）。
 * - `size`：一格多大，默认 72；第一屏那种大格子传 104。
 */

export const PickCards: React.FC<{
    cols?: number;
    size?: number;
    /** 格子数跟着宽度走（第一屏那种整页的格子）。 */
    fill?: boolean;
    className?: string;
    children: React.ReactNode;
}> = ({cols = 4, size = 72, fill, className, children}) => (
    <div
        className={`pick-cards${fill ? ' is-fill' : ''}${className ? ` ${className}` : ''}`}
        style={{['--pick-cols' as string]: cols, ['--pick-size' as string]: `${size}px`}}
    >{children}</div>
);

export const PickCard: React.FC<{
    name: string;
    selected?: boolean;
    blank?: boolean;
    disabled?: boolean;
    tag?: string;
    title?: string;
    /** 图是一张造型这种带透明的画：不铺满，留一圈边、垫浅底。 */
    contain?: boolean;
    live?: () => React.ReactNode;
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
    onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    data?: Record<string, string>;
    children?: React.ReactNode;
}> = ({name, selected, blank, disabled, tag, title, contain, live, onClick, onContextMenu, data, children}) => {
    const [hover, setHover] = useState(false);
    const attrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
    return (
        <button
            type="button"
            className={`pick-card${selected ? ' is-on' : ''}${blank ? ' is-blank' : ''}`}
            title={title}
            disabled={disabled}
            aria-pressed={selected ? true : undefined}
            onClick={onClick}
            onContextMenu={onContextMenu}
            onPointerEnter={() => setHover(true)}
            onPointerLeave={() => setHover(false)}
            {...attrs}
        >
            <span className={`pick-card-pv${contain ? ' is-contain' : ''}`}>
                {children}
                {hover && live && !disabled ? <span className="pick-card-live">{live()}</span> : null}
                {tag ? <span className="pick-card-tag">{tag}</span> : null}
            </span>
            <span className="pick-card-name">{name}</span>
        </button>
    );
};
