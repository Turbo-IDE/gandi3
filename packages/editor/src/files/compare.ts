import {useSyncExternalStore} from 'react';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {getFileById, isTextExtension} from './gandiFiles';

/**
 * 比较两个文件：先在一个文件上「选择以比较」，再在另一个上「与已选文件比较」。
 * 这里只管状态（选了谁、对比窗口开着没有）；窗口本身（Monaco diffEditor）在 FileCompare.tsx，按需加载。
 */

let source: string | null = null;
let shown: {left: string; right: string} | null = null;
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());
const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 两个文件都能当文本比（图片、音视频不行）。 */
export const canCompare = (id: string): boolean => {
    const file = getFileById(id);
    return Boolean(file) && isTextExtension(file!.dataFormat);
};

export const getCompareSource = (): string | null => (source && getFileById(source) ? source : null);

export const setCompareSource = (id: string | null): void => {
    source = id;
    if (id) {
        toast.info(t('已选择 {name}，请在另一个文件上选择「与已选文件比较」', {name: getFileById(id)?.fileName ?? ''}));
    }
    notify();
};

/** 把已选的那个和 `id` 比；左边是已选的。 */
export const compareWithSource = (id: string): void => {
    const left = getCompareSource();
    if (!left || left === id || !canCompare(left) || !canCompare(id)) {
        return;
    }
    shown = {left, right: id};
    notify();
};

export const closeCompare = (): void => {
    shown = null;
    notify();
};

export const useCompareSource = (): string | null => useSyncExternalStore(subscribe, getCompareSource);
export const useCompareShown = (): {left: string; right: string} | null => useSyncExternalStore(subscribe, () => shown);
