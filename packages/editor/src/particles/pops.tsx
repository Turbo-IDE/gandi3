import React, {useState} from 'react';
import {LuBrush, LuPlus} from 'react-icons/lu';
import {ColourField, NumberField, Segmented} from '@/paint2/ui/bits';
import {StopsBar} from '@/paint2/ui/GradientEditor';
import {AnchorPop, type PopRect} from '@/ui/AnchorPop';
import {PickCard, PickCards} from '@/ui/PickCards';
import {engine} from '@/vm/engine';
import type {Api} from './api';
import {useEditor} from './ctx';
import {
    type Any, type Effect, type KidWhen, type Layer, LIMITS, clone, gradientCss, iconEffect, randomColourSetter, uniqueId
} from './model';
import type {Backdrop} from './usePreview';
import {DemoThumb, EffectThumb, Live} from './thumbs';
import {t, tm} from '@/i18n';

/**
 * 粒子编辑器的弹层。选东西的都是同一种卡片（PickCards）：图是粒子引擎现画的，鼠标停上去真的放起来。
 * 弹层贴着触发它的那张卡片的外沿（右卡片里的往左弹），不盖住自己那一行。
 */

export interface PopAt {
    anchor: PopRect;
    beside: PopRect | null;
    opener: Element | null;
}

/* ---- 造型 ---------------------------------------------------------------------- */

/** 一张造型的引用（和 fx-core 的 costumeReference 同一个格式）：挂在别的角色上也找得到。 */
export const costumeRef = (target: Any, costume: Any): string => `costume-ref:${encodeURIComponent(JSON.stringify({
    targetId: target.id, targetName: target.getName?.() || target.sprite?.name || '', stage: Boolean(target.isStage),
    costumeName: costume.name, assetId: costume.assetId || costume.asset?.assetId || ''
}))}`;

/** 引用 → 给人看的名字。 */
/** 效果自己带着的图（模板里内嵌的那种），不是哪个角色的造型。 */
export const isInlineImage = (source: string): boolean => /^(data:|blob:|https?:)/i.test(source);

export const costumeLabel = (source: string): string => {
    if (isInlineImage(source)) {
        // 地址本身不是名字：一长串 data:image/svg+xml… 谁也看不懂
        return t('内置贴图');
    }
    if (source.startsWith('costume-ref:')) {
        try {
            const ref = JSON.parse(decodeURIComponent(source.slice('costume-ref:'.length)));
            return ref.costumeName;
        } catch {
            return source;
        }
    }
    return source.replace(/^costume:/, '').slice(0, 24);
};

export interface CostumeEntry {
    ref: string;
    name: string;
    owner: string;
    url: string | null;
}

/*
 * 造型的图是整张的 data: 地址，一行要用好几次（下拉上的小图、弹层里的卡片），每次现取太贵。
 * 按「哪些角色的哪些造型」记一份，造型变了（加、删、改）签名跟着变。
 */
let costumeCache: {sig: string; list: CostumeEntry[]} | null = null;

/** 作品里所有造型（按角色排）。 */
export const allCostumes = (): CostumeEntry[] => {
    const targets = (((engine.vm as Any)?.runtime?.targets ?? []) as Any[]).filter(x => x.isOriginal !== false);
    const sig = targets.map(x => x.id + ':' + ((x.getCostumes?.() ?? []) as Any[]).map(c => (c.assetId ?? '') + '/' + c.name).join(',')).join('|');
    if (costumeCache?.sig === sig) {
        return costumeCache.list;
    }
    const out: CostumeEntry[] = [];
    for (const target of targets) {
        for (const c of (target.getCostumes?.() ?? []) as Any[]) {
            let url: string | null = null;
            try {
                url = c.asset?.encodeDataURI?.() ?? null;
            } catch {
                // 取不到图就只写名字
            }
            out.push({ref: costumeRef(target, c), name: c.name, owner: target.isStage ? t('舞台') : target.getName?.() ?? '', url});
        }
    }
    costumeCache = {sig, list: out};
    return out;
};

export const costumeUrl = (source: string): string | null =>
    (isInlineImage(source) ? source : allCostumes().find(c => c.ref === source)?.url ?? null);

const CostumeCards: React.FC<{selected?: string[]; onPick: (ref: string) => void; lead?: React.ReactNode; cols?: number}> = ({selected = [], onPick, lead, cols = 4}) => (
    <div className="ped-pop-scroll">
        <PickCards cols={cols}>
            {lead}
            {allCostumes().map(c => (
                <PickCard key={c.ref} name={c.name} title={`${c.owner} · ${c.name}`} contain selected={selected.includes(c.ref)} onClick={() => onPick(c.ref)}>
                    {c.url ? <img src={c.url} alt="" draggable={false} /> : null}
                </PickCard>
            ))}
        </PickCards>
    </div>
);

/** 只选一张造型（形状 = 造型、流场图、多张随机、法线贴图）。 */
export const CostumePop: React.FC<{at: PopAt; selected?: string[]; onPick: (ref: string) => void; onClose: () => void}> = ({at, selected, onPick, onClose}) => (
    <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('选择造型')} onClose={onClose}>
        <CostumeCards selected={selected} onPick={onPick} />
    </AnchorPop>
);

/* ---- 样子 ---------------------------------------------------------------------- */

export const PRIMITIVES: {value: string; label: string}[] = [
    {value: 'soft', label: tm('柔光')}, {value: 'circle', label: tm('圆形')}, {value: 'square', label: tm('方形')}, {value: 'streak', label: tm('线条')},
    {value: 'ring', label: tm('圆环')}, {value: 'star', label: tm('星形')}, {value: 'spark', label: tm('十字光')}, {value: 'flame', label: tm('火焰')}
];

/** 这一层是多张造型的序列帧时，换「样式」里的贴图等于换第一帧（appearance.source 一直是第一帧）。 */
export const withFirstFrame = (look: Any, ref: string): Record<string, unknown> => {
    const frames = Array.isArray(look.frames) ? look.frames as {source: string; d: number}[] : [];
    return frames.length ? {'appearance.frames': [{...frames[0], source: ref}, ...frames.slice(1)]} : {};
};

const primitiveIcon =(value: string): Effect => iconEffect({appearance: {primitive: value, aspect: value === 'streak' ? 0.22 : 1}, curves: {color: [[0, '#ffffff'], [1, '#ffffff']]}});

export const LookPop: React.FC<{at: PopAt; onClose: () => void}> = ({at, onClose}) => {
    const ed = useEditor();
    const look = (ed.layer.appearance ?? {}) as Any;
    const image = Boolean(look.source);
    return (
        <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('样式')} onClose={onClose}>
            <PickCards cols={4}>
                {PRIMITIVES.map(p => (
                    <PickCard key={p.value} name={t(p.label)} selected={!image && look.primitive === p.value} data={{look: p.value}}
                        onClick={() => ed.patch({'appearance.primitive': p.value, 'appearance.source': '', 'appearance.sources': [], 'appearance.frames': []})}>
                        <DemoThumb api={ed.api} id={`prim-${p.value}`} make={() => primitiveIcon(p.value)} />
                    </PickCard>
                ))}
            </PickCards>
            <div className="anchor-pop-title">{t('贴图')}</div>
            <CostumeCards selected={image ? [look.source] : []} onPick={ref => ed.patch({'appearance.source': ref, 'appearance.sources': [], ...withFirstFrame(look, ref)})}
                lead={<PickCard name={t('绘制新贴图')} blank title={t('在当前角色中新建造型作为贴图，并转到造型页签绘制')} onClick={() => {
                    onClose();
                    ed.paintTexture();
                }}><LuBrush size={22} /></PickCard>} />
        </AnchorPop>
    );
};

/* ---- 颜色 ---------------------------------------------------------------------- */

const RAMPS: [number, string][][] = [
    [[0, '#fff1b2'], [0.3, '#ffb347'], [0.7, '#e6420d'], [1, '#642213']],
    [[0, '#e8fbff'], [0.5, '#58bfff'], [1, '#3a4bd8']],
    [[0, '#ffffff'], [1, '#ffffff']],
    [[0, '#9aa0aa'], [1, '#4a4d55']],
    [[0, '#ff5f6d'], [0.33, '#ffc371'], [0.66, '#47e891'], [1, '#4d9fff']],
    [[0, '#c9ff8a'], [1, '#1f9d55']]
];

/** 颜色那一行现在显示的渐变：随寿命变的那条，或者「每颗随机」的那条。 */
export const colourOf = (layer: Layer): {stops: [number, string][]; random: boolean} => {
    const setter = randomColourSetter(layer);
    return setter ? {stops: setter.source.stops as [number, string][], random: true} :
        {stops: ((layer.curves as Any)?.color ?? [[0, '#ffffff'], [1, '#ffffff']]) as [number, string][], random: false};
};

export const GradientPop: React.FC<{at: PopAt; onClose: () => void}> = ({at, onClose}) => {
    const ed = useEditor();
    const {stops, random} = colourOf(ed.layer);
    const [selected, setSelected] = useState(0);
    const here = Math.min(selected, stops.length - 1);
    const bar = stops.map(([pos, colour]) => ({at: pos, colour}));
    const write = (next: [number, string][], asRandom = random): void => {
        const clean = next.slice(0, LIMITS.stops).map(([pos, c]) => [Math.round(pos * 1000) / 1000, c] as [number, string]);
        const setters = ((ed.layer.setters as Any[]) ?? []).filter(s => s !== randomColourSetter(ed.layer));
        if (asRandom) {
            const id = randomColourSetter(ed.layer)?.id ?? uniqueId('colour', setters.map(s => s.id));
            ed.patch({
                'curves.color': [[0, '#ffffff'], [1, '#ffffff']],
                setters: [...setters, {id, on: true, stage: 'init', target: 'color', op: 'set', group: 'look', source: {mode: 'gradient', stops: clean, over: 'random'}}]
            }, `${ed.layer.id}:colour`);
        } else {
            ed.patch({'curves.color': clean, setters}, `${ed.layer.id}:colour`);
        }
    };
    const fromBar = (next: {at: number; colour: string}[]): void => write(next.map(s => [s.at, s.colour]));
    return (
        <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('颜色')} width={292} className="ped-grad-pop" onClose={onClose}>
            <div className="ped-swatches">
                {RAMPS.map((r, i) => (
                    <button type="button" key={i} className="ped-swatch" style={{backgroundImage: gradientCss(r)}} aria-label={t('预设渐变 {n}', {n: i + 1})}
                        onClick={() => {
                            setSelected(0);
                            write(clone(r));
                        }} />
                ))}
            </div>
            <StopsBar stops={bar} selected={here} onSelect={setSelected} onLive={fromBar} onEnd={fromBar} onChange={fromBar} />
            <div className="anchor-pop-row">
                <ColourField value={stops[here]?.[1] ?? '#ffffff'} onChange={v => write(stops.map((s, i) => (i === here ? [s[0], v] : s)))} />
                <span className="ped-cell" style={{flex: '0 0 96px'}}>
                    <NumberField value={Math.round((stops[here]?.[0] ?? 0) * 100)} label={random ? t('位置') : t('生命周期')} suffix="%" min={0} max={100}
                        onChange={v => write(stops.map((s, i) => (i === here ? [v / 100, s[1]] : s) as [number, string]).sort((a, b) => a[0] - b[0]))} />
                </span>
            </div>
            <Segmented value={random ? 'random' : 'life'} options={[{value: 'life', label: t('随生命周期变化')}, {value: 'random', label: t('随机取色')}]}
                onChange={v => write(stops, v === 'random')} />
        </AnchorPop>
    );
};

/* ---- 演示用的小效果 -------------------------------------------------------------- */

const FLAT = [[0, 1], [1, 1]];
const DEMO: Layer = {
    id: 'demo', name: 'demo', x: 0, y: 0, rate: 60, burst: 0, life: [0.9, 1.1], speed: [52, 62], direction: 0, spread: 360, size: [8, 12], maximum: 600,
    curves: {alpha: [[0, 1], [1, 0]], color: [[0, '#8fd3ff'], [1, '#ffffff']], size: FLAT, speed: FLAT, rotation: [[0, 0], [1, 0]]}, appearance: {primitive: 'soft'}
};
const demo = (id: string, patch: Record<string, unknown>, extra: Layer[] = []): Effect => ({
    id: `demo-${id}`, name: 'demo', rev: 0, params: [], vars: [], code: {}, main: 'demo', layers: [{...clone(DEMO), ...patch}, ...extra]
});

/* ---- 力场 ---------------------------------------------------------------------- */

export const FORCES: {type: string; label: string; create: Record<string, unknown>; demo: Record<string, unknown>}[] = [
    {type: 'curl', label: tm('噪声场'), create: {strength: 80, scale: 0.02, speed: 0.5, radius: 0}, demo: {strength: 220, scale: 0.035}},
    {type: 'turbulence', label: tm('湍流'), create: {strength: 60, scale: 0.06, speed: 2, radius: 0}, demo: {strength: 140, scale: 0.07, speed: 2}},
    {type: 'vortex', label: tm('涡旋', '粒子'), create: {strength: 160, pull: 20, x: 0, y: 40, radius: 200, falloff: 'linear'}, demo: {strength: 300, pull: 0, x: 0, y: 0, radius: 200}},
    {type: 'attract', label: tm('吸引'), create: {strength: 200, x: 0, y: 80, radius: 0, falloff: 'none', target: 'point'}, demo: {strength: 260, x: 0, y: 0, radius: 0}},
    {type: 'limit', label: tm('速度限制'), create: {strength: 120}, demo: {strength: 26}},
    {type: 'drag', label: tm('区域阻尼'), create: {strength: 300, x: 0, y: 60, radius: 80}, demo: {strength: 520, x: 0, y: 0, radius: 46}},
    {type: 'flow', label: tm('流场贴图'), create: {strength: 200, width: 480, height: 360, source: ''}, demo: {}}
];

const forceDemo = (f: typeof FORCES[number]): Effect => demo(`force-${f.type}`, f.type === 'flow' ? {motion: {windX: 90}} : {
    forces: [{id: 'f', on: true, type: f.type, ...f.demo}],
    ...(f.type === 'attract' ? {speed: [90, 100]} : f.type === 'limit' ? {speed: [60, 160]} : {})
});

export const ForcePop: React.FC<{at: PopAt; onClose: () => void}> = ({at, onClose}) => {
    const ed = useEditor();
    const forces = ((ed.layer.forces as Any[]) ?? []);
    return (
        <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('添加力场')} onClose={onClose}>
            <PickCards cols={4}>
                {FORCES.map(f => (
                    <PickCard key={f.type} name={t(f.label)} data={{force: f.type}} live={() => <Live controller={ed.controller} api={ed.api} effect={forceDemo(f)} />}
                        onClick={() => {
                            const id = uniqueId(`${f.type}${forces.length + 1}`, forces.map(x => x.id));
                            onClose();
                            ed.patch({forces: [...forces, {id, on: true, type: f.type, ...clone(f.create)}]}, null);
                            ed.setUi('open:forces', id);
                        }}>
                        <DemoThumb api={ed.api} id={`force-${f.type}`} make={() => forceDemo(f)} />
                    </PickCard>
                ))}
            </PickCards>
        </AnchorPop>
    );
};

/* ---- 子粒子 -------------------------------------------------------------------- */

export const KID_WHEN: {when: KidWhen; label: string; card: string}[] = [
    {when: 'death', label: tm('消亡时'), card: tm('消亡时')},
    {when: 'collision', label: tm('碰撞时'), card: tm('碰撞时')},
    {when: 'birth', label: tm('出生时'), card: tm('出生时')},
    {when: 'interval', label: tm('每隔'), card: tm('按时间间隔')},
    {when: 'distance', label: tm('每移动'), card: tm('按移动距离')},
    {when: 'life', label: tm('生命周期达到'), card: tm('中途转换')}
];

/*
 * 每种时机的演示效果只做一份：悬停预览（thumbs.tsx 的 Live）按效果对象的身份重建，每次渲染给一个新对象，
 * 它就在同一块画布上销毁再新建，丢掉的 WebGL 上下文建不回来，卡片变成一块白。
 */
const kidDemos = new Map<KidWhen, Effect>();
const kidDemo = (when: KidWhen): Effect => {
    let e = kidDemos.get(when);
    if (!e) {
        e = makeKidDemo(when);
        kidDemos.set(when, e);
    }
    return e;
};

const makeKidDemo = (when: KidWhen): Effect => {
    const child: Layer = {id: 'k', name: 'k', x: 0, y: 0, eventOnly: true, rate: 0, burst: 0, life: [0.25, 0.45], speed: [30, 70], spread: 360, size: [4, 6], maximum: 900,
        curves: {alpha: [[0, 1], [1, 0]], color: [[0, '#ffe08a'], [1, '#ff7a3d']], size: [[0, 1], [1, 0.3]], speed: FLAT, rotation: [[0, 0], [1, 0]]},
        appearance: {primitive: 'soft', blend: 'add'}};
    const kid = (o: Record<string, unknown>): Any[] => [{id: 'e1', on: true, when, target: 'k', count: 8, probability: 1, every: 0.1, inheritVelocity: 0, inheritColor: false, inheritSize: false, inheritVars: true, notify: '', ...o}];
    const parent = {rate: 9, life: [0.8, 0.8], speed: [62, 62], size: [9, 11], maximum: 200};
    switch (when) {
    case 'death': return demo('kid-death', {...parent, events: kid({count: 9})}, [child]);
    // 预览里没有东西可撞：拿「落到同一个高度就消失」来画碰到地面溅起来的样子
    case 'collision': return demo('kid-hit', {...parent, rate: 12, direction: 180, spread: 50, life: [0.7, 0.7], speed: [80, 80], events: kid({when: 'death', count: 5})}, [{...child, direction: 0, spread: 120}]);
    case 'birth': return demo('kid-birth', {...parent, rate: 5, events: kid({count: 7})}, [child]);
    case 'interval': return demo('kid-interval', {...parent, rate: 6, events: kid({count: 1, every: 0.09})}, [{...child, speed: [0, 6]}]);
    case 'distance': return demo('kid-distance', {...parent, rate: 6, events: kid({count: 1, every: 9})}, [{...child, speed: [0, 2], life: [0.5, 0.7]}]);
    default: return demo('kid-become', {...parent, rate: 22, curves: {...clone(DEMO.curves), alpha: [[0, 1], [1, 0.8]], color: [[0, '#ffe08a'], [1, '#ff7a3d']]},
        events: kid({count: 1, at: 0.5, unit: 'life', become: true, inheritVelocity: 0.5})},
    [{...child, eventOnly: false, life: [0.7, 1], speed: [14, 24], size: [22, 30], appearance: {primitive: 'soft'},
        curves: {...clone(child.curves), alpha: [[0, 0.55], [1, 0]], color: [[0, '#9aa0aa'], [1, '#5a5d66']], size: [[0, 0.8], [1, 1.5]]}}]);
    }
};

export const KidPop: React.FC<{at: PopAt; taken?: KidWhen[]; onPick: (when: KidWhen) => void; onClose: () => void}> = ({at, taken = [], onPick, onClose}) => {
    const ed = useEditor();
    return (
        <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('添加子粒子')} onClose={onClose}>
            <PickCards cols={3}>
                {KID_WHEN.map(k => (
                    <PickCard key={k.when} name={t(k.card)} data={{kid: k.when}} disabled={taken.includes(k.when)}
                        title={taken.includes(k.when) ? t('每个图层只能有一条「转换为」规则') : undefined} live={() => <Live controller={ed.controller} api={ed.api} effect={kidDemo(k.when)} />}
                        onClick={() => {
                            onClose();
                            onPick(k.when);
                        }}>
                        <DemoThumb api={ed.api} id={`kid-${k.when}`} make={() => kidDemo(k.when)} />
                    </PickCard>
                ))}
            </PickCards>
        </AnchorPop>
    );
};

/* ---- 加一层 -------------------------------------------------------------------- */

export const LayerPop: React.FC<{
    at: PopAt;
    api: Api;
    controller: Any;
    /** null = 空白；否则是模板的 id。 */
    onPick: (from: string | null) => void;
    duplicate?: {name: string; disabled: boolean; onClick: () => void};
    onClose: () => void;
}> = ({at, api, controller, onPick, duplicate, onClose}) => {
    // 「雨水涟漪（脚本）」是两层带代码的，不当一层的起点
    const templates = api.builtin().filter(a => a.id !== 'rainRipples');
    const pick = (from: string | null): void => {
        onClose();
        onPick(from);
    };
    return (
        <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('添加图层')} onClose={onClose}>
            <PickCards cols={4}>
                <PickCard name={t('空白')} blank data={{layer: ''}} onClick={() => pick(null)}><LuPlus size={22} /></PickCard>
                {templates.map(a => (
                    <PickCard key={a.id} name={a.name} data={{layer: a.id}} live={() => <Live controller={controller} api={api} effect={a} />} onClick={() => pick(a.id)}>
                        <EffectThumb api={api} effect={a} />
                    </PickCard>
                ))}
            </PickCards>
            {duplicate ? (
                <div className="anchor-pop-row">
                    <button type="button" className="p2-text-button" disabled={duplicate.disabled} onClick={() => {
                        onClose();
                        duplicate.onClick();
                    }}>{t('复制「{name}」', {name: duplicate.name})}</button>
                </div>
            ) : null}
        </AnchorPop>
    );
};

/* ---- 换效果 -------------------------------------------------------------------- */

export const EffectPop: React.FC<{
    at: PopAt;
    api: Api;
    controller: Any;
    current: Effect;
    onOpen: (id: string | null) => void;
    onRename: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onClose: () => void;
}> = ({at, api, controller, current, onOpen, onRename, onDuplicate, onDelete, onClose}) => {
    const mine = api.mine();
    const act = (fn: () => void) => (): void => {
        onClose();
        fn();
    };
    return (
        <AnchorPop anchor={at.anchor} beside={at.beside} opener={at.opener} label={t('切换效果')} onClose={onClose}>
            <div className="ped-pop-scroll">
                <PickCards cols={3}>
                    {mine.map(a => (
                        <PickCard key={a.id} name={a.name} selected={a.id === current.id} data={{effect: a.id}}
                            live={() => <Live controller={controller} api={api} effect={a} />} onClick={act(() => onOpen(a.id))}>
                            <EffectThumb api={api} effect={a} />
                        </PickCard>
                    ))}
                    <PickCard name={t('新建')} blank data={{effect: ''}} onClick={act(() => onOpen(null))}><LuPlus size={22} /></PickCard>
                </PickCards>
            </div>
            <div className="anchor-pop-row">
                <button type="button" className="p2-text-button" disabled={Boolean(current.builtin)} onClick={act(onRename)}>{t('重命名')}</button>
                <button type="button" className="p2-text-button" onClick={act(onDuplicate)}>{t('复制')}</button>
                <button type="button" className="p2-text-button ped-danger" disabled={Boolean(current.builtin)} onClick={act(onDelete)}>{t('删除')}</button>
            </div>
        </AnchorPop>
    );
};

/* ---- 预览背景 ------------------------------------------------------------------ */

export const BACKDROPS: {value: Backdrop; label: string}[] = [
    {value: 'dark', label: tm('深色')}, {value: 'light', label: tm('浅色')}, {value: 'checker', label: tm('棋盘格')}, {value: 'stage', label: tm('舞台')}
];

export const BackdropPop: React.FC<{at: PopAt; value: Backdrop; onPick: (v: Backdrop) => void; onClose: () => void}> = ({at, value, onPick, onClose}) => (
    <AnchorPop anchor={at.anchor} beside={null} align="end" opener={at.opener} label={t('预览背景')} onClose={onClose}>
        <div className="ped-backdrops">
            {BACKDROPS.map(b => (
                <button type="button" key={b.value} className={`crv-shape${b.value === value ? ' is-on' : ''}`} data-backdrop={b.value} onClick={() => onPick(b.value)}>
                    <span className={`ped-bg-chip is-${b.value}`} />
                    <span>{t(b.label)}</span>
                </button>
            ))}
        </div>
    </AnchorPop>
);
