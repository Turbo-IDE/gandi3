import {engine} from '@/vm/engine';
import {t} from '@/i18n';

/**
 * Recording the stage to a video file.
 *
 * The picture comes from the stage canvas' own stream and the sound from the
 * audio engine's output, mixed into one MediaRecorder.  2.0 goes further and
 * paints the monitors into the frames as well; that needs the readouts drawn
 * into a canvas rather than laid over it, so for now a recording is what the
 * renderer draws -- sprites, pen and backdrop -- with the project's sound.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let recorder: MediaRecorder | null = null;
let chunks: Blob[] = [];
let tapped: {node: Any; destination: MediaStreamAudioDestinationNode} | null = null;
/** What went wrong while recording, if anything did. */
let failure: Error | null = null;

export const isRecording = (): boolean => recorder?.state === 'recording';

const pickType = (): string => {
    const wanted = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    return wanted.find(type => MediaRecorder.isTypeSupported(type)) ?? '';
};

/**
 * Start recording.  Throws if the stage is not on screen or the browser has no
 * MediaRecorder, both of which are worth saying out loud rather than failing
 * quietly.
 */
export const startRecording = (fps = 30): void => {
    if (isRecording()) {
        return;
    }
    const canvas = document.querySelector('canvas.stage-canvas') as HTMLCanvasElement | null;
    if (!canvas) {
        throw new Error(t('舞台尚未就绪'));
    }
    if (typeof MediaRecorder === 'undefined') {
        throw new Error(t('当前浏览器不支持录制'));
    }
    const stream = canvas.captureStream(fps);

    // The audio engine plays into its own node; tapping it means adding a
    // second destination, not moving the first, or the sound would stop
    // coming out of the speakers while recording.
    const audio = engine.vm.runtime.audioEngine;
    const context = audio?.audioContext;
    if (context && audio?.inputNode) {
        const destination = context.createMediaStreamDestination();
        audio.inputNode.connect(destination);
        tapped = {node: audio.inputNode, destination};
        for (const track of destination.stream.getAudioTracks()) {
            stream.addTrack(track);
        }
    }

    chunks = [];
    recorder = new MediaRecorder(stream, {mimeType: pickType()});
    recorder.ondataavailable = e => {
        if (e.data.size > 0) {
            chunks.push(e.data);
        }
    };
    // A recording can fail after it has started -- some browsers stop encoding
    // when the canvas it is capturing changes resolution.  Kept so whoever
    // asked can be told rather than being left with a red button and a file
    // that stopped growing.
    recorder.onerror = event => {
        failure = (event as Any).error instanceof Error ?
            (event as Any).error :
            new Error(t('录制已中断'));
    };
    failure = null;
    recorder.start(200);
};

/** Stop, and hand back the recording as a file the browser will download. */
export const stopRecording = (name: string): Promise<void> => new Promise((resolve, reject) => {
    const live = recorder;
    if (!live) {
        resolve();
        return;
    }
    live.onstop = () => {
        recorder = null;
        if (tapped) {
            try {
                tapped.node.disconnect(tapped.destination);
            } catch {
                // Already disconnected, which is the state we wanted anyway.
            }
            tapped = null;
        }
        const blob = new Blob(chunks, {type: live.mimeType || 'video/webm'});
        chunks = [];
        const went = failure;
        failure = null;
        if (blob.size === 0) {
            reject(went ?? new Error(t('未录制到画面')));
            return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${name || t('录制')}.webm`;
        document.body.appendChild(link);
        link.click();
        window.setTimeout(() => {
            link.remove();
            URL.revokeObjectURL(url);
        }, 10000);
        if (went) {
            // What there is has been saved -- throwing it away would help
            // nobody -- but it stopped partway and saying so is the point.
            reject(new Error(t('{message}，仅录制了部分内容', {message: went.message})));
            return;
        }
        resolve();
    };
    live.stop();
});
