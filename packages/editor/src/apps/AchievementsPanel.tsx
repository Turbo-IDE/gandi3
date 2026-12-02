import React from 'react';
import {navIcons} from '@/ui/navIcons';
import DisabledOverlay from './DisabledOverlay';
import './apps.css';
import {t, tm} from '@/i18n';

/**
 * 成就 —— 暂未开放。
 *
 * 底下照常摆出作者端管理界面的样子（介绍 + 新建/排列/预览/导出 + 成就卡），上
 * 面盖一层毛玻璃禁用罩。等 CCW 登录那套接上了，把这里换回真正能交互的管理面板
 * 即可。现在是纯展示，不连任何接口。
 */

const SAMPLE = [
    {icon: '🥇', name: tm('初出茅庐'), detail: tm('第一次通关'), done: true},
    {icon: '💎', name: tm('收藏家'), detail: tm('集齐所有道具'), done: false, at: 3, of: 8},
    {icon: '🥚', name: tm('隐藏彩蛋'), detail: tm('发现神秘房间'), done: false, at: 0, of: 1}
];

const AchievementsPanel: React.FC = () => (
    <DisabledOverlay label={t('成就功能开发中')}>
        <div className="app-panel">
            <div className="app-scroll">
                <div className="mgr-intro">
                    <div className="mgr-intro-head">
                        <span className="mgr-intro-icon">{navIcons.achievement}</span>
                        <h2>{t('成就')}</h2>
                    </div>
                    <p>{t('可为作品添加成就系统，并通过「成就」积木控制成就的发放与展示。')}</p>
                </div>

                <div className="ach-toolbar">
                    <button type="button" className="app-button is-primary">{t('＋ 新建成就')}</button>
                    <button type="button" className="app-button">{t('排列')}</button>
                    <button type="button" className="app-button">{t('预览')}</button>
                    <button type="button" className="app-button">{t('导出成就 ID')}</button>
                    <span className="ach-count-tip">{t('共计：{length}', {length: SAMPLE.length})}</span>
                </div>

                <div className="ach-grid">
                    {SAMPLE.map(a => (
                        <div key={a.name} className={`ach${a.done ? ' is-done' : ''}`}>
                            <span className="ach-icon">{a.icon}</span>
                            <div className="ach-text">
                                {/* 顶上那张表是 tm 标记的，翻译落在这里 */}
                                <span className="ach-name">{t(a.name)}</span>
                                <span className="ach-detail">{t(a.detail)}</span>
                                {!a.done ? (
                                    <div className="ach-track">
                                        <div
                                            className="ach-fill"
                                            style={{width: `${((a.at ?? 0) / (a.of ?? 1)) * 100}%`}}
                                        />
                                    </div>
                                ) : null}
                            </div>
                            <span className="ach-count">{a.done ? '✓' : `${a.at}/${a.of}`}</span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    </DisabledOverlay>
);

export default AchievementsPanel;
