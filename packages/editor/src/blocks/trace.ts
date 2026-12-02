import {t} from '@/i18n';
/**
 * A running account of what the workspaces are doing, for when the answer to
 * "why did that reload" cannot be reasoned out from the code.
 *
 * Off by default and switched on from the console -- `blocksTrace(true)`,
 * remembered across reloads -- so that turning it on does not need a rebuild
 * and leaving it off costs a boolean per event.
 */

const KEY = 'gandi3.blocksTrace';

/*
 * On unless it has been turned off.
 *
 * It is on by default while the reload-on-sprite-switch is still being chased:
 * the events it prints are the ones that only happen when something is being
 * built, so an editor sitting still prints nothing, and being able to say
 * "paste me the [blocks] lines" beats asking for a setting to be turned on
 * first and the problem reproduced again.
 */
let on = (() => {
    try {
        return window.localStorage.getItem(KEY) !== '0';
    } catch {
        return true;
    }
})();

export const trace = (...what: unknown[]): void => {
    if (on) {
        console.info('[blocks]', ...what);
    }
};

export const tracing = (): boolean => on;

const setTracing = (want: boolean): boolean => {
    on = want;
    try {
        window.localStorage.setItem(KEY, want ? '1' : '0');
    } catch {
        // Private browsing; it just will not be remembered.
    }
    console.info(`[blocks] 追踪${want ? t('已打开') : t('已关闭')}`);
    return want;
};

// On window rather than exported, because the point of it is to be reachable
// from the console of a running editor.
(window as unknown as {blocksTrace: (want?: boolean) => boolean}).blocksTrace =
    (want = true) => setTracing(want);
