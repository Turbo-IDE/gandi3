import {ctx} from '@/sound2/audio/context';
import {renderClipsSync} from '@/sound2/model/clip';
import type {SampleDoc} from '@/sound2/model/types';
import {encodeWav} from '@/sound2/io/wav';
import {Mp3Encoder} from '@breezystack/lamejs';
import {t} from '@/i18n';
import {getFileById, readFileBytes, writeFileBytesById, createFile, freeName, currentFiles} from './gandiFiles';

/** Decode the original file directly; no temporary sound is added to the selected sprite. */
export const decodeAudioFile = async (id: string): Promise<AudioBuffer> => {
    const bytes = readFileBytes(id);
    if (!bytes) throw new Error(t('音频文件已被删除'));
    return ctx().decodeAudioData(new Uint8Array(bytes).buffer);
};

export const sampleToBuffer = (doc: SampleDoc): AudioBuffer => {
    const samples = renderClipsSync(doc);
    const buffer = ctx().createBuffer(Math.max(1, samples.length), Math.max(1, samples[0]?.length ?? 0), doc.sampleRate);
    samples.forEach((channel, i) => buffer.copyToChannel(new Float32Array(channel), i));
    return buffer;
};

/** Save a lossy MIDI export beside the source without replacing the original. */
export const saveMidiAsCopy = (id: string, bytes: Uint8Array): string => {
    const file = getFileById(id);
    if (!file) throw new Error(t('MIDI 文件已被删除'));
    const base = freeName(t('{name} 副本', {name: file.name}), file.dataFormat, currentFiles(), file);
    return createFile(base, 'File', bytes, file, file.dataFormat).path;
};

/** Save as a new WAV beside the source; retaining source bytes matters for lossy imports. */
export const saveAudioAsWav = (id: string, doc: SampleDoc): string => {
    const file = getFileById(id);
    if (!file) throw new Error(t('音频文件已被删除'));
    const base = freeName(file.name, 'wav', currentFiles(), file);
    const made = createFile(base, 'File', encodeWav(sampleToBuffer(doc)), file, 'wav');
    return made.path;
};

const pcm16 = (samples: Float32Array): Int16Array => {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, samples[i]));
        out[i] = Math.round(value < 0 ? value * 32768 : value * 32767);
    }
    return out;
};

/** Re-encoding MP3 loses quality; caller must show the overwrite / lossless-WAV choice first. */
export const saveAudioMp3 = (id: string, doc: SampleDoc): void => {
    const file = getFileById(id);
    if (!file || file.dataFormat.toLowerCase() !== 'mp3') throw new Error(t('无法以原格式编码此音频'));
    const channels = renderClipsSync(doc);
    const rate = [32000, 44100, 48000].reduce((best, candidate) =>
        Math.abs(candidate - doc.sampleRate) < Math.abs(best - doc.sampleRate) ? candidate : best, 44100);
    // decodeAudioData may resample to the VM's 192 kHz AudioContext; MP3 must use MPEG rates.
    const convert = (samples: Float32Array): Int16Array => {
        if (doc.sampleRate === rate) return pcm16(samples);
        const out = new Float32Array(Math.max(1, Math.round(samples.length * rate / doc.sampleRate)));
        for (let i = 0; i < out.length; i++) {
            const at = i * doc.sampleRate / rate;
            const lo = Math.min(samples.length - 1, Math.floor(at));
            const hi = Math.min(samples.length - 1, lo + 1);
            out[i] = samples[lo] * (1 - (at - lo)) + samples[hi] * (at - lo);
        }
        return pcm16(out);
    };
    const left = convert(channels[0]);
    const right = channels.length > 1 ? convert(channels[1]) : null;
    const encoder = new Mp3Encoder(right ? 2 : 1, rate, 192);
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (let at = 0; at < left.length; at += 1152) {
        const part = right ? encoder.encodeBuffer(left.subarray(at, at + 1152), right.subarray(at, at + 1152)) :
            encoder.encodeBuffer(left.subarray(at, at + 1152));
        if (part.length) { chunks.push(part); length += part.length; }
    }
    const tail = encoder.flush();
    chunks.push(tail); length += tail.length;
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const part of chunks) { bytes.set(part, at); at += part.length; }
    writeFileBytesById(id, bytes);
};

export const saveAudioWav = (id: string, doc: SampleDoc): void => {
    const file = getFileById(id);
    if (!file || file.dataFormat.toLowerCase() !== 'wav') throw new Error(t('无法以原格式编码此音频'));
    writeFileBytesById(id, encodeWav(sampleToBuffer(doc)));
};
