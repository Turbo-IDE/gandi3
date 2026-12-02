import type {Doc, RasterMedia, SceneNode} from '../model/doc';

/**
 * 画布上会动的那些节点现在该画哪一帧。
 *
 *     liveFrame(node.media)        // 渲染位图节点时问：有活画面就画它，没有画 node.image
 *     advanceMedia(now)            // 画布每帧叫一次：到点的换帧
 *     mediaRevision()              // 换过帧就 +1，画布比着它决定要不要重烤文档层
 *
 * 播放器按 `media.bytes` 这个数组对象认身份（文档是不可变的，同一段媒体在撤销、切造型之间
 * 一直是同一个数组），所以同一张造型开在两块画板里用的是同一个播放器，进度也是同一个。
 * 没人画它超过几秒就关掉：ImageDecoder 和 <video> 都得手动释放，不能等垃圾回收。
 *
 * GIF 用浏览器的 ImageDecoder 按需解码，手里只留当前帧和下一帧；没有它的浏览器整张解开
 * （gifuct，和帧编辑用的是同一个解码器）。视频是一个不进文档的静音 <video>。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Player {
    lastUsed: number;
    frame: () => CanvasImageSource | null;
    /** 到点就换帧；换了返回 true。 */
    tick: (now: number) => boolean;
    close: () => void;
}

/** 这么久没人画就关掉。 */
const IDLE_MS = 4000;
/** GIF 里写 0 或者小得不像话的帧延时，浏览器都按 100 毫秒放。 */
const gifDelay = (ms: number): number => (ms > 10 ? ms : 100);

const players = new Map<Uint8Array, Player>();
let revision = 0;
let paused = false;

const gifPlayer = (bytes: Uint8Array): Player => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let ready = false;
    let closed = false;
    let fresh = false;
    let count = 0;
    let index = 0;
    let until: number | null = null;
    let duration = 100;
    /**
     * 一帧解好的画面。`draw` 把它画到上面那张画布上并放掉；没用上就得 `drop` ——
     * ImageDecoder 给的是 VideoFrame，要手动关，等垃圾回收的话浏览器会一直占着它的显存。
     */
    interface Decoded {draw: () => void; drop: () => void; durationMs: number}
    /** 下一帧：解好了等着到点。 */
    let next: (Decoded & {index: number}) | null = null;
    let loading = false;
    let fetchFrame: (at: number) => Promise<Decoded> = () => Promise.reject(new Error('closed'));
    let release: () => void = () => undefined;

    const preload = (): void => {
        if (closed || loading || next || count < 2) {
            return;
        }
        const at = (index + 1) % count;
        loading = true;
        fetchFrame(at).then(got => {
            loading = false;
            if (closed) {
                got.drop();
            } else {
                next = {index: at, ...got};
            }
        }, () => {
            loading = false;
        });
    };
    const show = (at: number, got: Decoded): void => {
        got.draw();
        index = at;
        duration = got.durationMs;
        ready = true;
        fresh = true;
    };

    const Decoder = (globalThis as Any).ImageDecoder;
    if (typeof Decoder === 'function') {
        const decoder = new Decoder({data: bytes, type: 'image/gif'});
        release = () => decoder.close?.();
        fetchFrame = at => decoder.decode({frameIndex: at}).then((result: Any) => {
            const image = result.image;
            return {
                durationMs: gifDelay((image.duration || 0) / 1000),
                drop: () => image.close?.(),
                draw: () => {
                    if (canvas.width !== image.displayWidth || canvas.height !== image.displayHeight) {
                        canvas.width = image.displayWidth;
                        canvas.height = image.displayHeight;
                    }
                    ctx?.clearRect(0, 0, canvas.width, canvas.height);
                    ctx?.drawImage(image, 0, 0);
                    image.close?.();
                }
            };
        });
        decoder.tracks.ready.then(() => decoder.completed).then(() => {
            count = decoder.tracks.selectedTrack?.frameCount ?? 0;
            return fetchFrame(0);
        }).then((got: Decoded) => {
            if (closed) {
                got.drop();
            } else {
                show(0, got);
                preload();
            }
        }).catch(() => undefined);
    } else {
        // 没有 ImageDecoder：整张解开。帧多的大图会吃内存，但这条路只有老浏览器才走。
        // 解码器用到才取：渲染模块不该为了这条兜底的路一上来就背着它。
        void import('@/files/gifFrames').then(({decodeGif}) => {
            if (closed) {
                return;
            }
            const doc = decodeGif(bytes);
            count = doc.frames.length;
            canvas.width = doc.width;
            canvas.height = doc.height;
            fetchFrame = at => Promise.resolve({
                durationMs: gifDelay(doc.frames[at].delayMs),
                drop: () => undefined,
                draw: () => ctx?.putImageData(doc.frames[at].image, 0, 0)
            });
            return fetchFrame(0).then(got => {
                show(0, got);
                preload();
            });
        }).catch(() => {
            // 解不开：一直画 node.image 那张替身
        });
    }

    return {
        lastUsed: performance.now(),
        frame: () => (ready ? canvas : null),
        tick: now => {
            if (!ready) {
                return false;
            }
            let changed = false;
            if (fresh) {
                fresh = false;
                changed = true;
            }
            if (until === null) {
                until = now + duration;
            }
            if (paused) {
                until = now + duration;
                return changed;
            }
            if (now >= until && next) {
                const late = now - until;
                const got = next;
                next = null;
                show(got.index, got);
                fresh = false;
                // 落后太多（标签页切走过）就从这一帧重新计时，不逐帧追
                until = late > 250 ? now + duration : until + duration;
                changed = true;
                preload();
            } else if (now >= until) {
                preload();
            }
            return changed;
        },
        close: () => {
            closed = true;
            next?.drop();
            next = null;
            release();
        }
    };
};

const videoPlayer = (bytes: Uint8Array, mime: string): Player => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type: mime}));
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    let closed = false;
    let fresh = false;
    let last = -1;
    const hasCallback = typeof (video as Any).requestVideoFrameCallback === 'function';
    const onFrame = (): void => {
        if (closed) {
            return;
        }
        fresh = true;
        (video as Any).requestVideoFrameCallback(onFrame);
    };
    if (hasCallback) {
        (video as Any).requestVideoFrameCallback(onFrame);
    }
    video.addEventListener('loadeddata', () => {
        fresh = true;
    });
    video.src = url;
    return {
        lastUsed: performance.now(),
        frame: () => (video.readyState >= 2 ? video : null),
        tick: () => {
            if (video.readyState < 2) {
                return false;
            }
            if (paused && !video.paused) {
                video.pause();
            } else if (!paused && video.paused) {
                void video.play().catch(() => undefined);
            }
            if (!hasCallback && video.currentTime !== last) {
                fresh = true;
            }
            if (!fresh) {
                return false;
            }
            fresh = false;
            last = video.currentTime;
            return true;
        },
        close: () => {
            closed = true;
            video.pause();
            video.removeAttribute('src');
            video.load();
            URL.revokeObjectURL(url);
        }
    };
};

const mimeOf = (media: RasterMedia): string =>
    (media.kind === 'gif' ? 'image/gif' : media.format === 'webm' ? 'video/webm' : 'video/mp4');

const playerOf = (media: RasterMedia): Player => {
    let player = players.get(media.bytes);
    if (!player) {
        player = media.kind === 'gif' ? gifPlayer(media.bytes) : videoPlayer(media.bytes, mimeOf(media));
        players.set(media.bytes, player);
    }
    player.lastUsed = performance.now();
    return player;
};

/** 这段媒体现在的画面；还没准备好（或者解不开）是 null，调用方画替身。 */
export const liveFrame = (media: RasterMedia): CanvasImageSource | null => playerOf(media).frame();

/**
 * 画布每帧报一次「我这份文档里有这些」：它们的播放器就一直留着。
 * 光靠「被画到」续命不够 —— 暂停着、或者第一帧还没解出来时没人重画，播放器会被当成没人要的关掉。
 */
export const keepMedia = (list: readonly RasterMedia[]): void => {
    for (const media of list) {
        playerOf(media);
    }
};

const listed = new WeakMap<Doc, RasterMedia[]>();

/** 这份文档里所有会动的节点带的媒体（文档不可变，算一次记着）。没有就是空数组。 */
export const mediaIn = (doc: Doc): RasterMedia[] => {
    let list = listed.get(doc);
    if (!list) {
        list = [];
        const walk = (nodes: readonly SceneNode[]): void => {
            for (const node of nodes) {
                if (node.kind === 'raster' && node.media) {
                    (list as RasterMedia[]).push(node.media);
                } else if (node.kind === 'group') {
                    walk(node.children);
                }
            }
        };
        walk(doc.children);
        listed.set(doc, list);
    }
    return list;
};

/** 画布每帧叫一次。同一时刻叫几次（几块画板）只有第一次会真的换帧，别的看 mediaRevision。 */
export const advanceMedia = (now: number): void => {
    let changed = false;
    for (const [bytes, player] of players) {
        if (now - player.lastUsed > IDLE_MS) {
            player.close();
            players.delete(bytes);
            continue;
        }
        if (player.tick(now)) {
            changed = true;
        }
    }
    if (changed) {
        revision++;
    }
};

/** 有画面换过就变。 */
export const mediaRevision = (): number => revision;

/** 画板上的动图 / 视频放还是停（帧编辑时停下，免得旁边一直在动）。 */
export const setMediaPaused = (on: boolean): void => {
    paused = on;
};

export const mediaPaused = (): boolean => paused;
