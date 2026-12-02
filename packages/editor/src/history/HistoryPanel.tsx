/*
 * 「版本历史」面板：一根时间线，最上面是当前作品，往下按天排这台机器上、云端、发布过的版本。
 *
 * 点一条在原地展开：和上一个版本比改了什么、预览、还原；更多操作在 ⋯ 里。预览时布局顶上停一条
 * 预览栏（PreviewBar），面板这边那一条标成「正在预览」。
 *
 * 连着的同一种自动版本（停手后自动存的、CLI 每轮之前的）三个以上就收成一行，点开再看。
 * 「管理」进入多选：勾一批删掉；底栏点开看这台机器上版本历史占了多少空间、按作品删。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import ConfirmDialog from '@/ui/ConfirmDialog';
import {t, tm} from '@/i18n';
import {toast} from '@/ui/toast';
import {canEdit, getCollabState, replaceRoomWithProject} from '@/collab/session';
import {keepProjectIdentityOnce} from '@/agent/operation';
import {engine} from '@/vm/engine';
import {autoInterval, deleteRestorePoints, onRestorePointsChanged, restorePointBytes, restorePointsError,
    saveRestorePoint, setAutoInterval, updateRestorePoint} from '@/restore/store';
import {cloudState, deleteFromCloud, hasCloud, refreshCloud, saveToCloud} from './cloud';
import {bytesOf, confirmPreview, startPreview, titleOf} from './preview';
import {PickSpritesDialog, StorageDialog} from './dialogs';
import {CloudIcon, EyeIcon, MoreIcon, PlusIcon, ReleaseIcon, RestoreIcon, StarIcon} from './icons';
import {usePreview, usePreviewBusy, useVersions} from './store';
import type {TargetChange, Version, VersionKind, VersionSource} from './types';
import './history.css';
import {allowTakeOut} from '@/client/sourcePolicy';

type Filter = 'all' | VersionSource;

const FILTERS: {id: Filter; label: string}[] = [
    {id: 'all', label: tm('全部')},
    {id: 'local', label: tm('本机')},
    {id: 'cloud', label: tm('云端')},
    {id: 'release', label: tm('发布')}
];

const KIND_LABEL: Record<VersionKind, string> = {
    auto: tm('自动'),
    manual: tm('手动'),
    saved: tm('保存时'),
    ai: tm('CLI 改动前'),
    risky: tm('改动前'),
    'before-restore': tm('还原前'),
    release: tm('发布')
};

/** 连着这么多个同一种自动版本就收成一行 */
const FOLD_AT = 3;
const FOLDABLE: VersionKind[] = ['auto', 'ai'];
const AUTO: VersionKind[] = ['auto', 'ai', 'risky', 'before-restore'];

const clock = (at: number): string =>
    new Date(at).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit', hour12: false});

const dayKey = (at: number): string => {
    const d = new Date(at);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

const dayTitle = (at: number): string => {
    const today = Date.now();
    if (dayKey(at) === dayKey(today)) return t('今天');
    if (dayKey(at) === dayKey(today - 86400000)) return t('昨天');
    return new Date(at).toLocaleDateString(undefined, {month: 'long', day: 'numeric', weekday: 'short'});
};

const download = (bytes: ArrayBuffer, name: string): void => {
    if (!allowTakeOut()) {
        return;
    }
    const url = URL.createObjectURL(new Blob([bytes], {type: 'application/x.scratch.sb3'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'project'}.sb3`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
};

const failed = (error: unknown): void => {
    toast.error(error instanceof Error ? error.message : String(error));
};

/** 「积木 +12 −3」这种一小段一小段。 */
const Delta: React.FC<{label: string; added?: number; removed?: number; changed?: number}> = ({label, added, removed, changed}) => {
    if (!added && !removed && !changed) return null;
    return (
        <span className="ghist-delta">
            {label}
            {added ? <b className="is-add">+{added}</b> : null}
            {removed ? <b className="is-del">−{removed}</b> : null}
            {changed ? <b>~{changed}</b> : null}
        </span>
    );
};

export const ChangeList: React.FC<{changes: TargetChange[]}> = ({changes}) => (
    <ul className="ghist-changes">
        {changes.map(change => (
            <li key={`${change.isStage ? '\u0000' : ''}${change.name}`} className={`is-${change.state}`}>
                <span className="ghist-change-name">{change.isStage ? t('舞台') : change.name}</span>
                {change.state === 'added' ? <span className="ghist-pill">{t('新增')}</span> : null}
                {change.state === 'removed' ? <span className="ghist-pill is-del">{t('删除')}</span> : null}
                <span className="ghist-change-deltas">
                    <Delta label={t('积木')} {...change.blocks} />
                    <Delta label={change.isStage ? t('背景') : t('造型')} {...change.costumes} />
                    <Delta label={t('声音')} {...change.sounds} />
                    {change.variables ? <Delta label={t('变量')} changed={change.variables} /> : null}
                </span>
            </li>
        ))}
    </ul>
);

const Check: React.FC<{on: boolean; mixed?: boolean}> = ({on, mixed}) => (
    <span className={`ghist-check${on ? ' is-on' : ''}${mixed ? ' is-mixed' : ''}`} aria-hidden="true" />
);

const RenameInput: React.FC<{initial: string; placeholder: string; onDone: (name: string | null) => void}> =
    ({initial, placeholder, onDone}) => {
        const [value, setValue] = useState(initial);
        const ref = useRef<HTMLInputElement>(null);
        const done = useRef(false);
        useEffect(() => {
            ref.current?.focus();
            ref.current?.select();
        }, []);
        const finish = (name: string | null): void => {
            if (done.current) return;
            done.current = true;
            onDone(name);
        };
        return (
            <input
                ref={ref}
                className="ghist-rename"
                value={value}
                maxLength={80}
                placeholder={placeholder || t('为此版本命名')}
                onChange={e => setValue(e.target.value)}
                onClick={e => e.stopPropagation()}
                onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') finish(value.trim());
                    if (e.key === 'Escape') finish(null);
                }}
                onBlur={() => finish(value.trim())}
            />
        );
    };

interface RowProps {
    version: Version;
    open: boolean;
    previewing: boolean;
    managing: boolean;
    selected: boolean;
    renaming: boolean;
    onToggle: () => void;
    onMenu: (e: React.MouseEvent) => void;
    onPreview: () => void;
    onRestore: () => void;
    onRename: (name: string | null) => void;
}

const Row: React.FC<RowProps> = props => {
    const {version: v, open, previewing, managing, selected, renaming} = props;
    const selectable = v.source !== 'release';
    return (
        <li className={`ghist-item is-${v.kind}${open && !managing ? ' is-open' : ''}${previewing ? ' is-previewing' : ''}${
            managing && selected ? ' is-selected' : ''}`}>
            <span className="ghist-node" aria-hidden="true">{v.kind === 'release' ? <ReleaseIcon /> : null}</span>
            <div
                role="button"
                tabIndex={0}
                className={`ghist-row${managing ? ' is-managing' : ''}${managing && !selectable ? ' is-disabled' : ''}`}
                onClick={renaming ? undefined : props.onToggle}
                onKeyDown={e => {
                    if (!renaming && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        props.onToggle();
                    }
                }}
                onContextMenu={managing ? undefined : props.onMenu}
                aria-expanded={managing ? undefined : open}
            >
                {managing ? <Check on={selected && selectable} /> : null}
                <span className="ghist-thumb">
                    {v.thumb ? <img src={v.thumb} alt="" draggable={false} /> : (
                        <span className="ghist-thumb-mark">
                            {v.source === 'cloud' ? <CloudIcon /> : v.source === 'release' ? <ReleaseIcon /> : null}
                        </span>
                    )}
                </span>
                <span className="ghist-text">
                    {renaming ? <RenameInput initial={v.name ?? ''} placeholder={v.summary} onDone={props.onRename} /> :
                        <span className="ghist-title">{titleOf(v) || t('小改动')}</span>}
                    <span className="ghist-meta">
                        <span>{clock(v.at)}</span>
                        {v.kind === 'release' ? null : <span>{v.source === 'cloud' ? t('云端') : t(KIND_LABEL[v.kind])}</span>}
                        {v.author ? <span>{v.author.name}</span> : null}
                        {previewing ? <span className="ghist-now">{t('正在预览')}</span> : null}
                    </span>
                </span>
                <span className="ghist-marks">
                    {v.starred ? <span className="ghist-mark is-star" title={t('已标星')}><StarIcon filled /></span> : null}
                    {v.inCloud ? <span className="ghist-mark" title={t('已保存到云端')}><CloudIcon /></span> : null}
                </span>
            </div>
            {open && !managing ? (
                <div className="ghist-detail">
                    {v.release?.notes ? <p className="ghist-notes">{v.release.notes}</p> : null}
                    {v.name && v.summary && v.summary !== v.name && v.source === 'local' ?
                        <p className="ghist-summary">{v.summary}</p> : null}
                    {v.changes.length ? (
                        <>
                            <div className="ghist-detail-head">{t('和上一个版本相比')}</div>
                            <ChangeList changes={v.changes} />
                        </>
                    ) : null}
                    <div className="ghist-actions">
                        <button type="button" className="ghist-btn" onClick={props.onPreview} disabled={previewing}>
                            <EyeIcon />{t('预览')}
                        </button>
                        <button type="button" className="ghist-btn" onClick={props.onRestore}>
                            <RestoreIcon />{v.source === 'release' ? t('载回编辑器') : t('还原')}
                        </button>
                        <span className="ghist-spacer" />
                        <button type="button" className="ghist-icon-btn" aria-label={t('更多')} onClick={props.onMenu}>
                            <MoreIcon />
                        </button>
                    </div>
                </div>
            ) : null}
        </li>
    );
};

/** 时间线上的一项：一个版本，或者收起来的一串自动版本 */
type Entry = {type: 'version'; version: Version} | {type: 'fold'; key: string; kind: VersionKind; items: Version[]};

const entriesOf = (items: Version[]): Entry[] => {
    const out: Entry[] = [];
    let run: Version[] = [];
    const flush = (): void => {
        if (run.length >= FOLD_AT) out.push({type: 'fold', key: run[0].id, kind: run[0].kind, items: run});
        else for (const v of run) out.push({type: 'version', version: v});
        run = [];
    };
    for (const v of items) {
        const foldable = v.source === 'local' && FOLDABLE.includes(v.kind) && !v.starred && !v.name;
        if (foldable && (run.length === 0 || run[0].kind === v.kind)) {
            run.push(v);
            continue;
        }
        flush();
        if (foldable) run.push(v);
        else out.push({type: 'version', version: v});
    }
    flush();
    return out;
};

const HistoryPanel: React.FC = () => {
    const all = useVersions();
    const preview = usePreview();
    const busy = usePreviewBusy();
    const [filter, setFilter] = useState<Filter>('all');
    const [openId, setOpenId] = useState<string | null>(null);
    const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [managing, setManaging] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [renaming, setRenaming] = useState<string | null>(null);
    const [picking, setPicking] = useState<Version | null>(null);
    const [storage, setStorage] = useState(false);
    const [confirm, setConfirm] = useState<React.ComponentProps<typeof ConfirmDialog> | null>(null);
    const [, bump] = useState(0);
    useEffect(() => onRestorePointsChanged(() => bump(n => n + 1)), []);
    useEffect(() => {
        void refreshCloud();
    }, []);

    const cloudOn = hasCloud();
    const shown = useMemo(() => all.filter(v => filter === 'all' || v.source === filter), [all, filter]);
    const days = useMemo(() => {
        const out: {key: string; title: string; entries: Entry[]}[] = [];
        let bucket: Version[] = [];
        let key = '';
        const flush = (): void => {
            if (bucket.length) out.push({key, title: dayTitle(bucket[0].at), entries: entriesOf(bucket)});
            bucket = [];
        };
        for (const v of shown) {
            const k = dayKey(v.at);
            if (k !== key) {
                flush();
                key = k;
            }
            bucket.push(v);
        }
        flush();
        return out;
    }, [shown]);

    const local = all.filter(v => v.source === 'local');
    const inRoom = (): boolean => Boolean(getCollabState().room || getCollabState().joining);
    const error = restorePointsError();
    const cloud = cloudState();
    const autoMinutes = autoInterval();

    const saveManual = (): void => {
        void saveRestorePoint('manual', '').then(info => {
            setOpenId(null);
            setRenaming(info.id);
        }, failed);
    };

    const restore = (v: Version): void => {
        if (inRoom()) {
            restoreInRoom(v);
            return;
        }
        const release = v.source === 'release';
        setConfirm({
            title: release ? t('把「{name}」载回编辑器？', {name: titleOf(v)}) : t('还原到「{name}」？', {name: titleOf(v)}),
            body: t('当前作品将先保存为「还原前」版本，还原后仍可恢复。'),
            okLabel: release ? t('载回') : t('还原'),
            onOk: () => {
                setConfirm(null);
                void (async () => {
                    if (preview?.version.id !== v.id) await startPreview(v);
                    await confirmPreview();
                })().catch(failed);
            },
            onCancel: () => setConfirm(null)
        });
    };

    /** 协作房间里：整个房间换成这个版本（要「导入 / 回退整个作品」的权限），所有人重新进入 */
    const restoreInRoom = (v: Version): void => {
        if (!canEdit('project.import')) {
            toast.warn(t('需要「导入 / 回退整个作品」权限才能在协作中还原，请联系作品所有者'));
            return;
        }
        setConfirm({
            title: t('将协作房间还原到「{name}」？', {name: titleOf(v)}),
            body: t('将替换房间内所有人的作品，其他成员需重新进入。替换前会先保存一个「还原前」版本，协作服务也会保留一份回退记录。'),
            okLabel: t('还原整个房间'),
            danger: true,
            onOk: () => {
                setConfirm(null);
                void (async () => {
                    const id = toast.loading(t('正在还原协作房间…'));
                    try {
                        await saveRestorePoint('before-restore', t('协作中还原到「{name}」之前', {name: titleOf(v)}));
                        const bytes = await bytesOf(v);
                        await replaceRoomWithProject(bytes, async b => {
                            keepProjectIdentityOnce();
                            await engine.loadProject(b);
                        });
                        toast.success(t('协作房间已还原到 {name}', {name: titleOf(v)}), {id});
                    } catch (e) {
                        toast.error(t('还原失败：{message}', {message: e instanceof Error ? e.message : String(e)}), {id});
                    }
                })();
            },
            onCancel: () => setConfirm(null)
        });
    };

    const remove = (ids: string[], after?: () => void): void => {
        const versions = all.filter(v => ids.includes(v.id) && v.source !== 'release');
        if (versions.length === 0) return;
        const remote = versions.filter(v => v.source === 'cloud');
        setConfirm({
            title: versions.length === 1 ? t('删除「{name}」？', {name: titleOf(versions[0]) || t('小改动')}) :
                t('删除 {n} 个版本？', {n: versions.length}),
            body: remote.length ? t('其中 {n} 个为云端版本，删除后其他设备上也将不可见。', {n: remote.length}) : t('删除后无法恢复。'),
            okLabel: t('删除'),
            danger: true,
            onOk: () => {
                setConfirm(null);
                void (async () => {
                    const localIds = versions.filter(v => v.source === 'local').map(v => v.id);
                    if (localIds.length) await deleteRestorePoints(localIds);
                    for (const v of remote) await deleteFromCloud(v.id);
                    toast.success(t('已删除 {n} 个版本', {n: versions.length}));
                    after?.();
                })().catch(failed);
            },
            onCancel: () => setConfirm(null)
        });
    };

    const uploadToCloud = (v: Version): void => {
        void (async () => {
            const id = toast.loading(t('正在保存到云端…'));
            try {
                const made = await saveToCloud(await restorePointBytes(v.id), titleOf(v), false, v.at);
                await updateRestorePoint(v.id, {cloudId: made.id});
                toast.success(t('已保存到云端'), {id});
            } catch (e) {
                toast.error(t('保存到云端失败：{message}', {message: e instanceof Error ? e.message : String(e)}), {id});
            }
        })();
    };

    const openMenu = (e: React.MouseEvent, v: Version): void => {
        e.preventDefault();
        e.stopPropagation();
        const isLocal = v.source === 'local';
        setMenu({x: e.clientX, y: e.clientY, items: [
            {label: t('取回其中的角色…'), onClick: () => setPicking(v)},
            {label: v.inCloud ? t('已保存到云端') : t('保存到云端'), icon: <CloudIcon />, border: true,
                disabled: !isLocal || !!v.inCloud || !cloudOn, onClick: () => uploadToCloud(v)},
            {label: v.starred ? t('取消标星') : t('标星（不会被自动清理）'), icon: <StarIcon />, disabled: !isLocal,
                onClick: () => void updateRestorePoint(v.id, {starred: !v.starred}).catch(failed)},
            {label: t('重命名…'), disabled: !isLocal, onClick: () => setRenaming(v.id)},
            {label: t('下载 .sb3'), border: true,
                onClick: () => void bytesOf(v).then(bytes => download(bytes, titleOf(v)), failed)},
            {label: t('删除'), dangerous: true, disabled: v.source === 'release', onClick: () => remove([v.id])}
        ]});
    };

    const toggleSelect = (ids: string[]): void => setSelected(prev => {
        const next = new Set(prev);
        const every = ids.every(id => next.has(id));
        for (const id of ids) {
            if (every) next.delete(id);
            else next.add(id);
        }
        return next;
    });

    const autoMenu = (e: React.MouseEvent): void => {
        setMenu({x: e.clientX, y: e.clientY, items: [
            ...[2, 5, 10, 30].map(n => ({label: t('停止编辑 30 秒后保存，最长间隔 {n} 分钟', {n}),
                hint: autoMinutes === n ? '✓' : undefined, onClick: () => setAutoInterval(n)})),
            {label: t('不自动保存'), border: true, hint: autoMinutes === 0 ? '✓' : undefined, onClick: () => setAutoInterval(0)}
        ]});
    };

    const renderVersion = (v: Version): React.ReactNode => (
        <Row
            key={v.id}
            version={v}
            open={openId === v.id}
            previewing={preview?.version.id === v.id}
            managing={managing}
            selected={selected.has(v.id)}
            renaming={renaming === v.id}
            onToggle={() => {
                if (managing) {
                    if (v.source !== 'release') toggleSelect([v.id]);
                } else setOpenId(id => (id === v.id ? null : v.id));
            }}
            onMenu={e => openMenu(e, v)}
            onPreview={() => void startPreview(v)}
            onRestore={() => restore(v)}
            onRename={name => {
                setRenaming(null);
                if (name !== null && name !== (v.name ?? '')) void updateRestorePoint(v.id, {label: name}).catch(failed);
            }}
        />
    );

    return (
        <div className={`ghist${busy ? ' is-busy' : ''}`}>
            {managing ? (
                <div className="ghist-bar is-managing">
                    <span className="ghist-count">{t('已选 {n} 个', {n: selected.size})}</span>
                    <span className="ghist-spacer" />
                    <button type="button" className="ghist-link"
                        onClick={() => setSelected(new Set(shown.filter(v => v.source === 'local' && AUTO.includes(v.kind) &&
                            !v.starred).map(v => v.id)))}>
                        {t('选择自动版本')}
                    </button>
                    {selected.size ? (
                        <button type="button" className="ghist-link is-dim" onClick={() => setSelected(new Set())}>{t('清空')}</button>
                    ) : null}
                </div>
            ) : (
                <div className="ghist-bar">
                    <div className="ghist-seg" role="tablist">
                        {FILTERS.filter(f => f.id === 'all' || f.id === 'local' || cloudOn).map(f => (
                            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id}
                                className={filter === f.id ? 'is-on' : ''} onClick={() => setFilter(f.id)}>
                                {t(f.label)}
                            </button>
                        ))}
                    </div>
                    <span className="ghist-spacer" />
                    <button type="button" className="ghist-icon-btn" title={t('管理：多选、批量删除')} aria-label={t('管理')}
                        onClick={() => {
                            setManaging(true);
                            setOpenId(null);
                        }}>
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
                            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="2" y="2.4" width="4.4" height="4.4" rx="1" />
                            <path d="m2.4 11.6 1.4 1.4 2.5-2.7M9.2 4.6h4.6M9.2 11.6h4.6" />
                        </svg>
                    </button>
                    <button type="button" className="ghist-save" title={t('将当前作品保存为版本')} onClick={saveManual}
                        disabled={!!preview}>
                        <PlusIcon /><span className="ghist-save-label">{t('保存版本')}</span>
                    </button>
                </div>
            )}

            <div className="ghist-body">
                <ol className="ghist-line">
                    {(filter === 'all' || filter === 'local') && !managing ? (
                        <li className={`ghist-item is-current${preview ? '' : ' is-here'}`}>
                            <span className="ghist-node" aria-hidden="true" />
                            <div className="ghist-row is-static">
                                <span className="ghist-text">
                                    <span className="ghist-title">{t('当前作品')}</span>
                                    <span className="ghist-meta">
                                        <span>{preview ? t('正在查看旧版本，当前作品已暂存') :
                                            autoMinutes ? t('停止编辑 30 秒后自动保存为版本') : t('自动保存已关闭')}</span>
                                    </span>
                                </span>
                            </div>
                        </li>
                    ) : null}
                    {days.map(day => (
                        <React.Fragment key={day.key}>
                            <li className="ghist-day" aria-hidden="true"><span>{day.title}</span></li>
                            {day.entries.map(entry => {
                                if (entry.type === 'version') return renderVersion(entry.version);
                                const open = unfolded.has(entry.key);
                                const ids = entry.items.map(v => v.id);
                                const picked = ids.filter(id => selected.has(id)).length;
                                const newest = entry.items[0];
                                const oldest = entry.items[entry.items.length - 1];
                                const toggle = (): void => {
                                    if (managing) {
                                        toggleSelect(ids);
                                        return;
                                    }
                                    setUnfolded(prev => {
                                        const next = new Set(prev);
                                        if (next.has(entry.key)) next.delete(entry.key);
                                        else next.add(entry.key);
                                        return next;
                                    });
                                };
                                return (
                                    <React.Fragment key={entry.key}>
                                        <li className={`ghist-item is-fold is-${entry.kind}${open ? ' is-unfolded' : ''}${
                                            managing && picked === ids.length ? ' is-selected' : ''}`}>
                                            <span className="ghist-node" aria-hidden="true" />
                                            <div role="button" tabIndex={0} aria-expanded={open}
                                                className={`ghist-row is-fold${managing ? ' is-managing' : ''}`}
                                                onClick={toggle}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter' || e.key === ' ') {
                                                        e.preventDefault();
                                                        toggle();
                                                    }
                                                }}>
                                                {managing ? <Check on={picked === ids.length} mixed={picked > 0 && picked < ids.length} /> : null}
                                                <span className="ghist-thumb is-stack">
                                                    {newest.thumb ? <img src={newest.thumb} alt="" draggable={false} /> : null}
                                                </span>
                                                <span className="ghist-text">
                                                    <span className="ghist-title">
                                                        {entry.kind === 'ai' ? t('{n} 个 CLI 改动前的版本', {n: entry.items.length}) :
                                                            t('{n} 个自动版本', {n: entry.items.length})}
                                                    </span>
                                                    <span className="ghist-meta"><span>{clock(oldest.at)} – {clock(newest.at)}</span></span>
                                                </span>
                                                <span className={`ghist-chev${open ? ' is-open' : ''}`} aria-hidden="true" />
                                            </div>
                                        </li>
                                        {open ? entry.items.map(renderVersion) : null}
                                    </React.Fragment>
                                );
                            })}
                        </React.Fragment>
                    ))}
                </ol>
                {error ? (
                    <p className="ghist-empty">{t('无法读取本机版本：{message}', {
                        message: error instanceof Error ? error.message : String(error)})}</p>
                ) : shown.length === 0 ? (
                    <p className="ghist-empty">
                        {filter === 'cloud' ? (cloud.loading ? t('正在读取云端版本…') : cloud.error ?
                            t('无法读取云端版本：{message}', {message: cloud.error}) : t('暂无云端版本')) :
                            filter === 'release' ? (cloud.loading ? t('正在读取…') : t('尚未发布')) :
                                t('编辑作品后，版本将自动显示在此处')}
                    </p>
                ) : null}
            </div>

            {managing ? (
                <div className="ghist-foot is-managing">
                    <button type="button" className="ghist-btn is-danger" disabled={selected.size === 0}
                        onClick={() => remove([...selected], () => setSelected(new Set()))}>
                        {selected.size ? t('删除 {n} 个', {n: selected.size}) : t('删除')}
                    </button>
                    <span className="ghist-spacer" />
                    <button type="button" className="ghist-btn" onClick={() => {
                        setManaging(false);
                        setSelected(new Set());
                    }}>{t('完成')}</button>
                </div>
            ) : (
            <div className="ghist-foot">
                <button type="button" className="ghist-foot-btn" onClick={() => setStorage(true)} title={t('查看和清理占用的空间')}>
                    {t('本机 {n} 个版本', {n: local.length})}
                    <span className="ghist-foot-dim">{t('管理空间')}</span>
                </button>
                <span className="ghist-spacer" />
                <button type="button" className="ghist-foot-btn ghist-foot-auto" onClick={autoMenu}>
                    {autoMinutes ? t('自动保存：开') : t('自动保存：关')}
                </button>
            </div>
            )}
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            {confirm ? <ConfirmDialog {...confirm} /> : null}
            {picking ? <PickSpritesDialog version={picking} onClose={() => setPicking(null)} /> : null}
            {storage ? <StorageDialog onClose={() => setStorage(false)} /> : null}
        </div>
    );
};

export default HistoryPanel;

