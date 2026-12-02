import React, {useEffect, useRef} from 'react';
import {useDock} from '@/dock/DockContext';
import {placementOf} from '@/dock/operations';
import {onChanged} from './pictureInPicture';

/**
 * 舞台进出画中画时，网页这边那块舞台怎么办。
 *
 * 分两种，因为它们的「占地方」含义不一样：
 *
 * - **浮窗**：进画中画就把它关掉 —— 浮窗本来就是盖在别的东西上面的，舞台都搬走了还留
 *   一扇空窗没有意义。退出时再打开，dock 记着它的位置和大小，原样回来。
 * - **停靠的面板**：留着，里面写「正在画中画」。它占的是布局里的一格，关掉会让旁边
 *   的面板全部重排一次 —— 退出画中画时又得排回去，画面会跳。
 *
 * 停靠的那块**随时可以手动关掉**，不影响画中画：画布已经在另一个文档里了，关面板碰不到
 * 它。退出时如果发现舞台面板不在了，这里再把它打开。
 *
 * 不渲染任何东西，只做这件事，所以挂在 App 里、不跟着舞台面板一起消失。
 */
/**
 * 「浮窗是为画中画关的」要记在页面外面：画中画开着时刷新页面，画中画直接没了，
 * 下面「回来就打开」那一步来不及跑，布局里存的就是一个关着的舞台。
 */
const CLOSED_KEY = 'gandi.stageClosedForPip';
const remember = (closed: boolean) => {
    try {
        if (closed) {
            localStorage.setItem(CLOSED_KEY, '1');
        } else {
            localStorage.removeItem(CLOSED_KEY);
        }
    } catch {
        // 存不了就只管这一页
    }
};
const closedLastTime = () => {
    try {
        return localStorage.getItem(CLOSED_KEY) === '1';
    } catch {
        return false;
    }
};

const PictureInPictureBridge: React.FC = () => {
    const dock = useDock();
    // 订阅只接一次，但里面要用最新的 dock —— 布局每变一次 dock 就是新对象
    const latest = useRef(dock);
    latest.current = dock;
    const closedForPip = useRef(false);

    useEffect(() => {
        if (closedLastTime()) {
            remember(false);
            if (!placementOf(latest.current.layout, 'stage')) {
                latest.current.open('stage');
            }
        }
    }, []);

    useEffect(() => onChanged(on => {
        const api = latest.current;
        if (on) {
            closedForPip.current = placementOf(api.layout, 'stage')?.kind === 'float';
            if (closedForPip.current) {
                remember(true);
                api.close('stage');
            }
            return;
        }
        // 回来：浮窗那种要还原，停靠那种如果被用户关掉了也要还原
        if (closedForPip.current || !placementOf(api.layout, 'stage')) {
            api.open('stage');
        }
        closedForPip.current = false;
        remember(false);
    }), []);

    return null;
};

export default PictureInPictureBridge;
