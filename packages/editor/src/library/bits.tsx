import {particleThumb} from './particleEntries';
import React, {useEffect, useMemo, useState} from 'react';
import type {Thumb} from '@/sound2/render/thumb';
import type {EntryView} from './useLibrary';
import {durationOf, soundThumb, thumbUrl} from './thumbs';
import {useSnippetThumb, type SnippetThumb} from './snippets';
import {t, tm} from '@/i18n';

/**
 * 网格、详情、树共用的小零件：图标、文案格式、缩略图的三种画法。
 *
 * 图标都是 16 格描边，颜色走 currentColor，由外面的 CSS 决定。
 */

const icon = (children: React.ReactNode, viewBox = '0 0 16 16', width = 1.6): React.ReactNode => (
    <svg
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={width}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >{children}</svg>
);

export const icons = {
    search: icon(<><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></>),
    grid: icon(<>
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
        <rect x="9" y="9" width="5" height="5" rx="1" />
    </>, '0 0 16 16', 1.5),
    list: icon(<path d="M2 4h12M2 8h12M2 12h12" />, '0 0 16 16', 1.5),
    import: icon(<><path d="M8 2v8M4.5 6.5L8 10l3.5-3.5" /><path d="M2.5 12.5v1h11v-1" /></>, '0 0 16 16', 1.7),
    caret: icon(<path d="M2 3.5l3 3 3-3" />, '0 0 10 10', 1.5),
    chevron: icon(<path d="M4 2l4 4-4 4" />, '0 0 12 12', 1.5),
    all: icon(<>
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
        <rect x="9" y="9" width="5" height="5" rx="1" />
    </>, '0 0 16 16', 1.4),
    plus: icon(<path d="M6 2v8M2 6h8" />, '0 0 12 12', 1.5),
    more: (
        <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
            <circle cx="2" cy="6" r="1.3" /><circle cx="6" cy="6" r="1.3" /><circle cx="10" cy="6" r="1.3" />
        </svg>
    ),
    note: icon(<><path d="M6 12.5V4l7-1.5V11" /><circle cx="4" cy="12.5" r="2" /><circle cx="11" cy="11" r="2" /></>),
    image: icon(<>
        <rect x="2" y="3" width="12" height="10" rx="1.5" />
        <path d="M2 11l3.5-3.5 3 3 2-2L14 12" /><circle cx="10.5" cy="6.5" r="1" />
    </>),
    play: (
        <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M3 2l7 4-7 4z" /></svg>
    ),
    stop: (
        <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2.5" y="2.5" width="7" height="7" rx="1" /></svg>
    ),
    close: icon(<path d="M4 4l8 8M12 4l-8 8" />),
    missing: icon(<><circle cx="8" cy="8" r="6" /><path d="M8 5v3.5M8 11h.01" /></>),
    // 代码片段：一块积木的侧影（上凸下凹），跟工作区里看到的形状对得上。
    // 粒子：一颗大的、几颗小的，往上散
    particle: icon(<>
        <circle cx="8" cy="10.5" r="2.2" />
        <circle cx="4.5" cy="5.5" r="1.1" />
        <circle cx="11" cy="4.5" r="1.3" />
        <circle cx="8.5" cy="2.5" r=".8" />
    </>),
    script: icon(
        <path d="M2.5 4.5a1 1 0 0 1 1-1h1.6a1.4 1.4 0 0 1 2.8 0h4.6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8.5a1.4 1.4 0 0 0-2.8 0H3.5a1 1 0 0 1-1-1z" />
    )
};

/* ---- 文案 ------------------------------------------------------------------ */

export const formatSize = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return '';
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

/** 短的写「0.4 秒」，一分钟以上写「1:52」。 */
export const formatDuration = (secs: number): string => {
    if (!Number.isFinite(secs) || secs < 0) {
        return '';
    }
    if (secs < 60) {
        return t('{p} 秒', {p: secs < 10 ? secs.toFixed(1) : Math.round(secs)});
    }
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
};

const FORMAT_LABEL: Record<string, string> = {
    svg: tm('矢量图'),
    png: tm('位图'),
    jpg: tm('位图'),
    jpeg: tm('位图'),
    bmp: tm('位图'),
    gif: tm('位图'),
    wav: tm('声音'),
    wave: tm('声音'),
    mp3: tm('声音')
};

const fmtOf = (entry: EntryView): string => (entry.dataFormat || '').toUpperCase();

/** 详情里的「类型」：矢量图 SVG / 位图 PNG / 声音 WAV / 文件 JSON。 */
export const typeLabelOf = (entry: EntryView): string => {
    const fmt = fmtOf(entry);
    if (entry.type === 'script') {
        const n = entry.meta?.blocks ?? 0;
        return n ? t('代码片段 · {n} 块', {n}) : t('代码片段');
    }
    if (entry.type === 'particle') {
        return t('粒子 · {n} 层', {n: entry.meta?.emitters ?? 1});
    }
    if (entry.type === 'file') {
        return t('文件{p}', {p: fmt ? ` ${fmt}` : ''});
    }
    const label = FORMAT_LABEL[entry.dataFormat];
    const kind = label ? t(label) : (entry.type === 'image' ? t('图片') : t('声音'));
    return fmt ? `${kind} ${fmt}` : kind;
};

/** 「240 × 80」，没有尺寸就 null。 */
export const dimsOf = (entry: EntryView): string | null => {
    const w = entry.meta?.width;
    const h = entry.meta?.height;
    if (!w || !h) {
        return null;
    }
    return `${Math.round(w)} × ${Math.round(h)}`;
};

/** 「0.4 秒 · 22 kHz」，没有元数据就 null。 */
export const soundInfoOf = (entry: EntryView): string | null => {
    const secs = durationOf(entry);
    const rate = entry.meta?.rate;
    if (secs === null) {
        return null;
    }
    return rate ? `${formatDuration(secs)} · ${Math.round(rate / 1000)} kHz` : formatDuration(secs);
};

/** 瓦片下面那行小字。状态优先：缺失 / 未下载 / 未使用，然后才是格式和尺寸。 */
export const subtitleOf = (entry: EntryView): string => {
    if (entry.broken) {
        return t('缺失');
    }
    if (entry.pending) {
        return t('未下载');
    }
    if (entry.type === 'particle') {
        return t('{n} 层', {n: entry.meta?.emitters ?? 1});
    }
    if (entry.type === 'script') {
        // 积木数最说明这段有多大；数不出来（内容坏了）就退回首块的人话。
        const n = entry.meta?.blocks ?? 0;
        return n ? t('{n} 块积木', {n}) : (entry.meta?.label || t('代码片段'));
    }
    if (entry.type === 'file') {
        return `${fmtOf(entry)} · ${formatSize(entry.size)}`;
    }
    if (entry.uses === 0) {
        return t('未使用');
    }
    if (entry.type === 'image') {
        const dims = dimsOf(entry);
        return dims ? `${fmtOf(entry)} · ${dims.replace(/ /g, '')}` : fmtOf(entry);
    }
    return soundInfoOf(entry) ?? fmtOf(entry);
};

/* ---- 缩略图 ---------------------------------------------------------------- */

/** 波形：一列一根圆头竖线，`thumbPeaks` 的 min/max 直接画成路径。 */
export const WaveArt: React.FC<{thumb: Thumb}> = ({thumb}) => {
    const n = thumb.min.length;
    const d = useMemo(() => {
        const scale = thumb.peak > 0 ? 14 / thumb.peak : 0;
        let s = '';
        for (let i = 0; i < n; i++) {
            const x = i + 0.5;
            let top = 16 - (thumb.max[i] * scale);
            let bottom = 16 - (thumb.min[i] * scale);
            // 静音段也画一个点，缩略图才像一条完整的声音而不是几截。
            if (bottom - top < 1) {
                top = 15.5;
                bottom = 16.5;
            }
            s += `M${x} ${top.toFixed(1)}V${bottom.toFixed(1)}`;
        }
        return s;
    }, [thumb, n]);
    return (
        <svg className="lib-wave" viewBox={`0 0 ${n} 32`} preserveAspectRatio="none" aria-hidden="true">
            <path d={d} vectorEffect="non-scaling-stroke" />
        </svg>
    );
};

/**
 * 代码片段：在离屏工作区里把这段积木画成真积木，再把它的 SVG 搬过来。
 *
 * 挂节点用 ref 而不是 innerHTML —— 拿到手的本来就是一个 DOM 节点，序列化成字符串再让浏
 * 览器解析一遍，除了绕远没有别的作用。渐变和滤镜都是按 id 引用的，同一个文档里到处都
 * 解析得到，所以这份克隆挂在瓦片里照样画得对（跟注释里那段积木一个道理）。
 */
const ScriptSvg: React.FC<{thumb: SnippetThumb}> = ({thumb}) => {
    const pad = 4;
    const w = thumb.width + (pad * 2);
    const h = thumb.height + (pad * 2);
    return (
        <svg
            className="lib-script"
            viewBox={`${thumb.x - pad} ${thumb.y - pad} ${w} ${h}`}
            preserveAspectRatio="xMidYMid meet"
            style={{width: '100%', height: '100%', padding: '6px', boxSizing: 'border-box'}}
            aria-hidden="true"
            ref={node => {
                if (node && !node.firstChild) {
                    node.appendChild(thumb.node.cloneNode(true));
                }
            }}
        />
    );
};

/**
 * 粒子：第 0.8 秒的静帧，粒子扩展离屏画（按 rev 缓存，改了才重画）。画好之前是图标。
 * 进视口才要：一百个粒子资源一次全画是一百次模拟。
 */
const ParticleArt: React.FC<{entry: EntryView; seen: boolean}> = ({entry, seen}) => {
    const [url, setUrl] = useState<string | null>(null);
    const rev = entry.meta?.rev ?? 0;
    useEffect(() => {
        if (!seen) {
            return undefined;
        }
        let alive = true;
        void particleThumb(entry)?.then(u => {
            if (alive) {
                setUrl(u);
            }
        }).catch(() => undefined);
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entry.assetId, rev, seen]);
    return url ?
        <img className="lib-particle" src={url} alt="" draggable={false} /> :
        <span className="lib-glyph">{icons.particle}</span>;
};

/** 画好之前先摆一个积木形状的图标，画好了这一格自己换掉。 */
const ScriptArt: React.FC<{entry: EntryView}> = ({entry}) => {
    const thumb = useSnippetThumb(entry);
    if (thumb) {
        // key 按内容走：改了名（内容跟着变）就重挂一个，不然那份克隆会一直是旧的。
        return <ScriptSvg key={entry.assetId} thumb={thumb} />;
    }
    return (
        <>
            <span className="lib-glyph">{entry.broken ? icons.missing : icons.script}</span>
            {entry.broken ? <span className="lib-thumb-note">{t('无法读取')}</span> : null}
        </>
    );
};

/**
 * 一个条目画成什么：图片是 img（进视口才要 URL），声音是波形（有用法才有）或音符，
 * 代码片段是画出来的积木，文件是写着扩展名的文档形状。缺失 / 未下载的在图标下加一行
 * 小字。
 */
export const EntryArt: React.FC<{entry: EntryView; seen: boolean}> = ({entry, seen}) => {
    if (entry.type === 'script') {
        return <ScriptArt entry={entry} />;
    }
    if (entry.type === 'particle') {
        return <ParticleArt entry={entry} seen={seen} />;
    }
    if (entry.type === 'file') {
        return <span className="lib-file-glyph">{(entry.dataFormat || '?').toUpperCase()}</span>;
    }
    const note = entry.broken ? t('缺失') : (entry.pending ? t('未下载') : null);
    if (entry.type === 'image') {
        const url = seen ? thumbUrl(entry) : null;
        if (url) {
            return <img src={url} alt="" draggable={false} loading="lazy" decoding="async" />;
        }
        return (
            <>
                <span className="lib-glyph">{note ? icons.missing : icons.image}</span>
                {note ? <span className="lib-thumb-note">{note}</span> : null}
            </>
        );
    }
    const wave = seen ? soundThumb(entry) : null;
    if (wave) {
        return <WaveArt thumb={wave} />;
    }
    return (
        <>
            <span className="lib-glyph">{note ? icons.missing : icons.note}</span>
            {note ? <span className="lib-thumb-note">{note}</span> : null}
        </>
    );
};
