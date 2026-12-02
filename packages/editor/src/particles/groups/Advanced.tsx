import React, {useState} from 'react';
import {LuCode} from 'react-icons/lu';
import {ColourField, Select} from '@/paint2/ui/bits';
import {StopsBar} from '@/paint2/ui/GradientEditor';
import {CurveEditor, type CurvePoint} from '@/ui/curve/CurveEditor';
import {CurveGlyph} from '@/ui/curve/CurveButton';
import {toast} from '@/ui/toast';
import {useEditor} from '../ctx';
import {type Any, type EffectVar, LIMITS, fmt, randomColourSetter, uniqueId, uniqueName} from '../model';
import {AddButton, Item, N, OnOff, Pick, Row, Stack, Text} from '../rows';
import {ExprInput} from '../sources';
import {t, tm} from '@/i18n';

/**
 * 「高级」：平时用不到的三样，默认收着。
 *
 *   粒子变量  每颗粒子自己带的数（整个效果共用一张表）：出生时给一个值，变化、代码、着色器都能读写
 *   变化      改任意一样东西的规则：出生时 / 每帧，设为 / 加上 / 乘以，值可以是数、随机、曲线、式子
 *   代码      用 JavaScript 写每颗粒子怎么动
 */

/** 刚打开「代码」时写进去的那一段。 */
export const CODE_START = `// 每个粒子生成时调用一次
function onSpawn(p, ctx) {
}

// 每帧对每个粒子调用（ctx.dt 为本帧时长，单位秒）
function onUpdate(p, ctx) {
}
`;

const TARGETS: {value: string; label: string; init?: boolean}[] = [
    {value: 'size', label: tm('大小', '粒子')}, {value: 'opacity', label: tm('不透明度')}, {value: 'color', label: tm('颜色')}, {value: 'speed', label: tm('速度', '粒子')},
    {value: 'rotation', label: tm('旋转')}, {value: 'spin', label: tm('自转')}, {value: 'vx', label: tm('水平速度')}, {value: 'vy', label: tm('垂直速度')},
    {value: 'life', label: tm('生命周期'), init: true}
];
const OVERS = [
    {value: 'progress', label: tm('生命周期进度')}, {value: 'age', label: tm('存活时间（秒）')}, {value: 'speed', label: tm('速度', '粒子')},
    {value: 'time', label: tm('发射器时间')}, {value: 'random', label: tm('粒子随机数')}
];
const OPS: Record<string, string> = {set: tm('设为'), add: tm('加上'), mul: tm('乘以')};
const NEW_VAR = '\u0000new';

const PRESETS: {label: string; make: () => Any}[] = [
    {label: tm('空白'), make: () => ({stage: 'update', target: 'size', op: 'mul', group: 'custom', source: {mode: 'curve', keys: [[0, 1], [1, 1]], over: 'progress'}})},
    {label: tm('随速度放大'), make: () => ({stage: 'update', target: 'size', op: 'mul', group: 'look', source: {mode: 'curve', keys: [[0, 0.3], [1, 1.5]], over: 'speed', span: 120}})},
    {label: tm('大小脉动'), make: () => ({stage: 'update', target: 'size', op: 'mul', group: 'look', source: {mode: 'curve', keys: [[0, 1], [0.25, 1.6], [0.5, 1], [0.75, 1.6], [1, 1]], over: 'age', span: 0.6}})}
];

const targetLabel = (target: string, vars: EffectVar[]): string => (target.startsWith('attr:') ?
    vars.find(a => a.id === target.slice(5))?.name ?? target.slice(5) : t(TARGETS.find(x => x.value === target)?.label ?? target));

/* ---- 一条变化点开之后 ------------------------------------------------------------ */

const SetterBody: React.FC<{item: Any; write: (patch: Record<string, unknown>, merge?: boolean) => void; newVar: () => string}> = ({item, write, newVar}) => {
    const ed = useEditor();
    const vars = ed.effect.vars;
    const src = (item.source ?? {mode: 'const', value: 1}) as Any;
    const init = item.stage === 'init';
    const colour = item.target === 'color';
    const [stop, setStop] = useState(0);
    const setSrc = (patch: Record<string, unknown>, merge = true): void => write({source: {...src, ...patch}}, merge);
    const modes = colour ? [{value: 'const', label: t('单色')}, {value: 'gradient', label: t('渐变')}] :
        [{value: 'const', label: t('常量')}, {value: 'random', label: t('随机')}, {value: 'curve', label: t('曲线')}, {value: 'curve2', label: t('双曲线')}, {value: 'expr', label: t('表达式')}];
    const overs = [...OVERS.filter(o => !(init && (o.value === 'progress' || o.value === 'age'))).map(o => ({value: o.value, label: t(o.label)})),
        ...vars.map(a => ({value: `attr:${a.id}`, label: a.name}))];
    const stops = ((src.stops as [number, string][]) ?? [[0, '#ffffff'], [1, '#ffffff']]);
    const here = Math.min(stop, stops.length - 1);
    const writeStops = (next: {at: number; colour: string}[]): void => setSrc({stops: next.slice(0, LIMITS.stops).map(s => [Math.round(s.at * 1000) / 1000, s.colour])});
    const keys = ((src.keys as CurvePoint[]) ?? [[0, 1], [1, 1]]);
    const keys2 = ((src.keys2 as CurvePoint[]) ?? [[0, 1], [1, 1]]);
    const mode = colour && src.mode !== 'gradient' ? 'const' : String(src.mode ?? 'const');
    return (
        <>
            <Row label={t('触发时机')}>
                <Pick value={init ? 'init' : 'update'} options={[{value: 'init', label: t('出生时')}, {value: 'update', label: t('每帧')}]}
                    onChange={v => write({stage: v, ...(v === 'update' && item.target === 'life' ? {target: 'size'} : {})}, false)} />
            </Row>
            <Row label={t('目标')}>
                <Select value={String(item.target)} disabled={ed.readOnly}
                    options={[...TARGETS.filter(x => init || !x.init).map(x => ({value: x.value, label: t(x.label)})),
                        ...vars.map(a => ({value: `attr:${a.id}`, label: a.name})), {value: NEW_VAR, label: t('新建变量')}]}
                    onChange={v => {
                        if (v === NEW_VAR) {
                            const id = newVar();
                            if (id) {
                                write({target: `attr:${id}`}, false);
                            }
                            return;
                        }
                        write({target: v, ...(v === 'color' ? {source: {...src, mode: 'gradient'}} : src.mode === 'gradient' ? {source: {...src, mode: 'const'}} : {})}, false);
                    }} />
                <Pick value={String(item.op ?? 'set')} options={[{value: 'set', label: t('设为')}, {value: 'add', label: init ? t('加上') : t('每秒增加')}, {value: 'mul', label: t('乘以')}]}
                    onChange={v => write({op: v}, false)} />
            </Row>
            <Row label={t('数值')}><Pick value={mode} options={modes} onChange={v => setSrc(colour && v === 'const' ?
                {mode: 'gradient', stops: [[0, stops[0][1]], [1, stops[0][1]]], over: 'random'} : {mode: v}, false)} /></Row>
            {mode === 'const' && !colour ? <Row label=""><N value={Number(src.value ?? 1)} step={0.1} onChange={v => setSrc({value: v})} /></Row> : null}
            {mode === 'const' && colour ? <Row label=""><ColourField value={stops[0][1]} disabled={ed.readOnly} onChange={v => setSrc({mode: 'gradient', stops: [[0, v], [1, v]], over: 'random'})} /></Row> : null}
            {mode === 'random' ? (
                <Row label="">
                    <N value={Number(src.min ?? 0)} step={0.1} onChange={v => setSrc({min: v})} />
                    <span className="ped-dash">–</span>
                    <N value={Number(src.max ?? 1)} step={0.1} onChange={v => setSrc({max: v})} />
                </Row>
            ) : null}
            {['curve', 'curve2', 'gradient'].includes(mode) ? (
                <Row label={t('依据')}>
                    <Select value={String(src.over ?? 'progress')} options={overs} disabled={ed.readOnly} onChange={v => setSrc({over: v}, false)} />
                    {['age', 'speed', 'time'].includes(String(src.over)) || String(src.over).startsWith('attr:') ? (
                        <N value={Number(src.span ?? 1)} label={t('范围')} min={0.0001} step={0.1} suffix={src.over === 'age' || src.over === 'time' ? t('秒') : ''} width={92}
                            onChange={v => setSrc({span: Math.max(0.0001, v)})} />
                    ) : null}
                </Row>
            ) : null}
            {mode === 'curve' || mode === 'curve2' ? (
                <CurveEditor points={keys} onLive={k => setSrc({keys: k})} onCommit={k => setSrc({keys: k})} min={-100000} max={100000}
                    viewMin={Math.min(0, ...keys.map(k => k[1]))} viewMax={Math.max(1, ...keys.map(k => k[1])) * 1.2} height={110} disabled={ed.readOnly} formatY={v => fmt(v)}
                    xLabel={overs.find(o => o.value === src.over)?.label} yLabel={targetLabel(String(item.target), vars)} />
            ) : null}
            {mode === 'curve2' ? (
                <CurveEditor points={keys2} onLive={k => setSrc({keys2: k})} onCommit={k => setSrc({keys2: k})} min={-100000} max={100000}
                    viewMin={Math.min(0, ...keys2.map(k => k[1]))} viewMax={Math.max(1, ...keys2.map(k => k[1])) * 1.2} height={90} disabled={ed.readOnly} formatY={v => fmt(v)} />
            ) : null}
            {mode === 'gradient' ? (
                <>
                    <StopsBar stops={stops.map(([at, c]) => ({at, colour: c}))} selected={here} onSelect={setStop} onLive={writeStops} onEnd={writeStops} onChange={writeStops} />
                    <Row label=""><ColourField value={stops[here][1]} disabled={ed.readOnly} onChange={v => setSrc({stops: stops.map((s, i) => (i === here ? [s[0], v] : s))})} /></Row>
                </>
            ) : null}
            {mode === 'expr' ? (
                <Row label=""><ExprInput value={String(src.expr ?? '')} particle birth={init} placeholder={init ? 'p.random * 40' : 'sin(p.age * 6) * 20'} onCommit={v => setSrc({expr: v}, false)} /></Row>
            ) : null}
        </>
    );
};

/* ---- 这一节 -------------------------------------------------------------------- */

export const advancedSummary = (ed: ReturnType<typeof useEditor>): string[] => {
    const setters = ((ed.layer.setters as Any[]) ?? []).filter(s => s !== randomColourSetter(ed.layer));
    const script = (ed.layer.script ?? {}) as Any;
    return [
        ed.effect.vars.length ? t('{n} 个变量', {n: ed.effect.vars.length}) : '',
        setters.length ? t('{n} 个修改器', {n: setters.length}) : '',
        script.id && script.on !== false ? t('代码') : ''
    ].filter(Boolean);
};

export const AdvancedGroup: React.FC = () => {
    const ed = useEditor();
    const l = ed.layer;
    const vars = ed.effect.vars;
    const all = ((l.setters as Any[]) ?? []);
    const hiddenSetter = randomColourSetter(l);
    const setters = all.filter(s => s !== hiddenSetter);
    const script = (l.script ?? {}) as Any;
    const codeOn = Boolean(script.id) && script.on !== false;

    const addVar = (): string => {
        if (vars.length >= LIMITS.vars) {
            toast.warn(t('每个效果最多 {n} 个粒子变量', {n: LIMITS.vars}));
            return '';
        }
        const id = uniqueId(`var${vars.length + 1}`, vars.map(a => a.id));
        const name = uniqueName(t('变量 {n}', {n: vars.length + 1}), vars.map(a => a.name));
        ed.change(effect => ({...effect, vars: [...effect.vars, {id, name, default: 0, shader: false}]}));
        ed.setUi('open:vars', id);
        return id;
    };
    const writeVar = (id: string, patch: Partial<EffectVar>): void =>
        ed.change(effect => ({...effect, vars: effect.vars.map(a => (a.id === id ? {...a, ...patch} : a))}), {key: `var:${id}:${Object.keys(patch).join(',')}`});

    const writeSetters = (next: Any[], key: string | null = null): void => ed.patch({setters: hiddenSetter ? [...next, hiddenSetter] : next}, key);
    const addSetter = (make: () => Any): void => {
        if (all.length >= LIMITS.setters) {
            toast.warn(t('每个图层最多 {n} 个修改器', {n: LIMITS.setters}));
            return;
        }
        const id = uniqueId(`set${all.length + 1}`, all.map(s => s.id));
        writeSetters([...setters, {id, on: true, ...make()}]);
        ed.setUi('open:setters', id);
    };

    const setCode = (on: boolean): void => {
        if (on && !script.id) {
            const taken = Object.keys(ed.effect.code ?? {});
            if (taken.length >= LIMITS.code) {
                toast.warn(t('每个效果最多 {n} 段代码', {n: LIMITS.code}));
                return;
            }
            const id = uniqueId('code', taken);
            const layerId = l.id;
            ed.change(effect => ({
                ...effect,
                code: {...effect.code, [id]: {name: t('{name} 的代码', {name: l.name}), code: CODE_START}},
                layers: effect.layers.map(x => (x.id === layerId ? {...x, script: {id, on: true}} : x))
            }));
        } else {
            ed.set('script.on', on);
        }
        if (on) {
            ed.openCode('code');
        }
    };

    return (
        <>
            <Row label={t('粒子变量')} title={t('每个粒子独立存储的数值：生成时赋予初始值，修改器、代码和着色器均可读写')}>
                <Stack>
                    {vars.map(a => (
                        <Item key={a.id} id={a.id} group="vars"
                            items={[{label: t('删除'), dangerous: true, onClick: () => ed.change(effect => ({...effect, vars: effect.vars.filter(x => x.id !== a.id)}))}]}
                            summary={<><span className="ped-item-name">{a.name}</span><span className="ped-item-n">{fmt(a.default)}</span></>}>
                            <Row label={t('名称')}><Text value={a.name} onCommit={v => (v ? writeVar(a.id, {name: uniqueName(v, vars.filter(x => x.id !== a.id).map(x => x.name))}) : undefined)} /></Row>
                            <Row label={t('初始值')}><N value={a.default} step={0.1} onChange={v => writeVar(a.id, {default: v})} /></Row>
                            <Row label={t('传递给着色器')} title={t('在着色器中通过 p.custom 读取（仅前 4 个）')}><OnOff value={Boolean(a.shader)} onChange={on => writeVar(a.id, {shader: on})} /></Row>
                            <Row label={t('代码中访问')}><code className="ped-code-name">p.{a.id}</code></Row>
                        </Item>
                    ))}
                    <AddButton label={t('添加变量')} disabled={ed.readOnly || vars.length >= LIMITS.vars} onClick={() => addVar()} />
                </Stack>
            </Row>
            <Row label={t('修改器')} title={t('按规则修改粒子的任意属性：在生成时赋值，或每帧按曲线、表达式更新')}>
                <Stack>
                    {setters.map((s, k) => (
                        <Item key={s.id} id={s.id} group="setters" on={s.on !== false} draggable
                            onToggle={on => writeSetters(setters.map(x => (x.id === s.id ? {...x, on} : x)))}
                            onDropBefore={moving => {
                                const m = setters.find(x => x.id === moving);
                                if (m) {
                                    const rest = setters.filter(x => x.id !== moving);
                                    rest.splice(rest.findIndex(x => x.id === s.id), 0, m);
                                    writeSetters(rest);
                                }
                            }}
                            items={[
                                {label: s.on === false ? t('启用') : t('禁用'), onClick: () => writeSetters(setters.map(x => (x.id === s.id ? {...x, on: s.on === false} : x)))},
                                {label: t('删除'), dangerous: true, onClick: () => writeSetters(setters.filter((_, i) => i !== k))}
                            ]}
                            summary={<>
                                <span className="ped-item-when">{s.stage === 'init' ? t('出生时') : t('每帧')}</span>
                                <span className="ped-item-name">{targetLabel(String(s.target), vars)} {t(OPS[s.op] ?? '')}</span>
                                {s.source?.mode === 'curve' ? <span className="ped-item-spark"><CurveGlyph points={s.source.keys} width={30} height={14} /></span> : null}
                            </>}>
                            <SetterBody item={s} newVar={addVar}
                                write={(patch, merge = true) => writeSetters(setters.map(x => (x.id === s.id ? {...x, ...patch} : x)), merge ? `${l.id}:setter:${s.id}:${Object.keys(patch).join(',')}` : null)} />
                        </Item>
                    ))}
                    <AddButton label={t('添加修改器')} disabled={ed.readOnly || all.length >= LIMITS.setters} onClick={ev => {
                        const r = ev.currentTarget.getBoundingClientRect();
                        ed.menu({x: r.left, y: r.bottom + 4}, PRESETS.map(p => ({label: t(p.label), onClick: () => addSetter(p.make)})));
                    }} />
                </Stack>
            </Row>
            <Row label={t('代码')} title={t('使用 JavaScript 编写粒子行为，分别在生成、每帧、碰撞和消亡时执行')}>
                <OnOff value={codeOn} onChange={setCode} />
                {codeOn ? <button type="button" className="p2-text-button" onClick={() => ed.openCode('code')}><LuCode size={13} />{t('编辑')}</button> : null}
            </Row>
        </>
    );
};
