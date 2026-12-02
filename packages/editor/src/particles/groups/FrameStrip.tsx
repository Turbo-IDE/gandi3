import React, {useRef, useState} from 'react';
import {LuPlus} from 'react-icons/lu';
import {popRect} from '@/ui/AnchorPop';
import {useEditor} from '../ctx';
import {type Any, fmt} from '../model';
import {CostumePop, costumeLabel, costumeUrl, type PopAt} from '../pops';
import {N} from '../rows';
import {besideOf} from '../sources';
import {t} from '@/i18n';

/**
 * 多张造型的序列帧：一条帧片（同动画片段的时间轴），片的宽度就是这一帧的拍数。
 *
 * 点选一帧，按住拖动换顺序，拖右边缘改时长（半拍一档），右键复制 / 删除；尾巴上的「+」从作品的造型里加帧，
 * 弹层不关，可以连着加。下面一行是选中那一帧的时长。存档形状见引擎的 frames.js：`appearance.frames = [{source, d}]`，
 * `appearance.source` 一直跟着第一帧（旧版本打开时至少还是第一帧那张图）。
 */

export interface SeqFrame {
    source: string;
    d: number;
}

/** 帧数上限，和引擎 frames.js 的 MAX_FRAMES 一致。 */
export const MAX_SEQ_FRAMES = 64;
const BEAT_MIN = 0.05;
const BEAT_MAX = 100;
/** 一拍画多宽。 */
const UNIT = 30;
const MIN_W = 26;

const widthOf = (d: number): number => Math.max(MIN_W, d * UNIT);

export const framesOf = (look: Any): SeqFrame[] => (Array.isArray(look.frames) ? look.frames as SeqFrame[] : [])
    .filter(f => f && typeof f.source === 'string' && f.source)
    .map(f => ({source: f.source, d: Number(f.d) > 0 ? Number(f.d) : 1}));

export const FrameStrip: React.FC = () => {
    const ed = useEditor();
    const look = (ed.layer.appearance ?? {}) as Any;
    const frames = framesOf(look);
    const fps = Number(look.fps ?? 12);
    const life = look.frameMode === 'life';
    const [sel, setSel] = useState(0);
    const [pop, setPop] = useState<PopAt | null>(null);
    const [drag, setDrag] = useState<{from: number; to: number} | null>(null);
    const lane = useRef<HTMLDivElement>(null);
    const at = Math.min(sel, frames.length - 1);

    /** 改帧表：第一帧的图同时写进 appearance.source。key 相同的连续改动并成一步撤销。 */
    const write = (next: SeqFrame[], key: string | null = null): void => {
        if (!next.length) {
            return;
        }
        ed.patch({'appearance.frames': next, 'appearance.source': next[0].source}, key);
    };
    const starts: number[] = [];
    {
        let x = 0;
        for (const f of frames) {
            starts.push(x);
            x += widthOf(f.d) + 3;
        }
    }
    const end = frames.length ? starts[frames.length - 1] + widthOf(frames[frames.length - 1].d) + 3 : 0;
    const indexAtX = (clientX: number): number => {
        const box = lane.current?.getBoundingClientRect();
        const x = clientX - (box?.left ?? 0) + (lane.current?.scrollLeft ?? 0);
        let i = 0;
        while (i < frames.length && x > starts[i] + widthOf(frames[i].d) / 2) {
            i++;
        }
        return i;
    };

    const onFrameDown = (ev: React.PointerEvent, i: number): void => {
        if (ev.button !== 0) {
            return;
        }
        setSel(i);
        if (ed.readOnly) {
            return;
        }
        const x0 = ev.clientX;
        let moving = false;
        let to = i;
        const move = (e: PointerEvent): void => {
            if (!moving && Math.abs(e.clientX - x0) < 4) {
                return;
            }
            moving = true;
            to = indexAtX(e.clientX);
            setDrag({from: i, to});
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            setDrag(null);
            if (!moving || to === i || to === i + 1) {
                return;
            }
            const next = frames.slice();
            const [f] = next.splice(i, 1);
            const dest = to > i ? to - 1 : to;
            next.splice(dest, 0, f);
            setSel(dest);
            write(next);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const onTrimDown = (ev: React.PointerEvent, i: number): void => {
        ev.stopPropagation();
        ev.preventDefault();
        setSel(i);
        const x0 = ev.clientX;
        const d0 = frames[i].d;
        let last = d0;
        const move = (e: PointerEvent): void => {
            const d = Math.max(0.5, Math.min(BEAT_MAX, Math.round((d0 + (e.clientX - x0) / UNIT) * 2) / 2));
            if (d !== last) {
                last = d;
                write(frames.map((f, k) => (k === i ? {...f, d} : f)), `frames-trim-${i}`);
            }
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const remove = (i: number): void => {
        if (frames.length <= 1) {
            return;
        }
        write(frames.filter((_, k) => k !== i));
        setSel(Math.max(0, Math.min(i, frames.length - 2)));
    };
    const duplicate = (i: number): void => {
        if (frames.length >= MAX_SEQ_FRAMES) {
            return;
        }
        const next = frames.slice();
        next.splice(i + 1, 0, {...frames[i]});
        write(next);
        setSel(i + 1);
    };
    const menu = (ev: React.MouseEvent, i: number): void => {
        ev.preventDefault();
        ev.stopPropagation();
        setSel(i);
        if (ed.readOnly) {
            return;
        }
        ed.menu({x: ev.clientX, y: ev.clientY}, [
            {label: t('创建副本'), disabled: frames.length >= MAX_SEQ_FRAMES, onClick: () => duplicate(i)},
            {label: t('时长设为 1 拍'), disabled: frames[i].d === 1, onClick: () => write(frames.map((f, k) => (k === i ? {...f, d: 1} : f)))},
            {label: t('全部设为 1 拍'), disabled: frames.every(f => f.d === 1), onClick: () => write(frames.map(f => ({...f, d: 1})))},
            {label: t('倒序'), disabled: frames.length < 2, onClick: () => write(frames.slice().reverse())},
            {label: t('删除'), dangerous: true, border: true, disabled: frames.length <= 1, onClick: () => remove(i)}
        ]);
    };
    const onKey = (ev: React.KeyboardEvent): void => {
        if (ed.readOnly) {
            return;
        }
        if (ev.key === 'Delete' || ev.key === 'Backspace') {
            ev.preventDefault();
            ev.stopPropagation();
            remove(at);
        } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
            ev.preventDefault();
            ev.stopPropagation();
            setSel(Math.max(0, Math.min(frames.length - 1, at + (ev.key === 'ArrowLeft' ? -1 : 1))));
        }
    };

    const beats = frames.reduce((s, f) => s + f.d, 0);
    const cur = frames[at];
    return (
        <div className="ped-seq">
            <div className="ped-seq-lane" ref={lane} tabIndex={0} onKeyDown={onKey} role="listbox" aria-label={t('序列帧')}>
                {frames.map((f, i) => {
                    const url = costumeUrl(f.source);
                    return (
                        <div key={`${f.source}-${i}`} role="option" aria-selected={i === at}
                            className={`ped-seq-frame${i === at ? ' is-sel' : ''}${drag?.from === i ? ' is-lifted' : ''}`}
                            style={{width: widthOf(f.d)}}
                            title={`${costumeLabel(f.source)}\n${t('{d} 拍 · {s} 秒', {d: fmt(f.d), s: fps > 0 ? (f.d / fps).toFixed(2) : '–'})}`}
                            onPointerDown={e => onFrameDown(e, i)} onContextMenu={e => menu(e, i)}>
                            {url ? <img src={url} alt="" draggable={false} /> : <span className="ped-seq-missing">{t('丢失')}</span>}
                            <span className="ped-seq-no">{i + 1}</span>
                            {f.d !== 1 && widthOf(f.d) >= 40 ? <span className="ped-seq-d">{fmt(f.d)}</span> : null}
                            {ed.readOnly ? null : <span className="ped-seq-trim" title={t('拖动改时长')} onPointerDown={e => onTrimDown(e, i)} />}
                        </div>
                    );
                })}
                {drag ? <span className="ped-seq-insert" style={{left: (starts[drag.to] ?? end) - 2}} /> : null}
                {ed.readOnly || frames.length >= MAX_SEQ_FRAMES ? null : (
                    <button type="button" className="ped-seq-add" title={t('加一帧')} aria-label={t('加一帧')}
                        onClick={ev => setPop(pop ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget), opener: ev.currentTarget})}>
                        <LuPlus size={14} />
                    </button>
                )}
            </div>
            <div className="p2-field ped-row is-sub">
                <span className="p2-field-label">{cur ? t('第 {n} 帧', {n: at + 1}) : ''}</span>
                {cur ? (
                    <N value={cur.d} label={t('时长')} suffix={t('拍')} min={BEAT_MIN} max={BEAT_MAX} step={0.5}
                        title={life ? t('按生命周期播放时，拍数是这一帧占的相对时长') : t('1 拍 = 1 / 帧率 秒')}
                        onChange={v => write(frames.map((f, k) => (k === at ? {...f, d: Math.max(BEAT_MIN, Math.min(BEAT_MAX, v))} : f)), `frames-d-${at}`)} />
                ) : null}
                <span className="ped-seq-sum">
                    {life ? t('{n} 帧 · 铺满生命周期', {n: frames.length}) :
                        t('{n} 帧 · {s} 秒', {n: frames.length, s: fps > 0 ? fmt(Math.round(beats / fps * 100) / 100) : '–'})}
                </span>
            </div>
            {pop ? (
                <CostumePop at={pop} onClose={() => setPop(null)}
                    onPick={ref => {
                        if (frames.length >= MAX_SEQ_FRAMES) {
                            return;
                        }
                        write([...frames, {source: ref, d: 1}]);
                        setSel(frames.length);
                    }} />
            ) : null}
        </div>
    );
};
