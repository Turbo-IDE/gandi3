/*
 * 音源设置。
 *
 * 原来这一摊挤在走带条那个 243px 宽的溢出菜单里：一个下拉、一行状态、一个开关。
 * 加上"自己传库"和"每条轨道用哪个库"之后那里彻底不够了 —— 一份库要显示名字、
 * 体积、音色数、下载状态，还要能设成默认、改名、删除，那是一张表格不是一行。
 *
 * 所以独立成对话框。走带条那边只留一个入口。
 *
 * ## 这个界面在回答三个问题
 *
 * 1. **现在整首曲子默认用哪个库** —— 顶上那一栏。没钉库的轨道全跟着它。
 * 2. **我手上有哪些库** —— 中间那张表。出厂的和自己传的排在一起，因为对用户
 *    来说它们是同一类东西；区别只在"能不能删"。
 * 3. **怎么再加一个** —— 底下那个按钮。
 *
 * "这条轨用哪个库"**不在这里**，在乐器选择器里（`ui/TrackList.tsx`）——
 * 那是编曲时每条轨各自的事，放进全局设置里就得先选轨再设置，绕一圈。
 */

import React, {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {toast} from '@/ui/toast';
import {
    SOUNDFONT_SOURCES, addUserBank, listUserBanks, loadSoundfont, percussionHqEnabled,
    percussionHqState, removeUserBank, renameUserBank, setPercussionHqEnabled,
    setSoundfontSource, soundfontSource, soundfontState, subscribePercussionHq,
    subscribeSoundfont, userBankSource, type SoundfontSource, type UserBank
} from '../audio/soundfont';
import {disposePlayers} from '../audio/graph';
import {Btn, Toggle} from './bits';
import {Icon} from './icons';
import './css/soundfont.css';
import {t} from '@/i18n';

const mb = (n: number): string => `${(n / 1048576).toFixed(1)} MB`;

/** 一行库。出厂的和自己传的用同一个长相，区别只在右边那几个按钮。 */
interface Row {
    id: string;
    name: string;
    /** 一句话说明它是什么。出厂的写在来源表里，自己传的按内容拼。 */
    hint: string;
    bytes: number;
    licence: string;
    /** 自己传的才有，用来给删除和改名。 */
    mine?: UserBank;
    /** 不下载的那一项（Scratch 出厂采样）。 */
    builtin?: boolean;
}

const SoundfontDialog: React.FC<{onClose: () => void}> = ({onClose}) => {
    const sf = useSyncExternalStore(subscribeSoundfont, soundfontState);
    const hq = useSyncExternalStore(subscribePercussionHq, percussionHqState);
    const [current, setCurrent] = useState(() => soundfontSource().id);
    const [hqOn, setHqOn] = useState(percussionHqEnabled);
    const [myBanks, setMyBanks] = useState<UserBank[]>([]);
    const [busy, setBusy] = useState(false);
    const [renaming, setRenaming] = useState<UserBank | null>(null);
    const [renameValue, setRenameValue] = useState('');

    const refresh = useCallback(async () => {
        setMyBanks(await listUserBanks());
    }, []);
    useEffect(() => {
        void refresh();
        void loadSoundfont().then(() => setCurrent(soundfontSource().id));
    }, [refresh]);

    useEffect(() => {
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [onClose]);

    /**
     * 设成默认。
     *
     * 三步缺一不可：换来源、**清掉按乐器缓存的播放器**（它们连着旧引擎，不清的话
     * 要等下一次冷启动才生效，表现成"选了没反应"）、然后立刻开始加载，别等到
     * 第一个音符才下载。
     */
    const useAsDefault = useCallback((next: string | SoundfontSource) => {
        setSoundfontSource(next);
        disposePlayers();
        setCurrent(soundfontSource().id);
        void loadSoundfont();
    }, []);

    const onAdd = useCallback(async (file: File) => {
        setBusy(true);
        try {
            const added = await addUserBank(file);
            await refresh();
            toast.success(t('已添加「{name}」，共 {presets} 个音色', {name: added.name, presets: added.presets}));
        } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    }, [refresh]);

    const onRemove = useCallback(async (b: UserBank) => {
        setBusy(true);
        try {
            await removeUserBank(b.id);
            await refresh();
            disposePlayers();
            setCurrent(soundfontSource().id);
            void loadSoundfont();
            toast.info(t('已删除「{name}」', {name: b.name}));
        } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    }, [refresh]);

    const openRename = useCallback((b: UserBank) => {
        setRenaming(b);
        setRenameValue(b.name);
    }, []);

    const onRename = useCallback(async () => {
        const bank = renaming;
        const next = renameValue.trim();
        if (!bank || !next || next === bank.name) {
            setRenaming(null);
            return;
        }
        setBusy(true);
        try {
            await renameUserBank(bank.id, next);
            await refresh();
            setCurrent(soundfontSource().id);
            setRenaming(null);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    }, [refresh, renameValue, renaming]);

    const rows: Row[] = [
        ...SOUNDFONT_SOURCES.map(s => ({
            id: s.id, name: t(s.name), hint: t(s.hint), bytes: s.bytes,
            licence: t(s.licence), builtin: s.builtin
        })),
        ...myBanks.map(b => ({
            id: b.id,
            name: b.name,
            hint: t('{presets} 个音色', {presets: b.presets})
                + `${b.drumKits ? t('，{drumKits} 套鼓组', {drumKits: b.drumKits}) : t('，没有鼓组')}`
                + `${b.lossless ? t('，采样未压缩') : ''}`,
            bytes: b.bytes,
            licence: b.fileName,
            mine: b
        }))
    ];

    return (
        <div className="s2-sfd-backdrop" onMouseDown={onClose}>
            <div
                className="s2-sfd"
                role="dialog"
                aria-label={t('音源设置')}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="s2-sfd-head">
                    <span>{t('音源')}</span>
                    <Btn icon="close" size="sm" title={t('关闭')} onClick={onClose} />
                </div>

                <div className="s2-sfd-body">
                    {/*
                      * 当前默认。
                      *
                      * 单独拎到最上面而不是在表里打个勾：它是这个界面里唯一
                      * 会影响整首曲子的设置，用户进来第一眼要看见的就是它。
                      */}
                    <div className="s2-sfd-now">
                        <div className="s2-sfd-now-label">{t('默认音色库')}</div>
                        <div className="s2-sfd-now-name">
                            {(() => {
                                const hit = SOUNDFONT_SOURCES.find(s => s.id === current);
                                return hit
                                    ? t(hit.name)
                                    : myBanks.find(b => b.id === current)?.name ?? current;
                            })()}
                        </div>
                        <div className="s2-sfd-now-state">
                            {sf.status === 'loading'
                                ? t('下载中 {p} / {p2}', {p: mb(sf.loaded), p2: mb(sf.total)})
                                : sf.status === 'ready'
                                    ? (sf.fromCache ? t('已就绪（本地缓存）') : t('已就绪'))
                                    : sf.status === 'fallback'
                                        ? (sf.reason ?? t('加载失败'))
                                        : t('未加载')}
                        </div>
                        {sf.status === 'loading' ? (
                            <div className="s2-sfd-bar">
                                <div style={{width: `${Math.round(sf.progress * 100)}%`}} />
                            </div>
                        ) : null}
                        <div className="s2-sfd-now-hq">
                            <Toggle
                                on={hqOn}
                                onChange={on => {
                                    setPercussionHqEnabled(on);
                                    setHqOn(percussionHqEnabled());
                                }}
                                label={t('无损打击乐')}
                                disabled={hq.status === 'redundant' || sf.status === 'fallback'}
                            />
                            <span className="s2-sfd-hq-note">
                                {hq.status === 'redundant'
                                    ? t('库本身已无损')
                                    : hq.status === 'loading'
                                        ? t('下载中 {p}%', {p: Math.round(hq.progress * 100)})
                                        : hq.status === 'failed'
                                            ? (hq.reason ?? t('下载失败'))
                                            : hqOn ? '' : '+21.7 MB'}
                            </span>
                        </div>
                    </div>

                    <div className="s2-sfd-list">
                        {rows.map(r => (
                            <div
                                key={r.id}
                                className={`s2-sfd-row${r.id === current ? ' is-on' : ''}`}
                            >
                                <div className="s2-sfd-row-main">
                                    <div className="s2-sfd-row-top">
                                        <span className="s2-sfd-row-name">{r.name}</span>
                                        {r.mine ? (
                                            <span className="s2-sfd-tag">{t('我的')}</span>
                                        ) : null}
                                        {r.id === current ? (
                                            <span className="s2-sfd-tag is-on">{t('默认')}</span>
                                        ) : null}
                                    </div>
                                    <div className="s2-sfd-row-hint">
                                        {r.builtin ? r.hint : `${mb(r.bytes)}　${r.hint}`}
                                    </div>
                                    <div className="s2-sfd-row-licence" title={r.licence}>
                                        {r.licence}
                                    </div>
                                </div>
                                <div className="s2-sfd-row-acts">
                                    {r.id === current ? null : (
                                        <Btn
                                            size="sm"
                                            disabled={busy}
                                            onClick={() => useAsDefault(
                                                r.mine ? userBankSource(r.mine) : r.id)}
                                        >{t('设为默认')}</Btn>
                                    )}
                                    {r.mine ? (
                                        <>
                                            <Btn
                                                icon="pencil"
                                                size="sm"
                                                title={t('改名')}
                                                disabled={busy}
                                                onClick={() => openRename(r.mine!)}
                                            />
                                            <Btn
                                                icon="trash"
                                                size="sm"
                                                variant="danger"
                                                title={t('删除')}
                                                disabled={busy}
                                                onClick={() => void onRemove(r.mine!)}
                                            />
                                        </>
                                    ) : null}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="s2-sfd-foot">
                    {/*
                      * 用盖在按钮上的透明 `<input type="file">`，不用 ref.click()
                      * —— 后者在 Safari 上会被当成"不是用户手势触发的"而拦掉。
                      */}
                    <label className={`s2-btn s2-sfd-add${busy ? ' is-disabled' : ''}`}>
                        <Icon name="upload" size={16} />
                        <span>{busy ? t('处理中…') : t('添加音色库')}</span>
                        <input
                            type="file"
                            accept=".sf2,.sf3,.dls,.sfogg"
                            disabled={busy}
                            onChange={e => {
                                const file = e.currentTarget.files?.[0];
                                /* 清空 value：同一个文件再选一次也要能触发 change。 */
                                e.currentTarget.value = '';
                                if (file) {
                                    void onAdd(file);
                                }
                            }}
                        />
                    </label>
                    <span className="s2-sfd-foot-note">
                        {t('.sf2 / .sf3 / .dls，保存在本机')}
                    </span>
                </div>
            </div>
            {renaming ? (
                <div className="s2-sfd-rename-backdrop" onMouseDown={() => {
                    if (!busy) {
                        setRenaming(null);
                    }
                }}>
                    <div
                        className="s2-sfd-rename"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="s2-sfd-rename-title"
                        onMouseDown={e => e.stopPropagation()}
                    >
                        <div id="s2-sfd-rename-title" className="s2-sfd-rename-title">
                            {t('请输入名称')}
                        </div>
                        <input
                            className="s2-input s2-sfd-rename-input"
                            autoFocus
                            value={renameValue}
                            aria-label={t('声音库名称')}
                            onChange={e => setRenameValue(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void onRename();
                                } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setRenaming(null);
                                }
                            }}
                        />
                        <div className="s2-sfd-rename-actions">
                            <Btn size="sm" disabled={busy} onClick={() => setRenaming(null)}>{t('取消')}</Btn>
                            <Btn size="sm" variant="primary" disabled={busy} onClick={() => void onRename()}>
                                {t('确定')}
                            </Btn>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
};

export default SoundfontDialog;
