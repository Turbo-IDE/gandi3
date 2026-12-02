import {createRoot} from 'react-dom/client';
import * as reg from '@/engine/registry';
import {tm} from '@/i18n';
import EffectEditor from './EffectEditor';
import {EFFECTS_PAGE} from '@/engine/rigSession';

/**
 * 装配编辑器里的「粒子效果」页：粒子编辑器整页搬进来，不再是编辑器组里单独的一个页签。
 *
 * 效果是作品级的（不属于哪个角色），所以这一页和选着哪个角色无关，选着舞台时也在。光与粒子页负责把效果
 * 放到角色或场景里，这一页负责效果本身长什么样。
 *
 * 这一块的键盘归粒子编辑器自己（撤销、删除、复制层）：容器上写 `data-rig-keys="off"`，装配的键表不拦
 * （engine/keys.ts）。卸载放进微任务，原因同光与粒子页（register.tsx）。
 */

export {EFFECTS_PAGE};

export const installEffectsRigPage = (): (() => void) => reg.addHostExtraPage({
    id: EFFECTS_PAGE,
    label: tm('粒子效果'),
    order: 2,
    requires: 'gandiParticles',
    anchors: false,
    stage: true,
    guides: false,
    chrome: {strip: false},
    render: host => {
        const box = document.createElement('div');
        box.dataset.rigKeys = 'off';
        box.style.cssText = 'display:flex;flex:1 1 auto;min-width:0;height:100%';
        host.append(box);
        const root = createRoot(box);
        root.render(<EffectEditor />);
        return () => {
            queueMicrotask(() => root.unmount());
        };
    }
});
