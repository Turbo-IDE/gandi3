/*
 * 播放器入口：别的网站在自己的页面里放一个只播放的舞台（作品详情页、首页）。
 *
 *   const {mountPlayer} = await import('https://站点/static/gandi3/gandi3-player.js');
 *   const player = await mountPlayer(document.getElementById('stage'), {assetHost});
 *   await player.load(sb3Bytes);
 *   button.onclick = () => player.start();
 *
 * 只有舞台、监视器、提问框：控制条、开始按钮、封面、全屏由宿主画。和编辑器一样，静态文件
 * 的位置要在其余模块求值之前定下来，所以本体走动态 import（见 embed/index.ts）。
 */
import {setAssetBase} from '@/embed/assetBase';
import type {GandiClientBridge} from '@/client/mode';
import type {PlayerHandle} from './mount';

import type {MountPlayerOptions} from '@/embed/types';

export type {PlayerHandle, PlayerEvent} from './types';
export type {MountPlayerOptions} from '@/embed/types';

/**
 * 把播放器挂进 el，舞台按作品比例撑满 el（宿主给 el 尺寸）。一个文档只能挂一次，换作品用 load。
 */
export const mountPlayer = async (el: HTMLElement, options: MountPlayerOptions = {}): Promise<PlayerHandle> => {
    // 不写成 new URL('./', import.meta.url)：Vite 会把它当成对一个资源的引用改写掉。
    setAssetBase(options.assetBase ?? import.meta.url.replace(/[?#].*$/, '').replace(/[^/]*$/, ''));
    // 引擎里读宿主的地方（素材地址、扩展接口）都认这一个对象；播放器只给这几样。
    const {
        assetHost, extensionServiceURLs, extensionApi, extensionServices, extensionHosts, onExtensionContextChanged
    } = options;
    (window as Window & {GandiEditorHost?: GandiClientBridge}).GandiEditorHost = {
        assetHost, extensionServiceURLs, extensionApi, extensionServices, extensionHosts, onExtensionContextChanged
    };
    const {startPlayer} = await import('./mount');
    return startPlayer(el);
};
