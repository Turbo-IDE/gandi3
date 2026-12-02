import React from 'react';
import {navIcons} from '@/ui/navIcons';
import DisabledOverlay from './DisabledOverlay';
import './apps.css';
import {t, tm} from '@/i18n';

/**
 * 排行榜 —— 暂未开放。
 *
 * 底下照常摆出作者端管理界面的样子（介绍 + 创建按钮 + 榜单列表），上面盖一层
 * 毛玻璃禁用罩。等 CCW 登录那套接上了，把这里换回真正能交互的管理面板即可。
 * 现在是纯展示，不连任何接口。
 */

const SAMPLE_BOARDS = [
    {title: tm('闯关高分榜'), sub: tm('从高到低 · 单位 分 · 显示 10 行')},
    {title: tm('最快通关榜'), sub: tm('从低到高 · 单位 秒 · 显示 30 行')}
];

const LeaderboardPanel: React.FC = () => (
    <DisabledOverlay label={t('排行榜开发中')}>
        <div className="app-panel">
            <div className="app-scroll">
                <div className="mgr-intro">
                    <div className="mgr-intro-head">
                        <span className="mgr-intro-icon">{navIcons.leaderboard}</span>
                        <h2>{t('排行榜')}</h2>
                    </div>
                    <p>{t('使用排行榜组件，可在作品中快速添加玩家排名。')}</p>
                    <p>{t('1. 每个作品可以有 4 个排行榜。')}</p>
                    <p>{t('2. 在编辑界面，使用「排行榜」积木上传数据。')}</p>
                    <button type="button" className="mgr-create-btn">{t('＋ 创建排行榜')}</button>
                </div>

                <div className="mgr-list">
                    {SAMPLE_BOARDS.map(b => (
                        <div className="mgr-row" key={b.title}>
                            <div className="mgr-row-main">
                                <span className="mgr-row-title">{b.title}</span>
                                <span className="mgr-row-sub">{b.sub}</span>
                            </div>
                            <div className="mgr-row-actions">
                                <button type="button">{t('查看')}</button>
                                <button type="button">{t('编辑')}</button>
                                <button type="button" className="is-danger">{t('删除')}</button>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    </DisabledOverlay>
);

export default LeaderboardPanel;
