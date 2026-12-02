import type {GifDocument} from '@/files/gifFrames';
import {t} from '@/i18n';
import {withWebmDuration} from './webmDuration';

const mimeTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
export const canExportGifWebm = (): boolean =>
    typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    mimeTypes.some(mime => MediaRecorder.isTypeSupported(mime));

/** WebM has no GIF loop flag. Infinite GIFs export one cycle; finite repeats are materialized. */
export const gifWebmTiming = (doc: GifDocument): {passes: number; delays: number[]} => {
    if (!doc.frames.length || !Number.isInteger(doc.repeat) || doc.repeat < -1) throw new Error(t('GIF 没有可用的帧'));
    const delays = doc.frames.map(frame => {
        if (!Number.isFinite(frame.delayMs) || frame.delayMs < 10) throw new Error(t('GIF 帧延时无效'));
        return frame.delayMs;
    });
    return {passes: doc.repeat > 0 ? doc.repeat + 1 : 1, delays};
};

const waitUntil = (deadline: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = (): void => { window.clearTimeout(timer); reject(signal.reason); };
    const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, Math.max(0, deadline - performance.now()));
    signal.addEventListener('abort', abort, {once: true});
});

/** A header-only MediaRecorder result is not a video, even if Duration can be patched. */
const hasVideoBlock = (bytes: Uint8Array): boolean => {
    const scan = (start: number, limit: number, depth: number): boolean => {
        for (let at = start; at < limit;) {
            let iw = 1;
            while (iw <= 4 && !(bytes[at] & (0x80 >> (iw - 1)))) iw++;
            if (iw > 4 || at + iw >= limit) return false;
            let id = 0;
            for (let i = 0; i < iw; i++) id = id * 256 + bytes[at + i];
            const sizeAt = at + iw;
            let sw = 1;
            while (sw <= 8 && !(bytes[sizeAt] & (0x80 >> (sw - 1)))) sw++;
            if (sw > 8 || sizeAt + sw > limit) return false;
            let size = bytes[sizeAt] & (0xff >> sw);
            let unknown = size === (0xff >> sw);
            for (let i = 1; i < sw; i++) { size = size * 256 + bytes[sizeAt + i]; unknown = unknown && bytes[sizeAt + i] === 255; }
            const body = sizeAt + sw;
            const end = unknown ? limit : body + size;
            if (end > limit || end < body || (!unknown && !Number.isSafeInteger(size))) return false;
            if ((id === 0xa3 || id === 0xa1) && depth >= 2 && end - body >= 4) return true;
            if ((id === 0x18538067 || id === 0x1f43b675 || id === 0xa0) && scan(body, end, depth + 1)) return true;
            at = end;
        }
        return false;
    };
    return scan(0, bytes.length, 0);
};

const recordAttempt = async (doc: GifDocument, passes: number, delays: number[], mimeType: string, signal: AbortSignal): Promise<Blob> => {
    const canvas = document.createElement('canvas');
    canvas.width = doc.width; canvas.height = doc.height;
    const ctx = canvas.getContext('2d');
    const layer = document.createElement('canvas');
    layer.width = doc.width; layer.height = doc.height;
    const pixels = layer.getContext('2d');
    if (!ctx || !pixels) throw new Error(t('无法读取 GIF 画布'));
    const paint = (at: number): void => {
        pixels.putImageData(doc.frames[at].image, 0, 0);
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, doc.width, doc.height); ctx.drawImage(layer, 0, 0);
    };
    // Prime the track before starting its encoder, particularly on a cold browser launch.
    paint(0);
    const stream = canvas.captureStream(0);
    const recording = new AbortController();
    const abort = (): void => recording.abort(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) recording.abort(signal.reason);
    let recorder: MediaRecorder | null = null;
    try {
        const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
        if (!track || typeof track.requestFrame !== 'function') throw new Error(t('当前浏览器不支持导出 WebM'));
        recorder = new MediaRecorder(stream, {mimeType});
        const chunks: BlobPart[] = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = event => {
            const cause = (event as Event & {error?: DOMException}).error;
            recording.abort(cause ?? new Error(t('WebM 导出失败')));
        };
        const started = new Promise<void>((resolve, reject) => {
            const interrupted = (): void => { window.clearTimeout(timer); recorder!.onstart = null; reject(recording.signal.reason); };
            const timer = window.setTimeout(() => recording.abort(new Error('WebM recorder start timed out')), 5000);
            recorder!.onstart = () => { window.clearTimeout(timer); recording.signal.removeEventListener('abort', interrupted); resolve(); };
            recording.signal.addEventListener('abort', interrupted, {once: true});
            if (recording.signal.aborted) interrupted();
        });
        try { recorder.start(); } catch (error) { recording.abort(error); }
        await started;
        let deadline = performance.now();
        for (let pass = 0; pass < passes; pass++) {
            for (let at = 0; at < doc.frames.length; at++) {
                if (recording.signal.aborted) throw recording.signal.reason;
                paint(at); track.requestFrame();
                // Startup/painting work must never collapse short frames into a catch-up burst.
                deadline = Math.max(deadline, performance.now()) + delays[at];
                // eslint-disable-next-line no-await-in-loop
                await waitUntil(deadline, recording.signal);
            }
        }
        paint(doc.frames.length - 1); track.requestFrame();
        await waitUntil(performance.now() + 40, recording.signal);
        const stopped = new Promise<void>((resolve, reject) => {
            const interrupted = (): void => { window.clearTimeout(timer); recorder!.onstop = null; reject(recording.signal.reason); };
            const timer = window.setTimeout(() => recording.abort(new Error('WebM recorder stop timed out')), 5000);
            recorder!.onstop = () => { window.clearTimeout(timer); recording.signal.removeEventListener('abort', interrupted); resolve(); };
            recording.signal.addEventListener('abort', interrupted, {once: true});
            if (recording.signal.aborted) interrupted();
        });
        try { recorder.stop(); } catch (error) { recording.abort(error); }
        await stopped;
        if (recording.signal.aborted) throw recording.signal.reason;
        const recorded = new Blob(chunks, {type: 'video/webm'});
        if (!recorded.size || !hasVideoBlock(new Uint8Array(await recorded.arrayBuffer()))) {
            throw new Error(t('WebM 没有录制到画面'));
        }
        const blob = await withWebmDuration(recorded, delays.reduce((sum, delay) => sum + delay, 0) * passes);
        if (recording.signal.aborted) throw recording.signal.reason;
        return blob;
    } finally {
        signal.removeEventListener('abort', abort);
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        stream.getTracks().forEach(track => track.stop());
    }
};

/** Record an immutable edited snapshot; retry a different supported encoder after cold-start failure. */
export const recordGifWebm = async (doc: GifDocument, signal: AbortSignal): Promise<Blob> => {
    if (!canExportGifWebm()) throw new Error(t('当前浏览器不支持导出 WebM'));
    const {passes, delays} = gifWebmTiming(doc);
    if (signal.aborted) throw signal.reason;
    if (!Number.isInteger(doc.width) || !Number.isInteger(doc.height) || doc.width <= 0 || doc.height <= 0 ||
        doc.frames.some(frame => frame.image.width !== doc.width || frame.image.height !== doc.height)) {
        throw new Error(t('GIF 帧尺寸不一致'));
    }
    let failure: unknown;
    for (const mimeType of mimeTypes.filter(mime => MediaRecorder.isTypeSupported(mime))) {
        if (signal.aborted) throw signal.reason;
        try { return await recordAttempt(doc, passes, delays, mimeType, signal); }
        catch (error) { if (signal.aborted) throw signal.reason; failure = error; }
    }
    const detail = failure instanceof Error ? failure.message : String(failure);
    throw new Error(t('WebM 导出失败：{detail}', {detail}));
};
