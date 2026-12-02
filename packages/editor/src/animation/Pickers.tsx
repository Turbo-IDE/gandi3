import React from 'react';
import {
    LuAperture, LuCheck, LuEye, LuFocus, LuGhost, LuGrid3X3, LuLayoutGrid, LuMoveHorizontal, LuMoveVertical, LuPalette,
    LuRotateCw, LuStretchHorizontal, LuStretchVertical, LuSun, LuTornado
} from 'react-icons/lu';
import {AnchorPop, type PopRect} from '@/ui/AnchorPop';
import {t, tm} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';
import {costumeKey} from '@/vm/tree';
import type {TrackProp} from './model';
import {shortName, trackInfo, type Any} from './shared';

/**
 * 时间轴上两颗「+」的挑选浮层，贴着按钮弹出（AnchorPop，同光与粒子页加灯、加发射器），不用右键菜单：
 *  - 属性轨道：分三组的小格子，图标 + 名字，已经有的打勾、点不动；
 *  - 加一帧：这个物体的造型缩略图，点一张加一帧，浮层不关，可以连着加。
 */

export const TRACK_ICONS: Record<TrackProp, React.ReactNode> = {
    offsetX: <LuMoveHorizontal size={16} />,
    offsetY: <LuMoveVertical size={16} />,
    rotation: <LuRotateCw size={16} />,
    scaleX: <LuStretchHorizontal size={16} />,
    scaleY: <LuStretchVertical size={16} />,
    ghost: <LuGhost size={16} />,
    brightness: <LuSun size={16} />,
    color: <LuPalette size={16} />,
    fisheye: <LuFocus size={16} />,
    whirl: <LuTornado size={16} />,
    pixelate: <LuGrid3X3 size={16} />,
    mosaic: <LuLayoutGrid size={16} />,
    visible: <LuEye size={16} />
};

const GROUPS: Array<{title: string; props: TrackProp[]}> = [
    {title: tm('变换'), props: ['offsetX', 'offsetY', 'rotation', 'scaleX', 'scaleY']},
    {title: tm('特效'), props: ['ghost', 'brightness', 'color', 'fisheye', 'whirl', 'pixelate', 'mosaic']},
    {title: tm('显隐'), props: ['visible']}
];

/** 轨道的色调（时间轴上轨道头的图标、关键帧、连线用）：变换借运动类的蓝，特效借外观类的紫，显隐借控制类的橙。 */
export const trackTone = (prop: TrackProp): 'motion' | 'looks' | 'control' =>
    (GROUPS[0].props.includes(prop) ? 'motion' : prop === 'visible' ? 'control' : 'looks');

export const TrackPicker: React.FC<{
    anchor: PopRect;
    opener: Element | null;
    has: TrackProp[];
    onPick: (prop: TrackProp) => void;
    onClose: () => void;
}> = ({anchor, opener, has, onPick, onClose}) => (
    <AnchorPop anchor={anchor} opener={opener} label={t('添加属性轨道')} className="anim-pick" width={312} onClose={onClose}>
        {GROUPS.map(g => (
            <div key={g.title} className="anim-pick-group">
                <div className="anchor-pop-title">{t(g.title)}</div>
                <div className="anim-pick-grid">
                    {g.props.map(prop => {
                        const on = has.includes(prop);
                        return (
                            <button type="button" key={prop} className={`anim-pick-tile${on ? ' is-had' : ''}`} disabled={on}
                                title={on ? t('这条轨道已经有了') : undefined}
                                onClick={() => {
                                    onPick(prop);
                                    onClose();
                                }}>
                                <span className="anim-pick-icon">{on ? <LuCheck size={16} /> : TRACK_ICONS[prop]}</span>
                                <span className="anim-pick-name">{t(trackInfo(prop).label)}</span>
                            </button>
                        );
                    })}
                </div>
            </div>
        ))}
    </AnchorPop>
);

export const FramePicker: React.FC<{
    anchor: PopRect;
    opener: Element | null;
    target: Any;
    /** 这个物体的造型全名，按顺序。 */
    frames: readonly string[];
    /** 这个片段里每张造型已经用了几次（缩略图角上标出来）。 */
    used: Record<string, number>;
    onPick: (full: string) => void;
    onClose: () => void;
}> = ({anchor, opener, target, frames, used, onPick, onClose}) => {
    const costumes: Any[] = target?.sprite?.costumes ?? [];
    const byName = new Map(costumes.map(c => [costumeKey(c), c]));
    // 按文件夹分组：外观组、子文件夹各一组，根下的一组
    const groups = new Map<string, string[]>();
    for (const full of frames) {
        const at = full.lastIndexOf('//');
        const folder = at > 0 ? full.slice(0, at) : '';
        if (!groups.has(folder)) {
            groups.set(folder, []);
        }
        groups.get(folder)?.push(full);
    }
    return (
        <AnchorPop anchor={anchor} opener={opener} label={t('加一帧')} className="anim-pick is-frames" width={360} onClose={onClose}>
            {[...groups].map(([folder, list]) => (
                <div key={folder} className="anim-pick-group">
                    {groups.size > 1 || folder ? <div className="anchor-pop-title">{folder ? folder.split('//').join(' / ') : t('根目录')}</div> : null}
                    <div className="anim-pick-frames">
                        {list.map(full => {
                            const c = byName.get(full);
                            const n = used[full] ?? 0;
                            return (
                                <button type="button" key={full} className="anim-pick-frame" title={full} onClick={() => onPick(full)}>
                                    <span className="anim-pick-thumb">
                                        {c ? <AssetThumb asset={c.asset} size={64} /> : <LuAperture size={18} />}
                                        {n ? <em className="anim-pick-count">{n}</em> : null}
                                    </span>
                                    <span className="anim-pick-name">{shortName(full)}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            ))}
        </AnchorPop>
    );
};
