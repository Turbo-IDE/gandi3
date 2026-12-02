import React, {useEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {addSoundInto} from '@/files/assets';
import {encodeWav, play} from './audio';
import './record.css';
import {t as i18nT} from '@/i18n';

/**
 * Recording a sound from the microphone.
 *
 * 2.0 records, shows the level while it goes, lets the ends be trimmed off, and
 * then adds the result as a sound.  The same three steps are here: ask for the
 * microphone, record, then keep or throw away.
 *
 * The samples are taken through a ScriptProcessor rather than a MediaRecorder:
 * a MediaRecorder gives compressed audio in whatever format the browser felt
 * like, and what the VM wants is samples -- so they are collected as they
 * arrive and assembled into an AudioBuffer, which is also what makes the level
 * meter and the trimming possible without decoding anything.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const CHUNK = 1024;

type Stage = 'asking' | 'ready' | 'recording' | 'recorded';

const RecordModal: React.FC<{targetId: string; folder?: string; onClose: () => void}> = ({targetId, folder, onClose}) => {
    const [stage, setStage] = useState<Stage>('asking');
    const [error, setError] = useState<string | null>(null);
    const [level, setLevel] = useState(0);
    const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
    const [trim, setTrim] = useState<{from: number; to: number}>({from: 0, to: 1});

    const stream = useRef<MediaStream | null>(null);
    const source = useRef<Any>(null);
    const processor = useRef<Any>(null);
    const chunks = useRef<Float32Array[]>([]);
    const stopPlay = useRef<(() => void) | null>(null);

    const context = (): AudioContext | null =>
        engine.vm.runtime.audioEngine?.audioContext ?? null;

    // Ask for the microphone as soon as the dialog opens: everything else here
    // depends on the answer, and asking later would mean a dialog that looks
    // ready and then is not.
    useEffect(() => {
        let cancelled = false;
        navigator.mediaDevices?.getUserMedia({audio: true})
            .then(got => {
                if (cancelled) {
                    got.getTracks().forEach(track => track.stop());
                    return;
                }
                stream.current = got;
                setStage('ready');
            })
            .catch((e: Error) => {
                if (!cancelled) {
                    setError(e.name === 'NotAllowedError' ? i18nT('未获得麦克风权限') : e.message);
                }
            });
        return () => {
            cancelled = true;
            stopPlay.current?.();
            processor.current?.disconnect();
            source.current?.disconnect();
            stream.current?.getTracks().forEach(track => track.stop());
        };
    }, []);

    const start = (): void => {
        const audio = context();
        const live = stream.current;
        if (!audio || !live) {
            setError(i18nT('麦克风尚未就绪'));
            return;
        }
        chunks.current = [];
        source.current = audio.createMediaStreamSource(live);
        processor.current = audio.createScriptProcessor(CHUNK, 1, 1);
        processor.current.onaudioprocess = (e: AudioProcessingEvent) => {
            const samples = e.inputBuffer.getChannelData(0);
            chunks.current.push(new Float32Array(samples));
            let peak = 0;
            for (const sample of samples) {
                peak = Math.max(peak, Math.abs(sample));
            }
            setLevel(peak);
        };
        source.current.connect(processor.current);
        // A ScriptProcessor only runs while it is connected to something; the
        // destination would play the microphone back through the speakers, so
        // it goes to a gain of zero instead.
        const silence = audio.createGain();
        silence.gain.value = 0;
        processor.current.connect(silence);
        silence.connect(audio.destination);
        setStage('recording');
    };

    const stop = (): void => {
        const audio = context();
        processor.current?.disconnect();
        source.current?.disconnect();
        processor.current = null;
        source.current = null;
        setLevel(0);
        const total = chunks.current.reduce((sum, chunk) => sum + chunk.length, 0);
        if (!audio || total === 0) {
            setError(i18nT('未录到声音'));
            setStage('ready');
            return;
        }
        const recorded = audio.createBuffer(1, total, audio.sampleRate);
        const channel = recorded.getChannelData(0);
        let at = 0;
        for (const chunk of chunks.current) {
            channel.set(chunk, at);
            at += chunk.length;
        }
        setBuffer(recorded);
        setTrim({from: 0, to: 1});
        setStage('recorded');
    };

    /** What is kept: the part between the two handles. */
    const trimmed = (): AudioBuffer | null => {
        const audio = context();
        if (!audio || !buffer) {
            return null;
        }
        const from = Math.floor(trim.from * buffer.length);
        const to = Math.max(from + 1, Math.floor(trim.to * buffer.length));
        const out = audio.createBuffer(1, to - from, buffer.sampleRate);
        out.getChannelData(0).set(buffer.getChannelData(0).subarray(from, to));
        return out;
    };

    const keep = (): void => {
        const out = trimmed();
        if (!out) {
            return;
        }
        const wav = encodeWav(out);
        const storage = engine.storage;
        const asset = storage.createAsset(storage.AssetType.Sound, 'wav', wav, null, true);
        addSoundInto({
            name: i18nT('录音'),
            dataFormat: 'wav',
            asset,
            md5: `${asset.assetId}.wav`,
            assetId: asset.assetId
        }, targetId, folder)
            .then(onClose)
            .catch((e: Error) => setError(e.message));
    };

    const seconds = buffer ? (buffer.length / buffer.sampleRate) : 0;

    return (
        <div className="record-backdrop" onMouseDown={onClose}>
            <div className="record" onMouseDown={e => e.stopPropagation()}>
                <div className="record-head">{i18nT('录制声音')}</div>

                {error ? <div className="record-error">{error}</div> : null}

                {stage === 'asking' ? (
                    <div className="record-hint">{i18nT('正在请求麦克风…')}</div>
                ) : null}

                {stage === 'ready' || stage === 'recording' ? (
                    <>
                        <div className="record-meter">
                            <div
                                className="record-meter-fill"
                                style={{width: `${Math.min(100, level * 140)}%`}}
                            />
                        </div>
                        <div className="record-hint">
                            {stage === 'recording' ? i18nT('正在录音…') : i18nT('按下按钮开始')}
                        </div>
                        <button
                            type="button"
                            className={`record-button${stage === 'recording' ? ' is-on' : ''}`}
                            onClick={stage === 'recording' ? stop : start}
                        >{stage === 'recording' ? i18nT('停止') : i18nT('开始录音')}</button>
                    </>
                ) : null}

                {stage === 'recorded' && buffer ? (
                    <>
                        <Waveform buffer={buffer} trim={trim} />
                        <div className="record-trim">
                            <label>
                                {i18nT('起点')}
                                <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.001}
                                    value={trim.from}
                                    onChange={e => setTrim(t => ({
                                        ...t, from: Math.min(Number(e.target.value), t.to - 0.01)
                                    }))}
                                />
                            </label>
                            <label>
                                {i18nT('终点')}
                                <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.001}
                                    value={trim.to}
                                    onChange={e => setTrim(t => ({
                                        ...t, to: Math.max(Number(e.target.value), t.from + 0.01)
                                    }))}
                                />
                            </label>
                        </div>
                        <div className="record-hint">
                            {i18nT('{p} 秒', {p: ((trim.to - trim.from) * seconds).toFixed(2)})}
                        </div>
                        <div className="record-foot">
                            <button
                                type="button"
                                className="is-ghost"
                                onClick={() => {
                                    stopPlay.current?.();
                                    setBuffer(null);
                                    setStage('ready');
                                }}
                            >{i18nT('重录')}</button>
                            <button
                                type="button"
                                className="is-ghost"
                                onClick={() => {
                                    const out = trimmed();
                                    if (out) {
                                        stopPlay.current?.();
                                        stopPlay.current = play(
                                            out, 0, 1, () => undefined, () => undefined
                                        );
                                    }
                                }}
                            >{i18nT('试听')}</button>
                            <button type="button" className="is-primary" onClick={keep}>{i18nT('保存')}</button>
                        </div>
                    </>
                ) : null}

                {stage !== 'recorded' ? (
                    <div className="record-foot">
                        <button type="button" className="is-ghost" onClick={onClose}>{i18nT('取消')}</button>
                    </div>
                ) : null}
            </div>
        </div>
    );
};

/** The recording drawn as a shape, with the trimmed-off ends dimmed. */
const Waveform: React.FC<{buffer: AudioBuffer; trim: {from: number; to: number}}> =
    ({buffer, trim}) => {
        const canvas = useRef<HTMLCanvasElement>(null);

        useEffect(() => {
            const el = canvas.current;
            const ctx = el?.getContext('2d');
            if (!el || !ctx) {
                return;
            }
            const {width, height} = el;
            ctx.clearRect(0, 0, width, height);
            const samples = buffer.getChannelData(0);
            const per = Math.max(1, Math.floor(samples.length / width));
            ctx.fillStyle = '#4c8dff';
            for (let x = 0; x < width; x++) {
                let peak = 0;
                for (let i = 0; i < per; i++) {
                    peak = Math.max(peak, Math.abs(samples[(x * per) + i] ?? 0));
                }
                const h = Math.max(1, peak * height);
                const inside = (x / width) >= trim.from && (x / width) <= trim.to;
                ctx.globalAlpha = inside ? 1 : 0.25;
                ctx.fillRect(x, (height - h) / 2, 1, h);
            }
            ctx.globalAlpha = 1;
        }, [buffer, trim.from, trim.to]);

        return <canvas className="record-wave" ref={canvas} width={480} height={90} />;
    };

export default RecordModal;
