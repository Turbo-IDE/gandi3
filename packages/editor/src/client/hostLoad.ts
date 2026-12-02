import {tm} from '@/i18n/core';
import {clientBridge, type HostProjectLoadState} from './mode';

/**
 * 宿主要交作品过来时，编辑器的加载界面从第一帧就在，直到作品装好、或者宿主说失败。
 *
 *  - 'waiting'：作品还没到。标题「下载作品中」，不显示进度条。
 *  - 'failed'：宿主准备作品失败。加载界面上显示原因，不关掉，也不露出一个空编辑器让人误以为作品是空的。
 *  - 'idle'：没有要等的作品（网页版、新建作品），或者已经装好。
 *
 * 作品字节到了之后由 App 的 load() 接手（标题换成「正在打开作品」，带素材进度）；
 * 装好后 done() 把这里放回 idle。
 */
export type HostLoadPhase =
    | {phase: 'idle'}
    | {phase: 'waiting'; title: string}
    | {phase: 'failed'; message: string};

export interface HostLoadStore {
    get: () => HostLoadPhase;
    subscribe: (listener: () => void) => () => void;
    /** 作品已经装好（或已由别的路径接手）。 */
    done: () => void;
    /** 编辑器自己装这份作品时失败了：只在「宿主要交作品」期间才占满加载界面，其余情况原样不动。 */
    fail: (message: string) => void;
    /** 接上宿主的状态推送；返回取消函数。 */
    attach: () => () => void;
}

// tm 只标记原文，翻译在显示时由调用方传入的 resolveTitle 做。
const WAITING_TITLE = tm('正在下载作品…');
const FAILED_TITLE = tm('作品载入失败');

type Host = ReturnType<typeof clientBridge>;

/**
 * 宿主不是一直在的：编辑器的模块在页面一加载就求值，而宿主要等握手完成才装上（main.tsx 等 installHost() 之后才挂载）。
 * 所以不能在创建 store 时就读宿主，要等第一次真的有人读（挂载渲染）时再读一次，并且读到就固定下来。
 * host 传函数是为了这个；直接传宿主对象也行（测试、宿主已就绪时）。
 */
export const createHostLoadStore = (resolveTitle: (zh: string) => string = zh => zh,
    hostSource: Host | (() => Host) = clientBridge): HostLoadStore => {
    let resolved: {host: Host} | null = null;
    const hostNow = (): Host => {
        if (resolved) return resolved.host;
        const host = typeof hostSource === 'function' ? hostSource() : hostSource;
        // 还没有宿主就不固定：握手之后再读才有。
        if (host) resolved = {host};
        return host;
    };
    let initialised = false;
    let current: HostLoadPhase = {phase: 'idle'};
    const init = (): void => {
        if (initialised) return;
        const host = hostNow();
        // 没读到宿主：保持未初始化，下一次读取再试（编辑器还没挂载时不会有人读，挂载后宿主一定已经装好）。
        if (!host) return;
        initialised = true;
        if (host.expectsProject === true && host.onProjectReceived) {
            current = {phase: 'waiting', title: resolveTitle(WAITING_TITLE)};
        }
    };
    const listeners = new Set<() => void>();
    const set = (next: HostLoadPhase): void => {
        // 失败之后不再被「准备中」盖回去：用户得先看到原因。
        if (current.phase === 'failed' && next.phase === 'waiting') return;
        current = next;
        listeners.forEach(listener => listener());
    };
    return {
        get: () => { init(); return current; },
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        done: () => { init(); if (current.phase !== 'idle') set({phase: 'idle'}); },
        fail: message => {
            init();
            if (current.phase === 'idle') return;
            current = {phase: 'failed', message: String(message || '').slice(0, 400) || resolveTitle(FAILED_TITLE)};
            listeners.forEach(listener => listener());
        },
        attach: () => { init(); return hostNow()?.onProjectLoadState?.((state: HostProjectLoadState) => {
            if (state?.state === 'failed') {
                set({phase: 'failed', message: String(state.message || '').slice(0, 400) || resolveTitle(FAILED_TITLE)});
            } else if (state?.state === 'preparing') {
                set({phase: 'waiting', title: String(state.title || '').slice(0, 80) || resolveTitle(WAITING_TITLE)});
            }
        }) || (() => undefined); }
    };
};
