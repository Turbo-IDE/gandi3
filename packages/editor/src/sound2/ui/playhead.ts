/*
 * 播放头怎么送到画它的那几个组件。
 *
 * 走带每一帧都 `emit()` 一次（`audio/transport.ts` 的 `frame`），这是对的 ——
 * 播放头要 60 Hz 才不抖。**错的是把这个位置放进外壳的 state**：那样一来
 * `ui/SoundEditor.tsx` 整棵树每帧重渲染一次，走带条、声音列表、轨道列表、
 * 检查器全都跟着重来，只为了移动一条 1 像素的竖线。
 *
 * 实测（158 秒立体声，播放 5 秒）：外壳 305 次 commit、React 自己 358 ms、
 * 主线程 TaskDuration 1.5 s / 5.1 s。这些开销和"画一条线"没有任何关系。
 *
 * 所以位置只走这里：**谁画播放头，谁自己订阅**。订阅回调不碰 React，只有真的
 * 要重画的那一个组件才 setState —— 重渲染的范围从整棵树缩到一个组件。
 *
 * 拿位置一律从 `transport.state` 现读，不从回调参数里存一份：走带那边的位置是
 * 从 `ctx().currentTime` 反推的，现读永远是"现在听到的是第几拍"。
 */

import {useEffect, useRef, useState} from 'react';
import type {Transport} from '../audio/transport';

/**
 * 订阅播放头。
 *
 * 在放就按帧返回走带的实时位置，没在放就返回 `fallback`（外面传进来的那个
 * 静止位置，通常来自最后一次 `emit`）。单位跟着走带的模式走：乐谱是拍，
 * 采样是秒 —— 和 `TransportState.position` 一致，这里不做换算。
 *
 * `transport` 可以是 null（还没建好、或者这个视图不接走带），那就一直是
 * `fallback`。
 *
 * 只有**要画播放头**的组件才调它：调用者会以帧率重渲染，这正是要把它限制在
 * 一个组件里的原因。
 */
export const usePlayhead = (
    transport: Transport | null | undefined, fallback: number
): number => {
    const [live, setLive] = useState<number | null>(null);

    useEffect(() => {
        if (!transport) {
            return;
        }
        let raf = 0;
        let running = false;
        const tick = (): void => {
            setLive(transport.state.position);
            raf = requestAnimationFrame(tick);
        };
        /*
         * 订阅只用来看"起播了没"。走带每帧都会叫这个回调，所以它里面**一个
         * setState 都不能有** —— 那就等于没搬走。真正的每帧刷新交给上面那个
         * rAF，它只动这一个组件的 state。
         */
        const off = transport.subscribe(state => {
            if (state.playing === running) {
                return;
            }
            running = state.playing;
            if (running) {
                raf = requestAnimationFrame(tick);
                return;
            }
            if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
            /* 停下来之后位置由外面那份静止值说了算，别把最后一帧钉在这里。 */
            setLive(null);
        });
        if (transport.state.playing) {
            running = true;
            raf = requestAnimationFrame(tick);
        }
        return () => {
            if (raf) {
                cancelAnimationFrame(raf);
            }
            off();
        };
    }, [transport]);

    return live ?? fallback;
};

/**
 * 播放头按帧的位置，**不进 state**。
 *
 * `usePlayhead` 每帧 setState 一次，等于播放时整个组件每帧重渲染一遍，而且
 * 画播放头的那层画布每帧整面重画 —— 一块视口大小的画布走软件光栅，每帧几十
 * 兆像素，前台看着播就卡，后台不画就不卡。播放头现在是一个用 transform 挪的
 * DOM 元素，帧回调直接写它的样式，画布只在视图变了才重画。
 *
 * `onFrame(abs, playing)`：播放时每帧一次；停下、跳转（`idle` 变了）时补一次。
 * 回调用 ref 存着，每次渲染换最新的那份，订阅本身只跟着 `transport` 建一次。
 */
export const useLivePlayhead = (
    transport: Transport | null | undefined, idle: number,
    onFrame: (abs: number, playing: boolean) => void
): void => {
    const fn = useRef(onFrame);
    fn.current = onFrame;
    useEffect(() => {
        if (!transport?.state.playing) {
            fn.current(idle, false);
        }
    }, [transport, idle]);
    useEffect(() => {
        if (!transport) {
            return undefined;
        }
        let raf = 0;
        let running = false;
        const tick = (): void => {
            fn.current(transport.state.position, true);
            raf = requestAnimationFrame(tick);
        };
        const start = (): void => {
            running = true;
            raf = requestAnimationFrame(tick);
        };
        const stop = (): void => {
            running = false;
            if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
            fn.current(transport.state.position, false);
        };
        const off = transport.subscribe(state => {
            if (state.playing === running) {
                return;
            }
            if (state.playing) {
                start();
            } else {
                stop();
            }
        });
        if (transport.state.playing) {
            start();
        }
        return () => {
            if (raf) {
                cancelAnimationFrame(raf);
            }
            off();
        };
    }, [transport]);
};
