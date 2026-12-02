import React, {useEffect, useMemo, useRef, useState} from 'react';
import {useDock} from '@/dock/DockContext';
import {findNode, isGroup, type DockLayout} from '@/dock/model';
import {PRESETS} from '@/dock/presets';
import {applyToolboxState, readToolboxState} from '@/dock/toolboxState';
import {applyTheme} from '@/themes/apply';
import {currentTheme, findTheme} from '@/themes/store';
import {t, tm} from '@/i18n';
import cargsImg from './media/cargs.webp';
import cblockImg from './media/cblock.webp';
import commentsImg from './media/comments.webp';
import costumeImg from './media/costume.webp';
import customImg from './media/custom.webp';
import expandImg from './media/expand.webp';
import filesImg from './media/files.webp';
import framesImg from './media/frames.webp';
import minimapImg from './media/minimap.webp';
import pagesImg from './media/pages.webp';
import quickaddImg from './media/quickadd.webp';
import replaceImg from './media/replace.webp';
import restoreImg from './media/restore.webp';
import searchImg from './media/search.webp';
import debugImg from './media/debug.webp';
import globalImg from './media/global.webp';
import lightingImg from './media/lighting.webp';
import particlesImg from './media/particles.webp';
import soundImg from './media/sound.webp';
import tilemapImg from './media/tilemap.webp';

/**
 * 引导里「真的动给你看」的那几步。
 *
 * 布局、主题、舞台跟页签都是编辑器自己在换，不是录像：说「能换」不如当场换一遍。所以这里
 * 碰的都是用户的真状态，离开这一步一定要原样放回去 —— 主题走 applyTheme 只改画面、不存盘；
 * 布局没有只预览的接口，进来时拍快照、走时放回。
 */

export type LiveKind = 'tabs' | 'library' | 'layouts' | 'themes' | GalleryKind;
export type GalleryKind = 'more' | 'organise' | 'advanced' | 'speed';

const THEME_IDS = ['ocean', 'sand', 'ember', 'candy', 'pixel'];
const TAB_PANELS = [
    {id: 'blocks', label: tm('工作区')},
    {id: 'costumes', label: tm('造型')},
    {id: 'sounds', label: tm('声音')}
];
const GALLERIES: Record<GalleryKind, {src: string; label: string; text: string}[]> = {
    organise: [
        {src: framesImg, label: tm('代码框'), text: tm('将一组脚本框在一起，可以命名、整体移动和折叠。')},
        {src: pagesImg, label: tm('积木页'), text: tm('将一个角色的脚本分成多页，随时切换。')},
        {src: commentsImg, label: tm('注释'), text: tm('注释支持 Markdown，可以写成一份说明。')}
    ],
    advanced: [
        {src: customImg, label: tm('自制积木'), text: tm('自制积木可以是普通、返回值或布尔形状。')},
        {src: cblockImg, label: tm('C 形积木'), text: tm('添加积木堆后，自制积木会变成 C 形，调用时可以把积木放进 C 口。')},
        {src: cargsImg, label: tm('积木堆参数'), text: tm('将每轮的值传给 C 口内的积木。')},
        {src: globalImg, label: tm('全局积木'), text: tm('一处定义，所有角色都能调用；修改定义后，各处调用一起更新。')},
        {src: expandImg, label: tm('可扩展参数'), text: tm('部分积木可以用 ➕ ➖ 增减参数。')},
        {src: filesImg, label: tm('代码文件'), text: tm('在作品中存放和编辑 Python、JSON、JavaScript 等文件。')}
    ],
    speed: [
        {src: searchImg, label: tm('全局搜索'), text: tm('按 Ctrl + F 搜索，支持拼音，可以直接跳转到积木。')},
        {src: quickaddImg, label: tm('快捷添加'), text: tm('在工作区按鼠标中键，输入一句话即可添加一串积木。')},
        {src: replaceImg, label: tm('查找替换'), text: tm('按 Ctrl + H 批量替换作品中的值和积木。')},
        {src: restoreImg, label: tm('版本历史'), text: tm('停止编辑后自动保存版本，可在「版本历史」中预览和还原。')},
        {src: minimapImg, label: tm('小地图'), text: tm('通过工作区缩略图快速定位脚本。')}
    ],
    more: [
    {src: lightingImg, label: tm('光照'), text: tm('为场景添加光源和环境光效果。')},
    {src: tilemapImg, label: tm('地图'), text: tm('绘制地形、关卡和迷宫。')},
    {src: particlesImg, label: tm('粒子'), text: tm('制作火焰、烟雾、烟花和魔法效果。')},
    {src: soundImg, label: tm('声音'), text: tm('录音、编曲、钢琴卷帘和混音。')},
    {src: costumeImg, label: tm('造型'), text: tm('绘制和编辑角色造型。')},
    {src: debugImg, label: tm('调试'), text: tm('性能分析、断点和变量监视。')}
    ]
};
export const isGalleryKind = (kind: LiveKind): kind is GalleryKind => kind in GALLERIES;
const INTERVAL: Record<LiveKind, number> = {
    tabs: 2600, library: 2600, layouts: 2800, themes: 2400, more: 3200, organise: 3200, advanced: 3200, speed: 3200
};

const groupHolding = (layout: DockLayout, panel: string): {panels: string[]; active: string} | null => {
    const node = findNode(layout.root, n => isGroup(n) && n.panels.includes(panel));
    return node && isGroup(node) ? {panels: node.panels, active: node.active} : null;
};

/**
 * 引导开始时的样子，整段引导只拍这一次，每一步都放回这一份。
 *
 * 不能每步进来时各拍各的：相邻两步交接时，上一步的「放回去」还没画出来，这一步读到的还是
 * 上一步临时切的状态，会把它当成原样存下，用户最后就停在资源页上了。
 */
export interface TourOrigin {
    layout: DockLayout;
    toolbox: ReturnType<typeof readToolboxState>;
}

export const takeOrigin = (layout: DockLayout): TourOrigin => ({layout, toolbox: readToolboxState()});

const LiveDemo: React.FC<{kind: LiveKind; origin: TourOrigin}> = ({kind, origin}) => {
    const dock = useDock();
    const dockRef = useRef(dock);
    dockRef.current = dock;
    const [at, setAt] = useState(0);
    // 点过某一项就停在那里：人想细看时不能被自动切走。减弱动效的人也不自动切。
    const [held, setHeld] = useState(
        () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );

    const options = useMemo<{label: string; apply: () => void}[]>(() => {
        if (kind === 'tabs') {
            const inGroup = groupHolding(origin.layout, 'blocks')?.panels ?? [];
            return TAB_PANELS.filter(p => inGroup.includes(p.id)).map(p => ({
                label: p.label,
                apply: () => dockRef.current.activate(p.id)
            }));
        }
        if (kind === 'layouts') {
            return PRESETS.map(p => ({
                label: p.name,
                apply: () => {
                    dockRef.current.applyLayout(p.layout, {preset: true});
                    applyToolboxState(p.toolbox);
                }
            }));
        }
        if (kind === 'themes') {
            return THEME_IDS.flatMap(id => {
                const doc = findTheme(id);
                return doc ? [{label: doc.name, apply: () => applyTheme(doc, {crossfade: true})}] : [];
            });
        }
        if (kind === 'library') {
            return [{label: '', apply: () => dockRef.current.activate('library')}];
        }
        return GALLERIES[kind].map(g => ({label: g.label, apply: () => undefined}));
        // 选项只在进这一步时定一次：布局在这一步里会变，不能跟着重算。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind]);

    // 离开时放回去。放在单独的 effect 里，切换选项时不会触发。
    useEffect(() => {
        if (kind === 'tabs' || kind === 'library') {
            const active = groupHolding(origin.layout, kind === 'library' ? 'library' : 'blocks')?.active;
            return () => {
                if (active) {
                    dockRef.current.activate(active);
                }
            };
        }
        if (kind === 'layouts') {
            return () => {
                dockRef.current.applyLayout(origin.layout);
                applyToolboxState(origin.toolbox);
            };
        }
        if (kind === 'themes') {
            return () => applyTheme(currentTheme(), {crossfade: true});
        }
        return undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind]);

    useEffect(() => {
        options[at]?.apply();
    }, [at, options]);

    useEffect(() => {
        if (held || options.length < 2) {
            return undefined;
        }
        const timer = window.setInterval(() => setAt(i => (i + 1) % options.length), INTERVAL[kind]);
        return () => window.clearInterval(timer);
    }, [held, options.length, kind]);

    const gallery = isGalleryKind(kind) ? GALLERIES[kind] : null;
    if (gallery) {
        return (
            <div className="tour-show">
                <div className="tour-show-list" role="tablist">
                    {gallery.map((g, i) => (
                        <button
                            key={g.src}
                            type="button"
                            role="tab"
                            aria-selected={i === at}
                            className={`tour-show-item${i === at ? ' is-on' : ''}`}
                            onClick={() => {
                                setHeld(true);
                                setAt(i);
                            }}
                        >
                            <b>{t(g.label)}</b>
                            {i === at ? <span>{t(g.text)}</span> : null}
                            {/* 还有多久换下一项。key 带 at，每换一次重新走。 */}
                            {i === at && !held ? (
                                <i key={at} style={{animationDuration: `${INTERVAL[kind]}ms`}} />
                            ) : null}
                        </button>
                    ))}
                </div>
                <div className="tour-show-view" aria-hidden="true">
                    {gallery.map((g, i) => (
                        <img key={g.src} src={g.src} alt="" className={i === at ? 'is-on' : ''} />
                    ))}
                </div>
            </div>
        );
    }
    return (
        <div className="tour-live">
            {options.length > 1 ? (
                <div className="tour-chips" role="tablist">
                    {options.map((o, i) => (
                        <button
                            key={o.label}
                            type="button"
                            role="tab"
                            aria-selected={i === at}
                            className={`tour-chip${i === at ? ' is-on' : ''}`}
                            onClick={() => {
                                setHeld(true);
                                setAt(i);
                            }}
                        >
                            {t(o.label)}
                            {i === at && !held ? (
                                <i key={at} style={{animationDuration: `${INTERVAL[kind]}ms`}} />
                            ) : null}
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
};

/**
 * 场景的示意图：三个小舞台轮流成为当前场景。
 *
 * 每一幕的内容都不一样，才说得清「每个场景都是一个独立的小作品」。这是示意，不是真画面，
 * 所以只用色块和轮廓，不去模仿真实的角色和积木。
 */
export const SceneDemo: React.FC = () => (
    <div className="tour-scenes" aria-hidden="true">
        <div className="tour-scene is-menu">
            <div className="tour-scene-stage">
                <i className="s-title" /><i className="s-sub" /><i className="s-btn" />
            </div>
            <b>{t('菜单')}</b>
        </div>
        <div className="tour-scene is-level">
            <div className="tour-scene-stage">
                <i className="s-ground" /><i className="s-plat" /><i className="s-hero" /><i className="s-coin" />
            </div>
            <b>{t('第一关')}</b>
        </div>
        <div className="tour-scene is-boss">
            <div className="tour-scene-stage">
                <i className="s-ground" /><i className="s-boss" /><i className="s-hero" />
            </div>
            <b>{t('Boss 战')}</b>
        </div>
    </div>
);

export default LiveDemo;
