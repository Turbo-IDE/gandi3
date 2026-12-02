import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {createPortal} from 'react-dom';
import {engine} from '@/vm/engine';
import {canEdit as canEditCollab} from '@/collab/session';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import '@/ui/name-dialog.css';
import './track-editor.css';

/**
 * TrackMaster（官方扩展 StrokeMoveExtensions）的「绘制轨迹」「编辑轨迹」。
 *
 * 扩展自己不画界面：按钮只发 `GANDI_EVENT_OPEN_DRAWPATH`（附现有轨迹清单）/
 * `GANDI_EVENT_OPEN_EDIT_DRAWPATH`（附 `{name, id, value}` 清单），等宿主弹编辑器。
 * 编辑器画完存成一个**舞台变量**，名字以 `GJ_` 开头，值是 JSON：
 *
 *     [[秒数, [{x, y, mark?}, …]], …]      // 一项一段，坐标是舞台坐标（中心为原点、y 向上）
 *
 * 这个格式是扩展定的（见它的 animationPath / glide），不能改：积木按变量 id 找到这个
 * 变量、JSON.parse 出来照着走。一段里每个点平分这段的秒数，所以点要按等距重采样，
 * 否则画得慢的地方角色走得慢。`mark` 写在点上，角色开始朝这个点走时触发「移动到标记
 * [mark] 位置时」，第 0 个点上的标记永远不会触发 —— 编辑器只让人给每段的终点起标记。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Point {
    x: number;
    y: number;
    mark?: string;
}

interface Segment {
    seconds: number;
    points: Point[];
}

interface Track {
    id: string;
    name: string;
    value: string;
}

const PREFIX = 'GJ_';
/** 重采样间距（舞台单位）。 */
const STEP = 6;
/** 新画的一段默认按这个速度给秒数（舞台单位 / 秒）。 */
const SPEED = 160;

const parseTrack = (value: unknown): Segment[] => {
    try {
        const data = JSON.parse(String(value));
        if (!Array.isArray(data)) {
            return [];
        }
        return data
            .filter((s: Any) => Array.isArray(s) && Array.isArray(s[1]))
            .map((s: Any) => ({
                seconds: Number(s[0]) > 0 ? Number(s[0]) : 1,
                points: s[1]
                    .filter((p: Any) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
                    .map((p: Any) => ({x: Number(p.x), y: Number(p.y), ...(p.mark ? {mark: String(p.mark)} : {})}))
            }))
            .filter((s: Segment) => s.points.length > 0);
    } catch {
        return [];
    }
};

const lengthOf = (pts: Point[]): number => {
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
        len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return len;
};

/** 按弧长等距重采样：每个点平分这段的时间，点距相等角色才是匀速。 */
const resample = (raw: Point[]): Point[] => {
    if (raw.length < 2) {
        return raw;
    }
    const out: Point[] = [{x: raw[0].x, y: raw[0].y}];
    let carry = 0;
    for (let i = 1; i < raw.length; i++) {
        const a = raw[i - 1];
        const b = raw[i];
        const seg = Math.hypot(b.x - a.x, b.y - a.y);
        let d = STEP - carry;
        while (d <= seg) {
            const k = d / seg;
            out.push({x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k});
            d += STEP;
        }
        carry = seg - (d - STEP);
    }
    const last = raw[raw.length - 1];
    const tail = out[out.length - 1];
    if (Math.hypot(last.x - tail.x, last.y - tail.y) > STEP / 3) {
        out.push({x: last.x, y: last.y});
    }
    return out.map(p => ({x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10}));
};

const endMark = (s: Segment): string => s.points[s.points.length - 1]?.mark ?? '';

const newId = (): string => {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let out = '';
    for (let i = 0; i < 20; i++) {
        out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
};

const stageOf = (): Any => (engine.vm.runtime as Any).getTargetForStage?.();

/** 现有的全部轨迹（舞台上名字以 GJ_ 开头的普通变量）。 */
const listTracks = (): Track[] => {
    const vars = stageOf()?.variables ?? {};
    return Object.values(vars)
        .filter((v: Any) => v && v.type === '' && String(v.name).startsWith(PREFIX))
        .map((v: Any) => ({id: v.id, name: v.name, value: String(v.value)}));
};

/** 新名字能不能用：舞台和任何角色上都不能已有同名的变量（Scratch 的规矩）。 */
const nameTaken = (name: string): boolean => {
    const runtime = engine.vm.runtime as Any;
    const names: string[] = runtime.getAllVarNamesOfType?.('') ?? [];
    return names.includes(name);
};

const save = (track: {id: string | null; name: string}, segments: Segment[]): boolean => {
    const stage = stageOf();
    if (!stage) {
        return false;
    }
    const value = JSON.stringify(segments.map(s => [s.seconds, s.points]));
    let id = track.id;
    if (!id) {
        id = newId();
        stage.createVariable(id, track.name, '', false);
    }
    const variable = stage.variables[id];
    if (!variable) {
        return false;
    }
    variable.value = value;
    // 名单变了（积木栏的变量分类、TrackMaster 的下拉）和「作品有改动」都靠这一下。
    engine.vm.emitTargetsUpdate(true);
    return true;
};

const COLOURS = ['#2d8cff', '#ff8c1a', '#2bbf6a', '#d65cd6', '#e6b800', '#ff5c5c'];

const TrackEditor: React.FC<{
    mode: 'draw' | 'edit';
    onClose: () => void;
}> = ({mode, onClose}) => {
    const tracks = useMemo(listTracks, []);
    const editing = mode === 'edit' && tracks.length > 0;
    const [trackId, setTrackId] = useState<string | null>(editing ? tracks[0].id : null);
    const [name, setName] = useState('');
    const [segments, setSegments] = useState<Segment[]>(() =>
        (editing ? parseTrack(tracks[0].value) : []));
    const [hover, setHover] = useState(-1);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drawing = useRef<Point[] | null>(null);
    const [, repaint] = useState(0);
    const width = engine.stageWidth;
    const height = engine.stageHeight;
    /** 画布按 2 倍分辨率画，线才不糊。 */
    const scale = Math.min(2, 1280 / width);
    const background = useMemo(() => engine.captureStage(Math.round(width * scale), Math.round(height * scale), 'png'), [width, height, scale]);
    const readOnly = !canEditCollab('edit.blocks');

    const pick = (id: string): void => {
        const track = tracks.find(tr => tr.id === id);
        setTrackId(id);
        setSegments(track ? parseTrack(track.value) : []);
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
            }
        };
        // 捕获阶段：先于 DockRoot 的「Esc 退出最大化」和工作区的全局键。
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose]);

    // 画：舞台坐标 → 画布坐标是 (x + w/2, h/2 - y) 再乘 scale。
    useEffect(() => {
        const el = canvas.current;
        const ctx = el?.getContext('2d');
        if (!el || !ctx) {
            return;
        }
        const toX = (x: number): number => (x + width / 2) * scale;
        const toY = (y: number): number => (height / 2 - y) * scale;
        ctx.clearRect(0, 0, el.width, el.height);
        const line = (pts: Point[], colour: string, bold: boolean): void => {
            if (pts.length === 0) {
                return;
            }
            ctx.strokeStyle = colour;
            ctx.lineWidth = (bold ? 4 : 2.5) * scale;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(toX(pts[0].x), toY(pts[0].y));
            for (const p of pts.slice(1)) {
                ctx.lineTo(toX(p.x), toY(p.y));
            }
            ctx.stroke();
        };
        const dot = (p: Point, colour: string, r: number): void => {
            ctx.fillStyle = colour;
            ctx.beginPath();
            ctx.arc(toX(p.x), toY(p.y), r * scale, 0, Math.PI * 2);
            ctx.fill();
        };
        segments.forEach((s, i) => {
            const colour = COLOURS[i % COLOURS.length];
            line(s.points, colour, i === hover);
            dot(s.points[0], colour, 4);
            // 舞台背景多半是白的，编号和标记用这一段自己的颜色才看得见。
            ctx.fillStyle = colour;
            ctx.font = `600 ${11 * scale}px sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(i + 1), toX(s.points[0].x), toY(s.points[0].y) - 12 * scale);
            const end = s.points[s.points.length - 1];
            if (end.mark) {
                dot(end, colour, 3);
                ctx.fillText(end.mark, toX(end.x), toY(end.y) - 12 * scale);
            }
        });
        if (drawing.current) {
            line(drawing.current, COLOURS[segments.length % COLOURS.length], true);
        }
    });

    const toStage = (e: React.PointerEvent): Point => {
        const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width * width - width / 2;
        const y = height / 2 - (e.clientY - r.top) / r.height * height;
        return {x, y};
    };

    const onDown = (e: React.PointerEvent): void => {
        if (readOnly || e.button !== 0) {
            return;
        }
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drawing.current = [toStage(e)];
        repaint(n => n + 1);
    };
    const onMove = (e: React.PointerEvent): void => {
        if (!drawing.current) {
            return;
        }
        drawing.current.push(toStage(e));
        repaint(n => n + 1);
    };
    const onUp = (): void => {
        const raw = drawing.current;
        drawing.current = null;
        if (!raw) {
            return;
        }
        const points = resample(raw);
        if (points.length < 2) {
            repaint(n => n + 1);
            return;
        }
        const seconds = Math.max(0.1, Math.round(lengthOf(points) / SPEED * 10) / 10);
        setSegments(all => [...all, {seconds, points}]);
    };

    const update = (index: number, patch: {seconds?: number; mark?: string}): void => {
        setSegments(all => all.map((s, i) => {
            if (i !== index) {
                return s;
            }
            const next = {...s, points: s.points.slice()};
            if (patch.seconds !== undefined) {
                next.seconds = patch.seconds;
            }
            if (patch.mark !== undefined) {
                const last = {...next.points[next.points.length - 1]};
                if (patch.mark) {
                    last.mark = patch.mark;
                } else {
                    delete last.mark;
                }
                next.points[next.points.length - 1] = last;
            }
            return next;
        }));
    };

    const fullName = trackId ? (tracks.find(tr => tr.id === trackId)?.name ?? '') : PREFIX + name.trim();
    const taken = !trackId && name.trim() !== '' && nameTaken(fullName);
    const canSave = !readOnly && segments.length > 0 && (trackId !== null || (name.trim() !== '' && !taken));

    const onSave = (): void => {
        if (!canSave) {
            return;
        }
        if (save({id: trackId, name: fullName}, segments)) {
            toast.success(t('已保存轨迹 {name}', {name: fullName}));
            onClose();
        }
    };

    return createPortal(
        <div className="name-dialog-backdrop" role="presentation">
            <div
                className="name-dialog track-editor"
                role="dialog"
                aria-modal="true"
                aria-label={editing ? t('编辑轨迹') : t('绘制轨迹')}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="name-dialog-head">{editing ? t('编辑轨迹') : t('绘制轨迹')}</div>
                <div className="track-editor-body">
                    <div className="track-editor-stage" style={{aspectRatio: `${width} / ${height}`}}>
                        {background ? <img src={background} alt="" draggable={false} /> : null}
                        <canvas
                            ref={canvas}
                            width={Math.round(width * scale)}
                            height={Math.round(height * scale)}
                            onPointerDown={onDown}
                            onPointerMove={onMove}
                            onPointerUp={onUp}
                            onPointerCancel={onUp}
                        />
                        {segments.length === 0 && !drawing.current ? (
                            <div className="track-editor-hint">{t('按住并拖动以绘制轨迹')}</div>
                        ) : null}
                    </div>
                    <div className="track-editor-side">
                        {editing ? (
                            <select value={trackId ?? ''} onChange={e => pick(e.target.value)}>
                                {tracks.map(tr => <option key={tr.id} value={tr.id}>{tr.name}</option>)}
                            </select>
                        ) : (
                            <label className="track-editor-name">
                                <span>{PREFIX}</span>
                                <input
                                    autoFocus
                                    value={name}
                                    placeholder={t('轨迹名')}
                                    onChange={e => setName(e.target.value)}
                                />
                            </label>
                        )}
                        {taken ? <div className="track-editor-warn">{t('已有同名变量')}</div> : null}
                        <ol className="track-editor-list">
                            {segments.map((s, i) => (
                                <li
                                    key={i}
                                    onMouseEnter={() => setHover(i)}
                                    onMouseLeave={() => setHover(-1)}
                                >
                                    <span className="track-editor-swatch" style={{background: COLOURS[i % COLOURS.length]}}>{i + 1}</span>
                                    <input
                                        type="number"
                                        min={0.1}
                                        step={0.1}
                                        value={s.seconds}
                                        title={t('秒')}
                                        disabled={readOnly}
                                        onChange={e => {
                                            const v = Number(e.target.value);
                                            if (v > 0) {
                                                update(i, {seconds: v});
                                            }
                                        }}
                                    />
                                    <span className="track-editor-unit">{t('秒')}</span>
                                    <input
                                        className="track-editor-mark"
                                        value={endMark(s)}
                                        placeholder={t('终点标记')}
                                        disabled={readOnly}
                                        onChange={e => update(i, {mark: e.target.value})}
                                    />
                                    <button
                                        type="button"
                                        className="track-editor-remove"
                                        title={t('删除这一段')}
                                        disabled={readOnly}
                                        onClick={() => setSegments(all => all.filter((_, k) => k !== i))}
                                    >×</button>
                                </li>
                            ))}
                        </ol>
                    </div>
                </div>
                <div className="name-dialog-foot">
                    <button
                        type="button"
                        className="is-ghost track-editor-clear"
                        disabled={readOnly || segments.length === 0}
                        onClick={() => setSegments([])}
                    >{t('清空')}</button>
                    <button type="button" className="is-ghost" onClick={onClose}>{t('取消')}</button>
                    <button type="button" className="is-primary" disabled={!canSave} onClick={onSave}>{t('保存')}</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

let current: {root: Root; host: HTMLElement} | null = null;

/**
 * 弹轨迹编辑器。同一时刻只开一个：扩展把按钮包了节流，但连点两颗按钮还是会来两次。
 *
 * 清单参数（扩展发事件时附的）不用：编辑器自己从舞台变量现读，扩展那份是它上次
 * 生成下拉时的缓存，可能已经过期。
 *
 * @param mode draw 新画一条；edit 改已有的（一条都没有时退回新画）
 * @param _list 扩展附的轨迹清单，见上
 */
export const openTrackEditor = (mode: 'draw' | 'edit', _list?: unknown): void => {
    if (current) {
        return;
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    current = {root, host};
    const close = (): void => {
        // 先让这次点击的事件跑完再拆树，React 会抱怨在渲染中卸载。
        setTimeout(() => {
            root.unmount();
            host.remove();
            current = null;
        }, 0);
    };
    root.render(<TrackEditor mode={mode} onClose={close} />);
};
