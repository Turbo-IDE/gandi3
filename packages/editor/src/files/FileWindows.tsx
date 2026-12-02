import React, {Suspense, useEffect, useLayoutEffect, useState} from 'react';
import {useDock} from '@/dock/DockContext';
import {panelsIn, type DockLayout, type PanelId} from '@/dock/model';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import {comboFor, comboOf, registerCommand} from '@/ui/keymap';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {revealInTree} from '@/panels/sprites/reveal';
import {fileIdOfPanel} from './filePanelId';
import {canCompare, compareWithSource, getCompareSource, setCompareSource, useCompareShown} from './compare';
import {onSessionsChanged, getSession} from './fileSession';
import {
    getFileById, getOpenFileId, onOpenFileChanged, onOpenFileRequest, takeOpenFileRequest, useGandiFiles
} from './gandiFiles';
import {
    bindFileDock, dockedTabsOf, fileDock, openFileFloating, openFileInFollower, openPinnedFile, recomputeWhereFile,
    getFollowView, setFollowView, useFollowView
} from './followView';

/**
 * 文件窗口的杂活，挂在 DockProvider 里、不画任何东西（右键菜单除外）：
 *
 *  - 把停靠区递给 followView（打开 / 激活 / 浮出都要它）；
 *  - 文件删了：钉住的标签关掉，跟随窗口回到积木；
 *  - 「我在看哪个文件」报给协作（where.file）；
 *  - Alt+←/→ 在同一组标签里切；
 *  - 文件标签 / 预览标签的右键菜单、中键关闭、预览标签的 ✕ 变回积木；
 *  - 旧的 `dock.open('files')` 调用（还没改过去的地方）接到新入口上。
 */

/** 同一组里的页签：焦点所在的面板那一组，没有焦点就是工作区那一组。 */
const tabsAround = (layout: DockLayout): {panels: PanelId[]; current: PanelId} | null => {
    const focusedPanel = (document.activeElement as HTMLElement | null)
        ?.closest?.('[data-panel-id]')?.getAttribute('data-panel-id') ?? null;
    const find = (panel: PanelId): {panels: PanelId[]; active: PanelId} | null => {
        const docked = dockedTabsOf(layout, panel);
        const float = layout.floating.find(w => w.panels.includes(panel));
        return docked ?? (float ? {panels: float.panels, active: float.active} : null);
    };
    // 哪一组：焦点在哪个面板里就是那一组，没有焦点（点了空白、刚切过标签）就是工作区那一组。
    // 当前页一律取那一组正显示的，不取焦点面板 —— 切过一次之后焦点常落在刚卸掉的编辑器上。
    const candidates = [focusedPanel, 'blocks', ...panelsIn(layout).filter(id => id.startsWith('blocks@'))];
    for (const panel of candidates) {
        const group = panel ? find(panel) : null;
        if (group) {
            return {panels: group.panels, current: group.active};
        }
    }
    return null;
};

// 对比窗口带着 diffEditor，点了「与已选文件比较」才去取。
const FileCompare = React.lazy(() => import('./FileCompare'));

const FileWindows: React.FC = () => {
    const dock = useDock();
    const files = useGandiFiles();
    const view = useFollowView();
    const [menu, setMenu] = useState<ContextMenuState | null>(null);

    // 最新的停靠区：打开 / 激活走它。每次渲染都换成新的（layout 一变 api 就是新对象）。
    useLayoutEffect(() => {
        bindFileDock(dock);
    });
    useEffect(() => () => bindFileDock(null), []);

    // 旧入口：`dock.open('files')` + `requestOpenFile(id)`。面板已经没有了，把它关回去，文件开在跟随窗口里。
    useEffect(() => {
        const offs = [
            onOpenFileRequest(id => {
                takeOpenFileRequest();
                openFileInFollower(id);
            }),
            // 老的「当前打开的文件」门面：有人给它设了值，就是想打开这个文件。
            onOpenFileChanged(() => {
                const id = getOpenFileId();
                if (id) {
                    openFileInFollower(id);
                }
            })
        ];
        return () => offs.forEach(off => off());
    }, []);
    useEffect(() => {
        if (panelsIn(dock.layout).includes('files')) {
            dock.close('files');
        }
    }, [dock.layout]);

    // 文件没了：钉住的标签关掉（定义已经随文件消失，留着只是一个「不存在」的空标签），预览回到积木。
    useEffect(() => {
        for (const id of panelsIn(dock.layout)) {
            const fileId = fileIdOfPanel(id);
            if (fileId && !files.some(f => f.id === fileId)) {
                dock.close(id);
            }
        }
        const now = getFollowView();
        if (now.kind === 'file' && !files.some(f => f.id === now.fileId)) {
            setFollowView({kind: 'blocks'});
        }
    }, [files, dock.layout]);

    // 协作：这个窗口此刻开着哪个文件
    useEffect(() => {
        recomputeWhereFile();
    }, [dock.layout, view]);

    /*
     * 标签的小装饰：悬停显示全路径（标题太长会被截断），还没写回的文件在名字后挂一个圆点。
     * 标签是 dock 画的，这里只往它的 DOM 上加 title 和 data-dirty（React 不管这两个），
     * 不改 dock 的组件；会话的保存状态一变、布局一变就重做一遍。
     */
    useEffect(() => {
        const decorate = (): void => {
            const now = getFollowView();
            document.querySelectorAll<HTMLElement>('.dock-tab[data-panel-id]').forEach(el => {
                const panel = el.dataset.panelId as PanelId;
                const fileId = fileIdOfPanel(panel) ?? (panel === 'blocks' && now.kind === 'file' ? now.fileId : null);
                const file = fileId ? getFileById(fileId) : null;
                if (!fileId || !file) {
                    // 这个标签不（或不再）是文件：去掉之前加的
                    if (el.dataset.fileTab) {
                        delete el.dataset.fileTab;
                        delete el.dataset.dirty;
                        el.removeAttribute('title');
                    }
                    return;
                }
                el.dataset.fileTab = '1';
                el.title = file.path;
                const state = getSession(fileId)?.saveState ?? 'saved';
                if (state === 'saved') {
                    delete el.dataset.dirty;
                } else {
                    el.dataset.dirty = state;
                }
            });
        };
        decorate();
        const frame = requestAnimationFrame(decorate);
        const off = onSessionsChanged(decorate);
        return () => {
            cancelAnimationFrame(frame);
            off();
        };
    }, [dock.layout, view, files]);

    /* Alt+←/→ -------------------------------------------------------------- */

    useEffect(() => {
        const cycle = (step: 1 | -1): void => {
            const around = tabsAround(dock.layout);
            if (!around || around.panels.length < 2) {
                return;
            }
            const at = Math.max(0, around.panels.indexOf(around.current));
            const next = around.panels[(at + step + around.panels.length) % around.panels.length];
            dock.activate(next);
        };
        const offs = [
            registerCommand('dock.prevTab', () => cycle(-1)),
            registerCommand('dock.nextTab', () => cycle(1))
        ];
        /*
         * 全局派发器在打字时让开（Ctrl+← 在输入框里是跳词），Monaco 里也算打字，
         * 可文件编辑器里正是最需要切标签的地方：这里只对 Monaco 补一份。
         * Alt+←/→ 在 Monaco 里没有别的意思；不拦的话浏览器会把它当「后退 / 前进」。
         */
        const onKey = (e: KeyboardEvent): void => {
            if (!(e.target as HTMLElement | null)?.closest?.('.monaco-editor')) {
                return;
            }
            const combo = comboOf(e);
            if (!combo) {
                return;
            }
            const step = combo === comboFor('dock.prevTab') ? -1 : combo === comboFor('dock.nextTab') ? 1 : 0;
            if (step) {
                e.preventDefault();
                e.stopPropagation();
                cycle(step);
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            offs.forEach(off => off());
            window.removeEventListener('keydown', onKey, true);
        };
    }, [dock]);

    /* 标签：右键菜单、中键关闭、预览标签的 ✕ -------------------------------- */

    useEffect(() => {
        const tabOf = (e: Event): {el: HTMLElement; panel: PanelId} | null => {
            const el = (e.target as HTMLElement | null)?.closest?.('.dock-tab') as HTMLElement | null;
            const panel = el?.dataset.panelId;
            return el && panel ? {el, panel} : null;
        };
        /** 这个标签是文件吗：钉住的标签，或者正在预览文件的跟随窗口。返回文件 id 和是不是预览。 */
        const fileOfTab = (panel: PanelId): {fileId: string; preview: boolean} | null => {
            const pinned = fileIdOfPanel(panel);
            if (pinned) {
                return {fileId: pinned, preview: false};
            }
            const now = getFollowView();
            return panel === 'blocks' && now.kind === 'file' ? {fileId: now.fileId, preview: true} : null;
        };
        const onContext = (e: MouseEvent): void => {
            const tab = tabOf(e);
            const info = tab ? fileOfTab(tab.panel) : null;
            if (!tab || !info || !getFileById(info.fileId)) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            const layout = dock.layout;
            const docked = dockedTabsOf(layout, tab.panel);
            const file = getFileById(info.fileId)!;
            // 这一组（停靠的或浮窗里的）所有标签，「关闭其他 / 右侧」只动里面的文件标签，工作区和别的面板不碰。
            const siblings = docked?.panels
                ?? layout.floating.find(w => w.panels.includes(tab.panel))?.panels ?? [tab.panel];
            const at = siblings.indexOf(tab.panel);
            const fileTabs = (list: PanelId[]): PanelId[] => list.filter(id => fileIdOfPanel(id) !== null);
            const others = fileTabs(siblings.filter(id => id !== tab.panel));
            const right = fileTabs(siblings.slice(at + 1));
            const source = getCompareSource();
            const items: ContextMenuState['items'] = [];
            if (info.preview) {
                items.push({label: t('固定'), onClick: () => openPinnedFile(info.fileId)});
            }
            items.push({
                label: t('关闭'),
                onClick: () => (info.preview ? setFollowView({kind: 'blocks'}) : dock.close(tab.panel))
            });
            if (!info.preview) {
                items.push(
                    {label: t('关闭其他'), disabled: others.length === 0, onClick: () => others.forEach(id => dock.close(id))},
                    {label: t('关闭右侧'), disabled: right.length === 0, onClick: () => right.forEach(id => dock.close(id))}
                );
            }
            items.push({
                label: t('在浮窗中打开'),
                border: true,
                onClick: () => openFileFloating(info.fileId),
                // 已经是浮窗里的标签就没有这一项可做
                disabled: !info.preview && !docked
            });
            if (!info.preview) {
                items.push({
                    label: t('拆分到右侧'),
                    onClick: () => docked && dock.drop(tab.panel, docked.groupId, 'right'),
                    disabled: !docked || docked.panels.length < 2
                });
            }
            items.push(
                {
                    label: t('复制路径'),
                    border: true,
                    onClick: () => {
                        navigator.clipboard?.writeText(file.path)
                            .then(() => toast.info(t('已复制 {path}', {path: file.path})))
                            .catch(() => toast.warn(t('复制失败')));
                    }
                },
                {
                    label: t('在角色栏中显示'),
                    onClick: () => revealInTree({kind: 'file', ownerId: file.owner, folder: file.folder, fileId: file.id})
                },
                {
                    label: t('选择以比较'),
                    border: true,
                    disabled: !canCompare(file.id),
                    onClick: () => setCompareSource(file.id)
                },
                {
                    label: t('与已选文件比较'),
                    disabled: !source || source === file.id || !canCompare(file.id),
                    onClick: () => compareWithSource(file.id)
                }
            );
            setMenu({x: e.clientX, y: e.clientY, items});
        };
        const onMouseDown = (e: MouseEvent): void => {
            // 中键按下浏览器会进入自动滚动，吃掉后面的 auxclick
            if (e.button === 1 && tabOf(e) && fileOfTab(tabOf(e)!.panel)) {
                e.preventDefault();
            }
        };
        const onAux = (e: MouseEvent): void => {
            const tab = e.button === 1 ? tabOf(e) : null;
            const info = tab ? fileOfTab(tab.panel) : null;
            if (!tab || !info) {
                return;
            }
            e.preventDefault();
            if (info.preview) {
                setFollowView({kind: 'blocks'});
            } else {
                dock.close(tab.panel);
            }
        };
        /*
         * 预览标签上的 ✕：关的是「预览」，不是整个工作区 —— 变回积木，工作区还在。
         * 捕获阶段拦在 dock 自己的关闭按钮之前。
         */
        const onClose = (e: MouseEvent): void => {
            const btn = (e.target as HTMLElement | null)?.closest?.('.dock-tab-btn.is-close');
            const tab = btn ? tabOf(e) : null;
            if (tab && tab.panel === 'blocks' && getFollowView().kind === 'file') {
                e.preventDefault();
                e.stopPropagation();
                setFollowView({kind: 'blocks'});
            }
        };
        document.addEventListener('contextmenu', onContext, true);
        document.addEventListener('mousedown', onMouseDown, true);
        document.addEventListener('auxclick', onAux, true);
        document.addEventListener('click', onClose, true);
        return () => {
            document.removeEventListener('contextmenu', onContext, true);
            document.removeEventListener('mousedown', onMouseDown, true);
            document.removeEventListener('auxclick', onAux, true);
            document.removeEventListener('click', onClose, true);
        };
    }, [dock]);

    // 探针用：开发服务器上直接调这两个入口（生产不暴露）。
    useEffect(() => {
        if (!import.meta.env.DEV) {
            return undefined;
        }
        const w = window as unknown as {__files?: unknown};
        w.__files = {openFileInFollower, openPinnedFile, openFileFloating, getFollowView, setFollowView, dock: fileDock};
        return () => {
            delete w.__files;
        };
    }, [dock]);

    const comparing = useCompareShown();
    return (
        <>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            {comparing ? (
                <Suspense fallback={null}>
                    <FileCompare left={comparing.left} right={comparing.right} />
                </Suspense>
            ) : null}
        </>
    );
};

export default FileWindows;
