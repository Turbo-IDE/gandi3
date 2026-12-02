import {engine} from '@/vm/engine';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import AudioEffects from './lib/audio-effects.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import AudioBufferPlayer from './lib/audio-buffer-player.js';
import {t, tm} from '@/i18n';

/**
 * The audio work behind the sound editor.
 *
 * The effects themselves are Gandi 2.0's, unchanged: AudioEffects renders the
 * sound through an OfflineAudioContext with the right nodes wired in, which is
 * how faster and slower change pitch as well as speed, how echo grows a tail,
 * and how robot exists at all.  Writing those again would only have produced a
 * worse version of the same thing.
 *
 * What is here is everything around them: reading a sound out of the VM,
 * cutting samples about, and handing the result back.  The VM wants two things
 * when a sound changes -- the new AudioBuffer, so anything already playing
 * hears it, and the same audio as a WAV, because that is what gets saved.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const context = (): AudioContext | null =>
    engine.vm.runtime.audioEngine?.audioContext ?? null;

export const soundBuffer = (targetId: string, index: number): AudioBuffer | null => {
    const target = engine.vm.runtime.getTargetById(targetId);
    const sound = target?.sprite?.sounds?.[index];
    if (!sound?.soundId) {
        return null;
    }
    return target.sprite.soundBank.getSoundPlayer(sound.soundId)?.buffer ?? null;
};

/**
 * Encode a buffer as a 16-bit PCM WAV: a 44-byte header and a loop, and the
 * one format the VM stores sounds in.
 */
export const encodeWav = (buffer: AudioBuffer): Uint8Array => {
    const channels = buffer.numberOfChannels;
    const frames = buffer.length;
    const bytes = new ArrayBuffer(44 + (frames * channels * 2));
    const view = new DataView(bytes);
    const text = (offset: number, s: string): void => {
        for (let i = 0; i < s.length; i++) {
            view.setUint8(offset + i, s.charCodeAt(i));
        }
    };

    text(0, 'RIFF');
    view.setUint32(4, 36 + (frames * channels * 2), true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, frames * channels * 2, true);

    const data = [];
    for (let c = 0; c < channels; c++) {
        data.push(buffer.getChannelData(c));
    }
    let at = 44;
    for (let i = 0; i < frames; i++) {
        for (let c = 0; c < channels; c++) {
            // Clamped: effects can push samples past full scale.
            const sample = Math.max(-1, Math.min(1, data[c][i]));
            view.setInt16(at, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
            at += 2;
        }
    }
    return new Uint8Array(bytes);
};

/** Hand a changed sound back to the VM, for the sprite it belongs to. */
export const store = (targetId: string, index: number, buffer: AudioBuffer): void => {
    engine.vm.updateSoundBuffer(index, buffer, encodeWav(buffer), targetId);
};

const makeBuffer = (like: AudioBuffer, frames: number): AudioBuffer => {
    const ctx = context();
    if (!ctx) {
        throw new Error(t('没有音频引擎'));
    }
    return ctx.createBuffer(like.numberOfChannels, Math.max(1, frames), like.sampleRate);
};

const bounds = (buffer: AudioBuffer, from: number, to: number): [number, number] => [
    Math.floor(buffer.length * Math.min(from, to)),
    Math.ceil(buffer.length * Math.max(from, to))
];

/** Samples between two fractions of the sound, as a new buffer. */
export const slice = (buffer: AudioBuffer, from: number, to: number): AudioBuffer => {
    const [start, end] = bounds(buffer, from, to);
    const out = makeBuffer(buffer, end - start);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        out.copyToChannel(buffer.getChannelData(c).slice(start, end), c);
    }
    return out;
};

/** Everything outside the selection, joined up. */
export const cut = (buffer: AudioBuffer, from: number, to: number): AudioBuffer => {
    const [start, end] = bounds(buffer, from, to);
    const kept = buffer.length - (end - start);
    const out = makeBuffer(buffer, kept);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const source = buffer.getChannelData(c);
        const target = new Float32Array(kept);
        target.set(source.slice(0, start), 0);
        target.set(source.slice(end), start);
        out.copyToChannel(target, c);
    }
    return out;
};

/** Put one sound inside another at a fraction of the way through. */
export const insert = (buffer: AudioBuffer, piece: AudioBuffer, at: number): AudioBuffer => {
    const where = Math.floor(buffer.length * Math.max(0, Math.min(1, at)));
    const out = makeBuffer(buffer, buffer.length + piece.length);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const source = buffer.getChannelData(c);
        // A mono clipboard pasted into stereo repeats on both channels.
        const added = piece.getChannelData(Math.min(c, piece.numberOfChannels - 1));
        const target = new Float32Array(buffer.length + piece.length);
        target.set(source.slice(0, where), 0);
        target.set(added, where);
        target.set(source.slice(where), where + added.length);
        out.copyToChannel(target, c);
    }
    return out;
};

/** The effects Gandi 2.0 offers, in the order it offers them. */
export const EFFECTS = [
    {name: 'faster', label: tm('更快')},
    {name: 'slower', label: tm('更慢')},
    {name: 'higher', label: tm('更响')},
    {name: 'lower', label: tm('更轻')},
    {name: 'mute', label: tm('静音')},
    {name: 'fade in', label: tm('淡入')},
    {name: 'fade out', label: tm('淡出')},
    {name: 'reverse', label: tm('反转')},
    {name: 'echo', label: tm('回声')},
    {name: 'robot', label: tm('机器人')}
] as const;

/**
 * Run one of those effects over the whole sound, or over the selection.
 *
 * AudioEffects renders offline, so this is a promise; it hands back the new
 * selection too, because faster and slower change how long the affected part
 * is.
 */
export const applyEffect = (
    buffer: AudioBuffer,
    name: string,
    from: number,
    to: number
): Promise<{buffer: AudioBuffer; from: number; to: number}> =>
    new Promise(resolve => {
        const effects: Any = new AudioEffects(buffer, name, from, to);
        effects.process((rendered: AudioBuffer, trimStart: number, trimEnd: number) => {
            resolve({buffer: rendered, from: trimStart, to: trimEnd});
        });
    });

/**
 * Play part of a sound, reporting how far through it is so the editor can draw
 * a playhead.  Returns a way to stop it.
 */
export const play = (
    buffer: AudioBuffer,
    from: number,
    to: number,
    onProgress: (fraction: number) => void,
    onEnded: () => void
): (() => void) => {
    const player: Any = new AudioBufferPlayer(
        buffer.getChannelData(0), buffer.sampleRate
    );
    player.play(from, to, onProgress, onEnded);
    return () => player.stop();
};
