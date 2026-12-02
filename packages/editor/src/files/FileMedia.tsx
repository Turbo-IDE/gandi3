import React, {useEffect, useMemo, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import FileIcon from './FileIcon';
import {readFileBytes, type GandiFile} from './gandiFiles';
import {flushSession} from './fileSession';
import {formatSize, mediaKindOf, mimeOf} from './mediaTypes';
import {openMediaInEditor} from './mediaOpen';
import VideoFilePreview from './VideoFilePreview';
import './file-media.css';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 只读预览：图片、音频、视频，和别的二进制文件的信息卡。
 *
 * 盖在文件编辑器的编辑区上（Monaco 照常挂着，换回文本文件时还在原处）。字节取自 VM 里那一份，
 * 变了（别人替换了文件、svg 刚改完）按内容指纹重新取。状态栏的读数通过 `onStatus` 交给外面画。
 */

export interface MediaStatus {
    /** 从左到右的几项：类型、尺寸 / 时长、大小。 */
    items: string[];
}

const assetStamp = (id: string): string => {
    try {
        return String(engine.vm.getGandiAssetById(id)?.assetId ?? '');
    } catch {
        return '';
    }
};

const clock = (seconds: number): string => {
    if (!Number.isFinite(seconds)) {
        return '';
    }
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const typeLabel = (ext: string, kind: string): string => {
    const name = ext ? ext.toUpperCase() : '';
    return kind === 'image' ? t('{ext} 图片', {ext: name}) : kind === 'audio' ? t('{ext} 音频', {ext: name}) :
        kind === 'video' ? t('{ext} 视频', {ext: name}) : (name ? t('{ext} 文件', {ext: name}) : t('文件'));
};

const FileMedia: React.FC<{
    file: GandiFile;
    onStatus: (status: MediaStatus | null) => void;
}> = ({file, onStatus}) => {
    const kind = mediaKindOf(file.dataFormat);
    const stamp = assetStamp(file.id);
    const [url, setUrl] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [fit, setFit] = useState(true);
    const [extent, setExtent] = useState('');
    // 图片的原始尺寸和舞台（放图片的那块）的可用尺寸：「适应窗口」要拿它们算缩放。
    const [natural, setNatural] = useState<{w: number; h: number} | null>(null);
    const [room, setRoom] = useState<{w: number; h: number} | null>(null);
    const stage = useRef<HTMLDivElement>(null);

    // 字节 -> 一个对象地址。svg 是文本文件，编辑器里刚打的字可能还没写回，先落地再读。
    useEffect(() => {
        flushSession(file.id);
        const bytes = readFileBytes(file.id);
        setFailed(false);
        setExtent('');
        setNatural(null);
        if (!bytes || kind === 'other' || kind === 'video') {
            setUrl(null);
            return undefined;
        }
        const next = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mimeOf(file.dataFormat)}));
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [file.id, file.dataFormat, kind, stamp]);

    useEffect(() => {
        const el = stage.current;
        if (!el) {
            return undefined;
        }
        const read = (): void => setRoom({w: Math.max(0, el.clientWidth - 32), h: Math.max(0, el.clientHeight - 32)});
        read();
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, [kind, failed, url]);

    useEffect(() => {
        onStatus({
            items: [typeLabel(file.dataFormat, kind), extent, formatSize(file.size)].filter(Boolean)
        });
    }, [file.dataFormat, file.size, kind, extent]);
    useEffect(() => () => onStatus(null), []);

    /*
     * 适应窗口：大图缩到放得下为止；小图（像素画、图标）放大到整数倍，别缩成窗口里的一个小点。
     * 100% 就是原始大小。矢量图放大不会糊，不用 pixelated。
     */
    const zoom = ((): number => {
        if (!natural || !room || !fit) {
            return 1;
        }
        const k = Math.min(room.w / natural.w, room.h / natural.h);
        if (k < 1) {
            return Math.max(k, 0.01);
        }
        return natural.w <= 128 && natural.h <= 128 ? Math.max(1, Math.floor(Math.min(k, 8))) : 1;
    })();

    const download = (): void => {
        if (!allowTakeOut()) {
            return;
        }
        const bytes = readFileBytes(file.id);
        if (!bytes) {
            toast.warn(t('无法读取此文件'));
            return;
        }
        const href = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mimeOf(file.dataFormat)}));
        const link = document.createElement('a');
        link.href = href;
        link.download = file.fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(href), 4000);
    };
    const copyPath = (): void => {
        navigator.clipboard?.writeText(file.path)
            .then(() => toast.info(t('已复制 {path}', {path: file.path})))
            .catch(() => toast.warn(t('复制失败')));
    };

    const card = useMemo(() => (
        <div className="fm-card">
            <span className="fm-card-icon"><FileIcon ext={file.dataFormat} fileName={file.fileName} kind={file.kind} /></span>
            <strong className="fm-card-name">{file.fileName}</strong>
            <dl className="fm-card-info">
                <dt>{t('类型')}</dt>
                <dd>{typeLabel(file.dataFormat, kind)}</dd>
                <dt>{t('大小')}</dt>
                <dd>{formatSize(file.size)}</dd>
                <dt>{t('路径')}</dt>
                <dd className="fm-card-path">{file.path}</dd>
            </dl>
            <div className="fm-card-actions">
                <button type="button" className="fm-btn is-primary" onClick={download}>{t('下载')}</button>
                <button type="button" className="fm-btn" onClick={copyPath}>{t('复制路径')}</button>
                {['mid', 'midi'].includes(file.dataFormat.toLowerCase()) && !failed ?
                    <button type="button" className="fm-btn" onClick={() => openMediaInEditor(file.id, 'audio')}>
                        {t('用声音打开')}
                    </button> : null}
            </div>
            {failed ? <span className="fm-card-note">{t('无法预览此文件')}</span> : null}
        </div>
    // eslint-disable-next-line react-hooks/exhaustive-deps
    ), [file.id, file.fileName, file.dataFormat, file.size, file.path, kind, failed]);

    if (kind === 'video') {
        return <div className="fm is-video" data-media="video">
            <VideoFilePreview key={`${file.id}:${stamp}`} fileId={file.id} revision={stamp}
                onMetadata={({width, height, duration}) => setExtent([
                    width && height ? `${width} × ${height}` : '',
                    duration > 0 ? `${duration.toFixed(2)} ${t('秒')}` : ''
                ].filter(Boolean).join('  '))} />
        </div>;
    }
    if (kind === 'other' || failed || !url) {
        return <div className="fm" data-media="card">{card}</div>;
    }
    if (kind === 'image') {
        return (
            <div className={`fm is-image${fit ? ' is-fit' : ''}`} data-media="image">
                <div className="fm-tools">
                    <button type="button" className="fm-btn" onClick={() => openMediaInEditor(file.id, 'image')}>
                        {t('用造型打开')}
                    </button>
                    <button
                        type="button"
                        className={`fm-btn${fit ? ' is-on' : ''}`}
                        onClick={() => setFit(true)}
                    >{t('适应窗口')}</button>
                    <button
                        type="button"
                        className={`fm-btn${fit ? '' : ' is-on'}`}
                        onClick={() => setFit(false)}
                    >100%</button>
                </div>
                <div className="fm-stage" ref={stage}>
                    <img
                        className="fm-image"
                        src={url}
                        alt={file.fileName}
                        draggable={false}
                        style={natural ? {
                            width: Math.round(natural.w * zoom),
                            height: Math.round(natural.h * zoom),
                            imageRendering: zoom > 1 && file.dataFormat.toLowerCase() !== 'svg' ? 'pixelated' : undefined
                        } : undefined}
                        onLoad={e => {
                            const {naturalWidth: w, naturalHeight: h} = e.currentTarget;
                            setNatural({w, h});
                            setExtent(`${w} × ${h}`);
                        }}
                        onError={() => setFailed(true)}
                    />
                </div>
            </div>
        );
    }
    if (kind === 'audio') {
        return (
            <div className="fm is-audio" data-media="audio">
                <div className="fm-player">
                    <button type="button" className="fm-btn" onClick={() => openMediaInEditor(file.id, 'audio')}>
                        {t('用声音打开')}
                    </button>
                    <span className="fm-card-icon"><FileIcon ext={file.dataFormat} fileName={file.fileName} kind={file.kind} /></span>
                    <strong className="fm-card-name">{file.fileName}</strong>
                    {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                    <audio
                        controls
                        src={url}
                        onLoadedMetadata={e => setExtent(clock(e.currentTarget.duration))}
                        onError={() => setFailed(true)}
                    />
                </div>
            </div>
        );
    }
    return <div className="fm" data-media="card">{card}</div>;
};

export default FileMedia;
