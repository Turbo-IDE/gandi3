import React, {useEffect, useRef, useState} from 'react';
import type {GandiFile} from '@/files/gandiFiles';
import {readFileBytes} from '@/files/gandiFiles';
import {formatSize, mimeOf} from '@/files/mediaTypes';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import './css/audio-file-preview.css';
import {allowTakeOut} from '@/client/sourcePolicy';

const clock = (value: number): string => Number.isFinite(value) && value >= 0 ?
    `${Math.floor(value / 60)}:${Math.floor(value % 60).toString().padStart(2, '0')}` : '--:--';

/** Read-only file audition. The audio element is an engine, never a native controls UI. */
const AudioFilePreview: React.FC<{
    file: GandiFile | null; fileId: string; revision: number;
    onEdit: () => void; onRole: () => void;
}> = ({file, fileId, revision, onEdit, onRole}) => {
    const audio = useRef<HTMLAudioElement>(null);
    const attempt = useRef(0);
    const [url, setUrl] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [playError, setPlayError] = useState(false);
    const [duration, setDuration] = useState(NaN);
    const [position, setPosition] = useState(0);
    const [volume, setVolume] = useState(.7);
    const [muted, setMuted] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [loop, setLoop] = useState(false);

    useEffect(() => {
        ++attempt.current;
        audio.current?.pause();
        setPlaying(false); setReady(false); setFailed(false); setPlayError(false);
        setDuration(NaN); setPosition(0); setVolume(.7); setMuted(false); setSpeed(1); setLoop(false);
        const bytes = readFileBytes(fileId);
        if (!bytes || !file) { setUrl(null); setFailed(true); return undefined; }
        const next = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mimeOf(file.dataFormat)}));
        setUrl(next);
        return () => {
            ++attempt.current;
            URL.revokeObjectURL(next);
        };
        // Names/places can change without resetting audition; encoded-content revision cannot.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileId, revision]);
    useEffect(() => {
        const player = audio.current;
        if (!player) return undefined;
        const visibility = window.setInterval(() => {
            if (!player.parentElement?.getClientRects().length) player.pause();
        }, 250);
        return () => {
            window.clearInterval(visibility);
            player.pause(); player.removeAttribute('src'); player.load();
        };
    }, [url]);
    useEffect(() => {
        const player = audio.current;
        if (player) { player.volume = volume; player.muted = muted; player.playbackRate = speed; player.loop = loop; }
    }, [volume, muted, speed, loop, url]);

    const toggle = async (): Promise<void> => {
        const player = audio.current;
        if (!player || !ready || failed) return;
        const started = ++attempt.current;
        if (!player.paused) { player.pause(); return; }
        setPlayError(false);
        try { await player.play(); }
        catch { if (attempt.current === started) setPlayError(true); }
    };
    const seek = (seconds: number): void => {
        if (!audio.current || !Number.isFinite(duration) || !(duration > 0) || !Number.isFinite(seconds)) return;
        try { audio.current.currentTime = Math.min(duration, Math.max(0, seconds)); setPosition(audio.current.currentTime); }
        catch { setPlayError(true); }
    };
    const download = (): void => {
        if (!allowTakeOut()) {
            return;
        }
        const bytes = readFileBytes(fileId);
        if (!bytes || !file) return;
        const target = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mimeOf(file.dataFormat)}));
        const link = document.createElement('a'); link.href = target; link.download = file.fileName;
        document.body.appendChild(link); link.click(); link.remove();
        window.setTimeout(() => URL.revokeObjectURL(target), 10000);
    };
    const copy = (): void => {
        if (!file) return;
        if (!navigator.clipboard) { toast.warn(t('无法复制路径')); return; }
        void navigator.clipboard.writeText(file.path).then(() => toast.success(t('路径已复制')), () => toast.warn(t('无法复制路径')));
    };
    const actions = <><button type="button" onClick={download} disabled={!file}>{t('下载')}</button>
        <button type="button" onClick={copy} disabled={!file}>{t('复制路径')}</button></>;
    const finiteDuration = Number.isFinite(duration) && duration > 0;
    return <div className="s2-audio-preview" tabIndex={0} aria-label={t('音频文件预览')}
        onKeyDown={event => {
            if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
            const target = event.target as HTMLElement;
            if (target.matches('input, select, button, textarea') || target.isContentEditable) return;
            event.preventDefault(); event.stopPropagation(); if (!event.repeat) void toggle();
        }}>
        <div className="s2-audio-preview-head">
            <button type="button" onClick={onRole}>← {t('角色声音')}</button>
            <span>{t('文件预览 · 不改原文件')}</span>
            <button type="button" className="is-primary" onClick={onEdit} disabled={!ready || failed}>{t('进入波形编辑')}</button>
        </div>
        <div className="s2-audio-preview-center">
            <section className="s2-audio-player" aria-label={t('音频播放器')}>
                <div className="s2-audio-player-info">
                    <span className="s2-audio-player-icon" aria-hidden="true">♪</span>
                    <div className="s2-audio-player-name"><strong title={file?.fileName}>{file?.fileName ?? t('无法读取此文件')}</strong>
                        <span title={file?.path}>{file?.path}</span>
                        <small>{file?.dataFormat.toUpperCase()} · {clock(duration)} · {formatSize(file?.size ?? 0)}</small></div>
                    <div className="s2-audio-player-files">{actions}</div>
                    <details className="s2-audio-player-more"><summary>{t('更多')}</summary>{actions}</details>
                </div>
                {failed ? <p className="s2-audio-player-error" role="alert">{t('这个音频无法在当前浏览器解码，可下载原文件。')}</p> : <>
                    <div className="s2-audio-player-main">
                        <button type="button" className="s2-audio-player-play" disabled={!ready}
                            aria-label={playing ? t('暂停') : t('播放')} title={playing ? t('暂停') : t('播放')}
                            onClick={() => void toggle()}>{playing ? 'Ⅱ' : '▶'}</button>
                        <span>{clock(position)}</span>
                        <input type="range" aria-label={t('音频进度')} min={0} max={finiteDuration ? duration : 1}
                            step={.01} value={finiteDuration ? Math.min(position, duration) : 0}
                            disabled={!ready || !finiteDuration} onChange={event => seek(Number(event.target.value))} />
                        <span>{clock(duration)}</span>
                    </div>
                    <div className="s2-audio-player-options">
                        <button type="button" aria-label={muted ? t('取消静音') : t('静音')} aria-pressed={muted}
                            onClick={() => setMuted(value => !value)}>{muted ? '◖×' : '◖))'}</button>
                        <input aria-label={t('试听音量')} type="range" min={0} max={1} step={.01} value={volume}
                            onChange={event => { setVolume(Number(event.target.value)); setMuted(false); }} />
                        <span>{muted ? t('静音') : `${Math.round(volume * 100)}%`}</span>
                        <label className="s2-audio-player-speed"><span className="s2-audio-player-sr">{t('播放速度')}</span>
                            <select aria-label={t('播放速度')} value={speed} onChange={event => setSpeed(Number(event.target.value))}>
                                {[.5, 1, 1.5, 2].map(value => <option key={value} value={value}>{value}×</option>)}
                            </select></label>
                        <button type="button" aria-pressed={loop} className={loop ? 'is-on' : ''}
                            onClick={() => setLoop(value => !value)}>{t('循环')}</button>
                    </div>
                    {!ready ? <span className="s2-audio-player-status" role="status">{t('正在读取音频…')}</span> : null}
                    {playError ? <p className="s2-audio-player-error" role="alert">{t('音频播放或定位失败，请重试。')}</p> : null}
                </>}
            </section>
        </div>
        {url ? <audio ref={audio} key={url} src={url} preload="metadata" hidden
            onLoadedMetadata={event => setDuration(event.currentTarget.duration)}
            onDurationChange={event => setDuration(event.currentTarget.duration)}
            onCanPlay={() => setReady(true)} onError={() => { setFailed(true); setReady(false); setPlaying(false); }}
            onTimeUpdate={event => setPosition(event.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} /> : null}
    </div>;
};
export default AudioFilePreview;
