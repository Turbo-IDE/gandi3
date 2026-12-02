import React, {useRef, useState} from 'react';
import {LuCode, LuPlus, LuX} from 'react-icons/lu';
import {popRect} from '@/ui/AnchorPop';
import {useEditor} from '../ctx';
import {type Any, LIMITS, fmt, gradientCss} from '../model';
import {CostumePop, GradientPop, LookPop, PRIMITIVES, colourOf, costumeLabel, costumeUrl, type PopAt} from '../pops';
import {LifeCurve, More, N, Num, OnOff, Pick, Range, Row, Seg, Sel, SubRow, Toggle, type LifeCurveDef} from '../rows';
import {FrameStrip, framesOf} from './FrameStrip';
import {BoundChip, besideOf} from '../sources';
import {sourceOf} from '../model';
import {LayerIcon} from '../thumbs';
import {localCurve} from './Move';
import {t, tm} from '@/i18n';

/**
 * 「外观」：长什么样。
 *
 * 主区：样子（内置形状或一张造型；是造型时紧跟着序列帧）、大小、颜色（一条渐变就是整个控件）、不透明度（一条曲线）、混合。
 * 「更多」：拖尾、光、旋转、朝向、宽高比、贴图的另几样（多张随机、法线贴图）、着色器。
 */

const SIZE_LIFE: LifeCurveDef = {
    path: 'curves.size', title: tm('生命周期内大小'), min: 0, max: 20, viewMin: 0, viewMax: 2, unit: '×', yLabel: tm('大小', '粒子'),
    shapes: [
        {label: tm('不变'), points: [[0, 1], [1, 1]]}, {label: tm('渐大'), points: [[0, 0.3], [1, 1]]},
        {label: tm('渐小'), points: [[0, 1], [1, 0]]}, {label: tm('先大后小'), points: [[0, 0.4], [0.3, 1], [1, 0]]}
    ]
};
const ALPHA_LIFE: LifeCurveDef = {
    path: 'curves.alpha', title: tm('生命周期内不透明度'), min: 0, max: 1, viewMin: 0, viewMax: 1, unit: '', yLabel: tm('不透明度'),
    shapes: [
        {label: tm('不变'), points: [[0, 1], [1, 1]]}, {label: tm('淡出'), points: [[0, 1], [1, 0]]},
        {label: tm('淡入淡出'), points: [[0, 0], [0.15, 1], [0.8, 1], [1, 0]]}, {label: tm('闪烁'), points: [[0, 1], [0.2, 0.2], [0.4, 1], [0.6, 0.2], [0.8, 1], [1, 0]]}
    ]
};
const ROTATION_LIFE: LifeCurveDef = {
    path: 'curves.rotation', title: tm('生命周期内旋转'), min: -36000, max: 36000, viewMin: -360, viewMax: 360, unit: '°', yLabel: tm('旋转'),
    shapes: [
        {label: tm('无旋转'), points: [[0, 0], [1, 0]]}, {label: tm('180°'), points: [[0, 0], [1, 180]]}, {label: tm('360°'), points: [[0, 0], [1, 360]]}
    ]
};

const BLENDS = [{value: 'alpha', label: tm('正常')}, {value: 'add', label: tm('相加', '粒子')}, {value: 'screen', label: tm('滤色')}, {value: 'multiply', label: tm('正片叠底')}, {value: 'distort', label: tm('扭曲')}];
const TRAILS = [{value: 'none', label: tm('关')}, {value: 'particles', label: tm('粒子尾迹')}, {value: 'ribbon', label: tm('条带')}, {value: 'each', label: tm('逐粒子条带')}];
/** 序列帧从哪来：不播、一张图切成格、多张造型。 */
type Anim = 'none' | 'sheet' | 'frames';
const ANIMS: {value: Anim; label: string}[] = [{value: 'none', label: tm('无')}, {value: 'sheet', label: tm('切分图集')}, {value: 'frames', label: tm('多张造型')}];
/** 播放方式（引擎 frames.js 的 FRAME_MODES）。 */
const FRAME_MODES = [
    {value: 'fps', label: tm('循环')}, {value: 'once', label: tm('播放一次')}, {value: 'pingpong', label: tm('来回')}, {value: 'life', label: tm('按生命周期')}
];
const ORIENTS = [{value: 'fixed', label: tm('固定', '粒子')}, {value: 'velocity', label: tm('沿速度')}, {value: 'stretch', label: tm('拉伸')}];

/** 刚打开「着色器」时写进去的那一段（和引擎模板「圆点」一样）。 */
export const SHADER_START = `// 柔和圆点：越靠近边缘越透明
vec4 look(Particle p) {
    float d = length(p.local);
    float a = 1.0 - smoothstep(0.0, 1.0, d);
    return vec4(p.color.rgb, p.color.a * a * a);
}
`;

export const LookGroup: React.FC = () => {
    const ed = useEditor();
    const l = ed.layer;
    const look = (l.appearance ?? {}) as Any;
    const trail = (l.trail ?? {}) as Any;
    const light = (l.lighting ?? {}) as Any;
    const image = Boolean(look.source);
    const sheet = Number(look.columns) > 1 || Number(look.rows) > 1;
    const seq = framesOf(look);
    /** 序列帧的来源：数据说了算；选了「切分图集」但还是 1 × 1 时，靠界面记着那一下。 */
    const anim: Anim = seq.length ? 'frames' : sheet || ed.ui[`look.anim:${l.id}`] === 'sheet' ? 'sheet' : 'none';
    const animated = anim === 'frames' ? seq.length > 1 : sheet;
    const many = ((look.sources as string[]) ?? []);
    const {stops} = colourOf(l);
    const colourBind = sourceOf(l, 'curves.color');
    const [pop, setPop] = useState<{kind: 'look' | 'colour' | 'sources' | 'normal'; at: PopAt} | null>(null);
    const lookBtn = useRef<HTMLButtonElement>(null);
    /** 按图的长宽比认帧数：横着一排正方形的帧是几列，竖着一排是几行。extra 是一起写进去的别的字段（换来源时清掉多张造型）。 */
    const detectFrames = (extra: Record<string, unknown> = {}): void => {
        const url = costumeUrl(String(look.source));
        if (!url) {
            if (Object.keys(extra).length) {
                ed.patch(extra, null);
            }
            return;
        }
        const img = new Image();
        img.onload = () => {
            const w = img.naturalWidth;
            const h = img.naturalHeight;
            if (!w || !h) {
                return;
            }
            const columns = w >= h ? Math.min(64, Math.max(1, Math.round(w / h))) : 1;
            const rows = h > w ? Math.min(64, Math.max(1, Math.round(h / w))) : 1;
            ed.patch({...extra, 'appearance.columns': columns, 'appearance.rows': rows}, null);
        };
        img.src = url;
    };
    /** 换序列帧的来源。改成多张造型时，现在这张贴图就是第一帧；随机贴图和它不能同时用，一并清掉。 */
    const pickAnim = (next: Anim): void => {
        if (next === anim) {
            return;
        }
        ed.setUi(`look.anim:${l.id}`, next);
        const first = seq[0]?.source ?? String(look.source);
        if (next === 'none') {
            ed.patch({'appearance.frames': [], 'appearance.source': first, 'appearance.columns': 1, 'appearance.rows': 1}, null);
        } else if (next === 'sheet') {
            detectFrames({'appearance.frames': [], 'appearance.source': first});
        } else {
            ed.patch({'appearance.frames': [{source: first, d: 1}], 'appearance.columns': 1, 'appearance.rows': 1, 'appearance.sources': []}, null);
        }
    };
    const open = (kind: 'look' | 'colour' | 'sources' | 'normal') => (ev: React.MouseEvent<HTMLElement>): void =>
        setPop(pop?.kind === kind ? null : {kind, at: {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget), opener: ev.currentTarget}});

    const set: string[] = [];
    if ((trail.mode ?? 'none') !== 'none') {
        set.push(t('拖尾 {mode}', {mode: t(TRAILS.find(x => x.value === trail.mode)?.label ?? '')}));
    }
    if (Number(light.emission) > 0) {
        set.push(t('自发光 {v}', {v: fmt(light.emission)}));
    } else if (Number(light.illuminate) > 0) {
        set.push(t('照明 {v}', {v: fmt(light.illuminate)}));
    }
    const rot = (l.rotation as number[]) ?? [0, 360];
    if (rot[0] !== 0 || rot[1] !== 360) {
        set.push(t('旋转 {a}–{b}°', {a: fmt(rot[0]), b: fmt(rot[1])}));
    }
    const spin = (l.spin as number[]) ?? [0, 0];
    if (spin[0] || spin[1]) {
        set.push(t('自转'));
    }
    if (look.orient && look.orient !== 'fixed') {
        set.push(t(ORIENTS.find(o => o.value === look.orient)?.label ?? ''));
    }
    if (Math.abs(Number(look.aspect ?? 1) - 1) > 0.001) {
        set.push(t('宽高比 {v}', {v: fmt(look.aspect)}));
    }
    if (look.shader?.on) {
        set.push(t('着色器'));
    }

    return (
        <>
            <Row label={t('样式')}>
                <button ref={lookBtn} type="button" className={`p2-select ped-look${pop?.kind === 'look' ? ' is-open' : ''}`} disabled={ed.readOnly} onClick={open('look')}>
                    {image && costumeUrl(String(look.source)) ?
                        <span className="ped-thumb is-costume"><img src={costumeUrl(String(look.source)) ?? ''} alt="" draggable={false} /></span> :
                        <LayerIcon api={ed.api} layer={{appearance: {primitive: look.primitive, aspect: look.primitive === 'streak' ? 0.22 : 1}, curves: {color: [[0, '#ffffff'], [1, '#ffffff']]}}} size={44} />}
                    <span className="p2-select-value">{image ? costumeLabel(String(look.source)) : t(PRIMITIVES.find(p => p.value === look.primitive)?.label ?? '')}</span>
                    <svg className="p2-select-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
            </Row>
            {image ? (
                <>
                    <Row label={t('序列帧')} title={t('切分图集：一张贴图里排着同样大小的帧。多张造型：每帧一张造型，可分别设置时长')}>
                        <Pick value={anim} options={ANIMS.map(a => ({value: a.value, label: t(a.label)}))} onChange={pickAnim} />
                    </Row>
                    {anim === 'sheet' ? (
                        <SubRow>
                            <Num path="appearance.columns" suffix={t('列')} min={1} max={64} int />
                            <Num path="appearance.rows" suffix={t('行')} min={1} max={64} int />
                            {ed.readOnly ? null : (
                                <button type="button" className="p2-text-button is-quiet" onClick={() => detectFrames()}
                                    title={t('按图的长宽比认：一排正方形的帧是几列，一竖排是几行')}>{t('按图识别')}</button>
                            )}
                        </SubRow>
                    ) : null}
                    {anim === 'frames' ? <FrameStrip /> : null}
                    {animated ? (
                        <>
                            <Row label={t('播放方式')} title={t('播放一次：播完停在最后一帧。按生命周期：每颗粒子从出生到消失正好播一遍，适合爆炸、烟团')}>
                                <Sel path="appearance.frameMode" options={FRAME_MODES.map(m => ({value: m.value, label: t(m.label)}))} />
                            </Row>
                            {look.frameMode !== 'life' ? <SubRow><Num path="appearance.fps" suffix={t('帧/秒')} min={0} max={120} /></SubRow> : null}
                            <Row label={t('起始帧')} title={t('随机：每颗粒子从随机的一帧开始播放')}>
                                <Pick value={look.randomFrame ? 'random' : 'first'} options={[{value: 'first', label: t('第一帧')}, {value: 'random', label: t('随机')}]}
                                    onChange={v => ed.set('appearance.randomFrame', v === 'random')} />
                            </Row>
                            <Row label={t('帧间混合')}><Toggle path="appearance.frameBlend" /></Row>
                        </>
                    ) : null}
                </>
            ) : null}
            <Row label={t('大小', {_: '粒子'})} sources={[{path: 'size', label: t('大小', {_: '粒子'}), kind: 'range'}]}>
                <Range path="size" min={0.01} max={2048} />
                <LifeCurve def={localCurve(SIZE_LIFE)} />
            </Row>
            <Row label={t('颜色')} sources={[{path: 'curves.color', label: t('颜色'), kind: 'colour'}]}>
                <span className="ped-cell" data-path="curves.color">
                    <button type="button" className={`ped-grad${pop?.kind === 'colour' ? ' is-open' : ''}`} disabled={ed.readOnly} style={{backgroundImage: gradientCss(stops)}}
                        title={t('颜色')} aria-label={t('颜色')} onClick={open('colour')} />
                    {colourBind.kind === 'param' ? <BoundChip path="curves.color" bind={colourBind.bind} kind="colour" /> : null}
                </span>
            </Row>
            <Row label={t('不透明度')}><LifeCurve def={localCurve(ALPHA_LIFE)} bar /></Row>
            <Row label={t('混合模式')} title={t('相加：叠加越多越亮（火焰、光效）。滤色：提亮但不过曝。正片叠底：叠加越多越暗（烟尘）。扭曲：扭曲后方画面（热浪）')}>
                <Seg path="appearance.blend" options={BLENDS.map(b => ({value: b.value, label: t(b.label)}))} />
            </Row>
            {look.blend === 'distort' ? <SubRow><Num path="appearance.distort" label={t('最大偏移')} suffix={t('像素')} min={0} max={200} track /></SubRow> : null}
            <More id="look" set={set} names={t('拖尾 · 光照 · 旋转 · 自转 · 朝向 · 宽高比 · 着色器')}>
                <Row label={t('拖尾')}><Seg path="trail.mode" options={TRAILS.map(x => ({value: x.value, label: t(x.label)}))} /></Row>
                {trail.mode === 'particles' ? <SubRow><Num path="trail.spacing" label={t('间距')} min={0.1} max={1000} step={0.5} /></SubRow> : null}
                {trail.mode === 'ribbon' ? (
                    <>
                        <SubRow><Num path="trail.spacing" label={t('间距')} min={0.1} max={1000} step={0.5} /><Num path="trail.width" label={t('宽')} min={0.1} max={1000} /></SubRow>
                        <SubRow><Num path="trail.lifetime" label={t('持续')} suffix={t('秒')} min={0.01} max={30} step={0.05} /><Num path="trail.breakDistance" label={t('断开距离')} min={1} max={100000} title={t('单帧移动距离超过此值（如瞬移）时，拖尾断开并重新开始')} /></SubRow>
                    </>
                ) : null}
                {trail.mode === 'each' ? (
                    <>
                        <SubRow><Num path="trail.spacing" label={t('间距')} min={0.1} max={1000} step={0.5} /><Num path="trail.width" label={t('宽')} min={0.1} max={1000} /></SubRow>
                        <SubRow><Num path="trail.segments" label={t('段数')} min={2} max={32} int track /></SubRow>
                    </>
                ) : null}
                <Row label={t('光照')} title={t('自发光：自身发光。照明：安装光照扩展后照亮周围')}>
                    <Num path="lighting.emission" label={t('自发光')} min={0} max={8} step={0.1} />
                    <Num path="lighting.illuminate" label={t('照明')} min={0} max={8} step={0.1} />
                </Row>
                {Number(light.illuminate) > 0 ? <Row label={t('照明范围')}><Num path="lighting.radius" min={1} max={100000} /></Row> : null}
                <Row label={t('接收光照')} title={t('受场景中的光源照亮')}><Toggle path="lighting.receive" /></Row>
                <Row label={t('旋转')} sources={[{path: 'rotation', label: t('旋转'), kind: 'range'}]}>
                    <Range path="rotation" suffix="°" min={-36000} max={36000} />
                    <LifeCurve def={localCurve(ROTATION_LIFE)} />
                </Row>
                <Row label={t('自转')} sources={[{path: 'spin', label: t('自转'), kind: 'range'}]}><Range path="spin" suffix={t('°/秒')} min={-36000} max={36000} /></Row>
                <Row label={t('朝向', {_: '粒子'})} title={t('沿速度：始终朝向运动方向。拉伸：速度越快拉得越长（雨丝、流星）')}>
                    <Seg path="appearance.orient" options={ORIENTS.map(o => ({value: o.value, label: t(o.label)}))} />
                </Row>
                {look.orient === 'stretch' ? <SubRow><Num path="appearance.stretch" label={t('拉伸系数')} min={0} max={10} step={0.005} /></SubRow> : null}
                <Row label={t('宽高比')}><Num path="appearance.aspect" min={0.02} max={50} step={0.05} /></Row>
                {image ? (
                    <>
                        {anim === 'frames' ? null : <Row label={t('随机贴图')} title={t('每个粒子生成时从以下贴图中随机选取一张，适用于落叶、碎石、雪花等')}>
                            <span className="ped-chips">
                                {many.map((src, k) => (
                                    <span key={src + k} className="ped-chip" title={costumeLabel(src)}>
                                        {costumeUrl(src) ? <img src={costumeUrl(src) ?? ''} alt="" draggable={false} /> : <span>{costumeLabel(src).slice(0, 2)}</span>}
                                        {ed.readOnly ? null : <button type="button" aria-label={t('移除')} onClick={() => ed.set('appearance.sources', many.filter((_, i) => i !== k))}><LuX size={10} /></button>}
                                    </span>
                                ))}
                                {ed.readOnly || many.length >= LIMITS.sources ? null : (
                                    <button type="button" className="ped-chip is-add" title={t('添加贴图')} aria-label={t('添加贴图')} onClick={open('sources')}><LuPlus size={13} /></button>
                                )}
                            </span>
                        </Row>}
                        {light.receive !== false ? (
                            <Row label={t('法线贴图')} title={t('用于计算受光时的明暗')}>
                                <button type="button" className={`p2-select${pop?.kind === 'normal' ? ' is-open' : ''}`} disabled={ed.readOnly} onClick={open('normal')}>
                                    <span className="p2-select-value">{look.normalSource ? costumeLabel(String(look.normalSource)) : t('无')}</span>
                                </button>
                                {look.normalSource ? <N value={Number(look.normalStrength ?? 1)} label={t('强度')} min={0} max={4} step={0.1} width={86} onChange={v => ed.set('appearance.normalStrength', v)} /> : null}
                            </Row>
                        ) : null}
                        {look.normalSource && light.receive !== false ? <Row label={t('垂直翻转')}><Toggle path="appearance.flipY" /></Row> : null}
                    </>
                ) : null}
                <Row label={t('着色器')} title={t('使用 GLSL 自定义每个粒子的绘制方式')}>
                    <OnOff value={Boolean(look.shader?.on)} onChange={on => {
                        if (on && !String(look.shader?.code ?? '').trim()) {
                            ed.patch({'appearance.shader.on': true, 'appearance.shader.code': SHADER_START}, null);
                        } else {
                            ed.set('appearance.shader.on', on);
                        }
                        if (on) {
                            ed.openCode('shader');
                        }
                    }} />
                    {look.shader?.on ? <button type="button" className="p2-text-button" onClick={() => ed.openCode('shader')}><LuCode size={13} />{t('编辑')}</button> : null}
                </Row>
            </More>
            {pop?.kind === 'look' ? <LookPop at={pop.at} onClose={() => setPop(null)} /> : null}
            {pop?.kind === 'colour' ? <GradientPop at={pop.at} onClose={() => setPop(null)} /> : null}
            {pop?.kind === 'sources' ? <CostumePop at={pop.at} selected={many} onClose={() => setPop(null)}
                onPick={ref => ed.set('appearance.sources', many.includes(ref) ? many.filter(x => x !== ref) : [...(many.length ? many : look.source ? [String(look.source)] : []), ref].slice(0, LIMITS.sources))} /> : null}
            {pop?.kind === 'normal' ? <CostumePop at={pop.at} selected={look.normalSource ? [String(look.normalSource)] : []} onClose={() => setPop(null)}
                onPick={ref => {
                    setPop(null);
                    ed.set('appearance.normalSource', look.normalSource === ref ? '' : ref);
                }} /> : null}
        </>
    );
};

