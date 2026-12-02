import React from 'react';
import {LuChevronDown, LuImages, LuPlus} from 'react-icons/lu';
import {t} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';

/** Shared presentation for role costumes and file-owned animation frames. */
export const FrameTimelineShell = React.forwardRef<HTMLDivElement, {
    collapsed: boolean; title: string; count: number; onToggle: () => void;
    onAdd?: (event: React.MouseEvent<HTMLButtonElement>) => void;
    addTitle?: string; style?: React.CSSProperties; grip?: React.ReactNode;
    children: React.ReactNode; className?: string; label?: string;
    /** 标题条最左边、折叠开关之前的东西（GIF 帧编辑的「返回」）。 */
    lead?: React.ReactNode;
    /** 标题条最右边的东西（GIF 帧编辑的保存）。 */
    tail?: React.ReactNode;
}>(({collapsed, title, count, onToggle, onAdd, addTitle, style, grip, children, className = '', label, lead, tail}, ref) =>
    <div className={`p2-timeline${collapsed ? ' is-collapsed' : ''}${className ? ` ${className}` : ''}`}
        ref={ref} style={style} aria-label={label}>
        {!collapsed ? grip : null}
        <div className="p2-tl-head">
            {lead}
            <button type="button" className="p2-tl-header" aria-expanded={!collapsed}
                title={collapsed ? t('展开{noun}条', {noun: title}) : t('收起{noun}条', {noun: title})}
                onClick={onToggle}>
                <LuImages size={15} /><span>{title}</span><em>{count}</em>
                <LuChevronDown size={16} className="p2-tl-chev" />
            </button>
            {onAdd ? <button type="button" className="p2-tl-add" title={addTitle}
                onClick={onAdd}><LuPlus size={16} /></button> : null}
            {tail}
        </div>
        <div className="p2-tl-body">{children}</div>
    </div>);
FrameTimelineShell.displayName = 'FrameTimelineShell';

/** The exact thumbnail/number presentation used by both timeline adapters. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const FrameThumbnail: React.FC<{url?: string | null; asset?: any; index: number; name: string; badge?: React.ReactNode}> =
    ({url, asset, index, name, badge}) => <>
        <span className="p2-tl-thumb">
            {asset ? <AssetThumb asset={asset} size={192} /> : (url ? <img src={url} alt="" draggable={false} /> : null)}
            {badge}
        </span>
        <span className="p2-tl-num">{index + 1}<i>·</i><b>{name}</b></span>
    </>;
