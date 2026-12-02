import React, {useEffect, useMemo, useRef, useState} from 'react';
import {LuChevronRight, LuCircleDot, LuLayers, LuPlus, LuTrash2, LuWorkflow, LuZap} from 'react-icons/lu';
import {Segmented, Select} from '@/paint2/ui/bits';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {t} from '@/i18n';
import {costumeKey} from '@/vm/tree';
import {Dock} from '@/engine/pages/fx/Dock';
import {FX_SPLITS, useSplitters} from '@/engine/pages/splitters';
import {Num, OnOff, Row, Sec} from '@/engine/pages/fx/parts';
import {
    lib, liveOf, newId, sandboxOf, setMachine, updateMachine,
    type AnimDoc, type Graph as GraphData, type Layer, type LiveState, type Machine, type Param, type ParamType,
    type SandboxSnapshot, type State
} from './model';
import {Preview} from './Preview';
import {EMPTY_PICK, Graph, type GraphPick, type GraphSel} from './Graph';
import {Rules} from './Rules';
import {StatePanel} from './StatePanel';
import {TemplatePick} from './TemplatePick';
import {TEMPLATES} from './templates';
import {
    MOTION_KEYS, NameField, PHYSICS_KEYS, defaultValues, framesOf, graphAt, rootOf, sourceName, uniqueName, withGraph,
    type Any, type GraphRef
} from './shared';

/**
 * 动画机模式：左栏层、状态和参数，中间状态图（没有动画机时是模板），右栏选中的东西、它出发的转移和「试一试」。
 * 转移跟着状态放在右栏（同 Unity 的检视器），不另开底栏：选中一个东西，要改的全在一处。
 *
 * 「试一试」跑的是 VM 的沙盒（`runtime.animation.sandbox`）：和作品运行时同一套规则，参数由这里拨，
 * 不动舞台上的角色。作品在跑时这一节改成「运行中」，显示这只角色实际的状态和参数。
 *
 * 状态图一次画一张图：第一层、某个动画层、或者某个子动画机里面（页头的路径，点前面一级回去）。
 */

const TICK = 0.05;

export const MachineMode: React.FC<{
    target: Any;
    objectId: string;
    doc: AnimDoc;
    variant: string;
    variants: string[];
    bar: (extra: React.ReactNode) => React.ReactNode;
    firstFrame: (clipName: string) => string | null;
    readOnly: boolean;
    openMenu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
    tplId: string;
    setTplId: (id: string) => void;
}> = ({target, objectId, doc, variant, variants, bar, firstFrame, readOnly, openMenu, tplId, setTplId}) => {
    const m = doc.machine;
    const [ref, setRef] = useState<GraphRef>({layer: 'base', path: []});
    const [sel, setSel] = useState<GraphSel>({kind: 'none'});
    // 状态图里的多选（框选、Shift 点）；右栏只编辑 sel
    const [multi, setMulti] = useState<GraphPick>(EMPTY_PICK);
    const [panel, setPanel] = useState<{kind: 'param'; id: string} | {kind: 'layer'} | null>(null);
    const [values, setValues] = useState<Record<string, number | boolean>>(() => (m ? defaultValues(m) : {}));
    const [snap, setSnap] = useState<SandboxSnapshot | null>(null);
    const [live, setLive] = useState<LiveState | null>(null);
    const valuesRef = useRef(values);
    valuesRef.current = values;
    // 左栏、右栏拖动改大小，和片段页记在同一份里（换模式时两栏不跳；底栏只有片段页有，这里不碰它）。
    // 没有动画机时（模板页）页根不在，模板页自己装
    const pageRef = useRef<HTMLDivElement>(null);
    useSplitters(pageRef, 'animation', FX_SPLITS, [Boolean(m)]);

    // 动画机一变（编辑、撤销）就换一个沙盒；当前状态还在就由 VM 那边留着（describe 换了对象，沙盒重来）
    const sandbox = useMemo(() => (m ? sandboxOf(target, objectId) : null), [target, objectId, m]);
    useEffect(() => {
        if (!m) {
            return undefined;
        }
        const id = window.setInterval(() => {
            const now = liveOf(target);
            setLive(prev => (JSON.stringify(prev) === JSON.stringify(now) ? prev : now));
            if (now || !sandbox) {
                return;
            }
            for (const p of m.params) {
                if (p.type !== 'trigger') {
                    sandbox.setValue(p.id, valuesRef.current[p.id] ?? (p.type === 'number' ? 0 : false));
                }
            }
            const next = sandbox.step(TICK);
            setSnap(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        }, TICK * 1000);
        return () => window.clearInterval(id);
    }, [target, sandbox, m]);

    if (!m) {
        return <TemplatePick target={target} doc={doc} bar={bar(null)} tplId={tplId} setTplId={setTplId} readOnly={readOnly}
            onUse={machine => {
                setMachine(target, objectId, machine, t('使用动画机模板'));
                setValues(defaultValues(machine));
                setSel({kind: 'state', id: machine.entry});
            }} />;
    }

    const graph = graphAt(m, ref) ?? m;
    const viewKey = `${target?.id ?? ''}:${objectId}:${ref.layer}:${ref.path.join('/')}`;
    const isSub = ref.path.length > 0;
    const params = m.params;
    const layers = m.layers ?? [];
    const layer = ref.layer === 'base' ? null : layers.find(l => l.id === ref.layer) ?? null;
    const change = (next: Machine, label?: string, key?: string): void => {
        if (!readOnly) {
            updateMachine(target, objectId, next, label, key);
        }
    };
    const changeGraph = (fn: (g: GraphData) => GraphData, label?: string, key?: string): void => change(withGraph(m, ref, fn), label, key);

    // 此刻（试一试 / 运行中）在哪：这一张图里的当前状态和刚走过的转移
    const shownValues = (live ? live.values : (snap?.values ?? values)) as Record<string, number | boolean>;
    const layerPath = (): string[] => {
        const src = live ?? snap;
        if (!src) {
            return [];
        }
        if (ref.layer === 'base') {
            return src.path ?? [];
        }
        return src.layers?.find(l => l.id === ref.layer)?.path ?? [];
    };
    const fullPath = layerPath();
    const onThisGraph = ref.path.every((id, i) => fullPath[i] === id);
    const current = onThisGraph ? fullPath[ref.path.length] ?? null : null;
    const lastEdge = ref.layer === 'base' ? (live ? live.lastEdge : snap?.lastEdge ?? null)
        : ((live ?? snap)?.layers?.find(l => l.id === ref.layer)?.lastEdge ?? null);

    // 当前状态这一遍播到哪：给状态图上的进度条
    const progress = (() => {
        const src = live ?? snap;
        const c = src?.clip ? doc.clips.find(x => x.name === src.clip) : null;
        const n = c ? framesOf(c, variant, variants).frames.length : 0;
        return src && n ? Math.min(1, (src.frame + 1) / n) : null;
    })();

    const selState = sel.kind === 'state' ? graph.states.find(s => s.id === sel.id) ?? null : null;
    const selTr = sel.kind === 'transition' ? graph.transitions.find(x => x.id === sel.id) ?? null : null;
    const param = panel?.kind === 'param' ? params.find(p => p.id === panel.id) ?? null : null;
    // 右栏列哪个状态出发的转移：选中状态 / 任意状态 / 某条转移（列它出发的那一组）；什么都没选时不列
    const rulesFrom: string | null | undefined = sel.kind === 'any' ? null : selState ? selState.id : selTr ? selTr.from : undefined;
    const pick = (lib() && selState && (selState.kind === 'blend1d' || selState.kind === 'blend2d') && selState.blend)
        ? lib().blendPick(selState.blend, Number(shownValues[selState.blend.x]) || 0,
            selState.kind === 'blend2d' ? Number(shownValues[selState.blend.y ?? '']) || 0 : null) as string | null
        : null;

    // 右栏的预览：运行中画舞台上那只角色此刻的样子，试一试画沙盒
    const still = live
        ? {costume: target.sprite?.costumes?.[target.currentCostume] ? costumeKey(target.sprite.costumes[target.currentCostume]) : null,
            vis: target._animVis ?? null}
        : {costume: snap?.costume ?? null, vis: snap?.vis ?? null};
    const allFrames = doc.clips.flatMap(c => framesOf(c, variant, variants).frames.map(f => f.costume));
    const leafName = (() => {
        const src = live ?? snap;
        if (!src) {
            return '';
        }
        let g: GraphData | null = m;
        let name = '';
        for (const id of src.path ?? []) {
            const s: State | undefined = g?.states.find(x => x.id === id);
            name = s?.name ?? name;
            g = s?.sub ?? null;
        }
        return name;
    })();

    const select = (s: GraphSel, many?: GraphPick): void => {
        setSel(s);
        setMulti(many ?? {states: s.kind === 'state' ? [s.id] : [], transitions: s.kind === 'transition' ? [s.id] : []});
        setPanel(null);
    };
    const addState = (): void => {
        const id = newId('s');
        const clipName = doc.clips[0]?.name ?? '';
        const name = uniqueName(clipName || t('状态'), graph.states.map(s => s.name));
        const last = graph.states[graph.states.length - 1];
        changeGraph(g => ({...g, states: [...g.states, {id, name, clip: clipName, x: (last?.x ?? 200) + 60, y: (last?.y ?? 200) + 120}]}), t('新建状态'));
        select({kind: 'state', id});
    };
    const removeState = (id: string): void => {
        if (graph.states.length <= 1) {
            return;
        }
        changeGraph(g => {
            const states = g.states.filter(s => s.id !== id);
            return {...g, states, entry: g.entry === id ? states[0].id : g.entry, transitions: g.transitions.filter(x => x.from !== id && x.to !== id)};
        }, t('删除状态'));
        select({kind: 'none'});
    };
    const patchState = (next: State, label?: string, key?: string): void =>
        changeGraph(g => ({...g, states: g.states.map(s => (s.id === next.id ? next : s))}), label ?? t('修改状态'), key);
    const addParam = (type: ParamType): void => {
        const id = newId('p');
        change({...m, params: [...params, {id, name: uniqueName(t('参数'), params.map(p => p.name)), type, source: {kind: 'blocks'}}]}, t('新建参数'));
        setSel({kind: 'none'});
        setPanel({kind: 'param', id});
    };
    const patchParam = (id: string, patch: Partial<Param>): void =>
        change({...m, params: params.map(p => (p.id === id ? {...p, ...patch} as Param : p))}, t('修改参数'));
    const stripParam = (g: GraphData, id: string): GraphData => ({
        ...g,
        transitions: g.transitions.map(x => ({...x, when: x.when.filter(c => c.param !== id)})),
        states: g.states.map(s => ({
            ...s,
            speedParam: s.speedParam === id ? undefined : s.speedParam,
            sub: s.sub ? stripParam(s.sub, id) : s.sub
        }))
    });
    const removeParam = (id: string): void => {
        const base = stripParam(m, id) as Machine;
        change({...base, params: params.filter(p => p.id !== id), layers: (m.layers ?? []).map(l => stripParam(l, id) as Layer)}, t('删除参数'));
        setPanel(null);
    };
    const addLayer = (): void => {
        const id = newId('L');
        const sid = newId('s');
        const clipName = doc.clips[0]?.name ?? '';
        const next: Layer = {id, name: uniqueName(t('动画层'), layers.map(l => l.name)), weight: 100, on: true, entry: sid,
            states: [{id: sid, name: clipName || t('状态'), clip: clipName, x: 300, y: 200}], transitions: []};
        change({...m, layers: [...layers, next]}, t('新建动画层'));
        setRef({layer: id, path: []});
        setSel({kind: 'none'});
        setPanel({kind: 'layer'});
    };
    const patchLayer = (patch: Partial<Layer>, key?: string): void =>
        change({...m, layers: layers.map(l => (l.id === ref.layer ? {...l, ...patch} : l))}, t('修改动画层'), key);
    const removeLayer = (): void => {
        change({...m, layers: layers.filter(l => l.id !== ref.layer)}, t('删除动画层'));
        setRef({layer: 'base', path: []});
        setPanel(null);
    };
    const gotoRef = (next: GraphRef): void => {
        setRef(next);
        setSel({kind: 'none'});
        setMulti(EMPTY_PICK);
    };

    // 页头：现在看的是哪张图
    const crumbs: Array<{label: string; ref: GraphRef}> = [{label: layer ? layer.name : t('基础层'), ref: {layer: ref.layer, path: []}}];
    {
        let g = rootOf(m, ref.layer);
        ref.path.forEach((id, i) => {
            const s = g?.states.find(x => x.id === id);
            crumbs.push({label: s?.name ?? '?', ref: {layer: ref.layer, path: ref.path.slice(0, i + 1)}});
            g = s?.sub ?? null;
        });
    }
    const crumbBar = (
        <span className="anim-crumbs">
            {crumbs.map((c, i) => (
                <React.Fragment key={i}>
                    {i > 0 ? <LuChevronRight size={12} className="anim-crumb-sep" /> : null}
                    <button type="button" className={`anim-crumb${i === crumbs.length - 1 ? ' is-on' : ''}`} onClick={() => gotoRef(c.ref)}>{c.label}</button>
                </React.Fragment>
            ))}
        </span>
    );

    const many = multi.states.length + multi.transitions.length;
    // 什么都没选、在第一层：右栏是整台动画机（试一试），头上的垃圾桶删的是动画机
    const overview = !selState && !selTr && !param && sel.kind !== 'any' && !panel && ref.layer === 'base' && !isSub && many <= 1;
    const title = many > 1 && sel.kind === 'none' ? t('已选中 {n} 项', {n: many}) : selState ? selState.name
        : selTr ? `${graph.states.find(s => s.id === selTr.from)?.name ?? t('任意状态')} → ${selTr.to === lib()?.EXIT ? t('出口') : graph.states.find(s => s.id === selTr.to)?.name ?? ''}`
            : sel.kind === 'any' ? t('任意状态') : param ? param.name : panel?.kind === 'layer' && layer ? layer.name : t('动画机');
    const sub = selState ? t('状态') : selTr ? t('转移') : sel.kind === 'any' ? t('在任何状态下都检查') : param ? t('参数')
        : panel?.kind === 'layer' && layer ? t('动画层')
            : params.length ? t('{n} 个状态 · {k} 个参数', {n: m.states.length, k: params.length}) : t('{n} 个状态', {n: m.states.length});

    const sourceKinds: Array<{value: 'blocks' | 'physics' | 'var' | 'motion'; label: string}> = [
        {value: 'blocks', label: t('积木')}, {value: 'physics', label: t('物理角色')}, {value: 'motion', label: t('位移')}, {value: 'var', label: t('角色变量')}
    ];
    const localVars = (Object.values(target.variables ?? {}) as Any[]).filter(x => x.type === '');

    return (
        <div className="fx anim is-machine" ref={pageRef}>
            <aside className="fx-left">
                <div className="fx-who is-on">
                    <span className="fx-who-name">{t('动画机')}</span>
                    <span className="fx-who-sub">{live ? t('运行中') : t(TEMPLATES.find(x => x.id === m.template)?.title ?? '')}</span>
                </div>
                <div className="fx-list">
                    <div className="fx-group">
                        <div className="fx-group-head"><span className="fx-group-title">{t('层')}</span>
                            <button type="button" className="fx-group-add" title={t('新建动画层')} disabled={readOnly} onClick={addLayer}><LuPlus size={14} /></button></div>
                        <div className={`fx-row${ref.layer === 'base' ? ' is-on' : ''}`} onClick={() => {
                            gotoRef({layer: 'base', path: []});
                            setPanel(null);
                        }}>
                            <LuWorkflow size={13} className="anim-row-icon" />
                            <span className="fx-row-name">{t('基础层')}</span>
                        </div>
                        {layers.map(l => (
                            <div key={l.id} className={`fx-row${ref.layer === l.id ? ' is-on' : ''}${l.on === false ? ' is-inherited' : ''}`}
                                onClick={() => {
                                    gotoRef({layer: l.id, path: []});
                                    setPanel({kind: 'layer'});
                                }}>
                                <LuLayers size={13} className="anim-row-icon" />
                                <span className="fx-row-name">{l.name}</span>
                                <span className="fx-row-sub">{l.on === false ? t('关') : `${l.weight}%`}</span>
                            </div>
                        ))}
                    </div>
                    <div className="fx-group">
                        <div className="fx-group-head"><span className="fx-group-title">{t('状态')}</span>
                            <button type="button" className="fx-group-add" title={t('新建状态')} disabled={readOnly} onClick={addState}><LuPlus size={14} /></button></div>
                        <div className={`fx-row${sel.kind === 'any' ? ' is-on' : ''}`} onClick={() => select({kind: 'any'})}>
                            <span className="anim-state-dot is-any" />
                            <span className="fx-row-name">{t('任意状态')}</span>
                        </div>
                        {graph.states.map(s => (
                            <div key={s.id} className={`fx-row${selState?.id === s.id ? ' is-on' : ''}`}
                                onClick={() => select({kind: 'state', id: s.id})}
                                onDoubleClick={() => {
                                    if (s.kind === 'machine') {
                                        gotoRef({layer: ref.layer, path: [...ref.path, s.id]});
                                    }
                                }}
                                onContextMenu={e => {
                                    e.preventDefault();
                                    openMenu({x: e.clientX, y: e.clientY}, [
                                        ...(s.kind === 'machine' ? [{label: t('打开子动画机'), onClick: () => gotoRef({layer: ref.layer, path: [...ref.path, s.id]})}] : []),
                                        {label: t('设为入口'), disabled: readOnly || graph.entry === s.id, onClick: () => changeGraph(g => ({...g, entry: s.id}), t('设为入口'))},
                                        {label: t('删除状态'), dangerous: true, disabled: readOnly || graph.states.length <= 1, onClick: () => removeState(s.id)}
                                    ]);
                                }}>
                                <span className={`anim-state-dot${current === s.id ? ' is-live' : ''}${s.kind === 'machine' ? ' is-machine' : ''}`} />
                                <span className="fx-row-name">{s.name}</span>
                                {graph.entry === s.id ? <span className="fx-row-sub">{t('入口')}</span> : null}
                            </div>
                        ))}
                    </div>
                    <div className="fx-group">
                        <div className="fx-group-head"><span className="fx-group-title">{t('参数')}</span>
                            <button type="button" className="fx-group-add" title={t('新建参数')} disabled={readOnly}
                                onClick={e => {
                                    const r = e.currentTarget.getBoundingClientRect();
                                    openMenu({x: r.left, y: r.bottom + 4}, [
                                        {label: t('开关'), onClick: () => addParam('bool')},
                                        {label: t('数字'), onClick: () => addParam('number')},
                                        {label: t('触发'), onClick: () => addParam('trigger')}
                                    ]);
                                }}><LuPlus size={14} /></button></div>
                        {params.map(p => (
                            <div key={p.id} className={`fx-row anim-param-row${param?.id === p.id ? ' is-on' : ''}`}
                                onClick={() => {
                                    setSel({kind: 'none'});
                                    setPanel({kind: 'param', id: p.id});
                                }}>
                                <span className={`anim-param-type is-${p.type}`}>{p.type === 'bool' ? <LuCircleDot size={12} /> : p.type === 'trigger' ? <LuZap size={12} /> : '#'}</span>
                                <span className="fx-row-name">{p.name}</span>
                                <span className={`anim-src is-${p.source.kind}`}>{sourceName(p)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </aside>
            {bar(crumbBar)}
            <div className="anim-stage">
                <Graph key={viewKey} viewKey={viewKey} target={target} graph={graph} params={params} clips={doc.clips} isSub={isSub}
                    firstFrame={firstFrame} sel={sel} pick={multi} current={current} progress={progress} lastEdge={lastEdge} readOnly={readOnly}
                    onSelect={select} onEdit={changeGraph} openMenu={openMenu}
                    onOpen={id => gotoRef({layer: ref.layer, path: [...ref.path, id]})} />
            </div>
            <Dock icon={<LuWorkflow size={16} />} title={title} sub={sub}
                right={selState || param || (panel?.kind === 'layer' && layer) || overview ? (
                    <button type="button" className="fx-icon"
                        title={selState ? t('删除状态') : param ? t('删除参数') : overview ? t('删除动画机') : t('删除动画层')}
                        disabled={readOnly || (selState ? graph.states.length <= 1 : false)}
                        onClick={() => {
                            if (selState) {
                                removeState(selState.id);
                            } else if (param) {
                                removeParam(param.id);
                            } else if (overview) {
                                setMachine(target, objectId, null);
                            } else {
                                removeLayer();
                            }
                        }}><LuTrash2 size={15} /></button>
                ) : null}>
                {selState ? (
                    <StatePanel state={selState} graph={graph} params={params} clips={doc.clips} values={shownValues} picked={pick} readOnly={readOnly}
                        onChange={patchState}
                        onEntry={() => changeGraph(g => ({...g, entry: selState.id}), t('设为入口'))}
                        onOpenSub={() => gotoRef({layer: ref.layer, path: [...ref.path, selState.id]})} />
                ) : null}
                {selTr ? (
                    <Sec id="anim-tr" title={t('转移设置')}>
                        <Row label={t('目标')}>
                            <Segmented<'begin' | 'carry'> value={selTr.start} disabled={readOnly}
                                options={[{value: 'begin', label: t('从头')}, {value: 'carry', label: t('接着进度')}]}
                                onChange={start => changeGraph(g => ({...g, transitions: g.transitions.map(x => (x.id === selTr.id ? {...x, start} : x))}))} />
                        </Row>
                        <Row label={t('至少播到')} title={t('出发的状态播到百分之几才走；大于 100 是播几遍，0 是不限')}>
                            <Num value={selTr.exitAt ?? 0} min={0} max={300} hard={[0, 1000]} step={5} suffix="%" disabled={readOnly}
                                onChange={exitAt => changeGraph(g => ({...g, transitions: g.transitions.map(x => (x.id === selTr.id ? {...x, exitAt: exitAt || undefined} : x))}),
                                    undefined, `anim:exit:${selTr.id}`)} />
                        </Row>
                        <Row label={t('属性过渡')} title={t('属性轨道用这么久过渡到新状态（帧不过渡）')}>
                            <Num value={selTr.fade ?? 0} min={0} max={1} hard={[0, 10]} step={0.05} suffix={t('秒')} disabled={readOnly}
                                onChange={fade => changeGraph(g => ({...g, transitions: g.transitions.map(x => (x.id === selTr.id ? {...x, fade: fade || undefined} : x))}),
                                    undefined, `anim:fade:${selTr.id}`)} />
                        </Row>
                        <Row label={t('可打断')} title={t('关掉时，进入目标状态后要播完一遍，别的转移才能把它切走（任意状态的除外）')}>
                            <OnOff on={selTr.interrupt} disabled={readOnly}
                                onChange={interrupt => changeGraph(g => ({...g, transitions: g.transitions.map(x => (x.id === selTr.id ? {...x, interrupt} : x))}))} />
                        </Row>
                        {selTr.from === null ? (
                            <Row label={t('切到自己')} title={t('已经在目标状态时也走，从头播（受伤中再受伤）')}>
                                <OnOff on={Boolean(selTr.self)} disabled={readOnly}
                                    onChange={self => changeGraph(g => ({...g, transitions: g.transitions.map(x => (x.id === selTr.id ? {...x, self: self || undefined} : x))}))} />
                            </Row>
                        ) : null}
                    </Sec>
                ) : null}
                {rulesFrom !== undefined ? (
                    <Rules graph={graph} params={params} isSub={isSub} from={rulesFrom} selected={selTr?.id ?? null} values={shownValues} readOnly={readOnly}
                        onSelect={id => select({kind: 'transition', id})} onChange={g => changeGraph(() => g, t('修改转移'))} />
                ) : null}
                {param ? (
                    <Sec id="anim-param" title={t('参数')}>
                        <Row label={t('名字')}><NameField value={param.name} disabled={readOnly}
                            onCommit={name => patchParam(param.id, {name: uniqueName(name, params.filter(p => p.id !== param.id).map(p => p.name))})} /></Row>
                        <Row label={t('类型')}>
                            <Segmented<ParamType> value={param.type} disabled={readOnly || param.source.kind === 'physics' || param.source.kind === 'motion'}
                                options={[{value: 'bool', label: t('开关')}, {value: 'number', label: t('数字')}, {value: 'trigger', label: t('触发')}]}
                                onChange={type => patchParam(param.id, {type, source: type === 'trigger' ? {kind: 'blocks'} : param.source})} />
                        </Row>
                        <Row label={t('来源')}>
                            <Select<'blocks' | 'physics' | 'var' | 'motion'> value={param.source.kind} className="p2-select anim-sel-wide"
                                disabled={readOnly || param.type === 'trigger'} options={sourceKinds}
                                onChange={kind => {
                                    if (kind === 'physics' || kind === 'motion') {
                                        const keys = kind === 'physics' ? PHYSICS_KEYS : MOTION_KEYS;
                                        const k = keys.find(x => x.type === param.type) ?? keys[0];
                                        patchParam(param.id, {type: k.type, source: {kind, key: k.key}});
                                    } else if (kind === 'var') {
                                        patchParam(param.id, {source: {kind: 'var', name: localVars[0]?.name ?? ''}});
                                    } else {
                                        patchParam(param.id, {source: {kind: 'blocks'}});
                                    }
                                }} />
                        </Row>
                        {param.source.kind === 'physics' || param.source.kind === 'motion' ? (
                            <Row label={t('读数')}>
                                <Select value={param.source.key} className="p2-select anim-sel-wide" disabled={readOnly}
                                    options={(param.source.kind === 'physics' ? PHYSICS_KEYS : MOTION_KEYS).map(k => ({value: k.key, label: t(k.label)}))}
                                    onChange={key => {
                                        const kind = param.source.kind as 'physics' | 'motion';
                                        const keys = kind === 'physics' ? PHYSICS_KEYS : MOTION_KEYS;
                                        patchParam(param.id, {type: keys.find(k => k.key === key)?.type ?? param.type, source: {kind, key}});
                                    }} />
                            </Row>
                        ) : null}
                        {param.source.kind === 'physics' ? <div className="anim-note anim-pad">{t('没装物理、或者物体不是物理角色时，速度和朝向按角色的位移算')}</div> : null}
                        {param.source.kind === 'var' ? (
                            <Row label={t('变量')}>
                                <Select value={param.source.name} className="p2-select anim-sel-wide" disabled={readOnly || localVars.length === 0}
                                    options={localVars.map(x => ({value: x.name, label: x.name}))}
                                    onChange={name => patchParam(param.id, {source: {kind: 'var', name}})} />
                            </Row>
                        ) : null}
                    </Sec>
                ) : null}
                {panel?.kind === 'layer' && layer && !selState && !selTr ? (
                    <Sec id="anim-layer" title={t('动画层')}>
                        <Row label={t('名字')}><NameField value={layer.name} disabled={readOnly}
                            onCommit={name => patchLayer({name: uniqueName(name, layers.filter(l => l.id !== layer.id).map(l => l.name))})} /></Row>
                        <Row label={t('开')}><OnOff on={layer.on !== false} disabled={readOnly} onChange={on => patchLayer({on})} /></Row>
                        <Row label={t('权重')}>
                            <Num value={layer.weight} min={0} max={100} suffix="%" disabled={readOnly} onChange={weight => patchLayer({weight}, `anim:lw:${layer.id}`)} />
                        </Row>
                        <div className="anim-note anim-pad">{t('动画层只叠属性轨道（偏移、旋转、缩放、特效、显示），不换造型')}</div>
                    </Sec>
                ) : null}
                <Sec id="anim-try" title={live ? t('运行中') : t('试一试')} right={live ? null : (
                    <button type="button" className="anim-link" onClick={() => {
                        sandbox?.reset();
                        setValues(defaultValues(m));
                        setSnap(null);
                    }}>{t('重置')}</button>
                )}>
                    <div className="anim-try-preview">
                        <Preview target={target} still={still} compact frameSet={allFrames} />
                        <span className="anim-try-state">{leafName}</span>
                    </div>
                    {params.map(p => (
                        <Row key={p.id} label={p.name}>
                            {p.type === 'bool' ? <OnOff on={Boolean(shownValues[p.id])} disabled={Boolean(live)} onChange={on => setValues({...values, [p.id]: on})} /> : null}
                            {p.type === 'number' ? <Num value={Number(shownValues[p.id]) || 0} min={-300} max={300} disabled={Boolean(live)} onChange={n => setValues({...values, [p.id]: n})} /> : null}
                            {p.type === 'trigger' ? (
                                <button type="button" className={`fx-btn anim-trigger${shownValues[p.id] ? ' is-on' : ''}`} disabled={Boolean(live)}
                                    onClick={() => sandbox?.trigger(p.name)}><LuZap size={12} />{t('触发')}</button>
                            ) : null}
                        </Row>
                    ))}
                </Sec>
            </Dock>
        </div>
    );
};
