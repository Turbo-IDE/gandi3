import {useEffect} from 'react';
import {engine} from '@/vm/engine';
import type {DockApi} from '@/dock/DockContext';
import {panelId} from '@/panels/registry';

/**
 * 「管理场景…」这个动作，两个入口共用一份。
 *
 * 一个入口是顶栏胶囊里的菜单项，另一个是积木栏「场景」分类里那颗按钮（扩展
 * v2 加的 `BlockType.BUTTON`，点了 VM 在 runtime 上发 `GANDI_SCENE_MANAGE`）。
 * 两处走同一个函数，不然「打开」这件事迟早会长出两副脾气。
 */

/**
 * 弹一扇**悬浮窗**，不是常驻面板，也不是模态框。
 *
 * 常驻面板的问题是低频动作占着高价地段（那块格子九成时间是空白）；模态框的问题
 * 是它压着整个界面、只能看不能做别的。悬浮窗两头都不沾：要用的时候浮出来，能拖
 * 能改大小，不挡事，关掉位置还记着。
 *
 * 初值按「一行三张卡片」给：卡片 132 宽，三张加间距和内边距约 448。不给大 ——
 * 大多数作品只有两三个场景，开出来半扇是空的又是同一个毛病。
 */
const FIRST_TIME = {width: 448, height: 300};

/**
 * 把场景面板拿到眼前来：没开就开，开着就调到前面。
 *
 * 用 `openAt` 而不是 `float`：`float` 每次都把面板揪出来重新浮一遍，用户拖过、
 * 拉大过的那份位置尺寸就白记了；`openAt` 优先回到它上次待的地方（停靠在某个组里
 * 也算），只有从没开过才按下面那个初值浮出来。
 *
 * @param dock dock 的 api
 * @param anchor 从哪儿弹出来（顶栏那颗胶囊的位置）；没有就落在左上角附近
 */
export const openScenesPanel = (dock: DockApi, anchor?: DOMRect | null): void => {
    const id = panelId('scenes');
    dock.openAt(id, {
        x: Math.max(12, (anchor?.left ?? 120) - 60),
        y: (anchor?.bottom ?? 60) + 8,
        ...FIRST_TIME
    });
    // 已经开着的时候上面那下只把它调到所在组的前面。如果它在一扇浮窗里，还得把
    // 那扇窗抬到最上层 —— 压在别的窗底下的话，用户看到的就是「按了没反应」。
    dock.activate(id);
    const win = dock.layout.floating.find(w => w.panels.includes(id));
    if (win) {
        dock.raiseFloating(win.id);
    }
};

/**
 * 积木栏那颗「管理场景…」的 callbackData。
 *
 * VM 按 `扩展ID_func` 拼，`func: 'MANAGE_SCENES'` 是写死的，所以这串是稳定的
 * （扩展里特意没用 `onClick` —— 那条路径每次都生成一个带随机数的 id）。
 */
export const SCENE_MANAGE_BUTTON = 'gandiScene_MANAGE_SCENES';

/**
 * 兜住那颗按钮，接管了就返回 true（调用方别再交给 VM 了）。
 *
 * 扩展给按钮写的是 `callFunc: () => runtime.emit('GANDI_SCENE_MANAGE')`，但
 * `BlockType.BUTTON` 在 extension-manager 里会被**改写**成
 * `() => dispatch.call(serviceName, blockInfo.func)` —— 去调扩展上那个叫
 * `MANAGE_SCENES` 的方法，而扩展没有这个方法。交给 VM 只换来一次静静的 promise
 * 拒绝（浏览器控制台里一句 `Cannot read properties of undefined (reading 'apply')`），
 * 事件一次都不会发。VM 那边补上那个方法就好了，见回报里的 open。
 *
 * 所以这里先问一句方法在不在：在了就让路，VM 自己走（它以后可能不止发个事件）；
 * 不在才替它发。VM 补好的那天这段自动退休，不必回头改。
 *
 * 实例一律从 `runtime.ext_gandiScene` 上拿：一个 runtime 上可能先后装过好几个
 * gandiScene 实例（加第二个场景时会再 `loadExtensionURL` 一次），自己 new 一个
 * 出来的那份谁都不认。
 *
 * @param callbackData 按钮的 callbackData
 * @returns 接管了没有
 */
export const relaySceneManageButton = (callbackData: string): boolean => {
    if (callbackData !== SCENE_MANAGE_BUTTON) {
        return false;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ext = (engine.vm.runtime as any).ext_gandiScene;
    if (typeof ext?.MANAGE_SCENES === 'function') {
        return false;
    }
    engine.vm.runtime.emit('GANDI_SCENE_MANAGE');
    return true;
};

/**
 * 听积木栏那颗「管理场景…」。
 *
 * 事件在 runtime 上发，`vm` 那层没有转发，所以听 runtime。挂在顶栏的场景胶囊
 * 上：它是常驻的，而且本来就拿着 dock。
 *
 * @param dock dock 的 api
 */
export const useSceneManageButton = (dock: DockApi): void => {
    useEffect(() => {
        const open = (): void => openScenesPanel(dock, null);
        engine.vm.runtime.on('GANDI_SCENE_MANAGE', open);
        return () => {
            engine.vm.runtime.off('GANDI_SCENE_MANAGE', open);
        };
        // dock 每次布局变化都是新对象，重新订阅一次没关系（就是加减一个监听器），
        // 但它必须是最新那份 —— 拿着旧的 dock 去 openAt，改动会落在过期的布局上。
    }, [dock]);
};
