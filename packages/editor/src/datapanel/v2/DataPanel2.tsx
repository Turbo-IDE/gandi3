/**
 * 「数据」面板：顶上一条工具栏（变量 / 列表 / 克隆体 / 广播四页、搜索、筛选、快照、视图、详情栏开关），
 * 下面是这一页的内容。
 *
 * 版面不跟着选择变：
 * - 变量页是「表（或卡片、多栏）+ 详情栏」。详情栏是常驻的一栏，宽度固定（用户拖、记在本机），
 *   开关由用户决定；选中什么只换详情栏里的内容，左边的卡片不会因为右边弹出来而重排。没选中时
 *   详情栏里是概览。
 * - 列表页是「左边列表名 + 右边列表内容」两栏，列表要的地方大，单独一页。
 *
 * 开销照旧：面板挂着才订阅和采样，值每 100ms 读一次，看值的筛选每半秒重算一次。
 */
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {t, tm} from '@/i18n';
import {engine} from '@/vm/engine';
import {AnchorPop, popRect, type PopRect} from '@/ui/AnchorPop';
import {structureSnapshot, subscribeStructure, type Entry, type Structure} from '../model';
import {getDataPanelState, onRevealRequest, select, setQuery, syncProject, takeReveal, useDataPanelState} from '../store';
import {useTicked} from '../tick';
import {fmtCount} from '../summary';
import VarTable, {COL_TITLES, countAll, revealEntry} from './VarTable';
import Inspector from './Inspector';
import Overview from './Overview';
import TargetsView from './TargetsView';
import {editingTargets} from '../model';
import BroadcastView from './BroadcastView';
import {startActivity, trackStructure} from './activity';
import {BatchBar, CategoryPop} from './actions';
import {clearSnapshot, snapshotNow, takeSnapshot, useSnapshot} from './snapshot';
import {scanBroadcasts} from './broadcasts';
import {Icon, type IconName} from './icons';
import {
    getUi, resetLayout, setLayout, setUi, toggleColumn, toggleFilter, useUi, type ColId, type Filter, type Rules, type Tab, type View
} from './ui';
import '../datapanel.css';
import './v2.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PANE_MIN = 280;
const MAIN_MIN = 320;
/** 比这窄就一次只放一栏：选中一项进详情，「返回」回表格。 */
const NARROW = 620;

const FILTERS: {id: Filter; label: string; hint: string; icon: IconName; vars?: boolean}[] = [
    {id: 'starred', label: tm('只看星标'), hint: '', icon: 'star'},
    {id: 'live', label: tm('正在变化'), hint: tm('最近 3 秒内变过'), icon: 'activity'},
    {id: 'odd', label: tm('异常值'), hint: tm('NaN、无穷大、计算误差留下的极小数'), icon: 'alert', vars: true},
    {id: 'unused', label: tm('未使用'), hint: tm('没有积木读写'), icon: 'ban'},
    {id: 'cloud', label: tm('只看云变量'), hint: '', icon: 'cloud', vars: true}
];

const COLS: ColId[] = ['spark', 'changed', 'refs', 'owner', 'snap'];
const COL_ICON: Record<ColId, IconName> = {value: 'equals', spark: 'activity', changed: 'clock', refs: 'link', owner: 'sprite', snap: 'camera'};

const VIEWS: {id: View; label: string; icon: IconName}[] = [
    {id: 'table', label: tm('表格'), icon: 'table'},
    {id: 'cards', label: tm('卡片'), icon: 'cards'},
    {id: 'sheet', label: tm('多栏'), icon: 'sheet'}
];

const TABS: {id: Tab; label: string; icon: IconName}[] = [
    {id: 'vars', label: tm('变量'), icon: 'variable'},
    {id: 'lists', label: tm('列表'), icon: 'list'},
    {id: 'targets', label: tm('角色'), icon: 'sprite'},
    {id: 'broadcasts', label: tm('广播'), icon: 'broadcast'}
];

const clockOf = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, {hour12: false});

const Check: React.FC<{on: boolean; label: string; hint?: string; count?: number; icon?: IconName; disabled?: boolean; onClick: () => void}> = ({on, label, hint, count, icon, disabled, onClick}) => (
    <button className={`gdp2-mrow${on ? ' is-on' : ''}`} role="menuitemcheckbox" aria-checked={on} disabled={disabled} onClick={onClick}>
        <span className="gdp2-mcheck" aria-hidden="true" />
        {icon ? <Icon name={icon} size={14} /> : null}
        <span className="gdp2-mlabel">
            {label}
            {hint ? <span className="gdp2-mhint">{hint}</span> : null}
        </span>
        {count !== undefined ? <span className="gdp2-mcount">{fmtCount(count)}</span> : null}
    </button>
);

const Seg: React.FC<{value: string; options: {id: string; label: string}[]; onPick: (id: string) => void}> = ({value, options, onPick}) => (
    <div className="gdp2-seg" role="radiogroup">
        {options.map(o => (
            <button key={o.id} role="radio" aria-checked={value === o.id} className={value === o.id ? 'is-on' : ''} onClick={() => onPick(o.id)}>{o.label}</button>
        ))}
    </div>
);

type PopKind = 'filter' | 'view' | 'snap';

const isList = (e: Entry | undefined | null): boolean => e?.kind === 'list';

/** 第一个列表（列表页没选东西时默认看它）。 */
const firstList = (s: Structure): string | null => {
    for (const g of s.groups) {
        const e = g.entries.find(x => x.kind === 'list');
        if (e) {
            return e.key;
        }
    }
    return null;
};

/** 换页：记下这一页选的那一项，换回另一页上次选的。 */
const switchTab = (tab: Tab): void => {
    const ui = getUi();
    if (ui.tab === tab) {
        return;
    }
    const lastSel = {...ui.lastSel, [ui.tab]: getDataPanelState().selected};
    setUi({tab, lastSel, checked: new Set(), filters: new Set()});
    select(lastSel[tab] ?? null);
};

const DataPanel2: React.FC = () => {
    const structure = useSyncExternalStore(subscribeStructure, structureSnapshot, structureSnapshot);
    const st = useDataPanelState();
    const ui = useUi();
    const layout = ui.layout;
    const snap = useSnapshot();
    const root = useRef<HTMLDivElement>(null);
    const search = useRef<HTMLInputElement>(null);
    const [size, setSize] = useState({w: 1000, h: 700});
    const [narrowDetail, setNarrowDetail] = useState(false);
    const [pop, setPop] = useState<{kind: PopKind; anchor: PopRect; opener: Element} | null>(null);

    useLayoutEffect(() => {
        const el = root.current;
        if (!el) {
            return;
        }
        const measure = (): void => setSize({w: el.clientWidth, h: el.clientHeight});
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        measure();
        return () => ro.disconnect();
    }, []);

    useEffect(() => {
        syncProject();
        const rt = (engine.vm as Any)?.runtime;
        const onLoad = (): void => {
            syncProject();
            clearSnapshot();
            setUi({opened: new Set(), lastSel: {}, checked: new Set()});
        };
        rt?.on?.('PROJECT_LOADED', onLoad);
        return () => rt?.off?.('PROJECT_LOADED', onLoad);
    }, []);

    // 采样跟着面板走：挂着才采，名单变了换一份
    const first = useRef(structure);
    useEffect(() => startActivity(first.current), []);
    useEffect(() => trackStructure(structure), [structure]);

    // 别处（F3 调试信息）要求「在数据面板中查看」：换到那一页、展开所在的组、选中
    useEffect(() => {
        const apply = (): void => {
            const want = takeReveal();
            if (!want) {
                return;
            }
            const hit = [...structureSnapshot().byKey.values()].find(e => e.varId === want.variableId &&
                (want.targetId ? e.ownerId === want.targetId : e.scope !== 'local'));
            if (hit) {
                setUi({tab: hit.kind === 'list' ? 'lists' : 'vars', filters: new Set()});
                revealEntry(structureSnapshot(), hit.key);
                setNarrowDetail(true);
            }
        };
        apply();
        return onRevealRequest(apply);
    }, [structure]);

    const kind: 'var' | 'list' = ui.tab === 'lists' ? 'list' : 'var';
    const counts = useTicked(() => JSON.stringify(countAll(structure, snapshotNow(), getDataPanelState().pins, kind)), [structure, snap, kind, st.pins]);
    const n = JSON.parse(counts) as ReturnType<typeof countAll>;
    const spriteCount = useTicked(() => editingTargets().filter((tg: Any) => tg && !tg.isStage).length, [structure]);
    const broadcastCount = useMemo(() => scanBroadcasts().length, [structure]); // eslint-disable-line react-hooks/exhaustive-deps

    const picked = st.selected ? structure.byKey.get(st.selected) ?? null : null;
    // 列表页没选列表时看第一个
    useEffect(() => {
        if (ui.tab === 'lists' && !isList(picked)) {
            const k = firstList(structure);
            if (k) {
                revealEntry(structure, k);
            }
        } else if (ui.tab === 'vars' && picked && isList(picked)) {
            select(null);
        }
    }, [ui.tab, picked, structure]);

    const narrow = size.w < NARROW;
    useEffect(() => {
        if (narrow && st.selected) {
            setNarrowDetail(true);
        }
    }, [st.selected, narrow]);

    const bottom = layout.dock === 'bottom';
    const panePx = bottom
        ? Math.max(180, Math.min(layout.inspectorBottomPx, size.h - 200))
        : Math.max(PANE_MIN, Math.min(layout.inspectorPx, size.w - MAIN_MIN));
    const sidePx = Math.max(200, Math.min(layout.listSidePx, size.w - 360));

    const drag = (axis: 'x' | 'y', from: number, apply: (v: number) => void, sign: 1 | -1) => (e: React.PointerEvent): void => {
        e.preventDefault();
        const p0 = axis === 'x' ? e.clientX : e.clientY;
        const move = (ev: PointerEvent): void => apply(from + sign * ((axis === 'x' ? ev.clientX : ev.clientY) - p0));
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const openPop = (k: PopKind) => (e: React.MouseEvent): void => {
        if (pop?.kind === k) {
            setPop(null);
            return;
        }
        setPop({kind: k, anchor: popRect(e.currentTarget), opener: e.currentTarget});
    };

    const tabCount: Record<Tab, number> = {vars: n.vars, lists: n.lists, targets: spriteCount, broadcasts: broadcastCount};
    const filterDefs = FILTERS.filter(f => kind === 'var' || !f.vars);
    const activeFilters = filterDefs.filter(f => ui.filters.has(f.id)).length + (ui.filters.has('diff') ? 1 : 0);
    const dataTab = ui.tab === 'vars' || ui.tab === 'lists';

    const toolbar = (
        <div className="gdp2-bar">
            <div className="gdp2-tabs" role="tablist">
                {TABS.map(tab => (
                    <button
                        key={tab.id}
                        role="tab"
                        aria-selected={ui.tab === tab.id}
                        className={`gdp2-tab${ui.tab === tab.id ? ' is-on' : ''}`}
                        onClick={() => switchTab(tab.id)}
                    >
                        <Icon name={tab.icon} size={15} />
                        {t(tab.label)}<span className="gdp2-tabn">{fmtCount(tabCount[tab.id])}</span>
                    </button>
                ))}
            </div>
            {ui.tab !== 'targets' ? (
                <label className="gdp2-search">
                    <Icon name="search" size={14} />
                    <input
                        ref={search}
                        value={st.query}
                        placeholder={ui.tab === 'broadcasts' ? t('搜索广播') : ui.tab === 'lists' ? t('搜索列表') : t('搜索名字或值')}
                        title={ui.tab === 'vars' ? t('也可以写条件：<0、>100、=NaN、空') : undefined}
                        spellCheck={false}
                        onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Escape') {
                                setQuery('');
                            }
                        }}
                    />
                </label>
            ) : null}
            <span className="gdp2-spacer" />
            {ui.tab === 'targets' || ui.tab === 'broadcasts' ? (
                <div className="gdp2-tools">
                    <button
                        className={`gdp2-tool is-icon${layout.detail ? ' is-on' : ''}`}
                        onClick={() => setLayout({detail: !layout.detail})}
                        aria-pressed={layout.detail}
                        title={layout.detail ? t('收起详情栏') : t('显示详情栏')}
                    >
                        <Icon name="panelRight" />
                    </button>
                </div>
            ) : null}
            {dataTab ? (
                <div className="gdp2-tools">
                    <button className={`gdp2-tool${activeFilters ? ' is-on' : ''}`} onClick={openPop('filter')} aria-haspopup="menu">
                        <Icon name="filter" />
                        <span>{t('筛选')}</span>
                        {activeFilters ? <span className="gdp2-badge">{activeFilters}</span> : null}
                    </button>
                    <button
                        className={`gdp2-tool${snap ? ' is-on' : ''}`}
                        onClick={snap ? openPop('snap') : () => takeSnapshot(structureSnapshot())}
                        aria-haspopup={snap ? 'menu' : undefined}
                        title={snap ? undefined : t('记下此刻所有变量和列表的值，之后和它对比')}
                    >
                        <Icon name="camera" />
                        <span>{snap ? t('快照 {time}', {time: clockOf(snap.at)}) : t('快照')}</span>
                    </button>
                    {ui.tab === 'vars' ? (
                        <>
                            <button className="gdp2-tool" onClick={openPop('view')} aria-haspopup="menu">
                                <Icon name="layout" />
                                <span>{t('视图')}</span>
                            </button>
                            <span className="gdp2-toolsep" />
                            <button
                                className={`gdp2-tool is-icon${layout.detail ? ' is-on' : ''}`}
                                onClick={() => setLayout({detail: !layout.detail})}
                                aria-pressed={layout.detail}
                                title={layout.detail ? t('收起详情栏') : t('显示详情栏')}
                            >
                                <Icon name={bottom ? 'panelBottom' : 'panelRight'} />
                            </button>
                        </>
                    ) : null}
                </div>
            ) : null}
        </div>
    );

    const allFilters = [...filterDefs, {id: 'diff' as Filter, label: tm('与快照不同'), hint: '', icon: 'diff' as IconName}];
    const chips = dataTab && activeFilters > 0 ? (
        <div className="gdp2-chips">
            {allFilters.filter(f => ui.filters.has(f.id)).map(f => (
                <button key={f.id} className="gdp2-chip" onClick={() => toggleFilter(f.id)} title={t('取消这个筛选')}>
                    <Icon name={f.icon} size={13} />
                    {t(f.label)}<span className="gdp2-chipn">{fmtCount(n[f.id])}</span><Icon name="x" size={12} className="gdp2-chipx" />
                </button>
            ))}
            <button className="gdp2-link" onClick={() => setUi({filters: new Set()})}>{t('全部清除')}</button>
        </div>
    ) : null;

    let popBody: React.ReactNode = null;
    if (pop?.kind === 'filter') {
        popBody = (
            <div className="gdp2-menu" role="menu">
                {filterDefs.map(f => (
                    <Check key={f.id} on={ui.filters.has(f.id)} icon={f.icon} label={t(f.label)} hint={f.hint ? t(f.hint) : undefined} count={n[f.id]} onClick={() => toggleFilter(f.id)} />
                ))}
                {snap ? <Check on={ui.filters.has('diff')} icon="diff" label={t('与快照不同')} count={n.diff} onClick={() => toggleFilter('diff')} /> : null}
            </div>
        );
    } else if (pop?.kind === 'view') {
        popBody = (
            <div className="gdp2-menu" role="menu">
                <div className="gdp2-views" role="radiogroup" aria-label={t('排版')}>
                    {VIEWS.map(v => (
                        <button
                            key={v.id}
                            role="radio"
                            aria-checked={layout.view === v.id}
                            className={`gdp2-viewopt${layout.view === v.id ? ' is-on' : ''}`}
                            onClick={() => setLayout({view: v.id})}
                        >
                            <Icon name={v.icon} size={26} />
                            <span>{t(v.label)}</span>
                        </button>
                    ))}
                </div>
                <div className="gdp2-msep" />
                <div className="gdp2-mhead">{layout.view === 'table' ? t('列') : t('显示')}</div>
                {COLS.map(c => (
                    <Check
                        key={c}
                        icon={COL_ICON[c]}
                        on={!layout.hidden.includes(c)}
                        label={t(COL_TITLES[c])}
                        hint={c === 'snap' ? t('有快照时显示') : undefined}
                        onClick={() => toggleColumn(c)}
                    />
                ))}
                <Check icon="hash" on={layout.typeIcons} label={t('类型图标')} onClick={() => setLayout({typeIcons: !layout.typeIcons})} />
                {layout.view === 'table' ? <p className="gdp2-mnote">{t('拖动表头调整顺序，拖动表头右侧边缘调整宽度。')}</p> : null}
                <div className="gdp2-msep" />
                <div className="gdp2-mfield">
                    <span>{t('分组')}</span>
                    <Seg value={layout.grouping} options={[{id: 'owner', label: t('按归属')}, {id: 'flat', label: t('不分组')}]} onPick={id => setLayout({grouping: id as 'owner' | 'flat'})} />
                </div>
                {layout.view !== 'cards' ? (
                    <div className="gdp2-mfield">
                        <span>{t('行分隔')}</span>
                        <Seg value={layout.rules} options={[{id: 'lines', label: t('细线')}, {id: 'zebra', label: t('斑马纹')}, {id: 'none', label: t('无')}]} onPick={id => setLayout({rules: id as Rules})} />
                    </div>
                ) : null}
                <div className="gdp2-mfield">
                    <span>{t('行距')}</span>
                    <Seg value={layout.density} options={[{id: 'comfy', label: t('宽松')}, {id: 'compact', label: t('紧凑')}]} onPick={id => setLayout({density: id as 'comfy' | 'compact'})} />
                </div>
                <div className="gdp2-mfield">
                    <span>{t('详情栏')}</span>
                    <Seg value={layout.dock} options={[{id: 'right', label: t('右侧')}, {id: 'bottom', label: t('下方')}]} onPick={id => setLayout({dock: id as 'right' | 'bottom'})} />
                </div>
                <div className="gdp2-msep" />
                <button className="gdp2-mrow is-plain" onClick={resetLayout}><Icon name="reset" size={14} />{t('恢复默认布局')}</button>
            </div>
        );
    } else if (pop?.kind === 'snap' && snap) {
        popBody = (
            <div className="gdp2-menu" role="menu">
                <div className="gdp2-mhead">{t('{time} 拍摄 · {n} 项与现在不同', {time: clockOf(snap.at), n: fmtCount(n.diff)})}</div>
                <Check on={ui.filters.has('diff')} icon="diff" label={t('只看不同的')} count={n.diff} onClick={() => toggleFilter('diff')} />
                <button className="gdp2-mrow is-plain" onClick={() => {
                    takeSnapshot(structureSnapshot());
                    setPop(null);
                }}
                ><Icon name="camera" size={14} />{t('重新拍一张')}</button>
                <button className="gdp2-mrow is-plain" onClick={() => {
                    clearSnapshot();
                    const filters = new Set(ui.filters);
                    filters.delete('diff');
                    setUi({filters});
                    setPop(null);
                }}
                ><Icon name="trash" size={14} />{t('丢弃快照')}</button>
            </div>
        );
    }

    let body: React.ReactNode;
    if (ui.tab === 'targets') {
        body = <TargetsView structure={structure} width={size.w} />;
    } else if (ui.tab === 'broadcasts') {
        body = <BroadcastView query={st.query} width={size.w} />;
    } else if (ui.tab === 'lists') {
        const entry = isList(picked) ? picked : null;
        if (narrow) {
            body = narrowDetail && entry ? (
                <div className="gdp2-narrow">
                    <button className="gdp2-back" onClick={() => setNarrowDetail(false)}><Icon name="chevronRight" size={13} className="is-flip" />{t('返回')}</button>
                    <Inspector entry={entry} />
                </div>
            ) : <VarTable structure={structure} width={size.w} kind="list" sidebar />;
        } else {
            body = (
                <div className="gdp2-main" style={{gridTemplateColumns: `${sidePx}px 1px minmax(0, 1fr)`, gridTemplateRows: 'minmax(0, 1fr)'}}>
                    <VarTable structure={structure} width={sidePx} kind="list" sidebar />
                    <div className="gdp2-split" onPointerDown={drag('x', sidePx, v => setLayout({listSidePx: Math.max(200, Math.min(v, size.w - 360))}), 1)} role="separator" aria-orientation="vertical" />
                    {entry ? <Inspector entry={entry} /> : <div className="gdp2-empty">{t('作品里还没有列表')}</div>}
                </div>
            );
        }
    } else {
        const entry = picked && !isList(picked) ? picked : null;
        if (narrow) {
            body = narrowDetail && entry ? (
                <div className="gdp2-narrow">
                    <button className="gdp2-back" onClick={() => setNarrowDetail(false)}><Icon name="chevronRight" size={13} className="is-flip" />{t('返回')}</button>
                    <Inspector entry={entry} />
                </div>
            ) : <VarTable structure={structure} width={size.w} kind="var" />;
        } else {
            const open = layout.detail;
            const grid = !open ? {gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: 'minmax(0, 1fr)'}
                : bottom ? {gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: `minmax(0, 1fr) 1px ${panePx}px`}
                    : {gridTemplateColumns: `minmax(0, 1fr) 1px ${panePx}px`, gridTemplateRows: 'minmax(0, 1fr)'};
            const tableWidth = open && !bottom ? size.w - panePx - 1 : size.w;
            body = (
                <div className={`gdp2-main${bottom ? ' is-bottom' : ''}`} style={grid}>
                    <VarTable structure={structure} width={tableWidth} kind="var" />
                    {open ? (
                        <>
                            <div
                                className={`gdp2-split${bottom ? ' is-h' : ''}`}
                                onPointerDown={bottom
                                    ? drag('y', panePx, v => setLayout({inspectorBottomPx: Math.max(180, Math.min(v, size.h - 200))}), -1)
                                    : drag('x', panePx, v => setLayout({inspectorPx: Math.max(PANE_MIN, Math.min(v, size.w - MAIN_MIN))}), -1)}
                                role="separator"
                                aria-orientation={bottom ? 'horizontal' : 'vertical'}
                            />
                            {entry ? <Inspector entry={entry} /> : <Overview structure={structure} kind="var" />}
                        </>
                    ) : null}
                </div>
            );
        }
    }

    return (
        <div
            className="gdp2"
            ref={root}
            onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && search.current) {
                    e.preventDefault();
                    e.stopPropagation();
                    search.current.focus();
                    search.current.select();
                }
            }}
        >
            {toolbar}
            {dataTab && ui.checked.size ? <BatchBar structure={structure} /> : chips}
            {body}
            <CategoryPop structure={structure} />
            {pop && popBody ? (
                <AnchorPop anchor={pop.anchor} align="end" label={t('选项')} className="gdp2-pop" opener={pop.opener} onClose={() => setPop(null)}>
                    {popBody}
                </AnchorPop>
            ) : null}
        </div>
    );
};

export default DataPanel2;
