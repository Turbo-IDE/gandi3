/**
 * Blockly 的 fire 是入队而非交付：重开同一个 SB3 后 target id 不变，但对象与工程代已换。
 * 只在 listener 里检查当前角色为空挡不住旧 create/变量/checkbox 写进新工程。
 * 这里只管理积木栏工作区，既不清空 Blockly 全局队列，也不吞其它编辑工作区的事件。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

type Route = {vm: Any; target: () => Any; active: boolean};
type Stamp = {route: Route; context: Any};
type State = {routes: Map<string, Route>; stamps: WeakMap<object, Stamp>};
const states = new WeakMap<object, State>();

const installQueueGuard = (Blockly: Any): State => {
    const events = Blockly.Events;
    const existing = states.get(events);
    if (existing) return existing;
    const state: State = {routes: new Map(), stamps: new WeakMap()};
    states.set(events, state);
    const fire = events.fire;
    const filter = events.filter;
    events.fire = function(event: Any): void {
        const route = event && state.routes.get(event.workspaceId);
        if (route && events.isEnabled()) {
            const target = route.target();
            state.stamps.set(event, {route, context: target ? route.vm.captureFlyoutEventContext(target.id) : null});
        }
        fire.call(this, event);
    };
    events.filter = function(queue: Any[], forward: boolean): Any[] {
        // 旧新事件可能有相同 blockId，必须在 Blockly 合并 newValue 之前剔除旧事件。
        const live = queue.filter(event => {
            const stamp = state.stamps.get(event);
            if (stamp) {
                const {route, context} = stamp;
                return route.active && route.target() === context?.target && route.vm.isFlyoutEventContextCurrent(context);
            }
            // 注入时队列里尚未绑定本桥的事件无可信归属，下一次正常 rebuild 会补齐。
            return !state.routes.has(event.workspaceId);
        });
        return filter.call(this, live, forward);
    };
    return state;
};

/**
 * 积木栏新造了一块积木：VM 里同 id 的旧记录作废。
 *
 * 积木栏里的积木 id 就是类型名（operator_join），积木栏重建、重挂之后新造的同一块还是
 * 这个 id；VM 的 createBlock 见到 id 已在就什么都不做，留着上一块的影子块 —— 在积木栏里
 * 填过「1234」的话，换个页签回来积木上显示的是默认值，点一下说的却还是「1234」。
 * 新造的积木只会带 XML 里的默认值，所以以 create 事件为准：先删旧的，再照事件建。
 * 只动 flyoutBlocks（执行用），监视器那份（勾、读数）不碰。
 */
const forgetStaleFlyoutBlocks = (vm: Any, event: Any): void => {
    const blocks = vm.runtime?.flyoutBlocks;
    if (!blocks?.getBlock) return;
    for (const id of (event.ids ?? [event.blockId]) as string[]) {
        if (blocks.getBlock(id)) blocks.deleteBlock(id);
    }
};

/**
 * 同一事件的 flyout/monitor 两个容器共享入队快照，不使用交付时的全局 paletteTarget。
 * 返回清理函数，面板卸载必须调用；初次注册后按原流程 rebuild 即可。
 */
export const installFlyoutLifecycle = (Blockly: Any, vm: Any, workspace: Any, target: () => Any): (() => void) => {
    const state = installQueueGuard(Blockly);
    const route: Route = {vm, target, active: true};
    const flyout = workspace.getFlyout?.();
    const flyoutWorkspace = flyout?.getWorkspace?.();
    const workspaces = [workspace, flyoutWorkspace].filter(Boolean);
    const listeners = workspaces.map(ws => {
        state.routes.set(ws.id, route);
        // install 紧跟同步 inject：首批 create 已入队，尚未交付，也不能等下一次复用时补发。
        for (const event of Blockly.Events.FIRE_QUEUE_ ?? []) {
            if (event.workspaceId === ws.id && !state.stamps.has(event)) {
                const owner = target();
                state.stamps.set(event, {route, context: owner ? vm.captureFlyoutEventContext(owner.id) : null});
            }
        }
        const ensureFlyoutBlock = (blockId: string | undefined, context: Any): void => {
            if (!blockId || !flyoutWorkspace) return;
            const needFlyout = !vm.runtime?.flyoutBlocks?.getBlock?.(blockId);
            const needMonitor = !vm.runtime?.monitorBlocks?.getBlock?.(blockId);
            if (!needFlyout && !needMonitor) return;
            const block = flyoutWorkspace.getBlockById?.(blockId);
            if (!block || !Blockly.Events?.BlockCreate) return;
            const createEv = new Blockly.Events.BlockCreate(block);
            if (needFlyout) vm.flyoutBlockListener(createEv, context);
            if (needMonitor) vm.monitorBlockListener(createEv, context);
        };
        const listener = (event: Any): void => {
            const stamp = state.stamps.get(event);
            if (!route.active || stamp?.route !== route || target() !== stamp.context?.target ||
                !vm.isFlyoutEventContextCurrent(stamp.context)) return;
            if (event.type === 'create' && ws === flyoutWorkspace) forgetStaleFlyoutBlocks(vm, event);
            // 积木栏懒渲染 / 复用 / 重载后，若点击预览或勾选监视器时 VM 容器里漏了该积木，当场补注册（#718）。
            if (ws === flyoutWorkspace && event.type !== 'create' && event.type !== 'delete') {
                ensureFlyoutBlock(event.blockId, stamp.context);
            }
            vm.flyoutBlockListener(event, stamp.context);
            if (ws === flyoutWorkspace) vm.monitorBlockListener(event, stamp.context);
        };
        ws.addChangeListener(listener);
        return {ws, listener};
    });
    const onLoading = (): void => {
        // VM 容器换代后旧 BlockSVG 不能复用，否则静态积木不会再发 create、勾选命中旧字段。
        // 清的是编辑器临时 flyout，不动作品里的 monitor/变量；不生成旧场景的 var_delete。
        Blockly.Events.disable();
        try {
            const recycling = flyout?.recyclingEnabled_;
            flyout?.setRecyclingEnabled?.(false);
            try {
                flyout?.releaseKept_?.();
                flyout?.clearOldBlocks_?.();
                flyout?.emptyRecycleBlocks_?.();
            } finally {
                if (typeof recycling === 'boolean') flyout?.setRecyclingEnabled?.(recycling);
            }
        } finally {
            Blockly.Events.enable();
        }
    };
    vm.on('PROJECT_LOADING', onLoading);
    return () => {
        route.active = false;
        vm.off('PROJECT_LOADING', onLoading);
        for (const {ws, listener} of listeners) {
            ws.removeChangeListener(listener);
            if (state.routes.get(ws.id) === route) state.routes.delete(ws.id);
        }
    };
};
