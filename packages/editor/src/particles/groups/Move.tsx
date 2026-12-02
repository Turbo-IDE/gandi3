import React, {useRef, useState} from 'react';
import {Select} from '@/paint2/ui/bits';
import {popRect} from '@/ui/AnchorPop';
import {engine} from '@/vm/engine';
import {physicsProps, type PhysicsProp} from '../api';
import {useEditor} from '../ctx';
import {type Any, LIMITS, fmt} from '../model';
import {CostumePop, FORCES, ForcePop, costumeLabel, type PopAt} from '../pops';
import {AddButton, Item, LifeCurve, More, N, Num, OnOff, Pick, Range, Row, Stack, SubRow, Text, type LifeCurveDef} from '../rows';
import {besideOf} from '../sources';
import {t, tm} from '@/i18n';

/**
 * 「运动」：活多久、往哪飞、被什么推着走。
 *
 * 主区：寿命、速度（行尾的小曲线是速度在一生里怎么变）、方向和散布、重力、阻力。
 * 「更多」：风、抖动、力场（一列）、碰撞、物理。
 */

export const SPEED_LIFE: LifeCurveDef = {
    path: 'curves.speed', title: tm('生命周期内速度'), min: 0, max: 20, viewMin: 0, viewMax: 2, unit: '×', yLabel: tm('速度', '粒子'),
    shapes: [
        {label: tm('不变'), points: [[0, 1], [1, 1]]}, {label: tm('减速'), points: [[0, 1], [1, 0.2]]},
        {label: tm('加速'), points: [[0, 0.5], [1, 1.5]]}, {label: tm('中途停顿'), points: [[0, 1], [0.4, 0], [0.6, 0], [1, 1.2]]}
    ]
};

/** 曲线定义里的字是 tm 标的，用的时候翻。 */
export const localCurve = (def: LifeCurveDef): LifeCurveDef => ({...def, title: t(def.title), yLabel: t(def.yLabel), shapes: def.shapes.map(s => ({...s, label: t(s.label)}))});

const RESPONSES = [{value: 'off', label: tm('关')}, {value: 'die', label: tm('销毁')}, {value: 'bounce', label: tm('反弹')}, {value: 'pierce', label: tm('穿透')}];

const spriteNames = (): string[] => (((engine.vm as Any)?.runtime?.targets ?? []) as Any[])
    .filter(x => !x.isStage && x.isOriginal !== false).map(x => String(x.getName()));

/* ---- 一个力场点开之后 ------------------------------------------------------------ */

const ForceBody: React.FC<{force: Any; write: (patch: Record<string, unknown>) => void}> = ({force: f, write}) => {
    const ed = useEditor();
    const [costumes, setCostumes] = useState<PopAt | null>(null);
    const centred = ['vortex', 'attract', 'drag'].includes(f.type) && !(f.type === 'attract' && f.target !== 'point');
    return (
        <>
            {f.type === 'attract' ? (
                <Row label={t('目标')}>
                    <Pick value={String(f.target ?? 'point')} options={[{value: 'point', label: t('点')}, {value: 'mouse', label: t('鼠标')}, {value: 'sprite', label: t('角色')}]}
                        onChange={v => write({target: v})} />
                </Row>
            ) : null}
            {f.type === 'attract' && f.target === 'sprite' ? (
                <Row label={t('角色')}>
                    <Select value={String(f.sprite ?? '')} disabled={ed.readOnly} onChange={v => write({sprite: v})}
                        options={[{value: '', label: t('选择角色')}, ...spriteNames().map(n => ({value: n, label: n}))]} />
                </Row>
            ) : null}
            {f.type === 'flow' ? (
                <>
                    <Row label={t('流场贴图')} title={t('用图像指定方向：红色通道控制水平方向（偏高向右、偏低向左），绿色通道控制垂直方向（偏高向下、偏低向上），中性灰表示静止')}>
                        <button type="button" className={`p2-select${costumes ? ' is-open' : ''}`} disabled={ed.readOnly}
                            onClick={ev => setCostumes(costumes ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget), opener: ev.currentTarget})}>
                            <span className="p2-select-value">{f.source ? costumeLabel(String(f.source)) : t('选择造型')}</span>
                        </button>
                    </Row>
                    <Row label={t('覆盖范围')}>
                        <N value={f.width} label={t('宽')} min={1} max={100000} onChange={v => write({width: v})} />
                        <N value={f.height} label={t('高')} min={1} max={100000} onChange={v => write({height: v})} />
                    </Row>
                </>
            ) : null}
            <Row label={f.type === 'vortex' ? t('旋转强度') : f.type === 'limit' ? t('最大速度') : t('强度')}
                title={f.type === 'attract' ? t('负值表示排斥') : f.type === 'vortex' ? t('正值为顺时针，负值为逆时针') : undefined}>
                <N value={f.strength} min={-100000} max={100000} onChange={v => write({strength: v})} />
            </Row>
            {f.type === 'vortex' ? <Row label={t('向心力')}><N value={f.pull} min={-100000} max={100000} onChange={v => write({pull: v})} /></Row> : null}
            {f.type === 'curl' || f.type === 'turbulence' ? (
                <>
                    <Row label={t('密度')} title={t('值越大，涡流越小越密集')}><N value={f.scale} min={0.0001} max={10} step={0.005} onChange={v => write({scale: v})} /></Row>
                    <Row label={t('变化速度')}><N value={f.speed} min={0} max={100} step={0.1} onChange={v => write({speed: v})} /></Row>
                </>
            ) : null}
            {centred ? (
                <Row label={t('中心')} title={t('相对于发射口的位置；也可在画布上拖动十字标记')}>
                    <N value={f.x} label="X" onChange={v => write({x: v})} />
                    <N value={f.y} label="Y" onChange={v => write({y: v})} />
                </Row>
            ) : null}
            {f.type !== 'limit' && f.type !== 'flow' ? (
                <Row label={t('范围')} title={t('0 表示作用于整个画面')}><N value={f.radius} min={0} max={100000} onChange={v => write({radius: v})} /></Row>
            ) : null}
            {centred && Number(f.radius) > 0 ? (
                <Row label={t('衰减')}>
                    <Pick value={String(f.falloff ?? 'linear')} options={[{value: 'none', label: t('无')}, {value: 'linear', label: t('线性')}, {value: 'smooth', label: t('平滑')}]}
                        onChange={v => write({falloff: v})} />
                </Row>
            ) : null}
            {costumes ? <CostumePop at={costumes} selected={f.source ? [String(f.source)] : []} onClose={() => setCostumes(null)}
                onPick={ref => {
                    setCostumes(null);
                    write({source: ref});
                }} /> : null}
        </>
    );
};

/* ---- 物理：字段表问物理扩展要 ------------------------------------------------------ */

const MAIN = ['mode', 'point.radius', 'point.friction', 'point.restitution', 'point.gravityScale', 'point.collidesWith', 'point.bidirectional', 'point.maximum'];
const FLUID = ['point.viscosity', 'point.surfaceTension'];
const VALUE_LABELS: Record<string, string> = {
    scene: tm('场景'), granular: tm('颗粒'), fluid: tm('流体'), fixed: tm('固定', '粒子'), size: tm('按粒子大小'), none: tm('无'), birth: tm('出生时'),
    drive: tm('持续驱动'), preserve: tm('保留'), clear: tm('清零'), relax: tm('松弛'), pressure: tm('压力'), group: tm('同组'), layers: tm('按图层')
};

const PhysicsField: React.FC<{d: PhysicsProp; value: Any; set: (v: Any) => void}> = ({d, value, set}) => {
    const ed = useEditor();
    const v = value ?? d.default;
    if (d.type === 'boolean') {
        return <OnOff value={Boolean(v)} onChange={set} />;
    }
    if (d.type === 'layers') {
        const all = v === 'all' || v === undefined;
        const on = new Set<number>(all ? [] : (Array.isArray(v) ? v : []));
        return (
            <div className="ped-groups16">
                <button type="button" className={all ? 'is-on' : ''} disabled={ed.readOnly} style={{gridColumn: 'span 2'}} onClick={() => set('all')}>{t('全部')}</button>
                {Array.from({length: 14}, (_, i) => i + 1).map(n => (
                    <button type="button" key={n} className={!all && on.has(n) ? 'is-on' : ''} disabled={ed.readOnly} onClick={() => {
                        const next = new Set(all ? [] : on);
                        if (next.has(n)) {
                            next.delete(n);
                        } else {
                            next.add(n);
                        }
                        set(next.size ? [...next].sort((a, b) => a - b) : 'all');
                    }}>{n}</button>
                ))}
            </div>
        );
    }
    if (d.values) {
        const options = d.values.map(x => ({value: x, label: VALUE_LABELS[x] ? t(VALUE_LABELS[x]) : x}));
        return d.values.length <= 3 ? <Pick value={String(v)} options={options} onChange={set} /> :
            <Select value={String(v)} options={options} disabled={ed.readOnly} onChange={set} />;
    }
    if (d.type === 'number') {
        return <N value={Number(v)} min={d.min} max={d.max} step={d.integer ? 1 : (d.max !== undefined && d.max <= 1 ? 0.01 : 0.1)} int={d.integer} suffix={d.unit} onChange={set} />;
    }
    return <Text value={String(v ?? '')} onCommit={set} />;
};

const PhysicsRows: React.FC = () => {
    const ed = useEditor();
    const physics = (ed.layer.physics ?? {on: false}) as Any;
    const props = physicsProps();
    const [all, setAll] = useState(false);
    if (!physics.on) {
        return null;
    }
    if (!props) {
        return null;
    }
    const mode = physics.mode ?? 'scene';
    const shown = props.filter(d => MAIN.includes(d.key) || (mode === 'fluid' && FLUID.includes(d.key)));
    const rest = props.filter(d => !shown.includes(d));
    const get = (key: string): Any => key.split('.').reduce((o: Any, k) => o?.[k], physics);
    const row = (d: PhysicsProp): React.ReactNode => (
        <Row key={d.key} label={d.label.replace(/^物理/, '') || d.label}>
            <PhysicsField d={d} value={get(d.key)} set={v => ed.set(`physics.${d.key}`, v)} />
        </Row>
    );
    return (
        <>
            {shown.map(row)}
            {rest.length ? (
                <button type="button" className="ped-more is-inner" aria-expanded={all} onClick={() => setAll(!all)}>
                    <span>{all ? t('收起') : t('显示全部物理设置')}</span>
                </button>
            ) : null}
            {all ? rest.map(row) : null}
        </>
    );
};

/* ---- 这一节 -------------------------------------------------------------------- */

export const MoveGroup: React.FC = () => {
    const ed = useEditor();
    const l = ed.layer;
    const motion = (l.motion ?? {}) as Any;
    const hit = (l.collision ?? {}) as Any;
    const physics = (l.physics ?? {}) as Any;
    const forces = ((l.forces as Any[]) ?? []);
    const [adding, setAdding] = useState<PopAt | null>(null);
    const addBtn = useRef<HTMLButtonElement>(null);
    const response = hit.on ? String(hit.response ?? 'die') : 'off';
    const hasPhysics = Boolean(physicsProps());

    const set: string[] = [];
    if (motion.windX || motion.windY) {
        set.push(t('风力 {v}', {v: fmt(motion.windX || motion.windY)}));
    }
    if (motion.noise) {
        set.push(t('噪声扰动 {v}', {v: fmt(motion.noise)}));
    }
    if (forces.length) {
        set.push(forces.map(f => t(FORCES.find(k => k.type === f.type)?.label ?? f.type)).join('、'));
    }
    if (response !== 'off') {
        set.push(t('碰撞：{what}', {what: t(RESPONSES.find(r => r.value === response)?.label ?? '')}));
    }
    if (physics.on) {
        set.push(t('物理'));
    }

    const writeForces = (next: Any[], key: string | null = null): void => ed.patch({forces: next}, key);
    const forceItems = (f: Any, k: number): React.ReactNode => {
        const kind = FORCES.find(x => x.type === f.type);
        return (
            <Item key={f.id} id={f.id} group="forces" on={f.on !== false} draggable
                onToggle={on => writeForces(forces.map(x => (x.id === f.id ? {...x, on} : x)))}
                onDropBefore={moving => {
                    const m = forces.find(x => x.id === moving);
                    if (m) {
                        const rest = forces.filter(x => x.id !== moving);
                        rest.splice(rest.findIndex(x => x.id === f.id), 0, m);
                        writeForces(rest);
                    }
                }}
                items={[
                    {label: f.on === false ? t('启用') : t('禁用'), onClick: () => writeForces(forces.map(x => (x.id === f.id ? {...x, on: f.on === false} : x)))},
                    {label: t('删除'), dangerous: true, onClick: () => writeForces(forces.filter((_, i) => i !== k))}
                ]}
                summary={<>
                    <span className="ped-item-name">{t(kind?.label ?? f.type)}</span>
                    <span className="ped-item-n">{f.type === 'attract' && f.target === 'mouse' ? t('鼠标') : f.type === 'attract' && f.target === 'sprite' ? (f.sprite || '') : fmt(f.strength)}</span>
                </>}>
                <ForceBody force={f} write={patch => writeForces(forces.map(x => (x.id === f.id ? {...x, ...patch} : x)), `${l.id}:force:${f.id}:${Object.keys(patch).join(',')}`)} />
            </Item>
        );
    };

    return (
        <>
            <Row label={t('生命周期')} sources={[{path: 'life', label: t('生命周期'), kind: 'range'}]}><Range path="life" suffix={t('秒')} min={0.01} max={120} step={0.05} /></Row>
            <Row label={t('速度', {_: '粒子'})} sources={[{path: 'speed', label: t('速度', {_: '粒子'}), kind: 'range'}]}>
                <Range path="speed" min={-10000} max={10000} />
                <LifeCurve def={localCurve(SPEED_LIFE)} />
            </Row>
            <Row label={t('方向', {_: '粒子'})} title={t('0° 为正上方，顺时针递增；也可在画布上拖动箭头')} sources={[{path: 'direction', label: t('方向', {_: '粒子'})}, {path: 'spread', label: t('扩散角')}]}>
                <Num path="direction" suffix="°" />
                <Num path="spread" label={t('扩散角')} suffix="°" min={0} max={360} track />
            </Row>
            <Row label={t('重力')} title={t('向下的重力为负 Y 值；也可在画布上拖动蓝色控制点')} sources={[{path: 'motion.gravityX', label: t('重力 X')}, {path: 'motion.gravityY', label: t('重力 Y')}]}>
                <Num path="motion.gravityX" label="X" min={-10000} max={10000} />
                <Num path="motion.gravityY" label="Y" min={-10000} max={10000} />
            </Row>
            <Row label={t('阻尼')} title={t('使粒子速度随时间衰减')} sources={[{path: 'motion.drag', label: t('阻尼')}]}><Num path="motion.drag" min={0} max={100} step={0.05} /></Row>
            <More id="move" set={set} names={t('风力 · 噪声扰动 · 力场 · 碰撞 · 物理')}>
                <Row label={t('风力')} sources={[{path: 'motion.windX', label: t('风力 X')}, {path: 'motion.windY', label: t('风力 Y')}]}>
                    <Num path="motion.windX" label="X" min={-10000} max={10000} />
                    <Num path="motion.windY" label="Y" min={-10000} max={10000} />
                </Row>
                <Row label={t('噪声扰动')} title={t('每个粒子独立随机偏移')} sources={[{path: 'motion.noise', label: t('噪声扰动')}]}>
                    <Num path="motion.noise" label={t('幅度')} min={0} max={1000} />
                    <Num path="motion.frequency" label={t('频率')} suffix={t('次/秒')} min={0} max={100} step={0.05} />
                </Row>
                <Row label={t('力场')}>
                    <Stack>
                        {forces.map(forceItems)}
                        <AddButton ref={addBtn} label={t('添加力场')} disabled={ed.readOnly || forces.length >= LIMITS.forces}
                            onClick={ev => setAdding(adding ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget), opener: ev.currentTarget})} />
                    </Stack>
                </Row>
                <Row label={t('碰撞')} title={physics.on ? t('已启用物理，碰撞由物理世界处理') : undefined}>
                    <Pick value={response} options={RESPONSES.map(r => ({value: r.value, label: t(r.label)}))}
                        onChange={v => ed.patch(v === 'off' ? {'collision.on': false} : {'collision.on': true, 'collision.response': v}, null)} />
                </Row>
                {response === 'off' ? null : (
                    <>
                        <SubRow>
                            <Num path="collision.radius" label={t('半径')} min={0} max={1000} step={0.5} />
                            {response === 'bounce' ? <Num path="collision.restitution" label={t('弹性')} min={0} max={2} step={0.05} track /> : null}
                            {response === 'pierce' ? <Num path="collision.pierce" label={t('穿透')} suffix={t('次')} min={0} max={100} int /> : null}
                        </SubRow>
                        <Row label={t('舞台边缘碰撞')}><OnOff value={hit.edge !== false} onChange={on => ed.set('collision.edge', on)} /></Row>
                    </>
                )}
                <Row label={t('物理')} title={hasPhysics ? t('由物理世界模拟，适用于沙粒、流体等可堆积的效果。仅在舞台上生效') : t('安装物理扩展后可用')}>
                    <OnOff value={Boolean(physics.on)} onChange={on => ed.set('physics.on', on)} />
                </Row>
                <PhysicsRows />
            </More>
            {adding ? <ForcePop at={adding} onClose={() => setAdding(null)} /> : null}
        </>
    );
};
