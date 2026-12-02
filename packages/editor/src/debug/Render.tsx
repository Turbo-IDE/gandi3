/**
 * 渲染页：画面为什么慢 —— 超大造型、特效、克隆体、画笔，配上探针量到的绘制耗时。
 */
import React, {useEffect, useState} from 'react';
import {engine} from '@/vm/engine';
import {EFFECT_TEXT, fmtBytes, renderStats, type RenderStats} from './inspect';
import {t as i18nT} from '@/i18n';

const fmt = (n: number, d = 1): string => n.toFixed(d);

const Render: React.FC<{avgDraw: number | null; onJump: (targetId: string) => void}> = ({avgDraw, onJump}) => {
    const [stats, setStats] = useState<RenderStats | null>(null);
    useEffect(() => {
        const refresh = (): void => setStats(renderStats());
        refresh();
        const t = window.setInterval(refresh, 1000);
        return () => window.clearInterval(t);
    }, []);
    if (!stats) {
        return null;
    }
    const heavy = avgDraw !== null && avgDraw > 6;
    const top = stats.costumes.slice(0, 12);
    return (
        <>
            <div className="gdbg-summary">
                <span>{i18nT('舞台')} <b>{stats.stageW}×{stats.stageH}</b></span>
                <span>{i18nT('绘制')} <b className={heavy ? 'is-bad' : avgDraw === null ? '' : 'is-good'}>{avgDraw === null ? i18nT('未录') : i18nT('{p} ms/帧', {p: fmt(avgDraw)})}</b></span>
                <span>{i18nT('角色')} <b>{stats.visible}</b>/{stats.sprites + stats.clones} {i18nT('可见')}</span>
                <span>{i18nT('克隆体')} <b className={stats.clones > 300 ? 'is-bad' : ''}>{stats.clones}</b></span>
                <span>{i18nT('可绘制对象')} <b>{stats.drawables}</b></span>
                <span>{i18nT('皮肤')} <b>{stats.skins}</b></span>
                <span>{i18nT('画笔')} <b>{stats.penUsed ? i18nT('使用中') : i18nT('未使用')}</b></span>
                <span>{i18nT('造型素材')} <b>{fmtBytes(stats.costumeBytes)}</b></span>
            </div>

            {stats.oversized.length > 0 && (
                <div className="gdbg-finding is-mid" style={{marginBottom: 10}}>
                    <span className="gdbg-pill is-warm">{i18nT('{length} 张', {length: stats.oversized.length})}</span>
                    <h4>{i18nT('部分位图造型大于舞台')}</h4>
                    <p>{i18nT('每帧都需将整张图缩小后绘制，图越大越慢。建议将其缩小至接近显示尺寸（舞台为 {stageW}×{stageH}）。', {stageW: stats.stageW, stageH: stats.stageH})}</p>
                </div>
            )}
            {stats.effects.length > 0 && (
                <div className="gdbg-finding" style={{marginBottom: 10}}>
                    <span className="gdbg-pill">{i18nT('{length} 个', {length: stats.effects.length})}</span>
                    <h4>{i18nT('使用特效的角色')}</h4>
                    <p>
                        {i18nT('{p} {p2}。「颜色」「鱼眼」「漩涡」「像素化」「马赛克」要走额外的着色器，多了会慢；「虚像」「亮度」便宜。', {p: stats.effects.slice(0, 8).map(e => `${e.targetName}${e.clone ? i18nT('（克隆体）') : ''}：${e.effects.map(k => (EFFECT_TEXT[k] ? i18nT(EFFECT_TEXT[k]) : k)).join('、')}`).join('；'), p2: stats.effects.length > 8 ? '…' : ''})}
                    </p>
                </div>
            )}

            <h5 className="gdbg-h5">{i18nT('最大的造型')}</h5>
            <div style={{overflowX: 'auto'}}>
                <table className="gdbg-table">
                    <thead><tr><th>{i18nT('角色')}</th><th>{i18nT('造型')}</th><th className="num">{i18nT('像素')}</th><th className="num">{i18nT('占舞台')}</th><th className="num">{i18nT('大小')}</th></tr></thead>
                    <tbody>
                        {top.map(c => (
                            <tr key={`${c.targetId}:${c.costumeIndex}`} className="is-link" onClick={() => onJump(c.targetId)} title={i18nT('选中这个角色')}>
                                <td>{c.targetName}</td>
                                <td className="wrap">{c.name}<span className="gdbg-sub">{c.format === 'svg' ? i18nT('矢量') : i18nT('位图')}{c.resolution > 1 ? ` · @${c.resolution}x` : ''}</span></td>
                                <td className="num">{Math.round(c.w)}×{Math.round(c.h)}</td>
                                <td className="num">
                                    <i className={`gdbg-inline-bar ${c.stageRatio > 1.5 && c.format !== 'svg' ? 'hot' : ''}`} style={{width: Math.min(60, c.stageRatio * 30)}} />
                                    {c.stageRatio >= 10 ? `${Math.round(c.stageRatio)}×` : `${fmt(c.stageRatio, 2)}×`}
                                </td>
                                <td className="num">{fmtBytes(c.bytes)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="gdbg-sub" style={{marginTop: 8}}>{i18nT('矢量造型按显示尺寸光栅化，不受大小影响；仅位图超过舞台 1.5 倍时标红。')}</p>
            {void engine}
        </>
    );
};

export default Render;
