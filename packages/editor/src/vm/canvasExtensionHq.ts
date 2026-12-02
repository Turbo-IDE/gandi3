/**
 * 让画布类扩展跟上「高清画笔」这个开关。
 *
 * 这是一层**针对性的兼容代码**，专为「高级画笔 v2」（CCWCanvasV2）这类自己开一张
 * `<canvas>` 画画的扩展。它们本来就支持高分辨率——底图按「舞台画布有多宽 ÷ 480」开大，
 * 画出来就是屏幕分辨率的——差的只有两件事：
 *
 * 1. **没人告诉它开关变了**。扩展里写好了 `_onUseHighQualityRenderChanged`（名字和渲染器
 *    发的事件一字不差），却从来没有挂上去，所以只能靠 URL 上加 `?canvashq` 或者它自己那块
 *    积木来开。
 * 2. **它只在建画布的那一刻读这个标志**。作品已经画上了再去开开关，那张底图还是 480×360。
 *
 * 所以这里做两件事：改开关时、作品打开时、扩展装上时都通知一遍；并且让渲染器把已经建好的
 * 画布按新分辨率原地重开，旧画面缩放过去（见下面的 rebuild）。
 *
 * 全部按「有没有这个方法 / 这个字段长不长成那样」来认，认不出就什么都不做。扩展哪天自己
 * 接上了，这个文件删掉即可。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

/** 扩展实例按 CCW 的惯例挂在运行期的 `ext_<id>` 上。 */
const extensionsOf = (runtime: Any): Any[] => {
    if (!runtime) {
        return [];
    }
    return Object.keys(runtime)
        .filter(key => key.startsWith('ext_'))
        .map(key => runtime[key])
        .filter(Boolean);
};

/** 告诉扩展现在是开还是关。 */
const tell = (runtime: Any, enabled: boolean): void => {
    for (const ext of extensionsOf(runtime)) {
        if (typeof ext._onUseHighQualityRenderChanged === 'function') {
            try {
                ext._onUseHighQualityRenderChanged(enabled);
            } catch (err) {
                console.error('[高清画笔] 扩展处理开关时出错', err);
            }
        }
    }
};

/**
 * 把已经建好的画布按当前分辨率重开，旧画面缩放过去（放大过去的那部分不会变清晰，但不会丢，
 * 之后画的都是清晰的）。
 *
 * 由渲染器原地改（RenderWebGL.resizeCanvasSkins）：还是那张画布、那个皮肤 id、那个绘制对象。
 * 以前是删掉重建，有两个毛病：克隆体建的时候抄了本体那份状态（同一个皮肤 id），本体换了新 id，
 * 克隆体手里的就作废了，一画就报 `getCanvas` of null；新建的绘制对象跑到图层最上面，
 * 作品原来放在底下的那层画布盖住了整个舞台。
 * @param highResolution 要不要高清；不给就各自照建的时候的要求（舞台大小变了用这个）。
 */
const rebuild = (runtime: Any, renderer: Any, highResolution?: boolean): void => {
    if (!renderer || typeof renderer.resizeCanvasSkins !== 'function') {
        return;
    }
    try {
        if (renderer.resizeCanvasSkins(highResolution)) {
            runtime?.requestRedraw?.();
        }
    } catch (err) {
        console.error('[高清画笔] 重开画布分辨率时出错', err);
    }
};

/** 开关变了：通知扩展，并把已经建好的画布按新分辨率重建。 */
export const applyHqToCanvasExtensions = (vm: Any, enabled: boolean): void => {
    tell(vm?.runtime, enabled);
    rebuild(vm?.runtime, vm?.renderer, enabled);
};

/** 上一次同步时舞台缓冲多宽。第一次只记不建 —— 那时候画布本来就是按它建的。 */
let lastBufferWidth = 0;

/**
 * 舞台分辨率变了（面板拖大、进全屏、改舞台尺寸），把画布跟着重建一遍。
 *
 * 内置画笔层每次 resize 都会收到新的倍数（渲染器的 _updateRenderQuality），所以它永远
 * 跟舞台一样清晰；画布类扩展只在「建这张画布的那一刻」读一次分辨率，舞台一放大它就停在
 * 旧的那档上 —— 同一幅画，画笔是清的、它是糊的，差别就在这里。
 *
 * 缓冲尺寸本身是节流过的（见 engine 的 setStageDisplaySize），拖分隔条不会每帧重建。
 */
export const syncCanvasExtensionsToStage = (vm: Any): void => {
    const width = vm?.renderer?.canvas?.width || 0;
    if (!width || width === lastBufferWidth) {
        return;
    }
    const first = lastBufferWidth === 0;
    lastBufferWidth = width;
    if (!first) {
        rebuild(vm.runtime, vm.renderer);
    }
};

/**
 * 打开作品、装上扩展之后补一次通知。
 *
 * 作品自己带着「高清画笔：开」的时候，渲染器在加载时就打开了，可扩展是之后才装上的，
 * 它并不知道。不补这一下，作品重开一次照样是糊的。
 */
export const watchHqForCanvasExtensions = (vm: Any): (() => void) => {
    const again = (): void => {
        tell(vm?.runtime, Boolean(vm?.renderer?.useHighQualityRender));
    };
    const events = ['PROJECT_LOADED', 'EXTENSION_ADDED', 'extensionAdded'];
    for (const event of events) {
        vm?.on?.(event, again);
    }
    return () => {
        for (const event of events) {
            vm?.off?.(event, again);
        }
    };
};
