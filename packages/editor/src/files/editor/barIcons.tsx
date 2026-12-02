import React from 'react';

/**
 * 路径条和空状态用的几枚线条图标：16 格、线宽 1.5、圆头，颜色跟着文字（currentColor）。
 * 只有这里用，不往公共图标库里加。
 */

const Svg: React.FC<{children: React.ReactNode; size?: number}> = ({children, size = 16}) => (
    <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
    >{children}</svg>
);

export const CopyIcon: React.FC = () => (
    <Svg>
        <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.6" />
        <path d="M10.5 3.5v-.4A1.1 1.1 0 0 0 9.4 2H3.6A1.6 1.6 0 0 0 2 3.6v5.8a1.1 1.1 0 0 0 1.1 1.1h.4" />
    </Svg>
);

export const EyeIcon: React.FC = () => (
    <Svg>
        <path d="M1.5 8S3.8 3.5 8 3.5 14.5 8 14.5 8 12.2 12.5 8 12.5 1.5 8 1.5 8Z" />
        <circle cx="8" cy="8" r="1.9" />
    </Svg>
);

export const CodeIcon: React.FC = () => (
    <Svg>
        <path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
    </Svg>
);

/** 空状态里那枚大一点的「文件」。 */
export const EmptyFileIcon: React.FC = () => (
    <Svg size={36}>
        <path d="M9.5 1.8H4.6A1.6 1.6 0 0 0 3 3.4v9.2a1.6 1.6 0 0 0 1.6 1.6h6.8a1.6 1.6 0 0 0 1.6-1.6V5.3L9.5 1.8Z" />
        <path d="M9.3 1.9v2.6a.8.8 0 0 0 .8.8h2.7M5.6 8.4h4.8M5.6 10.9h3.2" />
    </Svg>
);
