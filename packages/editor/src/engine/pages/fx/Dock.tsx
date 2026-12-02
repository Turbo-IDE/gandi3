import React from 'react';

/**
 * 右栏：现在调的是谁。头一行是它的图标、名字和一句小字（「点光 · 走路 4 帧共用」「只这张造型」），
 * 下面一条可选的横条放「整组 / 只这一帧」这类说清楚改到哪儿的开关，再下面是各节。
 *
 * 不浮在画布上：和碰撞页一样是固定的一栏，和画布之间一条线。
 */
export const Dock: React.FC<{
    icon: React.ReactNode;
    title: string;
    sub?: React.ReactNode;
    /** 图标的颜色（灯用它自己的颜色）。 */
    tint?: string;
    right?: React.ReactNode;
    /** 头下面那一条（改到哪一层）。 */
    bar?: React.ReactNode;
    children: React.ReactNode;
}> = ({icon, title, sub, tint, right, bar, children}) => (
    <aside className="fx-right">
        <div className="fx-what">
            <span
                className="fx-what-icon"
                style={tint ? {color: tint, background: `color-mix(in srgb, ${tint} 18%, transparent)`} : undefined}
            >{icon}</span>
            <span className="fx-what-text">
                <span className="fx-what-title">{title}</span>
                {sub ? <span className="fx-what-sub">{sub}</span> : null}
            </span>
            {right}
        </div>
        {bar ? <div className="fx-what-bar">{bar}</div> : null}
        <div className="fx-right-body p2-design">{children}</div>
    </aside>
);
