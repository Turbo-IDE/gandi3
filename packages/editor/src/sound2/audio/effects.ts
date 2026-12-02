/*
 * 六种效果：说明表 + 实时节点链。
 *
 * 两件事住在一个文件里，是故意的。`EFFECT_SPECS` 说的是"面板上画几个滑块、
 * 每个滑块什么范围"，`buildEffectChain` 说的是"这些数值接成什么样的节点"。
 * 它们必须逐个参数对得上，分成两个文件就是分成两处会走散的真相。
 *
 * 每个参数都有一句中文 `hint`，面板上直接显示（不是 tooltip，见设计文档
 * §2.3）。这不是文档工作：这套编辑器面对的是不知道"Q 值"是什么的人，一句
 * "越高越'哇'"比一个正确的术语有用得多。加参数时请一起把这句话想好。
 *
 * 节点全部从 `destination.context` 建，**不 import context.ts 的 ctx()** ——
 * 离线渲染时同一份代码要在 OfflineAudioContext 上跑一遍，跨 context 的节点
 * 是连不起来的。
 */

import type {Effect, EffectKind, EffectSpec} from '../model/types';
import {newId} from '../model/score';
import {t, tm} from '@/i18n';

/* ======================================================================
 * 说明表
 * ==================================================================== */

/**
 * 延迟的"几分之几拍"表，`delay` 的 `sync` 参数就是这张表的下标。
 *
 * 0 号是"关"，此时用 `time`（毫秒）。`EffectParamSpec` 里没有枚举项这种东西，
 * 所以只能是一个 0~8 的整数滑块 —— 面板要显示成下拉框的话，从这里取标签。
 */
export const SYNC_DIVISIONS: {label: string; beats: number}[] = [
    {label: tm('关'), beats: 0},
    {label: '1/16', beats: 0.25},
    {label: tm('八分三连'), beats: 1 / 3},
    {label: '1/8', beats: 0.5},
    {label: tm('附点 1/8'), beats: 0.75},
    {label: '1/4', beats: 1},
    {label: tm('附点 1/4'), beats: 1.5},
    {label: '1/2', beats: 2},
    {label: tm('全音符'), beats: 4}
];

/** 滤波器的四种类型，`filter` 的 `type` 参数是这张表的下标。 */
const FILTER_TYPES: BiquadFilterType[] = ['lowpass', 'highpass', 'bandpass', 'notch'];

/**
 * 六种效果的完整描述：面板照着它画，`defaultEffect` 照着它取默认值，
 * `buildEffectChain` 照着它取参数。三处只认这一份。
 */
export const EFFECT_SPECS: EffectSpec[] = [
    {
        kind: 'reverb',
        label: tm('混响'),
        hint: tm('模拟声音所处的空间，可增加距离感和空间感。'),
        hasMix: true,
        params: [
            {
                key: 'size', label: tm('房间大小'), min: 0.1, max: 8, step: 0.1, default: 1.8, unit: 's',
                hint: tm('混响尾音的持续时间。1 秒接近客厅，4 秒以上接近教堂。')
            },
            {
                key: 'damp', label: tm('高频吸收'), min: 0, max: 1, step: 0.01, default: 0.4,
                hint: tm('数值越高声音越闷，类似铺有地毯的房间；为 0 时类似瓷砖浴室，明亮且刺耳。')
            },
            {
                key: 'predelay', label: tm('前置延迟'), min: 0, max: 150, step: 1, default: 20, unit: 'ms',
                hint: tm('直达声与第一次反射之间的间隔。设为 20 毫秒左右，可避免人声被混响模糊。')
            }
        ]
    },
    {
        kind: 'delay',
        label: tm('延迟'),
        hint: tm('回声。同步速度后，每次重复都对齐节拍。'),
        hasMix: true,
        params: [
            {
                key: 'sync', label: tm('同步速度'), min: 0, max: 8, step: 1, default: 5,
                hint: tm('0 表示使用下方的毫秒值；1~8 依次为 1/16、八分三连、1/8、附点 1/8、1/4、附点 1/4、1/2、全音符。')
            },
            {
                key: 'time', label: tm('时间'), min: 1, max: 2000, step: 1, default: 300, unit: 'ms', log: true,
                hint: tm('仅在关闭同步时生效。300 毫秒左右为典型回声。')
            },
            {
                key: 'feedback', label: tm('反馈'), min: 0, max: 0.95, step: 0.01, default: 0.35,
                automatable: true,
                hint: tm('回声反馈的比例。高于 0.8 时余响会持续很久，请谨慎使用。')
            },
            {
                key: 'tone', label: tm('音色', '旋钮'), min: 200, max: 16000, step: 10, default: 4000,
                unit: 'Hz', log: true, automatable: true,
                hint: tm('每次反馈循环衰减的高频量。调低后，各次回声会逐渐变远。')
            }
        ]
    },
    {
        kind: 'filter',
        label: tm('滤波'),
        hint: tm('滤除一端频段的分界频率。手动扫动可快速制造张力。'),
        hasMix: false,
        params: [
            {
                key: 'type', label: tm('类型'), min: 0, max: 3, step: 1, default: 0,
                hint: tm('0 低通（保留低频）· 1 高通（保留高频）· 2 带通（仅保留中频）· 3 陷波（仅衰减中频）。')
            },
            {
                key: 'cutoff', label: tm('截止频率'), min: 20, max: 20000, step: 1, default: 12000,
                unit: 'Hz', log: true, automatable: true,
                hint: tm('滤波器起作用的频率点。低通时数值越低，声音越闷。')
            },
            {
                key: 'resonance', label: tm('共振'), min: 0.1, max: 20, step: 0.1, default: 1,
                automatable: true,
                hint: tm('在截止频率处增强共振峰。数值越高，“哇”音越明显；超过 12 将自激振荡。')
            }
        ]
    },
    {
        kind: 'distortion',
        label: tm('失真'),
        hint: tm('削平波形，使声音更粗糙、更有冲击力，类似吉他过载。'),
        hasMix: true,
        params: [
            {
                key: 'drive', label: tm('驱动'), min: 0, max: 1, step: 0.01, default: 0.35,
                hint: tm('削波程度。超过 0.8 后基本无法辨认原有音高，仅保留噪声质感。')
            },
            {
                key: 'tone', label: tm('音色', '旋钮'), min: 500, max: 16000, step: 10, default: 6000,
                unit: 'Hz', log: true,
                hint: tm('失真会产生大量高频成分，可用此项衰减其中最刺耳的部分。')
            },
            {
                key: 'level', label: tm('输出'), min: 0, max: 1, step: 0.01, default: 0.7,
                hint: tm('失真会使音量增大。可用此项补偿，避免后续效果过载。')
            }
        ]
    },
    {
        kind: 'chorus',
        label: tm('合唱'),
        hint: tm('复制声音并使其音高缓慢偏移，形成多人合唱的效果。'),
        hasMix: true,
        params: [
            {
                key: 'rate', label: tm('速度', '速率'), min: 0.05, max: 8, step: 0.05, default: 0.8,
                unit: 'Hz', log: true, automatable: true,
                hint: tm('调制速度。0.5 左右最自然，超过 4 则变为颤音。')
            },
            {
                key: 'depth', label: tm('深度'), min: 0, max: 1, step: 0.01, default: 0.4,
                hint: tm('音高偏移幅度。数值越大，效果越飘，也越不自然。')
            },
            {
                key: 'delay', label: tm('延迟'), min: 1, max: 30, step: 0.5, default: 8, unit: 'ms',
                hint: tm('两份信号之间的延迟差。小于 5 毫秒为镶边（flanger），更大时为合唱。')
            },
            {
                key: 'feedback', label: tm('反馈'), min: 0, max: 0.7, step: 0.01, default: 0.15,
                automatable: true,
                hint: tm('加入少量反馈会产生金属质感，即喷气式扫频效果。')
            }
        ]
    },
    {
        kind: 'compressor',
        label: tm('压缩'),
        hint: tm('压低较响的部分，使整体更平稳、响度更高。'),
        hasMix: false,
        params: [
            {
                key: 'amount', label: tm('力度'), min: 0, max: 1, step: 0.01, default: 0.4,
                hint: tm('压缩程度，补偿增益随之调整。超过 0.8 会出现明显的“呼吸”效应。')
            }
        ]
    },
    {
        /*
         * 三段均衡：低架 + 中峰 + 高架。
         *
         * **为什么是这三段而不是参量 EQ 的四五段**：真正常用的动作只有三个
         * —— 低频太糊、中频挡路、高频不亮。给到四段以上，面板上的点就密到
         * 拖不准，而多出来的那一段解决的问题这三段也能解决。
         *
         * 中段给 Q，两头的架子不给：架子式滤波的 Q 改的是拐角处的鼓包形状，
         * 那是"更亮一点还是更闷一点"之外的另一个维度，用户拖它只会拖出一个
         * 自己听不出来的东西。
         *
         * 频率默认值取 200 / 1000 / 4000：分别是"闷"（箱音）、"挡路"（人声和
         * 主奏打架的地方）、"亮"（齿音和空气感）三处最常动的地方。
         */
        kind: 'eq',
        label: tm('均衡'),
        hint: tm('分三个频段调整音色：低音、中音、高音可分别提升或衰减。'),
        hasMix: false,
        custom: 'eq',
        params: [
            {
                key: 'lowFreq', label: tm('低频拐点'), min: 40, max: 600, step: 1, default: 200,
                unit: 'Hz', log: true, automatable: true,
                hint: tm('低于此频率的部分归为低音。')
            },
            {
                key: 'lowGain', label: tm('低音'), min: -18, max: 18, step: 0.1, default: 0,
                unit: 'dB', automatable: true,
                hint: tm('提升可增加厚度，衰减可使声音更清晰。声音浑浊时建议先衰减此项。')
            },
            {
                key: 'midFreq', label: tm('中频中心'), min: 200, max: 6000, step: 1, default: 1000,
                unit: 'Hz', log: true, automatable: true,
                hint: tm('要调整的中频位置。')
            },
            {
                key: 'midGain', label: tm('中音'), min: -18, max: 18, step: 0.1, default: 0,
                unit: 'dB', automatable: true,
                hint: tm('提升可使声音更突出；衰减可为其他乐器让出空间。')
            },
            {
                key: 'midQ', label: tm('中频宽窄'), min: 0.3, max: 8, step: 0.1, default: 1,
                log: true, automatable: true,
                hint: tm('调整的频率范围宽度。数值越大范围越窄，越小范围越宽。')
            },
            {
                key: 'highFreq', label: tm('高频拐点'), min: 1500, max: 16000, step: 1, default: 4000,
                unit: 'Hz', log: true, automatable: true,
                hint: tm('高于此频率的部分归为高音。')
            },
            {
                key: 'highGain', label: tm('高音'), min: -18, max: 18, step: 0.1, default: 0,
                unit: 'dB', automatable: true,
                hint: tm('提升可增加明亮度和空气感；衰减可抑制刺耳的齿音。')
            }
        ]
    }
];

const SPEC_BY_KIND = new Map<EffectKind, EffectSpec>(EFFECT_SPECS.map(s => [s.kind, s]));

/** 某种效果的说明。面板和参数读取都用它，别自己在 EFFECT_SPECS 里 find。 */
export const effectSpec = (kind: EffectKind): EffectSpec => {
    const spec = SPEC_BY_KIND.get(kind);
    if (!spec) {
        throw new Error(t('未知的效果：{kind}', {kind}));
    }
    return spec;
};

/** 新加一个效果时的干湿比。串联型（hasMix 为假）恒为 1。 */
const DEFAULT_MIX: Record<EffectKind, number> = {
    reverb: 0.25,
    delay: 0.25,
    filter: 1,
    distortion: 0.5,
    chorus: 0.4,
    compressor: 1,
    eq: 1
};

/**
 * 按说明表造一个默认参数的效果。
 *
 * 默认值全部调过：加上去就应该能听出区别，但不至于毁掉声音 —— 一个默认
 * 100% 湿的混响会让人以为编辑器坏了。
 */
export const defaultEffect = (kind: EffectKind): Effect => {
    const spec = effectSpec(kind);
    const params: Record<string, number> = {};
    for (const p of spec.params) {
        params[p.key] = p.default;
    }
    return {
        /* 新建的一律带 id，曲线才有得指。理由见 `effectRef`。 */
        id: newId('fx'),
        kind, bypass: false, mix: spec.hasMix ? DEFAULT_MIX[kind] : 1, params
    };
};

/* ======================================================================
 * 曲速：延迟同步要用
 * ==================================================================== */

let syncBpm = 60;

/**
 * 告诉效果链现在的曲速，`delay` 的同步档位据此折算成秒。
 *
 * 走带在 `setScore` 时会调它。`buildEffectChain` 的签名里塞不下 bpm（那是
 * 契约定死的），而效果链是按值建一次的，所以曲速只能从模块级拿。
 * 改了曲速后已经建好的链不会自己更新 —— 由调用方重新 setEffects。
 */
export const setEffectBpm = (bpm: number): void => {
    syncBpm = Math.max(1, bpm);
};

/**
 * 一个效果在曲线里的身份。
 *
 * 有 `id` 就用 id；没有（老工程存下来的效果）就回落到 `#下标`。
 *
 * 回落这条是有代价的，而且必须说清楚：按下标认的效果，一旦有人在它前面插入
 * 或者删掉一个效果，曲线就指到别人身上去了。但另一条路更糟 —— 老工程里的效果
 * 干脆排不了曲线。取舍是：**新建的效果一律带 id**（`defaultEffect` 会发），
 * 所以这条回落只影响"在老工程里给一个老效果排曲线"这一种情况，而那时用户就
 * 站在效果面板前面，顺手也就把它存成带 id 的了。
 */
export const effectRef = (e: Effect, index: number): string => e.id ?? `#${index}`;

/**
 * 一条效果链上每个可排参数的**静态值**，键和 `EffectChain.params` 完全一致。
 *
 * 用来在曲线被删掉之后把 AudioParam 拉回原位。没有它的话，参数会永远停在曲线
 * 最后一个点上 —— 画一条音量曲线再清空，那一轨就永远哑着，而且看不出为什么。
 *
 * 干湿单独一份（`mix`），因为它是 0~1 的那个原始值，落地时还要拆成干湿两路的
 * 等功率增益。
 */
export const effectStaticValues = (
    fx: Effect[]
): {params: Map<string, number>; mix: Map<string, number>} => {
    const params = new Map<string, number>();
    const mix = new Map<string, number>();
    fx.forEach((e, i) => {
        if (e.bypass) {
            return;
        }
        const spec = SPEC_BY_KIND.get(e.kind);
        if (!spec) {
            return;
        }
        const ref = effectRef(e, i);
        for (const p of spec.params) {
            if (p.automatable) {
                params.set(`${ref}.${p.key}`, param(e, spec, p.key));
            }
        }
        if (spec.hasMix) {
            mix.set(ref, clamp(e.mix, 0, 1));
        }
    });
    return {params, mix};
};

/* ======================================================================
 * 节点链
 * ==================================================================== */

export interface EffectChain {
    /** 往这里接。效果全 bypass 时它就是一个直通的 GainNode。 */
    input: AudioNode;
    /**
     * 这条链上能排曲线的参数，键是 `${效果 id}.${参数名}`。
     *
     * 走带和离线渲染照着 `Automation.target` 上那个同样格式的字符串来这里取
     * AudioParam。取不到就是这条曲线没地方落（效果被删了、被 bypass 了、或者
     * 那个参数根本不能排）—— 那时**什么都不做**，静音地跳过，不报错：曲线是
     * 数据，效果表是另一份数据，两者对不上是常态而不是异常。
     */
    params: ReadonlyMap<string, AudioParam>;
    /** 每个效果的干湿增益对，键是效果 id。给「干湿」那一档排曲线用。 */
    mix: ReadonlyMap<string, {dry: AudioParam; wet: AudioParam}>;
    dispose(): void;
}

/** 一个效果建出来的那一小组节点。 */
interface Unit {
    input: AudioNode;
    output: AudioNode;
    nodes: AudioNode[];
    /** 有 LFO 的效果要停振荡器，不然节点永远不会被回收。 */
    stop?: () => void;
    /**
     * 能排曲线的那些参数：参数名 → AudioParam。
     *
     * 只有真正落在 AudioParam 上的才放进来，和 `EffectParamSpec.automatable`
     * 一一对应。造这个效果的函数自己填 —— 只有它知道哪个参数是哪个节点上的
     * 哪个 param。
     */
    params?: Map<string, AudioParam>;
    /**
     * 干湿那一对增益，用来给「干湿」排曲线。
     *
     * 它和 `params` 分开，是因为**一条曲线要同时写两个 param**：干湿是等功率
     * 交叉（干路 cos、湿路 sin），只推湿路的话中间那一段整体音量会掉下去。
     */
    mix?: {dry: AudioParam; wet: AudioParam} | null;
}

const param = (e: Effect, spec: EffectSpec, key: string): number => {
    const got = e.params[key];
    if (typeof got === 'number' && Number.isFinite(got)) {
        return got;
    }
    return spec.params.find(p => p.key === key)?.default ?? 0;
};

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * 把一串效果接成一条链，接到 destination 上。
 *
 * 返回的 `input` 是链头，**效果全被 bypass 时它是一个直通的增益节点** ——
 * 调用方永远只连一次，不用关心链里有没有东西。
 *
 * `bypass` 的效果连节点都不建：一个被绕过的混响如果还挂在那，卷积照样在算，
 * 那是这条链上最贵的一个节点。
 *
 * 所有节点建在 `destination.context` 上，离线渲染时同一份代码原样可用。
 * `dispose()` 之后这条链不可再用，input 也断了。
 */
export const buildEffectChain = (fx: Effect[], destination: AudioNode): EffectChain => {
    const ac = destination.context;
    const head = ac.createGain();
    const units: Unit[] = [];
    const params = new Map<string, AudioParam>();
    const mix = new Map<string, {dry: AudioParam; wet: AudioParam}>();

    let cursor: AudioNode = head;
    for (let i = 0; i < fx.length; i++) {
        const e = fx[i];
        if (e.bypass) {
            continue;
        }
        const unit = buildUnit(ac, e);
        if (!unit) {
            continue;
        }
        cursor.connect(unit.input);
        cursor = unit.output;
        units.push(unit);
        const ref = effectRef(e, i);
        if (unit.params) {
            for (const [key, ap] of unit.params) {
                params.set(`${ref}.${key}`, ap);
            }
        }
        if (unit.mix) {
            mix.set(ref, unit.mix);
        }
    }
    cursor.connect(destination);

    return {
        input: head,
        params,
        mix,
        dispose: () => {
            head.disconnect();
            for (const u of units) {
                u.stop?.();
                for (const n of u.nodes) {
                    n.disconnect();
                }
            }
            units.length = 0;
        }
    };
};

/**
 * 一个效果：湿信号那一段由 buildWet 造，这里负责干湿并联。
 *
 * 串联型效果（滤波、压缩）没有干路 —— 一个"50% 干"的低通等于没滤，
 * 那不是用户想要的东西。
 */
const buildUnit = (ac: BaseAudioContext, e: Effect): Unit | null => {
    const spec = SPEC_BY_KIND.get(e.kind);
    if (!spec) {
        return null;
    }
    const input = ac.createGain();
    const output = ac.createGain();
    const wet = buildWet(ac, e, spec);
    const nodes: AudioNode[] = [input, output, ...wet.nodes];
    /** 干湿那一对增益。没有干湿比的效果（滤波、压缩、均衡）是 null。 */
    let mixPair: {dry: AudioParam; wet: AudioParam} | null = null;

    input.connect(wet.input);
    if (spec.hasMix) {
        const mix = clamp(e.mix, 0, 1);
        const dry = ac.createGain();
        const wetGain = ac.createGain();
        // 等功率不等幅：并联两路相干性不高的信号，线性交叉会在中间掉音量。
        dry.gain.value = Math.cos((mix * Math.PI) / 2);
        wetGain.gain.value = Math.sin((mix * Math.PI) / 2);
        input.connect(dry);
        dry.connect(output);
        wet.output.connect(wetGain);
        wetGain.connect(output);
        nodes.push(dry, wetGain);
        mixPair = {dry: dry.gain, wet: wetGain.gain};
    } else {
        wet.output.connect(output);
    }
    /*
     * `params` 要**原样带出去**。
     *
     * 这一层只负责干湿并联，包的是同一批节点；把它漏掉的话，
     * `buildEffectChain` 收到的每个 unit 都没有参数，整条链的 `params` 是空的
     * —— 表现是曲线画得好好的、播放时一点反应都没有，而且不报错。
     */
    return {input, output, nodes, stop: wet.stop, params: wet.params, mix: mixPair};
};

const buildWet = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    switch (e.kind) {
        case 'reverb':
            return reverb(ac, e, spec);
        case 'delay':
            return delay(ac, e, spec);
        case 'filter':
            return filter(ac, e, spec);
        case 'distortion':
            return distortion(ac, e, spec);
        case 'chorus':
            return chorus(ac, e, spec);
        case 'compressor':
            return compressor(ac, e, spec);
        case 'eq':
            return eq(ac, e, spec);
    }
};

const reverb = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const conv = ac.createConvolver();
    conv.normalize = true;
    conv.buffer = impulse(
        ac,
        clamp(param(e, spec, 'size'), 0.05, 8),
        clamp(param(e, spec, 'damp'), 0, 1),
        clamp(param(e, spec, 'predelay'), 0, 500)
    );
    return {input: conv, output: conv, nodes: [conv]};
};

const delay = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const sync = Math.round(clamp(param(e, spec, 'sync'), 0, SYNC_DIVISIONS.length - 1));
    const beats = SYNC_DIVISIONS[sync]?.beats ?? 0;
    const seconds = beats > 0
        ? (beats * 60) / syncBpm
        : param(e, spec, 'time') / 1000;

    // createDelay 的上限一旦定死就改不了了，按最长的同步档位（4 拍 @ 30bpm）留够。
    const line = ac.createDelay(8);
    line.delayTime.value = clamp(seconds, 0.001, 8);
    const tone = ac.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = clamp(param(e, spec, 'tone'), 20, 20000);
    const fb = ac.createGain();
    fb.gain.value = clamp(param(e, spec, 'feedback'), 0, 0.95);

    line.connect(tone);
    tone.connect(fb);
    fb.connect(line);
    // 输出取滤波之后：反馈环和听到的是同一份，回声才会一声比一声闷。
    return {
        input: line, output: tone, nodes: [line, tone, fb],
        /*
         * 时间不开放排曲线：延迟线的长度一变，环里已经存着的那段声音会被
         * 拉伸或压缩成一段刺耳的滑音。真要那个效果的人用的是另一种效果器。
         */
        params: new Map([['feedback', fb.gain], ['tone', tone.frequency]])
    };
};

/**
 * 三段均衡：低架 → 中峰 → 高架，串成一条。
 *
 * 三个 `BiquadFilterNode`。串联而不是并联：并联的三路相加会在交叠的频段上
 * 出现相位抵消，同样的增益听起来反而更薄 —— 所有正经的 EQ 都是串的。
 *
 * 增益为 0 的那一段**不能省掉**：省了的话，参数从 0 拖到 1 dB 那一刻要重建
 * 整条链，正在响的音会断一下。三个 biquad 的开销可以忽略。
 *
 * 顺序是低 → 中 → 高，纯粹是为了和面板上从左到右的顺序一致；串联的滤波器
 * 之间可以交换，听感上没有区别。
 */
const eq = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const nyquist = (ac.sampleRate / 2) - 1;
    const low = ac.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = clamp(param(e, spec, 'lowFreq'), 10, nyquist);
    low.gain.value = clamp(param(e, spec, 'lowGain'), -24, 24);

    const mid = ac.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = clamp(param(e, spec, 'midFreq'), 10, nyquist);
    mid.gain.value = clamp(param(e, spec, 'midGain'), -24, 24);
    mid.Q.value = clamp(param(e, spec, 'midQ'), 0.1, 20);

    const high = ac.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = clamp(param(e, spec, 'highFreq'), 10, nyquist);
    high.gain.value = clamp(param(e, spec, 'highGain'), -24, 24);

    low.connect(mid);
    mid.connect(high);
    return {
        input: low,
        output: high,
        nodes: [low, mid, high],
        params: new Map<string, AudioParam>([
            ['lowFreq', low.frequency], ['lowGain', low.gain],
            ['midFreq', mid.frequency], ['midGain', mid.gain], ['midQ', mid.Q],
            ['highFreq', high.frequency], ['highGain', high.gain]
        ])
    };
};

const filter = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const node = ac.createBiquadFilter();
    node.type = FILTER_TYPES[Math.round(clamp(param(e, spec, 'type'), 0, 3))];
    node.frequency.value = clamp(param(e, spec, 'cutoff'), 10, ac.sampleRate / 2 - 1);
    node.Q.value = clamp(param(e, spec, 'resonance'), 0.0001, 30);
    return {
        input: node, output: node, nodes: [node],
        /* 类型是个枚举下标，换一次要重建节点，排不了曲线。 */
        params: new Map([['cutoff', node.frequency], ['resonance', node.Q]])
    };
};

const distortion = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const shaper = ac.createWaveShaper();
    shaper.curve = curve(clamp(param(e, spec, 'drive'), 0, 1));
    // 削波会产生远超奈奎斯特的谐波，不过采样就会折回来变成不和谐的怪声。
    shaper.oversample = '4x';
    const tone = ac.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = clamp(param(e, spec, 'tone'), 20, 20000);
    const level = ac.createGain();
    level.gain.value = clamp(param(e, spec, 'level'), 0, 1);

    shaper.connect(tone);
    tone.connect(level);
    return {input: shaper, output: level, nodes: [shaper, tone, level]};
};

const chorus = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const base = clamp(param(e, spec, 'delay'), 0.5, 40) / 1000;
    const line = ac.createDelay(0.2);
    line.delayTime.value = base;

    const lfo = ac.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = clamp(param(e, spec, 'rate'), 0.01, 20);
    const swing = ac.createGain();
    // 摆幅顶多到基准延迟的九成 —— 满了就会摆到负延迟，那时候节点直接不响。
    swing.gain.value = base * 0.9 * clamp(param(e, spec, 'depth'), 0, 1);
    lfo.connect(swing);
    swing.connect(line.delayTime);

    const fb = ac.createGain();
    fb.gain.value = clamp(param(e, spec, 'feedback'), 0, 0.9);
    line.connect(fb);
    fb.connect(line);

    lfo.start();
    return {
        input: line,
        output: line,
        nodes: [line, swing, fb],
        /*
         * 深度不开放：面板上的 0~1 要乘上"基准延迟的九成"才是摆幅，而基准延迟
         * 本身也是一个参数 —— 直接往 `swing.gain` 上排 0~1 的曲线，得到的摆幅
         * 和滑块拖到同样位置时完全不是一个数。
         */
        params: new Map([['rate', lfo.frequency], ['feedback', fb.gain]]),
        stop: () => {
            try {
                lfo.stop();
            } catch {
                /* 还没 start 过或已经停了，无所谓。 */
            }
            lfo.disconnect();
        }
    };
};

const compressor = (ac: BaseAudioContext, e: Effect, spec: EffectSpec): Unit => {
    const amount = clamp(param(e, spec, 'amount'), 0, 1);
    const node = ac.createDynamicsCompressor();
    // 一个旋钮要同时管门限、压缩比、拐点和起控时间（设计文档 §4.3）：
    // 分开露给用户，十个人里有九个只会把它们调难听。
    node.threshold.value = -6 - (amount * 36);
    node.ratio.value = 1.5 + (amount * 10);
    node.knee.value = 30 - (amount * 24);
    node.attack.value = 0.02 - (amount * 0.017);
    node.release.value = 0.25;

    const makeup = ac.createGain();
    // 摁下去多少就补回来多少，不然"压缩"听起来只是"变小声"。
    makeup.gain.value = Math.pow(10, (amount * 12) / 20);
    node.connect(makeup);
    return {input: node, output: makeup, nodes: [node, makeup]};
};

/* ======================================================================
 * 程序生成的资源
 * ==================================================================== */

/** 脉冲响应按参数缓存：一条 8 秒立体声 IR 是 70 万个样本，拖滑块时不能每帧重算。 */
const impulses = new Map<string, AudioBuffer>();

/**
 * 程序生成一条脉冲响应：指数衰减的噪声。
 *
 * 不下载 IR 文件（设计文档 §4.3）—— 一条像样的教堂 IR 是几百 KB，而这套
 * 编辑器要能离线用，且这里要的是"能调大小"的混响，采样 IR 恰恰调不了。
 */
const impulse = (
    ac: BaseAudioContext, seconds: number, damp: number, predelayMs: number
): AudioBuffer => {
    const sr = ac.sampleRate;
    const key = `${sr}|${seconds.toFixed(2)}|${damp.toFixed(2)}|${Math.round(predelayMs)}`;
    const hit = impulses.get(key);
    if (hit) {
        return hit;
    }

    const pre = Math.floor((predelayMs / 1000) * sr);
    const tail = Math.max(1, Math.floor(seconds * sr));
    const buffer = ac.createBuffer(2, pre + tail, sr);
    // 到 seconds 时刚好衰减到 -60dB，"房间大小"才等于听得见的尾巴长度。
    const tau = tail / 6.9;
    // 一阶低通模拟空气和墙面对高频的吸收：damp=0 几乎不吸，damp=1 只剩闷响。
    const cutoff = 18000 * Math.pow(0.02, damp);
    const a = Math.exp((-2 * Math.PI * cutoff) / sr);

    for (let c = 0; c < 2; c++) {
        const out = buffer.getChannelData(c);
        let lp = 0;
        for (let i = 0; i < tail; i++) {
            // 两声道各用一份独立噪声：相干的两路会塌成单声道，混响就没有宽度。
            const noise = (Math.random() * 2) - 1;
            lp = (lp * a) + (noise * (1 - a));
            out[pre + i] = lp * Math.exp(-i / tau);
        }
    }

    if (impulses.size > 8) {
        const oldest = impulses.keys().next().value;
        if (oldest !== undefined) {
            impulses.delete(oldest);
        }
    }
    impulses.set(key, buffer);
    return buffer;
};

/* 写死 ArrayBuffer 这个类型参数：WaveShaperNode.curve 只收由普通 ArrayBuffer
 * 撑着的那种，默认的 ArrayBufferLike 会被拒（可能是 SharedArrayBuffer）。 */
const curves = new Map<number, Float32Array<ArrayBuffer>>();

/**
 * 失真曲线。经典的 `(3+k)x·20° / (π + k|x|)`，k 随驱动指数上升。
 *
 * 按驱动量化到 1/100 缓存 —— 拖滑块时每帧一条 2048 点的曲线纯属浪费。
 */
const curve = (drive: number): Float32Array<ArrayBuffer> => {
    const step = Math.round(drive * 100);
    const hit = curves.get(step);
    if (hit) {
        return hit;
    }
    const k = Math.pow(step / 100, 2) * 400;
    const n = 2048;
    const made = new Float32Array(n);
    const deg = Math.PI / 180;
    for (let i = 0; i < n; i++) {
        const x = ((i * 2) / (n - 1)) - 1;
        made[i] = ((3 + k) * x * 20 * deg) / (Math.PI + (k * Math.abs(x)));
    }
    if (curves.size > 32) {
        curves.clear();
    }
    curves.set(step, made);
    return made;
};
