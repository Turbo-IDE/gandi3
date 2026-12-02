import React, {useEffect, useRef} from 'react';
import {LuPause, LuPlay, LuRotateCcw} from 'react-icons/lu';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {fmt} from './model';
import {SPEEDS, type Preview} from './usePreview';
import {t} from '@/i18n';

/**
 * 底部一条的播放那一行：暂停 / 播放、重播、一条能拖的轨、时间、速度、粒子数。
 * 轨上的小刻度是爆发的那几刻。播放头每帧走，直接改样式，不重画整个界面。
 */

const speedText = (s: number): string => (s === 0.25 ? '¼×' : s === 0.5 ? '½×' : `${s}×`);

export const PlayRow: React.FC<{
    preview: Preview;
    menu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
}> = ({preview, menu}) => {
    const fill = useRef<HTMLSpanElement>(null);
    const head = useRef<HTMLSpanElement>(null);
    const track = useRef<HTMLDivElement>(null);

    useEffect(() => preview.onHead(at => {
        const pct = `${(at * 100).toFixed(2)}%`;
        if (fill.current) {
            fill.current.style.width = pct;
        }
        if (head.current) {
            head.current.style.left = pct;
        }
    }), [preview.onHead]);

    const scrub = (clientX: number): void => {
        const box = track.current?.getBoundingClientRect();
        if (box && box.width > 0) {
            preview.seek((clientX - box.left) / box.width);
        }
    };
    const capped = preview.stats.capped;
    return (
        <div className="ped-play-row">
            <button type="button" className="p2-icon" title={preview.playing ? t('暂停  空格') : t('播放  空格')} aria-label={preview.playing ? t('暂停') : t('播放')} onClick={preview.toggle}>
                {preview.playing ? <LuPause size={15} /> : <LuPlay size={15} />}
            </button>
            <button type="button" className="p2-icon" title={t('重播  R')} aria-label={t('重播')} onClick={preview.restart}><LuRotateCcw size={15} /></button>
            <div className="ped-track" ref={track} title={t('拖动以定位到指定时间')} role="slider" aria-label={t('时间')} aria-valuemin={0} aria-valuemax={Math.round(preview.period * 10) / 10}
                aria-valuenow={Math.round(preview.stats.time * 10) / 10} tabIndex={-1}
                onPointerDown={e => {
                    if (e.button !== 0) {
                        return;
                    }
                    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                    scrub(e.clientX);
                }}
                onPointerMove={e => {
                    if (e.buttons & 1) {
                        scrub(e.clientX);
                    }
                }}
                onContextMenu={e => {
                    if (preview.motion === null) {
                        return;
                    }
                    e.preventDefault();
                    menu({x: e.clientX, y: e.clientY}, [{
                        label: preview.motion === 'circle' ? t('固定预览位置') : t('自动移动预览'),
                        onClick: () => preview.setMotion(preview.motion === 'circle' ? 'none' : 'circle')
                    }]);
                }}>
                {preview.ticks.map(at => <span key={at} className="ped-track-tick" style={{left: `${at * 100}%`}} />)}
                <span className="ped-track-fill" ref={fill} />
                <span className="ped-track-head" ref={head} />
            </div>
            <span className="ped-time">{t('{a} / {b} 秒', {a: preview.stats.time.toFixed(1), b: fmt(Math.round(preview.period * 10) / 10)})}</span>
            {preview.oneShot ? <span className="ped-once">{t('单次')}</span> : null}
            <button type="button" className="ped-speed" title={t('播放速度')} onClick={() => preview.setSpeed(SPEEDS[(SPEEDS.indexOf(preview.speed) + 1) % SPEEDS.length])}
                onContextMenu={e => {
                    e.preventDefault();
                    menu({x: e.clientX, y: e.clientY}, [0.25, 0.5, 1, 2].map(s => ({label: speedText(s), disabled: s === preview.speed, onClick: () => preview.setSpeed(s)})));
                }}>{speedText(preview.speed)}</button>
            <span className={`ped-count${capped ? ' is-capped' : ''}`} title={capped === 'global' ? t('已达到全局粒子上限') : capped === 'emitter' ? t('有图层已达到其粒子上限') : undefined}>
                {t('{n} 个粒子', {n: preview.stats.count})}
            </span>
        </div>
    );
};
