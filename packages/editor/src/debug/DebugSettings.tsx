/**
 * 设置 › 调试：F3 调试信息的外观、工作区上的调试标记。
 *
 * 原来调试工作台里的「外观」页拆成了两半：舞台上那块（性能仪表）并进了 F3 调试信息，这里放它的外观
 * 和进编辑模式的入口；工作区上的热度描边、运行位置、断点颜色搬到这一页。
 */
import React, {useEffect, useState} from 'react';
import {t, tm} from '@/i18n';
import {Row, Toggle} from '@/ui/SettingsControls';
import {ColourSwatch} from '@/ui/ColourPicker';
import {readable, comboFor} from '@/ui/keymap';
import {glowSettings, onGlowSettings, setGlowSettings} from './glow';
import {LookPanel} from './f3/EditUI';
import {openF3Editor} from './f3';

const HEAT_PRESETS: [string, string][] = [['#ff5b3d', tm('烈焰')], ['#ff2bd6', tm('霓虹')], ['#37d7ff', tm('冰蓝')], ['#b5ff3d', tm('荧光')], ['#ffffff', tm('纯白')]];

const DebugSettings: React.FC<{onClose: () => void}> = ({onClose}) => {
    const [, bump] = useState(0);
    useEffect(() => onGlowSettings(() => bump(n => n + 1)), []);
    const g = glowSettings();
    return (
        <>
            <div className="settings-group">{t('调试信息')}</div>
            <Row label={t('页与内容')} hint={t('按 {key} 在舞台上显示运行状态、性能和关注的变量', {key: readable(comboFor('debug.f3.toggle'))})}>
                <button
                    type="button"
                    className="settings-button"
                    onClick={() => {
                        onClose();
                        openF3Editor();
                    }}
                >{t('编辑内容')}</button>
            </Row>
            <div className="f3e-embed">
                <LookPanel embedded />
            </div>

            <div className="settings-group">{t('工作区')}</div>
            <Row label={t('热度描边')} hint={t('「完整」档录制时，积木按耗时描边，耗时越长越亮')}>
                <Toggle on={g.showHeat} onChange={v => setGlowSettings({showHeat: v})} />
            </Row>
            <Row label={t('运行位置')} hint={t('各线程当前所在的积木：蓝色描边加小箭头')}>
                <Toggle on={g.showRunning} onChange={v => setGlowSettings({showRunning: v})} />
            </Row>
            <Row label={t('强度')} hint={t('描边粗细和柔光一起缩放')}>
                <input
                    type="range" min={0.2} max={2} step={0.1} value={g.intensity}
                    className="f3e-range"
                    onChange={e => setGlowSettings({intensity: Number(e.target.value)})}
                />
                <span className="f3e-vv">{g.intensity.toFixed(1)}×</span>
            </Row>
            <Row label={t('热度')} hint={t('最费时那一端的颜色')}>
                <span className="f3e-swatches">
                    {HEAT_PRESETS.map(([c, n]) => (
                        <button key={c} type="button" title={t(n)} className={`f3e-sw${g.heat.toLowerCase() === c ? ' is-on' : ''}`}
                            style={{background: c}} onClick={() => setGlowSettings({heat: c})} />
                    ))}
                    <ColourSwatch value={g.heat} title={t('自定义')} onChange={v => setGlowSettings({heat: v})} />
                </span>
            </Row>
            <Row label={t('停下的积木')} hint={t('断点、单步停在哪块，那块的边和箭头')}>
                <ColourSwatch value={g.current} title={t('停下的积木')} onChange={v => setGlowSettings({current: v})} />
            </Row>
            <Row label={t('断点')}>
                <ColourSwatch value={g.breakpoint} title={t('断点')} onChange={v => setGlowSettings({breakpoint: v})} />
            </Row>
            <Row label={t('恢复默认')} hint={t('工作区调试标记的颜色和开关')}>
                <button
                    type="button"
                    className="settings-button is-quiet"
                    onClick={() => setGlowSettings({heat: '#ff5b3d', current: '#ffd166', breakpoint: '#ff4d6d', intensity: 1, showHeat: true, showRunning: true})}
                >{t('恢复')}</button>
            </Row>
        </>
    );
};

export default DebugSettings;
