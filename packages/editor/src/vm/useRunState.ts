import {useEffect, useState} from 'react';
import {engine} from './engine';

export interface RunState {
    running: boolean;
    paused: boolean;
}

/**
 * Whether the project is running, and whether it is paused.
 *
 * The runtime says when scripts start and stop by themselves, so the toolbar
 * can show what the project is actually doing rather than what was last
 * clicked -- a project that finishes on its own stops looking like it is
 * running, without anything having to poll.
 */
export const useRunState = (): RunState => {
    const [state, setState] = useState<RunState>({running: false, paused: false});

    useEffect(() => {
        const runtime = engine.vm.runtime;
        const onStart = (): void => setState(s => ({...s, running: true}));
        // 停下的是线程，不是暂停：暂停着时线程都被冻住、不会走到这里，但别替 VM 断言它没暂停
        const onStop = (): void => setState({running: false, paused: engine.isPaused()});
        const onPause = (paused: boolean): void =>
            setState(s => ({...s, paused: !!paused}));

        runtime.on('PROJECT_RUN_START', onStart);
        runtime.on('PROJECT_RUN_STOP', onStop);
        runtime.on('PROJECT_RUN_PAUSE', onPause);
        // 初值要和 START/STOP 事件用同一个判据：运行时记的是「非监视器线程数」，当帧跑完的线程也算。
        // 用 threads.length 的话，挂载（全屏、画中画、换布局）正好撞上线程为空 / 只剩监视器线程的那一帧，
        // 初值就和运行时记的对不上，而 START/STOP 只在变化时发，状态会一直错下去。
        setState({running: runtime._nonMonitorThreadCount > 0, paused: engine.isPaused()});
        return () => {
            runtime.off('PROJECT_RUN_START', onStart);
            runtime.off('PROJECT_RUN_STOP', onStop);
            runtime.off('PROJECT_RUN_PAUSE', onPause);
        };
    }, []);

    return state;
};
