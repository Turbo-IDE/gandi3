/**
 * 声音编辑器里最近复制 / 剪切的那一段，给声音列表的「从剪贴板新建声音」用（反馈 #280）。
 *
 * 编辑器自己的粘贴还用它自己那份（SoundEditor 的 clipboard）；这里只是多存一份让列表拿得到。
 * 存的是 SampleDoc（切下来的那几段剪辑），新建时再渲染成音频。
 */
import {useSyncExternalStore} from 'react';
import type {SampleDoc} from './model/types';

let copied: SampleDoc | null = null;
const listeners = new Set<() => void>();

export const setSoundClipboard = (doc: SampleDoc | null): void => {
    copied = doc;
    listeners.forEach(fn => fn());
};

export const soundClipboard = (): SampleDoc | null => copied;

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const useSoundClipboard = (): SampleDoc | null => useSyncExternalStore(subscribe, soundClipboard);
