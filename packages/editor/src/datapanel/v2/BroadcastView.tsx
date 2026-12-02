/**
 * 「广播」页：每条广播一行，列是发送积木数、接收脚本数、最近 10 秒发了几次、累计、上次发送；
 * 行尾一颗「发送」，从面板直接发一次。选中一行，右边的详情栏列出次数、发送方和接收方，点一行跳到积木。
 * 详情栏和「变量」「角色」页同宽、同一个开关，换页、换选中时左边的表不跳。
 *
 * 作品跑起来时广播一秒能发上千次：表本身只在广播名单变了时重画，每一行自己按节拍读它那几个数，
 * 拼成一串比较，没变的行不重画。整张表一拍一画时主线程忙到滚轮都跟不上（编辑器的滚轮监听不是 passive）。
 *
 * 没有发送方或没有接收方的广播标出来：那多半是拼错了名字或者删漏了。
 */
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {t} from '@/i18n';
import {useDockOptional} from '@/dock/DockContext';
import {jumpToBlock} from '@/search/jump';
import {fileOfBlock} from '@/files/codeFiles';
import {toast} from '@/ui/toast';
import {engine} from '@/vm/engine';
import {fmtCount} from '../summary';
import {useTicked} from '../tick';
import {barsOf, firedOf, recentOf, resetCounts, scanBroadcasts, sendBroadcast, startCounting, type BlockAt, type Broadcast} from './broadcasts';
import {Icon, type IconName} from './icons';
import {useUi} from './ui';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const fmtAgo = (ms: number): string => (ms < 1000 ? t('刚刚') : ms < 60000 ? t('{n} 秒前', {n: Math.floor(ms / 1000)}) : t('{n} 分前', {n: Math.floor(ms / 60000)}));

/** 一行的活数据拼成一串：近 10 秒每秒几次、累计、上次发送（「刚刚」「N 秒前」按整秒变）。 */
const liveSig = (key: string): string => {
    const f = firedOf(key);
    if (!f) {
        return '';
    }
    const ago = performance.now() - f.lastAt;
    const when = ago < 1000 ? 'now' : ago < 60000 ? String(Math.floor(ago / 1000)) : `m${Math.floor(ago / 60000)}`;
    return `${barsOf(f).join(',')}|${f.total}|${when}`;
};

const Bars: React.FC<{bars: number[]; tall?: number}> = ({bars, tall = 14}) => {
    const max = Math.max(1, ...bars);
    return (
        <span className="gdp2-bars" aria-hidden="true">
            {bars.map((n, i) => <i key={i} className={n ? 'is-on' : ''} style={{height: `${Math.max(1, Math.round(tall * n / max))}px`}} />)}
        </span>
    );
};

const lonelyTag = (b: Broadcast): React.ReactNode => (b.senders.length === 0 || b.receivers.length === 0
    ? <span className="gdp2-tag is-warn">{b.receivers.length === 0 ? t('无人接收') : t('无人发送')}</span>
    : null);

const BroadcastRow = React.memo(({b, selected, onSelect}: {b: Broadcast; selected: boolean; onSelect: (key: string) => void}) => {
    useTicked(() => liveSig(b.key), [b.key]);
    const f = firedOf(b.key);
    const recent = f ? recentOf(f) : 0;
    const now = performance.now();
    return (
        <div className={`gdp2-brow${selected ? ' is-selected' : ''}`} onMouseDown={() => onSelect(b.key)}>
            <span className="gdp2-bname">
                <span className="gdp2-btext">{b.name}</span>
                {lonelyTag(b)}
            </span>
            <span className={`is-right is-num${b.senders.length === 0 ? ' gdp2-dim' : ''}`}>{b.senders.length}</span>
            <span className={`is-right is-num${b.receivers.length === 0 ? ' gdp2-dim' : ''}`}>{b.receivers.length}</span>
            <span className="gdp2-recent">
                <Bars bars={barsOf(f)} />
                <span className={`is-num${recent ? ' is-live' : ' gdp2-dim'}`}>{recent ? fmtCount(recent) : '—'}</span>
            </span>
            <span className={`is-right is-num${f ? '' : ' gdp2-dim'}`}>{f ? fmtCount(f.total) : '—'}</span>
            <span className={f && now - f.lastAt < 1000 ? 'is-live' : 'gdp2-dim'}>{f ? fmtAgo(now - f.lastAt) : '—'}</span>
            <span>
                <button
                    className="gdp2-btn is-small"
                    onMouseDown={e => e.stopPropagation()}
                    onClick={() => sendBroadcast(b.name)}
                    title={t('像「广播」积木一样发一次')}
                >{t('发送')}</button>
            </span>
        </div>
    );
});

/** 右边的详情栏：这条广播的次数，以及谁发送、谁接收。 */
const BroadcastDetail: React.FC<{b: Broadcast}> = ({b}) => {
    useTicked(() => liveSig(b.key), [b.key]);
    const dock = useDockOptional();
    const f = firedOf(b.key);
    const now = performance.now();
    const go = async (at: BlockAt): Promise<void> => {
        if (!dock || at.sceneName !== null) {
            return;
        }
        if (!await jumpToBlock(at.targetId, at.blockId, fileOfBlock(at.targetId, at.blockId), dock)) {
            toast.warn(t('无法定位到这块积木'));
        }
    };
    const refs = (title: string, icon: IconName, items: BlockAt[], none: string): React.ReactNode => (
        <section className="gdp2-sec">
            <header>
                <Icon name={icon} size={14} />
                <h4>{title}</h4>
                <span className="gdp2-dim">{items.length}</span>
            </header>
            {items.length === 0 ? <p className="gdp2-note is-warn">{none}</p> : (
                <div className="gdp2-brefs">
                    {items.map(at => (
                        <button
                            key={`${at.targetId}/${at.blockId}`}
                            className="gdp2-brefrow"
                            disabled={at.sceneName !== null}
                            onClick={() => void go(at)}
                            title={at.sceneName !== null ? t('在场景「{name}」中，切换到该场景后可跳转', {name: at.sceneName}) : t('跳到积木')}
                        >
                            <span className="gdp2-brefwho">{at.who || t('舞台')}</span>
                            {at.sceneName !== null ? <span className="gdp2-dim">{at.sceneName}</span> : null}
                            <Icon name="chevronRight" size={13} />
                        </button>
                    ))}
                </div>
            )}
        </section>
    );
    return (
        <div className="gdp2-inspector">
            <div className="gdp2-ihead">
                <div className="gdp2-ititle">
                    <div className="gdp2-ititle-row">
                        <Icon name="broadcast" size={15} />
                        <h3>{b.name}</h3>
                    </div>
                    {lonelyTag(b) ? <div className="gdp2-isub">{lonelyTag(b)}</div> : null}
                </div>
                <div className="gdp2-iactions">
                    <button className="gdp2-btn is-small" onClick={() => sendBroadcast(b.name)} title={t('像「广播」积木一样发一次')}>
                        <Icon name="send" size={13} />
                        <span>{t('发送')}</span>
                    </button>
                </div>
            </div>
            <div className="gdp2-ibody">
                <section className="gdp2-sec">
                    <header>
                        <Icon name="activity" size={14} />
                        <h4>{t('次数')}</h4>
                    </header>
                    <div className="gdp2-bstat">
                        <Bars bars={barsOf(f)} tall={28} />
                    </div>
                    <div className="gdp2-fields">
                        <div className="gdp2-field">
                            <span className="gdp2-flabel">{t('近 10 秒')}</span>
                            <span className="gdp2-fval">{f ? fmtCount(recentOf(f)) : '—'}</span>
                        </div>
                        <div className="gdp2-field">
                            <span className="gdp2-flabel">{t('累计')}</span>
                            <span className="gdp2-fval">{f ? fmtCount(f.total) : '—'}</span>
                        </div>
                        <div className="gdp2-field">
                            <span className="gdp2-flabel">{t('上次发送')}</span>
                            <span className={`gdp2-fval${f && now - f.lastAt < 1000 ? ' is-live' : ''}`}>{f ? fmtAgo(now - f.lastAt) : '—'}</span>
                        </div>
                    </div>
                </section>
                {refs(t('发送方'), 'send', b.senders, t('没有积木发送这条广播'))}
                {refs(t('接收方'), 'inbox', b.receivers, t('没有脚本接收这条广播'))}
            </div>
        </div>
    );
};

const BroadcastView: React.FC<{query: string; width: number}> = ({query, width}) => {
    const ui = useUi();
    const [list, setList] = useState<Broadcast[]>(() => scanBroadcasts());
    const [selected, setSelected] = useState<string | null>(null);
    useEffect(() => {
        const stop = startCounting();
        const vm = engine.vm as Any;
        const rescan = (): void => setList(scanBroadcasts());
        vm?.on?.('workspaceUpdate', rescan);
        vm?.runtime?.on?.('PROJECT_CHANGED', rescan);
        vm?.runtime?.on?.('PROJECT_LOADED', rescan);
        return () => {
            stop();
            vm?.off?.('workspaceUpdate', rescan);
            vm?.runtime?.off?.('PROJECT_CHANGED', rescan);
            vm?.runtime?.off?.('PROJECT_LOADED', rescan);
        };
    }, []);
    const q = query.trim().toLowerCase();
    const shown = useMemo(() => (q ? list.filter(b => b.name.toLowerCase().includes(q)) : list), [list, q]);
    // 没选过就选第一条，详情栏不空着
    const chosen = shown.find(b => b.key === selected) ?? shown[0] ?? null;
    const detail = ui.layout.detail;
    const panePx = Math.max(280, Math.min(ui.layout.inspectorPx, width - 420));
    const onSelect = useCallback((key: string) => setSelected(key), []);
    return (
        <div className="gdp2-bcast" style={{gridTemplateColumns: detail ? `minmax(0, 1fr) 1px ${panePx}px` : 'minmax(0, 1fr)'}}>
            <div className="gdp2-btable">
                <div className="gdp2-bbar">
                    <span>{t('{n} 条广播', {n: fmtCount(list.length)})}</span>
                    <span className="gdp2-dim">{t('次数从打开这一页时开始数')}</span>
                    <span className="gdp2-spacer" />
                    <button
                        className="gdp2-btn is-small"
                        onClick={() => {
                            resetCounts();
                            // 行是 memo 的、只看自己的数：清零后下一拍各自读到空，这里不用整表重画
                        }}
                    >
                        <Icon name="reset" size={13} />
                        <span>{t('次数清零')}</span>
                    </button>
                </div>
                <div className="gdp2-brow is-head">
                    <span>{t('广播')}</span>
                    <span className="is-right">{t('发送')}</span>
                    <span className="is-right">{t('接收')}</span>
                    <span className="is-right">{t('近 10 秒')}</span>
                    <span className="is-right">{t('累计')}</span>
                    <span>{t('上次发送')}</span>
                    <span />
                </div>
                <div className="gdp2-bbody">
                    {shown.length === 0
                        ? <div className="gdp2-empty">{q ? t('没有符合条件的项') : t('作品里还没有广播')}</div>
                        : shown.map(b => <BroadcastRow key={b.key} b={b} selected={chosen?.key === b.key} onSelect={onSelect} />)}
                </div>
            </div>
            {detail ? (
                <>
                    <div className="gdp2-vline" />
                    {chosen ? <BroadcastDetail b={chosen} /> : <div className="gdp2-empty">{t('作品里还没有广播')}</div>}
                </>
            ) : null}
        </div>
    );
};

export default BroadcastView;
