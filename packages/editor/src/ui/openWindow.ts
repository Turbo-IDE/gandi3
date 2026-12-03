/**
 * 开新窗口并拿到它的引用。
 *
 * 社区站（www.ccw.site）把页面的 window.open 换成了自己的函数：只把网址交给原来的 open（窗口照样开），
 * 然后一律返回 null（vendor~main 里的 `window.open = n => (…, null)`）。靠返回值继续往窗口里写字、
 * 跳转、收消息的地方（CLI 授权、分享到工坊）因此都当成「弹窗被拦」，用户只看到一页 about:blank。
 *
 * 被换掉时借一个同源的隐藏 iframe 里原生的 open，以本页为 this 调用：窗口的 opener 仍是本页，
 * 和直接调用一样；仍然要在用户点击里同步调用，浏览器的拦截规则照旧。
 */
let frame: HTMLIFrameElement | null = null;

const isNative = (fn: unknown): boolean => {
    try {
        return typeof fn === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn));
    } catch {
        return false;
    }
};

const pristineOpen = (): typeof window.open | null => {
    try {
        if (!frame?.isConnected) {
            frame = document.createElement('iframe');
            frame.style.display = 'none';
            frame.setAttribute('aria-hidden', 'true');
            frame.tabIndex = -1;
            document.documentElement.appendChild(frame);
        }
        const open = frame.contentWindow?.open;
        return isNative(open) ? open as typeof window.open : null;
    } catch {
        return null;
    }
};

import {clientBridge} from '@/client/mode';

export const openWindow = (url: string, target = '_blank', features?: string): Window | null => {
    const openExternal = clientBridge()?.openExternal;
    if (openExternal && /^https?:\/\//i.test(url)) {
        void Promise.resolve(openExternal(url)).catch(() => undefined);
        return null;
    }
    if (!isNative(window.open)) {
        const open = pristineOpen();
        if (open) {
            try {
                return Reflect.apply(open, window, features === undefined ? [url, target] : [url, target, features]) as Window | null;
            } catch { /* 退回页面上的那个 */ }
        }
    }
    return window.open(url, target, features);
};
