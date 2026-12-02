import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {BackpackEntry, BackpackKind, HostCloudBackpack} from '@/client/mode';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';
import {t, tm} from '@/i18n';
import {read, TREE_MIME, treeType} from '@/panels/sprites/treeDnd';
import type {TreePayload} from '@/panels/sprites/treeTypes';
import {hasAssetType, readAssetDrop} from '@/library/dnd';
import {hasBackpackType, prefetchBackpack, readBackpackDrop, startBackpackDrag} from './dnd';
import {costumeUpload, scriptUpload, soundUpload, spriteUpload} from './payloads';
import {
    addToBackpack, announceBackpackChanged, onBackpackChanged, setOpenBackpackFolder, takeOutOfBackpack
} from './service';
import {installBackpackBlockDrop, onBackpackBlockHover} from './blockDrop';
import {installBackpackDrops} from './drops';
import './backpack.css';

/**
 * 云背包面板（宿主给了 cloudBackpack 时）。东西存在宿主那边、跟着账号走；
 * 拖放、右键「放进云背包」见同目录的 dnd / blockDrop / service。
 */

type Kind = BackpackKind;
const KINDS: Array<{kind: Kind | null; label: string}> = [
    {kind: null, label: tm('全部')},
    {kind: 'sprite', label: tm('角色')},
    {kind: 'costume', label: tm('造型')},
    {kind: 'sound', label: tm('声音')},
    {kind: 'script', label: tm('脚本')}
];
const KIND_LABEL: Record<Kind | 'folder', string> = {
    sprite: tm('角色'), costume: tm('造型'), sound: tm('声音'), script: tm('脚本'), folder: tm('文件夹')
};
const PER_PAGE = 60;
const UNDO_MS = 5000;
const VIEW_KEY = 'gandi3.backpack.view';
// 和 Gandi 2 云盘的文件夹名输入框一样长
const NAME_MAX = 100;

const sizeText = (bytes: number | null): string => {
    if (bytes === null) {
        return '';
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    return bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
};

const dateText = (ms: number | null): string => {
    if (!ms) {
        return '';
    }
    const days = Math.floor((Date.now() - ms) / 86400000);
    if (days < 1) {
        return t('今天');
    }
    if (days < 2) {
        return t('昨天');
    }
    if (days < 7) {
        return t('{n} 天前', {n: days});
    }
    return new Date(ms).toLocaleDateString();
};

const readView = (): 'grid' | 'list' => {
    try {
        return window.localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
    } catch {
        return 'grid';
    }
};

/** 宿主给的管理页地址；不是 http(s) 的不认，免得变成 javascript: 链接。 */
const safeUrl = (url: string | undefined): string | null => {
    try {
        const parsed = new URL(url ?? '');
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
    } catch {
        return null;
    }
};

const FolderIcon: React.FC = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
);

/** 编辑器里拖过来的是什么（dragover 期间只看得到类型）；不是能放进背包的就是 null。 */
const editorDragKind = (e: React.DragEvent): Kind | 'move' | null => {
    if (hasBackpackType(e)) {
        return 'move';
    }
    const types = Array.from(e.dataTransfer.types);
    if (types.includes(treeType('sprite'))) {
        return 'sprite';
    }
    if (hasAssetType(e, 'costume')) {
        return 'costume';
    }
    if (hasAssetType(e, 'sound')) {
        return 'sound';
    }
    return null;
};

interface Props {
    host: HostCloudBackpack;
}

const CloudBackpack: React.FC<Props> = ({host}) => {
    const [account, setAccount] = useState<{name: string} | null | undefined>(undefined);
    const [stack, setStack] = useState<Array<{id: string; name: string}>>([]);
    const folder = stack.length ? stack[stack.length - 1].id : null;
    const [kind, setKind] = useState<Kind | null>(null);
    const [query, setQuery] = useState('');
    const [search, setSearch] = useState('');
    const [view, setView] = useState<'grid' | 'list'>(readView);
    const [entries, setEntries] = useState<BackpackEntry[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState('');
    const [quota, setQuota] = useState<{used: number; total: number} | null>(null);
    const [counts, setCounts] = useState<Partial<Record<Kind, number>>>({});
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const anchor = useRef<string | null>(null);
    // 右键时读最新的选择：同一下里先点选再右键，闭包里的还是点之前的
    const selectedRef = useRef(selected);
    selectedRef.current = selected;
    const [renaming, setRenaming] = useState<string | null>(null);
    // 正在起名的新文件夹（还没建）
    const [drafting, setDrafting] = useState(false);
    const [hidden, setHidden] = useState<Set<string>>(() => new Set());
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [dropKind, setDropKind] = useState<Kind | 'move' | null>(null);
    const [dropFolder, setDropFolder] = useState<string | null>(null);
    const [blockOver, setBlockOver] = useState(false);
    const [folders, setFolders] = useState<BackpackEntry[]>([]);
    const generation = useRef(0);
    const rootRef = useRef<HTMLDivElement>(null);

    // ---- 账号 -------------------------------------------------------
    const checkAccount = useCallback(() => {
        host.account().then(setAccount, () => setAccount(null));
    }, [host]);
    useEffect(() => {
        checkAccount();
        return host.onAccountChanged?.(checkAccount);
    }, [host, checkAccount]);

    // ---- 拉列表 -----------------------------------------------------
    const scoped = Boolean(kind || search);
    const load = useCallback(async (nextPage: number) => {
        const mine = ++generation.current;
        setLoading(true);
        setFailed('');
        try {
            const got = await host.list({
                folder, kind: kind ?? undefined, name: search || undefined, page: nextPage, perPage: PER_PAGE
            });
            if (mine !== generation.current) {
                return;
            }
            setEntries(prev => (nextPage === 1 ? got.entries : [...prev, ...got.entries]));
            setTotal(got.total);
            setPage(nextPage);
        } catch (err) {
            if (mine === generation.current) {
                setFailed((err as Error)?.message || String(err));
            }
        } finally {
            if (mine === generation.current) {
                setLoading(false);
            }
        }
    }, [host, folder, kind, search]);

    const refreshAside = useCallback(() => {
        host.quota().then(setQuota, () => setQuota(null));
        host.folders(null).then(setFolders, () => setFolders([]));
        // 每类有几件：一类问一次、只要总数
        for (const k of ['sprite', 'costume', 'sound', 'script'] as Kind[]) {
            host.list({folder: null, kind: k, page: 1, perPage: 1})
                .then(got => setCounts(prev => ({...prev, [k]: got.total})), () => undefined);
        }
    }, [host]);

    const refresh = useCallback(() => {
        load(1);
        refreshAside();
    }, [load, refreshAside]);

    useEffect(() => {
        if (account) {
            setSelected(new Set());
            load(1);
        }
    }, [account, load]);
    useEffect(() => {
        if (account) {
            refreshAside();
        }
    }, [account, refreshAside]);
    useEffect(() => onBackpackChanged(refresh), [refresh]);

    // 搜索停手 300ms 再问
    useEffect(() => {
        const timer = window.setTimeout(() => setSearch(query.trim()), 300);
        return () => window.clearTimeout(timer);
    }, [query]);

    // 换了文件夹或在筛选，没起完名的新文件夹作废
    useEffect(() => setDrafting(false), [folder, scoped]);

    useEffect(() => {
        setOpenBackpackFolder(scoped ? null : folder);
        return () => setOpenBackpackFolder(null);
    }, [folder, scoped]);

    useEffect(() => {
        try {
            window.localStorage.setItem(VIEW_KEY, view);
        } catch {
            // 存不了就是每次从网格开始
        }
    }, [view]);

    // ---- 从背包拖出去（落点见 drops.ts）--------------------------------
    useEffect(() => installBackpackDrops(), []);

    // ---- 积木拖进来 -------------------------------------------------
    useEffect(() => {
        if (!account) {
            return undefined;
        }
        const off = installBackpackBlockDrop((blocks, label) => {
            addToBackpack(() => scriptUpload(blocks, label || t('脚本')).then(item => [item]));
        });
        const offHover = onBackpackBlockHover(setBlockOver);
        return () => {
            off();
            offHover();
        };
    }, [account]);

    const shown = useMemo(() => entries.filter(e => !hidden.has(e.id)), [entries, hidden]);
    const items = useMemo(() => shown.filter(e => e.kind !== 'folder') as Array<BackpackEntry & {kind: Kind}>, [shown]);

    // ---- 操作 -------------------------------------------------------
    const use = useCallback((entry: BackpackEntry) => {
        takeOutOfBackpack(entry);
    }, []);

    // 还在撤销期里的删除：几秒内连删几次并成一份，一条提示、一次撤销
    const pendingDelete = useRef<{ids: string[]; timer: number; notice: number} | null>(null);
    const flushDelete = useCallback(() => {
        const pending = pendingDelete.current;
        if (!pending) {
            return;
        }
        pendingDelete.current = null;
        window.clearTimeout(pending.timer);
        // 真删了，提示上的「撤销」不能再留着
        toast.dismiss(pending.notice);
        host.remove(pending.ids).then(() => {
            announceBackpackChanged();
        }, err => {
            toast.error(t('删除失败：{reason}', {reason: (err as Error)?.message || String(err)}));
            setHidden(prev => {
                const next = new Set(prev);
                pending.ids.forEach(i => next.delete(i));
                return next;
            });
        });
    }, [host]);
    useEffect(() => flushDelete, [flushDelete]);

    // 删掉先藏起来，几秒后才真的删：提示条上能撤销
    const remove = useCallback((ids: string[]) => {
        if (!ids.length) {
            return;
        }
        const earlier = pendingDelete.current;
        if (earlier) {
            window.clearTimeout(earlier.timer);
            toast.dismiss(earlier.notice);
        }
        const all = [...new Set([...(earlier?.ids ?? []), ...ids])];
        setHidden(prev => new Set([...prev, ...ids]));
        setSelected(new Set());
        const timer = window.setTimeout(flushDelete, UNDO_MS);
        const notice = toast.info(all.length === 1 ? t('已删除 1 项') : t('已删除 {n} 项', {n: all.length}), {
            life: UNDO_MS,
            action: {
                label: t('撤销'),
                run: () => {
                    if (pendingDelete.current?.timer !== timer) {
                        return;
                    }
                    window.clearTimeout(timer);
                    pendingDelete.current = null;
                    setHidden(prev => {
                        const next = new Set(prev);
                        all.forEach(i => next.delete(i));
                        return next;
                    });
                }
            }
        });
        pendingDelete.current = {ids: all, timer, notice};
    }, [flushDelete]);

    const move = useCallback(async (ids: string[], to: string | null) => {
        const moving = ids.filter(id => id !== to);
        if (!moving.length) {
            return;
        }
        try {
            await host.move(moving, to);
            setSelected(new Set());
            announceBackpackChanged();
        } catch (err) {
            toast.error(t('移动失败：{reason}', {reason: (err as Error)?.message || String(err)}));
        }
    }, [host]);

    const rename = useCallback(async (entry: BackpackEntry, name: string) => {
        setRenaming(null);
        const next = name.trim();
        if (!next || next === entry.name) {
            return;
        }
        setEntries(prev => prev.map(e => (e.id === entry.id ? {...e, name: next} : e)));
        try {
            await host.rename(entry.id, next);
        } catch (err) {
            setEntries(prev => prev.map(e => (e.id === entry.id ? {...e, name: entry.name} : e)));
            toast.error(t('重命名失败：{reason}', {reason: (err as Error)?.message || String(err)}));
        }
    }, [host]);

    const createFolder = useCallback(async (name: string) => {
        setDrafting(false);
        const next = name.trim();
        if (!next || !host.createFolder) {
            return;
        }
        try {
            await host.createFolder(next, folder);
            announceBackpackChanged();
        } catch (err) {
            toast.error(t('无法创建文件夹：{reason}', {reason: (err as Error)?.message || String(err)}));
        }
    }, [host, folder]);

    const open = useCallback((entry: BackpackEntry) => {
        if (entry.kind === 'folder') {
            setKind(null);
            setQuery('');
            setSearch('');
            setStack(prev => [...prev, {id: entry.id, name: entry.name}]);
        }
    }, []);

    // ---- 选择 -------------------------------------------------------
    const select = useCallback((entry: BackpackEntry, e: React.MouseEvent) => {
        setSelected(prev => {
            if (e.shiftKey && anchor.current) {
                const ids = shown.map(x => x.id);
                const a = ids.indexOf(anchor.current);
                const b = ids.indexOf(entry.id);
                if (a >= 0 && b >= 0) {
                    return new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
                }
            }
            anchor.current = entry.id;
            if (e.ctrlKey || e.metaKey) {
                const next = new Set(prev);
                if (next.has(entry.id)) {
                    next.delete(entry.id);
                } else {
                    next.add(entry.id);
                }
                return next;
            }
            return new Set([entry.id]);
        });
    }, [shown]);

    const picked = useCallback((entry?: BackpackEntry): BackpackEntry[] => {
        const sel = selectedRef.current;
        if (entry && !sel.has(entry.id)) {
            return [entry];
        }
        return shown.filter(e => sel.has(e.id));
    }, [shown]);

    // ---- 菜单 -------------------------------------------------------
    const moveItems = useCallback((ids: string[]): ContextMenuItem[] => {
        const targets: ContextMenuItem[] = folders
            .filter(f => !ids.includes(f.id) && f.id !== folder)
            .map(f => ({label: f.name, onClick: () => move(ids, f.id)}));
        if (folder) {
            targets.unshift({label: t('云背包（最外层）'), onClick: () => move(ids, null)});
        }
        return targets.length ? targets : [{label: t('无其他文件夹'), disabled: true}];
    }, [folders, folder, move]);

    const menuFor = useCallback((entry: BackpackEntry): ContextMenuItem[] => {
        const many = picked(entry);
        const ids = many.map(e => e.id);
        const things = many.filter(e => e.kind !== 'folder');
        const out: ContextMenuItem[] = [];
        if (entry.kind === 'folder' && many.length === 1) {
            out.push({label: t('打开'), onClick: () => open(entry)});
        } else if (things.length) {
            const label = things.length > 1
                ? t('添加到作品（{n} 项）', {n: things.length})
                : (entry.kind === 'sprite' ? t('添加到作品') : t('添加到当前角色'));
            out.push({label, onClick: () => things.forEach(x => use(x))});
        }
        out.push({label: t('移动到…'), border: true, children: moveItems(ids)});
        if (many.length === 1) {
            out.push({label: t('重命名'), hint: 'F2', onClick: () => setRenaming(entry.id)});
        }
        out.push({label: t('删除'), hint: 'Del', dangerous: true, border: true, onClick: () => remove(ids)});
        return out;
    }, [picked, open, use, moveItems, remove]);

    // ---- 拖放 -------------------------------------------------------
    const takeDrop = useCallback(async (e: React.DragEvent, into: string | null) => {
        const own = readBackpackDrop(e);
        if (own) {
            const ids = selected.has(own.entry.id) ? [...selected] : [own.entry.id];
            if (into !== null || folder !== null) {
                await move(ids, into);
            }
            return;
        }
        const tree = read<TreePayload>(e, TREE_MIME);
        if (tree?.what === 'sprite' && tree.targetId) {
            const targetId = tree.targetId;
            await addToBackpack(async () => [await spriteUpload(targetId)], into ?? folder);
            return;
        }
        const asset = readAssetDrop(e);
        if (asset) {
            await addToBackpack(async () => [asset.kind === 'costume'
                ? await costumeUpload(asset.fromTargetId, asset.index)
                : await soundUpload(asset.fromTargetId, asset.index)], into ?? folder);
        }
    }, [selected, folder, move]);

    const onDragOver = (e: React.DragEvent, into: string | null = null) => {
        const what = editorDragKind(e);
        if (!what || !account) {
            return;
        }
        // 背包里自己的东西只能拖到文件夹上（挪位置）
        if (what === 'move' && into === null) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        // 拖起时 effectAllowed 只给了 copy（编辑器里的落点都设 copy），这里写 move 浏览器就不派发 drop
        e.dataTransfer.dropEffect = 'copy';
        setDropKind(what);
        setDropFolder(into);
    };
    const onDragLeave = (e: React.DragEvent) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node)) {
            setDropKind(null);
            setDropFolder(null);
        }
    };
    const onDrop = (e: React.DragEvent, into: string | null = null) => {
        if (!editorDragKind(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        setDropKind(null);
        setDropFolder(null);
        takeDrop(e, into);
    };

    // ---- 键盘 -------------------------------------------------------
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (renaming || (e.target as HTMLElement).tagName === 'INPUT') {
            return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
            remove([...selected]);
        } else if (e.key === 'F2' && selected.size === 1) {
            setRenaming([...selected][0]);
        } else if (e.key === 'Escape') {
            setSelected(new Set());
        } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            setSelected(new Set(shown.map(x => x.id)));
        } else {
            return;
        }
        e.preventDefault();
    };

    // 声音预览的状态。hook 都要放在下面「没登录 / 正在打开」的提前 return 之前，
    // 否则账号拿到后这次渲染比上次多几个 hook，React 直接报错（#310），整个面板崩掉。
    const audio = useRef<HTMLAudioElement | null>(null);
    const [playing, setPlaying] = useState<string | null>(null);
    useEffect(() => () => {
        audio.current?.pause();
        audio.current = null;
    }, []);

    // ---- 画 ---------------------------------------------------------
    if (account === undefined) {
        return <div className="bp2 bp2-center"><span className="bp2-dim">{t('正在打开云背包…')}</span></div>;
    }
    if (account === null) {
        return (
            <div className="bp2 bp2-center">
                <p>{t('云背包内容保存在账号中，登录后即可使用。')}</p>
                <button
                    type="button"
                    className="app-button is-primary"
                    onClick={() => host.signIn().then(checkAccount, checkAccount)}
                >{t('登录')}</button>
            </div>
        );
    }

    // 声音直接点开预览：一次只放一个，再点同一个就停。
    const togglePlay = (entry: BackpackEntry): void => {
        const src = safeUrl(entry.body ?? undefined);
        if (!src) {
            return;
        }
        audio.current?.pause();
        if (playing === entry.id) {
            setPlaying(null);
            return;
        }
        const el = new Audio(src);
        audio.current = el;
        setPlaying(entry.id);
        const done = (): void => setPlaying(now => (audio.current === el && now === entry.id ? null : now));
        el.addEventListener('ended', done);
        el.addEventListener('error', () => {
            done();
            toast.error(t('无法播放这个声音'));
        });
        el.play().catch(() => undefined);
    };
    const playButton = (entry: BackpackEntry): React.ReactNode => (
        entry.kind === 'sound' && entry.body ? (
            <button
                type="button"
                className={`bp2-play${playing === entry.id ? ' is-on' : ''}`}
                title={playing === entry.id ? t('停止') : t('播放')}
                aria-label={playing === entry.id ? t('停止') : t('播放')}
                onClick={e => {
                    e.stopPropagation();
                    togglePlay(entry);
                }}
                onDoubleClick={e => e.stopPropagation()}
            >
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                    {playing === entry.id ?
                        <rect x="2.5" y="2.5" width="7" height="7" fill="currentColor" /> :
                        <path d="M3 1.8v8.4L10 6z" fill="currentColor" />}
                </svg>
            </button>
        ) : null
    );

    const thumb = (entry: BackpackEntry): React.ReactNode => {
        if (entry.kind === 'folder') {
            return <span className="bp2-folder"><FolderIcon /></span>;
        }
        return (
            <>
                {entry.thumbnail ? <img src={entry.thumbnail} alt="" draggable={false} loading="lazy" /> : null}
                {playButton(entry)}
            </>
        );
    };

    const nameOf = (entry: BackpackEntry): React.ReactNode => (renaming === entry.id ? (
        <input
            className="bp2-rename"
            defaultValue={entry.name}
            maxLength={NAME_MAX}
            autoFocus
            onFocus={e => e.currentTarget.select()}
            onClick={e => e.stopPropagation()}
            onBlur={e => rename(entry, e.currentTarget.value)}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    rename(entry, e.currentTarget.value);
                } else if (e.key === 'Escape') {
                    setRenaming(null);
                }
            }}
        />
    ) : entry.name);

    const itemProps = (entry: BackpackEntry) => ({
        'data-selected': selected.has(entry.id) || undefined,
        'data-drop': dropFolder === entry.id || undefined,
        draggable: entry.kind !== 'folder' && renaming !== entry.id,
        title: entry.name,
        onPointerEnter: () => prefetchBackpack(entry),
        onClick: (e: React.MouseEvent) => select(entry, e),
        onDoubleClick: () => (entry.kind === 'folder' ? open(entry) : use(entry)),
        onContextMenu: (e: React.MouseEvent) => {
            e.preventDefault();
            if (!selectedRef.current.has(entry.id)) {
                setSelected(new Set([entry.id]));
                anchor.current = entry.id;
            }
            setMenu({x: e.clientX, y: e.clientY, items: menuFor(entry)});
        },
        onDragStart: (e: React.DragEvent) => {
            if (entry.kind !== 'folder') {
                startBackpackDrag(e, entry as BackpackEntry & {kind: Kind});
            }
        },
        ...(entry.kind === 'folder' ? {
            onDragOver: (e: React.DragEvent) => onDragOver(e, entry.id),
            onDrop: (e: React.DragEvent) => onDrop(e, entry.id)
        } : {})
    });

    const draftName = (
        <input
            className="bp2-rename"
            defaultValue={t('新建文件夹')}
            maxLength={NAME_MAX}
            autoFocus
            onFocus={e => e.currentTarget.select()}
            onBlur={e => createFolder(e.currentTarget.value)}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                    setDrafting(false);
                }
            }}
        />
    );
    const draft = drafting ? (view === 'grid' ? (
        <div className="bp2-card is-folder">
            <div className="bp2-thumb"><span className="bp2-folder"><FolderIcon /></span></div>
            <div className="bp2-name">{draftName}</div>
            <div className="bp2-meta" />
        </div>
    ) : (
        <div className="bp2-row is-folder">
            <span className="bp2-thumb"><span className="bp2-folder"><FolderIcon /></span></span>
            <span className="bp2-name">{draftName}</span>
        </div>
    )) : null;
    const canCreate = Boolean(host.createFolder) && !scoped;
    const startDraft = () => {
        setSelected(new Set());
        setDrafting(true);
    };
    const manageUrl = safeUrl(host.manageUrl);

    const useButton = (entry: BackpackEntry): React.ReactNode => (entry.kind === 'folder' ? null : (
        <button
            type="button"
            className="bp2-use"
            onClick={e => {
                e.stopPropagation();
                use(entry);
            }}
        >{entry.kind === 'sprite' ? t('添加到作品') : t('添加到当前角色')}</button>
    ));

    const dropping = (dropKind && dropKind !== 'move') || blockOver;
    const dropText = blockOver ? t('这段积木') : dropKind && dropKind !== 'move' ? t(KIND_LABEL[dropKind]) : '';
    const intoName = dropFolder ? folders.find(f => f.id === dropFolder)?.name ?? '' : '';
    const selectedItems = shown.filter(e => selected.has(e.id));

    return (
        <div
            ref={rootRef}
            className="bp2"
            data-backpack-drop
            tabIndex={-1}
            onKeyDown={onKeyDown}
            onDragOver={e => onDragOver(e)}
            onDragLeave={onDragLeave}
            onDrop={e => onDrop(e)}
        >
            <div className="bp2-bar">
                <label className="bp2-search">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
                    </svg>
                    <input
                        value={query}
                        placeholder={t('搜索云背包')}
                        onChange={e => setQuery(e.target.value)}
                    />
                </label>
                {canCreate ? (
                    <button type="button" className="bp2-icon" title={t('新建文件夹')} onClick={startDraft}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                            <path d="M12 10.5v5M9.5 13h5" />
                        </svg>
                    </button>
                ) : null}
                <button
                    type="button"
                    className={`bp2-icon${view === 'grid' ? ' is-on' : ''}`}
                    title={t('网格')}
                    aria-pressed={view === 'grid'}
                    onClick={() => setView('grid')}
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" />
                        <rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" />
                    </svg>
                </button>
                <button
                    type="button"
                    className={`bp2-icon${view === 'list' ? ' is-on' : ''}`}
                    title={t('列表')}
                    aria-pressed={view === 'list'}
                    onClick={() => setView('list')}
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
                    </svg>
                </button>
            </div>

            <div className="bp2-chips">
                {KINDS.map(k => (
                    <button
                        key={k.label}
                        type="button"
                        className={`bp2-chip${kind === k.kind ? ' is-on' : ''}`}
                        onClick={() => setKind(k.kind)}
                    >
                        {t(k.label)}
                        {k.kind && counts[k.kind] !== undefined ? <em>{counts[k.kind]}</em> : null}
                    </button>
                ))}
            </div>

            {!scoped && stack.length ? (
                <div className="bp2-crumbs">
                    <button type="button" className={stack.length ? '' : 'is-here'} onClick={() => setStack([])}>
                        {t('云背包')}
                    </button>
                    {stack.map((f, i) => (
                        <React.Fragment key={f.id}>
                            <span className="bp2-sep">›</span>
                            <button
                                type="button"
                                className={i === stack.length - 1 ? 'is-here' : ''}
                                onClick={() => setStack(prev => prev.slice(0, i + 1))}
                            >{f.name}</button>
                        </React.Fragment>
                    ))}
                </div>
            ) : null}

            <div
                className="bp2-scroll"
                onClick={e => {
                    if (e.target === e.currentTarget) {
                        setSelected(new Set());
                    }
                }}
                onContextMenu={e => {
                    const blank = e.target === e.currentTarget
                        || (e.target as HTMLElement).matches('.bp2-grid, .bp2-list, .bp2-center');
                    if (!blank || !canCreate) {
                        return;
                    }
                    e.preventDefault();
                    setSelected(new Set());
                    setMenu({x: e.clientX, y: e.clientY, items: [{label: t('新建文件夹'), onClick: startDraft}]});
                }}
                onScroll={e => {
                    const el = e.currentTarget;
                    if (!loading && entries.length < total && el.scrollTop + el.clientHeight > el.scrollHeight - 200) {
                        load(page + 1);
                    }
                }}
            >
                {failed ? (
                    <div className="bp2-center">
                        <p>{t('打开失败：{reason}', {reason: failed})}</p>
                        <button type="button" className="app-button" onClick={() => load(1)}>{t('重试')}</button>
                    </div>
                ) : !shown.length && !loading && !drafting ? (
                    <div className="bp2-center bp2-dim">
                        {scoped ? t('未找到结果') : stack.length ? t('此文件夹为空') : t('云背包为空')}
                    </div>
                ) : view === 'grid' ? (
                    <div className="bp2-grid">
                        {draft}
                        {shown.map(entry => (
                            <div key={entry.id} {...itemProps(entry)} className={`bp2-card is-${entry.kind}`}>
                                <div className="bp2-thumb">
                                    {thumb(entry)}
                                    {entry.kind !== 'folder' ? <span className="bp2-kind">{t(KIND_LABEL[entry.kind])}</span> : null}
                                    {useButton(entry)}
                                </div>
                                <div className="bp2-name">{nameOf(entry)}</div>
                                <div className="bp2-meta">{entry.kind === 'folder' ? null : sizeText(entry.size)}</div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="bp2-list">
                        {draft}
                        {shown.map(entry => (
                            <div key={entry.id} {...itemProps(entry)} className={`bp2-row is-${entry.kind}`}>
                                <span className="bp2-thumb">{thumb(entry)}</span>
                                <span className="bp2-name">{nameOf(entry)}</span>
                                <span className="bp2-meta">{entry.kind === 'folder' ? null : t(KIND_LABEL[entry.kind])}</span>
                                <span className="bp2-meta">{sizeText(entry.size)}</span>
                                <span className="bp2-meta">{dateText(entry.createdAt)}</span>
                                {useButton(entry)}
                            </div>
                        ))}
                    </div>
                )}
                {loading ? <div className="bp2-loading">{t('正在加载…')}</div> : null}
            </div>

            {selectedItems.length > 1 ? (
                <div className="bp2-batch">
                    <span>{t('已选 {n} 项', {n: selectedItems.length})}</span>
                    <span className="bp2-gap" />
                    {items.some(x => selected.has(x.id)) ? (
                        <button
                            type="button"
                            className="bp2-batch-btn is-primary"
                            onClick={() => items.filter(x => selected.has(x.id)).forEach(x => use(x))}
                        >{t('添加到作品')}</button>
                    ) : null}
                    <button
                        type="button"
                        className="bp2-batch-btn"
                        onClick={e => setMenu({x: e.clientX, y: e.clientY, items: moveItems([...selected])})}
                    >{t('移动到…')}</button>
                    <button
                        type="button"
                        className="bp2-batch-btn is-danger"
                        onClick={() => remove([...selected])}
                    >{t('删除')}</button>
                </div>
            ) : null}

            {quota || manageUrl ? (
                <div className="bp2-foot">
                    {quota ? (
                        <>
                            <span>{t('已用 {used} / {total}', {used: sizeText(quota.used), total: sizeText(quota.total)})}</span>
                            <span className="bp2-quota">
                                <i style={{width: `${Math.min(100, (quota.used / Math.max(1, quota.total)) * 100)}%`}} />
                            </span>
                        </>
                    ) : <span className="bp2-gap" />}
                    {manageUrl ? (
                        <a className="bp2-manage" href={manageUrl} target="_blank" rel="noopener noreferrer">
                            {t('管理云背包')}
                        </a>
                    ) : null}
                </div>
            ) : null}

            {dropping ? (
                <div className="bp2-drop">
                    <div className="bp2-drop-msg">
                        <b>{intoName ? t('松开以添加到「{name}」', {name: intoName}) : t('松开以添加到云背包')}</b>
                        <span>{dropText}</span>
                    </div>
                </div>
            ) : null}

            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

export default CloudBackpack;
