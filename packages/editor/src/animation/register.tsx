import {createRoot} from 'react-dom/client';
import * as reg from '@/engine/registry';
import {t, tm} from '@/i18n';
import {AnimRoot} from './AnimRoot';
import {engine} from '@/vm/engine';
import {openRigPage} from '@/engine/rigSession';
import * as objects from '@/engine/objects';
import {typing} from '@/ui/keymap';

/**
 * 装配编辑器里的「动画」页：内置，不跟着扩展走（动画是 VM 的内置功能，同瓦片地图，设计稿 3.1）。
 *
 * 用宿主页的写法挂（`host: 'animation'`）：整页自己画，排在碰撞后面。卸载放进微任务，原因同光与粒子页
 * （engine/pages/fx/register.tsx）。
 */

export const ANIMATION_PAGE = 'builtin.animation';
const ID = ANIMATION_PAGE;

export const installAnimationRigPage = (): (() => void) => {
    const offHost = reg.addHostRigPage('animation', {
        anchors: false,
        chrome: {strip: false},
        guides: false,
        render: (host, api) => {
            const box = document.createElement('div');
            box.dataset.rigKeys = 'off';
            box.style.cssText = 'display:flex;flex:1 1 auto;min-width:0;height:100%';
            // 装配的键表不进这一页，撤销 / 重做在这里接（动画数据走 objects 的撤销栈）
            box.addEventListener('keydown', e => {
                const mod = e.ctrlKey || e.metaKey;
                const k = e.key.toLowerCase();
                if (!mod || typing(e.target) || (k !== 'z' && k !== 'y')) {
                    return;
                }
                if (k === 'y' || e.shiftKey) {
                    objects.redoEngine();
                } else {
                    objects.undoEngine();
                }
                e.preventDefault();
                e.stopPropagation();
            });
            host.append(box);
            const root = createRoot(box);
            root.render(<AnimRoot api={api} />);
            return () => {
                queueMicrotask(() => root.unmount());
            };
        }
    });
    const offPage = reg.addRigPage(ID, {label: tm('动画'), order: 0.5, host: 'animation'});
    // 积木栏的「打开动画编辑器」按钮（scratch-vm 的 gandi_animation 发的事件）
    const runtime = (engine.vm as unknown as {runtime: {on: (e: string, f: () => void) => void; off: (e: string, f: () => void) => void}}).runtime;
    const open = (): void => openRigPage(ID);
    runtime.on('GANDI_ANIMATION_OPEN', open);
    // 调试面板引擎页的一行：这一步有几只角色在播、走了几次转移、花了多少时间
    const offDebug = reg.addDebugRow(ID, {
        id: 'animation',
        label: tm('动画'),
        tint: '#d9558c',
        sample: () => {
            const s = (runtime as unknown as {animation?: {stats?: {players: number; transitions: number; ms: number}}}).animation?.stats;
            return {ms: s?.ms ?? 0, note: s ? t('{n} 个角色在播 · 这一步 {k} 次转移', {n: s.players, k: s.transitions}) : undefined};
        }
    });
    return () => {
        runtime.off('GANDI_ANIMATION_OPEN', open);
        offDebug();
        offPage();
        offHost();
    };
};
