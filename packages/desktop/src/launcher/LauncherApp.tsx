import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {open as openDialog} from '@tauri-apps/plugin-dialog';
import BrandLogo, {BrandVersion} from '@/ui/BrandLogo';
import LauncherUpdate from './LauncherUpdate';

interface ProjectItem {
    path: string;
    name: string;
    folder: string;
    pinned: boolean;
    lastOpened: number;
    modifiedAt: number;
    sizeBytes: number;
    exists: boolean;
    isOpen: boolean;
    source: string;
    coverDataUrl: string | null;
}

interface FolderInfo {
    path: string;
    name: string;
    exists: boolean;
}

interface ProjectListResponse {
    projects: ProjectItem[];
    folders: FolderInfo[];
    defaultNewDir: string;
}

interface CliShimStatus {
    installed: boolean;
    command: string;
    binDir: string;
    onPath: boolean;
    nodeAvailable: boolean;
}

type FilterMode = 'all' | 'recent' | 'pinned' | `folder:${string}`;
type SortMode = 'smart' | 'modified' | 'name';

/**
 * 没有标题栏：窗口最上面这一条是看不见的拖动区，只有右上角三个窗口按钮浮在上面。
 * 高度和 launcher.css 的 --drag-h 对着。
 */
const DRAG_H = 46;

const NON_DRAG_SELECTOR = [
    'button', 'input', 'textarea', 'select', 'option', 'a', 'label',
    '[role="button"]', '[role="menuitem"]', '[role="menu"]',
    '.win-chrome'
].join(', ');

const formatSize = (bytes: number): string => {
    if (!bytes) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const formatTime = (ms: number): string => {
    if (!ms) return '未知时间';
    const diff = Date.now() - ms;
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
    const d = new Date(ms);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const shortenPath = (full: string): string => {
    const clean = full.replace(/\\/g, '/');
    const parts = clean.split('/').filter(Boolean);
    if (parts.length <= 3) return full;
    return `${parts[0]}/…/${parts.slice(-2).join('/')}`;
};

/** 按项目名生成稳定的色相，给还没拍过舞台封面的旧 .sb3 画一张占位图。 */
const coverHue = (name: string): number => {
    let h = 2166136261;
    for (let i = 0; i < name.length; i++) {
        h ^= name.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return Math.abs(h) % 360;
};

const coverStyle = (name: string): React.CSSProperties => {
    const hue = coverHue(name);
    return {
        background: `radial-gradient(circle at 28% 24%, hsl(${hue} 72% 48% / 0.28), transparent 60%), linear-gradient(135deg, hsl(${hue} 32% 20%), hsl(${(hue + 38) % 360} 26% 14%))`
    };
};

const smartOrder = (a: ProjectItem, b: ProjectItem): number => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
    if (a.lastOpened !== b.lastOpened) return b.lastOpened - a.lastOpened;
    return b.modifiedAt - a.modifiedAt;
};

const joinPath = (dir: string, file: string): string => {
    const sep = dir.includes('\\') ? '\\' : '/';
    return `${dir.replace(/[/\\]+$/, '')}${sep}${file}`;
};

const Icon = {
    plus: (
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
    ),
    file: (
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M3 6a1.8 1.8 0 0 1 1.8-1.8h3.2l1.8 1.9h5.4A1.8 1.8 0 0 1 17 7.9v6.3a1.8 1.8 0 0 1-1.8 1.8H4.8A1.8 1.8 0 0 1 3 14.2V6Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
    ),
    folderAdd: (
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M17 9.5V7.9a1.8 1.8 0 0 0-1.8-1.8H9.8L8 4.2H4.8A1.8 1.8 0 0 0 3 6v8.2A1.8 1.8 0 0 0 4.8 16h5.7" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M15 12v5M12.5 14.5h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
    ),
    search: (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
            <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
    ),
    refresh: (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.3-3.6M13.5 2.5v2.8h-2.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    ),
    sun: (
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="3.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
    ),
    moon: (
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
    ),
    pin: (
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M8 1.8l1.8 3.7 4 .6-2.9 2.8.7 4L8 11l-3.6 1.9.7-4L2.2 6.1l4-.6L8 1.8Z" />
        </svg>
    ),
    more: (
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" />
        </svg>
    )
};

const SORT_OPTIONS: Array<{value: SortMode; label: string}> = [
    {value: 'smart', label: '默认排序'},
    {value: 'modified', label: '修改时间'},
    {value: 'name', label: '名称'}
];

const SortDropdown: React.FC<{
    value: SortMode;
    onChange: (value: SortMode) => void;
}> = ({value, onChange}) => {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef<HTMLDivElement>(null);
    const current = SORT_OPTIONS.find(o => o.value === value) ?? SORT_OPTIONS[0];

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e: PointerEvent): void => {
            if (!wrapRef.current?.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                setOpen(false);
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [open]);

    return (
        <div className={`sort-wrap${open ? ' is-open' : ''}`} ref={wrapRef}>
            <button
                type="button"
                className="sort"
                aria-label="排序方式"
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={() => setOpen(v => !v)}
            >
                <span>{current.label}</span>
                <svg className="sort-caret" viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
                    <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </button>
            {open ? (
                <div className="sort-menu" role="listbox" aria-label="排序方式">
                    {SORT_OPTIONS.map(opt => {
                        const selected = opt.value === value;
                        return (
                            <button
                                key={opt.value}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                className={`sort-item${selected ? ' is-selected' : ''}`}
                                onClick={() => {
                                    onChange(opt.value);
                                    setOpen(false);
                                }}
                            >
                                <span>{opt.label}</span>
                                {selected ? (
                                    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
                                        <path d="M2.5 6.3L4.9 8.7L9.5 3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                ) : null}
                            </button>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
};

const LauncherApp: React.FC = () => {
    const [data, setData] = useState<ProjectListResponse>({projects: [], folders: [], defaultNewDir: ''});
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState<FilterMode>('all');
    const [sort, setSort] = useState<SortMode>('smart');
    const [query, setQuery] = useState('');
    const [theme, setTheme] = useState<'dark' | 'light'>(() =>
        document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
    );
    const [maximized, setMaximized] = useState(false);
    const [scrolled, setScrolled] = useState(false);
    const [cliShim, setCliShim] = useState<CliShimStatus | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [menuPath, setMenuPath] = useState<string | null>(null);

    const [newModalOpen, setNewModalOpen] = useState(false);
    const [newName, setNewName] = useState('未命名作品');
    const [newDir, setNewDir] = useState('');
    const [newError, setNewError] = useState('');

    const [renameTarget, setRenameTarget] = useState<ProjectItem | null>(null);
    const [renameInput, setRenameInput] = useState('');
    const [renameError, setRenameError] = useState('');

    const searchRef = useRef<HTMLInputElement>(null);
    const appWindow = useMemo(() => getCurrentWindow(), []);

    const showNotice = useCallback((msg: string) => {
        setNotice(msg);
        window.setTimeout(() => {
            setNotice(curr => (curr === msg ? null : curr));
        }, 3000);
    }, []);

    const refresh = useCallback(async () => {
        try {
            const res = await invoke<ProjectListResponse>('projects_list');
            setData(res);
            setNewDir(curr => curr || res.defaultNewDir);
        } catch (err) {
            showNotice(`扫描项目失败：${String(err)}`);
        } finally {
            setLoading(false);
        }
    }, [showNotice]);

    useEffect(() => {
        void refresh();
        void invoke<CliShimStatus>('cli_shim_status').then(setCliShim).catch(() => undefined);
        const unlistenPromise = listen('gandi://projects-changed', () => {
            void refresh();
        });
        return () => {
            void unlistenPromise.then(fn => fn()).catch(() => undefined);
        };
    }, [refresh]);

    // 顶上一条看不见的拖动区：弹窗遮罩之上也能拖、双击最大化。
    useEffect(() => {
        const syncMax = (): void => {
            void appWindow.isMaximized().then(setMaximized).catch(() => undefined);
        };
        syncMax();
        const unresizePromise = appWindow.onResized(syncMax);

        let suppressClickUntil = 0;
        const onMouseDown = (e: MouseEvent): void => {
            if (e.button !== 0 || e.clientY < 0 || e.clientY >= DRAG_H) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest(NON_DRAG_SELECTOR)) return;
            e.preventDefault();
            e.stopPropagation();
            suppressClickUntil = performance.now() + 450;
            if (e.detail === 2) {
                void appWindow.toggleMaximize().then(syncMax).catch(() => undefined);
            } else {
                void appWindow.startDragging().catch(() => undefined);
            }
        };
        const onClickCapture = (e: MouseEvent): void => {
            if (performance.now() <= suppressClickUntil && e.clientY >= 0 && e.clientY < DRAG_H) {
                const target = e.target as HTMLElement | null;
                if (!target?.closest(NON_DRAG_SELECTOR)) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }
        };
        const onKeyDown = (e: KeyboardEvent): void => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                searchRef.current?.focus();
                searchRef.current?.scrollIntoView({block: 'center', behavior: 'smooth'});
            } else if (e.key === 'Escape') {
                setMenuPath(null);
                setNewModalOpen(false);
                setRenameTarget(null);
            }
        };
        const onCloseMenu = (e: MouseEvent): void => {
            const target = e.target as HTMLElement | null;
            if (!target?.closest('.proj-menu, .proj-more')) {
                setMenuPath(null);
            }
        };

        window.addEventListener('mousedown', onMouseDown, true);
        window.addEventListener('click', onClickCapture, true);
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('mousedown', onCloseMenu);
        return () => {
            window.removeEventListener('mousedown', onMouseDown, true);
            window.removeEventListener('click', onClickCapture, true);
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('mousedown', onCloseMenu);
            void unresizePromise.then(fn => fn()).catch(() => undefined);
        };
    }, [appWindow]);

    const toggleTheme = (): void => {
        const next = theme === 'dark' ? 'light' : 'dark';
        setTheme(next);
        document.documentElement.dataset.theme = next;
        try {
            localStorage.setItem('gandi3.theme', next);
        } catch { /* ignore */ }
    };

    const openEditor = async (path: string | null, failMsg: string): Promise<void> => {
        try {
            await invoke('open_editor_window', {path, newTitle: null, targetSavePath: null});
        } catch (err) {
            showNotice(`${failMsg}：${String(err)}`);
        }
    };

    const openProject = (item: ProjectItem): void => {
        if (!item.exists) {
            showNotice('原 .sb3 文件不存在或已被移动');
            return;
        }
        void openEditor(item.path, '打开失败');
    };

    const pickAndOpenLocalFile = async (): Promise<void> => {
        const selected = await openDialog({
            multiple: false,
            directory: false,
            filters: [{name: 'Gandi / Scratch 3 Project', extensions: ['sb3']}]
        });
        if (!selected || typeof selected !== 'string') return;
        await openEditor(selected, '打开失败');
    };

    const addScanFolder = async (): Promise<void> => {
        const selected = await openDialog({
            multiple: false,
            directory: true,
            title: '选择要扫描 .sb3 项目的文件夹'
        });
        if (!selected || typeof selected !== 'string') return;
        try {
            await invoke('projects_add_folder', {path: selected});
            showNotice('已添加文件夹');
        } catch (err) {
            showNotice(`添加文件夹失败：${String(err)}`);
        }
    };

    const removeScanFolder = async (folderPath: string): Promise<void> => {
        try {
            await invoke('projects_remove_folder', {path: folderPath});
            if (filter === `folder:${folderPath}`) setFilter('all');
        } catch (err) {
            showNotice(`移除文件夹失败：${String(err)}`);
        }
    };

    const openNewModal = (): void => {
        setNewName('未命名作品');
        setNewDir(curr => curr || data.defaultNewDir);
        setNewError('');
        setNewModalOpen(true);
    };

    const chooseNewDir = async (): Promise<void> => {
        const selected = await openDialog({
            multiple: false,
            directory: true,
            defaultPath: newDir || data.defaultNewDir || undefined,
            title: '选择新项目保存位置'
        });
        if (selected && typeof selected === 'string') {
            setNewDir(selected);
        }
    };

    const submitCreateProject = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault();
        const trimmed = newName.trim();
        if (!trimmed) {
            setNewError('请输入项目名称');
            return;
        }
        if (/[\\/:*?"<>|]/.test(trimmed)) {
            setNewError('项目名称不能包含 \\ / : * ? " < > |');
            return;
        }
        const dir = (newDir || data.defaultNewDir).trim();
        if (!dir) {
            setNewError('请选择保存目录');
            return;
        }
        const fileName = trimmed.toLowerCase().endsWith('.sb3') ? trimmed : `${trimmed}.sb3`;
        const targetSavePath = joinPath(dir, fileName);
        const existsAlready = data.projects.some(
            p => p.path.toLowerCase() === targetSavePath.toLowerCase() && p.exists
        );
        if (existsAlready) {
            setNewError('该目录下已存在同名 .sb3 文件，请换个名字');
            return;
        }
        try {
            setNewModalOpen(false);
            await invoke('open_editor_window', {
                path: null,
                newTitle: trimmed.replace(/\.sb3$/i, ''),
                targetSavePath
            });
        } catch (err) {
            showNotice(`创建项目失败：${String(err)}`);
        }
    };

    const submitRename = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault();
        if (!renameTarget) return;
        const trimmed = renameInput.trim();
        if (!trimmed) {
            setRenameError('请输入新的项目名称');
            return;
        }
        try {
            await invoke('projects_rename_file', {path: renameTarget.path, newName: trimmed});
            setRenameTarget(null);
            showNotice('重命名成功');
        } catch (err) {
            setRenameError(String(err));
        }
    };

    const counts = useMemo(() => ({
        all: data.projects.length,
        recent: data.projects.filter(p => p.lastOpened > 0).length,
        pinned: data.projects.filter(p => p.pinned).length
    }), [data.projects]);

    const visibleProjects = useMemo(() => {
        const q = query.trim().toLowerCase();
        const list = data.projects.filter(item => {
            if (filter === 'recent' && item.lastOpened <= 0) return false;
            if (filter === 'pinned' && !item.pinned) return false;
            if (filter.startsWith('folder:')) {
                const folderPrefix = filter.slice('folder:'.length).replace(/[/\\]+$/, '').toLowerCase();
                if (!item.path.toLowerCase().startsWith(folderPrefix)) return false;
            }
            if (q) {
                return item.name.toLowerCase().includes(q) || item.path.toLowerCase().includes(q);
            }
            return true;
        });
        return list.sort((a, b) => {
            if (sort === 'name') return a.name.localeCompare(b.name, 'zh-CN');
            if (sort === 'modified') return b.modifiedAt - a.modifiedAt;
            return smartOrder(a, b);
        });
    }, [data.projects, filter, query, sort]);

    const hasAny = data.projects.length > 0;

    return (
        <div className="launcher">
            <div className="launcher-backdrop" aria-hidden="true" />

            {/* 没有标题栏：只有三个窗口按钮浮在右上角，永远在弹窗遮罩之上。 */}
            <div className="win-chrome" role="group" aria-label="窗口控制">
                <button type="button" className="win-btn" title="最小化" aria-label="最小化" onClick={() => { void appWindow.minimize(); }}>
                    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                        <path d="M2 6h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                </button>
                <button
                    type="button"
                    className="win-btn"
                    title={maximized ? '还原' : '最大化'}
                    aria-label={maximized ? '还原' : '最大化'}
                    onClick={() => { void appWindow.toggleMaximize(); }}
                >
                    {maximized ? (
                        <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
                            <rect x="2" y="3.5" width="6.5" height="6.5" rx="0.8" stroke="currentColor" strokeWidth="1.15" />
                            <path d="M3.8 3.5V2.8A.8.8 0 0 1 4.6 2H9.2a.8.8 0 0 1 .8.8v4.6a.8.8 0 0 1-.8.8h-.7" stroke="currentColor" strokeWidth="1.15" />
                        </svg>
                    ) : (
                        <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
                            <rect x="2" y="2" width="8" height="8" rx="0.8" stroke="currentColor" strokeWidth="1.15" />
                        </svg>
                    )}
                </button>
                <button type="button" className="win-btn is-close" title="关闭" aria-label="关闭" onClick={() => { void appWindow.close(); }}>
                    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                        <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                </button>
            </div>

            {/* 内容滚到顶上时淡出，不和浮着的窗口按钮叠在一起。 */}
            <div className={`launcher-fade${scrolled ? ' is-on' : ''}`} aria-hidden="true" />

            <div className="launcher-scroll" onScroll={e => setScrolled(e.currentTarget.scrollTop > 4)}>
                <div className="launcher-page">
                    <header className="hero">
                        <div className="hero-logo"><BrandLogo /><BrandVersion /></div>
                        <h1 className="hero-title">{hasAny ? '欢迎回来' : '开始你的第一个作品'}</h1>
                        <p className="hero-body">
                            {hasAny
                                ? '继续上次的作品，或者开始一个新的创作。'
                                : '新建一个作品，或者打开电脑上已有的 .sb3 文件。'}
                        </p>
                        <ul className="hero-actions">
                            <li>
                                <button type="button" className="is-main" onClick={openNewModal}>
                                    {Icon.plus}
                                    <b>新建作品</b>
                                    <span>选好位置，直接开始</span>
                                </button>
                            </li>
                            <li>
                                <button type="button" onClick={() => { void pickAndOpenLocalFile(); }}>
                                    {Icon.file}
                                    <b>打开文件</b>
                                    <span>本地的 .sb3 作品</span>
                                </button>
                            </li>
                            <li>
                                <button type="button" onClick={() => { void addScanFolder(); }}>
                                    {Icon.folderAdd}
                                    <b>添加文件夹</b>
                                    <span>自动找出里面的作品</span>
                                </button>
                            </li>
                        </ul>
                    </header>

                    <section className="works" aria-label="我的作品">
                        <div className="works-head">
                            <div className="works-filters" role="tablist" aria-label="筛选">
                                {([
                                    ['all', '全部', counts.all],
                                    ['recent', '最近打开', counts.recent],
                                    ['pinned', '已置顶', counts.pinned]
                                ] as const).map(([key, label, n]) => (
                                    <button
                                        key={key}
                                        type="button"
                                        role="tab"
                                        aria-selected={filter === key}
                                        className={`chip${filter === key ? ' is-on' : ''}`}
                                        onClick={() => setFilter(key)}
                                    >
                                        {label}<i>{n}</i>
                                    </button>
                                ))}
                                {data.folders.length ? <span className="chip-sep" aria-hidden="true" /> : null}
                                {data.folders.map(folder => {
                                    const key: FilterMode = `folder:${folder.path}`;
                                    return (
                                        <span key={folder.path} className={`chip is-folder${filter === key ? ' is-on' : ''}`}>
                                            <button type="button" role="tab" aria-selected={filter === key} title={folder.path} onClick={() => setFilter(key)}>
                                                {folder.name}
                                            </button>
                                            <button
                                                type="button"
                                                className="chip-x"
                                                title="移出（不会删除文件夹）"
                                                aria-label={`移出 ${folder.name}`}
                                                onClick={() => { void removeScanFolder(folder.path); }}
                                            >×</button>
                                        </span>
                                    );
                                })}
                            </div>
                            <div className="works-tools">
                                <label className="search">
                                    {Icon.search}
                                    <input
                                        ref={searchRef}
                                        type="search"
                                        value={query}
                                        onChange={e => setQuery(e.target.value)}
                                        placeholder="搜索作品"
                                    />
                                    <kbd>Ctrl K</kbd>
                                </label>
                                <SortDropdown value={sort} onChange={setSort} />
                                <button type="button" className="icon-btn" title="重新扫描" aria-label="重新扫描" onClick={() => { void refresh(); }}>
                                    {Icon.refresh}
                                </button>
                            </div>
                        </div>

                        {loading ? (
                            <p className="works-empty">正在扫描本机的 .sb3 作品…</p>
                        ) : visibleProjects.length === 0 ? (
                            <p className="works-empty">
                                {query
                                    ? '没有匹配的作品，换个关键词试试。'
                                    : hasAny
                                        ? '这里还没有作品。'
                                        : '还没有找到作品。新建一个，或者添加放作品的文件夹。'}
                            </p>
                        ) : (
                            <ul className="proj-grid">
                                {visibleProjects.map(item => {
                                    const menuOpen = menuPath === item.path;
                                    return (
                                        <li
                                            key={item.path}
                                            className={`proj${!item.exists ? ' is-missing' : ''}${menuOpen ? ' is-menu' : ''}`}
                                        >
                                            <button type="button" className="proj-open" title={item.path} onClick={() => openProject(item)}>
                                                <span className="proj-cover" style={item.coverDataUrl ? undefined : coverStyle(item.name)}>
                                                    {item.coverDataUrl
                                                        ? <img src={item.coverDataUrl} alt="" />
                                                        : <i>{item.name.slice(0, 2).toUpperCase()}</i>}
                                                    {item.isOpen ? <em className="tag is-live">编辑中</em> : null}
                                                    {!item.exists ? <em className="tag is-missing">文件缺失</em> : null}
                                                </span>
                                                <span className="proj-text">
                                                    <b>{item.name}</b>
                                                    <small>
                                                        {formatTime(item.modifiedAt || item.lastOpened)}
                                                        <span aria-hidden="true"> · </span>
                                                        {item.exists ? formatSize(item.sizeBytes) : '不可用'}
                                                    </small>
                                                    <small className="proj-path">{shortenPath(item.folder)}</small>
                                                </span>
                                            </button>
                                            <button
                                                type="button"
                                                className={`proj-pin${item.pinned ? ' is-on' : ''}`}
                                                title={item.pinned ? '取消置顶' : '置顶'}
                                                aria-label={item.pinned ? '取消置顶' : '置顶'}
                                                aria-pressed={item.pinned}
                                                onClick={() => { void invoke('projects_toggle_pin', {path: item.path}); }}
                                            >{Icon.pin}</button>
                                            <button
                                                type="button"
                                                className="proj-more"
                                                title="更多操作"
                                                aria-label="更多操作"
                                                aria-expanded={menuOpen}
                                                onClick={() => setMenuPath(menuOpen ? null : item.path)}
                                            >{Icon.more}</button>
                                            {menuOpen ? (
                                                <div className="proj-menu" role="menu">
                                                    <button
                                                        type="button"
                                                        role="menuitem"
                                                        onClick={() => {
                                                            setMenuPath(null);
                                                            void invoke('projects_reveal_in_explorer', {path: item.path});
                                                        }}
                                                    >在文件管理器中显示</button>
                                                    {item.exists ? (
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => {
                                                                setMenuPath(null);
                                                                setRenameTarget(item);
                                                                setRenameInput(item.name);
                                                                setRenameError('');
                                                            }}
                                                        >重命名</button>
                                                    ) : null}
                                                    <button
                                                        type="button"
                                                        role="menuitem"
                                                        className="is-danger"
                                                        onClick={() => {
                                                            setMenuPath(null);
                                                            void invoke('projects_remove_from_list', {path: item.path});
                                                        }}
                                                    >从列表移除</button>
                                                </div>
                                            ) : null}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <footer className="launcher-foot">
                        <button type="button" className="foot-link" onClick={() => { void openEditor(null, '打开编辑器失败'); }}>
                            打开空白编辑器
                        </button>
                        <span className="foot-cli" title={cliShim?.binDir || ''}>
                            <i className={cliShim?.installed ? 'is-ok' : ''} />
                            {cliShim?.installed ? 'gandi CLI 已就绪' : '正在准备 CLI…'}
                        </span>
                        <LauncherUpdate onNotice={showNotice} />
                        <button
                            type="button"
                            className="foot-link is-icon"
                            title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
                            aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
                            onClick={toggleTheme}
                        >{theme === 'dark' ? Icon.sun : Icon.moon}</button>
                    </footer>
                </div>
            </div>

            {notice ? <div className="toast" role="status">{notice}</div> : null}

            {newModalOpen ? (
                <div className="modal-backdrop" onClick={() => setNewModalOpen(false)}>
                    <form className="modal" onClick={e => e.stopPropagation()} onSubmit={e => { void submitCreateProject(e); }}>
                        <h2>新建作品</h2>
                        <label className="field">
                            <span>作品名称</span>
                            <input
                                type="text"
                                autoFocus
                                value={newName}
                                onChange={e => { setNewName(e.target.value); setNewError(''); }}
                                placeholder="例如：太空冒险"
                            />
                        </label>
                        <div className="field">
                            <span>保存位置</span>
                            <div className="dir-picker">
                                <input type="text" value={newDir} onChange={e => { setNewDir(e.target.value); setNewError(''); }} />
                                <button type="button" className="btn" onClick={() => { void chooseNewDir(); }}>浏览…</button>
                            </div>
                        </div>
                        <div className="modal-preview">
                            {`将保存为：${joinPath(newDir || data.defaultNewDir || '.', `${(newName.trim() || '未命名作品').replace(/\.sb3$/i, '')}.sb3`)}`}
                        </div>
                        {newError ? <div className="modal-error" role="alert">{newError}</div> : null}
                        <div className="modal-actions">
                            <button type="button" className="btn is-quiet" onClick={() => setNewModalOpen(false)}>取消</button>
                            <button type="submit" className="btn is-main">创建并打开</button>
                        </div>
                    </form>
                </div>
            ) : null}

            {renameTarget ? (
                <div className="modal-backdrop" onClick={() => setRenameTarget(null)}>
                    <form className="modal" onClick={e => e.stopPropagation()} onSubmit={e => { void submitRename(e); }}>
                        <h2>重命名作品</h2>
                        <label className="field">
                            <span>新名称</span>
                            <input
                                type="text"
                                autoFocus
                                value={renameInput}
                                onChange={e => { setRenameInput(e.target.value); setRenameError(''); }}
                            />
                        </label>
                        {renameError ? <div className="modal-error" role="alert">{renameError}</div> : null}
                        <div className="modal-actions">
                            <button type="button" className="btn is-quiet" onClick={() => setRenameTarget(null)}>取消</button>
                            <button type="submit" className="btn is-main">确认</button>
                        </div>
                    </form>
                </div>
            ) : null}
        </div>
    );
};

export default LauncherApp;
