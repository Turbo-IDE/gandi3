/**
 * 「输入」面板的图标：16 格、线宽 1.5 的线描，和编辑器里别的小图标一个重量。
 * 动作只有一种，列表、标题、试玩栏共用一颗键帽。
 */
import React from 'react';
import type {Device} from './model';

const Svg: React.FC<{size?: number; children: React.ReactNode}> = ({size = 16, children}) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

export const IconPlus: React.FC = () => <Svg><path d="M8 3.5v9M3.5 8h9" /></Svg>;
export const IconMore: React.FC = () => <Svg><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.2" /></Svg>;
export const IconUndo: React.FC = () => <Svg><path d="M5.5 4 2.5 7l3 3" /><path d="M2.5 7h7a4 4 0 0 1 0 8H7" /></Svg>;
export const IconRedo: React.FC = () => <Svg><path d="m10.5 4 3 3-3 3" /><path d="M13.5 7h-7a4 4 0 0 0 0 8H9" /></Svg>;
export const IconFlag: React.FC = () => (
    <Svg><path d="M3.5 14V2.5" /><path d="M3.5 3c3-1.6 5 1.4 9 0v6c-4 1.4-6-1.6-9 0" fill="currentColor" fillOpacity=".18" /></Svg>
);
export const IconArrow: React.FC = () => <Svg><path d="M6 3.5 10.5 8 6 12.5" /></Svg>;
export const IconStop: React.FC = () => <Svg><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" /></Svg>;
export const IconPanel: React.FC = () => <Svg><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M10 3v10" /></Svg>;

/** 动作：一颗键帽。 */
export const ActionIcon: React.FC<{size?: number}> = ({size}) => (
    <Svg size={size}>
        <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
        <path d="M5 11h6" />
    </Svg>
);

/** 移动输入：四向箭头。 */
export const MoveIcon: React.FC<{size?: number}> = ({size}) => (
    <Svg size={size}>
        <path d="M8 2v12M2 8h12" />
        <path d="M6.3 3.7 8 2l1.7 1.7M6.3 12.3 8 14l1.7-1.7M3.7 6.3 2 8l1.7 1.7M12.3 6.3 14 8l-1.7 1.7" />
    </Svg>
);

export const GroupIcon: React.FC = () => (
    <Svg><path d="m8 2.5 5.5 3L8 8.5l-5.5-3L8 2.5z" /><path d="m2.5 8.2 5.5 3 5.5-3M2.5 10.8l5.5 3 5.5-3" /></Svg>
);

export const TouchIcon: React.FC = () => (
    <Svg><rect x="4" y="1.75" width="8" height="12.5" rx="1.75" /><path d="M7 11.75h2" /></Svg>
);

export const DeviceIcon: React.FC<{device: Device}> = ({device}) => {
    if (device === 'pad') {
        return (
            <Svg>
                <path d="M5 4.5h6c2 0 3 1.6 3.3 3.5l.4 2.7c.2 1.4-1.4 2.2-2.4 1.2L10.6 10H5.4l-1.7 1.9c-1 1-2.6.2-2.4-1.2L1.7 8C2 6.1 3 4.5 5 4.5z" />
                <path d="M4.5 6.5v2.5M3.25 7.75h2.5" />
                <path d="M11 7h.01M12.3 8.4h.01" strokeWidth="2" />
            </Svg>
        );
    }
    if (device === 'touch') {
        return (
            <Svg>
                <path d="M6.5 8V3.25a1.25 1.25 0 0 1 2.5 0V7.5l3.3.8c.8.2 1.3 1 1.1 1.8l-.8 3.4a1.5 1.5 0 0 1-1.5 1.1H8a1.5 1.5 0 0 1-1.2-.6L4.3 10.6a1.1 1.1 0 0 1 1.6-1.5L6.5 9.7" />
            </Svg>
        );
    }
    return (
        <Svg>
            <rect x="1.5" y="3.5" width="13" height="9" rx="1.5" />
            <path d="M4 6.25h.01M6.5 6.25h.01M9 6.25h.01M11.5 6.25h.01M4.5 9.75h7" strokeWidth="1.6" />
        </Svg>
    );
};
