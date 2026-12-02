import VM from 'scratch-vm';
import ScratchStorage from 'scratch-storage';
import Renderer from 'scratch-render';

/**
 * 预览用的一次性 VM：扩展库详情里「还没装的扩展有哪些积木」就问它，不问作品的 VM。
 *
 * 要拿积木清单只能把扩展真的实例化一遍（`getInfo()` 是实例方法）。放进作品的 VM 里做，
 * 就会发 EXTENSION_ADDED、积木栏多一类、作品变脏、存档多一条依赖；所以另起一个，用完扔掉。
 * 它和作品的 VM 共用的只有 dispatch（本地服务名带管理器编号，不撞）、扩展注册表这类
 * 模块级的表，以及 formatMessage 的语言 —— 这些都是想要的。
 *
 * 它不是沙箱：扩展代码照样在本页里跑。所以只拿来预览跟编辑器一起发的和 Gandi 官方的扩展，
 * 社区、自定义的扩展不经过这里（见 extensions/preview）。
 *
 * 几处补丁，都是为了「实例化」不去碰真实设备或舞台：
 *   - 摄像头：视频侦测的 `getInfo` 会打开摄像头，换成一个什么都不做的设备；
 *   - 存储：不少扩展构造时读 `runtime.storage.AssetType`，给一份空的（不联网）；
 *   - 音频引擎：只给音乐要的那一个口子（解码永远不返回）；
 *   - 渲染器：默认没有。特效、相机、画笔、图层这类扩展构造时就要读渲染器（雷神的着色器管理器、
 *     G-相机的 offscreenTouching……），调用方第一次装不上时带 `renderer: true` 再来一次：给它一个
 *     自己的、不挂到页面上的渲染器，用完连 WebGL 上下文一起丢掉，碰不到作品的舞台。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface PreviewVm {
    vm: Any;
    /** 把装进去的扩展卸干净、停掉它们自己起的循环。多调几次没关系。 */
    dispose: () => void;
}

const idleCamera = (): Record<string, unknown> => ({
    enableVideo: () => Promise.resolve(),
    disableVideo: () => undefined,
    setPreviewGhost: () => undefined,
    getFrame: () => null,
    mirror: false
});

export const createPreviewVm = (options: {renderer?: boolean} = {}): PreviewVm => {
    const vm: Any = new VM();
    let renderer: Any = null;
    if (options.renderer && typeof document !== 'undefined') {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = 480;
            canvas.height = 360;
            renderer = new Renderer(canvas);
            renderer.setLayerGroupOrdering(['background', 'video', 'pen', 'sprite']);
            vm.attachRenderer(renderer);
        } catch {
            // 建不出 WebGL（上下文用完了、显卡不给）就照没有渲染器的样子来
            renderer = null;
        }
    }
    vm.runtime.ioDevices.video = idleCamera();
    vm.attachStorage(new ScratchStorage());
    // 音乐在构造时就开始解码音色库，没有音频引擎会抛一个没人接的 rejection；给它一个永远不返回的
    vm.runtime.audioEngine = {decodeSoundPlayer: () => new Promise(() => undefined)};
    let done = false;
    return {
        vm,
        dispose: () => {
            if (done) {
                return;
            }
            done = true;
            const instances = Object.values(vm.runtime.extensionInstances ?? {}) as Any[];
            for (const instance of instances) {
                // 视频侦测在构造时就起了一个定时循环；别的扩展自己有收尾就叫一下
                for (const name of ['_stopLoop', 'dispose']) {
                    try {
                        instance?.[name]?.();
                    } catch {
                        // 扩展自己收尾出错，不影响其余的
                    }
                }
            }
            try {
                vm.extensionManager.clearLoadedExtensions();
            } catch {
                // 同上
            }
            if (renderer) {
                // WebGL 上下文一页只给十几个，预览一次用一个，得马上还回去
                try {
                    renderer.gl?.getExtension?.('WEBGL_lose_context')?.loseContext();
                } catch {
                    // 已经丢了
                }
                renderer = null;
            }
        }
    };
};
