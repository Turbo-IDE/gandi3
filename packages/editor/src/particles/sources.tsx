import React, {useRef, useState} from 'react';
import {NumberField} from '@/paint2/ui/bits';
import {AnchorPop, popRect, type PopRect} from '@/ui/AnchorPop';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {CurveButton, CurvePop} from '@/ui/curve/CurveButton';
import {toast} from '@/ui/toast';
import type {EditorApi} from './ctx';
import {useEditor} from './ctx';
import {
    type Bind, type EffectParam, type Modulate, BIRTH_PATHS, LIMITS, SOURCE_PATHS, clone, defaultOf, fmt, freeParamName, getPath, setPath, setSource, sourceOf,
    uniqueId
} from './model';
import {t} from '@/i18n';

/**
 * 一个数从哪来。
 *
 * 平时就是一个数（或一个范围），格子上什么标记都没有。右键这一行（或者鼠标停在行上时行尾那颗「⋯」）可以换成：
 *   参数      挂到效果的一个参数上：放到角色上之后每一只各调各的，积木也能改
 *   式子      一行算式：每颗出生时算（能用 p），或者每一步按发射器的时间算
 *   随时间变  按发射器自己的时间走一条曲线
 * 换了之后那一格自己变样（参数名、式子、一颗实心的小曲线），不用别的地方再说一遍。
 */

export type CellKind = 'number' | 'range' | 'colour';

/** 弹层该贴着哪张卡片的外沿。 */
export const besideOf = (el: Element): PopRect | null => {
    const card = el.closest('.p2-dock, .p2-layers-card');
    return card ? popRect(card) : null;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** 新建一个参数并把这一格挂上去。标量：参数就是这个数本身；范围：参数是倍数（1 = 原样）；颜色：参数是主色。 */
const makeParam = (ed: EditorApi, path: string, label: string, kind: CellKind): void => {
    if (ed.effect.params.length >= LIMITS.params) {
        toast.warn(t('每个效果最多 {n} 个参数', {n: LIMITS.params}));
        return;
    }
    const value = getPath(ed.layer, path);
    const name = freeParamName(ed.effect, label);
    const id = uniqueId(name, ed.effect.params.map(p => p.id));
    let param: EffectParam;
    if (kind === 'colour') {
        const stops = (Array.isArray(value) ? value : [[0, '#ffffff']]) as [number, string][];
        param = {id, name, type: 'color', default: stops[Math.min(stops.length - 1, Math.round((stops.length - 1) * 0.35))][1]};
    } else if (kind === 'range' || typeof value !== 'number') {
        param = {id, name, type: 'number', default: 1, min: 0, max: 2, step: 0.01};
    } else {
        const span = Math.max(1, Math.abs(value) * 2);
        param = {id, name, type: 'number', default: value, min: value < 0 ? -round2(span) : 0, max: round2(span), step: Math.abs(value) >= 10 ? 1 : 0.01};
    }
    const layerId = ed.layer.id;
    ed.change(effect => ({
        ...effect,
        params: [...effect.params, param],
        layers: effect.layers.map(l => (l.id === layerId ? setSource(l, path, {kind: 'param', bind: {param: id, scale: 1}}) : l))
    }));
};

/** 这一格的右键菜单项。 */
export const sourceItems = (ed: EditorApi, path: string, label: string, kind: CellKind): ContextMenuItem[] => {
    const src = sourceOf(ed.layer, path);
    const wanted = kind === 'colour' ? 'color' : 'number';
    const existing = ed.effect.params.filter(p => p.type === wanted);
    const bindTo = (p: EffectParam): void => ed.replace(setSource(ed.layer, path, {kind: 'param', bind: {param: p.id, scale: 1}}));
    const items: ContextMenuItem[] = [];
    if (existing.length) {
        items.push({label: t('提升为参数'), children: [
            {label: t('新建「{name}」', {name: freeParamName(ed.effect, label)}), onClick: () => makeParam(ed, path, label, kind)},
            ...existing.map((p, i) => ({label: t('绑定到「{name}」', {name: p.name}), border: i === 0, disabled: src.kind === 'param' && src.bind.param === p.id, onClick: () => bindTo(p)}))
        ]});
    } else {
        items.push({label: t('提升为参数'), onClick: () => makeParam(ed, path, label, kind)});
    }
    if (kind !== 'colour' && SOURCE_PATHS.includes(path)) {
        const value = getPath(ed.layer, path);
        const start = Array.isArray(value) ? Number(value[1]) : Number(value ?? 0);
        const birth = BIRTH_PATHS.includes(path);
        items.push({label: t('使用表达式'), disabled: src.kind === 'expr', onClick: () => ed.replace(setSource(ed.layer, path,
            {kind: 'expr', expr: birth ? `${fmt(start)} * (0.8 + p.random * 0.4)` : fmt(start)}))});
        items.push({label: t('随时间变化'), disabled: src.kind === 'time', onClick: () => ed.replace(setSource(ed.layer, path, {kind: 'time', mod: {
            path, keys: kind === 'range' ? [[0, 1], [1, 1]] : [[0, start], [1, start]], mode: kind === 'range' ? 'mul' : 'set', cycle: 5, repeat: true
        }}))});
    }
    if (src.kind !== 'value') {
        items.push({label: t('恢复为固定值'), border: true, onClick: () => ed.replace(setSource(ed.layer, path, {kind: 'value'}))});
    }
    const fallback = defaultOf(path);
    if (fallback !== undefined) {
        items.push({label: t('恢复默认值'), border: src.kind === 'value', onClick: () => {
            const cleared = setSource(ed.layer, path, {kind: 'value'});
            ed.replace(setPath(cleared, path, clone(fallback)));
        }});
    }
    return items;
};

/* ---- 式子 ---------------------------------------------------------------------- */

/** 一行式子：边写边查，写错了标红、下面说错在哪；回车或离开时写回，写错的不存；Esc 放弃。 */
export const ExprInput: React.FC<{value: string; particle: boolean; birth?: boolean; onCommit: (v: string) => void; placeholder?: string}> =
    ({value, particle, birth, onCommit, placeholder}) => {
        const {api, effect, readOnly} = useEditor();
        const [pending, setPending] = useState<string | null>(null);
        const cancelled = useRef(false);
        const shown = pending ?? value;
        const check = (src: string): {ok: boolean; error?: string} => api.checkExpr(src, {particle, birth, vars: effect.vars, params: effect.params});
        const r = shown.trim() ? check(shown) : {ok: true};
        const finish = (text: string): void => {
            if (cancelled.current) {
                cancelled.current = false;
                setPending(null);
                return;
            }
            if (text === value) {
                setPending(null);
                return;
            }
            if (!text.trim() || check(text).ok) {
                onCommit(text);
                setPending(null);
            } else {
                // 写错的不存：粒子照旧用上一版，输入框留着这一版标红
                setPending(text);
            }
        };
        return (
            <span className={`ped-expr${r.ok ? '' : ' is-error'}`}>
                <input
                    value={shown}
                    spellCheck={false}
                    disabled={readOnly}
                    placeholder={placeholder ?? (particle ? 'p.random * 40' : 'sin(time) * 20')}
                    onFocus={() => {
                        cancelled.current = false;
                        setPending(shown);
                    }}
                    onChange={ev => setPending(ev.target.value)}
                    onBlur={ev => finish(ev.target.value)}
                    onKeyDown={ev => {
                        ev.stopPropagation();
                        if (ev.key === 'Enter') {
                            (ev.target as HTMLInputElement).blur();
                        } else if (ev.key === 'Escape') {
                            cancelled.current = true;
                            (ev.target as HTMLInputElement).blur();
                        }
                    }}
                />
                {!r.ok ? <span className="ped-expr-error">{pending !== null && pending !== value ? t('未保存：{error}', {error: r.error ?? ''}) : r.error}</span> : null}
            </span>
        );
    };

/* ---- 挂在参数上 ------------------------------------------------------------------ */

export const BoundChip: React.FC<{path: string; bind: Bind; kind: CellKind}> = ({path, bind, kind}) => {
    const ed = useEditor();
    const [at, setAt] = useState<{anchor: PopRect; beside: PopRect | null} | null>(null);
    const btn = useRef<HTMLButtonElement>(null);
    const param = ed.effect.params.find(p => p.id === bind.param);
    const name = param?.name ?? bind.param;
    return (
        <>
            <button ref={btn} type="button" className={`ped-bound${at ? ' is-open' : ''}`} disabled={ed.readOnly} data-bound={bind.param}
                title={t('已绑定到参数「{name}」', {name})}
                onClick={ev => setAt(at ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget)})}>
                <span className="ped-param-dot" />
                <span className="ped-bound-name">{name}</span>
                {kind !== 'colour' && bind.scale !== 1 ? <span className="ped-bound-k">× {fmt(bind.scale)}</span> : null}
            </button>
            {at ? (
                <AnchorPop anchor={at.anchor} beside={at.beside} opener={btn.current} label={name} width={232} onClose={() => setAt(null)}>
                    {kind === 'colour' ? null : (
                        <div className="p2-field">
                            <span className="p2-field-label">{t('倍率')}</span>
                            <NumberField value={bind.scale} step={0.1} scale={0.1}
                                onChange={v => ed.replace(setSource(ed.layer, path, {kind: 'param', bind: {...bind, scale: v}}), `${ed.layer.id}:bind:${path}`)} />
                        </div>
                    )}
                    <div className="anchor-pop-row">
                        <button type="button" className="p2-text-button" onClick={() => {
                            setAt(null);
                            ed.select({kind: 'param', id: bind.param});
                        }}>{t('查看参数')}</button>
                        <button type="button" className="p2-text-button" onClick={() => {
                            setAt(null);
                            ed.replace(setSource(ed.layer, path, {kind: 'value'}));
                        }}>{t('解除绑定')}</button>
                    </div>
                </AnchorPop>
            ) : null}
        </>
    );
};

/* ---- 随时间变 -------------------------------------------------------------------- */

/** 一颗实心的小曲线钮：这一格按发射器的时间走一条曲线。点开改曲线、一轮多长、循不循环。 */
export const TimeButton: React.FC<{path: string; mod: Modulate; range: boolean; suffix?: string}> = ({path, mod, range, suffix}) => {
    const ed = useEditor();
    const [at, setAt] = useState<{anchor: PopRect; beside: PopRect | null} | null>(null);
    const btn = useRef<HTMLButtonElement>(null);
    const write = (next: Modulate): void => ed.replace(setSource(ed.layer, path, {kind: 'time', mod: next}), `${ed.layer.id}:mod:${path}`);
    const duration = Number(ed.layer.duration) || 0;
    const values = mod.keys.map(k => k[1]);
    return (
        <>
            <CurveButton ref={btn} points={mod.keys} open={Boolean(at)} disabled={ed.readOnly} title={t('随时间变化')}
                onClick={ev => setAt(at ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget)})} />
            {at ? (
                <CurvePop anchor={at.anchor} beside={at.beside} opener={btn.current} label={t('随时间变化')} points={mod.keys}
                    onLive={keys => write({...mod, keys})} onCommit={keys => write({...mod, keys})}
                    min={range ? 0 : -100000} max={range ? 20 : 100000}
                    viewMin={range ? 0 : Math.min(0, ...values)} viewMax={range ? Math.max(2, ...values) : Math.max(1, ...values) * 1.25}
                    shapes={range ? [
                        {label: t('不变'), points: [[0, 1], [1, 1]]}, {label: t('渐强'), points: [[0, 0], [1, 1]]},
                        {label: t('渐弱'), points: [[0, 1], [1, 0]]}, {label: t('脉冲'), points: [[0, 0], [0.3, 1], [1, 0]]}
                    ] : []}
                    xLabel={duration > 0 ? t('本周期') : t('时间')} yLabel={range ? t('倍率') : ''}
                    formatY={v => `${fmt(v)}${range ? '×' : (suffix ?? '')}`} onClose={() => setAt(null)}>
                    {duration > 0 ? null : (
                        <div className="p2-field">
                            <span className="p2-field-label">{t('周期')}</span>
                            <NumberField value={mod.cycle} min={0.05} max={3600} step={0.1} scale={0.1} suffix={t('秒')} onChange={v => write({...mod, cycle: Math.max(0.05, v)})} />
                            <div className="p2-seg">
                                <button type="button" className={mod.repeat ? '' : 'is-on'} onClick={() => write({...mod, repeat: false})}>{t('单次')}</button>
                                <button type="button" className={mod.repeat ? 'is-on' : ''} onClick={() => write({...mod, repeat: true})}>{t('循环')}</button>
                            </div>
                        </div>
                    )}
                </CurvePop>
            ) : null}
        </>
    );
};

/** 这一格现在是什么来源；是参数或式子时返回替换掉数字框的东西，否则 null。 */
export const useSourceCell = (path: string, kind: CellKind): {node: React.ReactNode | null; time: Modulate | null} => {
    const ed = useEditor();
    const src = sourceOf(ed.layer, path);
    if (src.kind === 'param') {
        return {node: <BoundChip path={path} bind={src.bind} kind={kind} />, time: null};
    }
    if (src.kind === 'expr') {
        const birth = BIRTH_PATHS.includes(path);
        return {node: <ExprInput value={src.expr} particle={birth} birth={birth}
            onCommit={v => ed.replace(setSource(ed.layer, path, v.trim() ? {kind: 'expr', expr: v} : {kind: 'value'}), `${ed.layer.id}:expr:${path}`)} />, time: null};
    }
    return {node: null, time: src.kind === 'time' ? src.mod : null};
};
