import '../bufferShim';
import '../uuidShim';
import React, {useLayoutEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {engine, useStageSize} from '@/vm/engine';
import MonitorLayer from '@/stage/MonitorLayer';
import Question from '@/stage/Question';
import TouchControls from '@/input/TouchControls';
import KeySettings from '@/input/KeySettings';
import {initTheme} from '@/theme';
import {setThemeRoot} from '@/themes/apply';
import {I18nBoundary, installI18n} from '@/i18n';
import {markPlayerOnly} from '@/stage/fullscreen';
import './player.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

import type {PlayerEvent, PlayerHandle} from './types';

export type {PlayerEvent, PlayerHandle} from './types';

/** 舞台按作品比例撑满容器；绘制缓冲跟着显示尺寸走。 */
const Player: React.FC<{host: HTMLElement}> = ({host}) => {
    const stack = useRef<HTMLDivElement>(null);
    const {width: stageW, height: stageH} = useStageSize();
    const [box, setBox] = useState({w: stageW, h: stageH});

    // 画布是引擎的，搬进来；见 Engine.mountStage。
    useLayoutEffect(() => {
        if (stack.current) engine.mountStage(stack.current);
    }, []);

    useLayoutEffect(() => {
        const fit = (): void => {
            const k = Math.min(host.clientWidth / stageW, host.clientHeight / stageH) || 1;
            const w = Math.max(1, Math.floor(stageW * k));
            const h = Math.max(1, Math.floor(stageH * k));
            setBox(prev => (prev.w === w && prev.h === h ? prev : {w, h}));
            engine.setStageDisplaySize(w, h);
        };
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(host);
        return () => observer.disconnect();
    }, [host, stageW, stageH]);

    return (
        <div className="gandi3-player-stage" ref={stack} style={{width: box.w, height: box.h}}>
            <MonitorLayer scale={box.w / stageW} readOnly />
            <Question />
            <TouchControls />
            <KeySettings />
        </div>
    );
};

// 引擎整页一份，同一时刻只能有一个播放器。
let mounted = false;

export const startPlayer = async (el: HTMLElement): Promise<PlayerHandle> => {
    if (mounted) throw new Error('Gandi 3 player is already mounted in this document');
    mounted = true;
    // 舞台输入是和编辑器共用的：不说一声，它会照编辑器的规矩让人拖动任何角色、双击选中角色。
    markPlayerOnly();
    el.classList.add('gandi3-player');
    // 主题变量只写在播放器自己的根上，不动宿主页面的 <html>。
    setThemeRoot(el);
    initTheme();
    await installI18n();

    const vm = engine.vm;
    const runtime = vm.runtime;
    const audio = (): Any => runtime.audioEngine;
    const listeners = new Map<PlayerEvent, Set<(data?: Any) => void>>();
    const emit = (event: PlayerEvent, data?: Any): void => {
        for (const fn of [...(listeners.get(event) ?? [])]) {
            try { fn(data); } catch { /* 宿主的回调出错不影响播放 */ }
        }
    };

    const cleanups: Array<() => void> = [];
    // 素材下载完还有一段：把矢量造型都转成图片（见 load）。进度接着素材的往后数，宿主的进度条不会倒退。
    let assetProgress = {loaded: 0, total: 0};
    cleanups.push(engine.onAssetProgress((loaded, total) => {
        assetProgress = {loaded, total};
        emit('progress', {loaded, total});
    }));
    const states: Array<[string, string]> = [
        ['PROJECT_RUN_START', 'running'], ['PROJECT_RUN_STOP', 'stopped'],
        ['PROJECT_RUN_PAUSE', 'paused'], ['PROJECT_RUN_RESUME', 'running']
    ];
    for (const [name, state] of states) {
        const fn = (): void => emit('state', state);
        runtime.on(name, fn);
        cleanups.push(() => runtime.off(name, fn));
    }

    /*
     * 自动播放的作品不是在手势里开始的，声音上下文是挂起的：页面上第一次点击 / 按键时恢复。
     * 挂在 window 的捕获阶段，点在宿主页面的哪里都算。
     */
    const unlock = (): void => {
        // 作品已暂停时点击页面不应恢复 AudioContext，否则暂停中的音频会继续播放（#683）
        if (engine.isPaused()) return;
        const context = audio()?.audioContext;
        if (context && context.state !== 'running') void context.resume?.();
    };
    for (const type of ['pointerdown', 'keydown', 'touchend']) {
        window.addEventListener(type, unlock, true);
        cleanups.push(() => window.removeEventListener(type, unlock, true));
    }

    const root = createRoot(el);
    root.render(<I18nBoundary><Player host={el} /></I18nBoundary>);
    engine.start();

    return {
        vm,
        load: async data => {
            try {
                assetProgress = {loaded: 0, total: 0};
                await engine.loadProject(data);
                /*
                 * 编辑器里矢量造型是用到时才转成图片（打开快），第一次换上时要等一两帧（#563）。
                 * 播放器宁可在开始前多等一会儿，保证运行时换造型不用等。
                 */
                const renderer = runtime.renderer;
                if (renderer?.loadAllPictures) {
                    const base = assetProgress;
                    await renderer.loadAllPictures((done: number, total: number) => {
                        if (total > 0) emit('progress', {loaded: base.loaded + done, total: base.total + total});
                    });
                }
                emit('ready', {width: engine.stageWidth, height: engine.stageHeight});
            } catch (error) {
                emit('error', String((error as Any)?.message ?? error).slice(0, 400));
                throw error;
            }
        },
        start: () => {
            engine.start();
            if (engine.isPaused()) engine.setPaused(false);
            vm.greenFlag();
            unlock();
        },
        stop: () => vm.stopAll(),
        setPaused: paused => { engine.setPaused(paused); },
        isPaused: () => engine.isPaused(),
        setMuted: muted => {
            const node = audio()?.inputNode;
            if (node?.gain) node.gain.value = muted ? 0 : 1;
        },
        screenshot: (width, height, format = 'jpeg') => engine.captureStage(width, height, format, true),
        screenshotAsync: (width, height, format = 'jpeg') => engine.captureStageNextFrame(width, height, format),
        key: (key, isDown) => vm.postIOData('keyboard', {key, isDown}),
        on: (event, listener) => {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(listener);
            return () => { listeners.get(event)?.delete(listener); };
        },
        destroy: () => {
            vm.stopAll();
            vm.clear?.();
            for (const fn of cleanups.splice(0)) fn();
            listeners.clear();
            root.unmount();
            el.classList.remove('gandi3-player');
            setThemeRoot(null);
            mounted = false;
        }
    };
};
