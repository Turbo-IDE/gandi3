import React from 'react';

/**
 * 舞台控制条右边那一组的图标。
 *
 * 一套画法：24 的网格、1.6 的线、圆头圆角、颜色跟着 `currentColor`。开着 / 悬停 / 灭着
 * 的颜色全归 CSS（controls.css 的 `.tool`），图标自己不带颜色 —— 以前加速和编译是橙色的
 * 实心图，全屏是一张灰色的 <img>，画中画又是另一种线条图，摆在一排里四种样子。
 */
const Icon: React.FC<{children: React.ReactNode}> = ({children}) => (
    <svg
        viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >{children}</svg>
);

export const TurboIcon: React.FC = () => (
    <Icon><path d="M13.2 3 5.5 13.4h5.6L10.4 21l7.8-10.4h-5.6L13.2 3z" /></Icon>
);

export const CompileIcon: React.FC = () => (
    <Icon><path d="M8.2 7.2 3.5 12l4.7 4.8M15.8 7.2l4.7 4.8-4.7 4.8M13.4 4.6l-2.8 14.8" /></Icon>
);

export const PipIcon: React.FC = () => (
    <Icon>
        <rect x="2.8" y="4.6" width="18.4" height="14.8" rx="2.4" />
        <rect x="11.6" y="11.4" width="7.6" height="6" rx="1.4" fill="currentColor" stroke="none" />
    </Icon>
);

export const FullscreenIcon: React.FC = () => (
    <Icon><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></Icon>
);

export const UnfullscreenIcon: React.FC = () => (
    <Icon><path d="M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5" /></Icon>
);
