import React, {useEffect, useRef, useState} from 'react';
import {
    LuArrowLeft, LuBlend, LuChevronDown, LuCopyPlus, LuEllipsis, LuLayers, LuMoveLeft, LuMoveRight,
    LuPlay, LuSquare, LuTimer, LuTrash2
} from 'react-icons/lu';
import type {GifDocument} from '@/files/gifFrames';
import {t} from '@/i18n';
import {FrameThumbnail, FrameTimelineShell} from './FrameTimeline';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {gifGroupsAt, type GifTweenGroup} from './gifTweenGroups';

/**
 * GIF 的帧编辑条：造型窗口底下那一条，改的是一个 GIF（作品里的文件，或者角色的一张 GIF 造型）。
 *
 *     ←  🖼 名字 12                                            ● 未保存  保存
 *     ▶ 3/12 │ ⏱ 130 ms 全部 │ 洋葱皮 │ 复制 ← → 删除 │ 补间 3 ▾ │           ⋯
 *     [帧][帧][帧]…
 *
 * 一行控制，从左到右是「看 → 改这一帧 → 改帧的排列 → 生成帧」；不常用的两件（把帧变成造型、
 * 另存为视频）收在最右边的「⋯」里。回去和保存在标题条上，不另占一条。
 * 这里只发回调，帧怎么改由上面（PaintPanel / CostumeEditor）做。
 */

const TWEEN_COUNTS = [1, 2, 3, 5, 8, 12];

const GifTimeline: React.FC<{
    groups?: GifTweenGroup[]; onDissolveGroup?: (id: string) => void; onRemoveGroup?: (id: string) => void;
    gif: GifDocument; selected: number; playing: boolean; onion: boolean;
    onSelect: (at: number) => void; onPlay: () => void; onOnion: () => void;
    onDuplicate: (at?: number) => void; onMove: (by: -1 | 1, at?: number) => void; onRemove: (at?: number) => void;
    /** 改当前帧的延时；`all` 为真是把所有帧都设成这个数（整体调快调慢）。 */
    onDelay: (ms: number, all?: boolean) => void;
    onTween: (at?: number) => void; tweenCount: number; onTweenCount: (n: number) => void;
    creatingImages?: boolean; canCreateImages?: boolean; onCreateImages?: (at?: number) => void;
    exporting: boolean; canExport: boolean; onExport: () => void; onCancelExport: () => void;
    /** 标题条上显示的名字；不给就写「GIF」。 */
    name?: string;
    /** 有没保存的修改。 */
    dirty?: boolean;
    /** 别处把它改了（协作）：保存会盖掉那边的版本。 */
    stale?: boolean;
    onSave?: () => void;
    /** 回到角色的造型。 */
    onBack?: () => void;
    backTitle?: string;
    /** 来源是角色的一张造型时才有：拆成一帧一张造型，这张让位。 */
    onSplit?: () => void;
}> = ({
    groups = [], onDissolveGroup, onRemoveGroup, gif, selected, playing, onion, onSelect, onPlay, onOnion,
    onDuplicate, onMove, onRemove, onDelay, onTween, tweenCount, onTweenCount,
    creatingImages = false, canCreateImages = false, onCreateImages, exporting, canExport, onExport, onCancelExport,
    name, dirty = false, stale = false, onSave, onBack, backTitle, onSplit
}) => {
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    useEffect(() => setMenu(null), [gif, groups]);
    const count = gif.frames.length;
    const frameMenu = (event: React.MouseEvent, at: number): void => {
        event.preventDefault(); event.stopPropagation();
        const groupItems: ContextMenuItem[] = gifGroupsAt(groups, at).reverse().flatMap(group => [
            {label: t('解散补间组'), hint: t('{p} 张', {p: group.frames.length}), border: true, onClick: () => onDissolveGroup?.(group.id)},
            {label: t('删除补间组「{p}」', {p: group.id}), dangerous: true, disabled: group.frames.length >= count, onClick: () => onRemoveGroup?.(group.id)}
        ]);
        setMenu({x: event.clientX, y: event.clientY, items: [
            {label: t('创建副本'), onClick: () => onDuplicate(at)},
            {label: t('创建为图片'), disabled: creatingImages || !canCreateImages, onClick: () => onCreateImages?.(at)},
            {label: t('左移一帧'), disabled: at <= 0, onClick: () => onMove(-1, at)},
            {label: t('右移一帧'), disabled: at + 1 >= count, onClick: () => onMove(1, at)},
            {label: t('补间'), disabled: at + 1 >= count, onClick: () => onTween(at)},
            ...groupItems,
            {label: t('删除'), dangerous: true, border: true, disabled: count <= 1, onClick: () => onRemove(at)}
        ]});
    };
    /** 按钮正下方（条贴着底边，菜单自己会往上翻）开一个菜单。 */
    const menuAt = (event: React.MouseEvent<HTMLElement>, items: ContextMenuItem[]): void => {
        const box = event.currentTarget.getBoundingClientRect();
        setMenu({x: box.left, y: box.top, items});
    };
    const tweenMenu = (event: React.MouseEvent<HTMLElement>): void => menuAt(event, TWEEN_COUNTS.map(n => ({
        label: t('插入 {n} 张', {n}), hint: n === tweenCount ? '✓' : undefined, onClick: () => onTweenCount(n)
    })));
    const moreMenu = (event: React.MouseEvent<HTMLElement>): void => menuAt(event, [
        ...(onSplit ? [{
            label: t('拆分'), hint: t('每帧一张造型'), disabled: count === 0, onClick: onSplit
        }] : []),
        {
            label: creatingImages ? t('正在创建图片…') : t('批量创建图片'),
            hint: t('保留这个 GIF'),
            disabled: creatingImages || !canCreateImages || count === 0,
            onClick: () => onCreateImages?.()
        },
        exporting ? {label: t('取消导出'), border: true, onClick: onCancelExport} : {
            label: t('另存为 WebM'),
            hint: onSplit ? t('添加为视频造型') : t('保存为作品中的文件'),
            border: true,
            disabled: !canExport || count === 0,
            onClick: onExport
        }
    ]);
    const [collapsed, setCollapsed] = useState(false);
    const [height, setHeight] = useState(120);
    const [urls, setUrls] = useState<string[]>([]);
    const track = useRef<HTMLDivElement>(null);
    const thumbnails = useRef(new WeakMap<ImageData, string>());
    useEffect(() => {
        setUrls(gif.frames.map(frame => {
            const cached = thumbnails.current.get(frame.image);
            if (cached) return cached;
            const canvas = document.createElement('canvas');
            const scale = Math.min(1, 160 / Math.max(gif.width, gif.height));
            canvas.width = Math.max(1, Math.round(gif.width * scale));
            canvas.height = Math.max(1, Math.round(gif.height * scale));
            const original = document.createElement('canvas');
            original.width = gif.width; original.height = gif.height;
            original.getContext('2d')?.putImageData(frame.image, 0, 0);
            canvas.getContext('2d')?.drawImage(original, 0, 0, canvas.width, canvas.height);
            const url = canvas.toDataURL('image/png');
            thumbnails.current.set(frame.image, url);
            return url;
        }));
    }, [gif]);
    useEffect(() => {
        track.current?.querySelector<HTMLElement>(`[data-gif-frame="${selected}"]`)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    }, [selected]);
    const grip = (event: React.PointerEvent<HTMLDivElement>): void => {
        event.preventDefault();
        const start = event.clientY; const initial = height;
        const element = event.currentTarget; element.setPointerCapture(event.pointerId);
        const move = (e: PointerEvent): void => setHeight(Math.max(88, Math.min(152, initial + start - e.clientY)));
        const done = (): void => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', done); element.removeEventListener('pointercancel', done); };
        element.addEventListener('pointermove', move); element.addEventListener('pointerup', done); element.addEventListener('pointercancel', done);
    };
    const delay = gif.frames[selected]?.delayMs ?? 100;
    const sameDelay = gif.frames.every(frame => frame.delayMs === delay);
    const clampDelay = (value: string): number => Math.max(10, Math.min(60000, Number(value) || 10));
    return <><FrameTimelineShell collapsed={collapsed} title={name || 'GIF'} count={count}
        label={t('GIF 帧序列')} onToggle={() => setCollapsed(v => !v)}
        className="p2-gif" style={{['--p2-tl-track-h' as string]: `${height}px`}}
        lead={onBack ? <button type="button" className="p2-gif-back" onClick={onBack} title={backTitle ?? t('返回造型')}
            aria-label={backTitle ?? t('返回造型')}><LuArrowLeft size={15} /></button> : null}
        tail={onSave ? <span className="p2-gif-save">
            {stale ? <b role="status" title={t('文件已在别处更新；本地修改保留，保存将覆盖远端版本。')}>{t('已在别处更新')}</b> : null}
            {dirty ? <i>{t('未保存')}</i> : null}
            <button type="button" className={`p2-tl-text${dirty ? ' is-primary' : ''}`} disabled={!dirty} onClick={onSave}>
                {t('保存')}</button>
        </span> : null}
        grip={<div className="p2-tl-grip" role="separator" aria-orientation="horizontal"
            title={t('拖动调整高度，双击复位')} onPointerDown={grip} onDoubleClick={() => setHeight(120)} />}>
        <div className="p2-tl-controls">
            <div className="p2-tl-cluster">
                <button type="button" className={`p2-tl-play${playing ? ' is-on' : ''}`} onClick={onPlay}
                    title={playing ? t('暂停') : t('播放动图')} aria-label={playing ? t('暂停') : t('播放动图')} disabled={count < 2}>
                    {playing ? <LuSquare size={16} /> : <LuPlay size={16} />}</button>
                <span className="p2-tl-count">{selected + 1}<i>/</i>{count}</span>
            </div>
            <div className="p2-tl-cluster">
                <label className="p2-gif-delay" title={t('此帧的显示时长')}><LuTimer size={14} />
                    <input aria-label={t('延时')} type="number" min={10} max={60000} step={10}
                        value={delay} onChange={e => onDelay(clampDelay(e.target.value))} /> ms</label>
                <button type="button" className="p2-tl-toggle is-text" disabled={sameDelay || count < 2}
                    title={t('所有帧使用此延时')} onClick={() => onDelay(delay, true)}>{t('全部')}</button>
            </div>
            <div className="p2-tl-cluster">
                <button type="button" className={`p2-tl-toggle${onion ? ' is-on' : ''}`} aria-pressed={onion}
                    title={t('洋葱皮：半透明显示前后帧')} aria-label={t('洋葱皮')} onClick={onOnion}><LuLayers size={15} /></button>
            </div>
            <div className="p2-tl-cluster">
                <button type="button" className="p2-tl-toggle" title={t('复制当前帧')} aria-label={t('复制当前帧')}
                    onClick={() => onDuplicate()}><LuCopyPlus size={16} /></button>
                <button type="button" className="p2-tl-toggle" title={t('左移一帧')} aria-label={t('左移一帧')}
                    disabled={selected <= 0} onClick={() => onMove(-1)}><LuMoveLeft size={15} /></button>
                <button type="button" className="p2-tl-toggle" title={t('右移一帧')} aria-label={t('右移一帧')}
                    disabled={selected >= count - 1} onClick={() => onMove(1)}><LuMoveRight size={15} /></button>
                <button type="button" className="p2-tl-toggle" title={t('删除当前帧')} aria-label={t('删除当前帧')}
                    disabled={count <= 1} onClick={() => onRemove()}><LuTrash2 size={15} /></button>
            </div>
            <div className="p2-tl-cluster">
                <button type="button" className="p2-tl-toggle is-text" title={t('在当前帧与右侧一帧之间补间')}
                    disabled={selected + 1 >= count} onClick={() => onTween()}><LuBlend size={14} />{t('补间')}</button>
                <button type="button" className="p2-tl-toggle is-text p2-gif-count" title={t('过渡帧张数')} aria-label={t('过渡帧张数')}
                    onClick={tweenMenu}>{tweenCount}<LuChevronDown size={12} /></button>
            </div>
            <button type="button" className="p2-tl-toggle p2-gif-more" title={t('更多')} aria-label={t('更多')}
                onClick={moreMenu}><LuEllipsis size={16} /></button>
        </div>
        <div className="p2-tl-track-wrap"><div className="p2-tl-track" ref={track} tabIndex={0}
            onKeyDown={e => { if (e.target !== e.currentTarget) return;
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); onSelect(Math.max(0, Math.min(count - 1, selected + (e.key === 'ArrowLeft' ? -1 : 1)))); }
                if (e.key === 'Home') { e.preventDefault(); onSelect(0); }
                if (e.key === 'End') { e.preventDefault(); onSelect(count - 1); }
                if (e.key === ' ') { e.preventDefault(); if (count > 1) onPlay(); }
                if ((e.key === 'Delete' || e.key === 'Backspace') && count > 1) { e.preventDefault(); onRemove(); }
            }}>
            {gif.frames.map((frame, at) => <button type="button" key={at} data-gif-frame={at}
                className={`p2-tl-cell${at === selected ? ' is-current' : ''}${gifGroupsAt(groups, at).length ? ' is-tween' : ''}`} aria-pressed={at === selected}
                title={`${at + 1} · ${frame.delayMs}ms`} onClick={() => onSelect(at)} onContextMenu={e => frameMenu(e, at)}>
                {gifGroupsAt(groups, at).map((group, level) => <span key={group.id} data-gif-group={group.id}
                    className={`p2-tl-box is-l${level % 2}${group.frames[0] === at ? ' is-first' : ''}${group.frames[group.frames.length - 1] === at ? ' is-last' : ''}`}
                    style={{top: -7 + level * 2, bottom: 12 + level * 2}} />)}
                <FrameThumbnail url={urls[at]} index={at} name={`${frame.delayMs}ms`} />
            </button>)}
        </div></div>
    </FrameTimelineShell>{menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}</>;
};
export default GifTimeline;
