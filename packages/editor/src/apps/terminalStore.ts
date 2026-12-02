/**
 * 终端日志的持久化缓冲（#674）。
 *
 * 终端面板关闭或收起时会被卸载，xterm 实例也会销毁。把日志存放在模块级环形缓冲里，
 * 由常驻的 hostEvents.ts 接管 `runtime.logSystem` 持续写入；终端重新打开时先回放历史，
 * 再接实时流。只有调用清空积木（`logSystem.clear()`）或手动输入 `clear` 时才清空。
 */

export type TerminalLogKind = 'log' | 'info' | 'warn' | 'error';

export type TerminalEvent =
    | {type: TerminalLogKind; parts: unknown[]}
    | {type: 'color'; key: string}
    | {type: 'clear'};

const MAX_ENTRIES = 2000;

const entries: Array<Exclude<TerminalEvent, {type: 'clear'}>> = [];
const listeners = new Set<(event: TerminalEvent) => void>();

export const pushTerminalEvent = (event: TerminalEvent): void => {
    if (event.type === 'clear') {
        entries.length = 0;
    } else {
        entries.push(event);
        if (entries.length > MAX_ENTRIES) {
            entries.splice(0, entries.length - MAX_ENTRIES);
        }
    }
    for (const fn of listeners) {
        try {
            fn(event);
        } catch {
            // 单个终端实例异常不影响其他监听者。
        }
    }
};

export const getTerminalEntries = (): ReadonlyArray<Exclude<TerminalEvent, {type: 'clear'}>> => entries;

export const hasTerminalSubscribers = (): boolean => listeners.size > 0;

export const subscribeTerminal = (fn: (event: TerminalEvent) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
