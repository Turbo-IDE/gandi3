/** Native editors own their keys, including nested contenteditable and IME input. */
export const isPaintTextInput = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null;
    return Boolean(el && (el.isContentEditable ||
        el.closest?.('input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"]')));
};

/** 聚焦的滑杆（bits.tsx 的 Slider）自己用方向键调值，画板不能同时拿去微调选中的图形。 */
const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
const sliderKey = (e: KeyboardEvent): boolean => SLIDER_KEYS.has(e.key) &&
    Boolean((e.target as HTMLElement | null)?.closest?.('[role="slider"]'));

/** Focus wins over hover: a second visible editor must not also handle this key. */
export const ownsPaintKey = (host: HTMLElement | null, e: KeyboardEvent, undoKey: boolean): boolean => {
    if (!host || e.defaultPrevented || e.isComposing || e.keyCode === 229 || sliderKey(e) ||
        isPaintTextInput(e.target) || isPaintTextInput(host.ownerDocument.activeElement)) {
        return false;
    }
    const doc = host.ownerDocument;
    const active = doc.activeElement;
    const panel = host.closest('.paint-panel');
    if (active && active !== doc.body && active !== doc.documentElement) {
        return host.contains(active) || Boolean(panel?.contains(active));
    }
    // Menus may return focus to body. Keep the existing hover fallback for that case.
    return host.matches(':hover') || Boolean(undoKey && panel?.matches(':hover'));
};

/** Do not steal focus from fields/buttons; blank paint surfaces retain keyboard ownership. */
export const focusPaintSurface = (host: HTMLElement, target: EventTarget | null): void => {
    const el = target as HTMLElement | null;
    if (isPaintTextInput(target) || el?.closest?.('button, a[href], [tabindex]') !== host) {
        return;
    }
    host.focus({preventScroll: true});
};
