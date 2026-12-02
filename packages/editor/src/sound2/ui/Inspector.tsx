/*
 * 右栏「属性」页 —— "选中了什么，就显示什么"。
 *
 * 设计文档 §2.3 的第二层全在这里：音量、声像、力度、淡入淡出、效果链。它是
 * 整个编辑器唯一的属性面板，所以必须是**泛型的** —— 四种形态、三种选中对象
 * 共用一份代码，不然会长出四个互相抄来抄去的面板。
 *
 * 效果链面板尤其不许写死：每个效果画几个滑块、每个滑块什么范围、旁边那句
 * 人话是什么，全部照 `audio/effects.ts` 的 `EFFECT_SPECS` 生成。加一种效果
 * 或给某个效果多一个参数时，这个文件一行都不用改 —— 这是 `Effect.params`
 * 被定义成宽松字典的全部理由（见 types.ts 的注释）。
 *
 * ---- 第二版的版式约束（UI-SPEC.md）----
 *
 * 这里**只画一页的内容**，外壳负责那个壳：右栏默认收起成一条 40px 图标带，
 * 点开才滑出 296px，同时只开一个页签。所以这个组件的根直接塞进
 * `.s2-rail-body`，自己不画标题栏、不画边框、不画阴影。
 *
 * 内容宽度只有 272px（296 减两边各 12 的内边距），第一版就是在这个宽度上把
 * 四块面板往下堆、堆到文字被 `…` 截断的。这一版的两条硬规矩：
 *
 * 1. **一次只展开一个分区**（第一个默认开，其余收起），展开状态记在模块级，
 *    右栏收起再打开还是原样。
 * 2. **文字永远不许截断**（铁律 3）。说明文字一律走 `.s2-hint`（tokens.css
 *    里已经强制换行），标题和名字也都允许换行 —— 宁可多一行，不许出省略号。
 */

import React, {useState} from 'react';
import type {
    Beats, Clip, Effect, EffectKind, EffectParamSpec, KeyChange, Midi, Note, Seconds, Track
} from '../model/types';
import {EFFECT_SPECS, defaultEffect} from '../audio/effects';
import EqCurve from './EqCurve';
import {noteName} from '../model/scale';
import {Btn, Hint, Row, Select, Slider} from './bits';
import {Icon} from './icons';
import './css/inspector.css';
import {t, tm} from '@/i18n';

/* ======================================================================
 * 选中了什么
 * ==================================================================== */

/**
 * 检查器认得的四种选中对象。
 *
 * 用可辨识联合而不是一堆可选字段，是为了让"选中轨道时不可能有音符属性"这
 * 件事由编译器保证 —— 属性面板最常见的 bug 就是把上一次选中留下的控件画在
 * 这一次的对象上。
 */
export type InspectorTarget =
    | {kind: 'none'}
    | {kind: 'track'; track: Track}
    | {kind: 'notes'; notes: Note[]; key?: KeyChange}
    | {kind: 'wave'; clip: Clip; effects: Effect[]};

export interface InspectorProps {
    target: InspectorTarget;
    /** 轨道的音量/声像/静音/独奏改动。 */
    onTrack?: (patch: Partial<Track>) => void;
    /** 音符的力度与长度。整批选中就整批改。 */
    onNotes?: (patch: {velocity?: number; length?: Beats}) => void;
    /** 移调，半音。音高对多选来说只有"移动多少"有意义，没有"设成多少"。 */
    onTranspose?: (semitones: number) => void;
    /** 波形形态：增益与淡入淡出。不给就把那几根滑块画成只读。 */
    onClip?: (patch: {gain?: number; fadeIn?: Seconds; fadeOut?: Seconds}) => void;
    /** 效果链改动。轨道的和波形的都走这一个 —— 效果链本身是同一个东西。 */
    onEffects?: (effects: Effect[]) => void;
    /**
     * 乐器下拉的备选项，由外面给（出厂乐器表在 `audio/instruments.ts`，
     * 检查器不该为了画一个下拉去加载 21 个采样）。
     * `value` 是外面自己定义的标识，原样回传。
     */
    instruments?: {value: string; label: string}[];
    /** 当前乐器在上面那张表里的标识。 */
    instrumentValue?: string;
    onInstrument?: (value: string) => void;
    /** 点[编辑音色]：切到音色形态。**不给就置灰** —— 这颗按钮不该有点了没反应这一档。 */
    onEditInstrument?: () => void;
    /** 置灰时鼠标停上去说一句为什么。 */
    editHint?: string;
}

/* ======================================================================
 * 折叠区：展开状态活得比组件长
 * ==================================================================== */

/**
 * 分区的展开状态，按 key 记在模块级。
 *
 * 不能放组件里：右栏一收起整棵树就卸载，回来全变成默认样子 —— 一个"每次
 * 打开都要重新展开三次"的面板，用两回就会被关掉不再打开。
 *
 * 也不放 localStorage：这是"我这会儿在调哪一块"，不是长期偏好。隔一星期
 * 打开还保持着上次那个奇怪的展开组合，反而像坏了。
 */
const openState = new Map<string, boolean>();

/** 读+写一个记忆状态。返回 [当前值, 翻转它]。 */
const useRemembered = (key: string, fallback: boolean): [boolean, () => void] => {
    const [, bump] = useState(0);
    const open = openState.get(key) ?? fallback;
    return [open, (): void => {
        openState.set(key, !open);
        bump(n => n + 1);
    }];
};

/**
 * 一个折叠分区。
 *
 * 和 `bits.tsx` 的 `Sec` 画的是同一套 DOM（`.s2-sec` / `.s2-section` /
 * `.s2-section-body` 都来自 tokens.css，样式一个字都没另写），区别只有一处：
 * 那个是非受控的，`open` 只当初值用，翻开翻合外面看不见，也就没法记住。
 * 这里改成受控 + 模块级记忆，见上面 `openState` 的注释。
 */
const Sec: React.FC<{
    /** 记忆用的键，要在整个模块里唯一且稳定。 */
    secKey: string;
    title: string;
    /** 只有每种选中对象的**第一个**分区给 true，见 UI-SPEC §4。 */
    defaultOpen?: boolean;
    right?: React.ReactNode;
    children: React.ReactNode;
}> = ({secKey, title, defaultOpen = false, right, children}) => {
    const [open, toggle] = useRemembered(secKey, defaultOpen);
    return (
        <div className="s2-sec">
            <button
                type="button"
                className={open ? 's2-section is-open' : 's2-section'}
                aria-expanded={open}
                onClick={toggle}
            >
                <Icon name="chevron" size={12} className="s2-caret" />
                <span>{title}</span>
                {right ? <span className="s2-sec-right">{right}</span> : null}
            </button>
            {open ? <div className="s2-section-body">{children}</div> : null}
        </div>
    );
};

/* ======================================================================
 * 标题与空状态
 * ==================================================================== */

/**
 * 面板顶上那一行"你选中的是什么"。
 *
 * 名字允许换行 —— 轨道名是用户自己起的，"和弦垫（副歌）"这种一定放不下，
 * 而截断掉后半截等于没写（铁律 3）。
 */
const Title: React.FC<{name: string; kind: string}> = ({name, kind}) => (
    <div className="s2-ins-title">
        <div className="s2-ins-title-name">{name}</div>
        <div className="s2-ins-title-kind">{kind}</div>
    </div>
);

/** 什么都没选中。空着一整块黑是最容易被当成"坏了"的状态（UI-SPEC §7）。 */
const NothingPicked: React.FC = () => (
    <div className="s2-empty">
        <Icon name="select" size={28} className="s2-empty-icon" />
        <div className="s2-empty-text">{t('选中轨道或音符后，此处显示其属性')}</div>
    </div>
);

/* ======================================================================
 * 效果链
 * ==================================================================== */

/**
 * 参数值显示成几位小数：步长小的多给一位，不然 0.35 显示成 0。
 *
 * 单位前面留一个空格 —— UI-SPEC 铁律 4，`12000 Hz` 不是 `12000Hz`。
 */
const fmtParam = (spec: EffectParamSpec, value: number): string => {
    const digits = spec.step >= 1 ? 0 : (spec.step >= 0.1 ? 1 : 2);
    const n = value.toFixed(digits);
    return spec.unit ? `${n} ${spec.unit}` : n;
};

/** 干湿比那句说明。它不在 `EFFECT_SPECS` 里（干湿是效果自带的字段，不是参数）。 */
const MIX_HINT = tm('原声与效果声的比例。为 0 时完全听不到该效果。');

/**
 * 一个效果的完整编辑行：标题 + 旁通 + 删除 + 一排参数（均衡还带那条曲线）。
 *
 * **导出**是因为混音台也要用它：总线和主输出上的效果没有右栏可去，参数得在
 * 混音台自己的浮窗里改。两处各写一遍的话，加一种效果就要改两个地方，而且
 * 「均衡自己画曲线」这种特例一定会漏掉一边。
 */
export const EffectRow: React.FC<{
    /** 记忆展开状态用。同一种效果加两次也要各记各的，所以带上序号。 */
    secKey: string;
    effect: Effect;
    onChange: (effect: Effect) => void;
    onRemove: () => void;
}> = ({secKey, effect, onChange, onRemove}) => {
    const [open, toggle] = useRemembered(secKey, false);
    /** 说明栏此刻在说哪一句。null = 没停在任何参数上，说效果本身。 */
    const [tip, setTip] = useState<string | null>(null);
    const spec = EFFECT_SPECS.find(s => s.kind === effect.kind);
    if (!spec) {
        return null;
    }
    const setParam = (key: string, value: number): void => {
        onChange({...effect, params: {...effect.params, [key]: value}});
    };
    return (
        <div className={effect.bypass ? 's2-fx is-off' : 's2-fx'}>
            <div className="s2-fx-head">
                <Btn
                    icon="chevron"
                    size="sm"
                    className={open ? 's2-fx-caret is-open' : 's2-fx-caret'}
                    title={open ? t('收起') : t('展开')}
                    onClick={toggle}
                />
                <span className="s2-fx-name">{t(spec.label)}</span>
                <Btn
                    icon={effect.bypass ? 'mute' : 'volume'}
                    size="sm"
                    on={!effect.bypass}
                    title={effect.bypass ? t('已旁通，点击可恢复') : t('旁通（A/B 对比用）')}
                    onClick={() => onChange({...effect, bypass: !effect.bypass})}
                />
                <Btn icon="trash" size="sm" title={t('删掉')} onClick={onRemove} />
            </div>
            {open ? (
                <div className="s2-fx-body">
                    {/*
                      * 均衡自己画一条可拖的曲线。
                      *
                      * 曲线**不替代**下面那排滑块，是加在它上面 —— 拖着调形状是
                      * 常态，但偶尔要输一个精确的频率，那时还得有滑块。
                      */}
                    {spec.custom === 'eq' ? (
                        <EqCurve effect={effect} spec={spec} onChange={onChange} />
                    ) : null}
                    {spec.hasMix ? (
                        <div
                            className="s2-fx-p"
                            title={t(MIX_HINT)}
                            onPointerEnter={() => setTip(t(MIX_HINT))}
                            onPointerLeave={() => setTip(null)}
                        >
                            <Row label={t('干湿')} value={`${Math.round(effect.mix * 100)} %`}>
                                <Slider
                                    value={effect.mix}
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    reset={0.25}
                                    aria-label={t('干湿比')}
                                    onChange={mix => onChange({...effect, mix})}
                                />
                            </Row>
                        </div>
                    ) : null}
                    {spec.params.map(p => (
                        <div
                            key={p.key}
                            className="s2-fx-p"
                            /* 原生 title 兜底：键盘和触屏没有"悬停"这回事。 */
                            title={p.hint ? t(p.hint) : undefined}
                            onPointerEnter={() => setTip(p.hint ? t(p.hint) : null)}
                            onPointerLeave={() => setTip(null)}
                        >
                            <Row
                                label={t(p.label)}
                                value={fmtParam(p, effect.params[p.key] ?? p.default)}
                            >
                                <Slider
                                    value={effect.params[p.key] ?? p.default}
                                    min={p.min}
                                    max={p.max}
                                    step={p.step}
                                    log={p.log}
                                    reset={p.default}
                                    aria-label={t(p.label)}
                                    onChange={v => setParam(p.key, v)}
                                />
                            </Row>
                        </div>
                    ))}
                    {/*
                      * 说明只留**一行**，鼠标停在哪个参数上就说哪个；没停在任何
                      * 参数上时说这个效果本身是干嘛的。
                      *
                      * 原来是每个参数底下各挂一句（UI-SPEC §2.3 的原意：不做
                      * tooltip，直接写出来）。那条规矩在两三个参数时是对的，但
                      * 一个三段均衡有七个参数、加起来十几行字 —— 面板里说明比
                      * 控件还多，反而没人看了。折中：说明还在面板上、不是要等的
                      * tooltip，但**同一时刻只出现一句**。
                      *
                      * 位置固定在最底下、并且**留足两行的高度**：跟着鼠标换内容
                      * 但不换位置、也不改变整块的高度，滑块就不会在指针底下跳。
                      */}
                    <div className="s2-fx-tip">{tip ?? t(spec.hint)}</div>
                </div>
            ) : null}
        </div>
    );
};

/**
 * 效果链分区。
 *
 * 一条效果一行发丝线隔开，**不给每条套一张圆角卡片**（UI-SPEC §5）——
 * 272px 宽的一列里塞六张小卡片，就是第一版那种"杂乱无章"。
 */
const EffectChain: React.FC<{
    effects: Effect[];
    defaultOpen: boolean;
    onChange?: (effects: Effect[]) => void;
}> = ({effects, defaultOpen, onChange}) => {
    const [adding, setAdding] = useState(false);
    if (!onChange) {
        return null;
    }
    const add = (kind: EffectKind): void => {
        setAdding(false);
        // 刚加上的那个直接展开：加效果的下一个动作一定是调它的参数。
        openState.set(fxKey(kind, effects.length), true);
        onChange([...effects, defaultEffect(kind)]);
    };
    return (
        <Sec
            secKey="fx"
            title={t('效果链')}
            defaultOpen={defaultOpen}
            right={effects.length ? String(effects.length) : null}
        >
            {effects.length === 0 && !adding ? (
                <Hint>{t('暂无效果。添加混响可使声音具有空间感。')}</Hint>
            ) : null}
            <div className="s2-fx-list">
                {effects.map((fx, i) => (
                    <EffectRow
                        key={`${fx.kind}-${i}`}
                        secKey={fxKey(fx.kind, i)}
                        effect={fx}
                        onChange={next => onChange(effects.map((old, j) => (j === i ? next : old)))}
                        onRemove={() => onChange(effects.filter((_, j) => j !== i))}
                    />
                ))}
            </div>
            {adding ? (
                <div className="s2-fx-add">
                    {EFFECT_SPECS.map(s => (
                        <Btn key={s.kind} size="sm" onClick={() => add(s.kind)}>{t(s.label)}</Btn>
                    ))}
                    <Btn icon="close" size="sm" title={t('不加了')} onClick={() => setAdding(false)} />
                </div>
            ) : (
                <Btn icon="plus" size="sm" onClick={() => setAdding(true)}>{t('加效果')}</Btn>
            )}
        </Sec>
    );
};

const fxKey = (kind: EffectKind, index: number): string => `fx.${index}.${kind}`;

/* ======================================================================
 * 检查器
 * ==================================================================== */

/**
 * 右栏「属性」页的全部内容。
 *
 * 外面把它塞进 `.s2-rail-body` 就行，标题栏和关闭按钮是外壳的事。什么都没
 * 选中时给一句话而不是一片空白 —— 空白会被当成"坏了"。
 */
export const Inspector: React.FC<InspectorProps> = ({
    target, onTrack, onNotes, onTranspose, onClip, onEffects,
    instruments, instrumentValue, onInstrument, onEditInstrument, editHint
}) => (
    <div className="s2 s2-ins">
        {target.kind === 'none' ? <NothingPicked /> : null}

        {target.kind === 'track' ? (
            <>
                <Title name={target.track.name} kind={trackKind(target.track)} />
                <TrackPart
                    track={target.track}
                    onTrack={onTrack}
                    instruments={instruments}
                    instrumentValue={instrumentValue}
                    onInstrument={onInstrument}
                    onEditInstrument={onEditInstrument}
                    editHint={editHint}
                />
                <EffectChain
                    effects={target.track.effects}
                    defaultOpen={false}
                    onChange={onEffects}
                />
            </>
        ) : null}

        {target.kind === 'notes' ? (
            <NotePart
                notes={target.notes}
                keySig={target.key}
                onNotes={onNotes}
                onTranspose={onTranspose}
            />
        ) : null}

        {target.kind === 'wave' ? (
            <>
                <Title name={t('这段声音')} kind={clipLengthText(target.clip)} />
                <ClipPart clip={target.clip} onClip={onClip} />
                <EffectChain
                    effects={target.effects}
                    defaultOpen={false}
                    onChange={onEffects}
                />
            </>
        ) : null}
    </div>
);

/* ---- 轨道 ---- */

const TrackPart: React.FC<{
    track: Track;
    onTrack?: (patch: Partial<Track>) => void;
    instruments?: {value: string; label: string}[];
    instrumentValue?: string;
    onInstrument?: (value: string) => void;
    onEditInstrument?: () => void;
    editHint?: string;
}> = ({track, onTrack, instruments, instrumentValue, onInstrument, onEditInstrument, editHint}) => (
    <>
        <Sec secKey="track.source" title={t('音源')} defaultOpen={true}>
            {/* 下拉自己占一整行：乐器名和按钮挤在一行，长一点的名字就要被 select 截掉。 */}
            <Select
                value={instrumentValue ?? ''}
                options={instruments ?? [{value: '', label: describeInstrument(track)}]}
                disabled={!instruments || !onInstrument}
                className="s2-ins-wide"
                aria-label={t('乐器')}
                onChange={v => onInstrument?.(v)}
            />
            <Btn
                icon="knob"
                size="sm"
                onClick={onEditInstrument}
                disabled={!onEditInstrument}
                title={onEditInstrument ? t('打开这条轨的音色面板') : editHint}
            >
                {t('编辑音色')}
            </Btn>
            <Hint>{t('更换乐器不会改动音符，是快速尝试不同音色的方式。')}</Hint>
            {/*
              * 按钮置灰时把原因写成一行字，不藏在 tooltip 里。
              * 浏览器根本不给 `disabled` 的按钮弹 title，藏那儿等于没写。
              */}
            {!onEditInstrument && editHint ? <Hint>{editHint}</Hint> : null}
        </Sec>
        <Sec secKey="track.mix" title={t('混音')}>
            <Row label={t('音量')} value={`${Math.round(track.volume * 100)} %`}>
                <Slider
                    value={track.volume}
                    min={0}
                    max={1}
                    step={0.01}
                    reset={0.8}
                    disabled={!onTrack}
                    aria-label={t('音量')}
                    onChange={volume => onTrack?.({volume})}
                />
            </Row>
            <Row label={t('声像')} value={panLabel(track.pan)}>
                <Slider
                    value={track.pan}
                    min={-1}
                    max={1}
                    step={0.01}
                    reset={0}
                    disabled={!onTrack}
                    aria-label={t('声像')}
                    onChange={pan => onTrack?.({pan})}
                />
            </Row>
            <Hint>{t('声像决定声音来自左侧还是右侧。将不同乐器分置于不同位置，可减少拥挤感。')}</Hint>
            <div className="s2-ins-pair">
                <Btn
                    icon="mute"
                    size="sm"
                    on={track.mute}
                    disabled={!onTrack}
                    onClick={() => onTrack?.({mute: !track.mute})}
                >
                    {t('静音')}
                </Btn>
                <Btn
                    icon="solo"
                    size="sm"
                    on={track.solo}
                    disabled={!onTrack}
                    onClick={() => onTrack?.({solo: !track.solo})}
                >
                    {t('独奏')}
                </Btn>
            </div>
        </Sec>
    </>
);

/** 标题第二行：这是一条什么轨。中点两边留空格，见 UI-SPEC 铁律 4。 */
const trackKind = (track: Track): string => t('轨道 · {p}', {p: describeInstrument(track)});

const describeInstrument = (track: Track): string => {
    switch (track.instrument.type) {
        case 'builtin':
            return t('出厂乐器 {p}', {p: track.instrument.index + 1});
        case 'drums':
            return t('打击乐');
        case 'synth':
            return t('合成器');
        default:
            return t('采样器');
    }
};

const panLabel = (pan: number): string => {
    if (Math.abs(pan) < 0.02) {
        return t('居中');
    }
    return pan < 0 ? t('左 {p}', {p: Math.round(-pan * 100)}) : t('右 {p}', {p: Math.round(pan * 100)});
};

/* ---- 音符 ---- */

const NotePart: React.FC<{
    notes: Note[];
    keySig?: KeyChange;
    onNotes?: (patch: {velocity?: number; length?: Beats}) => void;
    onTranspose?: (semitones: number) => void;
}> = ({notes, keySig, onNotes, onTranspose}) => {
    if (!notes.length) {
        return null;
    }
    // 多选时显示第一个的值：显示平均值会让"拖一下就全都变成平均值"变得很难解释。
    const first = notes[0];
    const many = notes.length > 1;
    return (
        <>
            <Title
                name={many ? t('{length} 个音符', {length: notes.length}) : noteText(first.pitch, keySig)}
                kind={many ? t('一起改') : t('音符')}
            />
            <Sec secKey="note.main" title={t('音符')} defaultOpen={true}>
                <Row label={t('力度')} value={String(Math.round(first.velocity))}>
                    <Slider
                        value={first.velocity}
                        min={1}
                        max={127}
                        step={1}
                        reset={100}
                        disabled={!onNotes}
                        aria-label={t('力度')}
                        onChange={velocity => onNotes?.({velocity})}
                    />
                </Row>
                <Hint>{t('演奏力度。同一段旋律中力度有起伏，听起来才不机械。')}</Hint>
                <Row label={t('长度')} value={t('{p} 拍', {p: round2(first.length)})}>
                    <Slider
                        value={first.length}
                        min={0.125}
                        max={8}
                        step={0.125}
                        reset={1}
                        disabled={!onNotes}
                        aria-label={t('长度')}
                        onChange={length => onNotes?.({length})}
                    />
                </Row>
                <Row label={t('音高')} value={many ? '—' : noteText(first.pitch, keySig)}>
                    <div className="s2-ins-steps">
                        <Btn
                            size="sm"
                            disabled={!onTranspose}
                            title={t('降八度')}
                            onClick={() => onTranspose?.(-12)}
                        >
                            {'-8va'}
                        </Btn>
                        <Btn
                            size="sm"
                            disabled={!onTranspose}
                            title={t('降半音')}
                            onClick={() => onTranspose?.(-1)}
                        >
                            {'−'}
                        </Btn>
                        <Btn
                            size="sm"
                            disabled={!onTranspose}
                            title={t('升半音')}
                            onClick={() => onTranspose?.(1)}
                        >
                            {'+'}
                        </Btn>
                        <Btn
                            size="sm"
                            disabled={!onTranspose}
                            title={t('升八度')}
                            onClick={() => onTranspose?.(12)}
                        >
                            {'+8va'}
                        </Btn>
                    </div>
                </Row>
                <Hint>{t('选中多个音符时，加减将整体移调，保持和弦关系不变。')}</Hint>
            </Sec>
        </>
    );
};

const noteText = (pitch: Midi, key?: KeyChange): string => noteName(pitch, key);

const round2 = (n: number): string => String(Math.round(n * 100) / 100);

/* ---- 波形 ---- */

/** 标题上那句"这段有多长"。秒和数字之间留空格，见 UI-SPEC 铁律 4。 */
const clipLengthText = (clip: Clip): string => {
    if (!clip.sampleRate) {
        return t('声音片段');
    }
    return t('{p} 秒', {p: round2(clip.length / clip.sampleRate)});
};

const ClipPart: React.FC<{
    clip: Clip;
    onClip?: (patch: {gain?: number; fadeIn?: Seconds; fadeOut?: Seconds}) => void;
}> = ({clip, onClip}) => {
    // gain 可以是一条折线，那种情况下这根滑块没意义，交给波形上的包络工具。
    const flat = typeof clip.gain === 'number';
    const gain = flat ? (clip.gain as number) : 1;
    return (
        <Sec secKey="clip.main" title={t('片段', {_: '编曲'})} defaultOpen={true}>
            <Row label={t('音量')} value={`${Math.round(gain * 100)} %`}>
                <Slider
                    value={gain}
                    min={0}
                    max={2}
                    step={0.01}
                    reset={1}
                    disabled={!onClip || !flat}
                    aria-label={t('音量')}
                    onChange={g => onClip?.({gain: g})}
                />
            </Row>
            {flat ? null : <Hint>{t('此声音已绘制增益包络，请在波形上拖动控制点调整音量。')}</Hint>}
            <Row label={t('淡入')} value={t('{p} 秒', {p: round2(clip.fadeIn)})}>
                <Slider
                    value={clip.fadeIn}
                    min={0}
                    max={5}
                    step={0.01}
                    reset={0}
                    disabled={!onClip}
                    aria-label={t('淡入')}
                    onChange={fadeIn => onClip?.({fadeIn})}
                />
            </Row>
            <Row label={t('淡出')} value={t('{p} 秒', {p: round2(clip.fadeOut)})}>
                <Slider
                    value={clip.fadeOut}
                    min={0}
                    max={5}
                    step={0.01}
                    reset={0}
                    disabled={!onClip}
                    aria-label={t('淡出')}
                    onChange={fadeOut => onClip?.({fadeOut})}
                />
            </Row>
            <Hint>{t('在开头和结尾设置少量淡入淡出，可避免爆音。')}</Hint>
        </Sec>
    );
};

export default Inspector;
