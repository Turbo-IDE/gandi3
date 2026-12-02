/**
 * 快照：把此刻所有变量和列表的值记下来，之后表格多一列「快照」，和现在不同的格子标出来，
 * 筛选里多一项「与快照不同」。用来回答「过完这一关，哪些数变了」。
 *
 * 只存在内存里，换作品就丢。列表存一份浅拷贝（项都是字符串或数字）。
 */
import {useSyncExternalStore} from 'react';
import type {Entry, Structure} from '../model';
import {sensorValue, variableOf} from '../source';

export interface Snapshot {
    /** 拍下的时刻（Date.now）。 */
    at: number;
    values: Map<string, unknown>;
}

let current: Snapshot | null = null;
const subs = new Set<() => void>();

const emit = (): void => {
    for (const fn of [...subs]) {
        fn();
    }
};

const valueNow = (e: Entry): unknown => {
    if (e.kind === 'sensor') {
        return sensorValue(e.varId as 'timer');
    }
    const v = variableOf(e)?.value;
    return Array.isArray(v) ? v.slice() : v;
};

export const takeSnapshot = (s: Structure): void => {
    const values = new Map<string, unknown>();
    for (const [key, e] of s.byKey) {
        values.set(key, valueNow(e));
    }
    current = {at: Date.now(), values};
    emit();
};

export const clearSnapshot = (): void => {
    current = null;
    emit();
};

export const useSnapshot = (): Snapshot | null => useSyncExternalStore(
    fn => {
        subs.add(fn);
        return () => {
            subs.delete(fn);
        };
    },
    () => current,
    () => current
);

export const snapshotNow = (): Snapshot | null => current;

/** 和快照比：没有快照或快照里没有这一项时是 null。列表逐项比，十万项以上只比长度。 */
export const differsFromSnapshot = (e: Entry): boolean | null => {
    if (!current || !current.values.has(e.key)) {
        return null;
    }
    const was = current.values.get(e.key);
    const now = e.kind === 'sensor' ? sensorValue(e.varId as 'timer') : variableOf(e)?.value;
    if (Array.isArray(was) || Array.isArray(now)) {
        if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) {
            return true;
        }
        if (now.length > 100000) {
            return false;
        }
        for (let i = 0; i < now.length; i++) {
            if (was[i] !== now[i]) {
                return true;
            }
        }
        return false;
    }
    return !Object.is(was, now) && String(was) !== String(now);
};
