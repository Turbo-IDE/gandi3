import {mimeOf} from './mediaTypes';

/** Test the actual bytes before replacing an editor's current source. Always release decoder resources. */
export const preflightMedia = async (
    bytes: Uint8Array, format: string, kind: 'image' | 'audio' | 'video'
): Promise<void> => {
    if (kind === 'audio') {
        const {ctx} = await import('@/sound2/audio/context');
        await ctx().decodeAudioData(new Uint8Array(bytes).buffer);
        return;
    }
    if (kind === 'image' && format === 'gif') {
        const {decodeGif} = await import('./gifFrames');
        await decodeGif(bytes);
        return;
    }
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mimeOf(format)}));
    try {
        if (kind === 'image') {
            const image = new Image();
            image.src = url;
            await image.decode();
            if (!image.naturalWidth || !image.naturalHeight) throw new Error('Empty image');
        } else {
            const video = document.createElement('video');
            video.preload = 'auto';
            video.muted = true;
            try {
                await new Promise<void>((resolve, reject) => {
                    const timer = window.setTimeout(() => finish(new Error('Video decode timed out')), 15000);
                    const finish = (error?: Error): void => {
                        window.clearTimeout(timer);
                        video.onloadeddata = null;
                        video.onerror = null;
                        if (error) reject(error); else resolve();
                    };
                    video.onloadeddata = () => video.videoWidth && video.videoHeight
                        ? finish() : finish(new Error('Empty video'));
                    video.onerror = () => finish(new Error(video.error?.message || 'Video decode failed'));
                    video.src = url;
                    video.load();
                });
            } finally {
                video.removeAttribute('src');
                video.load();
            }
        }
    } finally {
        URL.revokeObjectURL(url);
    }
};
