import {engine} from '@/vm/engine';
import type {DockApi} from '@/dock/DockContext';
import {presentFloat} from '@/dock/floatContext';
import {panelId} from '@/panels/registry';
import {hasTerminalSubscribers, pushTerminalEvent, type TerminalLogKind} from '@/apps/terminalStore';
import {openTrackEditor} from './trackEditor';

/**
 * 扩展按钮点下去之后，交给宿主（编辑器）去做的那几件事。
 *
 * 扩展的 `BlockType.BUTTON` 点下去 VM 一定会调到扩展自己的 onClick（这一环是通的），
 * 但不少官方扩展的 onClick 只是「叫宿主干活」：Gandi 2 的编辑器接着弹窗、开终端。
 * 3.0 没接这些口子，按钮看上去就是「按了什么都不发生」（反馈 #81）。这里接上：
 *
 * - `runtime.logSystem.show()`：把终端调出来。图层管理「查看图层层级结构」、多语言
 *   「打印支持的语言」、数据库「查看缓存策略」都是先 show 再往 logSystem 里写。
 * - `GANDI_EVENT_OPEN_DRAWPATH` / `GANDI_EVENT_OPEN_EDIT_DRAWPATH`：TrackMaster 的
 *   「绘制轨迹」「编辑轨迹」，弹轨迹编辑器（trackEditor.tsx）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const LOG_KEYS: readonly TerminalLogKind[] = ['log', 'info', 'warn', 'error'] as const;

/**
 * 把终端拿到眼前来：没开就以悬浮窗打开（和顶栏那颗按钮同一个位置），开着就调到前面；
 * 若处于收起/小窗态则一并展开。
 */
const showTerminal = (dock: DockApi): void => {
    const id = panelId('terminal');
    const w = 600;
    const h = 380;
    dock.openAt(id, {
        x: Math.max(24, window.innerWidth - w - 80),
        y: Math.max(80, window.innerHeight - h - 120),
        width: w,
        height: h
    });
    dock.activate(id);
    const win = dock.layout.floating.find(f => f.panels.includes(id));
    if (win) {
        const shown = presentFloat(dock.layout, win);
        if (shown.mode !== 'normal' && shown.context) {
            dock.setFloatMode(win.id, shown.context.kind, 'normal');
        }
        dock.raiseFloating(win.id);
    }
};

/**
 * 常驻接管 `runtime.logSystem`：无论终端面板此刻有没有打开，所有日志都写入模块级缓冲
 * （#674），终端打开或重新打开时回放历史并订阅实时流；只有 `logSystem.clear()` 才会清空。
 *
 * @returns 解除接管
 */
const hookLogSystem = (getDock: () => DockApi): (() => void) => {
    const logSystem = engine.vm.runtime.logSystem as Any;
    if (!logSystem) {
        return () => {};
    }
    const original: Record<string, Any> = {};
    for (const key of [...LOG_KEYS, 'clear', 'show', 'setColor']) {
        original[key] = logSystem[key];
    }
    const wrappers: Record<string, Any> = {};
    for (const key of LOG_KEYS) {
        wrappers[key] = (...args: unknown[]) => {
            pushTerminalEvent({type: key, parts: args});
            if (!hasTerminalSubscribers()) {
                original[key]?.apply(logSystem, args);
            }
        };
    }
    wrappers.clear = () => {
        pushTerminalEvent({type: 'clear'});
        if (!hasTerminalSubscribers()) {
            original.clear?.apply(logSystem);
        }
    };
    wrappers.setColor = (key: string) => {
        pushTerminalEvent({type: 'color', key});
        if (!hasTerminalSubscribers()) {
            original.setColor?.call(logSystem, key);
        }
    };
    const show = (): void => {
        showTerminal(getDock());
    };
    Object.assign(logSystem, wrappers, {show});
    return () => {
        Object.assign(logSystem, original);
    };
};

/**
 * 挂上扩展按钮要的宿主口子。要放在能拿到 dock 的地方（PluginEntries），并且常驻。
 *
 * @param getDock 取最新的 dock（dock 对象随布局变化换新，旧的会把改动落在过期布局上）
 * @returns 卸载
 */
export const mountExtensionHost = (getDock: () => DockApi): (() => void) => {
    const runtime = engine.vm.runtime as Any;
    const unhookLog = hookLogSystem(getDock);
    const draw = (list: unknown): void => openTrackEditor('draw', list);
    const edit = (list: unknown): void => openTrackEditor('edit', list);
    runtime.on('GANDI_EVENT_OPEN_DRAWPATH', draw);
    runtime.on('GANDI_EVENT_OPEN_EDIT_DRAWPATH', edit);
    return () => {
        unhookLog();
        runtime.off('GANDI_EVENT_OPEN_DRAWPATH', draw);
        runtime.off('GANDI_EVENT_OPEN_EDIT_DRAWPATH', edit);
    };
};
