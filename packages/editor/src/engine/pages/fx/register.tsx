import {createRoot} from 'react-dom/client';
import * as reg from '../../registry';
import {tm} from '@/i18n';
import {FxRoot} from './FxRoot';
import {openRigPage} from '../../rigSession';
import {requestPlace} from './data';

/**
 * 宿主内置的「光与粒子」整页。光照扩展注册装配分页时写 `host: 'lighting'`、粒子扩展写
 * `host: 'particles'`，两个都登记到这同一份定义上，所以两个都装了就只有一个页签。
 *
 * 自己包一层容器、卸载放到微任务里：宿主是在它自己的 React 提交过程里叫卸载的，这时
 * 同步卸另一个 root 会被 React 推迟；宿主紧接着把容器清空，推迟的那次卸载回来就找不到
 * 自己的节点。有了自己这层，清空的是这层外面。
 */

/**
 * 给别处用的口子：`window.__gandi3Fx.placeEffect(effectId)` 打开这一页，把这个效果加到这一页的主人身上
 * （选着角色就挂在它身上，选着舞台就摆在场景里），加完选中它（粒子编辑器页头的「放到舞台上」用它）。
 */
const installGlobal = (): (() => void) => {
    const w = window as unknown as {__gandi3Fx?: {placeEffect: (effectId: string) => void}};
    const api = {
        placeEffect: (effectId: string): void => {
            requestPlace(effectId);
            openRigPage('gandiParticles');
        }
    };
    w.__gandi3Fx = api;
    return () => {
        if (w.__gandi3Fx === api) {
            delete w.__gandi3Fx;
        }
    };
};

export const installFxRigPage = (): (() => void) => {
    const offGlobal = installGlobal();
    const offPage = installPage();
    return () => {
        offGlobal();
        offPage();
    };
};

const installPage = (): (() => void) => reg.addHostRigPage(['lighting', 'particles'], {
    label: tm('光与粒子'),
    order: 1,
    anchors: false,
    // 选着舞台时这一页也在：那一层调的是整个场景
    stage: true,
    // 页头那组「舞台显示」不画：这一页自己就是舞台
    guides: false,
    // 外壳底下那条帧条不要：造型在这一页的左栏（造型树）和画布下面的帧条里选
    chrome: {strip: false},
    render: (host, api) => {
        // 这一页是铺满的画布加浮在上面的卡片：容器撑满 .p2-body 那一行
        const box = document.createElement('div');
        box.style.cssText = 'display:flex;flex:1 1 auto;min-width:0;height:100%';
        host.append(box);
        const root = createRoot(box);
        root.render(<FxRoot api={api} />);
        return () => {
            queueMicrotask(() => root.unmount());
        };
    }
});
