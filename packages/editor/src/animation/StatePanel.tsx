import React, {useEffect, useRef} from 'react';
import {LuPlus, LuX} from 'react-icons/lu';
import {NumberField, Segmented, Select} from '@/paint2/ui/bits';
import {t} from '@/i18n';
import {Num, OnOff, Row, Sec} from '@/engine/pages/fx/parts';
import {newId, type BlendPoint, type Clip, type Graph, type Param, type State, type StateKind} from './model';
import {NameField, uniqueName} from './shared';

/**
 * 右栏「状态」那一节：名字、种类（片段 / 一维混合 / 二维混合 / 子动画机）、片段或混合空间的点、速度、入口。
 */

/** 二维混合空间的小图：点和此刻的参数位置。 */
const BlendPlot: React.FC<{points: BlendPoint[]; x: number; y: number | null; pick: string | null}> = ({points, x, y, pick}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const el = ref.current;
        const g = el?.getContext('2d');
        if (!el || !g) {
            return;
        }
        const dpr = window.devicePixelRatio || 1;
        const W = el.clientWidth;
        const H = el.clientHeight;
        el.width = W * dpr;
        el.height = H * dpr;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const css = getComputedStyle(document.documentElement);
        const line = css.getPropertyValue('--g-line').trim() || '#444';
        const dim = css.getPropertyValue('--g-text-dim').trim() || '#999';
        const accent = css.getPropertyValue('--g-accent').trim() || '#4a90e2';
        const xs = points.map(p => p.x).concat([x]);
        const ys = points.map(p => p.y).concat(y === null ? [] : [y]);
        const span = Math.max(1, ...xs.map(Math.abs), ...ys.map(Math.abs)) * 1.25;
        const cx = W / 2;
        const cy = H / 2;
        const sx = (W / 2) / span;
        const sy = (H / 2) / span;
        g.clearRect(0, 0, W, H);
        g.strokeStyle = line;
        g.beginPath();
        g.moveTo(0, cy + 0.5);
        g.lineTo(W, cy + 0.5);
        if (y !== null) {
            g.moveTo(cx + 0.5, 0);
            g.lineTo(cx + 0.5, H);
        }
        g.stroke();
        g.font = '10px sans-serif';
        for (const p of points) {
            const px = cx + (p.x * sx);
            const py = y === null ? cy : cy - (p.y * sy);
            g.fillStyle = p.clip === pick ? accent : dim;
            g.beginPath();
            g.arc(px, py, 3.5, 0, Math.PI * 2);
            g.fill();
            g.fillText(p.clip, px + 5, py - 4);
        }
        g.strokeStyle = accent;
        g.lineWidth = 1.5;
        const qx = cx + (x * sx);
        const qy = y === null ? cy : cy - (y * sy);
        g.beginPath();
        g.moveTo(qx - 5, qy);
        g.lineTo(qx + 5, qy);
        g.moveTo(qx, qy - 5);
        g.lineTo(qx, qy + 5);
        g.stroke();
    }, [points, x, y, pick]);
    return <canvas ref={ref} className={`anim-blend-plot${y === null ? ' is-1d' : ''}`} />;
};

export const StatePanel: React.FC<{
    state: State;
    graph: Graph;
    params: Param[];
    clips: Clip[];
    values: Record<string, number | boolean>;
    /** 此刻混合空间挑中的片段（试一试 / 运行中）。 */
    picked: string | null;
    readOnly: boolean;
    onChange: (next: State, label?: string, key?: string) => void;
    onEntry: () => void;
    onOpenSub: () => void;
}> = ({state, graph, params, clips, values, picked, readOnly, onChange, onEntry, onOpenSub}) => {
    const kind: StateKind = state.kind ?? 'clip';
    const clipOptions = clips.map(c => ({value: c.name, label: c.name}));
    const numParams = params.filter(p => p.type === 'number').map(p => ({value: p.id, label: p.name}));
    const patch = (p: Partial<State>, label?: string, key?: string): void => onChange({...state, ...p}, label, key);
    const points = state.blend?.points ?? [];
    const setPoints = (next: BlendPoint[], key?: string): void => patch({blend: {...(state.blend ?? {x: numParams[0]?.value ?? ''}), points: next}}, undefined, key);

    const toKind = (k: StateKind): void => {
        if (k === kind) {
            return;
        }
        if (k === 'machine') {
            const inner: State = {id: newId('s'), name: state.clip || state.name, clip: state.clip || clips[0]?.name || '', x: 300, y: 200};
            patch({kind: 'machine', sub: state.sub ?? {entry: inner.id, states: [inner], transitions: []}}, t('改成子动画机'));
            return;
        }
        if (k === 'blend1d' || k === 'blend2d') {
            const x = state.blend?.x ?? numParams[0]?.value ?? '';
            const y = state.blend?.y ?? numParams[1]?.value ?? numParams[0]?.value ?? '';
            const pts = points.length ? points : [{x: 0, y: 0, clip: state.clip || clips[0]?.name || ''}];
            patch({kind: k, blend: {x, ...(k === 'blend2d' ? {y} : {}), points: pts}}, t('改成混合空间'));
            return;
        }
        patch({kind: 'clip'}, t('改成片段状态'));
    };

    return (
        <Sec id="anim-state" title={t('状态')}>
            <Row label={t('名字')}><NameField value={state.name} disabled={readOnly}
                onCommit={name => patch({name: uniqueName(name, graph.states.filter(x => x.id !== state.id).map(x => x.name))}, t('重命名状态'))} /></Row>
            <Row label={t('内容')}>
                <Select<StateKind> value={kind} disabled={readOnly} className="p2-select anim-sel-wide"
                    options={[{value: 'clip', label: t('片段', {_: '动画'})}, {value: 'blend1d', label: t('一维混合')},
                        {value: 'blend2d', label: t('二维混合')}, {value: 'machine', label: t('子动画机')}]}
                    onChange={toKind} />
            </Row>
            {kind === 'clip' ? (
                <Row label={t('片段', {_: '动画'})}>
                    <Select value={state.clip} options={clipOptions} className="p2-select anim-sel-wide" disabled={readOnly}
                        onChange={c => patch({clip: c})} />
                </Row>
            ) : null}
            {kind === 'blend1d' || kind === 'blend2d' ? (
                <>
                    <Row label={kind === 'blend2d' ? t('横轴') : t('参数')}>
                        <Select value={state.blend?.x ?? ''} options={numParams} className="p2-select anim-sel-wide" disabled={readOnly || numParams.length === 0}
                            onChange={x => patch({blend: {...(state.blend ?? {points: []}), x, points}})} />
                    </Row>
                    {kind === 'blend2d' ? (
                        <Row label={t('纵轴')}>
                            <Select value={state.blend?.y ?? ''} options={numParams} className="p2-select anim-sel-wide" disabled={readOnly || numParams.length === 0}
                                onChange={y => patch({blend: {...(state.blend ?? {x: '', points: []}), y, points}})} />
                        </Row>
                    ) : null}
                    {numParams.length === 0 ? <div className="anim-note is-warn anim-pad">{t('混合空间要按数字参数挑片段，先建一个数字参数')}</div> : null}
                    <BlendPlot points={points} pick={picked}
                        x={Number(values[state.blend?.x ?? '']) || 0}
                        y={kind === 'blend2d' ? (Number(values[state.blend?.y ?? '']) || 0) : null} />
                    <div className="anim-points">
                        {points.map((p, i) => (
                            <div key={i} className={`anim-point${p.clip === picked ? ' is-on' : ''}${kind === 'blend1d' ? ' is-1d' : ''}`}>
                                <Select value={p.clip} options={clipOptions} className="p2-select anim-sel" disabled={readOnly}
                                    onChange={c => setPoints(points.map((x, k) => (k === i ? {...x, clip: c} : x)))} />
                                <span className="anim-point-num"><NumberField value={p.x} label="x" step={0.1} disabled={readOnly}
                                    onChange={x => setPoints(points.map((q, k) => (k === i ? {...q, x} : q)), `anim:pt:${state.id}:${i}:x`)} /></span>
                                {kind === 'blend2d' ? (
                                    <span className="anim-point-num"><NumberField value={p.y} label="y" step={0.1} disabled={readOnly}
                                        onChange={y => setPoints(points.map((q, k) => (k === i ? {...q, y} : q)), `anim:pt:${state.id}:${i}:y`)} /></span>
                                ) : null}
                                <button type="button" className="fx-icon" title={t('删除这个点')} disabled={readOnly || points.length <= 1}
                                    onClick={() => setPoints(points.filter((_, k) => k !== i))}><LuX size={13} /></button>
                            </div>
                        ))}
                        {readOnly ? null : (
                            <button type="button" className="anim-tl-addtrack" onClick={() => setPoints([...points, {x: 0, y: 0, clip: clips[0]?.name ?? ''}])}>
                                <LuPlus size={13} />{t('加一个点')}
                            </button>
                        )}
                    </div>
                </>
            ) : null}
            {kind === 'machine' ? (
                <Row label={t('子动画机')}>
                    <button type="button" className="fx-btn" onClick={onOpenSub}>{t('打开（{n} 个状态）', {n: state.sub?.states.length ?? 0})}</button>
                </Row>
            ) : null}
            {kind !== 'machine' ? (
                <>
                    <Row label={t('速度')}>
                        <Segmented<'fixed' | 'param'> value={state.speedParam ? 'param' : 'fixed'} disabled={readOnly || (numParams.length === 0 && !state.speedParam)}
                            options={[{value: 'fixed', label: t('固定')}, {value: 'param', label: t('跟随参数')}]}
                            onChange={k => patch({speedParam: k === 'param' ? numParams[0]?.value : undefined, speedScale: state.speedScale ?? 1})} />
                    </Row>
                    {state.speedParam ? (
                        <>
                            <Row label={t('跟随')}>
                                <Select value={state.speedParam} className="p2-select anim-sel-wide" disabled={readOnly} options={numParams}
                                    onChange={pid => patch({speedParam: pid})} />
                            </Row>
                            <Row label={t('倍数')} title={t('播放速度 = |参数| × 倍数 %')}>
                                <Num value={state.speedScale ?? 1} min={0.1} max={3} step={0.01} disabled={readOnly}
                                    onChange={k => patch({speedScale: k}, undefined, `anim:scale:${state.id}`)} />
                            </Row>
                        </>
                    ) : null}
                </>
            ) : null}
            <Row label={t('入口')}>
                <OnOff on={graph.entry === state.id} disabled={readOnly} onChange={on => {
                    if (on) {
                        onEntry();
                    }
                }} />
            </Row>
        </Sec>
    );
};
