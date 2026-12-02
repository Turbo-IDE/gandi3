import React, {useEffect, useState} from 'react';
import type {HostPanelKind} from '@/client/mode';
import {t, tm} from '@/i18n';
import HostPanel from './HostPanel';
import AchievementsPanel from './AchievementsPanel';
import LeaderboardPanel from './LeaderboardPanel';
import DataPanel from './DataPanel';
import './apps.css';

/**
 * 作品服务：成就、排行榜、数据库放在一个窗口里，页签切换。
 *
 * 三样都是「作品连着站点的线上服务」，打开的时机、要的东西（登录、作品记录）都一样，分成三扇窗只是
 * 多占三个入口。面板 id 沿用 achievements（老布局里存的就是它）；排行榜、数据管理那两个单独的面板还
 * 认得（老布局里有的照样能开），只是顶栏不再给入口。
 */

const TABS: Array<{kind: HostPanelKind; label: string; fallback: React.FC}> = [
    {kind: 'achievements', label: tm('成就'), fallback: AchievementsPanel},
    {kind: 'leaderboard', label: tm('排行榜'), fallback: LeaderboardPanel},
    {kind: 'data', label: tm('数据库'), fallback: DataPanel}
];

const KEY = 'gandi3.services.tab';

const readTab = (): HostPanelKind => {
    try {
        const saved = window.localStorage.getItem(KEY);
        return TABS.some(x => x.kind === saved) ? saved as HostPanelKind : 'achievements';
    } catch {
        return 'achievements';
    }
};

const ServicesPanel: React.FC = () => {
    const [tab, setTab] = useState<HostPanelKind>(readTab);
    useEffect(() => {
        try {
            window.localStorage.setItem(KEY, tab);
        } catch {
            // 存不了就每次从成就开始
        }
    }, [tab]);
    const current = TABS.find(x => x.kind === tab) ?? TABS[0];
    const Fallback = current.fallback;
    return (
        <div className="services">
            <div className="services-tabs" role="tablist">
                {TABS.map(x => (
                    <button
                        key={x.kind}
                        type="button"
                        role="tab"
                        aria-selected={x.kind === tab}
                        className={`services-tab${x.kind === tab ? ' is-on' : ''}`}
                        onClick={() => setTab(x.kind)}
                    >{t(x.label)}</button>
                ))}
            </div>
            <div className="services-body">
                {/* key：换页签就把上一个宿主面板卸掉 */}
                <HostPanel key={current.kind} kind={current.kind}><Fallback /></HostPanel>
            </div>
        </div>
    );
};

export default ServicesPanel;
