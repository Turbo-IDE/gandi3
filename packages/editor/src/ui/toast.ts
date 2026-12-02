/**
 * One place for the editor to say something.
 *
 * Gandi 2.0 puts these in a dark card at the top right that slides in, waits a
 * few seconds and goes -- and every part of the editor uses the same one, so a
 * message means the same thing wherever it came from.  Before this, each panel
 * grew its own line of red text somewhere in its own chrome, which is a
 * different thing in every corner and stays there afterwards.
 *
 * A message is not part of a panel, so this is not a React context: anything
 * can call it, including code that has no component around it at all.
 */

export type ToastKind = 'success' | 'error' | 'warn' | 'info' | 'loading';

export interface Toast {
    id: number;
    kind: ToastKind;
    text: string;
    /** Milliseconds before it goes by itself; nothing waits for a loading one. */
    life: number;
    /** Set while it is sliding out, so the card can be animated away. */
    leaving?: boolean;
    /** 卡片上的一颗按钮（比如「定位」）：点了做这件事，然后收起。 */
    action?: ToastAction;
}

export interface ToastAction {
    label: string;
    run: () => void;
}

export interface ToastOptions {
    /** Milliseconds; 0 or less means it stays until something dismisses it. */
    life?: number;
    /** Replace this one rather than adding another -- loading, then the result. */
    id?: number;
    action?: ToastAction;
}

/** How long each kind sits there, following 2.0. */
const LIFE: Record<ToastKind, number> = {
    success: 3000,
    info: 3000,
    warn: 4000,
    error: 5000,
    // A loading message is over when whatever it is about is over.
    loading: 0
};

/** Long enough for the card to slide out before it stops being drawn. */
const LEAVE_MS = 220;

let toasts: Toast[] = [];
let counter = 0;
const listeners = new Set<() => void>();
const timers = new Map<number, number>();

const announce = (): void => {
    for (const fn of listeners) {
        fn();
    }
};

export const onToastsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/*
 * Told once per new message, with its kind -- for whatever wants to react to
 * a message being said rather than to the list changing (the theme's error
 * sound, say).  Replacing a message in place counts too: "正在导出…" turning
 * into an error is an error being said.
 */
type ShownListener = (kind: ToastKind, text: string) => void;
const shownListeners = new Set<ShownListener>();

export const onToastShown = (fn: ShownListener): (() => void) => {
    shownListeners.add(fn);
    return () => {
        shownListeners.delete(fn);
    };
};

const announceShown = (kind: ToastKind, text: string): void => {
    for (const fn of shownListeners) {
        try {
            fn(kind, text);
        } catch {
            // A listener failing is not the message's problem.
        }
    }
};

export const currentToasts = (): Toast[] => toasts;

const clearTimer = (id: number): void => {
    const timer = timers.get(id);
    if (timer) {
        window.clearTimeout(timer);
        timers.delete(id);
    }
};

/** Take it off the screen, letting it slide out first. */
export const dismissToast = (id: number): void => {
    clearTimer(id);
    if (!toasts.some(t => t.id === id)) {
        return;
    }
    toasts = toasts.map(t => (t.id === id ? {...t, leaving: true} : t));
    announce();
    window.setTimeout(() => {
        toasts = toasts.filter(t => t.id !== id);
        announce();
    }, LEAVE_MS);
};

const arm = (toast: Toast): void => {
    clearTimer(toast.id);
    if (toast.life > 0) {
        timers.set(toast.id, window.setTimeout(() => dismissToast(toast.id), toast.life));
    }
};

const show = (kind: ToastKind, text: string, options?: ToastOptions): number => {
    const life = options?.life ?? LIFE[kind];
    // Replacing one in place is how "正在导出…" becomes "导出好了" without two
    // cards appearing one after the other.
    if (options?.id && toasts.some(t => t.id === options.id)) {
        const id = options.id;
        toasts = toasts.map(t => (t.id === id ? {...t, kind, text, life, leaving: false, action: options.action} : t));
        arm({id, kind, text, life});
        announce();
        announceShown(kind, text);
        return id;
    }
    counter += 1;
    const made: Toast = {id: counter, kind, text, life, action: options?.action};
    toasts = [...toasts, made];
    arm(made);
    announce();
    announceShown(kind, text);
    return made.id;
};

/**
 * Say something.
 *
 * `toast.success('已复制到剪贴板')` and it is said, wherever the caller is.
 * A loading one stays until it is replaced or dismissed:
 *
 *     const id = toast.loading('正在导出…');
 *     toast.success('导出好了', {id});
 */
export const toast = {
    success: (text: string, options?: ToastOptions): number =>
        show('success', text, options),
    error: (text: string, options?: ToastOptions): number =>
        show('error', text, options),
    warn: (text: string, options?: ToastOptions): number =>
        show('warn', text, options),
    info: (text: string, options?: ToastOptions): number =>
        show('info', text, options),
    loading: (text: string, options?: ToastOptions): number =>
        show('loading', text, options),
    dismiss: dismissToast
};

/** Hold the countdown while the pointer is on the card, and start it again after. */
export const holdToast = (id: number, held: boolean): void => {
    const found = toasts.find(t => t.id === id);
    if (!found) {
        return;
    }
    if (held) {
        clearTimer(id);
    } else {
        arm(found);
    }
};
