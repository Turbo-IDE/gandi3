/**
 * 详情栏没选中东西时的样子：作品数据的概览。
 *
 * 详情栏是常驻的一栏（开关由用户决定），所以不能空着一大片写「在左侧选择一项」。这里放的是
 * 打开面板时最想先知道的几件事：有几项、哪些正在变、哪些值不对、哪些没人用、星标的那几项，
 * 每一项点一下就在表里选中它。
 */
import React from 'react';
import {t} from '@/i18n';
import type {Entry, Structure} from '../model';
import {entryTitle, fmtCount, summaryKey, summaryOf} from '../summary';
import {useDataPanelState} from '../store';
import {useTicked} from '../tick';
import {activityOf, LIVE_MS} from './activity';
import {oddOf, revealEntry} from './VarTable';
import {refCountOf} from './refIndex';
import {Icon, type IconName} from './icons';
import {setUi, useUi} from './ui';

const MAX = 6;

const ItemRow: React.FC<{entry: Entry; structure: Structure; note?: string}> = ({entry, structure, note}) => {
    const key = useTicked(() => summaryKey(summaryOf(entry)), [entry]);
    const text = key.split('\u0000')[1];
    return (
        <button className="gdp2-ovrow" onClick={() => revealEntry(structure, entry.key)} title={note ?? entry.name}>
            <span className="gdp2-ovname">{entryTitle(entry)}</span>
            <span className="gdp2-ovval">{note ?? text}</span>
        </button>
    );
};

const Block: React.FC<{icon: IconName; title: string; count: number; action?: React.ReactNode; tone?: string; children?: React.ReactNode}> = ({icon, title, count, action, tone, children}) => (
    <section className={`gdp2-ovsec${tone ? ` is-${tone}` : ''}`}>
        <header>
            <Icon name={icon} size={14} />
            <h4>{title}</h4>
            <span className="gdp2-count">{fmtCount(count)}</span>
            <span className="gdp2-spacer" />
            {action}
        </header>
        {children}
    </section>
);

const Overview: React.FC<{structure: Structure; kind: 'var' | 'list'}> = ({structure, kind}) => {
    const st = useDataPanelState();
    const ui = useUi();
    const all = [...structure.byKey.values()].filter(e => (kind === 'list' ? e.kind === 'list' : e.kind === 'var'));
    // 名单按节拍对：拼成一串比，没变就不重画
    const sig = useTicked(() => {
        const now = performance.now();
        const live = all.filter(e => {
            const a = activityOf(e.key);
            return a && a.changedAt > 0 && now - a.changedAt < LIVE_MS;
        }).sort((a, b) => (activityOf(b.key)?.changedAt ?? 0) - (activityOf(a.key)?.changedAt ?? 0));
        const odd = all.filter(e => oddOf(e));
        return `${live.map(e => e.key).join('\u0001')}\u0002${odd.map(e => e.key).join('\u0001')}`;
    }, [structure, kind]);
    const [liveKeys, oddKeys] = sig.split('\u0002').map(x => (x ? x.split('\u0001') : []));
    const live = liveKeys.map(k => structure.byKey.get(k)).filter((e): e is Entry => !!e);
    const odd = oddKeys.map(k => structure.byKey.get(k)).filter((e): e is Entry => !!e);
    const unused = all.filter(e => {
        const c = refCountOf(e.varId);
        return c.reads + c.writes === 0;
    });
    const starred = st.pins.map(k => structure.byKey.get(k)).filter((e): e is Entry => !!e && all.includes(e));
    const showOnly = (f: 'live' | 'odd' | 'unused' | 'starred') => (
        <button className="gdp2-link" onClick={() => setUi({filters: new Set([f])})}>{t('只看这些')}</button>
    );
    const groups = new Set(all.map(e => (e.scope === 'local' ? e.ownerName : e.scope))).size;
    return (
        <div className="gdp2-overview">
            <div className="gdp2-ovhead">
                <h3>{t('概览')}</h3>
                <p>{t('{n} 项，分布在 {g} 处', {n: fmtCount(all.length), g: fmtCount(groups)})}</p>
            </div>
            <Block icon="star" title={t('星标')} count={starred.length}>
                {starred.length
                    ? starred.slice(0, MAX).map(e => <ItemRow key={e.key} entry={e} structure={structure} />)
                    : <p className="gdp2-note">{t('点一项右侧的星标，把要盯着看的变量置顶到最上面。')}</p>}
            </Block>
            <Block icon="activity" title={t('正在变化')} count={live.length} action={live.length ? showOnly('live') : null}>
                {live.slice(0, MAX).map(e => <ItemRow key={e.key} entry={e} structure={structure} />)}
            </Block>
            {kind === 'var' ? (
                <Block icon="alert" title={t('异常值')} count={odd.length} tone={odd.length ? 'warn' : undefined} action={odd.length ? showOnly('odd') : null}>
                    {odd.slice(0, MAX).map(e => <ItemRow key={e.key} entry={e} structure={structure} />)}
                </Block>
            ) : null}
            <Block icon="ban" title={t('未使用')} count={unused.length} action={unused.length ? showOnly('unused') : null}>
                {unused.length ? <p className="gdp2-note">{t('没有积木读写它们。筛选出来后可以全选删除。')}</p> : null}
            </Block>
            {ui.filters.size ? null : <p className="gdp2-note gdp2-ovtip">{t('选中一项查看它的值、改动记录和引用。')}</p>}
        </div>
    );
};

export default Overview;
