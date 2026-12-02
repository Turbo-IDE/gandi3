/*
 * 把演奏曲线（弯音、揉弦、表情、触后）排进音频图。
 *
 * 曲线的**数据**在 model 里（`Region.automation`，绝对时间由
 * `flattenAutomation` 给出），这个文件只管"怎么让它响出来"。走带
 * （audio/transport.ts）和离线渲染（audio/render.ts）都用它，一处写完两边一致
 * —— 这两边算出来的声音不一样是最难查的一类 bug（听着对、导出来不对）。
 *
 * ## 三条路，按乐器能接什么挑
 *
 * 1. **表情**永远走轨道总线上那个增益（`TrackBus.expression`）。它是一个
 *    AudioParam，对合成器、采样器、出厂采样、GM 音色库一视同仁，而且天然支持
 *    "排进未来"。
 *
 * 2. **弯音、揉弦、触后**先试 MIDI 通道消息（`InstrumentPlayer.automate`）。
 *    只有 GM 音色库的 AudioWorklet 合成器能接：这三样在 SoundFont 里是通道级
 *    参数，合成器内部按它们重算每个声部的采样率和 LFO，是**真的**弯音。
 *
 * 3. 接不了（离线渲染、合成器、采样器）就退到**逐声部**：把弯音写进
 *    `Voice.detune`，揉弦挂一个 LFO 到同一个参数上。音高是对的，代价是烤好的
 *    采样改速度会连带改一点长度，以及揉弦是我们自己加的正弦而不是音色库里
 *    写的那条。
 *
 * 两条路互斥，不会同时生效 —— 同一份弯音加两次会变成两倍深度。
 */

import type {
    Automation, AutomationKind, Beats, Effect, EffectParamSpec, InstrumentPlayer, Seconds, Voice
} from '../model/types';
import {EFFECT_SPECS, effectRef, effectStaticValues} from './effects';
import {automationAt, automationRest} from '../model/score';
import {tm} from '@/i18n';

/**
 * 通道消息重采样的时间步长。
 *
 * MIDI 通道消息是**阶跃**的：合成器收到一个弯音值就一直用到下一个。而我们的
 * 曲线是折线，两点之间要自己补出中间值，不然一段一秒的滑音会变成"咔"的一下
 * 跳过去。8 毫秒（125 Hz）比多数 MIDI 文件自己的弯音密度还细，听不出台阶。
 */
const CHANNEL_STEP: Seconds = 0.008;

/** 一段折线最多补多少个中间点。防的是变速点算出来的超长一段。 */
const MAX_STEPS = 256;

/** 值变化小于这个数就不发消息了。1/512 细于 MIDI 自己的分辨率。 */
const EPS = 1 / 512;

/** 揉弦（CC1 拉满）的深度，音分。GM 里"揉弦"的常规量级是半个半音以内。 */
const VIBRATO_CENTS = 50;

/** 揉弦频率，Hz。5 Hz 是 SoundFont 规范里 modulation LFO 的默认值。 */
const VIBRATO_HZ = 5;

/** 找出某一档曲线。 */
export const curveOf = (curves: Automation[], kind: AutomationKind): Automation | undefined =>
    curves.find(c => c.kind === kind);

/** 第一个 at 不小于 beat 的控制点。曲线可能有上千个点，别线性扫。 */
const lowerBound = (curve: Automation, beat: Beats): number => {
    let lo = 0;
    let hi = curve.points.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (curve.points[mid].at < beat) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
};

/**
 * 把 [from, to) 这段拍子里的表情曲线排到一个 AudioParam 上。
 *
 * 窗口开头先 `setValueAtTime` 钉一个值：走带是一窗一窗往前排的，正常往下走时
 * 这个值和上一窗末尾的斜坡终点相等（曲线是连续的），钉一下没有任何影响；而
 * **跳转和循环绕回**时它就是那个必须的突变 —— 没有它，播放头跳回循环开头，
 * 增益会从跳转前的位置慢慢斜过去。
 */
/**
 * 声像曲线的值域换算：模型里 0~1（0.5 居中），`StereoPannerNode` 要 −1~1。
 *
 * 模型那边用 0~1 是为了和 MIDI 的 CC10 一一对应（0~127，64 居中），导进导出
 * 不用换算；到了真正推参数的时候才折一次。
 */
export const panParamOf = (value: number): number =>
    Math.max(-1, Math.min(1, (value - 0.5) * 2));

/**
 * 音量曲线的值域换算：0~1 的刻度**取平方**才是增益。
 *
 * 和 `TrackBus.setVolume` 那个静态推子同一条曲线 —— 线性的话推到一半听起来
 * 只轻了一点点，平方之后才接近人耳觉得的"一半"。两处不一致的话，画一条从
 * 1 走到 0.5 的曲线，听起来和把推子拉到一半不是一回事。
 */
export const volumeParamOf = (value: number): number => {
    const v = Math.max(0, Math.min(1, value));
    return v * v;
};

/* ======================================================================
 * 效果参数曲线
 * ==================================================================== */

/** 「干湿」那一档的参数名。它不在 `EffectSpec.params` 里，是效果自带的一个字段。 */
export const MIX_KEY = 'mix';

/** 干湿曲线的取值范围。和面板上那根干湿滑块一样，0~1。 */
const MIX_SPEC: EffectParamSpec = {
    key: MIX_KEY, label: tm('干湿'), min: 0, max: 1, step: 0.01, default: 0.25, automatable: true
};

/**
 * 找出 `target` 指的那个效果参数的说明。
 *
 * `target` 是 `${效果 id}.${参数名}`。找不到（效果删了、名字改了、这一版没有
 * 这种效果）返回 null —— 调用方跳过这条曲线，不报错。
 */
export const effectParamSpecOf = (
    effects: Effect[], target: string
): EffectParamSpec | null => {
    const dot = target.lastIndexOf('.');
    if (dot <= 0) {
        return null;
    }
    const ref = target.slice(0, dot);
    const key = target.slice(dot + 1);
    const i = effects.findIndex((e, index) => effectRef(e, index) === ref);
    if (i < 0) {
        return null;
    }
    const spec = EFFECT_SPECS.find(s => s.kind === effects[i].kind);
    if (key === MIX_KEY) {
        return spec?.hasMix ? MIX_SPEC : null;
    }
    const p = spec?.params.find(s => s.key === key);
    return p?.automatable ? p : null;
};

/**
 * 归一化的 0~1 → 这个参数的实际值。
 *
 * 频率类参数按**对数**折算，和面板上那根滑块用的是同一条规矩（`log`）——
 * 两边不一致的话，用户在曲线上画的中点和在滑块上拖到中间会是两个不同的频率。
 */
export const effectParamMap = (p: EffectParamSpec): ((v: number) => number) => {
    if (!p.log) {
        return v => p.min + (Math.min(1, Math.max(0, v)) * (p.max - p.min));
    }
    const lo = Math.log(Math.max(1e-6, p.min));
    const hi = Math.log(Math.max(1e-6, p.max));
    return v => Math.exp(lo + (Math.min(1, Math.max(0, v)) * (hi - lo)));
};

/** 反过来：实际值 → 0~1。曲线编辑器把当前静态值画成基准线时用。 */
export const effectParamUnmap = (p: EffectParamSpec, value: number): number => {
    if (!p.log) {
        return p.max === p.min ? 0 : (value - p.min) / (p.max - p.min);
    }
    const lo = Math.log(Math.max(1e-6, p.min));
    const hi = Math.log(Math.max(1e-6, p.max));
    return hi === lo ? 0 : (Math.log(Math.max(1e-6, value)) - lo) / (hi - lo);
};

/**
 * 一条混音曲线该怎么落地。
 *
 * 三种落法，调用方（走带、离线渲染）不需要知道区别：
 *
 *   - **音量** → 轨道总线上那个专门的包络增益，和推子串联相乘；
 *   - **声像** → 总线上的 StereoPanner；
 *   - **效果参数** → 效果链上那个 AudioParam；「干湿」特殊一点，**一条曲线
 *     同时写干湿两个增益**（等功率交叉），只推湿路的话中间那段整体音量会掉。
 *
 * 落不下去的**静音跳过**，不报错：效果被删了、被旁通了（旁通的效果连节点都不
 * 建）、那个参数不能排 —— 三种都是正常的用户操作，曲线是一份数据、效果表是
 * 另一份，对不上是常态。
 *
 * @returns 哪几档真的接管了。走带据此决定还要不要写静态推子 —— 两处往同一个
 *   AudioParam 上写，后写的赢，表现是"曲线走到一半跳回推子的位置"。
 */
export const scheduleMixCurves = (
    curves: Automation[] | undefined,
    effects: Effect[],
    chain: {
        params: ReadonlyMap<string, AudioParam>;
        mix: ReadonlyMap<string, {dry: AudioParam; wet: AudioParam}>;
    },
    bus: {envelope: AudioParam; pan: AudioParam},
    from: Beats, to: Beats, timeOf: (b: Beats) => Seconds
): {volume: boolean; pan: boolean} => {
    const took = {volume: false, pan: false};
    /** 这一窗里被曲线接管了的效果参数键。剩下的要拉回静态值。 */
    const live = new Set<string>();
    for (const curve of curves ?? []) {
        if (!curve.points.length) {
            continue;
        }
        if (curve.kind === 'volume') {
            scheduleParamCurve(bus.envelope, curve, from, to, timeOf, volumeParamOf);
            took.volume = true;
            continue;
        }
        if (curve.kind === 'pan') {
            scheduleParamCurve(bus.pan, curve, from, to, timeOf, panParamOf);
            took.pan = true;
            continue;
        }
        if (curve.kind !== 'effect' || !curve.target) {
            continue;
        }
        const dot = curve.target.lastIndexOf('.');
        const ref = dot > 0 ? curve.target.slice(0, dot) : '';
        const key = dot > 0 ? curve.target.slice(dot + 1) : '';
        if (key === MIX_KEY) {
            const pair = chain.mix.get(ref);
            if (pair) {
                live.add(curve.target);
                /* 等功率：干路 cos、湿路 sin，和 `buildUnit` 里那个静态值同一条公式。 */
                scheduleParamCurve(
                    pair.dry, curve, from, to, timeOf, v => Math.cos((v * Math.PI) / 2));
                scheduleParamCurve(
                    pair.wet, curve, from, to, timeOf, v => Math.sin((v * Math.PI) / 2));
            }
            continue;
        }
        const param = chain.params.get(curve.target);
        const spec = effectParamSpecOf(effects, curve.target);
        if (param && spec) {
            live.add(curve.target);
            scheduleParamCurve(param, curve, from, to, timeOf, effectParamMap(spec));
        }
    }

    /*
     * 没有曲线管着的参数，**每一窗都钉回静态值**。
     *
     * 不钉的话，曲线删掉之后 AudioParam 会永远停在它最后一个点上 —— 画一条音量
     * 曲线再清空，那一轨就哑着不回来，而且界面上一点线索都没有。
     *
     * 做成"每窗无条件钉"而不是"删的时候复位一次"：复位那条路要靠某个地方记得
     * 曲线**曾经**存在过，而那份记忆迟早会和真实状态走散（撤销、换轨、换工程）。
     * 每窗钉一次是幂等的，代价是每轨几次 `setValueAtTime`，可以忽略。
     */
    const statics = effectStaticValues(effects);
    const at = timeOf(from);
    const pin = (p: AudioParam, v: number): void => {
        p.cancelScheduledValues(at);
        p.setValueAtTime(v, at);
    };
    for (const [key, p] of chain.params) {
        if (!live.has(key)) {
            pin(p, statics.params.get(key) ?? p.defaultValue);
        }
    }
    for (const [ref, pair] of chain.mix) {
        if (!live.has(`${ref}.${MIX_KEY}`)) {
            const v = statics.mix.get(ref) ?? 0;
            pin(pair.dry, Math.cos((v * Math.PI) / 2));
            pin(pair.wet, Math.sin((v * Math.PI) / 2));
        }
    }
    return took;
};

export const scheduleParamCurve = (
    param: AudioParam, curve: Automation, from: Beats, to: Beats, timeOf: (b: Beats) => Seconds,
    /** 曲线值 → 参数值。声像要从 0~1 折成 −1~1，别的原样。 */
    map: (v: number) => number = v => v
): void => {
    const t0 = timeOf(from);
    param.cancelScheduledValues(t0);
    param.setValueAtTime(map(automationAt(curve, from)), t0);
    for (let i = lowerBound(curve, from); i < curve.points.length; i++) {
        const point = curve.points[i];
        if (point.at >= to) {
            break;
        }
        const at = timeOf(point.at);
        // 斜坡终点和起点重合会被 Web Audio 当成"立刻跳过去"，正是我们要的。
        param.linearRampToValueAtTime(map(point.value), Math.max(at, t0));
    }
};

/**
 * 把 [from, to) 这段拍子里的一条曲线，作为 MIDI 通道消息排给乐器。
 *
 * @returns 乐器接下了才是 true。false 表示这一档得走逐声部那条路。
 */
export const scheduleChannelCurve = (
    player: InstrumentPlayer, destination: AudioNode, curve: Automation,
    from: Beats, to: Beats, timeOf: (b: Beats) => Seconds
): boolean => {
    const automate = player.automate;
    if (!automate) {
        return false;
    }
    const range = curve.bendRange;
    // 窗口开头先发一次当前值，理由同 scheduleParamCurve 的那一段。
    if (!automate(curve.kind, automationAt(curve, from), timeOf(from), destination, range)) {
        return false;
    }
    let prevAt = from;
    let prevValue = automationAt(curve, from);
    for (let i = lowerBound(curve, from); i < curve.points.length; i++) {
        const point = curve.points[i];
        if (point.at >= to) {
            break;
        }
        if (Math.abs(point.value - prevValue) < EPS) {
            prevAt = point.at;
            prevValue = point.value;
            continue;
        }
        /*
         * 折线的一段要补成一串阶跃。步数按**秒**算不按拍算：同样两拍，
         * 60 BPM 时是两秒、480 BPM 时是四分之一秒，补的点数该差 8 倍。
         */
        const a = timeOf(prevAt);
        const b = timeOf(point.at);
        const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil((b - a) / CHANNEL_STEP)));
        for (let k = 1; k <= steps; k++) {
            const f = k / steps;
            automate(
                curve.kind, prevValue + ((point.value - prevValue) * f),
                a + ((b - a) * f), destination, range
            );
        }
        prevAt = point.at;
        prevValue = point.value;
    }
    return true;
};

/**
 * 揉弦 + 触后合成一条"抖多深"的曲线。
 *
 * SoundFont 规范里，通道压力（触后）的默认调制目标和 CC1 是同一个 —— 揉弦
 * LFO 的音高深度。实时那条路交给合成器，它自己按规范把两者加起来；逐声部
 * 这条路没人替我们加，所以在这里加，否则同一份乐谱**实时听着有揉弦、导出来
 * 没有**。
 *
 * 两条曲线的控制点时刻不一样，取并集逐点求和；和值夹到 1，不然两边都拉满会
 * 抖成怪叫。
 */
const vibratoCurve = (curves: Automation[]): Automation | undefined => {
    const mod = curveOf(curves, 'modulation');
    const press = curveOf(curves, 'pressure');
    if (!mod || !press) {
        return mod ?? press;
    }
    const times = new Set<Beats>();
    for (const p of mod.points) {
        times.add(p.at);
    }
    for (const p of press.points) {
        times.add(p.at);
    }
    const points = [...times].sort((a, b) => a - b).map(at => ({
        at,
        value: Math.min(1, automationAt(mod, at) + automationAt(press, at))
    }));
    return {kind: 'modulation', points};
};

/**
 * 逐声部那条路：把弯音和揉弦写进一个声部自己的音高微调。
 *
 * 只在乐器接不下通道消息时用（离线渲染、合成器、采样器）。`Voice.detune` 的
 * 单位是音分，弯音要乘 `bendRange × 100` 才是音分。
 *
 * 揉弦挂的是一个真的 LFO 振荡器，而不是把正弦波采样成一堆 `setValueAtTime`：
 * 一个五秒的长音按 8 毫秒补点是六百多个事件，而一个振荡器加一个增益是两个
 * 节点。深度跟着揉弦曲线走，所以"慢慢揉起来"是能听出来的。
 *
 * @param voice 声部；没有 `detune` 的直接返回
 * @param curves 这一轨的全部曲线，绝对拍
 * @param from 音符起点（拍）
 * @param to 音符结束（拍）；曲线只排到这里
 * @param timeOf 拍 → ctx 绝对时刻
 * @param ac 建 LFO 用的上下文；必须和声部所在的是同一个
 */
export const applyVoiceCurves = (
    voice: Voice, curves: Automation[], from: Beats, to: Beats,
    timeOf: (b: Beats) => Seconds, ac: BaseAudioContext
): void => {
    const detune = voice.detune;
    if (!detune) {
        return;
    }
    const bend = curveOf(curves, 'bend');
    if (bend) {
        const cents = (bend.bendRange ?? 2) * 100;
        const t0 = timeOf(from);
        detune.setValueAtTime(automationAt(bend, from) * cents, t0);
        for (let i = lowerBound(bend, from); i < bend.points.length; i++) {
            const point = bend.points[i];
            if (point.at >= to) {
                break;
            }
            detune.linearRampToValueAtTime(point.value * cents, Math.max(timeOf(point.at), t0));
        }
        // 音符结束时刻钉住终值：后面还有别的音符要用同一条曲线，但它们是
        // **各自的** detune，互不影响；这一笔只是让这个音的尾巴不再动。
        detune.linearRampToValueAtTime(automationAt(bend, to) * cents, Math.max(timeOf(to), t0));
    }

    const mod = vibratoCurve(curves);
    if (!mod) {
        return;
    }
    // 这个音符期间揉弦一直是 0 就别建振荡器了 —— 大部分音符都是这样。
    let any = Math.abs(automationAt(mod, from) - automationRest('modulation')) > EPS;
    for (let i = lowerBound(mod, from); !any && i < mod.points.length; i++) {
        if (mod.points[i].at >= to) {
            break;
        }
        any = Math.abs(mod.points[i].value) > EPS;
    }
    if (!any) {
        return;
    }
    const t0 = timeOf(from);
    const t1 = Math.max(timeOf(to), t0 + 0.01);
    const osc = ac.createOscillator();
    const depth = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = VIBRATO_HZ;
    depth.gain.setValueAtTime(automationAt(mod, from) * VIBRATO_CENTS, t0);
    for (let i = lowerBound(mod, from); i < mod.points.length; i++) {
        const point = mod.points[i];
        if (point.at >= to) {
            break;
        }
        depth.gain.linearRampToValueAtTime(
            point.value * VIBRATO_CENTS, Math.max(timeOf(point.at), t0)
        );
    }
    osc.connect(depth);
    depth.connect(detune);
    osc.start(t0);
    osc.stop(t1);
    // 不断开的话，一首曲子放完图上会留下几千组死节点。
    osc.onended = () => {
        osc.disconnect();
        depth.disconnect();
    };
};
