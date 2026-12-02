import React, {useEffect, useRef, useState} from 'react';
import {getFileById, readFileBytes} from './gandiFiles';
import {formatSize, mimeOf} from './mediaTypes';
import {t} from '@/i18n';
import './video-editor.css';

/**
 * 视频播放器：文件窗口里的视频预览和独立的「视频预览」面板共用。
 *
 *     画面（拖动平移、滚轮缩放、点一下播放 / 暂停）
 *     ━━━━━━━●──────────────  进度条
 *     ▶  |◀  ▶|  0:03.25 / 0:09.11          1×  ↻  🔊  │  −  66%  +  ⤢
 *
 * 只播放，不剪辑。文件名和尺寸在文件窗口里由面包屑和状态栏说，这里不再重复；只有独立面板
 * （带 `onBack`）没有那两样，才在顶上留一条。
 *
 * 进度条和时间读数不走 React：播放时每帧直接改 DOM（一个 CSS 变量、一段文字）。走 state 的话
 * 要么跟着 `timeupdate` 一秒跳四下，要么每帧重渲染整个组件。
 */

/** 帧间隔量出来之前先按 30 帧走，逐帧按钮一开始就能用。 */
const DEFAULT_FRAME = 1 / 30;
const SPEEDS = [0.5, 1, 1.5, 2];
const MIN_SCALE = 0.2;
const MAX_SCALE = 8;
/** 画面在舞台里最多占这么大一块，四周留一圈。 */
const FIT = 0.92;

/** 分:秒.百分秒 —— 几秒长的片段也要看得出走到哪儿了。 */
const clock = (seconds: number): string => {
    const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const whole = Math.floor(s);
    const cs = Math.min(99, Math.floor((s - whole) * 100));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
};

const clampScale = (value: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

/* 图标：24 的网格、1.6 的线、圆头圆角，颜色跟 currentColor（和舞台控制条那一组同一套画法）。 */
const Icon: React.FC<{children: React.ReactNode}> = ({children}) => (
    <svg
        viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >{children}</svg>
);
const icons = {
    play: <Icon><path d="M8 5.2v13.6a.6.6 0 0 0 .92.5l10.4-6.8a.6.6 0 0 0 0-1L8.92 4.7A.6.6 0 0 0 8 5.2z" fill="currentColor" /></Icon>,
    pause: <Icon><path d="M8.5 5v14M15.5 5v14" strokeWidth="2.6" /></Icon>,
    prevFrame: <Icon><path d="M6 5.5v13" /><path d="M18 6.2v11.6a.5.5 0 0 1-.78.42L9.2 12.42a.5.5 0 0 1 0-.84l8.02-5.8a.5.5 0 0 1 .78.42z" /></Icon>,
    nextFrame: <Icon><path d="M18 5.5v13" /><path d="M6 6.2v11.6a.5.5 0 0 0 .78.42l8.02-5.8a.5.5 0 0 0 0-.84L6.78 5.78A.5.5 0 0 0 6 6.2z" /></Icon>,
    loop: <Icon><path d="M17 3.5 20 6.5l-3 3" /><path d="M4 11.5v-1a4 4 0 0 1 4-4h12" /><path d="M7 20.5 4 17.5l3-3" /><path d="M20 12.5v1a4 4 0 0 1-4 4H4" /></Icon>,
    volume: <Icon><path d="M4 9.5h3.2L12 5.6v12.8l-4.8-3.9H4z" /><path d="M15.6 9.2a4 4 0 0 1 0 5.6M18.2 6.6a7.6 7.6 0 0 1 0 10.8" /></Icon>,
    muted: <Icon><path d="M4 9.5h3.2L12 5.6v12.8l-4.8-3.9H4z" /><path d="m16 9.5 5 5M21 9.5l-5 5" /></Icon>,
    minus: <Icon><path d="M6 12h12" /></Icon>,
    plus: <Icon><path d="M12 6v12M6 12h12" /></Icon>,
    fit: <Icon><path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" /></Icon>,
    back: <Icon><path d="M14.5 6 8.5 12l6 6" /></Icon>
};

interface Props {
    fileId: string;
    revision?: string | number;
    /** 独立面板传：顶上多一条「返回 + 文件名」。 */
    onBack?: () => void;
    onMetadata?: (data: {width: number; height: number; duration: number}) => void;
}

const VideoFilePreview: React.FC<Props> = ({fileId, revision, onBack, onMetadata}) => {
    const file = getFileById(fileId);
    const video = useRef<HTMLVideoElement>(null);
    const root = useRef<HTMLDivElement>(null);
    const stage = useRef<HTMLDivElement>(null);
    const track = useRef<HTMLDivElement>(null);
    const now = useRef<HTMLSpanElement>(null);
    const tip = useRef<HTMLSpanElement>(null);
    const [url, setUrl] = useState<string | null>(null);
    const [error, setError] = useState(false);
    const [playError, setPlayError] = useState(false);
    const [duration, setDuration] = useState(0);
    const [dimensions, setDimensions] = useState({width: 0, height: 0});
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [loop, setLoop] = useState(false);
    const [muted, setMuted] = useState(false);
    const [probing, setProbing] = useState(false);
    const [scale, setScale] = useState(1);
    const [offset, setOffset] = useState({x: 0, y: 0});
    const [room, setRoom] = useState({w: 0, h: 0});
    const durationNow = useRef(0);
    durationNow.current = duration;
    const view = useRef({scale, offset});
    view.current = {scale, offset};
    const frameInterval = useRef(DEFAULT_FRAME);
    const playAttempt = useRef(0);
    /** 拖进度条：松手后要不要接着放。 */
    const scrubbing = useRef<{resume: boolean} | null>(null);
    /** 上一次定位还没完成时又要去的地方；完成后只去最后那一个。 */
    const pendingSeek = useRef<number | null>(null);
    /** 在舞台上按下：挪过几像素算拖动（平移），没挪算点一下（播放 / 暂停）。 */
    const press = useRef<{x: number; y: number; ox: number; oy: number; moved: boolean} | null>(null);
    const metadataCallback = useRef(onMetadata);
    metadataCallback.current = onMetadata;
    useEffect(() => {
        metadataCallback.current?.({...dimensions, duration});
    }, [dimensions.width, dimensions.height, duration]);

    /** 进度条和时间读数：直接改 DOM，不重渲染。 */
    const paint = (seconds: number): void => {
        const total = durationNow.current;
        const at = Math.max(0, total > 0 ? Math.min(total, seconds) : seconds);
        const bar = track.current;
        if (bar) {
            bar.style.setProperty('--vp-pos', String(total > 0 ? at / total : 0));
            bar.setAttribute('aria-valuenow', at.toFixed(2));
            bar.setAttribute('aria-valuetext', clock(at));
        }
        if (now.current) {
            now.current.textContent = clock(at);
        }
    };

    // 停靠区里看不见的标签页并没有卸载：别让它在后面接着放。
    useEffect(() => {
        const timer = window.setInterval(() => {
            const v = video.current;
            if (v && !v.paused && (document.hidden || !v.getClientRects().length)) {
                playAttempt.current += 1;
                v.pause();
                setPlaying(false);
            }
        }, 250);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        playAttempt.current += 1;
        setError(false);
        setPlayError(false);
        setDuration(0);
        setDimensions({width: 0, height: 0});
        setPlaying(false);
        setSpeed(1);
        setLoop(false);
        setProbing(false);
        setScale(1);
        setOffset({x: 0, y: 0});
        frameInterval.current = DEFAULT_FRAME;
        pendingSeek.current = null;
        scrubbing.current = null;
        press.current = null;
        const bytes = readFileBytes(fileId);
        const info = getFileById(fileId);
        if (!bytes || !info) {
            setUrl(null);
            return undefined;
        }
        const next = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mimeOf(info.dataFormat)}));
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [fileId, revision]);

    useEffect(() => {
        const v = video.current;
        if (!v || !url) return undefined;
        let disposed = false;
        let probingDuration = false;
        let probeTimer: ReturnType<typeof setTimeout> | undefined;
        let restorePosition = 0;
        let frameRequest: number | undefined;
        let raf = 0;
        let previousFrame: {mediaTime: number; presentedFrames: number} | null = null;
        const intervals: number[] = [];
        const updateDuration = (): void => {
            if (Number.isFinite(v.duration) && v.duration > 0) {
                durationNow.current = v.duration;
                setDuration(v.duration);
            }
        };
        const clearProbe = (): void => {
            v.removeEventListener('seeked', finishProbe);
            if (probeTimer !== undefined) clearTimeout(probeTimer);
            probeTimer = undefined;
            probingDuration = false;
        };
        const finishProbe = (): void => {
            clearProbe();
            if (disposed) return;
            updateDuration();
            setProbing(false);
            // 浏览器没问出时长也要回到原来看的地方。
            try {
                v.currentTime = Number.isFinite(v.duration) ? Math.min(restorePosition, v.duration) : restorePosition;
            } catch {
                setPlayError(true);
            }
            paint(restorePosition);
        };
        const metadata = (): void => {
            setDimensions({width: v.videoWidth, height: v.videoHeight});
            updateDuration();
            if (v.duration !== Infinity || probingDuration) return;
            // MediaRecorder 录的 WebM 在扫到最后一段之前时长是 Infinity：跳到很远处逼它算出来。
            restorePosition = Number.isFinite(v.currentTime) ? v.currentTime : 0;
            probingDuration = true;
            setProbing(true);
            v.addEventListener('seeked', finishProbe);
            probeTimer = setTimeout(finishProbe, 15000);
            try {
                v.currentTime = 1e7;
            } catch {
                finishProbe();
            }
        };
        const follow = (): void => {
            if (!probingDuration && !scrubbing.current && pendingSeek.current === null && Number.isFinite(v.currentTime)) {
                paint(v.currentTime);
            }
        };
        // 播放时每帧跟一次：timeupdate 一秒只来四下，进度条会一顿一顿的。
        const tick = (): void => {
            raf = requestAnimationFrame(tick);
            follow();
        };
        const started = (): void => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(tick);
        };
        const stopped = (): void => {
            cancelAnimationFrame(raf);
            previousFrame = null;
            follow();
        };
        // 定位完成：拖动中途攒下的那个目标现在去。只去最后一个，不排队。
        const seeked = (): void => {
            if (probingDuration) return;
            const next = pendingSeek.current;
            pendingSeek.current = null;
            if (next !== null && Math.abs(next - v.currentTime) > 0.001) {
                try {
                    v.currentTime = next;
                } catch {
                    setPlayError(true);
                }
                return;
            }
            follow();
        };
        const resetFrameSample = (): void => { previousFrame = null; };
        const mediaError = (): void => {
            clearProbe();
            cancelAnimationFrame(raf);
            setProbing(false);
            setPlaying(false);
            setError(true);
        };
        // 量的是相邻两帧在媒体时间上隔多远，不是编码帧率，也不保证落在帧边界上。
        // 按 presentedFrames 平摊，卡顿时跳过的回调不会把间隔量大；定位和循环那一下不算。
        const sampleFrame: VideoFrameRequestCallback = (_now, info) => {
            if (disposed) return;
            if (!v.paused && !v.seeking && !probingDuration) {
                if (previousFrame) {
                    const frames = info.presentedFrames - previousFrame.presentedFrames;
                    const elapsed = info.mediaTime - previousFrame.mediaTime;
                    const interval = elapsed / frames;
                    if (frames > 0 && interval >= 0.001 && interval <= 10) {
                        intervals.push(interval);
                        if (intervals.length > 30) intervals.shift();
                        if (intervals.length >= 3) {
                            const sorted = [...intervals].sort((a, b) => a - b);
                            frameInterval.current = sorted[Math.floor(sorted.length / 2)];
                        }
                    }
                }
                previousFrame = {mediaTime: info.mediaTime, presentedFrames: info.presentedFrames};
            } else previousFrame = null;
            frameRequest = v.requestVideoFrameCallback(sampleFrame);
        };
        v.addEventListener('loadedmetadata', metadata);
        v.addEventListener('durationchange', updateDuration);
        v.addEventListener('timeupdate', follow);
        v.addEventListener('play', started);
        v.addEventListener('pause', stopped);
        v.addEventListener('ended', stopped);
        v.addEventListener('seeking', resetFrameSample);
        v.addEventListener('seeked', seeked);
        v.addEventListener('error', mediaError);
        if (v.readyState >= 1) metadata();
        if (v.error) mediaError();
        if (typeof v.requestVideoFrameCallback === 'function') frameRequest = v.requestVideoFrameCallback(sampleFrame);
        paint(0);
        return () => {
            disposed = true;
            playAttempt.current += 1;
            clearProbe();
            cancelAnimationFrame(raf);
            if (frameRequest !== undefined) v.cancelVideoFrameCallback(frameRequest);
            v.removeEventListener('loadedmetadata', metadata);
            v.removeEventListener('durationchange', updateDuration);
            v.removeEventListener('timeupdate', follow);
            v.removeEventListener('play', started);
            v.removeEventListener('pause', stopped);
            v.removeEventListener('ended', stopped);
            v.removeEventListener('seeking', resetFrameSample);
            v.removeEventListener('seeked', seeked);
            v.removeEventListener('error', mediaError);
            v.pause();
        };
    }, [url]);

    useEffect(() => {
        if (video.current) video.current.playbackRate = speed;
    }, [speed, url]);
    useEffect(() => {
        if (video.current) video.current.muted = muted;
    }, [muted, url]);

    // 舞台有多大：算「适应窗口」时画面实际是原始大小的百分之几。
    useEffect(() => {
        const el = stage.current;
        if (!el) return undefined;
        const read = (): void => setRoom({w: el.clientWidth, h: el.clientHeight});
        read();
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, [url]);

    // 滚轮缩放，鼠标底下那一点不动。React 的 onWheel 是 passive 的，拦不住页面滚动，所以自己挂。
    useEffect(() => {
        const el = stage.current;
        if (!el) return undefined;
        const wheel = (event: WheelEvent): void => {
            event.preventDefault();
            const box = el.getBoundingClientRect();
            const px = event.clientX - (box.left + box.width / 2);
            const py = event.clientY - (box.top + box.height / 2);
            const from = view.current;
            const to = clampScale(from.scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
            const k = to / from.scale;
            setScale(to);
            setOffset({x: px - (px - from.offset.x) * k, y: py - (py - from.offset.y) * k});
        };
        el.addEventListener('wheel', wheel, {passive: false});
        return () => el.removeEventListener('wheel', wheel);
    }, [url]);

    const ready = Boolean(url) && !probing && !error;

    const seek = (seconds: number): void => {
        const v = video.current;
        const total = durationNow.current;
        if (!v || probing || !total || !Number.isFinite(seconds)) return;
        const at = Math.max(0, Math.min(total, seconds));
        paint(at);
        setPlayError(false);
        // 上一次还没定完位就先记着，定完了直接去最新的那个：长视频上拖动不会越拖越落后。
        if (v.seeking) {
            pendingSeek.current = at;
            return;
        }
        try {
            v.currentTime = at;
        } catch {
            setPlayError(true);
        }
    };
    const pauseNow = (): void => {
        const v = video.current;
        if (v && !v.paused) {
            playAttempt.current += 1;
            v.pause();
        }
    };
    const playNow = async (): Promise<void> => {
        const v = video.current;
        if (!v) return;
        const attempt = ++playAttempt.current;
        try {
            // 放到头了再点播放：从头来。
            if (v.ended || (durationNow.current > 0 && v.currentTime >= durationNow.current - 0.01)) {
                v.currentTime = 0;
            }
            await v.play();
        } catch {
            // 被更新的一次播放 / 暂停、换源或卸载打断的不算失败。
            if (video.current === v && playAttempt.current === attempt) {
                setPlaying(false);
                setPlayError(true);
            }
        }
    };
    const togglePlayback = (): void => {
        const v = video.current;
        if (!v || probing || error) return;
        setPlayError(false);
        if (v.paused) {
            void playNow();
        } else {
            pauseNow();
        }
    };
    const step = (delta: number): void => {
        const v = video.current;
        if (!v) return;
        pauseNow();
        seek((pendingSeek.current ?? v.currentTime) + delta * frameInterval.current);
    };
    const nudge = (seconds: number): void => {
        const v = video.current;
        if (v) seek((pendingSeek.current ?? v.currentTime) + seconds);
    };

    /* ---- 进度条 ---- */
    const ratioAt = (clientX: number): number => {
        const box = track.current?.getBoundingClientRect();
        return box && box.width > 0 ? Math.min(1, Math.max(0, (clientX - box.left) / box.width)) : 0;
    };
    const showTip = (clientX: number): void => {
        const bar = track.current;
        if (!bar || !tip.current || !durationNow.current) return;
        const ratio = ratioAt(clientX);
        bar.style.setProperty('--vp-hover', String(ratio));
        tip.current.textContent = clock(ratio * durationNow.current);
    };
    const trackDown = (event: React.PointerEvent<HTMLDivElement>): void => {
        const v = video.current;
        if (!v || !ready || !durationNow.current || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        scrubbing.current = {resume: !v.paused};
        pauseNow();
        event.currentTarget.classList.add('is-scrubbing');
        showTip(event.clientX);
        seek(ratioAt(event.clientX) * durationNow.current);
    };
    const trackMove = (event: React.PointerEvent<HTMLDivElement>): void => {
        showTip(event.clientX);
        if (scrubbing.current) seek(ratioAt(event.clientX) * durationNow.current);
    };
    const trackUp = (event: React.PointerEvent<HTMLDivElement>): void => {
        const held = scrubbing.current;
        scrubbing.current = null;
        event.currentTarget.classList.remove('is-scrubbing');
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (held?.resume) void playNow();
    };

    /* ---- 舞台：拖动平移，点一下播放 / 暂停 ---- */
    const stageDown = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0 || (event.target as HTMLElement).closest('.video-editor-note')) return;
        press.current = {x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y, moved: false};
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const stageMove = (event: React.PointerEvent<HTMLDivElement>): void => {
        const start = press.current;
        if (!start) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 4) return;
        start.moved = true;
        setOffset({x: start.ox + dx, y: start.oy + dy});
    };
    const stageUp = (event: React.PointerEvent<HTMLDivElement>): void => {
        const start = press.current;
        press.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (start && !start.moved) togglePlayback();
    };

    const keyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest('input, textarea, select')) return;
        const run: (() => void) | undefined = ({
            ' ': togglePlayback,
            k: togglePlayback,
            ArrowLeft: () => nudge(event.shiftKey ? -5 : -1),
            ArrowRight: () => nudge(event.shiftKey ? 5 : 1),
            ',': () => step(-1),
            '.': () => step(1),
            Home: () => seek(0),
            End: () => seek(durationNow.current),
            m: () => setMuted(!muted),
            l: () => setLoop(!loop)
        } as Record<string, () => void>)[event.key];
        if (!run || !ready) return;
        // 焦点在按钮上时空格本来就会按下那颗按钮，别再多切一次。
        if (event.key === ' ' && (event.target as HTMLElement).closest('button')) return;
        event.preventDefault();
        event.stopPropagation();
        run();
    };

    if (!file) return <div className="video-editor-empty">{t('选择一个视频文件以预览')}</div>;

    // 「适应窗口」时画面是原始大小的几成：比舞台小的视频不放大，所以最多 1。
    const fitK = dimensions.width > 0 && dimensions.height > 0 && room.w > 0 && room.h > 0 ?
        Math.min(1, room.w * FIT / dimensions.width, room.h * FIT / dimensions.height) : 1;
    const zoomBy = (k: number): void => setScale(clampScale(scale * k));
    const nextSpeed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];

    return <div
        className="video-editor" data-file-id={file.id} ref={root} tabIndex={-1} onKeyDown={keyDown}
        onPointerDownCapture={event => {
            // 在播放器里按一下，键盘就归它管；点在按钮上也一样（按钮自己不留焦点，空格才不会连按）。
            if (!(event.target as HTMLElement).closest('input, textarea, select')) {
                root.current?.focus({preventScroll: true});
            }
        }}
    >
        {onBack ? <div className="video-editor-head">
            <button type="button" className="video-editor-btn" onClick={onBack} title={t('返回文件')} aria-label={t('返回文件')}>{icons.back}</button>
            <strong title={file.path}>{file.fileName}</strong>
            {dimensions.width > 0 && dimensions.height > 0 ? <span>{dimensions.width} × {dimensions.height}</span> : null}
            <span>{formatSize(file.size)}</span>
        </div> : null}
        <div
            className="video-editor-stage" ref={stage}
            onPointerDown={stageDown} onPointerMove={stageMove} onPointerUp={stageUp}
            onPointerCancel={() => { press.current = null; }}
            onLostPointerCapture={() => { press.current = null; }}
        >
            {url ? <video
                key={url} ref={video} src={url} playsInline preload="metadata" loop={loop}
                style={{transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`}}
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
            /> : null}
            {error ? <div className="video-editor-note is-error" role="alert">{t('当前浏览器无法解码此视频，请返回文件窗口下载原文件。')}</div> : null}
            {probing ? <div className="video-editor-note" role="status">{t('正在读取视频时长…')}</div> : null}
            {playError && !error ? <div className="video-editor-note is-error" role="alert">{t('视频播放或定位失败，请重试。')}</div> : null}
        </div>
        <div className="video-editor-controls">
            <div
                className={`video-editor-track${ready && duration ? '' : ' is-off'}`} ref={track}
                role="slider" aria-label={t('视频进度')} aria-valuemin={0} aria-valuemax={Number(duration.toFixed(2))}
                aria-valuenow={0} aria-disabled={!ready || !duration}
                onPointerDown={trackDown} onPointerMove={trackMove} onPointerUp={trackUp} onPointerCancel={trackUp}
            >
                <span className="video-editor-rail"><i /></span>
                <b className="video-editor-thumb" />
                <span className="video-editor-tip" ref={tip} />
            </div>
            {/* 鼠标点按钮不把焦点留在按钮上：不然点完「循环」再按空格，切的是循环而不是播放 */}
            <div className="video-editor-bar" onMouseDown={event => event.preventDefault()}>
                <button
                    type="button" className="video-editor-btn is-play" disabled={!ready} onClick={togglePlayback}
                    title={`${playing ? t('暂停') : t('播放')}  Space`} aria-label={playing ? t('暂停') : t('播放')}
                >{playing ? icons.pause : icons.play}</button>
                <button
                    type="button" className="video-editor-btn" disabled={!ready || !duration} onClick={() => step(-1)}
                    title={`${t('上一帧')}  ,`} aria-label={t('上一帧')}
                >{icons.prevFrame}</button>
                <button
                    type="button" className="video-editor-btn" disabled={!ready || !duration} onClick={() => step(1)}
                    title={`${t('下一帧')}  .`} aria-label={t('下一帧')}
                >{icons.nextFrame}</button>
                <span className="video-editor-time"><span ref={now}>{clock(0)}</span><i>/</i>{clock(duration)}</span>
                <span className="video-editor-gap" />
                <button
                    type="button" className={`video-editor-btn is-text${speed === 1 ? '' : ' is-on'}`}
                    onClick={() => setSpeed(nextSpeed)} title={t('播放速度')} aria-label={t('播放速度')}
                >{speed}×</button>
                <button
                    type="button" className={`video-editor-btn${loop ? ' is-on' : ''}`} aria-pressed={loop}
                    onClick={() => setLoop(!loop)} title={t('循环播放')} aria-label={t('循环播放')}
                >{icons.loop}</button>
                <button
                    type="button" className="video-editor-btn" aria-pressed={muted}
                    onClick={() => setMuted(!muted)} title={muted ? t('取消静音') : t('静音')} aria-label={muted ? t('取消静音') : t('静音')}
                >{muted ? icons.muted : icons.volume}</button>
                <i className="video-editor-sep" />
                <span className="video-editor-zoom">
                    <button type="button" className="video-editor-btn" onClick={() => zoomBy(1 / 1.25)} title={t('缩小')} aria-label={t('缩小')}>{icons.minus}</button>
                    <span>{Math.round(scale * fitK * 100)}%</span>
                    <button type="button" className="video-editor-btn" onClick={() => zoomBy(1.25)} title={t('放大')} aria-label={t('放大')}>{icons.plus}</button>
                    <button
                        type="button" className="video-editor-btn" title={t('适应窗口')} aria-label={t('适应窗口')}
                        onClick={() => { setOffset({x: 0, y: 0}); setScale(1); }}
                    >{icons.fit}</button>
                </span>
            </div>
        </div>
    </div>;
};

export default VideoFilePreview;
