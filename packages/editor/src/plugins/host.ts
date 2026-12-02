import type {DockApi} from '@/dock/DockContext';
import {PluginApiError} from './lifecycle';

let dockSource: (() => DockApi) | null = null;
const listeners = new Set<() => void>();
export const bindPluginHost = (source: () => DockApi): (() => void) => {
    dockSource = source;
    return () => { if (dockSource === source) { dockSource = null; finishPluginLayoutWrite(); } };
};
export const pluginDock = (): DockApi => {
    if (!dockSource) throw new PluginApiError('HOST_UNAVAILABLE', 'Editor host is not mounted');
    return dockSource();
};
export const onPluginLayout = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
};
export const notifyPluginLayout = (): void => {
    finishPluginLayoutWrite();
    for (const listener of [...listeners]) listener();
};
export const writablePluginDock = (): DockApi => {
    const dock = pluginDock();
    if (dock.followLocked || dock.locked) throw new PluginApiError('LAYOUT_LOCKED', 'The editor layout is locked');
    if (dock.drag) throw new PluginApiError('EDITOR_BUSY', 'A panel is being dragged');
    return dock;
};
export const mutablePluginDock = (): DockApi => {
    const dock = pluginDock();
    if (dock.followLocked) throw new PluginApiError('LAYOUT_LOCKED', 'Following another editor layout');
    return dock;
};
let pending = false;
/** React commits asynchronously. Reject a second SDK layout write until a fresh render is published. */
export const beginPluginLayoutWrite = (): void => {
    if (pending) throw new PluginApiError('LAYOUT_PENDING', 'Wait for layout.subscribe before another layout write');
    pending = true;
};
export const finishPluginLayoutWrite = (): void => { pending = false; };
export const layoutRevision = (): string => JSON.stringify(pluginDock().layout);
