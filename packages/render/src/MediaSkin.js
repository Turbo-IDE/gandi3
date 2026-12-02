const twgl = require('twgl.js');

const Skin = require('./Skin');
const log = require('./util/log');
const {serializeSvgToString} = require('scratch-svg-renderer');

/**
 * 会动的造型：GIF 动图、视频。
 *
 * 和位图皮肤的区别只有一条：画面每隔一会儿换一张。换的时候**只换纹理**——不重算轮廓、
 * 不发 WasAltered。位图皮肤那条路（setBitmap）每换一次要整图回读算轮廓，还会让穿着它的
 * 每个角色重算变换和凸包、碰撞备忘全部作废；一秒几十次，几百个克隆体，谁也受不了。
 * 所以这里：
 *
 *   - 轮廓拖到真有人问「碰到了吗」时才取（updateSilhouette），而且只在画面换过之后才重取；
 *   - 凸包直接给整张画面的矩形（getConvexHullPoints），不跟着每一帧的透明区变；
 *   - 只有尺寸、旋转中心、「第一帧到了」这三件事才发 WasAltered。
 *
 * 时间不归渲染器管（它没有时钟，画面不脏就不画）：RenderWebGL.draw() 每次进来、在「不脏就
 * 早退」之前问一遍 tick(now)，换了画面就返回 true，渲染器据此把自己标脏。没有角色穿着、或者
 * 穿着的都隐藏时不推进：GIF 不解码，视频暂停。同一张造型的所有克隆体共用这一张皮肤，播放进度
 * 是同一个。
 *
 * 还有第三种来源：一张矢量造型里嵌着动图或视频（造型编辑器里把它们和别的图形画在一起，或者
 * 缩过转过）。这时皮肤的画面是「静止的图形 + 几段各自在放的媒体」每帧合在一张画布上的结果，
 * 见 CompositePlayer。渲染器在 createSVGSkin / updateSVGSkin 里认出这种 SVG，交给这里。
 *
 * GIF 用浏览器的 ImageDecoder 按需解码，内存里只留当前帧和下一帧；一张 480×360 的动图
 * 一百帧全摊开是 69 MB，不能预先解完。没有 ImageDecoder 的浏览器用宿主给的解码器
 * （renderer.mediaDecoders.gif），连那个也没有就只显示第一帧。
 */

/** GIF 里写 0 或者小得不像话的帧延时，浏览器都按 100 毫秒放。 */
const gifDelay = ms => (ms > 10 ? ms : 100);

/** 落后这么多毫秒就不逐帧追了，从当前这一帧重新计时（标签页切走、角色隐藏之后回来）。 */
const RESYNC_AFTER = 250;

/** 轮廓的长边最多这么多像素。碰撞用不着 1080p，整图回读却是按面积算钱的。 */
const SILHOUETTE_MAX = 512;

let scratchCanvas = null;
const scratch2d = (width, height) => {
    if (!scratchCanvas) {
        scratchCanvas = document.createElement('canvas');
    }
    scratchCanvas.width = width;
    scratchCanvas.height = height;
    return scratchCanvas.getContext('2d', {willReadFrequently: true});
};

/**
 * 从 GIF 头里读画面尺寸（逻辑屏幕描述，小端 16 位），不解码。
 * @param {Uint8Array} bytes GIF 文件。
 * @returns {?Array<number>} [宽, 高]；不是 GIF 就是 null。
 */
const gifSize = bytes => {
    if (!bytes || bytes.length < 10 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) {
        return null;
    }
    return [bytes[6] | (bytes[7] << 8), bytes[8] | (bytes[9] << 8)];
};

/**
 * 一串帧，按各自的时长轮着放。帧从哪来由 `decode(i)` 决定（ImageDecoder 现解，或者一个现成的数组）。
 */
class FramePlayer {
    /**
     * @param {object} source 帧的来源。
     * @param {number} source.count 帧数。
     * @param {number} [source.repeat] 放完一遍之后再放几遍；不给或 Infinity 是一直循环。
     * @param {function(number): Promise<{image: *, durationMs: number, close: ?function}>} source.decode 取第 i 帧。
     * @param {?function} source.close 整个来源用完了。
     */
    constructor (source) {
        this.source = source;
        this.index = 0;
        this.current = null;
        this.next = null;
        this.until = null;
        this.loops = 0;
        this.fresh = false;
        this.playing = true;
        this.closed = false;
        this._load(0, true);
    }

    get repeat () {
        const repeat = this.source.repeat;
        return typeof repeat === 'number' && isFinite(repeat) ? repeat : Infinity;
    }

    _load (index, asCurrent) {
        const slot = {index, frame: null};
        if (!asCurrent) this.next = slot;
        this.source.decode(index).then(frame => {
            if (this.closed || (!asCurrent && this.next !== slot)) {
                if (frame.close) frame.close();
                return;
            }
            if (asCurrent) {
                if (this.current && this.current.close) this.current.close();
                this.current = frame;
                this.index = index;
                this.until = null;
                this.fresh = true;
                this._preload();
            } else {
                slot.frame = frame;
            }
        }, err => {
            log.warn('MediaSkin: frame decode failed', index, err);
            if (!asCurrent && this.next === slot) this.next = null;
        });
    }

    _preload () {
        if (this.source.count < 2) return;
        let index = this.index + 1;
        if (index >= this.source.count) {
            if (this.loops >= this.repeat) return;
            index = 0;
        }
        this._load(index, false);
    }

    /** 跳到第 i 帧（编辑器、积木用）。 */
    show (index) {
        // 已经解好等着的那一帧用不上了：VideoFrame 要手动放掉，不然浏览器会一直留着它的显存
        if (this.next && this.next.frame && this.next.frame.close) this.next.frame.close();
        this.next = null;
        this.loops = 0;
        this._load(Math.max(0, Math.min(this.source.count - 1, index | 0)), true);
    }

    /** 从第一帧重新放（点绿旗时）。 */
    restart () {
        this.show(0);
    }

    image () {
        return this.current ? this.current.image : null;
    }

    /**
     * @param {number} now 毫秒。
     * @returns {boolean} 画面是不是换了。
     */
    tick (now) {
        if (!this.current) return false;
        let changed = false;
        if (this.fresh) {
            this.fresh = false;
            changed = true;
        }
        if (this.until === null) {
            this.until = now + this.current.durationMs;
        }
        if (!this.playing) {
            // 暂停着：把到点的时刻跟着往后推，恢复时接着这一帧剩下的时间走
            this.until += now - (this._last || now);
            this._last = now;
            return changed;
        }
        this._last = now;
        if (now >= this.until) {
            const next = this.next;
            if (next && next.frame) {
                if (this.current.close) this.current.close();
                if (next.index < this.index) this.loops++;
                this.current = next.frame;
                this.index = next.index;
                this.next = null;
                this.until = now - this.until > RESYNC_AFTER ?
                    now + this.current.durationMs : this.until + this.current.durationMs;
                changed = true;
                this._preload();
            } else if (!next && now - (this._retried || 0) > 500) {
                // 上一次没取成（解码出错），或者放够遍数停在最后一帧了：前者隔半秒再试一次
                this._retried = now;
                if (this.loops < this.repeat || this.index < this.source.count - 1) this._preload();
            }
        }
        return changed;
    }

    /** 没人看了：帧播放器没有要停的东西，回来时按落后太多重新计时。 */
    suspend () {}

    close () {
        this.closed = true;
        if (this.current && this.current.close) this.current.close();
        if (this.next && this.next.frame && this.next.frame.close) this.next.frame.close();
        this.current = this.next = null;
        if (this.source.close) this.source.close();
    }
}

/**
 * 一段视频：一个不进文档的 <video>，静音、循环。有人看就放，没人看就停。
 */
class VideoPlayer {
    /**
     * @param {Uint8Array} bytes 视频文件。
     * @param {string} mime 类型。
     * @param {function(number, number)} onSize 知道画面尺寸了。
     * @param {function(Error)} onError 放不了。
     */
    constructor (bytes, mime, onSize, onError) {
        this.url = URL.createObjectURL(new Blob([bytes], {type: mime}));
        const video = this.video = document.createElement('video');
        // 舞台上的视频默认没有声音：浏览器不让带声音的视频不经点击就自动播放。
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'auto';
        this.fresh = false;
        this.playing = true;
        /** 不循环时放到头了（积木「当视频播放结束」读它）；重新播放、跳转、改成循环都会清掉。 */
        this.ended = false;
        this.closed = false;
        this._lastTime = -1;
        this._starting = false;
        this._onFrame = () => {
            if (this.closed) return;
            this.fresh = true;
            video.requestVideoFrameCallback(this._onFrame);
        };
        video.addEventListener('loadedmetadata', () => {
            if (!this.closed) onSize(video.videoWidth, video.videoHeight);
        });
        video.addEventListener('loadeddata', () => {
            this.fresh = true;
        });
        video.addEventListener('seeked', () => {
            this.fresh = true;
        });
        // 只有不循环的时候才会触发 ended。停在最后一帧，别让 tick 又把它 play() 回开头
        video.addEventListener('ended', () => {
            if (this.closed) return;
            this.playing = false;
            this.ended = true;
        });
        video.addEventListener('error', () => {
            if (!this.closed) onError(new Error(`video cannot be decoded (${mime})`));
        });
        if (typeof video.requestVideoFrameCallback === 'function') {
            this._hasFrameCallback = true;
            video.requestVideoFrameCallback(this._onFrame);
        }
        video.src = this.url;
    }

    image () {
        return this.video.readyState >= 2 ? this.video : null;
    }

    /** 总时长（秒）；元数据还没读到时是 0。 */
    get duration () {
        const duration = this.video.duration;
        return isFinite(duration) ? duration : 0;
    }

    /** 当前播放到第几秒。 */
    get time () {
        return this.video.currentTime || 0;
    }

    /** 从头播放。 */
    restart () {
        this.ended = false;
        this.video.currentTime = 0;
        this.playing = true;
        this.fresh = true;
    }

    /** 接着放；已经放完了就从头来。 */
    resume () {
        if (this.ended) {
            this.restart();
            return;
        }
        this.playing = true;
    }

    pause () {
        this.playing = false;
    }

    /** 停止：回到开头停住。 */
    stop () {
        this.playing = false;
        this.ended = false;
        this.video.currentTime = 0;
        this.fresh = true;
    }

    /**
     * 跳到第几秒（夹在 0 和总时长之间）。
     * @param {number} seconds 秒。
     */
    seek (seconds) {
        const duration = this.duration;
        const to = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
        this.video.currentTime = to;
        // 跳回去的话，放完的状态作废；停在末尾的 ended 照旧由 ended 事件重新置位
        if (!duration || to < duration) this.ended = false;
        this.fresh = true;
    }

    /**
     * 速度倍数；浏览器只认 0.0625 到 16。
     * @param {number} rate 倍数。
     */
    setRate (rate) {
        // 默认速率也改：刚建的 <video> 读文件时会把 playbackRate 重置成默认速率（克隆体抄速度时就是这时候）
        this.video.defaultPlaybackRate = this.video.playbackRate = Math.max(0.0625, Math.min(16, rate));
    }

    /**
     * 循环开关。
     * @param {boolean} on 是否循环。
     */
    setLoop (on) {
        this.video.loop = !!on;
        if (on) this.ended = false;
    }

    tick () {
        const video = this.video;
        if (this.playing && video.paused && !this._starting && video.readyState >= 2) {
            this._starting = true;
            const started = video.play();
            const settle = () => {
                this._starting = false;
            };
            // 带声音的视频在用户还没点过页面时会被浏览器拒播：退成静音再放，画面不能因为声音卡住
            const refused = err => {
                settle();
                if (err && err.name === 'NotAllowedError' && !video.muted) video.muted = true;
            };
            if (started && started.then) started.then(settle, refused); else settle();
        } else if (!this.playing && !video.paused) {
            video.pause();
        }
        if (video.readyState < 2) return false;
        if (!this._hasFrameCallback && video.currentTime !== this._lastTime) {
            this.fresh = true;
        }
        if (!this.fresh) return false;
        this.fresh = false;
        this._lastTime = video.currentTime;
        return true;
    }

    suspend () {
        if (!this.video.paused) this.video.pause();
    }

    close () {
        this.closed = true;
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();
        URL.revokeObjectURL(this.url);
    }
}

/** 合成画布里一个舞台单位画几个像素（和高清位图一样是 2）。 */
const COMPOSITE_SCALE = 2;

/** 合成画布的长边上限：再大的造型按比例少画一些像素。 */
const COMPOSITE_MAX = 2048;

/** 画不出东西的容器：里面的元素不算造型上的图形，切片时原样留着。 */
const NOT_PAINTED = new Set([
    'defs', 'clipPath', 'mask', 'pattern', 'marker', 'symbol', 'linearGradient', 'radialGradient',
    'filter', 'style', 'metadata', 'title', 'desc'
]);

/** 真正落笔的元素（不含只是把别人包起来的 g）。 */
const PAINTED = new Set([
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'image', 'use', 'foreignObject'
]);

const frameCanvases = new WeakMap();

/**
 * 画布的 drawImage 不收 ImageData（老浏览器那条路解出来的帧）：给它垫一张画布，一帧只垫一次。
 * @param {*} image 一帧画面。
 * @returns {*} 能交给 drawImage 的东西。
 */
const drawable = image => {
    if (typeof ImageData !== 'function' || !(image instanceof ImageData)) return image;
    let canvas = frameCanvases.get(image);
    if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext('2d').putImageData(image, 0, 0);
        frameCanvases.set(image, canvas);
    }
    return canvas;
};

/**
 * 元素（连同它自己的 transform）到 SVG 根坐标的矩阵，[a, b, c, d, e, f]。
 * 一项一项乘 transform.baseVal，不用 getCTM：文档没挂进页面，那个量不出来。
 * @param {Element} element 元素。
 * @param {Element} root SVG 根。
 * @returns {Array<number>} 矩阵。
 */
const matrixToRoot = (element, root) => {
    let m = [1, 0, 0, 1, 0, 0];
    for (let node = element; node && node !== root; node = node.parentNode) {
        const list = node.transform && node.transform.baseVal;
        if (!list) continue;
        for (let i = list.numberOfItems - 1; i >= 0; i--) {
            const t = list.getItem(i).matrix;
            m = [
                (t.a * m[0]) + (t.c * m[1]),
                (t.b * m[0]) + (t.d * m[1]),
                (t.a * m[2]) + (t.c * m[3]),
                (t.b * m[2]) + (t.d * m[3]),
                (t.a * m[4]) + (t.c * m[5]) + t.e,
                (t.b * m[4]) + (t.d * m[5]) + t.f
            ];
        }
    }
    return m;
};

/**
 * 元素和它各级祖先写的不透明度乘起来。
 * @param {Element} element 元素。
 * @param {Element} root SVG 根。
 * @returns {number} 0–1。
 */
const opacityToRoot = (element, root) => {
    let opacity = 1;
    for (let node = element; node && node !== root.parentNode; node = node.parentNode) {
        if (!node.getAttribute) break;
        const inline = /(?:^|;)\s*opacity\s*:\s*([^;]+)/i.exec(node.getAttribute('style') || '');
        const value = inline ? inline[1] : node.getAttribute('opacity');
        const number = parseFloat(value);
        if (isFinite(number)) opacity *= Math.max(0, Math.min(1, /%\s*$/.test(value) ? number / 100 : number));
    }
    return opacity;
};

/**
 * data URI 里的字节。
 * @param {?string} uri data URI（base64）。
 * @returns {?{mime: string, bytes: Uint8Array}} 读不出来是 null。
 */
const bytesOfDataURI = uri => {
    const comma = uri ? uri.indexOf(',') : -1;
    if (comma < 0 || uri.slice(0, 5) !== 'data:' || uri.slice(comma - 7, comma) !== ';base64') return null;
    let text;
    try {
        text = atob(uri.slice(comma + 1));
    } catch (e) {
        return null;
    }
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return {mime: uri.slice(5, comma - 7), bytes};
};

/**
 * 一张矢量造型里嵌着动图 / 视频：静止的图形和几段各自在放的媒体，每帧合到一张画布上。
 *
 * 图形按绘制顺序被媒体切成几片（第 i 片是画在第 i 段媒体之前、上一段之后的那些），各栅格化
 * 一次留着；媒体换一帧，就把「片 0、媒体 0、片 1、媒体 1 …… 最后一片」依次画一遍。
 * 媒体按它在造型里的位置、缩放、旋转、不透明度画；套在它外面的滤镜、蒙版、混合模式不作用到它上面。
 */
class CompositePlayer {
    /**
     * @param {object} plan 怎么合。
     * @param {number} plan.width 画布宽（像素）。
     * @param {number} plan.height 画布高（像素）。
     * @param {Array<number>} plan.view 画布像素 = 造型坐标经过这个矩阵 [a, b, c, d, e, f]。
     * @param {Array<Promise<?HTMLImageElement>>} plan.slabs 各片图形；空的那片是 null。比媒体多一片。
     * @param {Array<object>} plan.layers 各段媒体：{open: () => Promise<player>, matrix, x, y, width, height, opacity}。
     */
    constructor (plan) {
        this.canvas = document.createElement('canvas');
        this.canvas.width = plan.width;
        this.canvas.height = plan.height;
        this.ctx = this.canvas.getContext('2d');
        this.view = plan.view;
        this.slabs = plan.slabs.map(() => null);
        this.layers = plan.layers.map(layer => Object.assign({player: null}, layer));
        this.playing = true;
        this.closed = false;
        this.dirty = false;
        this.composed = false;
        /**
         * 还有几片图形没画出来。没齐之前不合成：先合出一张「只有媒体、没有图形」的画面再补上，
         * 舞台上就是闪一下 —— 画板里每改一笔都会换一次内容，那就是一直在闪。
         */
        this.waiting = plan.slabs.length;
        plan.slabs.forEach((loading, index) => {
            loading.then(image => {
                this.waiting--;
                if (this.closed) return;
                this.slabs[index] = image;
                this.dirty = true;
            }, err => {
                this.waiting--;
                this.dirty = true;
                log.warn('MediaSkin: a slice of the costume could not be drawn', err);
            });
        });
        this.layers.forEach(layer => {
            layer.open().then(player => {
                if (this.closed) {
                    player.close();
                    return;
                }
                layer.player = player;
                this.dirty = true;
            }, err => log.warn('MediaSkin: embedded media cannot be played', err));
        });
    }

    image () {
        return this.composed ? this.canvas : null;
    }

    /** 每段媒体都从头放（点绿旗时）。 */
    restart () {
        for (const layer of this.layers) {
            if (layer.player && layer.player.restart) layer.player.restart();
        }
    }

    tick (now) {
        let changed = this.dirty;
        for (const layer of this.layers) {
            if (!layer.player) continue;
            layer.player.playing = this.playing;
            if (layer.player.tick(now)) changed = true;
        }
        if (!changed) return false;
        if (this.waiting > 0) {
            // 媒体已经往前走了一帧，等图形齐了那一次一起画
            this.dirty = true;
            return false;
        }
        this.dirty = false;
        this._compose();
        return true;
    }

    _compose () {
        const ctx = this.ctx;
        const v = this.view;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        for (let i = 0; i < this.slabs.length; i++) {
            const slab = this.slabs[i];
            if (slab) {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.globalAlpha = 1;
                ctx.drawImage(slab, 0, 0, this.canvas.width, this.canvas.height);
            }
            const layer = this.layers[i];
            const frame = layer && layer.player && layer.player.image();
            if (!frame) continue;
            const m = layer.matrix;
            // 画布 = view × 元素到根的矩阵
            ctx.setTransform(
                (v[0] * m[0]) + (v[2] * m[1]),
                (v[1] * m[0]) + (v[3] * m[1]),
                (v[0] * m[2]) + (v[2] * m[3]),
                (v[1] * m[2]) + (v[3] * m[3]),
                (v[0] * m[4]) + (v[2] * m[5]) + v[4],
                (v[1] * m[4]) + (v[3] * m[5]) + v[5]
            );
            ctx.globalAlpha = layer.opacity;
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(drawable(frame), layer.x, layer.y, layer.width, layer.height);
        }
        this.composed = true;
    }

    suspend () {
        for (const layer of this.layers) {
            if (layer.player) layer.player.suspend();
        }
    }

    /**
     * 把正在放的各段媒体交出去（按它们的来源记），自己不再管它们。
     * 造型在画板里边改边推上舞台，每推一次都是一份新的 SVG；同一段媒体应该接着放，
     * 而不是每挪一下鼠标就从头解一遍、视频跳回第一帧。
     * @returns {Map<string, object>} 来源 → 播放器。
     */
    release () {
        const players = new Map();
        for (const layer of this.layers) {
            if (layer.player && layer.key && !players.has(layer.key)) {
                players.set(layer.key, layer.player);
                layer.player = null;
            }
        }
        return players;
    }

    close () {
        this.closed = true;
        for (const layer of this.layers) {
            if (layer.player) layer.player.close();
            layer.player = null;
        }
    }
}

class MediaSkin extends Skin {
    /**
     * @extends Skin
     * @param {!int} id - The ID for this Skin.
     * @param {!RenderWebGL} renderer - The renderer which will use this skin.
     */
    constructor (id, renderer) {
        super(id);

        /** @type {!RenderWebGL} */
        this._renderer = renderer;

        /** @type {number} 一个舞台单位里有几个像素 */
        this._costumeResolution = 1;

        /** @type {Array<int>} 画面的像素尺寸；视频要等读到元数据才知道 */
        this._textureSize = [0, 0];

        /** @type {?string} 'gif' | 'video' | 'frames' */
        this._kind = null;

        /** @type {?(FramePlayer|VideoPlayer)} */
        this._player = null;

        /** 换一次内容加一：还在路上的旧解码回来时认得出自己过期了 */
        this._generation = 0;

        /** 纹理里有没有画面（没有就画那张透明的空图） */
        this._hasFrame = false;

        /** 上下文恢复之后纹理没了，下一次 tick 要把当前画面再传一遍 */
        this._needUpload = false;

        /** 画面换过、轮廓还没跟上 */
        this._silhouetteStale = false;

        /** 旋转中心是不是调用方给的（不是就跟着尺寸取画面中心） */
        this._centerGiven = false;

        this._ready = Promise.resolve({width: 0, height: 0});

        /** 视频的来源：给角色另开一份播放器（createMediaInstance）时照它再建一个 */
        this._videoSource = null;

        /**
         * 是不是某个角色自己的那一份（见 RenderWebGL.createMediaInstance）。它在角色穿着时一直放，
         * 角色隐藏了也照放：声音不能因为角色藏起来就断。
         */
        this.instance = false;

        if (typeof ImageData === 'function') {
            // 第一帧到之前画一张透明的空图
            this.setEmptyImageData();
        }
    }

    dispose () {
        this._generation++;
        if (this._player) {
            this._player.close();
            this._player = null;
        }
        if (this._texture) {
            this._renderer.gl.deleteTexture(this._texture);
            this._texture = null;
        }
        this._renderer._mediaSkins.delete(this);
        super.dispose();
    }

    restoreContext () {
        super.restoreContext();
        this._needUpload = this._hasFrame;
    }

    get size () {
        return [this._textureSize[0] / this._costumeResolution, this._textureSize[1] / this._costumeResolution];
    }

    /** @returns {?string} 'gif' | 'video' | 'frames' */
    get kind () {
        return this._kind;
    }

    /** @returns {?VideoPlayer} 只有视频才有播放控制；GIF、帧序列、嵌在矢量里的媒体没有。 */
    get videoPlayer () {
        return this._player instanceof VideoPlayer ? this._player : null;
    }

    /**
     * 给积木用的播放控制。
     * @param {string} op 'restart' | 'pause' | 'stop' | 'resume' | 'seek' | 'rate' | 'loop'
     * @param {number|boolean} [value] seek 是秒，rate 是倍数，loop 是真假。
     * @returns {boolean} 有没有生效（不是视频、或者还没加载好就是 false）。
     */
    control (op, value) {
        const player = this.videoPlayer;
        if (!player) return false;
        switch (op) {
        case 'restart': player.restart(); return true;
        case 'pause': player.pause(); return true;
        case 'stop': player.stop(); return true;
        case 'resume': player.resume(); return true;
        case 'seek': player.seek(Number(value) || 0); return true;
        case 'rate': player.setRate(Number(value) || 1); return true;
        case 'loop': player.setLoop(value); return true;
        default: return false;
        }
    }

    /**
     * 回到开头接着放（点绿旗时）。只管共用的那张：角色自己那份由积木管，作品停止时已经放掉了。
     * 不这样的话，编辑器里一直在放的视频，绿旗之后从哪儿开始全看之前放到了哪儿。
     */
    restartPlayback () {
        if (this.instance || !this._player || !this._player.restart) return;
        this._player.restart();
    }

    /**
     * @returns {?{time: number, duration: number, playing: boolean, ended: boolean, loop: boolean, rate: number}}
     *   视频当前的状态；不是视频返回 null。
     */
    info () {
        const player = this.videoPlayer;
        if (!player) return null;
        return {
            time: player.time,
            duration: player.duration,
            playing: player.playing && !player.ended,
            ended: player.ended,
            loop: player.video.loop,
            rate: player.video.playbackRate
        };
    }

    /**
     * 照另一张视频皮肤再开一份播放器：同一段视频，进度、暂停、速度各管各的。
     * 尺寸和旋转中心当场抄过来，画面先借那一张此刻的一帧 —— 新的 <video> 要几十毫秒才解出第一帧，
     * 不借的话角色会闪一下空白。
     * @param {!MediaSkin} base 共用的那张皮肤。
     * @returns {boolean} 开成了没有（base 不是视频就开不成）。
     */
    adoptVideo (base) {
        const source = base._videoSource;
        if (!source) return false;
        this.instance = true;
        const center = base._centerGiven ? base._rotationCenter.slice(0, 2) : null;
        this.setSource(source, base._costumeResolution, center);
        this._setSize(base._textureSize[0], base._textureSize[1], center);
        const image = base._player && base._player.image();
        if (image) this._upload(image);
        return true;
    }

    /** @returns {?HTMLVideoElement} 视频的 <video>（VM 拿它接声音）；不是视频是 null。 */
    get videoElement () {
        const player = this.videoPlayer;
        return player ? player.video : null;
    }

    /** @returns {Promise<{width: number, height: number}>} 画面的像素尺寸；放不了就 reject。 */
    get ready () {
        return this._ready;
    }

    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        return (this._hasFrame && this._texture) || super.getTexture();
    }

    /**
     * 视频一律线性采样；动图多半是像素画，放大时保持硬边，缩小时线性（最近邻缩小会丢行丢列）。
     * @param {Array<number>} scale 屏幕缩放，百分数。
     * @returns {boolean} 是否最近邻。
     */
    useNearest (scale) {
        if (this._kind === 'video' || this._kind === 'svg') return false;
        return Math.max(scale[0], scale[1]) >= 100 * this._costumeResolution;
    }

    /**
     * 凸包就是整张画面：每一帧的透明区都不一样，跟着它变的话「碰到边缘」的结果会逐帧抖。
     * 逐像素的碰撞（碰到角色、碰到颜色）仍然按当前这一帧的像素算，见 updateSilhouette。
     * @returns {Array<Array<number>>} 四个角。
     */
    getConvexHullPoints () {
        const [w, h] = this.size;
        return [[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]];
    }

    /**
     * 换内容。
     * @param {object} source 来源。
     * @param {string} source.kind 'gif'（data 是文件字节）、'video'（同上）、'frames'（现成的帧）。
     * @param {Uint8Array} [source.data] 文件字节。
     * @param {string} [source.mime] 类型。
     * @param {Array<{image: *, delayMs: number}>} [source.frames] kind 为 'frames' 时的帧。
     * @param {number} [source.width] kind 为 'frames' 时的画面宽。
     * @param {number} [source.height] kind 为 'frames' 时的画面高。
     * @param {number} [source.repeat] 放完一遍再放几遍，不给是一直循环。
     * @param {number} [costumeResolution=1] 一个舞台单位里有几个像素。
     * @param {Array<number>} [rotationCenter] 旋转中心（舞台单位）；不给是画面中心。
     * @fires Skin.event:WasAltered
     */
    setSource (source, costumeResolution, rotationCenter) {
        const generation = ++this._generation;
        // 合成造型换成另一份合成造型：还在放的媒体先留着，新的那份里有同一段就接着用
        const kept = source.kind === 'svg' && this._player instanceof CompositePlayer ? this._player.release() : null;
        if (this._player) {
            this._player.close();
            this._player = null;
        }
        this._kind = source.kind;
        this._videoSource = source.kind === 'video' ? source : null;
        this._costumeResolution = costumeResolution || 1;
        this._centerGiven = Boolean(rotationCenter);
        // 合成造型换内容时旧画面先留着（纹理还在），新的合出来再换：不闪
        this._hasFrame = Boolean(kept) && this._hasFrame;
        this._silhouetteStale = false;
        this._renderer._mediaSkins.add(this);

        let settle;
        this._ready = new Promise((resolve, reject) => {
            settle = {resolve, reject};
        });
        // 没人接这个 Promise 时，失败不该变成一条「未处理的拒绝」
        this._ready.catch(() => {});
        const fail = err => {
            if (generation !== this._generation) return;
            log.warn('MediaSkin: cannot play', source.kind, err);
            settle.reject(err instanceof Error ? err : new Error(String(err)));
        };
        const sized = (width, height) => {
            if (generation !== this._generation) return;
            this._setSize(width, height, rotationCenter);
            settle.resolve({width, height});
        };

        if (source.kind === 'svg') {
            this._openSvg(source.svg, rotationCenter, generation, settle, fail, kept);
            if (kept) {
                // 新的那份里没有的：放掉
                for (const player of kept.values()) player.close();
            }
            return;
        }
        if (source.kind === 'video') {
            this._setSize(0, 0, rotationCenter);
            this._player = new VideoPlayer(source.data, source.mime || 'video/mp4', sized, fail);
            return;
        }
        if (source.kind === 'frames') {
            this._setSize(source.width, source.height, rotationCenter);
            this._player = new FramePlayer(MediaSkin._framesSource(source));
            settle.resolve({width: source.width, height: source.height});
            return;
        }
        // GIF：尺寸从文件头就能读到，不用等解码
        const size = gifSize(source.data) || [0, 0];
        this._setSize(size[0], size[1], rotationCenter);
        MediaSkin._openGif(source.data, this._renderer.mediaDecoders && this._renderer.mediaDecoders.gif).then(frames => {
            if (generation !== this._generation) {
                if (frames.close) frames.close();
                return;
            }
            this._player = new FramePlayer(frames);
            if (frames.width && frames.height) {
                sized(frames.width, frames.height);
            } else {
                settle.resolve({width: size[0], height: size[1]});
            }
        }, fail);
    }

    _setSize (width, height, rotationCenter) {
        const same = this._textureSize[0] === width && this._textureSize[1] === height;
        this._textureSize = [width, height];
        const center = rotationCenter || this.calculateRotationCenter();
        const moved = this._rotationCenter[0] !== center[0] || this._rotationCenter[1] !== center[1];
        this._rotationCenter[0] = center[0];
        this._rotationCenter[1] = center[1];
        if (!same || moved) this.emit(Skin.Events.WasAltered);
    }

    static _framesSource (source) {
        const frames = source.frames;
        return {
            count: frames.length,
            repeat: source.repeat,
            decode: index => Promise.resolve({
                image: frames[index].image,
                durationMs: gifDelay(frames[index].delayMs)
            })
        };
    }

    /**
     * @param {Uint8Array} bytes GIF 文件。
     * @param {?function} fallback 宿主给的解码器：bytes => {width, height, repeat, frames}（可以是 Promise）。
     * @returns {Promise<object>} FramePlayer 要的来源。
     */
    static _openGif (bytes, fallback) {
        if (typeof ImageDecoder === 'function') {
            // eslint-disable-next-line no-undef
            const decoder = new ImageDecoder({data: bytes, type: 'image/gif'});
            return decoder.tracks.ready.then(() => decoder.completed).then(() => {
                const track = decoder.tracks.selectedTrack;
                return {
                    count: track.frameCount,
                    // GIF 里没写循环扩展块是「只放一遍」（0），写了 0 是一直循环（Infinity）
                    repeat: track.repetitionCount,
                    decode: index => decoder.decode({frameIndex: index}).then(result => ({
                        image: result.image,
                        // VideoFrame 的时长是微秒
                        durationMs: gifDelay((result.image.duration || 0) / 1000),
                        close: () => result.image.close()
                    })),
                    close: () => decoder.close()
                };
            });
        }
        if (typeof fallback === 'function') {
            return Promise.resolve(fallback(bytes)).then(decoded => Object.assign(
                MediaSkin._framesSource(decoded), {width: decoded.width, height: decoded.height}));
        }
        // 都没有：只显示第一帧
        return createImageBitmap(new Blob([bytes], {type: 'image/gif'})).then(bitmap => ({
            count: 1,
            width: bitmap.width,
            height: bitmap.height,
            decode: () => Promise.resolve({image: bitmap, durationMs: 100})
        }));
    }

    /**
     * 打开一张嵌着动图 / 视频的矢量造型：量尺寸、找出每段媒体，把其余图形按绘制顺序切片。
     * 尺寸和旋转中心当场就定（VM 建完皮肤马上读 size），图形的栅格化和媒体的解码在后面。
     * @param {string} svgText SVG 原文。
     * @param {?Array<number>} rotationCenter 旋转中心（SVG 用户坐标）；不给是画面中心。
     * @param {number} generation 这次 setSource 的代次。
     * @param {{resolve: function, reject: function}} settle ready 的两头。
     * @param {function(Error)} fail 报错。
     * @param {?Map<string, object>} kept 上一份内容里还在放的媒体（来源 → 播放器）；用掉的会从里面拿走。
     */
    _openSvg (svgText, rotationCenter, generation, settle, fail, kept) {
        let root = null;
        try {
            root = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
        } catch (err) {
            root = null;
        }
        if (!root || root.localName !== 'svg') {
            this._setSize(0, 0, rotationCenter);
            fail(new Error('costume is not an SVG'));
            return;
        }
        const box = root.viewBox && root.viewBox.baseVal;
        let x = 0;
        let y = 0;
        let width = parseFloat(root.getAttribute('width')) || 0;
        let height = parseFloat(root.getAttribute('height')) || 0;
        if (box && box.width > 0 && box.height > 0) {
            x = box.x;
            y = box.y;
            width = box.width;
            height = box.height;
        }
        if (!(width > 0) || !(height > 0)) {
            this._setSize(0, 0, rotationCenter);
            fail(new Error('costume has no size'));
            return;
        }
        const scale = Math.min(COMPOSITE_SCALE, COMPOSITE_MAX / Math.max(width, height));
        const pixelWidth = Math.max(1, Math.round(width * scale));
        const pixelHeight = Math.max(1, Math.round(height * scale));
        this._costumeResolution = scale;
        // 和矢量皮肤一样：旋转中心给的是 SVG 用户坐标，要减掉 viewBox 的起点
        this._setSize(width * scale, height * scale, rotationCenter ? [rotationCenter[0] - x, rotationCenter[1] - y] : null);

        // 落笔的元素，按绘制顺序
        const painted = [];
        const collect = node => {
            for (const child of Array.from(node.children)) {
                if (NOT_PAINTED.has(child.localName)) continue;
                if (PAINTED.has(child.localName)) {
                    painted.push(child);
                } else {
                    collect(child);
                }
            }
        };
        collect(root);

        const XLINK = 'http://www.w3.org/1999/xlink';
        const fallback = this._renderer.mediaDecoders && this._renderer.mediaDecoders.gif;
        const number = (element, name) => parseFloat(element.getAttribute(name)) || 0;
        const mediaAt = [];
        const layers = [];
        painted.forEach((element, index) => {
            element.setAttribute('data-g3-paint', String(index));
            if (element.localName !== 'image' || !element.hasAttribute('data-p2-media')) return;
            const format = element.getAttribute('data-p2-media').toLowerCase();
            const href = element.getAttribute('href') || element.getAttributeNS(XLINK, 'href');
            const key = element.getAttribute('data-p2-media-src') || href;
            const playing = kept && kept.get(key);
            const data = playing ? null : bytesOfDataURI(key);
            // 字节读不出来的就当一张普通的静态图，留在它那一片里
            if (!playing && !data) return;
            if (playing) kept.delete(key);
            mediaAt.push(index);
            const bytes = data && data.bytes;
            layers.push({
                key,
                matrix: matrixToRoot(element, root),
                x: number(element, 'x'),
                y: number(element, 'y'),
                width: number(element, 'width'),
                height: number(element, 'height'),
                opacity: opacityToRoot(element, root),
                // eslint-disable-next-line no-nested-ternary
                open: playing ? () => Promise.resolve(playing) : format === 'gif' ?
                    () => MediaSkin._openGif(bytes, fallback).then(frames => new FramePlayer(frames)) :
                    () => new Promise((resolve, reject) => {
                        const player = new VideoPlayer(
                            bytes, format === 'webm' ? 'video/webm' : 'video/mp4', () => resolve(player), reject);
                    })
            });
            // 那几十兆的字节不该跟着每一片再序列化一遍
            element.removeAttribute('data-p2-media-src');
            element.removeAttribute('href');
            element.removeAttributeNS(XLINK, 'href');
        });

        root.setAttribute('width', String(width));
        root.setAttribute('height', String(height));
        if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
        const slabs = [];
        for (let slab = 0; slab <= mediaAt.length; slab++) {
            const after = slab === 0 ? -1 : mediaAt[slab - 1];
            const before = slab === mediaAt.length ? painted.length : mediaAt[slab];
            if (before - after <= 1) {
                slabs.push(Promise.resolve(null));
                continue;
            }
            const clone = root.cloneNode(true);
            for (const element of Array.from(clone.querySelectorAll('[data-g3-paint]'))) {
                const index = Number(element.getAttribute('data-g3-paint'));
                element.removeAttribute('data-g3-paint');
                // 只是不画，结构、变换、裁剪都留着：这一片里剩下的图形才会落在原来的位置上
                if (index <= after || index >= before) element.setAttribute('visibility', 'hidden');
            }
            slabs.push(MediaSkin._rasterizeSvg(clone, pixelWidth, pixelHeight));
        }

        this._player = new CompositePlayer({
            width: pixelWidth,
            height: pixelHeight,
            view: [pixelWidth / width, 0, 0, pixelHeight / height, -x * pixelWidth / width, -y * pixelHeight / height],
            slabs,
            layers
        });
        if (generation === this._generation) settle.resolve({width: pixelWidth, height: pixelHeight});
    }

    /**
     * 把一份 SVG 画成一张固定大小的画布（合成时一遍遍往上贴的就是它，不能每次都让浏览器重排一遍矢量）。
     * @param {SVGSVGElement} svg SVG 根。
     * @param {number} width 像素宽。
     * @param {number} height 像素高。
     * @returns {Promise<HTMLCanvasElement>} 画好的画布。
     */
    static _rasterizeSvg (svg, width, height) {
        let text;
        try {
            // 带上文字用到的字体，和矢量皮肤一样
            text = serializeSvgToString(svg, true);
        } catch (err) {
            text = new XMLSerializer().serializeToString(svg);
        }
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(new Blob([text], {type: 'image/svg+xml'}));
            const image = new Image();
            image.onload = () => {
                URL.revokeObjectURL(url);
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                canvas.getContext('2d').drawImage(image, 0, 0, width, height);
                resolve(canvas);
            };
            image.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error('costume slice failed to load'));
            };
            image.src = url;
        });
    }

    /** @returns {boolean} 有没有哪个看得见的角色正穿着这张皮肤。 */
    _shown () {
        if (this.instance) return this._alteredDrawables.size !== 0;
        for (const drawable of this._alteredDrawables) {
            if (drawable.getVisible()) return true;
        }
        return false;
    }

    /**
     * 渲染器每次 draw() 进来问一遍：到点了就换画面。
     * @param {number} now 毫秒（performance.now）。
     * @returns {boolean} 画面换了，舞台要重画。
     */
    tick (now) {
        const player = this._player;
        if (!player) return false;
        if (!this._shown()) {
            player.suspend();
            return false;
        }
        const changed = player.tick(now);
        if (!changed && !this._needUpload) return false;
        const image = player.image();
        if (!image) return false;
        this._upload(image);
        return true;
    }

    _upload (image) {
        const gl = this._renderer.gl;
        if (!this._texture) {
            this._texture = twgl.createTexture(gl, {auto: false, wrap: gl.CLAMP_TO_EDGE});
        }
        gl.bindTexture(gl.TEXTURE_2D, this._texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        // 混合用的是预乘 alpha，和别的皮肤一样
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        this._needUpload = false;
        this._silhouetteStale = true;
        if (!this._hasFrame) {
            // 第一帧：从透明的空图换成真的画面，穿着它的角色要知道（凸包、边界都跟着有了）
            this._hasFrame = true;
            this.emit(Skin.Events.WasAltered);
        }
    }

    /**
     * 有人要逐像素地问了（碰到角色、碰到颜色）：画面换过就把当前这一帧读回来。
     */
    updateSilhouette () {
        if (!this._silhouetteStale) return;
        const image = this._player && this._player.image();
        if (!image) return;
        this._silhouetteStale = false;
        if (typeof ImageData === 'function' && image instanceof ImageData) {
            this._silhouette.update(image);
            return;
        }
        const [width, height] = this._textureSize;
        if (!width || !height) return;
        const k = Math.min(1, SILHOUETTE_MAX / Math.max(width, height));
        const w = Math.max(1, Math.round(width * k));
        const h = Math.max(1, Math.round(height * k));
        const ctx = scratch2d(w, h);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(image, 0, 0, w, h);
        this._silhouette.update(ctx.getImageData(0, 0, w, h));
    }

    /**
     * 一张海报帧：当前画面缩到 maxSize 以内的 PNG。视频没法塞进 <img>，缩略图要的是这个。
     * 不用等有角色穿上它：视频读到第一帧、动图解出第一帧就能给。
     * @param {number} [maxSize=320] 长边最多多少像素。
     * @returns {Promise<string>} data URI；放不了就 reject。
     */
    poster (maxSize = 320) {
        const generation = this._generation;
        return this._ready.then(() => new Promise((resolve, reject) => {
            const started = Date.now();
            const attempt = () => {
                if (generation !== this._generation) {
                    reject(new Error('media skin changed'));
                    return;
                }
                const image = this._player && this._player.image();
                const [width, height] = this._textureSize;
                if (!image || !width || !height) {
                    if (Date.now() - started > 15000) {
                        reject(new Error('media skin has no frame'));
                    } else {
                        setTimeout(attempt, 30);
                    }
                    return;
                }
                const k = Math.min(1, maxSize / Math.max(width, height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(width * k));
                canvas.height = Math.max(1, Math.round(height * k));
                const ctx = canvas.getContext('2d');
                if (typeof ImageData === 'function' && image instanceof ImageData) {
                    const full = document.createElement('canvas');
                    full.width = width;
                    full.height = height;
                    full.getContext('2d').putImageData(image, 0, 0);
                    ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
                } else {
                    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                }
                resolve(canvas.toDataURL('image/png'));
            };
            attempt();
        }));
    }

    /* ---- 播放控制：编辑器和积木用 ---- */

    /** @param {boolean} playing 放还是停。 */
    setPlaying (playing) {
        if (this._player) this._player.playing = Boolean(playing);
    }

    /** @returns {boolean} 是不是在放。 */
    get playing () {
        return Boolean(this._player && this._player.playing);
    }

    /** @returns {?HTMLVideoElement} 视频皮肤背后的那个 <video>（调音量、定位用）；不是视频就是 null。 */
    get video () {
        return this._player instanceof VideoPlayer ? this._player.video : null;
    }

    /** @returns {number} 动图的帧数；视频是 0。 */
    get frameCount () {
        return this._player instanceof FramePlayer ? this._player.source.count : 0;
    }

    /** @returns {number} 动图现在是第几帧（从 0 起）。 */
    get frameIndex () {
        return this._player instanceof FramePlayer ? this._player.index : 0;
    }

    /** @param {number} index 动图跳到第几帧（从 0 起）。 */
    showFrame (index) {
        if (this._player instanceof FramePlayer) this._player.show(index);
    }
}

MediaSkin.gifSize = gifSize;

/**
 * 这份 SVG 里有没有嵌着动图 / 视频（造型编辑器写的 data-p2-media）。
 * 只在原文里找这一个属性名：原文可能是几十兆的 data URI，但找一个定长的串是一趟内存扫描。
 * @param {string} svgData SVG 原文。
 * @returns {boolean} 有。
 */
MediaSkin.hasEmbeddedMedia = svgData => typeof svgData === 'string' && svgData.indexOf(' data-p2-media="') !== -1;

module.exports = MediaSkin;
