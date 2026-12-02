/**
 * 左栏的挂载壳：把 React 写的那棵树挂进页面自己的 DOM 里。
 *
 * 这一页整体是手写 DOM（它原本是扩展里的代码，搬进宿主之后没必要重写一遍），但左栏
 * 要和造型页共用同一个 `CostumeTree` —— 那是个 React 组件，所以这里单开一个 root。
 * 只有这一栏是 React，别处不受影响。
 */

import React from 'react';
import {createRoot} from 'react-dom/client';
import {folderFromEngine, isInside} from '@/vm/tree';
import TreePanel from './TreePanel';

/** 这一层有几件碰撞箱。 */
const countOf = (ui, ref) => {
    const api = ui.api();
    const target = api?.target;
    if (!target) {
        return 0;
    }
    const objects = ui.objects;
    if (ref.kind === 'costume') {
        // 这一张自己加的那几件（不含组里那份）
        const r = objects.resolveItems(target, ui.ns, ref.name);
        if (typeof r.fromCostume === 'number') {
            return r.fromCostume;
        }
        // 老宿主：覆盖语义下，造型那一层写了就全归它
        return r.scope === 'costume' ? r.items.length : 0;
    }
    const obj = objects.objectById(target.id, ref.name);
    return obj ? obj.items(ui.ns).length : 0;
};

/**
 * @param {HTMLElement} host 左栏的滚动区。
 * @param {object} ui 页面共享状态（见 index.js）。
 * @param {function(): void} [onPicked] 点了一张造型或一组之后（窄的时候左栏是浮出来的，点完就收）。
 * @returns {function(): void} 重画。
 */
export const renderLeft = (host, ui, onPicked) => {
    let root = null;
    return () => {
        const api = ui.api();
        if (!api?.target) {
            host.textContent = '';
            return;
        }
        if (!root) {
            root = createRoot(host);
        }
        const costumes = (api.costumes || []).map(c => ({index: c.index, name: c.name, folder: c.folder || '', url: c.url}));
        root.render(React.createElement(TreePanel, {
            targetId: api.target.id,
            costumes,
            costume: api.costume,
            scope: ui.scope(),
            onPick: next => {
                ui.setScope(next);
                if (next.kind === 'costume') {
                    api.setCostume(next.id);
                } else {
                    // 选中一组：把视图切到这一组里的第一张造型，不然看不见在改谁
                    const first = costumes.find(c => {
                        // next.id 是引擎写法（// 连），造型的 folder 是 / 路径
                        const f = c.folder || '';
                        const want = folderFromEngine(next.id);
                        return want === '' ? f === '' : (f === want || isInside(f, want));
                    });
                    if (first && first.name !== api.costume) {
                        api.setCostume(first.name);
                    }
                }
                onPicked?.();
            },
            count: ref => countOf(ui, ref)
        }));
    };
};
