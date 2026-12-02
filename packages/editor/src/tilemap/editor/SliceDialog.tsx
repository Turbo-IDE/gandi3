import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Field, NumberField} from '@/paint2/ui/bits';
import {Tag} from '@/paint2/ui/kit';
import {t} from '@/i18n';
import type {Slice} from '../api';

/**
 * 「切成瓦片」：选了一张图之后先看到这一步。格线直接画在图上，改一格多大马上看得出切得对不对，
 * 不用先建好再去设置里改。新建地图和给已有地图加瓦片集共用。
 */

const SIZES = [8, 16, 24, 32, 48, 64];
/** 预览最大画这么大（CSS 像素）。 */
const VIEW_W = 560;
const VIEW_H = 420;
/** 格子多到这个数就不逐格数「空的有几块」了。 */
const COUNT_LIMIT = 20000;

/** 猜一格多大：给的那个能整除就用它；不然取图的宽高都能整除的最大的常见尺寸。 */
const guess = (width: number, height: number, fallback: number): number => {
    if (fallback > 0 && width % fallback === 0 && height % fallback === 0) {
        return fallback;
    }
    for (const size of [64, 48, 32, 24, 16, 8]) {
        if (width % size === 0 && height % size === 0 && width / size >= 2) {
            return size;
        }
    }
    return fallback;
};

const SliceDialog: React.FC<{
    file: File;
    /** 没猜出来时一格多大（新建地图那一屏选的、或者这张地图的格子）。 */
    tile: number;
    title: string;
    okLabel: string;
    onDone: (slice: Slice) => void;
    onCancel: () => void;
}> = ({file, tile, title, okLabel, onDone, onCancel}) => {
    const [image, setImage] = useState<HTMLImageElement | null>(null);
    const [failed, setFailed] = useState(false);
    const [slice, setSlice] = useState<Slice>({tileWidth: tile, tileHeight: tile, spacing: 0, margin: 0});
    const canvasEl = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            setImage(img);
            const size = guess(img.naturalWidth, img.naturalHeight, tile);
            setSlice({tileWidth: size, tileHeight: size, spacing: 0, margin: 0});
        };
        img.onerror = () => setFailed(true);
        img.src = url;
        return () => URL.revokeObjectURL(url);
    }, [file, tile]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onCancel();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onCancel]);

    const width = image?.naturalWidth ?? 0;
    const height = image?.naturalHeight ?? 0;
    const columns = Math.max(0, Math.floor((width - (slice.margin * 2) + slice.spacing) / (slice.tileWidth + slice.spacing)));
    const rows = Math.max(0, Math.floor((height - (slice.margin * 2) + slice.spacing) / (slice.tileHeight + slice.spacing)));

    /** 整张图的透明度，数空格子用。读不出来（跨域之类）就不数。 */
    const alpha = useMemo(() => {
        if (!image || width * height > 16000000) {
            return null;
        }
        try {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const c = canvas.getContext('2d');
            if (!c) {
                return null;
            }
            c.drawImage(image, 0, 0);
            return c.getImageData(0, 0, width, height).data;
        } catch {
            return null;
        }
    }, [image, width, height]);
    const blank = useMemo(() => {
        if (!alpha || columns * rows === 0 || columns * rows > COUNT_LIMIT) {
            return -1;
        }
        let n = 0;
        for (let r = 0; r < rows; r++) {
            for (let col = 0; col < columns; col++) {
                const x0 = slice.margin + (col * (slice.tileWidth + slice.spacing));
                const y0 = slice.margin + (r * (slice.tileHeight + slice.spacing));
                let empty = true;
                for (let y = y0; empty && y < y0 + slice.tileHeight; y++) {
                    for (let x = x0; x < x0 + slice.tileWidth; x++) {
                        if (alpha[(((y * width) + x) * 4) + 3] > 8) {
                            empty = false;
                            break;
                        }
                    }
                }
                if (empty) {
                    n++;
                }
            }
        }
        return n;
    }, [alpha, columns, rows, slice, width]);

    useEffect(() => {
        const canvas = canvasEl.current;
        if (!canvas || !image || width === 0) {
            return;
        }
        // 小图放大着看（像素画一格才十几个像素），大图缩到框里
        const k = Math.min(VIEW_W / width, VIEW_H / height, 4);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.max(1, Math.round(width * k));
        const h = Math.max(1, Math.round(height * k));
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        const c = canvas.getContext('2d');
        if (!c) {
            return;
        }
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.imageSmoothingEnabled = false;
        c.clearRect(0, 0, w, h);
        c.drawImage(image, 0, 0, w, h);
        // 切不到的边角压暗
        c.fillStyle = 'rgba(0, 0, 0, 0.5)';
        const usedW = (slice.margin + (columns * (slice.tileWidth + slice.spacing)) - slice.spacing) * k;
        const usedH = (slice.margin + (rows * (slice.tileHeight + slice.spacing)) - slice.spacing) * k;
        if (columns > 0 && rows > 0) {
            c.fillRect(usedW, 0, w - usedW, h);
            c.fillRect(0, usedH, usedW, h - usedH);
        }
        // 深浅两道叠着画：亮的图和暗的图上都看得见
        const lines = (): void => {
            c.beginPath();
            for (let col = 0; col < columns; col++) {
                for (let r = 0; r < rows; r++) {
                    const x = (slice.margin + (col * (slice.tileWidth + slice.spacing))) * k;
                    const y = (slice.margin + (r * (slice.tileHeight + slice.spacing))) * k;
                    c.rect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(slice.tileWidth * k) - 1, Math.round(slice.tileHeight * k) - 1);
                }
            }
            c.stroke();
        };
        if (columns * rows <= 6000) {
            c.lineWidth = 1;
            c.strokeStyle = 'rgba(0, 0, 0, 0.35)';
            lines();
            c.strokeStyle = 'rgba(255, 255, 255, 0.45)';
            c.setLineDash([2, 2]);
            lines();
            c.setLineDash([]);
        }
    }, [image, width, height, slice, columns, rows]);

    const set = (patch: Partial<Slice>): void => setSlice(was => ({...was, ...patch}));
    const ok = columns > 0 && rows > 0;

    return createPortal(
        <div className="tme-modal" onPointerDown={e => {
            if (e.target === e.currentTarget) {
                onCancel();
            }
        }}>
            <div className="tme-slice" role="dialog" aria-label={title} onKeyDown={e => e.stopPropagation()}>
                <div className="tme-slice-view">
                    {failed ? <span className="tme-note">{t('无法读取此图片')}</span> : <canvas ref={canvasEl} />}
                </div>
                <div className="tme-slice-side">
                    <h4>{title}</h4>
                    <Field label={t('格子大小')}>
                        <NumberField value={slice.tileWidth} label={t('宽')} min={1} max={1024}
                            onChange={value => set({tileWidth: Math.max(1, Math.round(value))})} />
                        <NumberField value={slice.tileHeight} label={t('高')} min={1} max={1024}
                            onChange={value => set({tileHeight: Math.max(1, Math.round(value))})} />
                    </Field>
                    <div className="p2-tags">
                        {SIZES.map(size => (
                            <Tag key={size} on={slice.tileWidth === size && slice.tileHeight === size}
                                onClick={() => set({tileWidth: size, tileHeight: size})}>{size}</Tag>
                        ))}
                    </div>
                    <Field label={t('留空')} title={t('格子之间的间距与图片四周的边距')}>
                        <NumberField value={slice.spacing} label={t('间')} min={0} max={256}
                            onChange={value => set({spacing: Math.max(0, Math.round(value))})} />
                        <NumberField value={slice.margin} label={t('边')} min={0} max={256}
                            onChange={value => set({margin: Math.max(0, Math.round(value))})} />
                    </Field>
                    <div className="tme-slice-sum">
                        {ok ? (
                            <>
                                <b>{columns} × {rows}</b>{t(' = {n} 块', {n: columns * rows})}
                                {blank > 0 ? t('　其中 {n} 块为空', {n: blank}) : ''}
                            </>
                        ) : (image ? t('单格大于图片，无法切分') : '')}
                    </div>
                    <div className="tme-slice-foot">
                        <button type="button" className="p2-text-button is-quiet" onClick={onCancel}>{t('取消')}</button>
                        <button type="button" className="p2-text-button is-primary" disabled={!ok} onClick={() => onDone(slice)}>{okLabel}</button>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default SliceDialog;
