/*
 * 音频素材浮窗：工程里有哪些音频，拖一个到轨道上。
 *
 * 上一版这里是一个二级右键菜单 —— 一列光秃秃的名字，点一下落在播放头。两个
 * 毛病：**看不出哪个是哪个**（一段人声和一段鼓循环在菜单里长得一模一样），
 * 以及**落点不由你定**（只能落在播放头，想放别处得先挪播放头再点）。
 *
 * 换成浮窗之后两件事都解决了：每一行画着波形，拖到画布上哪儿就落在哪儿。
 * 别的编曲软件里那个"素材浏览器"就是干这个的。
 *
 * ## 拖出去的东西
 *
 * `dataTransfer` 里放一个 `application/x-sound2-audio`，值是 soundId。编曲台
 * 那边认这个类型就当成"放一段已有的音频"，认 `Files` 就当成"从桌面拖文件
 * 进来"。两条路最后都走 `addAudioRegion`。
 */

import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {Seconds} from '../model/types';
import {audioBufferOf} from '../audio/graph';
import {cachedThumb, thumbPeaks} from '../render/thumb';
import {fitCanvas, usePalette} from '../render/palette';
import {Btn, Empty} from './bits';
import {Icon} from './icons';
import './css/audiobrowser.css';
import {t} from '@/i18n';

/** 拖出去时放在 dataTransfer 里的类型。编曲台按它区分"内部拖"和"拖文件进来"。 */
export const DRAG_AUDIO = 'application/x-sound2-audio';

export interface AudioChoice {
    soundId: string;
    name: string;
    seconds: Seconds;
}

/** 一行里那条小波形。 */
const Wave: React.FC<{soundId: string}> = ({soundId}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const p = usePalette();
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) {
            return;
        }
        const fit = fitCanvas(canvas);
        if (!fit) {
            return;
        }
        const ctx = fit.ctx;
        const w = fit.width;
        const h = fit.height;
        ctx.clearRect(0, 0, w, h);
        const thumb = cachedThumb(`browser:${soundId}:${Math.round(w)}`, () => {
            const buffer = audioBufferOf(soundId);
            return buffer ? thumbPeaks(buffer, Math.max(1, Math.round(w))) : null;
        });

        const mid = h / 2;
        if (!thumb) {
            // 还没解码好：画一条中线，比留一块空白诚实。
            ctx.fillStyle = `${p.textDim}`;
            ctx.fillRect(0, Math.round(mid), w, 1);
            return;
        }
        ctx.fillStyle = p.accent;
        const scale = thumb.peak > 0 ? 1 / thumb.peak : 1;
        for (let i = 0; i < w; i++) {
            const at = Math.min(thumb.max.length - 1,
                Math.floor((i * thumb.max.length) / w));
            const v = Math.max(Math.abs(thumb.max[at]), Math.abs(thumb.min[at])) * scale;
            const tall = Math.max(1, v * (mid - 1));
            ctx.fillRect(i, mid - tall, 1, tall * 2);
        }
    }, [soundId, p]);
    return <canvas className="s2-ab-wave" ref={ref} />;
};

const clock = (s: Seconds): string => {
    if (s < 60) {
        return `${s.toFixed(1)}s`;
    }
    const m = Math.floor(s / 60);
    return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

export interface AudioBrowserProps {
    items: AudioChoice[];
    /** 上传音频文件。加进工程之后列表会自己刷新。 */
    onUpload: (files: File[]) => void;
    /** 双击一行：放到当前轨道的播放头处。拖是主路，这是懒人路。 */
    onPlace: (choice: AudioChoice) => void;
    onClose: () => void;
}

const AudioBrowser: React.FC<AudioBrowserProps> = ({items, onUpload, onPlace, onClose}) => {
    const [query, setQuery] = useState('');
    const [over, setOver] = useState(false);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        return q ? items.filter(i => i.name.toLowerCase().includes(q)) : items;
    }, [items, query]);

    useEffect(() => {
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [onClose]);

    const isFiles = (e: React.DragEvent): boolean =>
        [...(e.dataTransfer?.types ?? [])].includes('Files');

    return (
        <div
            className={`s2-ab${over ? ' is-over' : ''}`}
            onPointerDown={e => e.stopPropagation()}
            onDragOver={e => {
                if (!isFiles(e)) {
                    return;
                }
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={e => {
                setOver(false);
                if (!isFiles(e)) {
                    return;
                }
                e.preventDefault();
                const files = [...(e.dataTransfer?.files ?? [])];
                if (files.length) {
                    onUpload(files);
                }
            }}
        >
            <div className="s2-ab-head">
                <span>{t('音频素材')}</span>
                <Btn icon="close" size="sm" title={t('关闭')} onClick={onClose} />
            </div>

            <div className="s2-ab-tools">
                <input
                    className="s2-input s2-ab-search"
                    placeholder={t('搜名字')}
                    aria-label={t('搜索音频')}
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => e.stopPropagation()}
                />
                {/*
                  * 上传。透明的 file input 铺在按钮上，理由和别处一样：
                  * `ref.click()` 在 Safari 上会被判成非用户手势。
                  */}
                <label className="s2-btn is-sm s2-ab-add">
                    <Icon name="upload" size={14} />
                    <span>{t('上传')}</span>
                    <input
                        type="file"
                        accept="audio/*"
                        multiple
                        onChange={e => {
                            const files = [...(e.currentTarget.files ?? [])];
                            e.currentTarget.value = '';
                            if (files.length) {
                                onUpload(files);
                            }
                        }}
                    />
                </label>
            </div>

            <div className="s2-ab-list">
                {shown.length === 0 ? (
                    <Empty icon="wave">
                        {items.length === 0
                            ? t('暂无音频。可上传文件，或将文件拖放到此处。')
                            : t('未找到同名项')}
                    </Empty>
                ) : shown.map(item => (
                    <div
                        key={item.soundId}
                        className="s2-ab-item"
                        role="button"
                        tabIndex={0}
                        draggable
                        title={t('{name}　拖到轨道上，或双击放置在播放头处', {name: item.name})}
                        onDragStart={e => {
                            e.dataTransfer.setData(DRAG_AUDIO, item.soundId);
                            e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onDoubleClick={() => onPlace(item)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                onPlace(item);
                            }
                        }}
                    >
                        <Wave soundId={item.soundId} />
                        <div className="s2-ab-meta">
                            <span className="s2-ab-name">{item.name}</span>
                            <span className="s2-ab-time">{clock(item.seconds)}</span>
                        </div>
                    </div>
                ))}
            </div>

            <div className="s2-ab-foot">{t('拖到轨道上，或双击放置在播放头处')}</div>
        </div>
    );
};

export default AudioBrowser;
