import {useSyncExternalStore} from 'react';
import {canEdit, onCollabState} from '@/collab/session';
import type {PageDoc} from './pageDoc';

// The host imports only this small bridge; the DSL compiler/Monaco stay lazy.
type DocApi = Pick<typeof import('./pageDoc'), 'openDocs' | 'onCodeStateChanged' | 'onDocsChanged'>;
let api: DocApi | null = null;
let revision = 0;
const listeners = new Set<() => void>();
const notify = (): void => {
    revision++;
    listeners.forEach(fn => fn());
};
const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
};
export const useCodeStateRevision = (): number => useSyncExternalStore(subscribe, () => revision);
export const canEditCode = (): boolean => canEdit('edit.blocks');
export const useCodeEditable = (): boolean => useSyncExternalStore(onCollabState, canEditCode);
export const pendingCodeDocs = (): PageDoc[] => api?.openDocs().filter(doc => doc.unappliedCount > 0) ?? [];

/** Recheck authority synchronously, including when a hidden view is being released. */
export const flushCodeDoc = (doc: PageDoc): void => {
    doc.setEditable(canEditCode());
    doc.flush();
    void doc.saveDraftsNow();
};
export const flushCodeDocs = (): void => api?.openDocs().forEach(flushCodeDoc);

/** Installed once by the lazy view; retained docs still need permission/lifecycle updates. */
export const installCodeEditorState = (next: DocApi): void => {
    if (api) return;
    api = next;
    const permissions = (): void => {
        next.openDocs().forEach(doc => doc.setEditable(canEditCode()));
        notify();
    };
    next.onDocsChanged(permissions);
    next.onCodeStateChanged(notify);
    onCollabState(permissions);
    window.addEventListener('pagehide', flushCodeDocs);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushCodeDocs();
    });
    window.addEventListener('beforeunload', event => {
        flushCodeDocs();
        if (pendingCodeDocs().length) {
            event.preventDefault();
            event.returnValue = '';
        }
    });
    permissions();
};

// Each window owns its own viewport, never PageDoc (which is shared by all windows).
export type Viewport = {state: import('monaco-editor').editor.ICodeEditorViewState; moved: boolean};
const viewports = new Map<string, Map<string, Viewport>>();
export const viewportOf = (panel: string, uri: string): Viewport | undefined => viewports.get(panel)?.get(uri);
export const rememberViewport = (panel: string, uri: string, value: Viewport): void => {
    let pages = viewports.get(panel);
    if (!pages) viewports.set(panel, pages = new Map());
    pages.delete(uri);
    pages.set(uri, value);
    if (pages.size > 40) pages.delete(pages.keys().next().value!);
};
