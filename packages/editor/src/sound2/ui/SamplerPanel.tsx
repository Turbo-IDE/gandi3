/*
 * 采样器面板 —— "用自己的声音当乐器"（设计文档 §9）。
 *
 * 这一格比合成器更重要：合成器的音色网上都有，而"录一声『啊』，三十秒后用它
 * 弹《生日快乐》"是别处给不了的东西。所以这个面板的主入口**不是**一张参数表，
 * 是一个三步就能出声的向导（§9.2）：
 *
 *     按住录一声 → 三个"自动"各报一句 → 键盘上直接弹
 *
 * 三个"自动"（基频检测、去静音、找循环点）全部由 model/dsp 那边算，这里只负责
 * 把结果讲成人话。**一条产品规矩**：算不出来不是失败。测不出音高就说"这个声音
 * 没有明确音高，会当成打击乐用"，找不到循环点就说"这个声音会自然衰减" ——
 * 报错会让人觉得自己录砸了，其实鼓和钢琴本来就是这样。
 *
 * 细调面板（§9.3）和自制鼓组（§9.4）折在后面，第一次进来看不到。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {ctx} from '../audio/context';
import {autoLayout} from '../audio/sampler';
import {detectPitch} from '../model/dsp/pitchDetect';
import {findLoop, trimSilence} from '../model/dsp/loopFinder';
import {DEFAULT_ADSR, DEFAULT_SAMPLER} from '../model/presets';
import {noteName} from '../model/scale';
import type {
    Frame, Instrument, Midi, Palette, PeakCache, SamplerPatch, TimeViewport, Zone
} from '../model/types';
import {addSound, bufferBySoundId, soundIdOf} from '../io/vmBridge';
import {buildPeaks} from '../render/peaks';
import {fade, fitCanvas, trackColour, usePalette} from '../render/palette';
import {drawWaveformOn, xAtFrame, frameAtX} from '../render/waveform';
import {Btn, Group, Hint, Sec, Select} from './bits';
import {Icon} from './icons';
import {AdsrMod, Ctl, FilterMod, KnobCtl, MiniKeys, Mod, cents, pct, secs} from './SynthPanel';
import './css/instrument.css';
import {t as i18nT} from '@/i18n';

/* 音区图画到哪：C1~C7 是采样器铺得到的实用范围，再宽两头就全是没人弹的空白。 */
const MAP_LO = 24;
const MAP_HI = 96;

/* 鼓组：16 格从 C2 起，和鼓机视图（设计文档 §7.4）对齐。 */
const DRUM_LO = 36;
const DRUM_PADS = 16;

/* 拖边界的抓取半径，CSS 像素。 */
const GRAB = 7;

const clamp = (v: number, lo: number, hi: number): number =>
    (v < lo ? lo : (v > hi ? hi : v));

const newId = (): string =>
    `z${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/* ======================================================================
 * 一次采样的分析结果
 * ==================================================================== */

interface Capture {
    /** 这次采样落成的那个音区，改根音之类的操作直接改它。 */
    zoneId: string;
    name: string;
    /** 基频测出来了吗。null = 没有明确音高，当打击乐用。 */
    hz: number | null;
    /** 去静音掐掉了多少秒，讲给用户听。 */
    trimmed: number;
    /** 找到循环点了吗。 */
    looped: boolean;
}

/* ======================================================================
 * 音区映射图
 * ==================================================================== */

type MapGrab = {zone: string; edge: 'lo' | 'hi' | 'move'; from: Midi};

const pitchToX = (pitch: number, width: number): number =>
    ((pitch - MAP_LO) / (MAP_HI + 1 - MAP_LO)) * width;

const xToPitch = (x: number, width: number): number =>
    MAP_LO + ((x / Math.max(1, width)) * (MAP_HI + 1 - MAP_LO));

/**
 * 把整张音区图画一遍。
 *
 * 一个音区一个色条，颜色按序号从 `palette().track` 里取 —— 卷帘上的轨道也是
 * 这一组色，同一个采样在两处颜色一致，看起来才是一个东西。
 */
const drawMap = (
    canvas: HTMLCanvasElement, zones: Zone[], selected: string | null, p: Palette
): void => {
    const fit = fitCanvas(canvas);
    if (!fit) {
        return;
    }
    const {ctx: c, width, height} = fit;
    c.clearRect(0, 0, width, height);

    const lane = height - 18;

    // 底：白键一格一条淡线，C 上加粗并写音名，眼睛才知道自己在键盘的哪一段。
    c.fillStyle = p.bg;
    c.fillRect(0, 0, width, lane);
    c.font = '10px system-ui, sans-serif';
    c.textBaseline = 'top';
    c.textAlign = 'left';
    for (let pitch = MAP_LO; pitch <= MAP_HI; pitch++) {
        const x = pitchToX(pitch, width);
        const isC = ((pitch % 12) + 12) % 12 === 0;
        c.strokeStyle = isC ? p.gridStrong : p.grid;
        c.beginPath();
        c.moveTo(Math.round(x) + 0.5, 0);
        c.lineTo(Math.round(x) + 0.5, lane);
        c.stroke();
        if (isC) {
            c.fillStyle = p.textDim;
            c.fillText(noteName(pitch), x + 3, lane + 4);
        }
    }

    zones.forEach((zone, i) => {
        const x0 = pitchToX(zone.lo, width);
        const x1 = pitchToX(zone.hi + 1, width);
        const colour = trackColour(p, i);
        const on = zone.id === selected;

        c.fillStyle = fade(colour, on ? 0.5 : 0.26);
        c.fillRect(x0, 2, Math.max(2, x1 - x0), lane - 4);
        c.strokeStyle = on ? p.accent : colour;
        c.lineWidth = on ? 2 : 1;
        c.strokeRect(Math.round(x0) + 0.5, 2.5, Math.max(2, x1 - x0) - 1, lane - 5);

        // 根音画一个小三角：这一条采样"本来是什么音"，拖动音区时要看得见。
        const rx = pitchToX(zone.root + 0.5, width);
        c.fillStyle = colour;
        c.beginPath();
        c.moveTo(rx, lane - 4);
        c.lineTo(rx - 4, lane - 11);
        c.lineTo(rx + 4, lane - 11);
        c.closePath();
        c.fill();

        c.fillStyle = p.text;
        c.textBaseline = 'top';
        c.save();
        c.beginPath();
        c.rect(x0 + 2, 4, Math.max(0, x1 - x0 - 4), lane - 8);
        c.clip();
        c.fillText(zone.name, x0 + 5, 6);
        c.fillStyle = p.textDim;
        c.fillText(i18nT('根 {p}', {p: noteName(zone.root)}), x0 + 5, 19);
        c.restore();
    });
};

/* ======================================================================
 * 面板本体
 * ==================================================================== */

/** 声音列表里的一条，"从声音列表选"用。 */
export interface SoundRef {
    soundId: string;
    name: string;
}

export interface SamplerPanelProps {
    /** 当前采样器音色。受控：改了立刻回吐，面板自己不留第二份。 */
    patch: SamplerPatch;
    onChange: (patch: SamplerPatch) => void;
    /** 采样从哪个角色的声音列表来；录进来的新采样也存回它。 */
    targetId: string;
    /** 角色的声音列表。不给就只剩"录"和"拖文件"两条路。 */
    sounds?: SoundRef[];
    /** 标题上显示的音色名。 */
    name?: string;
    /** 给了才显示 [存为…]。 */
    onSaveAs?: (name: string) => void;
    /** 「就这样，完成」按下去。 */
    onDone?: () => void;
    className?: string;
}

type View = 'new' | 'tune' | 'drums';

/**
 * 采样器面板（设计文档 §9）。
 *
 * 三个视图：一键采样（主入口）、细调、鼓组。没有音区的时候强制停在第一个，
 * 因为这时候细调面板上什么都没有，给人看一张空表比给一个录音按钮糟得多。
 */
export const SamplerPanel: React.FC<SamplerPanelProps> = ({
    patch, onChange, targetId, sounds = [], name = i18nT('我的音色'), onSaveAs, onDone, className
}) => {
    const pal = usePalette();
    const [view, setView] = useState<View>(patch.zones.length === 0 ? 'new' : 'tune');
    const [selected, setSelected] = useState<string | null>(patch.zones[0]?.id ?? null);
    const [capture, setCapture] = useState<Capture | null>(null);
    const [pad, setPad] = useState<number | null>(null);
    const [pick, setPick] = useState<string>('');
    const [note, setNote] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveName, setSaveName] = useState(name);

    const merge = useCallback((part: Partial<SamplerPatch>): void => {
        onChange({...patch, ...part});
    }, [onChange, patch]);

    const zone = useMemo(
        () => patch.zones.find(z => z.id === selected) ?? null,
        [patch.zones, selected]
    );

    const instrument = useMemo((): Instrument => ({type: 'sampler', patch}), [patch]);

    /** 改选中音区的某几个字段。zones 是不可变的，整条换掉。 */
    const editZone = useCallback((id: string, part: Partial<Zone>): void => {
        onChange({...patch, zones: patch.zones.map(z => (z.id === id ? {...z, ...part} : z))});
    }, [onChange, patch]);

    /* ---------------- 采样进来 ---------------- */

    /**
     * 一段音频进来之后走的全套：存回角色的声音列表 → 三个"自动" → 落成一个音区。
     *
     * 先存回 VM 再建音区，是因为 `Zone.soundId` 引用的是工程里的资源（设计文档
     * D2）—— 采样本身不内嵌在音色里，不然一个音色能有几兆。
     *
     * `slot` 是鼓组的第几格。**必须显式传**，不能读 state 里的 `pad`：把文件
     * 直接拖到某一格上时，`setPad` 还没生效，这个闭包读到的是上一次的值。
     *
     * `existing` 是"这段声音已经在列表里了"时它的 soundId —— 从声音列表挑一个
     * 来用不该在列表里再复制一份出来。
     */
    const take = useCallback(async (
        buffer: AudioBuffer, label: string, slot: number | null, existing?: string
    ): Promise<void> => {
        setBusy(true);
        setNote(null);
        try {
            const soundId = existing
                ?? soundIdOf(targetId, await addSound(targetId, label, buffer));
            if (!soundId) {
                setNote(i18nT('无法将此声音保存到声音列表，请重试。'));
                return;
            }
            const channel = buffer.getChannelData(0);
            const pitch = detectPitch(channel, buffer.sampleRate);
            const trim = trimSilence(channel);
            const loop = findLoop(channel, buffer.sampleRate, pitch?.hz);
            const id = newId();
            const made: Omit<Zone, 'lo' | 'hi'> = {
                id,
                soundId,
                name: label,
                // 测不出音高的（鼓、噪声）按 C4 铺，弹哪个键都是原速附近，最不容易走样。
                root: pitch ? Math.round(pitch.midi) : 60,
                velLo: 0,
                velHi: 127,
                start: trim.start,
                end: trim.end,
                loop,
                gain: 1,
                pan: 0,
                tune: 0
            };

            if (slot !== null) {
                // 鼓组：一格一个键，不做音高伸缩，也不参与自动布局。
                const key = DRUM_LO + slot;
                const kept = patch.zones.filter(z => z.lo !== key);
                // 往格子里放东西这个动作本身就是在说"这是个鼓组"。
                merge({drumKit: true, zones: [...kept, {...made, lo: key, hi: key, root: key}]});
            } else {
                const list: Omit<Zone, 'lo' | 'hi'>[] = [...patch.zones, made];
                merge({zones: autoLayout(list)});
            }

            setSelected(id);
            setCapture({
                zoneId: id,
                name: label,
                hz: pitch ? pitch.hz : null,
                trimmed: (trim.start + (channel.length - trim.end)) / buffer.sampleRate,
                looped: loop !== null
            });
        } catch (err) {
            setNote(i18nT('无法处理此声音：{p}', {p: String(err)}));
        } finally {
            setBusy(false);
        }
    }, [merge, patch.zones, targetId]);

    /** 文件（拖进来的，或者从文件框选的）→ 解码 → 走 take。 */
    const takeFile = useCallback(async (file: File, slot: number | null): Promise<void> => {
        setBusy(true);
        try {
            const bytes = await file.arrayBuffer();
            const buffer = await ctx().decodeAudioData(bytes);
            const label = file.name.replace(/\.[^.]+$/, '') || i18nT('采样');
            await take(buffer, label, slot);
        } catch {
            setNote(i18nT('无法解码此文件，请改用 wav 或 mp3 格式。'));
            setBusy(false);
        }
    }, [take]);

    /* ---------------- 录音 ---------------- */

    const rec = useRef<{recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]} | null>(null);
    const holding = useRef(false);
    const [recording, setRecording] = useState(false);

    const beginRec = useCallback(async (): Promise<void> => {
        if (rec.current) {
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({audio: true});
            // 拿麦克风是异步的，等它回来的时候手可能已经松了 —— 那就当没按过。
            if (!holding.current) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }
            const recorder = new MediaRecorder(stream);
            const chunks: Blob[] = [];
            recorder.ondataavailable = e => {
                if (e.data.size > 0) {
                    chunks.push(e.data);
                }
            };
            recorder.onstop = () => {
                stream.getTracks().forEach(t => t.stop());
                rec.current = null;
                setRecording(false);
                const blob = new Blob(chunks, {type: recorder.mimeType});
                void blob.arrayBuffer()
                    .then(bytes => ctx().decodeAudioData(bytes))
                    .then(buffer => take(buffer, i18nT('录音 {p}', {p: patch.zones.length + 1}), pad))
                    .catch(() => setNote(i18nT('无法解码此录音，请重新录制。')));
            };
            rec.current = {recorder, stream, chunks};
            recorder.start();
            setRecording(true);
        } catch {
            setNote(i18nT('无法使用麦克风：浏览器可能未授予权限，或本机没有麦克风。'));
        }
    }, [pad, patch.zones.length, take]);

    const endRec = useCallback((): void => {
        holding.current = false;
        const cur = rec.current;
        if (cur && cur.recorder.state === 'recording') {
            cur.recorder.stop();
        }
    }, []);

    // 面板被关掉时麦克风还开着的话，浏览器地址栏会一直亮着红点。
    useEffect(() => () => {
        rec.current?.stream.getTracks().forEach(t => t.stop());
    }, []);

    /* ---------------- 选中音区的波形 ---------------- */

    const [wave, setWave] = useState<{
        soundId: string; length: Frame; sampleRate: number; channel: Float32Array; peaks: PeakCache;
    } | null>(null);

    useEffect(() => {
        if (!zone) {
            setWave(null);
            return;
        }
        if (wave && wave.soundId === zone.soundId) {
            return;
        }
        const buffer = bufferBySoundId(targetId, zone.soundId);
        if (!buffer) {
            setWave(null);
            return;
        }
        const channel = buffer.getChannelData(0);
        setWave({
            soundId: zone.soundId,
            length: buffer.length,
            sampleRate: buffer.sampleRate,
            channel,
            peaks: buildPeaks([channel], buffer.sampleRate)
        });
    }, [targetId, wave, zone]);

    const waveRef = useRef<HTMLCanvasElement>(null);
    const viewRef = useRef<TimeViewport | null>(null);
    const grabRef = useRef<'start' | 'end' | 'loopStart' | 'loopEnd' | null>(null);

    useEffect(() => {
        const canvas = waveRef.current;
        if (!canvas || !wave || !zone) {
            return;
        }
        viewRef.current = drawWaveformOn(canvas, {
            peaks: wave.peaks,
            view: {from: 0, to: wave.length},
            palette: pal,
            // 循环区就是"选中的那一段"，画成同一种高亮，不用再发明一种颜色。
            selection: zone.loop ? {from: zone.loop.start, to: zone.loop.end} : null,
            playhead: null,
            markers: [
                {at: zone.start, label: i18nT('起点')},
                {at: zone.end, label: i18nT('终点')}
            ]
        });
    }, [wave, zone, view, pal]);

    const onWaveDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const v = viewRef.current;
        if (!v || !zone) {
            return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const handles: [typeof grabRef.current, Frame][] = [
            ['start', zone.start],
            ['end', zone.end]
        ];
        if (zone.loop) {
            handles.push(['loopStart', zone.loop.start], ['loopEnd', zone.loop.end]);
        }
        let best: typeof grabRef.current = null;
        let bestDist = GRAB * 2;
        for (const [key, frame] of handles) {
            const dist = Math.abs(xAtFrame(frame, v) - x);
            if (dist < bestDist) {
                bestDist = dist;
                best = key;
            }
        }
        if (!best) {
            return;
        }
        grabRef.current = best;
        e.currentTarget.setPointerCapture(e.pointerId);
    };

    const onWaveMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const key = grabRef.current;
        const v = viewRef.current;
        if (!key || !v || !zone || !wave) {
            return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        const frame = Math.round(frameAtX(e.clientX - rect.left, v));
        if (key === 'start') {
            editZone(zone.id, {start: clamp(frame, 0, zone.end - 1)});
        } else if (key === 'end') {
            editZone(zone.id, {end: clamp(frame, zone.start + 1, wave.length)});
        } else if (zone.loop) {
            const loop = zone.loop;
            editZone(zone.id, key === 'loopStart'
                ? {loop: {...loop, start: clamp(frame, zone.start, loop.end - 1)}}
                : {loop: {...loop, end: clamp(frame, loop.start + 1, zone.end)}});
        }
    };

    const onWaveUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        grabRef.current = null;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };

    /* ---------------- 音区映射图 ---------------- */

    const mapRef = useRef<HTMLCanvasElement>(null);
    const mapGrab = useRef<MapGrab | null>(null);

    const paintMap = useCallback((): void => {
        const canvas = mapRef.current;
        if (canvas) {
            drawMap(canvas, patch.zones, selected, pal);
        }
    }, [patch.zones, selected, pal]);

    useEffect(() => {
        paintMap();
    }, [paintMap, view]);

    useEffect(() => {
        const canvas = mapRef.current;
        if (!canvas || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const ob = new ResizeObserver(() => paintMap());
        ob.observe(canvas);
        return () => ob.disconnect();
    }, [paintMap]);

    const onMapDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const pitch = xToPitch(x, rect.width);
        // 倒着找：后画的在上面，点中的应该是看得见的那一条。
        for (let i = patch.zones.length - 1; i >= 0; i--) {
            const z = patch.zones[i];
            const x0 = pitchToX(z.lo, rect.width);
            const x1 = pitchToX(z.hi + 1, rect.width);
            let edge: MapGrab['edge'] | null = null;
            if (Math.abs(x - x0) <= GRAB) {
                edge = 'lo';
            } else if (Math.abs(x - x1) <= GRAB) {
                edge = 'hi';
            } else if (x > x0 && x < x1) {
                edge = 'move';
            }
            if (edge) {
                setSelected(z.id);
                mapGrab.current = {zone: z.id, edge, from: Math.round(pitch)};
                e.currentTarget.setPointerCapture(e.pointerId);
                return;
            }
        }
        setSelected(null);
    };

    const onMapMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const grab = mapGrab.current;
        if (!grab) {
            return;
        }
        const target = patch.zones.find(z => z.id === grab.zone);
        if (!target) {
            return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        const pitch = Math.round(xToPitch(e.clientX - rect.left, rect.width));
        if (grab.edge === 'lo') {
            editZone(target.id, {lo: clamp(pitch, MAP_LO, target.hi)});
        } else if (grab.edge === 'hi') {
            editZone(target.id, {hi: clamp(pitch, target.lo, MAP_HI)});
        } else {
            const delta = pitch - grab.from;
            if (delta === 0) {
                return;
            }
            const lo = clamp(target.lo + delta, MAP_LO, MAP_HI);
            const hi = clamp(target.hi + delta, MAP_LO, MAP_HI);
            // 整条平移时根音跟着走，不然移完音区里的音全走调了。
            editZone(target.id, {lo, hi, root: clamp(target.root + delta, 0, 127)});
            mapGrab.current = {...grab, from: pitch};
        }
    };

    const onMapUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        mapGrab.current = null;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };

    /* ---------------- 小工具 ---------------- */

    const rootOptions = useMemo(() => {
        const out: {value: number; label: string}[] = [];
        for (let p = MAP_LO; p <= MAP_HI; p++) {
            out.push({value: p, label: noteName(p)});
        }
        return out;
    }, []);

    const relookup = useCallback((): void => {
        if (!zone || !wave) {
            return;
        }
        const hint = 440 * Math.pow(2, (zone.root - 69) / 12);
        const found = findLoop(wave.channel, wave.sampleRate, hint);
        editZone(zone.id, {loop: found});
        setNote(found
            ? i18nT('已找到循环点，长音可保持。')
            : i18nT('此声音中没有可循环的位置，将自然衰减，属正常现象。'));
    }, [editZone, wave, zone]);

    /** 拖文件进来。`slot` 是拖到了鼓组的哪一格，拖到大框里就是 null。 */
    const dropFile = (e: React.DragEvent, slot: number | null): void => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) {
            void takeFile(file, slot);
        }
    };

    /* ---------------- 三个视图 ---------------- */

    const wizard = (
        <div
            className="s2-smp-new"
            onDragOver={e => e.preventDefault()}
            onDrop={e => dropFile(e, pad)}
        >
            {pad === null ? null : (
                <div className="s2-smp-slot">{i18nT('正在为鼓组第 {p} 格选择声音', {p: pad + 1})}</div>
            )}

            <div className="s2-smp-take">
                <button
                    type="button"
                    className={recording ? 's2-rec is-on' : 's2-rec'}
                    disabled={busy}
                    onPointerDown={() => {
                        holding.current = true;
                        void beginRec();
                    }}
                    onPointerUp={endRec}
                    onPointerLeave={endRec}
                    onPointerCancel={endRec}
                >
                    <Icon name="mic" size={16} />
                    <span>{recording ? i18nT('正在录音…松开即停止') : i18nT('按住录一声')}</span>
                </button>
                <Hint>{i18nT('较长的元音（如「啊——」）效果最佳：可找到循环点，在键盘上按住即可持续发声。')}</Hint>
            </div>

            <div className="s2-smp-or">{i18nT('或者')}</div>

            <div className="s2-smp-alts">
                <Select
                    value={pick}
                    aria-label={i18nT('从声音列表选')}
                    options={[{value: '', label: i18nT('从声音列表选择…')},
                        ...sounds.map(s => ({value: s.soundId, label: s.name}))]}
                    disabled={sounds.length === 0 || busy}
                    onChange={v => {
                        setPick(v);
                        const found = sounds.find(s => s.soundId === v);
                        const buffer = found ? bufferBySoundId(targetId, found.soundId) : null;
                        if (found && buffer) {
                            void take(buffer, found.name, pad, found.soundId);
                            setPick('');
                        }
                    }}
                />
                <label className="s2-file">
                    <input
                        type="file"
                        accept="audio/*"
                        disabled={busy}
                        onChange={e => {
                            const file = e.target.files?.[0];
                            if (file) {
                                void takeFile(file, pad);
                            }
                            e.target.value = '';
                        }}
                    />
                    <span className="s2-btn"><Icon name="upload" size={16} />{i18nT('拖文件进来')}</span>
                </label>
            </div>

            {note ? (
                <div className="s2-check is-soft">
                    <Icon name="warn" size={14} />
                    <span>{note}</span>
                </div>
            ) : null}

            {capture && zone ? (
                <div className="s2-smp-done">
                    <div className="s2-smp-rule">{i18nT('录完之后')}</div>

                    <div className={capture.hz === null ? 's2-check is-soft' : 's2-check'}>
                        <Icon name={capture.hz === null ? 'warn' : 'check'} size={14} />
                        <span>
                            {capture.hz === null
                                ? i18nT('此声音没有明确音高，将作为打击乐使用，各键效果相近。')
                                : i18nT('检测到 {p}（{p2} Hz）', {p: noteName(zone.root), p2: Math.round(capture.hz)})}
                        </span>
                        <span className="s2-check-fix">
                            {i18nT('改成')}
                            <Select
                                value={zone.root}
                                options={rootOptions}
                                aria-label={i18nT('根音')}
                                className="is-sm"
                                onChange={v => editZone(zone.id, {root: v})}
                            />
                        </span>
                    </div>

                    <div className="s2-check">
                        <Icon name="check" size={14} />
                        <span>
                            {i18nT('已自动去掉前后静音 {p}', {
                                p: capture.trimmed > 0.01
                                    ? i18nT('（已裁掉 {len}）', {len: secs(capture.trimmed)})
                                    : ''
                            })}
                        </span>
                    </div>

                    <div className={capture.looped ? 's2-check' : 's2-check is-soft'}>
                        <Icon name={capture.looped ? 'check' : 'warn'} size={14} />
                        <span>
                            {capture.looped
                                ? i18nT('已找到循环点，能拉长音')
                                : i18nT('此声音会自然衰减，按住不放也会自行停止，类似钢琴。')}
                        </span>
                    </div>

                    <div className="s2-smp-play">
                        <Icon name="piano" size={16} />
                        <span>{i18nT('现在可以演奏，请使用下方的键盘试奏。')}</span>
                    </div>

                    <div className="s2-smp-actions">
                        <Btn
                            icon="settings"
                            onClick={() => {
                                setCapture(null);
                                setPad(null);
                                setView(patch.drumKit ? 'drums' : 'tune');
                            }}
                        >{i18nT('调细一点')}</Btn>
                        <Btn
                            variant="primary"
                            icon="check"
                            onClick={() => {
                                setCapture(null);
                                setPad(null);
                                onDone?.();
                            }}
                        >{i18nT('完成')}</Btn>
                    </div>
                </div>
            ) : null}
        </div>
    );

    const tune = (
        <div className="s2-smp-tune">
            <Mod
                title={i18nT('采样映射')}
                badge={i18nT('哪一段键盘用哪个采样')}
                right={
                    <Btn
                        size="sm"
                        icon="plus"
                        onClick={() => {
                            setPad(null);
                            setCapture(null);
                            setView('new');
                        }}
                    >{i18nT('加一个采样')}</Btn>
                }
            >
                <canvas
                    ref={mapRef}
                    className="s2-canvas s2-map"
                    onPointerDown={onMapDown}
                    onPointerMove={onMapMove}
                    onPointerUp={onMapUp}
                    onPointerCancel={onMapUp}
                />
                <Hint>{i18nT('拖动色条两端调整音区，拖动中间整体移动。三角标记为该采样的原始音高。')}</Hint>
            </Mod>

            {zone ? (
                <Mod title={i18nT('选中「{name}」', {name: zone.name})} badge={i18nT('这一份采样怎么用')}>
                    <canvas
                        ref={waveRef}
                        className="s2-canvas s2-smp-wave"
                        onPointerDown={onWaveDown}
                        onPointerMove={onWaveMove}
                        onPointerUp={onWaveUp}
                        onPointerCancel={onWaveUp}
                    />
                    <Hint>
                        {i18nT('拖动「起点」「终点」选择使用的片段；高亮区域为循环区，拖动其两端调整循环范围。')}
                    </Hint>
                    <div className="s2-knobs">
                        <Ctl label={i18nT('根音')} hint={i18nT('此采样的原始音高。设置错误会导致整个键盘音准偏差。')} wide>
                            <Select
                                value={zone.root}
                                options={rootOptions}
                                aria-label={i18nT('根音')}
                                onChange={v => editZone(zone.id, {root: v})}
                            />
                        </Ctl>
                        <KnobCtl
                            label={i18nT('微调')}
                            hint={i18nT('音准略有偏差时，可用此项微调。')}
                            value={zone.tune}
                            min={-100}
                            max={100}
                            reset={0}
                            format={cents}
                            onChange={v => editZone(zone.id, {tune: v})}
                        />
                        <Ctl label={i18nT('循环')} hint={i18nT('有循环点时，按住按键可持续发声；没有则自然衰减。')} wide>
                            <Group>
                                <Btn size="sm" onClick={relookup}>{i18nT('自动找循环点')}</Btn>
                                <Btn
                                    size="sm"
                                    disabled={!zone.loop}
                                    onClick={() => editZone(zone.id, {loop: null})}
                                >{i18nT('不循环')}</Btn>
                            </Group>
                        </Ctl>
                        <KnobCtl
                            label={i18nT('交叉淡化')}
                            hint={i18nT('在循环接缝处交叉淡化，使衔接不易察觉。过长会导致声音模糊。')}
                            value={zone.loop && wave
                                ? (zone.loop.xfade / wave.sampleRate) * 1000
                                : 30}
                            min={1}
                            max={200}
                            reset={30}
                            disabled={!zone.loop || !wave}
                            format={v => `${Math.round(v)} ms`}
                            onChange={v => {
                                if (zone.loop && wave) {
                                    editZone(zone.id, {
                                        loop: {
                                            ...zone.loop,
                                            xfade: Math.round((v / 1000) * wave.sampleRate)
                                        }
                                    });
                                }
                            }}
                        />
                        <KnobCtl
                            label={i18nT('音量')}
                            hint={i18nT('各采样音量不一致时，可用此项调平。')}
                            value={zone.gain}
                            min={0}
                            max={2}
                            reset={1}
                            format={pct}
                            onChange={v => editZone(zone.id, {gain: v})}
                        />
                        <KnobCtl
                            label={i18nT('声像')}
                            hint={i18nT('声音位于左侧还是右侧，需佩戴耳机才能分辨。')}
                            value={zone.pan}
                            min={-1}
                            max={1}
                            reset={0}
                            format={v => (Math.abs(v) < 0.02
                                ? i18nT('正中')
                                : `${v < 0 ? i18nT('左') : i18nT('右')} ${Math.round(Math.abs(v) * 100)}`)}
                            onChange={v => editZone(zone.id, {pan: v})}
                        />
                    </div>

                    <Sec title={i18nT('力度层（同一段键盘放几份录音）')}>
                        <Hint>
                            {i18nT('轻弹与重弹是两段不同的录音，而不只是音量差异。为同一键区添加第二份采样，并分别设为「轻」和「重」，即可获得力度变化。')}
                        </Hint>
                        <Group>
                            <Btn
                                size="sm"
                                on={zone.velLo === 0 && zone.velHi === 127}
                                onClick={() => editZone(zone.id, {velLo: 0, velHi: 127})}
                            >{i18nT('不分层')}</Btn>
                            <Btn
                                size="sm"
                                on={zone.velHi === 42}
                                onClick={() => editZone(zone.id, {velLo: 0, velHi: 42})}
                            >{i18nT('轻')}</Btn>
                            <Btn
                                size="sm"
                                on={zone.velLo === 43}
                                onClick={() => editZone(zone.id, {velLo: 43, velHi: 85})}
                            >{i18nT('中')}</Btn>
                            <Btn
                                size="sm"
                                on={zone.velLo === 86}
                                onClick={() => editZone(zone.id, {velLo: 86, velHi: 127})}
                            >{i18nT('重')}</Btn>
                        </Group>
                    </Sec>

                    <div className="s2-smp-zone-foot">
                        <Btn
                            icon="trash"
                            variant="danger"
                            size="sm"
                            onClick={() => {
                                merge({zones: patch.zones.filter(z => z.id !== zone.id)});
                                setSelected(null);
                            }}
                        >{i18nT('删掉这份采样')}</Btn>
                    </div>
                </Mod>
            ) : (
                <Hint>{i18nT('请先点击上方色条选中采样，才能调整。')}</Hint>
            )}

            <AdsrMod
                title={i18nT('包络')}
                badge={i18nT('每个音的一生')}
                adsr={patch.ampEnv}
                onChange={v => merge({ampEnv: v})}
                attackHint={i18nT('从无声到最响所需的时间。采样本身已含起音，此处通常设置得较短。')}
                decayHint={i18nT('从峰值回落所需的时间。')}
                sustainHint={i18nT('按住期间保持的音量。')}
                releaseHint={i18nT('松开后余音持续的时间。过短会产生爆音。')}
            />
            <div className="s2-smp-zone-foot">
                <Btn size="sm" icon="undo" onClick={() => merge({ampEnv: DEFAULT_ADSR})}>
                    {i18nT('包络恢复默认')}
                </Btn>
            </div>

            <FilterMod filter={patch.filter} onChange={v => merge({filter: v})} withEnv={false} />

            {/* 细调这一屏东西最多，"演奏"这两个旋钮谁都不是先调的，先收起来。 */}
            <Mod title={i18nT('演奏')} badge={i18nT('手感')} fold open={false}>
                <div className="s2-knobs">
                    <KnobCtl
                        label={i18nT('滑音')}
                        hint={i18nT('从上一个音滑向下一个音所需的时间。0 表示不滑音。')}
                        value={patch.glide}
                        min={0}
                        max={1}
                        reset={0}
                        format={secs}
                        onChange={v => merge({glide: v})}
                    />
                    <KnobCtl
                        label={i18nT('总音量')}
                        hint={i18nT('整个音色的音量。建议与其他乐器一起试听时再调整。')}
                        value={patch.level}
                        min={0}
                        max={1}
                        reset={0.8}
                        format={pct}
                        onChange={v => merge({level: v})}
                    />
                </div>
            </Mod>
        </div>
    );

    const drumZone = (index: number): Zone | undefined =>
        patch.zones.find(z => z.lo === DRUM_LO + index);

    const drums = (
        <div className="s2-smp-drums">
            <Mod
                title={i18nT('自制鼓组')}
                badge={i18nT('十六个格子，每格一个声音')}
                right={
                    <Btn
                        size="sm"
                        on={patch.drumKit}
                        onClick={() => merge({drumKit: !patch.drumKit})}
                    >{i18nT('鼓组模式')}</Btn>
                }
            >
                <Hint>
                    {i18nT('开启鼓组模式后，每个格子占一个键，按下即按原样播放，不会升降调。适用于锅盖、筷子、拍手等无音高的声音。')}
                </Hint>
                <div className="s2-pads">
                    {Array.from({length: DRUM_PADS}, (_, i) => {
                        const cell = drumZone(i);
                        return (
                            <div
                                key={i}
                                className={cell ? 's2-pad is-filled' : 's2-pad'}
                                onDragOver={e => e.preventDefault()}
                                onDrop={e => dropFile(e, i)}
                                onClick={() => {
                                    if (cell) {
                                        setSelected(cell.id);
                                        setView('tune');
                                    } else {
                                        setPad(i);
                                        setCapture(null);
                                        setView('new');
                                    }
                                }}
                            >
                                <span className="s2-pad-key">{noteName(DRUM_LO + i)}</span>
                                {cell ? (
                                    <>
                                        <span className="s2-pad-name">{cell.name}</span>
                                        <button
                                            type="button"
                                            className="s2-pad-x"
                                            title={i18nT('清掉这一格')}
                                            onClick={e => {
                                                e.stopPropagation();
                                                merge({
                                                    zones: patch.zones.filter(z => z.id !== cell.id)
                                                });
                                            }}
                                        >
                                            <Icon name="close" size={12} />
                                        </button>
                                    </>
                                ) : (
                                    <Icon name="plus" size={16} />
                                )}
                            </div>
                        );
                    })}
                </div>
                <Hint>{i18nT('点击空格子录音，或将音频文件拖到格子上。点击已有的格子可进行微调。')}</Hint>
            </Mod>
        </div>
    );

    return (
        <div className={className ? `s2 s2-inst ${className}` : 's2 s2-inst'}>
            <header className="s2-inst-head">
                <span className="s2-inst-title">
                    <Icon name="mic" size={16} />
                    <span>{i18nT('音色 · {name}', {name})}</span>
                </span>
                <span className="s2-inst-tools">
                    <Group>
                        <Btn
                            size="sm"
                            icon="plus"
                            on={view === 'new'}
                            onClick={() => {
                                setPad(null);
                                setView('new');
                            }}
                        >{i18nT('一键采样')}</Btn>
                        <Btn
                            size="sm"
                            icon="settings"
                            on={view === 'tune'}
                            disabled={patch.zones.length === 0}
                            onClick={() => setView('tune')}
                        >{i18nT('调细一点')}</Btn>
                        <Btn
                            size="sm"
                            icon="drum"
                            on={view === 'drums'}
                            onClick={() => setView('drums')}
                        >{i18nT('鼓组')}</Btn>
                    </Group>
                    <Btn
                        icon="trash"
                        title={i18nT('清除所有采样并重新开始')}
                        disabled={patch.zones.length === 0}
                        onClick={() => {
                            onChange(DEFAULT_SAMPLER);
                            setSelected(null);
                            setCapture(null);
                            setView('new');
                        }}
                    >{i18nT('清空')}</Btn>
                    {onSaveAs ? (
                        <Btn icon="save" onClick={() => setSaving(v => !v)}>{i18nT('存为…')}</Btn>
                    ) : null}
                </span>
            </header>

            {saving && onSaveAs ? (
                <div className="s2-inst-save">
                    <input
                        className="s2-input s2-save-name"
                        value={saveName}
                        aria-label={i18nT('音色名字')}
                        autoFocus
                        onChange={e => setSaveName(e.target.value)}
                        onKeyDown={e => e.stopPropagation()}
                    />
                    <Btn
                        variant="primary"
                        disabled={saveName.trim() === ''}
                        onClick={() => {
                            onSaveAs(saveName.trim());
                            setSaving(false);
                        }}
                    >{i18nT('存起来')}</Btn>
                    <Btn onClick={() => setSaving(false)}>{i18nT('算了')}</Btn>
                    <Hint>{i18nT('已使用的采样将归入此音色下，不会单独出现在声音列表中。')}</Hint>
                </div>
            ) : null}

            <div className="s2-inst-body">
                {view === 'new' ? wizard : null}
                {view === 'tune' ? tune : null}
                {view === 'drums' ? drums : null}
            </div>

            <footer className="s2-inst-foot">
                <MiniKeys
                    instrument={instrument}
                    lo={patch.drumKit ? DRUM_LO : 48}
                    octaves={3}
                    caption={patch.zones.length === 0 ? i18nT('暂无采样，请先录制') : i18nT('弹一下听听')}
                    onNote={pitch => {
                        const hit = patch.zones.find(z => pitch >= z.lo && pitch <= z.hi);
                        if (hit) {
                            setSelected(hit.id);
                        }
                    }}
                />
            </footer>
        </div>
    );
};

export default SamplerPanel;
