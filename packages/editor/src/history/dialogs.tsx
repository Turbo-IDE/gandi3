/*
 * 版本历史的两个对话框：从旧版本里取回角色、管理这台机器上的存储空间。
 * 骨架和 ui/ConfirmDialog 一样（name-dialog），挂到 body 上。
 */
import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {engine} from '@/vm/engine';
import {createPreviewVm, type PreviewVm} from '@/vm/previewVm';
import {displayName} from '@/vm/displayName';
import {clearAutoVersionsEverywhere, deleteProjectHistory, historyUsage} from '@/restore/store';
import {projectKey, type UsageReport} from './local';
import {bytesOf, titleOf} from './preview';
import type {Version} from './types';
import '@/ui/name-dialog.css';

export const formatBytes = (n: number): string => {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
};

const Shell: React.FC<{title: string; width?: number; onClose: () => void; children: React.ReactNode}> =
    ({title, width = 400, onClose, children}) => {
        useEffect(() => {
            const onKey = (e: KeyboardEvent): void => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    onClose();
                }
            };
            window.addEventListener('keydown', onKey, true);
            return () => window.removeEventListener('keydown', onKey, true);
        }, [onClose]);
        return createPortal(
            <div className="name-dialog-backdrop" onMouseDown={onClose}>
                <div className="name-dialog ghist-dlg" role="dialog" aria-modal="true" aria-label={title}
                    style={{width: `min(${width}px, 92vw)`}} onMouseDown={e => e.stopPropagation()}>
                    <div className="name-dialog-head">{title}</div>
                    {children}
                </div>
            </div>,
            document.body
        );
    };

/* ---- 取回其中的角色 ------------------------------------------------------- */

interface SpriteItem {
    id: string;
    name: string;
    exists: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const PickSpritesDialog: React.FC<{version: Version; onClose: () => void}> = ({version, onClose}) => {
    const [vm, setVm] = useState<PreviewVm | null>(null);
    const [items, setItems] = useState<SpriteItem[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let alive = true;
        let made: PreviewVm | null = null;
        void (async () => {
            try {
                const bytes = await bytesOf(version);
                made = createPreviewVm({renderer: true});
                // 不要音频引擎：没有它 VM 照原样留着声音的字节和采样信息，导出的角色声音一点不少
                // （预览 VM 自带的那个只够扩展预览用，带声音的作品装不进去）
                made.vm.runtime.audioEngine = null;
                await made.vm.loadProject(bytes);
                if (!alive) return;
                const runtime = made.vm.runtime;
                const all: Any[] = runtime.scenes?.allOriginalTargets?.() ?? runtime.targets;
                const now = new Set<string>(engine.vm.runtime.targets.filter((x: Any) => x.isOriginal && !x.isStage)
                    .map((x: Any) => x.getName()));
                const list = all.filter(x => x.isOriginal && !x.isStage).map(x => ({
                    id: x.id, name: displayName(x.getName(), true), exists: now.has(x.getName())
                }));
                setVm(made);
                setItems(list);
                // 默认勾上当前作品里已经没有的那些：多半是删错了要找回来的
                setPicked(new Set(list.filter(x => !x.exists).map(x => x.id)));
            } catch (e) {
                if (alive) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => {
            alive = false;
            made?.dispose();
        };
    }, [version]);

    const take = async (): Promise<void> => {
        if (!vm || picked.size === 0) return;
        setBusy(true);
        let done = 0;
        try {
            for (const id of picked) {
                const data = await vm.vm.exportSprite(id, 'arraybuffer');
                await engine.vm.addSprite(data);
                done++;
            }
            toast.success(t('已取回 {n} 个角色', {n: done}));
            onClose();
        } catch (e) {
            toast.error(t('取回失败：{message}', {message: e instanceof Error ? e.message : String(e)}));
            setBusy(false);
        }
    };

    const toggle = (id: string): void => setPicked(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });

    return (
        <Shell title={t('从「{name}」取回角色', {name: titleOf(version)})} onClose={onClose}>
            <div className="name-dialog-label ghist-dlg-hint">{t('取回的角色将添加到当前作品，作品其余部分保持不变。')}</div>
            <div className="ghist-dlg-list">
                {error ? <p className="ghist-dlg-empty">{t('无法打开此版本：{message}', {message: error})}</p> :
                    !items ? <p className="ghist-dlg-empty">{t('正在读取…')}</p> :
                        items.length === 0 ? <p className="ghist-dlg-empty">{t('这个版本里没有角色')}</p> :
                            items.map(item => (
                                <label key={item.id} className="ghist-dlg-row">
                                    <input type="checkbox" checked={picked.has(item.id)} onChange={() => toggle(item.id)} />
                                    <span className="ghist-dlg-name">{item.name}</span>
                                    <span className="ghist-dlg-hint2">{item.exists ? t('当前作品里也有') : t('当前作品里没有')}</span>
                                </label>
                            ))}
            </div>
            <div className="name-dialog-foot">
                <button type="button" className="is-ghost" onClick={onClose}>{t('取消')}</button>
                <button type="button" className="is-primary" disabled={!vm || picked.size === 0 || busy} onClick={() => void take()}>
                    {picked.size ? t('取回 {n} 个', {n: picked.size}) : t('取回')}
                </button>
            </div>
        </Shell>
    );
};

/* ---- 存储空间 ------------------------------------------------------------- */

export const StorageDialog: React.FC<{onClose: () => void}> = ({onClose}) => {
    const [report, setReport] = useState<UsageReport | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [arming, setArming] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [quota, setQuota] = useState<{usage: number; quota: number} | null>(null);

    const load = (): void => {
        void historyUsage().then(setReport, e => setError(e instanceof Error ? e.message : String(e)));
        void navigator.storage?.estimate?.().then(e => {
            if (e?.quota) setQuota({usage: e.usage ?? 0, quota: e.quota});
        }).catch(() => undefined);
    };
    useEffect(load, []);

    const current = projectKey();
    const act = async (work: () => Promise<unknown>, done: string): Promise<void> => {
        setBusy(true);
        try {
            await work();
            toast.success(done);
            setArming(null);
            load();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Shell title={t('版本历史占用的空间')} width={460} onClose={onClose}>
            <div className="ghist-dlg-total">
                <b>{report ? formatBytes(report.total) : '…'}</b>
                <span>{quota ? t('此网站共占用 {used}，浏览器上限约为 {quota}',
                    {used: formatBytes(quota.usage), quota: formatBytes(quota.quota)}) : t('均存储在此设备的浏览器中')}</span>
            </div>
            <div className="ghist-dlg-list is-tall">
                {error ? <p className="ghist-dlg-empty">{error}</p> : !report ? <p className="ghist-dlg-empty">{t('正在统计…')}</p> :
                    report.projects.length === 0 ? <p className="ghist-dlg-empty">{t('暂无已保存的版本')}</p> :
                        report.projects.map(p => (
                            <div key={p.key} className="ghist-dlg-row is-project">
                                <span className="ghist-dlg-name">
                                    {p.name}
                                    {p.key === current ? <i className="ghist-dlg-tag">{t('当前作品')}</i> : null}
                                </span>
                                <span className="ghist-dlg-hint2">
                                    {t('{n} 个版本', {n: p.count})} · {formatBytes(p.bytes)} · {new Date(p.lastAt).toLocaleDateString()}
                                </span>
                                <button type="button" disabled={busy}
                                    className={`ghist-dlg-del${arming === p.key ? ' is-armed' : ''}`}
                                    onClick={() => (arming === p.key ?
                                        void act(() => deleteProjectHistory(p.key), t('已删除「{name}」的全部版本', {name: p.name})) :
                                        setArming(p.key))}
                                >
                                    {arming === p.key ? t('确定删除') : t('全部删除')}
                                </button>
                            </div>
                        ))}
            </div>
            <div className="name-dialog-foot">
                <button type="button" className={`is-ghost ghist-dlg-clear${arming === '*auto' ? ' is-armed' : ''}`} disabled={busy}
                    onClick={() => (arming === '*auto' ?
                        void act(async () => {
                            const n = await clearAutoVersionsEverywhere();
                            return n;
                        }, t('已清理所有作品的自动版本')) : setArming('*auto'))}
                >
                    {arming === '*auto' ? t('确定清理（手动保存和已标星的版本将保留）') : t('清理所有作品的自动版本')}
                </button>
                <span className="ghist-spacer" />
                <button type="button" className="is-primary" onClick={onClose}>{t('完成')}</button>
            </div>
        </Shell>
    );
};
