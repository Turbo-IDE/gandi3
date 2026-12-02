import {engine} from '@/vm/engine';
import {acquireBreakpointMode, installBlockShortcuts, setBreakpointMarks} from './glow';

/**
 * 断点标记和「设断点」入口常驻：不管调试面板开没开，积木左边都画着断点，
 * Shift + 点击、右键菜单也都能用。
 *
 * 这些以前挂在调试面板的 effect 里，面板一关（或根本没开过）就没人画、没人接。
 * 面板里同样的调用还在，重复调用无害（标记按 id 去重，快捷键只装一次，解释模式是租约）。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const installBreakpointMarks = (): (() => void) => {
    const rt: Any = engine.vm?.runtime;
    const dbg: Any = rt?.debugger;
    if (!rt || !dbg) {
        return () => undefined;
    }
    const paint = (list: Array<{blockId: string; enabled: boolean}>): void => {
        setBreakpointMarks(list.filter(b => b.enabled).map(b => b.blockId));
    };
    rt.on('DEBUGGER_BREAKPOINTS_CHANGED', paint);
    const release = acquireBreakpointMode();
    installBlockShortcuts(blockId => {
        dbg.toggleBreakpoint(blockId);
    }, blockId => dbg.breakpoints.has(blockId));
    paint(dbg.listBreakpoints());
    return () => {
        rt.off('DEBUGGER_BREAKPOINTS_CHANGED', paint);
        release();
    };
};
