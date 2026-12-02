import React from 'react';

/**
 * 描边和节点那几组开关的图标。
 *
 * 原来是「平 圆 方 / 实 虚 / 尖 弧 斜 / 内 中 外」这样的单字。单字省地方，但得先认字
 * 再想它指什么 —— 而这些选项本身就是**长相**上的差别，画出来一眼就分得清。
 *
 * 第一版画得太省：一根 4px 的短线，三种端点只差半个线宽，缩在 16px 里根本分不出
 * 来。现在每个图标都带一条**参照物** —— 端点旁边一条细竖线标出路径在哪里结束、
 * 转角画成一个粗折角、对齐画的是一个方框和压在它边上的粗带 —— 看的是「描边相对
 * 于路径落在哪」，而不是孤零零一根线。
 *
 * 都画在 20×16 里，用 currentColor，选中态跟着按钮的前景色走。悬停仍然有文字提示。
 */

const box = (children: React.ReactNode): React.ReactElement => (
    <svg width="20" height="16" viewBox="0 0 20 16" fill="none" aria-hidden="true">
        {children}
    </svg>
);

/** 细的参照线：路径本身。 */
const guide = (d: string): React.ReactElement => (
    <path d={d} stroke="currentColor" strokeWidth="1.2" opacity="0.7" strokeLinecap="butt" />
);

/*
 * 端点：平头、圆头、方头。
 *
 * 粗线从左边画到 x=11 结束，那里立一条细竖线标出路径的终点：平头正好停在线上，
 * 圆头和方头都会越过去半个线宽 —— 差别就在竖线右边那一小块。
 */
const cap = (linecap: 'butt' | 'round' | 'square'): React.ReactElement => box(<>
    {guide('M11 1.5v13')}
    <path d="M2.5 8H11" stroke="currentColor" strokeWidth="6" strokeLinecap={linecap} />
</>);

export const CAP_ICONS = {
    butt: cap('butt'),
    round: cap('round'),
    square: cap('square')
};

/* 实线 / 虚线。 */
export const DASH_ICONS = {
    solid: box(<path d="M2.5 8h15" stroke="currentColor" strokeWidth="3.5" strokeLinecap="butt" />),
    dash: box(<path
        d="M2.5 8h15" stroke="currentColor" strokeWidth="3.5" strokeLinecap="butt"
        strokeDasharray="4 2.5"
    />)
};

/*
 * 转角：尖角、圆角、斜角。
 *
 * 一个粗的直角折在左上，线够粗、角够大，三种 join 的差别整个露在外面。
 */
const corner = (join: 'miter' | 'round' | 'bevel'): React.ReactElement => box(<>
    <path
        d="M5 15V5h12"
        stroke="currentColor" strokeWidth="6"
        strokeLinejoin={join} strokeLinecap="butt"
    />
</>);

export const JOIN_ICONS = {
    miter: corner('miter'),
    round: corner('round'),
    bevel: corner('bevel')
};

/*
 * 对齐：描边压在轮廓的里侧 / 骑在线上 / 外侧。
 *
 * 画一个大方块的右下角（其余出了画面；转角那组画的是左上角，两组别长得一样）：细线是图形的轮廓，半透明的粗带是描边，
 * 整条压在轮廓里面、骑在线上、还是整条贴在外面。只画一个角，是为了让线够长、
 * 带够宽，缩到按钮那么小还能看出带子在线的哪一边。
 *
 * 图形的**里面**先铺一层淡底。只有一条线和一条带的时候，那条粗带自己看着就像图
 * 形，于是「带在线的左上」到底是内还是外全看谁先入为主 —— 用户报过这两个图标是
 * 反的，其实偏移一直是对的（画布上的渲染也是这么落的），缺的是「哪边是图形里面」
 * 这个交待。铺了底之后，带子压在底色上就是内描边，露在底色外就是外描边。
 */
const align = (offset: number): React.ReactElement => box(<>
    <path d="M-1 11H14V-1H-1Z" fill="currentColor" opacity="0.16" />
    <path
        d={`M-1 ${11 - offset}H${14 - offset}V-1`}
        stroke="currentColor" strokeWidth="4" opacity="0.55" strokeLinecap="butt"
    />
    <path d="M-1 11H14V-1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="butt" />
</>);

export const ALIGN_ICONS = {
    inside: align(2),
    center: align(0),
    outside: align(-2)
};

/** 节点那几个还是 16×16 的正方形。 */
const box16 = (children: React.ReactNode): React.ReactElement => (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        {children}
    </svg>
);

/*
 * 节点类型：曲线点、折线点、不对称点。
 *
 * 画的就是画布上那个点自己的样子 —— 一段路径穿过锚点，两侧带手柄。圆点是平滑点、
 * 方点是折角，跟覆盖层的画法一致（见 overlay.ts），所以图标和画布上看到的能对上。
 */
const nodeIcon = (
    kind: 'smooth' | 'sharp' | 'tangent'
): React.ReactElement => {
    const stroke = {stroke: 'currentColor', strokeWidth: 1.3, fill: 'none'} as const;
    if (kind === 'sharp') {
        return box16(<>
            <path d="M2.5 12.5L8 4l5.5 8.5" {...stroke} />
            <rect x="5.9" y="1.9" width="4.2" height="4.2" fill="currentColor" />
        </>);
    }
    // 平滑点：两侧手柄成一条直线；不对称：一长一短，方向仍相反。
    const left = kind === 'smooth' ? 2.5 : 4.5;
    return box16(<>
        <path d="M2.5 12.5C5 12.5 5.5 5 8 5s3 7.5 5.5 7.5" {...stroke} />
        <path d={`M${left} 5h${8 - left + (kind === 'smooth' ? 3.5 : 2)}`}
            stroke="currentColor" strokeWidth="1.1" opacity="0.55" />
        <circle cx={left} cy="5" r="1.4" fill="currentColor" opacity="0.55" />
        <circle cx={kind === 'smooth' ? 11.5 : 10} cy="5" r="1.4"
            fill="currentColor" opacity="0.55" />
        <circle cx="8" cy="5" r="2.3" fill="currentColor" />
    </>);
};

export const NODE_ICONS = {
    smooth: nodeIcon('smooth'),
    sharp: nodeIcon('sharp'),
    tangent: nodeIcon('tangent')
};

/** 删掉一个点。 */
export const DELETE_NODE_ICON = box16(<>
    <path
        d="M3 5h10M6.5 5V3.5h3V5M4.5 5l.6 8h5.8l.6-8"
        stroke="currentColor" strokeWidth="1.3" fill="none"
        strokeLinecap="round" strokeLinejoin="round"
    />
</>);
