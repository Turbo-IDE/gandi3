import React, {useState} from 'react';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import ConfirmDialog from '@/ui/ConfirmDialog';
import NameDialog from '@/ui/NameDialog';
import {toast} from '@/ui/toast';
import type {ThemeDoc} from './model';
import {deleteTheme, findTheme, forkTheme, MAX_THEMES, renameTheme, selectTheme} from './store';
import {exportThemeFile, themeFileName, themeToFile} from './share';
import {renderThemeSnapshot} from './snapshot';
import {shareToWorkshop} from '@/ui/workshop';
import {t} from '@/i18n';

/**
 * 对一套主题能做的事：使用、另存、改名、导出、分享到创意工坊、删除。
 *
 * 主题工作室的头部菜单、预设卡片的右键、顶栏主题菜单的右键都是这一份，免得三处
 * 各长一副脾气。要弹对话框的动作（改名、另存、删除）由这里管状态，调用方把
 * `dialogs` 渲染出来就行。
 */
export interface ThemeActions {
    use: (doc: ThemeDoc) => void;
    copy: (doc: ThemeDoc) => void;
    rename: (doc: ThemeDoc) => void;
    exportFile: (doc: ThemeDoc) => Promise<void>;
    /** 开创意工坊的发布页，把主题文件和一张预览图带过去；内置主题不分享。 */
    share: (doc: ThemeDoc) => void;
    remove: (doc: ThemeDoc) => void;
    /** 右键菜单的条目。`studio` 给了就多一条「在主题工作室里打开」。 */
    items: (doc: ThemeDoc, extra?: {studio?: () => void; currentId?: string}) => ContextMenuItem[];
    dialogs: React.ReactNode;
}

export const useThemeActions = (options: {onCopied?: (id: string) => void} = {}): ThemeActions => {
    const [naming, setNaming] = useState<{mode: 'rename' | 'copy'; doc: ThemeDoc} | null>(null);
    const [removing, setRemoving] = useState<ThemeDoc | null>(null);

    const use = (doc: ThemeDoc): void => selectTheme(doc.id);
    const copy = (doc: ThemeDoc): void => setNaming({mode: 'copy', doc});
    const rename = (doc: ThemeDoc): void => {
        if (!doc.builtin) {
            setNaming({mode: 'rename', doc});
        }
    };
    const remove = (doc: ThemeDoc): void => {
        if (!doc.builtin) {
            setRemoving(doc);
        }
    };

    const exportFile = async (doc: ThemeDoc): Promise<void> => {
        try {
            await exportThemeFile(doc);
            toast.success(t('已导出为文件'));
        } catch (err) {
            toast.error(`导不出去：${(err as Error).message}`);
        }
    };

    // 要在点击里同步开窗口（不然被当成弹窗拦掉），文件和预览图开了窗口再准备。
    const share = (doc: ThemeDoc): void => {
        if (doc.builtin) {
            return;
        }
        shareToWorkshop('theme', async () => {
            const [text, preview] = await Promise.all([themeToFile(doc), renderThemeSnapshot(doc).catch(() => null)]);
            return {
                kind: 'theme',
                name: doc.name,
                file: {name: themeFileName(doc), text},
                previews: preview ? [preview] : []
            };
        });
    };

    const items = (doc: ThemeDoc, extra: {studio?: () => void; currentId?: string} = {}): ContextMenuItem[] => {
        const list: ContextMenuItem[] = [
            {label: t('使用这套'), disabled: extra.currentId === doc.id, onClick: () => use(doc)},
            {label: t('另存为副本'), onClick: () => copy(doc)}
        ];
        if (!doc.builtin) {
            list.push({label: t('重命名'), onClick: () => rename(doc)});
        }
        list.push({label: t('导出文件'), border: true, onClick: () => { void exportFile(doc); }});
        if (!doc.builtin) {
            list.push({label: t('分享到创意工坊…'), onClick: () => share(doc)});
        }
        if (extra.studio) {
            const open = extra.studio;
            list.push({label: t('在主题工作室里打开'), border: true, onClick: () => { use(doc); open(); }});
        }
        if (!doc.builtin) {
            list.push({label: t('删除'), dangerous: true, border: true, onClick: () => remove(doc)});
        }
        return list;
    };

    const dialogs = (
        <>
            {naming ? (
                <NameDialog
                    title={naming.mode === 'rename' ? t('重命名主题') : t('另存为')}
                    label={t('名字')}
                    initial={naming.mode === 'rename' ? naming.doc.name : t('{name} 副本', {name: naming.doc.name})}
                    okLabel={naming.mode === 'rename' ? t('改名') : t('保存')}
                    onOk={name => {
                        const {mode, doc} = naming;
                        setNaming(null);
                        if (mode === 'rename') {
                            renameTheme(doc.id, name);
                            return;
                        }
                        const id = forkTheme(doc.id, name, true);
                        if (!id) {
                            toast.warn(`最多存 ${MAX_THEMES} 套主题，先删掉几套`);
                            return;
                        }
                        toast.success(t('已另存为「{p}」', {p: findTheme(id)?.name ?? name}));
                        options.onCopied?.(id);
                    }}
                    onCancel={() => setNaming(null)}
                />
            ) : null}
            {removing ? (
                <ConfirmDialog
                    title={t('删除「{name}」？', {name: removing.name})}
                    body={t('删除后无法恢复。如需保留，请先导出。')}
                    okLabel={t('删除')}
                    danger
                    onOk={() => {
                        deleteTheme(removing.id);
                        setRemoving(null);
                        toast.success(t('已删除'));
                    }}
                    onCancel={() => setRemoving(null)}
                />
            ) : null}
        </>
    );

    return {use, copy, rename, exportFile, share, remove, items, dialogs};
};
