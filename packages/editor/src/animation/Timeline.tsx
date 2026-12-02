import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
    LuArrowLeftRight, LuChevronFirst, LuChevronLast, LuClipboardPaste, LuCopy, LuDiamond, LuFilm, LuFlag, LuPause, LuPlay,
    LuPlus, LuRedo2, LuScan, LuStepBack, LuStepForward, LuTrash2, LuUndo2, LuVolume2, LuX, LuZoomIn, LuZoomOut
} from 'react-icons/lu';
import {t} from '@/i18n';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {AssetThumb} from '@/vm/assetThumbs';
import {costumeKey} from '@/vm/tree';
import {typing} from '@/ui/keymap';
import * as objects from '@/engine/objects';
import type {Clip, Frame, Track} from './model';
import {TRACK_ICONS, trackTone} from './Pickers';
import {trackInfo, uniqueName, type Any} from './shared';
import './timeline.css';

/**
 * 片段的时间轴，照剪辑软件的样子做（剪映 / Premiere 那一套手感）：
 *
 *  - 上面一条工具条：撤销重做、创建副本 / 倒序 / 删除、播放控制和时间码、缩放；
 *  - 左边一列轨道头（帧、事件、声音、每条属性轨道），右边是轨道，顶上一条刻度尺；
 *  - 刻度尺上按住拖是拖播放头，轨道空白处点一下也是挪播放头；Ctrl + 滚轮缩放（以指针处为准）；
 *  - 帧是一块块按时长排开的片子：点选、Shift 连选、Ctrl 加选；按住拖换位置（一起拖选中的几块），
 *    拖右边的把手改时长（半拍一档，旁边写着几拍几秒）；
 *  - 事件、声音是轨道上的小块，拖着换到别的帧，双击事件改名，轨道头的「+」在播放头那一帧加一个；
 *  - 属性轨道的菱形是关键帧：拖着改位置，轨道头的菱形钮在播放头处加 / 删关键帧，双击轨道空白处也加一个。
 *
 * 键盘（焦点在时间轴上）：空格播放 / 暂停，← → 上一帧 / 下一帧，Home / End，Ctrl+A 全选帧，
 * Delete 删选中的（关键帧 > 事件 / 声音 > 帧），Ctrl+C / Ctrl+V / Ctrl+D 复制、粘贴、创建副本。
 * 改动都走宿主给的 onFrames / onClip / onTracks（写进作品、进撤销）。
 */

const HEAD_W = 148;
/** 第 0 拍离轨道头留一点，开头那个关键帧、播放头不被轨道头压住。 */
const PAD = 14;
const RULER_H = 26;
const FRAMES_H = 62;
const LANE_H = 32;
const ADD_H = 36;
const ZOOM_MIN = 14;
const ZOOM_MAX = 220;
const ZOOM_KEY = 'gandi3.anim.tlZoom';

export interface KeySel {
    track: number;
    key: number;
}

/** 复制的帧（只在这个页面里有效，跨片段可以粘）。 */
let frameClipboard: Frame[] = [];

const snap = (beat: number): number => Math.max(0, Math.round(beat * 2) / 2);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const loadZoom = (): number => {
    try {
        const v = Number(localStorage.getItem(ZOOM_KEY));
        return v ? clamp(v, ZOOM_MIN, ZOOM_MAX) : 72;
    } catch {
        return 72;
    }
};

/** 00:00.25 这种：分、秒、百分秒。 */
const timecode = (s: number): string => {
    const m = Math.floor(s / 60);
    const rest = s - (m * 60);
    return `${String(m).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
};

const secLabel = (s: number): string => (s === 0 ? '0' : `${Number(s.toFixed(2))}s`);

type Drag =
    | {kind: 'move'; items: number[]; to: number; x: number; y: number}
    | {kind: 'trim'; i: number; d: number; x: number; y: number}
    | {kind: 'mark'; what: 'event' | 'sound'; k: number; at: number};

export const Timeline: React.FC<{
    target: Any;
    clip: Clip;
    frames: Frame[];
    /** 选中的那一帧（右栏「第 n 帧」）。 */
    frame: number;
    /** 播放头在第几拍。 */
    beat: number;
    fallback: string | null;
    playing: boolean;
    setPlaying: (p: boolean) => void;
    selectedKey: KeySel | null;
    onSelect: (i: number) => void;
    onBeat: (beat: number) => void;
    onFrames: (fn: (list: Frame[]) => Frame[], key?: string) => void;
    onClip: (fn: (c: Clip) => Partial<Clip>, key?: string) => void;
    onTracks: (fn: (list: Track[]) => Track[], key?: string) => void;
    /** 帧尾那颗「+」：加一帧（宿主在这颗钮旁边弹挑选浮层）。 */
    onAdd: (button: HTMLElement) => void;
    /** 「属性轨道」那颗「+」。 */
    onAddTrack: (button: HTMLElement) => void;
    onSelectKey: (sel: KeySel | null) => void;
    valueAt: (track: Track, beat: number) => number;
    openMenu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
    readOnly?: boolean;
    /** 没有随时间变的东西（只有一帧、属性轨道也没有两个以上的关键帧）：播放钮不可点。 */
    still?: boolean;
}> = ({
    target, clip, frames, frame, beat, fallback, playing, setPlaying, selectedKey, onSelect, onBeat, onFrames, onClip, onTracks,
    onAdd, onAddTrack, onSelectKey, valueAt, openMenu, readOnly, still
}) => {
    const costumes: Any[] = target?.sprite?.costumes ?? [];
    const sounds: Any[] = target?.sprite?.sounds ?? [];
    const byName = new Map(costumes.map(c => [costumeKey(c), c]));
    const root = useRef<HTMLDivElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const [zoom, setZoomRaw] = useState(loadZoom);
    const [viewW, setViewW] = useState(800);
    const [sel, setSel] = useState<number[]>([]);
    const [mark, setMark] = useState<{what: 'event' | 'sound'; k: number} | null>(null);
    const [drag, setDrag] = useState<Drag | null>(null);
    const [renaming, setRenaming] = useState<number | null>(null);
    const z = zoom;
    const fps = Math.max(1, clip.fps);
    const tracks = clip.tracks ?? [];

    const starts: number[] = [];
    let acc = 0;
    for (const f of frames) {
        starts.push(acc);
        acc += f.d;
    }
    const beats = acc;
    const frameAt = (b: number): number => {
        for (let i = 0; i < frames.length; i++) {
            if (b < starts[i] + frames[i].d) {
                return i;
            }
        }
        return Math.max(0, frames.length - 1);
    };
    const headFrame = frameAt(beat);

    // 选中的帧：宿主那一帧总在里面；换片段、帧数变了就只留宿主那一帧
    const selSet = new Set(sel.filter(i => i < frames.length));
    selSet.add(frame);
    const selected = [...selSet].sort((a, b) => a - b);
    const sig = `${clip.name}|${frames.length}`;
    const lastSig = useRef(sig);
    useEffect(() => {
        if (lastSig.current !== sig) {
            lastSig.current = sig;
            setSel([]);
            setMark(null);
        }
    }, [sig]);

    useLayoutEffect(() => {
        const el = scroller.current;
        if (!el) {
            return undefined;
        }
        const ro = new ResizeObserver(() => setViewW(el.clientWidth));
        ro.observe(el);
        setViewW(el.clientWidth);
        return () => ro.disconnect();
    }, []);

    const setZoom = (next: number, anchorX?: number): void => {
        const el = scroller.current;
        const v = clamp(Math.round(next), ZOOM_MIN, ZOOM_MAX);
        if (el) {
            // 以指针（没给就是播放头）为准：缩放前后它下面还是同一拍
            const ax = anchorX ?? ((PAD + (beat * z)) - el.scrollLeft + HEAD_W);
            const b = (el.scrollLeft + ax - HEAD_W - PAD) / z;
            requestAnimationFrame(() => {
                el.scrollLeft = Math.max(0, (PAD + (b * v)) - ax + HEAD_W);
            });
        }
        setZoomRaw(v);
        try {
            localStorage.setItem(ZOOM_KEY, String(v));
        } catch {
            // 存不下就算了
        }
    };
    const fit = (): void => {
        const el = scroller.current;
        const room = (el?.clientWidth ?? viewW) - HEAD_W - 72;
        setZoom(beats > 0 ? room / beats : 72);
        requestAnimationFrame(() => {
            if (el) {
                el.scrollLeft = 0;
            }
        });
    };

    // 播放中播放头跑出可见范围就翻页跟上
    useEffect(() => {
        const el = scroller.current;
        if (!el || !playing) {
            return;
        }
        const x = PAD + (beat * z);
        const left = el.scrollLeft;
        const right = left + el.clientWidth - HEAD_W;
        if (x < left || x > right - 24) {
            el.scrollLeft = Math.max(0, x - 40);
        }
    }, [beat, playing, z]);

    // Ctrl + 滚轮缩放（React 的 onWheel 是被动的，拦不住浏览器缩放整页）
    useEffect(() => {
        const el = scroller.current;
        if (!el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            if (!e.ctrlKey && !e.metaKey) {
                return;
            }
            e.preventDefault();
            const r = el.getBoundingClientRect();
            setZoomRef.current(zRef.current * Math.exp(-e.deltaY * 0.0025), e.clientX - r.left);
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, []);
    const zRef = useRef(z);
    zRef.current = z;
    const setZoomRef = useRef(setZoom);
    setZoomRef.current = setZoom;

    /** 指针下是第几拍（按轨道那一列算，跟着横向滚动）。 */
    const beatAtX = (clientX: number, exact = false): number => {
        const el = scroller.current;
        if (!el) {
            return 0;
        }
        const r = el.getBoundingClientRect();
        const b = (clientX - r.left - HEAD_W - PAD + el.scrollLeft) / z;
        return clamp(exact ? b : snap(b), 0, beats);
    };

    /* ---------- 改数据 ---------- */

    const selectOnly = (list: number[], primary: number): void => {
        setSel(list);
        onSelect(primary);
    };
    const deleteFrames = (list: number[]): void => {
        if (readOnly || frames.length - list.length < 1) {
            return;
        }
        const drop = new Set(list);
        onFrames(all => all.filter((_, k) => !drop.has(k)));
        const keep = Math.max(0, Math.min(frames.length - list.length - 1, list[0]));
        selectOnly([], keep);
    };
    const insertFrames = (at: number, add: Frame[]): void => {
        if (readOnly || !add.length) {
            return;
        }
        onFrames(all => [...all.slice(0, at), ...add.map(f => ({...f})), ...all.slice(at)]);
        selectOnly(add.map((_, k) => at + k), at);
    };
    const duplicate = (list: number[]): void => insertFrames(list[list.length - 1] + 1, list.map(i => frames[i]).filter(Boolean));
    const reverse = (list: number[]): void => {
        if (readOnly) {
            return;
        }
        const idx = list.length > 1 ? list : frames.map((_, i) => i);
        onFrames(all => {
            const next = [...all];
            const picked = idx.map(i => all[i]).reverse();
            idx.forEach((i, k) => {
                next[i] = picked[k];
            });
            return next;
        });
    };
    const moveFrames = (items: number[], to: number): void => {
        if (readOnly) {
            return;
        }
        const set = new Set(items);
        const before = items.filter(i => i < to).length;
        const at = to - before;
        onFrames(all => {
            const moving = items.map(i => all[i]);
            const rest = all.filter((_, k) => !set.has(k));
            return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
        });
        selectOnly(items.map((_, k) => at + k), at);
    };
    const addEvent = (at: number): void => {
        if (readOnly) {
            return;
        }
        onClip(c => ({events: [...c.events, {at, name: uniqueName(t('事件'), c.events.map(e => e.name))}]}));
        setMark({what: 'event', k: clip.events.length});
    };
    const addSound = (at: number): void => {
        if (readOnly || !sounds.length) {
            return;
        }
        onClip(c => ({sounds: [...c.sounds, {at, sound: sounds[0].name}]}));
        setMark({what: 'sound', k: clip.sounds.length});
    };
    const deleteMark = (m: {what: 'event' | 'sound'; k: number}): void => {
        if (readOnly) {
            return;
        }
        onClip(c => (m.what === 'event' ? {events: c.events.filter((_, k) => k !== m.k)} : {sounds: c.sounds.filter((_, k) => k !== m.k)}));
        setMark(null);
    };
    const keyAtHead = (tr: Track): number => tr.keys.findIndex(k => Math.abs(k[0] - beat) < 0.01);
    const toggleKey = (ti: number): void => {
        const tr = tracks[ti];
        if (readOnly || !tr) {
            return;
        }
        const hit = keyAtHead(tr);
        if (hit >= 0) {
            if (tr.keys.length > 1) {
                onTracks(list => list.map((x, i) => (i === ti ? {...x, keys: x.keys.filter((_, k) => k !== hit)} : x)));
                onSelectKey(null);
            }
            return;
        }
        addKey(ti, snap(beat));
    };
    const addKey = (ti: number, b: number): void => {
        const tr = tracks[ti];
        if (readOnly || !tr) {
            return;
        }
        const keys = [...tr.keys, [b, valueAt(tr, b)] as [number, number]].sort((x, y) => x[0] - y[0]);
        onTracks(list => list.map((x, i) => (i === ti ? {...x, keys} : x)));
        onSelectKey({track: ti, key: keys.findIndex(k => k[0] === b)});
    };
    const deleteKey = (ti: number, ki: number): void => {
        if (readOnly || (tracks[ti]?.keys.length ?? 0) <= 1) {
            return;
        }
        onTracks(list => list.map((x, i) => (i === ti ? {...x, keys: x.keys.filter((_, k) => k !== ki)} : x)));
        onSelectKey(null);
    };
    const deleteTrack = (ti: number): void => {
        if (readOnly) {
            return;
        }
        onTracks(list => list.filter((_, i) => i !== ti));
        onSelectKey(null);
    };

    /* ---------- 键盘 ---------- */

    // 动画页整块不归装配的键表（register.tsx 的 data-rig-keys="off"），键盘在这里自己接
    const cmds: Record<string, () => void | boolean> = {
        delete: () => {
            if (selectedKey) {
                deleteKey(selectedKey.track, selectedKey.key);
            } else if (mark) {
                deleteMark(mark);
            } else {
                deleteFrames(selected);
            }
        },
        copy: () => {
            frameClipboard = selected.map(i => ({...frames[i]}));
        },
        paste: () => insertFrames((selected[selected.length - 1] ?? frames.length - 1) + 1, frameClipboard),
        duplicate: () => duplicate(selected),
        escape: () => {
            if (sel.length === 0 && !mark && !selectedKey) {
                return false;
            }
            setSel([]);
            setMark(null);
            onSelectKey(null);
            return undefined;
        }
    };

    const onKey = (e: React.KeyboardEvent): void => {
        if (typing(e.target as HTMLElement)) {
            return;
        }
        const n = frames.length;
        const go = (i: number): void => {
            e.preventDefault();
            setPlaying(false);
            selectOnly([], clamp(i, 0, Math.max(0, n - 1)));
        };
        const mod = e.ctrlKey || e.metaKey;
        const run = (id: string): void => {
            if (cmds[id]() !== false) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        if (e.key === 'Delete' || e.key === 'Backspace') {
            run('delete');
        } else if (e.key === 'Escape') {
            run('escape');
        } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'c') {
            run('copy');
        } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'v') {
            run('paste');
        } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'd') {
            run('duplicate');
        } else if (e.key === ' ') {
            e.preventDefault();
            if (!still) {
                setPlaying(!playing);
            }
        } else if (e.key === 'ArrowLeft' && !e.shiftKey) {
            go(((frame - 1) + n) % Math.max(1, n));
        } else if (e.key === 'ArrowRight' && !e.shiftKey) {
            go((frame + 1) % Math.max(1, n));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            onBeat(clamp(snap(beat + (e.key === 'ArrowLeft' ? -0.5 : 0.5)), 0, beats));
        } else if (e.key === 'Home') {
            go(0);
        } else if (e.key === 'End') {
            go(n - 1);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            setSel(frames.map((_, i) => i));
        }
    };

    /* ---------- 指针 ---------- */

    /** 按住拖动的通用壳：超过 4 像素才算拖，之前抬手就是点。 */
    const press = (e: React.PointerEvent, onDrag: (ev: PointerEvent) => void, onUp: (moved: boolean, ev: PointerEvent) => void): void => {
        const x0 = e.clientX;
        const y0 = e.clientY;
        let moved = false;
        const move = (ev: PointerEvent): void => {
            if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) {
                return;
            }
            moved = true;
            onDrag(ev);
        };
        const up = (ev: PointerEvent): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            onUp(moved, ev);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    const scrub = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        e.preventDefault();
        onSelectKey(null);
        setMark(null);
        onBeat(beatAtX(e.clientX));
        const move = (ev: PointerEvent): void => onBeat(beatAtX(ev.clientX));
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const onFrameDown = (e: React.PointerEvent, i: number): void => {
        if (e.button !== 0) {
            return;
        }
        e.stopPropagation();
        onSelectKey(null);
        setMark(null);
        const items = selSet.has(i) && selSet.size > 1 ? selected : [i];
        press(e, ev => {
            if (readOnly) {
                return;
            }
            // 插到哪条缝：离指针最近的帧边界
            const b = beatAtX(ev.clientX, true);
            let to = frames.length;
            for (let k = 0; k < frames.length; k++) {
                if (b < starts[k] + (frames[k].d / 2)) {
                    to = k;
                    break;
                }
            }
            setDrag({kind: 'move', items, to, x: ev.clientX, y: ev.clientY});
        }, (moved, ev) => {
            setDrag(null);
            if (moved) {
                const b = beatAtX(ev.clientX, true);
                let to = frames.length;
                for (let k = 0; k < frames.length; k++) {
                    if (b < starts[k] + (frames[k].d / 2)) {
                        to = k;
                        break;
                    }
                }
                const first = items[0];
                const last = items[items.length - 1];
                const contiguous = last - first === items.length - 1;
                if (!readOnly && !(contiguous && to >= first && to <= last + 1)) {
                    moveFrames(items, to);
                }
                return;
            }
            setPlaying(false);
            if (ev.shiftKey) {
                const a = Math.min(frame, i);
                const z2 = Math.max(frame, i);
                setSel(Array.from({length: z2 - a + 1}, (_, k) => a + k));
                onSelect(i);
            } else if (ev.ctrlKey || ev.metaKey) {
                const next = selSet.has(i) ? selected.filter(x => x !== i) : [...selected, i];
                setSel(next);
                onSelect(selSet.has(i) && next.length ? next[next.length - 1] : i);
            } else {
                selectOnly([], i);
            }
        });
    };

    const onTrimDown = (e: React.PointerEvent, i: number): void => {
        if (readOnly || e.button !== 0) {
            return;
        }
        e.stopPropagation();
        e.preventDefault();
        const x0 = e.clientX;
        const base = frames[i].d;
        let d = base;
        setDrag({kind: 'trim', i, d, x: e.clientX, y: e.clientY});
        onSelect(i);
        const move = (ev: PointerEvent): void => {
            d = clamp(Math.round(((base * z) + (ev.clientX - x0)) / (z / 2)) / 2, 0.5, 64);
            setDrag({kind: 'trim', i, d, x: ev.clientX, y: ev.clientY});
            if (d !== frames[i].d) {
                onFrames(list => list.map((f, k) => (k === i ? {...f, d} : f)), `anim:dur:${clip.name}:${i}`);
            }
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            setDrag(null);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const onMarkDown = (e: React.PointerEvent, what: 'event' | 'sound', k: number): void => {
        if (e.button !== 0) {
            return;
        }
        e.stopPropagation();
        onSelectKey(null);
        setMark({what, k});
        press(e, ev => {
            if (!readOnly) {
                setDrag({kind: 'mark', what, k, at: frameAt(beatAtX(ev.clientX, true))});
            }
        }, (moved, ev) => {
            setDrag(null);
            if (!moved || readOnly) {
                return;
            }
            const at = frameAt(beatAtX(ev.clientX, true));
            onClip(c => (what === 'event'
                ? {events: c.events.map((x, j) => (j === k ? {...x, at} : x))}
                : {sounds: c.sounds.map((x, j) => (j === k ? {...x, at} : x))}));
        });
    };

    const onKeyDown = (e: React.PointerEvent, ti: number, ki: number): void => {
        if (e.button !== 0) {
            return;
        }
        e.stopPropagation();
        setMark(null);
        onSelectKey({track: ti, key: ki});
        const base = tracks[ti].keys[ki][0];
        let now = base;
        press(e, ev => {
            if (readOnly) {
                return;
            }
            let b = clamp(snap(beatAtX(ev.clientX, true)), 0, beats);
            // 靠近播放头就吸上去
            if (Math.abs((beatAtX(ev.clientX, true) - beat) * z) < 6) {
                b = beat;
            }
            const tr = tracks[ti];
            if (b === now || tr.keys.some((x, j) => j !== ki && Math.abs(x[0] - b) < 0.01)) {
                return;
            }
            now = b;
            const moved: [number, number] = [b, tr.keys[ki][1]];
            const keys = tr.keys.map((x, j) => (j === ki ? moved : x)).sort((x, y) => x[0] - y[0]);
            onTracks(list => list.map((x, i) => (i === ti ? {...x, keys} : x)), `anim:key:${clip.name}:${ti}`);
            onSelectKey({track: ti, key: keys.indexOf(moved)});
        }, () => undefined);
    };

    /* ---------- 画 ---------- */

    const X = (b: number): number => PAD + (b * z);
    const width = Math.max(X(beats) + 220, viewW - HEAD_W);
    // 刻度：字按「整齐的秒数」标（0.1s、0.25s、1s…），小刻度一拍一道（太密就隔几拍）
    const pxPerSec = z * fps;
    const major = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find(s => s * pxPerSec >= 64) ?? 60;
    const minorBeats = [1, 2, 4, 8, 16, 32].find(n => n * z >= 8) ?? 32;
    const ticks: React.ReactNode[] = [];
    for (let b = 0; X(b) <= width; b += minorBeats) {
        ticks.push(<span key={`b${b}`} className={`anim-tl-tick${b > beats ? ' is-out' : ''}`} style={{left: X(b)}} />);
    }
    for (let k = 0; X(k * major * fps) <= width; k++) {
        const sec = k * major;
        ticks.push(
            <span key={`s${k}`} className={`anim-tl-tick is-major${sec * fps > beats ? ' is-out' : ''}`} style={{left: X(sec * fps)}}>
                <em>{secLabel(sec)}</em>
            </span>
        );
    }
    const rows = [RULER_H, FRAMES_H, LANE_H, LANE_H, ...tracks.map(() => LANE_H), ADD_H];
    const laneStyle = {'--tl-z': `${z}px`, '--tl-pad': `${PAD}px`, '--tl-end': `${X(beats)}px`} as React.CSSProperties;
    const moving = drag?.kind === 'move' ? new Set(drag.items) : null;
    const soundBeats = (name: string): number => {
        const s = sounds.find(x => x.name === name);
        return s && s.rate ? (s.sampleCount / s.rate) * fps : 1;
    };
    const markAt = (what: 'event' | 'sound', k: number, at: number): number =>
        (drag?.kind === 'mark' && drag.what === what && drag.k === k ? drag.at : at);
    const canPaste = frameClipboard.length > 0;

    const frameMenu = (e: React.MouseEvent, i: number): void => {
        e.preventDefault();
        const list = selSet.has(i) ? selected : [i];
        if (!selSet.has(i)) {
            selectOnly([], i);
        }
        openMenu({x: e.clientX, y: e.clientY}, [
            {label: t('复制'), hint: 'Ctrl+C', onClick: () => {
                frameClipboard = list.map(k => ({...frames[k]}));
            }},
            {label: t('粘贴'), hint: 'Ctrl+V', disabled: readOnly || !canPaste,
                onClick: () => insertFrames(list[list.length - 1] + 1, frameClipboard)},
            {label: t('创建副本'), hint: 'Ctrl+D', disabled: readOnly, onClick: () => duplicate(list)},
            {label: list.length > 1 ? t('倒序选中的帧') : t('整个片段倒序'), disabled: readOnly, onClick: () => reverse(list)},
            {label: t('时长设为 1 拍'), border: true, disabled: readOnly,
                onClick: () => onFrames(all => all.map((f, k) => (list.includes(k) ? {...f, d: 1} : f)))},
            {label: t('删除'), hint: 'Delete', dangerous: true, border: true, disabled: readOnly || frames.length - list.length < 1,
                onClick: () => deleteFrames(list)}
        ]);
    };

    return (
        <div className="anim-tl" ref={root} tabIndex={-1} onKeyDown={onKey}
            onPointerDownCapture={e => {
                if (!typing(e.target as HTMLElement) && !root.current?.contains(document.activeElement)) {
                    root.current?.focus({preventScroll: true});
                }
            }}>
            <div className="anim-tl-bar">
                <div className="anim-tl-bar-l">
                    <button type="button" className="fx-icon" title={t('撤销  Ctrl+Z')} disabled={readOnly || objects.undoDepth() === 0}
                        onClick={() => objects.undoEngine()}><LuUndo2 size={15} /></button>
                    <button type="button" className="fx-icon" title={t('重做  Ctrl+Shift+Z')} disabled={readOnly || objects.redoDepth() === 0}
                        onClick={() => objects.redoEngine()}><LuRedo2 size={15} /></button>
                    <span className="fx-bar-sep" />
                    <button type="button" className="fx-icon" title={t('创建副本  Ctrl+D')} disabled={readOnly || !frames.length}
                        onClick={() => duplicate(selected)}><LuCopy size={15} /></button>
                    <button type="button" className="fx-icon" title={t('粘贴  Ctrl+V')} disabled={readOnly || !canPaste}
                        onClick={() => insertFrames((selected[selected.length - 1] ?? frames.length - 1) + 1, frameClipboard)}><LuClipboardPaste size={15} /></button>
                    <button type="button" className="fx-icon" title={selected.length > 1 ? t('倒序选中的帧') : t('整个片段倒序')}
                        disabled={readOnly || frames.length < 2} onClick={() => reverse(selected)}><LuArrowLeftRight size={15} /></button>
                    <button type="button" className="fx-icon" title={t('删除  Delete')} disabled={readOnly || frames.length - selected.length < 1}
                        onClick={() => deleteFrames(selected)}><LuTrash2 size={15} /></button>
                    {fallback !== null ? <span className="anim-tl-warn">{t('这一外观没有这个片段，借用「{v}」的帧', {v: fallback})}</span> : null}
                </div>
                <div className="anim-tl-bar-c">
                    <button type="button" className="fx-icon" title={t('第一帧  Home')} onClick={() => {
                        setPlaying(false);
                        selectOnly([], 0);
                    }}><LuChevronFirst size={16} /></button>
                    <button type="button" className="fx-icon" title={t('上一帧  ←')} onClick={() => {
                        setPlaying(false);
                        selectOnly([], ((headFrame - 1) + frames.length) % Math.max(1, frames.length));
                    }}><LuStepBack size={15} /></button>
                    <button type="button" className="anim-tl-play" disabled={still}
                        title={still ? t('只有一帧，没有可播放的变化') : playing ? t('暂停  空格') : t('播放  空格')} onClick={() => setPlaying(!playing)}>
                        {playing ? <LuPause size={16} /> : <LuPlay size={16} />}
                    </button>
                    <button type="button" className="fx-icon" title={t('下一帧  →')} onClick={() => {
                        setPlaying(false);
                        selectOnly([], (headFrame + 1) % Math.max(1, frames.length));
                    }}><LuStepForward size={15} /></button>
                    <button type="button" className="fx-icon" title={t('最后一帧  End')} onClick={() => {
                        setPlaying(false);
                        selectOnly([], frames.length - 1);
                    }}><LuChevronLast size={16} /></button>
                    <span className="anim-tl-time"><b>{timecode(beat / fps)}</b> / {timecode(beats / fps)}</span>
                    <span className="anim-tl-frameno">{t('第 {n} / {m} 帧', {n: headFrame + 1, m: frames.length})}</span>
                </div>
                <div className="anim-tl-bar-r">
                    <button type="button" className="fx-icon" title={t('缩小')} onClick={() => setZoom(z / 1.3)}><LuZoomOut size={15} /></button>
                    <input className="anim-tl-zoom" type="range" min={Math.log(ZOOM_MIN)} max={Math.log(ZOOM_MAX)} step={0.01} value={Math.log(z)}
                        aria-label={t('缩放')} onChange={e => setZoom(Math.exp(Number(e.target.value)))} />
                    <button type="button" className="fx-icon" title={t('放大')} onClick={() => setZoom(z * 1.3)}><LuZoomIn size={15} /></button>
                    <button type="button" className="fx-icon" title={t('适应宽度')} onClick={fit}><LuScan size={15} /></button>
                </div>
            </div>
            <div className="anim-tl-body" ref={scroller}>
                <div className={`anim-tl-grid${drag ? ` is-drag-${drag.kind}` : ''}`}
                    style={{gridTemplateColumns: `${HEAD_W}px ${width}px`, gridTemplateRows: `${rows.map(h => `${h}px`).join(' ')} minmax(0, 1fr)`}}>
                    {/* 刻度尺 */}
                    <div className="anim-tl-corner" style={{gridRow: 1}}>
                        <span>{t('{n} 帧', {n: frames.length})} · {fps} fps</span>
                    </div>
                    <div className="anim-tl-ruler" style={{gridRow: 1, ...laneStyle}} onPointerDown={scrub}>
                        <span className="anim-tl-ruler-span" style={{left: PAD, width: beats * z}} />
                        {ticks}
                        <span className="anim-tl-head-cap" style={{left: X(beat)}} />
                    </div>

                    {/* 帧 */}
                    <div className="anim-tl-th is-frames" style={{gridRow: 2}}>
                        <span className="anim-tl-th-icon"><LuFilm size={14} /></span>
                        <span className="anim-tl-th-name">{t('帧')}</span>
                        <span className="anim-tl-th-val">{selected.length > 1 ? t('选中 {n}', {n: selected.length}) : null}</span>
                    </div>
                    <div className="anim-tl-lane is-frames" style={{gridRow: 2, ...laneStyle}} onPointerDown={e => {
                        if (e.target === e.currentTarget) {
                            scrub(e);
                        }
                    }}>
                        {frames.map((f, i) => {
                            const c = byName.get(f.costume);
                            const w = f.d * z;
                            const reps = Math.max(1, Math.min(8, Math.floor((w - 4) / 50)));
                            const on = selSet.has(i);
                            return (
                                <div key={`${f.costume}-${i}`}
                                    className={`anim-tl-clip${on ? ' is-sel' : ''}${i === frame ? ' is-primary' : ''}${moving?.has(i) ? ' is-lifted' : ''}${w < 34 ? ' is-thin' : ''}`}
                                    style={{left: X(starts[i]), width: w}}
                                    title={`${f.costume}\n${t('{d} 拍 · {s} 秒', {d: f.d, s: (f.d / fps).toFixed(2)})}`}
                                    onPointerDown={e => onFrameDown(e, i)}
                                    onContextMenu={e => frameMenu(e, i)}>
                                    <span className="anim-tl-strip">
                                        {Array.from({length: reps}, (_, k) => (
                                            <span key={k} className={`anim-tl-strip-cell${k ? ' is-rep' : ''}`}>
                                                {c ? <AssetThumb asset={c.asset} size={192} /> : null}
                                            </span>
                                        ))}
                                    </span>
                                    <span className="anim-tl-clip-no">{i + 1}</span>
                                    {f.d !== 1 && w >= 40 ? <span className="anim-tl-clip-d">{f.d}</span> : null}
                                    {readOnly ? null : <span className="anim-tl-trim" title={t('拖动改时长')} onPointerDown={e => onTrimDown(e, i)} />}
                                </div>
                            );
                        })}
                        {drag?.kind === 'move' ? (
                            <span className="anim-tl-insert" style={{left: X(starts[drag.to] ?? beats) - 1}} />
                        ) : null}
                        <button type="button" className="anim-tl-plus" style={{left: X(beats) + 8}} disabled={readOnly}
                            title={t('加一帧')} onPointerDown={e => e.stopPropagation()} onClick={e => onAdd(e.currentTarget)}><LuPlus size={16} /></button>
                    </div>

                    {/* 事件 */}
                    <div className="anim-tl-th is-event" style={{gridRow: 3}}>
                        <span className="anim-tl-th-icon"><LuFlag size={13} /></span>
                        <span className="anim-tl-th-name">{t('事件')}</span>
                        <button type="button" className="anim-tl-th-btn" title={t('在播放头那一帧加事件')} disabled={readOnly}
                            onClick={() => addEvent(headFrame)}><LuPlus size={13} /></button>
                    </div>
                    <div className="anim-tl-lane is-event" style={{gridRow: 3, ...laneStyle}}
                        onPointerDown={e => {
                            if (e.target === e.currentTarget) {
                                scrub(e);
                            }
                        }}
                        onDoubleClick={e => {
                            if (e.target === e.currentTarget) {
                                addEvent(frameAt(beatAtX(e.clientX, true)));
                            }
                        }}>
                        {clip.events.map((ev, k) => {
                            const at = markAt('event', k, ev.at);
                            const order = clip.events.filter((x, j) => j < k && markAt('event', j, x.at) === at).length;
                            const on = mark?.what === 'event' && mark.k === k;
                            return (
                                <span key={k} className={`anim-tl-mark is-event${on ? ' is-sel' : ''}`}
                                    style={{left: X(starts[at] ?? 0) + 2, top: 4 + (order * 3), zIndex: 1 + order}}
                                    onPointerDown={e => onMarkDown(e, 'event', k)}
                                    onDoubleClick={() => !readOnly && setRenaming(k)}
                                    onContextMenu={e => {
                                        e.preventDefault();
                                        setMark({what: 'event', k});
                                        openMenu({x: e.clientX, y: e.clientY}, [
                                            {label: t('重命名'), disabled: readOnly, onClick: () => setRenaming(k)},
                                            {label: t('删除'), dangerous: true, border: true, disabled: readOnly, onClick: () => deleteMark({what: 'event', k})}
                                        ]);
                                    }}>
                                    <LuFlag size={11} />
                                    {renaming === k ? (
                                        <input className="anim-tl-mark-input" autoFocus defaultValue={ev.name}
                                            onPointerDown={e => e.stopPropagation()}
                                            onFocus={e => e.currentTarget.select()}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter') {
                                                    e.currentTarget.blur();
                                                } else if (e.key === 'Escape') {
                                                    setRenaming(null);
                                                }
                                            }}
                                            onBlur={e => {
                                                const name = e.currentTarget.value.trim();
                                                setRenaming(null);
                                                if (name && name !== ev.name) {
                                                    onClip(c => ({events: c.events.map((x, j) => (j === k ? {...x, name} : x))}));
                                                }
                                            }} />
                                    ) : <span>{ev.name}</span>}
                                </span>
                            );
                        })}
                    </div>

                    {/* 声音 */}
                    <div className="anim-tl-th is-sound" style={{gridRow: 4}}>
                        <span className="anim-tl-th-icon"><LuVolume2 size={13} /></span>
                        <span className="anim-tl-th-name">{t('声音')}</span>
                        <button type="button" className="anim-tl-th-btn" title={sounds.length ? t('在播放头那一帧播声音') : t('这个角色没有声音')}
                            disabled={readOnly || !sounds.length} onClick={() => addSound(headFrame)}><LuPlus size={13} /></button>
                    </div>
                    <div className="anim-tl-lane is-sound" style={{gridRow: 4, ...laneStyle}}
                        onPointerDown={e => {
                            if (e.target === e.currentTarget) {
                                scrub(e);
                            }
                        }}
                        onDoubleClick={e => {
                            if (e.target === e.currentTarget) {
                                addSound(frameAt(beatAtX(e.clientX, true)));
                            }
                        }}>
                        {clip.sounds.map((s, k) => {
                            const at = markAt('sound', k, s.at);
                            const on = mark?.what === 'sound' && mark.k === k;
                            const pick = (e: React.MouseEvent): void => {
                                e.preventDefault();
                                setMark({what: 'sound', k});
                                openMenu({x: e.clientX, y: e.clientY}, [
                                    ...sounds.map(x => ({label: x.name, disabled: readOnly || x.name === s.sound,
                                        onClick: () => onClip(c => ({sounds: c.sounds.map((y, j) => (j === k ? {...y, sound: x.name} : y))}))})),
                                    {label: t('删除'), dangerous: true, border: true, disabled: readOnly, onClick: () => deleteMark({what: 'sound', k})}
                                ]);
                            };
                            return (
                                <span key={k} className={`anim-tl-mark is-sound${on ? ' is-sel' : ''}`}
                                    style={{left: X(starts[at] ?? 0) + 1, width: Math.max(44, (soundBeats(s.sound) * z) - 2)}}
                                    title={t('双击换一个声音')}
                                    onPointerDown={e => onMarkDown(e, 'sound', k)}
                                    onDoubleClick={pick} onContextMenu={pick}>
                                    <LuVolume2 size={11} /><span>{s.sound}</span>
                                </span>
                            );
                        })}
                    </div>

                    {/* 属性轨道 */}
                    {tracks.map((tr, ti) => {
                        const info = trackInfo(tr.prop);
                        const tone = trackTone(tr.prop);
                        const at = keyAtHead(tr);
                        const v = valueAt(tr, beat);
                        const shown = tr.prop === 'visible' ? (v >= 0.5 ? t('显示') : t('隐藏')) : `${Number(v.toFixed(1))}${info.unit}`;
                        return (
                            <React.Fragment key={`${tr.prop}-${ti}`}>
                                <div className={`anim-tl-th is-prop tone-${tone}`} style={{gridRow: 5 + ti}}
                                    onContextMenu={e => {
                                        e.preventDefault();
                                        openMenu({x: e.clientX, y: e.clientY}, [
                                            {label: at >= 0 ? t('删除播放头处的关键帧') : t('在播放头处加关键帧'), disabled: readOnly || (at >= 0 && tr.keys.length <= 1),
                                                onClick: () => toggleKey(ti)},
                                            {label: t('删除轨道'), dangerous: true, border: true, disabled: readOnly, onClick: () => deleteTrack(ti)}
                                        ]);
                                    }}>
                                    <span className="anim-tl-th-icon">{TRACK_ICONS[tr.prop]}</span>
                                    <span className="anim-tl-th-name">{t(info.label)}</span>
                                    <span className="anim-tl-th-val">{shown}</span>
                                    <button type="button" className={`anim-tl-th-key${at >= 0 ? ' is-on' : ''}`} disabled={readOnly || (at >= 0 && tr.keys.length <= 1)}
                                        title={at >= 0 ? t('删除播放头处的关键帧') : t('在播放头处加关键帧')} onClick={() => toggleKey(ti)}>
                                        <LuDiamond size={12} />
                                    </button>
                                    <button type="button" className="anim-tl-th-del" title={t('删除轨道')} disabled={readOnly} onClick={() => deleteTrack(ti)}>
                                        <LuX size={12} />
                                    </button>
                                </div>
                                <div className={`anim-tl-lane is-prop tone-${tone}`} style={{gridRow: 5 + ti, ...laneStyle}}
                                   
                                    onPointerDown={e => {
                                        if (e.target === e.currentTarget) {
                                            scrub(e);
                                        }
                                    }}
                                    onDoubleClick={e => {
                                        if (e.target !== e.currentTarget) {
                                            return;
                                        }
                                        const b = beatAtX(e.clientX);
                                        if (!tr.keys.some(k => Math.abs(k[0] - b) < 0.01)) {
                                            addKey(ti, b);
                                        }
                                    }}>
                                    {tr.keys.length > 1 ? (
                                        <span className="anim-tl-keyline"
                                            style={{left: X(tr.keys[0][0]), width: (tr.keys[tr.keys.length - 1][0] - tr.keys[0][0]) * z}} />
                                    ) : null}
                                    {tr.keys.map((k, ki) => (
                                        <span key={ki}
                                            className={`anim-tl-key${selectedKey && selectedKey.track === ti && selectedKey.key === ki ? ' is-sel' : ''}${ki === at ? ' is-head' : ''}`}
                                            style={{left: X(k[0])}}
                                            title={`${t('第 {b} 拍', {b: k[0]})} · ${tr.prop === 'visible' ? (k[1] >= 0.5 ? t('显示') : t('隐藏')) : k[1]}`}
                                            onPointerDown={e => onKeyDown(e, ti, ki)}
                                            onContextMenu={e => {
                                                e.preventDefault();
                                                onSelectKey({track: ti, key: ki});
                                                openMenu({x: e.clientX, y: e.clientY}, [
                                                    {label: t('删除关键帧'), dangerous: true, disabled: readOnly || tr.keys.length <= 1, onClick: () => deleteKey(ti, ki)}
                                                ]);
                                            }} />
                                    ))}
                                </div>
                            </React.Fragment>
                        );
                    })}

                    {/* 加属性轨道 */}
                    <div className="anim-tl-th is-add" style={{gridRow: 5 + tracks.length}}>
                        <button type="button" className="anim-tl-addtrack" disabled={readOnly} onClick={e => onAddTrack(e.currentTarget)}>
                            <LuPlus size={13} />{t('属性轨道')}
                        </button>
                    </div>
                    <div className="anim-tl-lane is-rest" style={{gridRow: `${5 + tracks.length} / span 2`, ...laneStyle}} onPointerDown={scrub} />
                    <div className="anim-tl-th is-rest" style={{gridRow: 6 + tracks.length}} />

                    {/* 播放头：一条线从刻度尺下面贯穿到底，盖在轨道上、压在轨道头下面 */}
                    <div className="anim-tl-headlayer" style={{gridRow: '2 / -1'}}>
                        <span className="anim-tl-headline" style={{left: X(beat)}} />
                    </div>
                </div>
            </div>
            {/* 跟着指针的提示和拖动的影子挂到 body 上：编辑器里有带 transform 的祖先，fixed 定位会以它为准、偏出去 */}
            {drag?.kind === 'trim' ? createPortal(
                <span className="anim-tl-tip" style={{left: drag.x + 12, top: drag.y - 30}}>
                    {t('{d} 拍 · {s} 秒', {d: drag.d, s: (drag.d / fps).toFixed(2)})}
                </span>, document.body
            ) : null}
            {drag?.kind === 'move' ? createPortal(
                <span className="anim-tl-ghost" style={{left: drag.x + 10, top: drag.y + 10}}>
                    {drag.items.slice(0, 3).map(i => {
                        const c = byName.get(frames[i]?.costume);
                        return <span key={i} className="anim-tl-ghost-cell">{c ? <AssetThumb asset={c.asset} size={64} /> : null}</span>;
                    })}
                    {drag.items.length > 1 ? <em>{drag.items.length}</em> : null}
                </span>, document.body
            ) : null}
        </div>
    );
};
