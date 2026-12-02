/**
 * 哪些规则开着。存 localStorage `gandi3.lint.rules`：关掉的规则 id 列表（默认全开，
 * 新加的规则对老用户自动生效）。
 */
import {useSyncExternalStore} from 'react';
import {RULES} from './rules';

const KEY = 'gandi3.lint.rules';

let disabled: Set<string> = load();
const listeners = new Set<() => void>();
/** useSyncExternalStore 要一个每次变化都换的引用。 */
let snapshot: ReadonlySet<string> = disabled;

function load(): Set<string> {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
        const off = Array.isArray(raw?.disabled) ? raw.disabled : [];
        return new Set(off.filter((x: unknown) => typeof x === 'string'));
    } catch {
        return new Set();
    }
}

const save = (): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify({disabled: [...disabled]}));
    } catch {
        // 存不下就只在这次会话里有效。
    }
};

export const isRuleEnabled = (id: string): boolean => !disabled.has(id);

export const enabledRuleIds = (): string[] => RULES.map(r => r.id).filter(isRuleEnabled);

export const setRuleEnabled = (id: string, on: boolean): void => {
    if (on === !disabled.has(id)) {
        return;
    }
    disabled = new Set(disabled);
    if (on) {
        disabled.delete(id);
    } else {
        disabled.add(id);
    }
    snapshot = disabled;
    save();
    for (const fn of listeners) {
        fn();
    }
};

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 关掉的规则 id 集合；变了组件跟着重画。 */
export const useDisabledRules = (): ReadonlySet<string> =>
    useSyncExternalStore(subscribe, () => snapshot);
