/**
 * Gandi 3 桌面端宿主启动入口。
 *
 * 在编辑器首帧渲染之前运行（由 packages/desktop/vite.config.ts 替换 @/client/hostBootstrap），
 * 挂载 window.GandiEditorHost（GandiClientBridge），接管：
 *  1. 无边框窗口拖动与最小化 / 最大化 / 关闭控制；
 *  2. 本地 .sb3 文件打开、覆盖保存（Ctrl+S）、另存为、文件关联启动与单实例二次打开；
 *  3. 关闭窗口前的未保存改动拦截；
 *  4. 外部链接转系统默认浏览器打开；
 *  5. 内置本机 CLI 桥接与 `gandi up` 自动检测弹窗。
 */
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {open as openDialog, save as saveDialog} from '@tauri-apps/plugin-dialog';
import {openUrl} from '@tauri-apps/plugin-opener';
import type {
    GandiClientBridge,
    HostDesktopCliConnection,
    HostDesktopCliShimStatus,
    HostProjectLoadState,
    LeaveGuardDocument
} from '@/client/mode';
import {askChoice} from '@/ui/askChoice';
import {installWindowChrome, isWindowMaximized, onWindowMaximizedChanged, setWindowChromeLabels} from './windowChrome';
import {onLocaleChanged, t} from '@/i18n';

/*
 * 站点服务地址（官方扩展服务、社区扩展集市、素材站）不在桌面端源码里硬编码：
 * 由构建时环境变量 VITE_GANDI_*（见 packages/editor/.env.example，可写在本地 .env.local 中）提供，
 * 编辑器通过 packages/editor/src/config/site.ts 统一读取；未配置时留空。
 */

interface DesktopReadResult {
    path: string;
    name: string;
    bytes: number[];
}

interface WindowLaunchSpec {
    path?: string | null;
    newTitle?: string | null;
    targetSavePath?: string | null;
}

interface DesktopCliStatusResult {
    authorized: boolean;
    capabilities: Array<'project' | 'extensions' | 'network'>;
}

const isTauriRuntime = (): boolean =>
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const fileNameOf = (filePath: string): string => {
    const parts = filePath.split(/[/\\]/);
    return parts[parts.length - 1] || 'project.sb3';
};

const sanitizeFileName = (title: string): string => {
    const clean = title.replace(/[\\/:*?"<>|]/g, '_').trim();
    return clean ? (clean.toLowerCase().endsWith('.sb3') ? clean : `${clean}.sb3`) : 'project.sb3';
};

const detectPlatform = (): 'windows' | 'macos' | 'linux' => {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('mac')) return 'macos';
    if (ua.includes('linux')) return 'linux';
    return 'windows';
};

export const installHost = async (): Promise<void> => {
    if (!isTauriRuntime()) return;

    const appWindow = getCurrentWindow();
    let currentFilePath: string | null = null;
    let currentLeaveDoc: LeaveGuardDocument | null = null;
    let revisionCounter = 0;
    let projectReceiver: ((file: File) => Promise<void> | void) | null = null;
    const loadStateListeners = new Set<(state: HostProjectLoadState) => void>();
    const upRequestListeners = new Set<(req: {requestId: string; since?: number}) => void>();
    const pendingUpRequests: Array<{requestId: string; since?: number}> = [];
    let pendingLaunchPath: string | null = null;
    let pendingNewSavePath: string | null = null;
    let initialTitle: string | undefined;

    const syncBoundProject = (path: string | null, title?: string | null, coverDataUrl?: string | null): void => {
        void invoke('set_window_bound_project', {
            path,
            title: title ?? null,
            coverDataUrl: coverDataUrl ?? null
        }).catch(() => undefined);
    };

    const emitLoadState = (state: HostProjectLoadState): void => {
        for (const fn of [...loadStateListeners]) fn(state);
    };

    const loadLocalPath = async (filePath: string, confirmIfDirty: boolean): Promise<void> => {
        if (confirmIfDirty && currentLeaveDoc?.isDirty()) {
            const choice = await askChoice(
                t('打开新作品'),
                t('当前作品有尚未保存的更改，打开新文件将丢失这些更改。是否先保存？'),
                [
                    {key: 'save', label: t('保存并打开'), primary: true},
                    {key: 'discard', label: t('不保存直接打开')},
                    {key: 'cancel', label: t('取消')}
                ],
                'cancel'
            );
            if (choice === 'cancel') return;
            if (choice === 'save') {
                await currentLeaveDoc.save();
            }
        }
        emitLoadState({state: 'preparing', title: fileNameOf(filePath).replace(/\.sb3$/i, '')});
        try {
            const result = await invoke<DesktopReadResult>('read_project_file', {path: filePath});
            const bytes = new Uint8Array(result.bytes);
            const file = new File([bytes], result.name, {type: 'application/x.scratch.sb3'});
            currentFilePath = result.path;
            syncBoundProject(result.path, result.name.replace(/\.sb3$/i, ''), null);
            if (projectReceiver) {
                await projectReceiver(file);
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            emitLoadState({state: 'failed', message: msg});
            throw error;
        }
    };

    // 读取当前编辑器窗口的启动参数（从项目管理器打开已有 .sb3、新建项目，或空白编辑器）
    try {
        const spec = await invoke<WindowLaunchSpec>('get_window_launch_spec');
        if (spec?.path) {
            pendingLaunchPath = spec.path;
        } else if (spec?.targetSavePath) {
            currentFilePath = spec.targetSavePath;
            pendingNewSavePath = spec.targetSavePath;
            if (spec.newTitle?.trim()) {
                initialTitle = spec.newTitle.trim();
            }
        }
    } catch {
        pendingLaunchPath = null;
    }

    // 监听单实例二次打开 .sb3（例如已运行桌面版时双击另一个 .sb3 文件）
    void listen<string>('gandi://open-file', event => {
        const filePath = event.payload;
        if (typeof filePath !== 'string' || !filePath) return;
        void appWindow.unminimize().catch(() => undefined);
        void appWindow.setFocus().catch(() => undefined);
        void loadLocalPath(filePath, true).catch(() => undefined);
    });

    // 监听 Rust 后台检测到的 `gandi up` 请求
    void listen<{requestId: string; since?: number}>('gandi://cli-up-request', event => {
        const req = event.payload;
        if (!req || typeof req.requestId !== 'string') return;
        if (upRequestListeners.size === 0) {
            pendingUpRequests.push(req);
            return;
        }
        for (const fn of [...upRequestListeners]) fn(req);
    });

    // 拦截页面内 <a target="_blank" href="http(s)://..."> 外链，转交系统默认浏览器打开
    document.addEventListener('click', event => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
        if (!anchor) return;
        const href = anchor.getAttribute('href') || '';
        if (!/^https?:\/\//i.test(href)) return;
        if (anchor.target === '_blank' || anchor.rel.includes('noopener')) {
            event.preventDefault();
            void openUrl(href).catch(() => undefined);
        }
    }, true);

    const windowControls = {
        startDragging() {
            void appWindow.startDragging().catch(() => undefined);
        },
        toggleMaximize() {
            void appWindow.toggleMaximize().catch(() => undefined);
        },
        minimize() {
            void appWindow.minimize().catch(() => undefined);
        },
        close() {
            void appWindow.close().catch(() => undefined);
        },
        isMaximized() {
            return appWindow.isMaximized().catch(() => isWindowMaximized());
        },
        onMaximizedChanged: onWindowMaximizedChanged,
        platform: detectPlatform()
    };

    // 按钮和拖动区本来已由 index.html 里的独立脚本先挂上（见 windowChrome.ts）；这里兜底，
    // 再把提示文字换成当前语言。
    installWindowChrome();
    const syncChromeLabels = (): void => setWindowChromeLabels({
        group: t('窗口控制'),
        minimize: t('最小化'),
        maximize: t('最大化'),
        restore: t('还原'),
        close: t('关闭')
    });
    syncChromeLabels();
    onLocaleChanged(syncChromeLabels);

    const host: GandiClientBridge = {
        // 舞台画中画在 WebView2 里不好用，先藏起来，后面换成桌面版自己的浮动舞台窗口。
        disabledFeatures: ['stagePictureInPicture'],
        expectsProject: Boolean(pendingLaunchPath),
        ...(initialTitle ? {initialTitle} : {}),

        goHome() {
            void invoke('open_launcher_window').catch(() => undefined);
        },

        provideSnapshot(take) {
            // 新建项目首次初始化完成后，自动把空白工程与首帧封面落盘到目标 .sb3，让项目管理器立即可见
            if (pendingNewSavePath) {
                const target = pendingNewSavePath;
                pendingNewSavePath = null;
                window.setTimeout(() => {
                    void take().then(async snap => {
                        await invoke('write_file_atomic', {
                            path: target,
                            bytes: Array.from(new Uint8Array(snap.bytes))
                        });
                        syncBoundProject(target, snap.title, snap.cover);
                    }).catch(() => undefined);
                }, 400);
            }
            return () => undefined;
        },

        onProjectLoadState(handler) {
            loadStateListeners.add(handler);
            return () => { loadStateListeners.delete(handler); };
        },

        onProjectReceived(handler) {
            projectReceiver = handler;
            if (pendingLaunchPath) {
                const pathToOpen = pendingLaunchPath;
                pendingLaunchPath = null;
                void loadLocalPath(pathToOpen, false).catch(() => undefined);
            }
            return () => {
                if (projectReceiver === handler) projectReceiver = null;
            };
        },

        onDocumentReset() {
            currentFilePath = null;
            syncBoundProject(null);
        },

        async openDocument() {
            const selected = await openDialog({
                multiple: false,
                directory: false,
                filters: [{name: 'Gandi / Scratch 3 Project', extensions: ['sb3']}]
            });
            if (!selected || typeof selected !== 'string') return;
            await loadLocalPath(selected, true);
        },

        async saveDocument({title, bytes, cover}) {
            let targetPath = currentFilePath;
            if (!targetPath) {
                const chosen = await saveDialog({
                    defaultPath: sanitizeFileName(title),
                    filters: [{name: 'Gandi / Scratch 3 Project', extensions: ['sb3']}]
                });
                if (!chosen) {
                    throw Object.assign(new Error(t('已取消保存')), {handled: true});
                }
                targetPath = chosen;
            }
            await invoke('write_file_atomic', {
                path: targetPath,
                bytes: Array.from(new Uint8Array(bytes))
            });
            currentFilePath = targetPath;
            syncBoundProject(targetPath, title, cover ?? null);
            revisionCounter += 1;
            return {revision: String(revisionCounter)};
        },

        async saveFile({name, bytes}) {
            const extMatch = /\.([A-Za-z0-9]+)$/.exec(name);
            const ext = extMatch ? extMatch[1].toLowerCase() : null;
            const chosen = await saveDialog({
                defaultPath: name,
                ...(ext ? {filters: [{name: `${ext.toUpperCase()} File`, extensions: [ext]}]} : {})
            });
            if (!chosen) return false;
            await invoke('write_file_atomic', {
                path: chosen,
                bytes: Array.from(new Uint8Array(bytes))
            });
            return true;
        },

        onTitleChanged(title) {
            const clean = (title || 'Gandi 3').trim();
            void appWindow.setTitle(`${clean} — Gandi 3`).catch(() => undefined);
        },

        installLeaveGuard(doc) {
            currentLeaveDoc = doc;
            let closing = false;
            const unlistenPromise = appWindow.onCloseRequested(async event => {
                if (closing) return;
                if (!doc.isDirty()) return;
                event.preventDefault();
                closing = true;
                try {
                    const choice = await askChoice(
                        t('关闭前保存更改？'),
                        t('当前作品有尚未保存的更改，直接关闭将会丢失这些修改。'),
                        [
                            {key: 'save', label: t('保存并退出'), primary: true},
                            {key: 'discard', label: t('不保存退出')},
                            {key: 'cancel', label: t('取消')}
                        ],
                        'cancel'
                    );
                    if (choice === 'cancel') {
                        closing = false;
                        return;
                    }
                    if (choice === 'save') {
                        try {
                            await doc.save();
                        } catch {
                            // 保存取消或失败时留在窗口里，不强关
                            closing = false;
                            return;
                        }
                    }
                    await appWindow.destroy();
                } catch {
                    closing = false;
                }
            });
            return () => {
                if (currentLeaveDoc === doc) currentLeaveDoc = null;
                void unlistenPromise.then(unlisten => unlisten()).catch(() => undefined);
            };
        },

        openExternal(url) {
            return openUrl(url);
        },

        windowControls,

        desktopCli: {
            bundled: true,
            async connect({editorId, title, previous, prompt}) {
                try {
                    return await invoke<HostDesktopCliConnection>('cli_connect_desktop', {
                        editorId,
                        title,
                        previous: previous ?? null,
                        editorOrigin: window.location.origin,
                        explicitApprove: Boolean(prompt)
                    });
                } catch (err) {
                    const message = typeof err === 'string' ? err : (err instanceof Error ? err.message : String(err));
                    const code = message.includes('E_DEVICE_AUTH_REQUIRED') ? 'E_DEVICE_AUTH_REQUIRED' : 'E_NO_DEVICE_HUB';
                    throw Object.assign(new Error(message), {code});
                }
            },
            status() {
                return invoke<DesktopCliStatusResult>('cli_get_status');
            },
            async revoke() {
                await invoke('cli_revoke_desktop');
            },
            onUpRequest(handler) {
                upRequestListeners.add(handler);
                while (pendingUpRequests.length > 0) {
                    const next = pendingUpRequests.shift()!;
                    handler(next);
                }
                return () => { upRequestListeners.delete(handler); };
            },
            dismissUpRequest(requestId) {
                void invoke('cli_dismiss_up', {requestId}).catch(() => undefined);
            },
            shimStatus() {
                return invoke<HostDesktopCliShimStatus>('cli_shim_status');
            },
            ensureShim() {
                return invoke<HostDesktopCliShimStatus>('cli_ensure_shim', {force: true});
            }
        }
    };

    (window as Window & {GandiEditorHost?: GandiClientBridge}).GandiEditorHost = host;
};
