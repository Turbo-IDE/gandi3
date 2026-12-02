import React from 'react';
import {navIcons, type NavIcon} from '@/ui/navIcons';

/**
 * 装配编辑器的图标。
 *
 * 和造型编辑器工具条同一套画法：18×18，1.4 的描边，圆头圆角，currentColor —— 两个编辑器
 * 并排开着时应该看不出是两拨人画的。扩展给工具的图标是一段同规格的 SVG 字符串，
 * `Icon` 把它原样画出来；没给就用名字的第一个字。
 */

const svg = (children: React.ReactNode): React.ReactElement => (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        {children}
    </svg>
);

const s = {
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const
};

export const icons = {
    /* 选择：和造型编辑器一样的箭头。 */
    select: svg(<path d="M4 3l9.5 5.6-4.2.9-1.9 4.1z" {...s} />),
    /* 挂点：十字准星，中间一点。 */
    anchor: svg(<>
        <circle cx="9" cy="9" r="3.6" {...s} />
        <path d="M9 2.5v3M9 12.5v3M2.5 9h3M12.5 9h3" {...s} />
        <circle cx="9" cy="9" r="0.9" fill="currentColor" />
    </>),
    /* 洋葱皮：两张错开的纸。 */
    onion: svg(<>
        <rect x="3" y="5.5" width="9" height="9" rx="1.6" {...s} />
        <path d="M6 5.5V4.6A1.6 1.6 0 0 1 7.6 3h5.8A1.6 1.6 0 0 1 15 4.6v5.8a1.6 1.6 0 0 1-1.6 1.6H12" {...s} />
    </>),
    /* 暗场：月牙。 */
    dim: svg(<path d="M11.5 3.2A6 6 0 1 0 14.8 12a5 5 0 0 1-3.3-8.8z" {...s} />),
    /* 效果：四角星加一颗小星。 */
    fx: svg(<>
        <path d="M8 3.5l1.3 3.4 3.4 1.3-3.4 1.3L8 12.9 6.7 9.5 3.3 8.2l3.4-1.3z" {...s} />
        <path d="M13.5 11.5l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6z" fill="currentColor" />
    </>),
    play: svg(<path d="M6 4.2v9.6L14 9z" fill="currentColor" />),
    pause: svg(<path d="M6 4.5v9M12 4.5v9" {...s} strokeWidth={2} />),
    /* 改画面：画笔，右上一个出去的箭头。 */
    paint: svg(<>
        <path d="M3.5 14.5c2.6 0 3.4-1.3 3.6-2.6L12.4 6.6a1.5 1.5 0 0 0-2.1-2.1L5 9.8c-1.3.2-2.6 1-2.6 3.6z" {...s} />
        <path d="M11 3h4v4M15 3l-3.5 3.5" {...s} />
    </>),
    /* 物体：菱形（和角色栏「◆ 物体名」那枚 chip 同源）。 */
    object: svg(<path d="M9 2.5l6 6.5-6 6.5-6-6.5z" {...s} />),
    objectSolid: svg(<path d="M9 2.5l6 6.5-6 6.5-6-6.5z" fill="currentColor" />),
    folder: svg(<path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h3l1.6 1.6H14A1.5 1.5 0 0 1 15.5 7v6a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 13z" {...s} />),
    chevron: svg(<path d="M7 4.5L11.5 9 7 13.5" {...s} />),
    zoomIn: svg(<>
        <circle cx="8" cy="8" r="4.8" {...s} />
        <path d="M11.6 11.6L15 15M8 5.8v4.4M5.8 8h4.4" {...s} />
    </>),
    zoomOut: svg(<>
        <circle cx="8" cy="8" r="4.8" {...s} />
        <path d="M11.6 11.6L15 15M5.8 8h4.4" {...s} />
    </>),
    fit: svg(<>
        <path d="M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M11 3h2.5A1.5 1.5 0 0 1 15 4.5V7M15 11v2.5a1.5 1.5 0 0 1-1.5 1.5H11M7 15H4.5A1.5 1.5 0 0 1 3 13.5V11" {...s} />
        <rect x="6.5" y="6.5" width="5" height="5" rx="1" {...s} />
    </>),
    prev: svg(<path d="M11 4.5L6.5 9l4.5 4.5" {...s} />),
    next: svg(<path d="M7 4.5L11.5 9 7 13.5" {...s} />),
    trash: svg(<>
        <path d="M4 5.5h10M7 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" {...s} />
        <path d="M5.2 5.5l.6 8a1.5 1.5 0 0 0 1.5 1.4h3.4a1.5 1.5 0 0 0 1.5-1.4l.6-8" {...s} />
    </>),
    /* 眼睛：开 / 关（关的那只从左上到右下划一道）。 */
    eye: svg(<>
        <path d="M2.5 9c1.6-3 3.8-4.5 6.5-4.5S13.9 6 15.5 9c-1.6 3-3.8 4.5-6.5 4.5S4.1 12 2.5 9z" {...s} />
        <circle cx="9" cy="9" r="2.2" {...s} />
    </>),
    eyeOff: svg(<>
        <path d="M2.5 9c1.6-3 3.8-4.5 6.5-4.5S13.9 6 15.5 9c-1.6 3-3.8 4.5-6.5 4.5S4.1 12 2.5 9z" {...s} />
        <path d="M3.5 3.5l11 11" {...s} />
    </>),
    /* 锁：合上 / 打开（开的那把锁梁翘起来）。 */
    lock: svg(<>
        <rect x="4" y="8" width="10" height="7" rx="1.6" {...s} />
        <path d="M6 8V6a3 3 0 0 1 6 0v2" {...s} />
    </>),
    unlock: svg(<>
        <rect x="4" y="8" width="10" height="7" rx="1.6" {...s} />
        <path d="M6 8V6a3 3 0 0 1 5.6-1.4" {...s} />
    </>),
    /* 复制一份：两张错开的卡。 */
    duplicate: svg(<>
        <rect x="6.5" y="6.5" width="8.5" height="8.5" rx="1.5" {...s} />
        <path d="M4 11V4.5A1.5 1.5 0 0 1 5.5 3H12" {...s} />
    </>),
    /* 吸附：磁铁。 */
    snap: svg(<>
        <path d="M5 3v6a4 4 0 0 0 8 0V3" {...s} />
        <path d="M8 3v6a1 1 0 0 0 2 0V3" {...s} />
        <path d="M5 5.5h3M10 5.5h3" {...s} />
    </>),
    /* 聚焦：四角括住一个点。 */
    focus: svg(<>
        <path d="M3 6.5V4.5A1.5 1.5 0 0 1 4.5 3h2M11.5 3h2A1.5 1.5 0 0 1 15 4.5v2M15 11.5v2a1.5 1.5 0 0 1-1.5 1.5h-2M6.5 15h-2A1.5 1.5 0 0 1 3 13.5v-2" {...s} />
        <circle cx="9" cy="9" r="1.7" fill="currentColor" />
    </>),
    /* 回默认：逆时针转回去的箭头。 */
    reset: svg(<>
        <path d="M14.2 9A5.2 5.2 0 1 1 5.3 5.3" {...s} />
        <path d="M2.7 5.3h2.6v2.6" {...s} />
    </>),
    /* 大纲：一个父节点带两个子节点。 */
    hierarchy: svg(<>
        <rect x="2.5" y="2.5" width="5.5" height="3.5" rx="1" {...s} />
        <rect x="9.5" y="8" width="6" height="3.5" rx="1" {...s} />
        <rect x="9.5" y="13" width="6" height="3.5" rx="1" {...s} />
        <path d="M5.2 6v8.75h4.3M5.2 9.75h4.3" {...s} />
    </>),
    /* 图钉：连续放置。 */
    pin: svg(<>
        <path d="M7 3h4l-.6 4.2 2.4 2.3v1.5H5.2V9.5l2.4-2.3z" {...s} />
        <path d="M9 11v4.5" {...s} />
    </>),
    /* 空状态用的大准星。 */
    crosshairBig: (
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
            <circle cx="20" cy="20" r="9" stroke="currentColor" strokeWidth="1.4" strokeDasharray="3 3" />
            <path d="M20 4v7M20 29v7M4 20h7M29 20h7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="20" cy="20" r="2" fill="currentColor" />
        </svg>
    )
};

export type IconName = keyof typeof icons;

/**
 * 画一个图标：宿主的名字、扩展给的 SVG 串、顶栏那套的名字，都认；都不是就当文字，取一个字。
 */
export const Icon: React.FC<{icon?: string | React.ReactNode; fallback?: string}> = ({icon, fallback = ''}) => {
    if (icon && typeof icon !== 'string') {
        return <>{icon}</>;
    }
    if (typeof icon === 'string') {
        if (icon in icons) {
            return <>{icons[icon as IconName]}</>;
        }
        if (icon.trim().startsWith('<')) {
            return <span className="rig-svg-icon" dangerouslySetInnerHTML={{__html: icon}} />;
        }
        if (icon in navIcons) {
            return <>{navIcons[icon as NavIcon]}</>;
        }
    }
    return <span className="rig-text-icon">{(typeof icon === 'string' && icon) || fallback.slice(0, 1)}</span>;
};
