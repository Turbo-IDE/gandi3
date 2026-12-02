import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {pendingCodeDocs} from './editorState';
import type {PageDoc} from './pageDoc';
import {firstPendingCodeLocation, requestPendingCodeNavigation} from './pendingNavigation';

// Keep save/export independent of Monaco and the lazy PageDoc implementation.
type PendingPage = Pick<PageDoc, 'targetId' | 'pageId' | 'unappliedCount'>;
const navigators = new Set<(doc: PendingPage) => void>();

/** The persistent editor chrome supplies its dock API, even when all workspaces are closed. */
export const onSaveNoticeNavigation = (open: (doc: PendingPage) => void): (() => void) => {
    let cancel: (() => void) | undefined;
    const navigate = (doc: PendingPage): void => {
        cancel?.();
        const live = pendingCodeDocs().find(item => item === doc);
        const location = live && firstPendingCodeLocation(live);
        if (!location) return;
        open(doc);
        cancel = requestPendingCodeNavigation(location);
    };
    navigators.add(navigate);
    return () => { cancel?.(); navigators.delete(navigate); };
};

/** Call only after the save/export has succeeded, never for canceled or failed operations. */
export const showUnappliedSaveNotice = (): void => {
    const count = pendingCodeDocs().reduce((sum, doc) => sum + doc.unappliedCount, 0);
    if (!count) return;
    toast.warn(t('已保存有效积木，代码有 {n} 段未应用', {n: count}), {
        life: 8000,
        action: {label: t('返回修改'), run: () => {
            // The project/page may have changed or the errors may have been fixed since saving.
            const doc = pendingCodeDocs()[0];
            const open = [...navigators].pop();
            if (doc && open) open(doc);
        }}
    });
};
