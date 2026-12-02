// Middle-button gestures belong to the workspace, never Blockly's block dragger.
// Coordinates and scrollbar metrics are CSS pixels, independent of workspace zoom.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
interface Surface {host: HTMLElement; ws: Any}
interface Options {
    resolve(target: EventTarget | null): Surface | null;
    canClick(event: MouseEvent): boolean;
    onClick(ws: Any, x: number, y: number, event: MouseEvent): void;
    onPanStart?: () => void;
    document?: Document;
    window?: Window;
}
const DISTANCE = 4;
const HOLD_MS = 180;
export const installMiddleWorkspacePan = (options: Options): (() => void) => {
    const doc = options.document ?? document;
    const win = options.window ?? window;
    let gesture: {surface: Surface; down: MouseEvent; x: number; y: number;
        scrollX: number; scrollY: number; metrics: Any; panning: boolean; clickable: boolean} | null = null;
    let timer: number | undefined;
    const consume = (event: MouseEvent): void => {
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    const alive = (): boolean => !!gesture && gesture.surface.host.isConnected &&
        gesture.surface.host.contains(gesture.surface.ws.getInjectionDiv?.());
    const clear = (): void => {
        if (timer !== undefined) win.clearTimeout(timer);
        timer = undefined;
        gesture?.surface.host.classList.remove('is-middle-panning');
        gesture = null;
    };
    const pan = (): void => {
        if (!alive()) { clear(); return; }
        const g = gesture!;
        if (g.panning) return;
        g.panning = true;
        g.surface.ws.scrollbar?.resize?.();
        g.scrollX = g.surface.ws.scrollX ?? 0;
        g.scrollY = g.surface.ws.scrollY ?? 0;
        g.metrics = g.surface.ws.getMetrics?.();
        g.surface.host.classList.add('is-middle-panning');
        options.onPanStart?.();
    };
    const move = (x: number, y: number): void => {
        const g = gesture;
        if (!g?.panning || !g.metrics || !g.surface.ws.scrollbar?.set) return;
        const m = g.metrics;
        // Same bounds and scrollbar conversion as Blockly.WorkspaceDragger.drag.
        const sx = Math.max(m.viewWidth - m.contentLeft - m.contentWidth,
            Math.min(g.scrollX + x - g.down.clientX, -m.contentLeft));
        const sy = Math.max(m.viewHeight - m.contentTop - m.contentHeight,
            Math.min(g.scrollY + y - g.down.clientY, -m.contentTop));
        g.surface.ws.scrollbar.set(-sx - m.contentLeft, -sy - m.contentTop);
    };
    const down = (event: MouseEvent): void => {
        if (gesture) clear();
        if (event.button !== 1) return;
        const surface = options.resolve(event.target);
        if (!surface) return;
        consume(event);
        gesture = {surface, down: event, x: event.clientX, y: event.clientY,
            scrollX: surface.ws.scrollX ?? 0, scrollY: surface.ws.scrollY ?? 0,
            metrics: null, panning: false, clickable: options.canClick(event)};
        timer = win.setTimeout(pan, HOLD_MS);
    };
    const motion = (event: MouseEvent): void => {
        if (!gesture) return;
        if (!alive() || !(event.buttons & 4)) { clear(); return; }
        consume(event);
        gesture.x = event.clientX;
        gesture.y = event.clientY;
        if (Math.hypot(event.clientX - gesture.down.clientX, event.clientY - gesture.down.clientY) >= DISTANCE) pan();
        move(event.clientX, event.clientY);
    };
    const up = (event: MouseEvent): void => {
        if (!gesture || event.button !== 1) return;
        consume(event);
        const g = gesture;
        if (!alive()) { clear(); return; }
        // A release can be the first event after a quick move; do not mistake it for a click.
        if (Math.hypot(event.clientX - g.down.clientX, event.clientY - g.down.clientY) >= DISTANCE) pan();
        if (g.panning) move(event.clientX, event.clientY);
        const click = !g.panning && g.clickable;
        clear();
        if (click) options.onClick(g.surface.ws, g.down.clientX, g.down.clientY, g.down);
    };
    const aux = (event: MouseEvent): void => {
        if (event.button === 1 && options.resolve(event.target)) consume(event);
    };
    const visibility = (): void => { if (doc.hidden) clear(); };
    doc.addEventListener('mousedown', down, true);
    doc.addEventListener('mousemove', motion, true);
    doc.addEventListener('mouseup', up, true);
    doc.addEventListener('auxclick', aux, true);
    doc.addEventListener('visibilitychange', visibility);
    win.addEventListener('blur', clear);
    return () => {
        clear();
        doc.removeEventListener('mousedown', down, true);
        doc.removeEventListener('mousemove', motion, true);
        doc.removeEventListener('mouseup', up, true);
        doc.removeEventListener('auxclick', aux, true);
        doc.removeEventListener('visibilitychange', visibility);
        win.removeEventListener('blur', clear);
    };
};
