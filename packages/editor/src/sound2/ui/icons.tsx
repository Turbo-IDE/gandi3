/*
 * sound2 的图标。
 *
 * 一套 24×24 的线性图标，全部内联成 SVG：`currentColor` 描边，1.8 的线宽，
 * 圆头圆角。内联而不是引 svg 文件，是因为它们要跟着按钮的文字颜色走 ——
 * 选中的按钮文字变色，图标得跟着变，`<img src>` 做不到。
 *
 * 加新图标：画在 24×24 的框里，只用 stroke 不用 fill（要实心的走 fill="…"
 * 显式写），线宽交给外面统一。
 */

import React from 'react';

export type IconName =
    /* 走带 */
    | 'play' | 'pause' | 'stop' | 'record' | 'loop' | 'metronome' | 'skip-start'
    | 'follow'
    /* 编辑 */
    | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'trash' | 'crop' | 'plus' | 'merge'
    /* 形态 */
    | 'wave' | 'spectrum' | 'notes' | 'knob'
    /* 波形工具 */
    | 'select' | 'envelope' | 'fade-in' | 'fade-out' | 'reverse' | 'normalize'
    /* 频谱工具 */
    | 'rect' | 'lasso' | 'brush' | 'harmonic' | 'column' | 'row' | 'heal'
    /* 编谱 */
    | 'pencil' | 'eraser' | 'magnet' | 'chord' | 'keyboard' | 'drum'
    | 'staff' | 'numbered' | 'piano'
    /* 轨道 */
    | 'mute' | 'solo' | 'volume' | 'pan'
    /* 杂项 */
    | 'chevron' | 'chevron-left' | 'close' | 'download' | 'upload' | 'save' | 'dice' | 'mic'
    | 'blocks' | 'check' | 'warn' | 'settings' | 'more' | 'marker' | 'search'
    /* 资源库 */
    | 'folder' | 'grid' | 'back';

const P: Record<IconName, React.ReactNode> = {
    play: <path d="M7 4.5 19 12 7 19.5z" fill="currentColor" stroke="none" />,
    pause: <><path d="M8 5v14" /><path d="M16 5v14" /></>,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />,
    record: <circle cx="12" cy="12" r="5.5" fill="currentColor" stroke="none" />,
    loop: <><path d="M4 10a5 5 0 0 1 5-5h9" /><path d="m15 2 3 3-3 3" />
        <path d="M20 14a5 5 0 0 1-5 5H6" /><path d="m9 22-3-3 3-3" /></>,
    metronome: <><path d="M12 3 6 21h12z" /><path d="m9 14 8-6" /><path d="M8.5 17h7" /></>,
    /* 跟随播放头：一个取景框、框里一条播放头、一支往右的箭头 —— 画面追着它走。 */
    follow: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M8.5 5v14" />
        <path d="M12.5 9.5 16 12l-3.5 2.5z" fill="currentColor" stroke="none" /></>,
    'skip-start': <><path d="M6 5v14" /><path d="M19 5 9 12l10 7z" /></>,

    undo: <><path d="M4 10h10a5 5 0 0 1 0 10H8" /><path d="m8 6-4 4 4 4" /></>,
    redo: <><path d="M20 10H10a5 5 0 0 0 0 10h6" /><path d="m16 6 4 4-4 4" /></>,
    cut: <><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" />
        <path d="M8.3 15.7 19 4" /><path d="M15.7 15.7 5 4" /></>,
    copy: <><rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M15 5.5A1.5 1.5 0 0 0 13.5 4H6a2 2 0 0 0-2 2v7.5A1.5 1.5 0 0 0 5.5 15" /></>,
    paste: <><rect x="5" y="5" width="14" height="16" rx="2" />
        <path d="M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1" /><path d="M9 12h6" /><path d="M9 16h4" /></>,
    trash: <><path d="M4 7h16" /><path d="M9 7V4h6v3" />
        <path d="M6 7v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7" /><path d="M10 11v6" /><path d="M14 11v6" /></>,
    crop: <><path d="M6 2v16h16" /><path d="M2 6h16v16" /></>,
    /* 合并：两块拼到一起，中间那道缝没了。和 cut 是一对反义词。 */
    merge: <><rect x="2.5" y="9" width="8" height="6" rx="1.5" />
        <rect x="13.5" y="9" width="8" height="6" rx="1.5" /><path d="M10.5 12h3" /></>,
    plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,

    wave: <><path d="M2 12h2" /><path d="M6 8v8" /><path d="M10 4v16" /><path d="M14 7v10" />
        <path d="M18 10v4" /><path d="M22 12h-2" /></>,
    spectrum: <><path d="M3 20V9" /><path d="M7.5 20V4" /><path d="M12 20v-8" />
        <path d="M16.5 20V6" /><path d="M21 20v-5" /></>,
    notes: <><circle cx="7" cy="17" r="2.5" /><circle cx="18" cy="15" r="2.5" />
        <path d="M9.5 17V6l11-2v11" /></>,
    knob: <><circle cx="12" cy="12" r="8" /><path d="M12 7v5" /></>,

    select: <><path d="M4 4h5" /><path d="M15 4h5v5" /><path d="M20 15v5h-5" />
        <path d="M9 20H4v-5" /><path d="M4 9V4" /></>,
    envelope: <><path d="M3 19c4 0 4-11 8-11s5 11 10 11" /><circle cx="3" cy="19" r="1.6" fill="currentColor" />
        <circle cx="11" cy="8" r="1.6" fill="currentColor" /></>,
    'fade-in': <><path d="M3 20 21 5" /><path d="M3 20h18" /></>,
    'fade-out': <><path d="M3 5 21 20" /><path d="M3 20h18" /></>,
    reverse: <><path d="M20 8H8a4 4 0 0 0 0 8h4" /><path d="m11 4 4 4-4 4" /></>,
    normalize: <><path d="M4 12h16" /><path d="M7 7v10" /><path d="M12 4v16" /><path d="M17 7v10" />
        <path d="M2 4h2" /><path d="M20 4h2" /></>,

    rect: <rect x="4" y="6" width="16" height="12" rx="1.5" strokeDasharray="3 2.5" />,
    lasso: <><path d="M12 4c4.4 0 8 2.5 8 5.5S16.4 15 12 15c-1.4 0-2.8-.3-4-.7" />
        <path d="M6.6 13.6C5 12.6 4 11.2 4 9.5" /><path d="M8 14.5c-.6 2-.2 4 1.5 5.5" />
        <circle cx="10.5" cy="20.5" r="1.5" /></>,
    brush: <><path d="M17 3.5a2.1 2.1 0 0 1 3 3L11 15.5 7 17l1.5-4z" />
        <path d="M5 19c1.5-1 3 0 2.5 1.5C7 22 4 21.5 3 21c1.2-.4 1.6-1.2 2-2z" /></>,
    harmonic: <><path d="M3 6h18" /><path d="M3 11h18" /><path d="M3 16h18" />
        <circle cx="8" cy="6" r="1.6" fill="currentColor" /><circle cx="8" cy="11" r="1.6" fill="currentColor" />
        <circle cx="8" cy="16" r="1.6" fill="currentColor" /></>,
    column: <rect x="8" y="3" width="8" height="18" rx="1.5" strokeDasharray="3 2.5" />,
    row: <rect x="3" y="8" width="18" height="8" rx="1.5" strokeDasharray="3 2.5" />,
    heal: <><path d="M12 4v16" /><path d="M4 12h16" /><circle cx="12" cy="12" r="9" strokeDasharray="3 3" /></>,

    pencil: <><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /><path d="m14 6 4 4" /></>,
    eraser: <><path d="m4 16 8-8 6 6-4 4H6z" /><path d="M9 21h11" /></>,
    magnet: <><path d="M5 4v8a7 7 0 0 0 14 0V4" /><path d="M5 9h5" /><path d="M14 9h5" />
        <path d="M5 4h5v5" /><path d="M14 4h5v5" /></>,
    chord: <><circle cx="6" cy="18" r="2.2" /><circle cx="12" cy="15" r="2.2" />
        <circle cx="18" cy="12" r="2.2" /><path d="M8.2 18V6" /><path d="M14.2 15V6" />
        <path d="M20.2 12V6" /><path d="M8.2 6h12" /></>,
    keyboard: <><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M7 6v8" />
        <path d="M12 6v8" /><path d="M17 6v8" /></>,
    drum: <><ellipse cx="12" cy="8" rx="8" ry="3.5" /><path d="M4 8v7c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5V8" />
        <path d="m6 10 4 4" /><path d="m18 10-4 4" /></>,
    staff: <><path d="M3 6h18" /><path d="M3 9.5h18" /><path d="M3 13h18" /><path d="M3 16.5h18" />
        <path d="M3 20h18" /></>,
    numbered: <><path d="M4 8V5H2" /><path d="M9 5h3v3H9v3h3" /><path d="M17 5h3l-2.5 6" />
        <path d="M2 18h20" /></>,
    piano: <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M7 4v9" />
        <path d="M12 4v9" /><path d="M17 4v9" /><rect x="5" y="4" width="3" height="7" fill="currentColor" stroke="none" />
        <rect x="15" y="4" width="3" height="7" fill="currentColor" stroke="none" /></>,

    mute: <><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="m17 9 4 6" /><path d="m21 9-4 6" /></>,
    solo: <><path d="M12 3v18" /><path d="M7 7v10" /><path d="M17 7v10" /><path d="M3 10v4" />
        <path d="M21 10v4" /></>,
    volume: <><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7" /></>,
    pan: <><circle cx="12" cy="12" r="8" /><path d="M12 4v4" /><path d="m6.5 6.5 2.8 2.8" />
        <path d="m17.5 6.5-2.8 2.8" /></>,

    chevron: <path d="m9 5 7 7-7 7" />,
    'chevron-left': <path d="m15 5-7 7 7 7" />,
    close: <><path d="M6 6 18 18" /><path d="M18 6 6 18" /></>,
    download: <><path d="M12 3v12" /><path d="m7 11 5 5 5-5" /><path d="M4 20h16" /></>,
    upload: <><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M4 20h16" /></>,
    save: <><path d="M5 3h11l4 4v14H5z" /><path d="M8 3v6h7V3" /><rect x="8" y="13" width="8" height="8" /></>,
    dice: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="8.5" r="1.4" fill="currentColor" />
        <circle cx="15.5" cy="15.5" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /></>,
    mic: <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" />
        <path d="M12 18v4" /></>,
    blocks: <><rect x="3" y="4" width="18" height="6" rx="2" /><rect x="3" y="14" width="12" height="6" rx="2" />
        <path d="M8 10v4" /></>,
    check: <path d="m4 12 5 5L20 6" />,
    warn: <><path d="M12 3 22 20H2z" /><path d="M12 10v4" /><circle cx="12" cy="17.2" r="1" fill="currentColor" /></>,
    /* 溢出菜单。用图标而不是 `⋯` 字符 —— 字符的基线和字重跟着字体走，
       和旁边的线性图标放一起大小对不上。 */
    more: <><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" /></>,
    marker: <><path d="M6 21V4" /><path d="M6 5h11l-2.5 3.5L17 12H6" fill="currentColor" /></>,
    search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
    /* 文件夹。左上那个"耳朵"是它区别于一个普通方块的全部信息，别省。 */
    folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></>,
    /* 返回上一层。左箭头，**不是**转过来的 chevron —— chevron 在这套界面里
       一直是"展开/收起"，拿它当返回，用户会以为那儿藏着一个折叠面板。 */
    back: <><path d="M20 12H5" /><path d="m11 6-6 6 6 6" /></>,
    /* 网格视图。和 blocks 分开：那个是"积木"，这个是"按方块排"。 */
    grid: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>,

    settings: <><circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" /></>
};

export interface IconProps {
    name: IconName;
    /** 边长，CSS 像素。默认 16 —— 和 13px 的正文配起来正好。 */
    size?: number;
    className?: string;
}

export const Icon: React.FC<IconProps> = ({name, size = 16, className}) => (
    <svg
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
    >
        {P[name]}
    </svg>
);

export default Icon;
