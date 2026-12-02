/**
 * Which workspace the shared palette is serving.
 *
 * Scratch has one workspace, so "the sprite being edited" answers every
 * question at once: whose blocks the palette lists, whose costumes the
 * dropdowns offer, where a new variable goes.  Here several workspaces are
 * open together and there is one palette between them, so that question needs
 * an answer of its own.
 *
 * The answer is the workspace last worked in.  Clicking or dragging in a
 * workspace makes the palette that sprite's palette -- its costumes in "switch
 * costume to", its sounds in "play sound", its variables and custom blocks --
 * and the palette's panel says whose it is, so it is never a guess.  Nothing
 * else moves: the sprite selected in the sprite list, and so the workspaces
 * that follow the selection, stay where the user put them.  Working in a
 * pinned workspace must not yank every other panel over to that sprite.
 */

import {engine} from '@/vm/engine';

let focused: string | null = null;
const listeners = new Set<() => void>();

/*
 * 切了场景，上次工作的那个工作区属于一个已经休眠的角色。
 *
 * 它的面板迟早会卸载并调 forgetIfFocused —— 但那要等 targetsUpdate 走到 React、
 * 面板重建之后；在那之前积木栏就已经因为 BLOCKSINFO_UPDATE 重建过一次，读到的
 * 还是休眠角色的 id（toolbox 那边会退回编辑目标，但 VM 的 paletteTarget 和其它
 * 直接读 focusedTarget() 的地方不会）。切换一发生就忘掉，不留这个窗口。
 * 场景的 target id 跨场景唯一，休眠角色永远不会是新场景里的谁。
 */
let sceneGuardInstalled = false;
const installSceneGuard = (): void => {
    if (sceneGuardInstalled) {
        return;
    }
    sceneGuardInstalled = true;
    engine.vm.on('SCENE_SWITCHED', () => {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        focusWorkspace(null);
    });
};

export const onPaletteFocusChanged = (fn: () => void): (() => void) => {
    installSceneGuard();
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** The workspace the user is working in, or null before any has been used. */
export const focusedTarget = (): string | null => focused;

export const focusWorkspace = (targetId: string | null): void => {
    installSceneGuard();
    if (targetId === focused) {
        return;
    }
    focused = targetId;
    // The VM needs it too: a monitor made by ticking a checkbox beside a
    // sprite's own variable belongs to the sprite the palette is offering.
    engine.vm.runtime.setPaletteTarget?.(targetId);
    for (const fn of listeners) {
        fn();
    }
};

/**
 * A sprite that is gone cannot be the one being worked in; the palette falls
 * back to whatever the VM is editing.
 */
export const forgetIfFocused = (targetId: string): void => {
    if (focused === targetId) {
        focusWorkspace(null);
    }
};
