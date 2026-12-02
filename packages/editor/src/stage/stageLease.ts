import {engine} from '@/vm/engine';
import {isActive as pipActive} from './pipState';
import {exit as exitPip} from './pictureInPicture';
import {setLeased} from './leaseState';

export {isLeased, onLeaseChanged} from './leaseState';

/**
 * 把舞台借给别的地方显示（装配编辑器的「光与粒子」页：在真实的舞台上摆灯、摆粒子）。
 *
 * 和画中画一个道理：画布是引擎的，`Engine.mountStage` 能把它搬进任何容器，渲染器、
 * 画笔层、扩展盖的层都跟着走。借走期间舞台面板不碰画布的位置和大小（见 StagePanel），
 * 舞台浮窗收起来（见 dock/floatContext 的 presentFloat）；画面多大由借的一方定
 * （`engine.setStageDisplaySize`）。还回来时面板重渲染一次，自己把画布接回去、按自己的
 * 尺寸重算。
 *
 * 同一时刻只借给一处：后借的顶掉先借的（先借的那一方收到 `onLost`）。
 */

interface Lease {
    container: HTMLElement;
    onLost?: () => void;
}

let current: Lease | null = null;

/**
 * 把舞台搬进 `container`。返回归还函数（重复调用无害）。
 * @param container 画布要去的容器（要有自己的定位，画布和监视器层按它叠）
 * @param onLost 被别处借走时叫一声
 */
export const leaseStage = (container: HTMLElement, onLost?: () => void): (() => void) => {
    // 画中画开着：先收回来，不然画布从小窗里被抽走，小窗留一块空白
    if (pipActive()) {
        exitPip();
    }
    const had = current;
    const lease: Lease = {container, onLost};
    current = lease;
    had?.onLost?.();
    engine.mountStage(container);
    setLeased(true);
    return () => {
        if (current !== lease) {
            return;
        }
        current = null;
        // 不在这里把画布搬回舞台面板：面板收到通知后重渲染，它自己的 mountStage 会接回去，
        // 顺带按面板的尺寸重算
        setLeased(false);
    };
};
