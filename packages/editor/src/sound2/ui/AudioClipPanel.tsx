/*
 * 音频片段的编辑面板：裁掉开头、增益、淡入淡出、速度。
 *
 * 双击一块音频片段开它。上一版双击音频片段会去开卷帘 —— 那里面一个音符都
 * 没有，是一片空白，因为音频片段根本没有音符。
 *
 * ## 为什么这几项在这儿，不在检查器里
 *
 * 检查器认的是"当前选中的东西"，而编曲台的选中状态在它自己肚子里。为了这五
 * 根滑块把选区一路提到外壳再递回来，代价比这个面板本身大得多。而且这几项是
 * **贴着那一块片段**的，浮在它旁边比在屏幕另一头的右栏更好找。
 *
 * ## 五项之外的事
 *
 * 片段有多长由**片段自己**决定（拖边缘），不在这里 —— 那是时间线上的事，和
 * "这段音频从第几秒开始读"是两回事。两者的关系：片段长度决定放多久，`offset`
 * 决定从哪儿开始放，音频不够长就提前停（`audio/audioclip.ts`）。
 */

import React, {useEffect, useRef} from 'react';
import type {RegionAudio, Seconds} from '../model/types';
import {Btn, Row, Slider, Toggle} from './bits';
import './css/audioclip.css';
import {t} from '@/i18n';

export interface AudioClipPanelProps {
    /** 挂在哪（视口坐标）。调用方给片段左下角。 */
    at: {x: number; y: number};
    audio: RegionAudio;
    /** 这段音频本身有多长。裁剪的上限，也用来把秒数说成人话。 */
    duration: Seconds;
    /** 这个片段在时间线上占多少秒。淡入淡出的上限。 */
    span: Seconds;
    onChange: (patch: Partial<RegionAudio>) => void;
    onClose: () => void;
}

const secs = (s: Seconds): string => `${s.toFixed(2)}s`;

const AudioClipPanel: React.FC<AudioClipPanelProps> = ({
    at, audio, duration, span, onChange, onClose
}) => {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const away = (e: MouseEvent): void => {
            if (!ref.current?.contains(e.target as Node)) {
                onClose();
            }
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', key);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', key);
        };
    }, [onClose]);

    const rate = audio.rate ?? 1;
    /*
     * 淡入淡出各自最多占片段的一半。
     *
     * 两条斜坡加起来超过全长的话会交叉 —— 结果是中间最响两头没有，而用户要的
     * 是"轻轻进来、轻轻出去"。播放那边也夹了同样的上限，这里夹是为了让滑块
     * 走到头时看到的就是实际会发生的事。
     */
    const half = Math.max(0.01, span / 2);
    /* 裁掉的开头不能超过音频本身。留 0.05 秒，全裁光的片段是一段静音。 */
    const maxOffset = Math.max(0, duration - 0.05);

    return (
        <div
            className="s2-acp"
            ref={ref}
            style={{left: at.x, top: at.y}}
            onPointerDown={e => e.stopPropagation()}
        >
            <div className="s2-acp-head">
                <span className="s2-acp-name">{audio.name ?? t('音频')}</span>
                <Btn icon="close" size="sm" title={t('关闭')} onClick={onClose} />
            </div>

            <Row label={t('起点')} value={secs(audio.offset ?? 0)}>
                <Slider
                    value={audio.offset ?? 0}
                    min={0}
                    max={maxOffset}
                    step={0.01}
                    reset={0}
                    onChange={v => onChange({offset: v})}
                    aria-label={t('裁掉开头')}
                />
            </Row>
            <div className="s2-hint">{t('全长 {p}，从此处开始播放', {p: secs(duration)})}</div>

            <Row label={t('增益')} value={`${Math.round((audio.gain ?? 1) * 100)}%`}>
                <Slider
                    value={audio.gain ?? 1}
                    min={0}
                    max={1}
                    step={0.01}
                    reset={1}
                    onChange={v => onChange({gain: v})}
                    aria-label={t('增益')}
                />
            </Row>

            <Row label={t('淡入')} value={secs(audio.fadeIn ?? 0)}>
                <Slider
                    value={Math.min(audio.fadeIn ?? 0, half)}
                    min={0}
                    max={half}
                    step={0.01}
                    reset={0}
                    onChange={v => onChange({fadeIn: v})}
                    aria-label={t('淡入')}
                />
            </Row>

            <Row label={t('淡出')} value={secs(audio.fadeOut ?? 0)}>
                <Slider
                    value={Math.min(audio.fadeOut ?? 0, half)}
                    min={0}
                    max={half}
                    step={0.01}
                    reset={0}
                    onChange={v => onChange({fadeOut: v})}
                    aria-label={t('淡出')}
                />
            </Row>

            <Row label={t('速度')} value={`${rate.toFixed(2)}×`}>
                <Slider
                    value={rate}
                    min={0.25}
                    max={4}
                    step={0.01}
                    log
                    reset={1}
                    onChange={v => onChange({rate: v})}
                    aria-label={t('速度')}
                />
            </Row>
            <div className="s2-acp-keep">
                <Toggle
                    on={!!audio.keepPitch}
                    label={t('保持音高')}
                    onChange={v => onChange({keepPitch: v})}
                />
            </div>
            {/*
              * 两种变速说清楚区别，因为听感完全不同。
              *
              * 关着是改采样率（和采样器一样，顺带变调）；开着走相位声码器，只改
              * 长度。后者要**离线**先把音频拉伸好，所以拉得太远瞬态会糊 —— 那是
              * 算法的固有代价，先说在前面，免得用户以为是坏了。
              */}
            <div className="s2-hint">
                {audio.keepPitch
                    ? t('仅改变长度，不改变音高。拉伸过大时鼓点会模糊，建议保持在 0.5~2 倍内')
                    : t('改变速度同时会改变音高，与采样器相同')}
            </div>
        </div>
    );
};

export default AudioClipPanel;
