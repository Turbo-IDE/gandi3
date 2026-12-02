import {useEffect, useRef} from 'react';
import {engine} from '@/vm/engine';

/**
 * 指针在舞台坐标里的位置，显示在绿旗那一排旁边。
 *
 * 2.0 也把它放在这儿，也是问 VM 而不是问 DOM：鼠标设备里存的本来就是舞台坐标，
 * 积木问的是同一个数。
 *
 * ## 为什么不走 React 状态
 *
 * 这是一个**跟着指针动**的读数，慢一点就很明显。原来是每 100 毫秒轮询一次再
 * `setState`：平均差半拍、最差差一整拍，指针动起来数字明显跟不上。
 *
 * 可也不能改成每次 `pointermove` 都 setState —— 它挂在舞台面板上，一动就把整块
 * 面板重渲一遍，为一个只是扫一眼的数字不值当。
 *
 * 所以这一小块自己管自己：指针动了就排一帧，在那一帧里读数、**直接写进
 * textContent**。React 一次都不用重渲，延迟是一帧（约 16 毫秒）。
 */
export const MouseReadout: React.FC = () => {
    const span = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        let frame = 0;
        let shown = '';

        const paint = (): void => {
            frame = 0;
            const el = span.current;
            const mouse = engine.vm?.runtime?.ioDevices?.mouse;
            if (!el || !mouse) {
                return;
            }
            const next = `${Math.round(mouse.getScratchX())}, ${Math.round(mouse.getScratchY())}`;
            // 同一个数就不写了：写 textContent 会让浏览器重排这一行
            if (next !== shown) {
                shown = next;
                el.textContent = next;
            }
        };

        const onMove = (): void => {
            if (!frame) {
                frame = window.requestAnimationFrame(paint);
            }
        };

        paint();
        /*
         * 挂在 window 上而不是舞台上：舞台的画布被引擎搬来搬去（换布局、进出全屏），
         * 挂在它身上的监听会跟着一起没。指针移出舞台之后数字就停在最后一个位置，
         * 和 2.0 一样。
         */
        window.addEventListener('pointermove', onMove, {passive: true});
        return () => {
            window.removeEventListener('pointermove', onMove);
            if (frame) {
                window.cancelAnimationFrame(frame);
            }
        };
    }, []);

    return <span className="controls-mouse" ref={span} />;
};
