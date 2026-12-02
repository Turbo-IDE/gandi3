/*
 * 版本历史用到的几枚小图标：16 格、线宽 1.5，和 Lucide 一个画法。
 */
import React from 'react';

const svg = (children: React.ReactNode, size = 14): React.ReactElement => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
    </svg>
);

export const CloudIcon = (): React.ReactElement => svg(
    <path d="M4.6 12.4h6.9a2.9 2.9 0 0 0 .3-5.8 4.1 4.1 0 0 0-7.9 1.1 2.4 2.4 0 0 0 .7 4.7Z" />
);

export const StarIcon = ({filled}: {filled?: boolean}): React.ReactElement => svg(
    <path d="m8 2.2 1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.5l4-.6L8 2.2Z"
        fill={filled ? 'currentColor' : 'none'} />
);

export const MoreIcon = (): React.ReactElement => svg(<>
    <circle cx="3.5" cy="8" r=".6" fill="currentColor" />
    <circle cx="8" cy="8" r=".6" fill="currentColor" />
    <circle cx="12.5" cy="8" r=".6" fill="currentColor" />
</>);

export const EyeIcon = (): React.ReactElement => svg(<>
    <path d="M1.6 8s2.4-4.6 6.4-4.6S14.4 8 14.4 8s-2.4 4.6-6.4 4.6S1.6 8 1.6 8Z" />
    <circle cx="8" cy="8" r="1.9" />
</>);

export const RestoreIcon = (): React.ReactElement => svg(<>
    <path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8L2.6 5.8" />
    <path d="M2.6 2.6v3.2h3.2" />
</>);

export const PlusIcon = (): React.ReactElement => svg(<path d="M8 3.2v9.6M3.2 8h9.6" />);

export const ReleaseIcon = (): React.ReactElement => svg(<>
    <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5L8 1.9Z" />
    <path d="m2.6 5.1 5.4 3 5.4-3M8 8.1v5.8" />
</>);

export const SparkIcon = (): React.ReactElement => svg(
    <path d="M8 2.2v2.6M8 11.2v2.6M2.2 8h2.6M11.2 8h2.6M4 4l1.7 1.7M10.3 10.3 12 12M12 4l-1.7 1.7M5.7 10.3 4 12" />
);
