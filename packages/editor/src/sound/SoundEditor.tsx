import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {toast} from '@/ui/toast';
import {engine} from '@/vm/engine';
import {currentAsset, onCurrentAssetChanged, setCurrentAsset} from '@/files/currentAsset';
import {isModuleName} from '@/vm/sprites';
import {useSounds} from '@/vm/useAssets';
import {renameSound} from '@/vm/sprites';
import AssetStrip from '@/panels/AssetStrip';
import {applyEffect, cut, EFFECTS, insert, play, slice, soundBuffer, store} from './audio';
import './sound.css';
import {t} from '@/i18n';

/**
 * The sound editor.
 *
 * The sound tab: the sprite's sounds down the side, the editor beside them --
 * listing and editing in the same place, as in Scratch and in Gandi 2.0.
 *
 * Scratch's editor is part of scratch-gui rather than a package of its own, so
 * the surround is written here; the effects themselves are 2.0's.  A waveform
 * to drag a selection across, play and stop, trim to or delete the selection,
 * and effects that apply to the selection -- or to the whole sound when
 * nothing is selected.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const SoundEditor: React.FC<{targetId: string | null}> = ({targetId}) => {
    const sounds = useSounds(targetId);
    // Shared with the explorer, which opens sounds as well; see currentAsset.
    const selectedSound = useSyncExternalStore(onCurrentAssetChanged, () =>
        (targetId ? currentAsset(targetId, 'sound') : 0));
    const setSelectedSound = (index: number): void => {
        if (targetId) {
            setCurrentAsset(targetId, 'sound', index);
        }
    };
    const [range, setRange] = useState<{from: number; to: number} | null>(null);
    const [playing, setPlaying] = useState(false);
    const [head, setHead] = useState<number | null>(null);
    // Undo and redo hold whole buffers.  A sound is small enough that this is
    // simpler and more reliable than replaying edits, which is also what 2.0
    // does.
    const undoStack = useRef<AudioBuffer[]>([]);
    const redoStack = useRef<AudioBuffer[]>([]);
    const clipboard = useRef<AudioBuffer | null>(null);
    const [depth, setDepth] = useState({undo: 0, redo: 0});
    const canvas = useRef<HTMLCanvasElement>(null);
    const stopper = useRef<(() => void) | null>(null);
    // Bumped after every edit, to redraw from the VM's new buffer.
    const [version, setVersion] = useState(0);

    const buffer = targetId ? soundBuffer(targetId, selectedSound) : null;

    /** Draw the waveform, and the selection over it. */
    const draw = useCallback(() => {
        const el = canvas.current;
        if (!el) {
            return;
        }
        const width = el.clientWidth || 1;
        const height = el.clientHeight || 1;
        const ratio = window.devicePixelRatio || 1;
        el.width = Math.floor(width * ratio);
        el.height = Math.floor(height * ratio);
        const ctx = el.getContext('2d');
        if (!ctx) {
            return;
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        const style = getComputedStyle(document.documentElement);
        const ink = style.getPropertyValue('--g-accent').trim() || '#4c8dff';
        const dim = style.getPropertyValue('--g-line').trim() || '#2b303b';

        ctx.clearRect(0, 0, width, height);
        ctx.strokeStyle = dim;
        ctx.beginPath();
        ctx.moveTo(0, height / 2);
        ctx.lineTo(width, height / 2);
        ctx.stroke();

        if (!buffer) {
            return;
        }
        if (range) {
            ctx.fillStyle = 'rgba(76, 141, 255, 0.18)';
            const a = Math.min(range.from, range.to) * width;
            const b = Math.max(range.from, range.to) * width;
            ctx.fillRect(a, 0, b - a, height);
        }

        // One vertical bar per pixel column, from that column's extremes --
        // the only honest way to show more samples than there are pixels.
        const samples = buffer.getChannelData(0);
        const per = samples.length / width;
        ctx.strokeStyle = ink;
        ctx.beginPath();
        for (let x = 0; x < width; x++) {
            let low = 1;
            let high = -1;
            const start = Math.floor(x * per);
            const end = Math.min(samples.length, Math.floor((x + 1) * per));
            for (let i = start; i < end; i++) {
                const v = samples[i];
                if (v < low) {
                    low = v;
                }
                if (v > high) {
                    high = v;
                }
            }
            if (low > high) {
                low = high = 0;
            }
            ctx.moveTo(x + 0.5, ((1 - high) * height) / 2);
            ctx.lineTo(x + 0.5, ((1 - low) * height) / 2);
        }
        ctx.stroke();

        if (head !== null) {
            ctx.strokeStyle = '#ffffff';
            ctx.beginPath();
            ctx.moveTo(head * width, 0);
            ctx.lineTo(head * width, height);
            ctx.stroke();
        }
    }, [buffer, range, head]);

    useEffect(() => {
        draw();
    }, [draw, version]);

    useEffect(() => {
        const el = canvas.current;
        if (!el) {
            return;
        }
        const ro = new ResizeObserver(() => draw());
        ro.observe(el);
        return () => ro.disconnect();
    }, [draw]);

    // A shorter list must not leave this pointing past the end.
    useEffect(() => {
        if (selectedSound >= sounds.length && sounds.length > 0) {
            setSelectedSound(sounds.length - 1);
        }
    }, [sounds.length, selectedSound]);

    useEffect(() => () => stopper.current?.(), []);

    if (!targetId) {
        return <div className="panel-placeholder">{t('没有选中角色')}</div>;
    }
    // A module is never drawn, so it has no 声音 worth showing.
    if (isModuleName(engine.vm.runtime.getTargetById(targetId)?.getName() ?? '')) {
        return <div className="panel-placeholder">{t('模块只放代码，没有声音')}</div>;
    }


    const changed = (next: AudioBuffer, remember = true): void => {
        try {
            if (remember && buffer) {
                undoStack.current.push(buffer);
                redoStack.current = [];
            }
            store(targetId, selectedSound, next);
            setDepth({undo: undoStack.current.length, redo: redoStack.current.length});
            setVersion(v => v + 1);
        } catch (err) {
            toast.error((err as Error).message);
        }
    };

    const undo = (): void => {
        const previous = undoStack.current.pop();
        if (previous && buffer) {
            redoStack.current.push(buffer);
            changed(previous, false);
        }
    };

    const redo = (): void => {
        const next = redoStack.current.pop();
        if (next && buffer) {
            undoStack.current.push(buffer);
            changed(next, false);
        }
    };

    const onPlay = (): void => {
        if (!buffer) {
            return;
        }
        stopper.current?.();
        const from = range ? Math.min(range.from, range.to) : 0;
        const to = range ? Math.max(range.from, range.to) : 1;
        setPlaying(true);
        stopper.current = play(
            buffer, from, to,
            fraction => setHead(fraction),
            () => {
                setPlaying(false);
                setHead(null);
            }
        );
    };

    const onStop = (): void => {
        stopper.current?.();
        setPlaying(false);
        setHead(null);
    };

    /** Dragging across the waveform selects part of it. */
    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const el = e.currentTarget;
        const box = el.getBoundingClientRect();
        const at = (clientX: number): number =>
            Math.max(0, Math.min(1, (clientX - box.left) / box.width));
        const from = at(e.clientX);
        setRange({from, to: from});
        el.setPointerCapture(e.pointerId);

        const move = (ev: PointerEvent): void => setRange({from, to: at(ev.clientX)});
        const up = (ev: PointerEvent): void => {
            el.releasePointerCapture(ev.pointerId);
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            // A click rather than a drag clears the selection.
            if (Math.abs(at(ev.clientX) - from) < 0.005) {
                setRange(null);
            }
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
    };

    const sound: Any = engine.vm.runtime.getTargetById(targetId)
        ?.sprite?.sounds?.[selectedSound];
    const seconds = buffer ? (buffer.length / buffer.sampleRate).toFixed(2) : '0.00';

    return (
        <div className="sound-editor">
            <AssetStrip
                kind="sound"
                targetId={targetId}
                items={sounds.map(item => ({
                    index: item.index,
                    name: item.name,
                    sub: item.rate ? t('{p} 秒', {p: (item.sampleCount / item.rate).toFixed(2)}) : undefined
                }))}
                selected={selectedSound}
                onSelect={index => {
                    onStop();
                    setRange(null);
                    setSelectedSound(index);
                }}
            />
            {sounds.length === 0 ? (
                <div className="sound-main">
                    <div className="panel-placeholder">
                        {t('还没有声音，用左边的按钮上传，或者从别的角色拖进来')}
                    </div>
                </div>
            ) : (
            <div className="sound-main">
                <div className="sound-head">
                    <input
                        className="sound-name"
                        value={sound?.name ?? ''}
                        onChange={e => {
                            const next = e.target.value.trim();
                            if (next) {
                                renameSound(targetId, selectedSound, next);
                            }
                        }}
                    />
                    <span className="sound-length">{t('{seconds} 秒', {seconds})}</span>
                </div>

                <canvas
                    ref={canvas}
                    className="sound-wave"
                    onPointerDown={onPointerDown}
                />

                <div className="sound-actions">
                    <button type="button" onClick={playing ? onStop : onPlay}>
                        {playing ? t('停止') : range ? t('播放选中') : t('播放')}
                    </button>
                    <button
                        type="button"
                        disabled={!range}
                        onClick={() => buffer && range && changed(slice(buffer, range.from, range.to))}
                    >{t('裁剪到选中')}</button>
                    <button
                        type="button"
                        disabled={!range}
                        onClick={() => {
                            if (buffer && range) {
                                changed(cut(buffer, range.from, range.to));
                                setRange(null);
                            }
                        }}
                    >{t('删除选中')}</button>
                    <button
                        type="button"
                        disabled={!range}
                        onClick={() => setRange(null)}
                    >{t('取消选择')}</button>
                    <button
                        type="button"
                        onClick={() => {
                            if (buffer) {
                                clipboard.current = range
                                    ? slice(buffer, range.from, range.to)
                                    : buffer;
                            }
                        }}
                    >{t('复制')}</button>
                    <button
                        type="button"
                        disabled={!clipboard.current}
                        onClick={() => {
                            if (buffer && clipboard.current) {
                                const at = range ? Math.min(range.from, range.to) : 1;
                                changed(insert(buffer, clipboard.current, at));
                            }
                        }}
                    >{t('粘贴')}</button>
                    <button
                        type="button"
                        disabled={depth.undo === 0}
                        onClick={undo}
                    >{t('撤销')}</button>
                    <button
                        type="button"
                        disabled={depth.redo === 0}
                        onClick={redo}
                    >{t('重做')}</button>
                    <span className="sound-hint">
                        {range ? t('效果只作用于选中的部分') : t('在波形上拖动可以选一段')}
                    </span>
                </div>

                <div className="sound-effects">
                    {EFFECTS.map(effect => (
                        <button
                            key={effect.name}
                            type="button"
                            onClick={() => {
                                if (!buffer) {
                                    return;
                                }
                                const from = range ? Math.min(range.from, range.to) : 0;
                                const to = range ? Math.max(range.from, range.to) : 1;
                                applyEffect(buffer, effect.name, from, to)
                                    .then(result => {
                                        changed(result.buffer);
                                        // faster and slower change how long the
                                        // affected part is, so the selection moves.
                                        if (range) {
                                            setRange({from: result.from, to: result.to});
                                        }
                                    })
                                    .catch((err: Error) => toast.error(err.message));
                            }}
                        >{t(effect.label)}</button>
                    ))}
                </div>
            </div>
            )}
        </div>
    );
};

export default SoundEditor;
