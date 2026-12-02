/**
 * 作品有多大：鼠标停在作品名上，从它底下展开一张小卡片。
 *
 * 原来是编辑器最底下一整条状态栏，后来缩成作品名旁边常驻的一个数（`9123 块`）。顶栏
 * 嫌挤，这个数也拿掉了，只留悬停：作品名本来就是「这个作品」的锚，停在它上面问「它有
 * 多大」顺理成章。代价是触屏上看不到 —— 那里没有悬停，这几个数也不急。
 *
 * 显示的东西：「这个角色多少块 / 全作品多少块」和一行「角色数 · 素材体积」。造型数和
 * 声音数不放 —— 真要看造型和声音，[资源库]面板把它们一张表列全了。
 *
 * 统计挂着监听的代价量过：129 角色 / 9123 积木的作品上一次全量扫描 3~11ms，攒 400ms、
 * 在 requestIdleCallback 里跑。数是怎么来的、为什么不拖慢编辑器，见 vm/projectStats.ts。
 */
import React, {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {primeProjectStats, projectStatsStore, type ProjectStats as Stats} from '@/vm/projectStats';
import {useTargets} from '@/vm/useTargets';
import {moduleName} from '@/vm/sprites';
import {fmtBytes} from '@/debug/inspect';
import './project-stats.css';
import {t as i18nT} from '@/i18n';

/** 停多久才展开。短到不用等，长到从旁边划过去不会乱弹。 */
const OPEN_MS = 260;
/** 移开多久才收。留一点回旋，手抖着划出去一下不用重新等。 */
const CLOSE_MS = 160;

/**
 * 浮层里的内容，只在展开时挂载。
 *
 * 单独一个组件是为了 `useTargets` —— 作品跑起来它一秒要来好几次，而外面那个读数
 * 是常驻的。把它关在这里，收起来的时候一次重渲染都不会有。
 *
 * @param props stats 是外面那份快照，不重新订阅
 * @returns 浮层内容
 */
const Detail: React.FC<{stats: Stats}> = ({stats}) => {
    const {targets, editingTargetId} = useTargets();
    // 用角色自己的名字当标签（「角色1」「舞台」），比「当前角色」更直接。
    const here = targets.find(t => t.id === editingTargetId) ?? null;
    /*
     * 舞台在 VM 里永远叫 "Stage"，跟界面是什么语言无关；编辑器别处（标签页、调试器、
     * 角色列表）都写「舞台」，这里跟着来。模块角色的名字带 `#modules/` 前缀，也照
     * 别处的规矩去掉。
     */
    const name = here ? (here.isStage ? i18nT('舞台') : moduleName(here.name)) : '';
    return (
        <div className="app-stats-pop" role="dialog" aria-label={i18nT('作品统计')}>
            {here ? (
                <div className="app-stats-row">
                    <span className="app-stats-key" title={name}>{name}</span>
                    <span className="app-stats-num">{stats.byTarget[here.id] ?? 0}</span>
                    <span className="app-stats-unit">{i18nT('块')}</span>
                </div>
            ) : null}
            <div className="app-stats-row">
                <span className="app-stats-key">{i18nT('整个作品')}</span>
                <span className="app-stats-num">{stats.blocks}</span>
                <span className="app-stats-unit">{i18nT('块')}</span>
            </div>
            {/* 角色数和素材体积是「这个作品沉不沉」，和积木数不是一件事，隔开。 */}
            <div className="app-stats-foot">
                {i18nT('角色 {sprites} · 素材 {p}', {sprites: stats.sprites, p: fmtBytes(stats.bytes)})}
                {/* 省略号 = 还有素材没下下来，这个体积还会涨。 */}
                {stats.pending ? '…' : ''}
            </div>
        </div>
    );
};

/**
 * 包住作品名输入框，停在上面展开统计。
 *
 * @param props children 是作品名输入框
 * @returns 输入框，展开时带一张浮层
 */
const ProjectStats: React.FC<{children: React.ReactNode}> = ({children}) => {
    const stats = useSyncExternalStore(projectStatsStore.subscribe, projectStatsStore.snapshot);
    const [open, setOpen] = useState(false);
    const timer = useRef(0);

    const later = (ms: number, fn: () => void): void => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(fn, ms);
    };
    useEffect(() => () => window.clearTimeout(timer.current), []);

    return (
        <div
            className="app-stats"
            onPointerEnter={e => {
                if (e.pointerType !== 'mouse') {
                    return;
                }
                /*
                 * 平时是「攒 400ms 再进空闲」，刚拖完积木马上来看，这个数可能还是上
                 * 一次的。鼠标停过来就是「我现在要看」—— 这时候补一次扫描，代价是大
                 * 作品上几毫秒，换的是不给人看慢半拍的数字。
                 */
                primeProjectStats();
                later(OPEN_MS, () => setOpen(true));
            }}
            onPointerLeave={() => later(CLOSE_MS, () => setOpen(false))}
            // 开始改名字了就别挡着。
            onKeyDown={() => {
                window.clearTimeout(timer.current);
                setOpen(false);
            }}
        >
            {children}
            {open ? <Detail stats={stats} /> : null}
        </div>
    );
};

export default ProjectStats;
