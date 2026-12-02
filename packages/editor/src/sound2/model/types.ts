/*
 * sound2 的全部共享类型 —— 这一份文件是所有模块之间的契约。
 *
 * 规矩：**除了本文件的作者，谁都不要改它**。需要加字段或改签名，回来说一声，
 * 由一个人改。十几个模块并行写，唯一能保证它们编译得到一起的办法就是让接口
 * 只有一处定义。
 *
 * 三类东西住在这里：
 *   1. 数据类型 —— 文档、乐谱、音色、频谱操作，会被存进 WAV 的那些；
 *   2. 跨模块的函数签名 —— 一个模块要用另一个模块时，照着这里的别名实现；
 *   3. 画布调色板 —— canvas 拿不到 CSS 变量，颜色得有人读出来传进去。
 *
 * 设计文档在 docs/sound2-design.md，每个类型旁边标了它对应文档的哪一节。
 */

/* ======================================================================
 * 0. 基本量
 * ==================================================================== */

/** 秒。 */
export type Seconds = number;

/** 拍。1 = 一个四分音符。乐谱里一切时间都用它，见设计文档 §3.4。 */
export type Beats = number;

/** MIDI 音高，60 = 中央 C。 */
export type Midi = number;

/** 音分，1/100 个半音。 */
export type Cents = number;

/** 分贝。 */
export type Db = number;

/** 0~1 的归一化量，用在音量、湿度、深度这类地方。 */
export type Unit = number;

/** 采样序号。 */
export type Frame = number;

/* ======================================================================
 * 1. 包络（折线）
 * ==================================================================== */

/**
 * 一条折线，用在波形的增益包络上（设计文档 §5.2）。
 *
 * 点按 t 升序排列，t 是 0~1 的"整段的百分之几"，v 是增益倍数（不是 dB）。
 * 空数组表示"没有包络"，等价于恒定 1。
 */
export interface Envelope {
    points: {t: Unit; v: number}[];
}

/** ADSR。时间单位是秒，sustain 是 0~1 的电平。 */
export interface Adsr {
    attack: Seconds;
    decay: Seconds;
    sustain: Unit;
    release: Seconds;
}

/* ======================================================================
 * 2. 效果（设计文档 §4.3）
 * ==================================================================== */

export type EffectKind =
    | 'reverb'      /* 混响：ConvolverNode + 程序生成的脉冲 */
    | 'delay'       /* 延迟：可同步 BPM */
    | 'filter'      /* 滤波：低通/高通/带通/陷波 */
    | 'distortion'  /* 失真：WaveShaperNode */
    | 'chorus'      /* 合唱/镶边：LFO 调制的短延迟 */
    | 'compressor'  /* 压缩：只露一个"力度" */
    | 'eq';         /* 均衡：三段，低架 + 中峰 + 高架 */

/**
 * 一个效果。
 *
 * `params` 故意是个宽松的字典而不是每种效果一个接口 —— 效果面板要能泛型地
 * 画出一排滑块，每种效果多一个参数不该让 UI 跟着改。每种效果认哪些键、默认
 * 值是多少，由 audio/effects.ts 的 EFFECT_SPECS 一处说明（见 EffectSpec）。
 */
export interface Effect {
    /**
     * 这一个效果的身份。
     *
     * **可选**：老工程里没有，读到 undefined 的地方一律回落到数组下标
     * （`effectRef`）。新建的效果一定有。
     *
     * 加它是为了让参数曲线能指向"这一个效果的这个参数"。用下标的话，把第一个
     * 效果删掉，第二个的曲线就会串到别人身上 —— 而且是**静悄悄地串**，用户看到
     * 的是"我删了个混响，滤波开始自己乱扫"。
     */
    id?: string;
    kind: EffectKind;
    /** 关掉但不删掉，A/B 对比用。 */
    bypass: boolean;
    /** 干湿比，0 = 全干。压缩和滤波这类串联效果忽略它。 */
    mix: Unit;
    params: Record<string, number>;
}

/** 一个效果参数在面板上怎么画、取值范围多少。 */
export interface EffectParamSpec {
    key: string;
    label: string;
    /** 写给人看的一句话，面板上直接显示，不是 tooltip。见设计文档 §2.3。 */
    hint?: string;
    min: number;
    max: number;
    step: number;
    default: number;
    /** 单位后缀，比如 'ms' 'Hz' 'dB'。 */
    unit?: string;
    /** 滑块是否按对数取值 —— 频率类的必须是，不然低频区全挤在左边一点点。 */
    log?: boolean;
    /**
     * 这个参数能不能排曲线。
     *
     * **不是所有参数都能。** 排曲线的前提是它在音频图上落成一个 `AudioParam`：
     * 混响的"房间大小"要重新生成一整条脉冲响应，滤波的"类型"是个枚举下标，
     * 这两类改一次就得把节点拆了重建，没法按样本插值。只有真正落在 AudioParam
     * 上的才给排（`EffectChain.params` 里露出来的就是这些）。
     */
    automatable?: boolean;
}

export interface EffectSpec {
    kind: EffectKind;
    label: string;
    hint: string;
    params: EffectParamSpec[];
    /** 有没有干湿比。压缩、滤波、均衡没有。 */
    hasMix: boolean;
    /**
     * 这一种效果的面板**自己画**，不用那排通用滑块。
     *
     * 只有均衡是这样：EQ 的通用画法是一条能拖的曲线，七根滑块拼不出"我要把
     * 200 Hz 挖掉一点"这件事的形状。`params` 仍然要写全 —— 曲线编辑器读写的
     * 就是它们，而且默认值、取值范围、能不能排曲线也都只有这一份说明。
     *
     * 值是给 Inspector 认的一个标记，不是组件本身：`model/` 不认识 React。
     */
    custom?: 'eq';
}

/* ======================================================================
 * 3. 波形文档：剪辑（设计文档 §3.1、§5）
 * ==================================================================== */

/**
 * 一段音频在时间轴上的一次摆放。
 *
 * `source` 是不可变的原始采样，多个 Clip 可以共用同一份 —— 复制粘贴不拷贝
 * 采样数据，只多一个 Clip。
 */
export interface Clip {
    id: string;
    /** 每声道一条。不可变：任何编辑都产生新的 Float32Array，不原地改。 */
    source: Float32Array[];
    sampleRate: number;
    /** 用 source 的哪一段。 */
    offset: Frame;
    length: Frame;
    /** 放在时间轴的哪，单位是采样。 */
    at: Frame;
    /** 恒定增益，或一条折线。 */
    gain: number | Envelope;
    fadeIn: Seconds;
    fadeOut: Seconds;
    reverse: boolean;
    /** 半音，改音高但不改长度（相位声码器，离线）。 */
    pitch: number;
}

/* ======================================================================
 * 4. 频谱编辑（设计文档 §3.2、§6）
 * ==================================================================== */

/**
 * STFT 参数。
 *
 * `size` 就是设计文档 §6.2 那张表里的 N：1024/2048/4096/8192。hop 恒为
 * size/4（75% 重叠），因为 Hann 窗在这个重叠率下窗平方和是常数，不改任何
 * 东西时重建是精确的 —— 这是整个频谱模块的地基，别改成别的值。
 */
export interface StftParams {
    size: 1024 | 2048 | 4096 | 8192;
    sampleRate: number;
}

/** 一笔画笔。points 是 (帧, 频点) 对，展平存放。 */
export interface BrushStroke {
    points: Float32Array;
    /** 笔刷半径，单位：像素换算过的 (帧, 频点) 各一个。 */
    radiusFrames: number;
    radiusBins: number;
    /** 这一笔的强度，重复涂抹会累加。 */
    strength: Unit;
}

/**
 * 频谱上的一块区域。
 *
 * 单位一律是**帧号和频点号**，不是秒和赫兹 —— STFT 的窗口大小可以改，改了
 * 换算就变了。存物理量、画的时候换算。
 */
export type SpectralRegion =
    | {type: 'rect'; t0: number; t1: number; f0: number; f1: number}
    | {type: 'lasso'; polygon: Float32Array}
    | {type: 'brush'; strokes: BrushStroke[]}
    /** 基频 + 它的前 count 个泛音，各占 ±widthCents 音分。见设计文档 §6.4。 */
    | {type: 'harmonic'; hz: number; count: number; t0: number; t1: number; widthCents: Cents};

export type SpectralAction =
    | 'attenuate'   /* 衰减 amountDb（负值），只乘幅度不动相位 —— 零伪影 */
    | 'silence'     /* 衰减到 -∞ */
    | 'repair'      /* 从时间上的左右邻居插值填补，见设计文档 §6.2 */
    | 'gain'        /* 提升 amountDb（正值） */
    | 'extract';    /* 分离成新声音：本体减去它 */

export interface SpectralOp {
    id: string;
    region: SpectralRegion;
    action: SpectralAction;
    amountDb?: Db;
    /** 边缘羽化宽度，单位：帧/频点。默认给 3，别给 0 —— 硬边缘一定出金属味。 */
    feather: number;
}

/**
 * 一段噪声轮廓，降噪用（设计文档 §6.5）。
 *
 * `magnitude` 长度是 size/2+1，每个频点一个平均幅度。
 */
export interface NoiseProfile {
    size: StftParams['size'];
    sampleRate: number;
    magnitude: Float32Array;
}

/** 降噪参数。alpha 是"力度"，floor 是"保留度"。 */
export interface DenoiseSettings {
    profile: NoiseProfile;
    /** 过减因子，1~3。 */
    alpha: number;
    /**
     * 谱底限，0.01~0.2。**默认 0.05，不给拉到 0** —— 全减干净会出"水下咕噜声"
     * （musical noise），留一点底噪好听得多。见设计文档 §6.5。
     */
    floor: Unit;
}

/**
 * 画频谱用的数据。
 *
 * 显示用 Uint8 的 dB 图省内存（一分钟单声道 5 MB），全精度的幅度+相位只在
 * 当前操作的时间范围内临时算。见设计文档 D3。
 */
export interface Spectrogram {
    size: StftParams['size'];
    sampleRate: number;
    /** 帧数。 */
    frames: number;
    /** 每帧的频点数，= size/2+1。 */
    bins: number;
    /** frames * bins 个字节，行优先（一帧的所有频点连续）。0 = 底限，255 = 顶。 */
    db: Uint8Array;
    /** db 的 0 和 255 各对应多少分贝。 */
    minDb: Db;
    maxDb: Db;
}

/* ======================================================================
 * 5. 音色（设计文档 §3.3、§8、§9）
 * ==================================================================== */

export type OscWave = 'sawtooth' | 'square' | 'triangle' | 'sine';

export interface OscSettings {
    wave: OscWave;
    /** 八度偏移，-3~3。 */
    octave: number;
    /** 半音偏移，-12~12。 */
    semis: number;
    detune: Cents;
    /** 齐奏副本数：1/3/5/7。见设计文档 §8.1。 */
    unison: 1 | 3 | 5 | 7;
    /** 齐奏之间的离调量，音分。 */
    spread: Cents;
    /** 齐奏的立体声展开，0 = 全在中间。 */
    stereo: Unit;
    level: Unit;
}

export interface NoiseSettings {
    /** 白噪或粉噪。 */
    color: 'white' | 'pink';
    level: Unit;
}

export type FilterKind = 'lowpass' | 'highpass' | 'bandpass' | 'notch';

export interface FilterSettings {
    kind: FilterKind;
    /** 截止频率，Hz。 */
    cutoff: number;
    /** 共振，BiquadFilterNode 的 Q。 */
    resonance: number;
    /** 包络对截止的调制量，-1~1（可以反向）。 */
    envAmount: number;
    /** 键盘跟随，0~1：1 表示截止跟着音高走满。 */
    keyTrack: Unit;
}

export type LfoTarget = 'pitch' | 'filter' | 'volume' | 'pan';

export interface LfoSettings {
    wave: OscWave;
    /** Hz。sync 为真时改成"几分之几拍"，由 audio/synth.ts 折算。 */
    rate: number;
    sync: boolean;
    depth: Unit;
    target: LfoTarget;
    /** 起振延迟，秒。 */
    delay: Seconds;
}

/** 内置合成器的一套参数，见设计文档 §8。 */
export interface SynthPatch {
    osc1: OscSettings;
    osc2: OscSettings;
    noise: NoiseSettings;
    /** OSC1 调制 OSC2 频率的量，0~1。0 就是没有 FM。 */
    fm: Unit;
    filter: FilterSettings;
    /** 音量包络。 */
    ampEnv: Adsr;
    /** 滤波包络。 */
    filterEnv: Adsr;
    lfo1: LfoSettings;
    lfo2: LfoSettings;
    /** 滑音时间，秒。0 = 没有。 */
    glide: Seconds;
    /** 单音模式：后按的音打断先按的。 */
    mono: boolean;
    level: Unit;
}

/**
 * 采样器的一个音区（设计文档 §9.3）。
 *
 * `soundId` 引用工程里的另一个 sound 资源 —— 采样本身不内嵌在音色里，
 * 见设计文档 D2 的例外条款。
 */
export interface Zone {
    id: string;
    soundId: string;
    /** 给面板显示用的名字，跟着被引用的资源走。 */
    name: string;
    /** 音区范围，闭区间。 */
    lo: Midi;
    hi: Midi;
    /** 这份采样本身是什么音高。 */
    root: Midi;
    /** 力度层范围，0~127 闭区间。不分层就是 0~127。 */
    velLo: number;
    velHi: number;
    /** 用采样的哪一段。 */
    start: Frame;
    end: Frame;
    /** 循环区间；没有就是不循环，自然衰减。 */
    loop: {start: Frame; end: Frame; xfade: Frame} | null;
    gain: number;
    pan: number;
    tune: Cents;
}

export interface SamplerPatch {
    zones: Zone[];
    ampEnv: Adsr;
    filter: FilterSettings;
    glide: Seconds;
    level: Unit;
    /**
     * 鼓组模式：每个 zone 占一个键，不做音高伸缩，播放时不按 root 变调。
     * 见设计文档 §9.4。
     */
    drumKit: boolean;
}

/**
 * 一个音源。四种音源在乐谱里一视同仁，Track 只认这个联合类型。
 */
export type Instrument =
    /**
     * GM 音色库里的一个乐器（`audio/soundfont.ts`）。
     *
     * **这是默认的、也是唯一"能真正作曲"的那一档**：128 个 GM 乐器 + 完整鼓组，
     * 贝斯、鼓、吉他、弦乐、铜管齐全。`program` 是 0~127 的 GM 编号。
     */
    | {
        type: 'gm';
        program: number;
        /** 走打击乐通道（GM 的 channel 10）。 */
        drums?: boolean;
        /**
         * 从哪个音色库取这个音色。`audio/soundfont.ts` 里的库 id。
         *
         * **不给就是"跟着默认库走"**，也就是换默认库时这条轨跟着换 —— 绝大多数
         * 工程要的是这个，而且老工程里没有这个字段，不给正好保持原样。
         *
         * 给了就是钉死：专门的吉他库只给吉他轨用，别的轨还是默认库。用户自己传
         * 的库 id 是 `user:` 开头的，**只在他那台机器上存在** —— 别人打开这个
         * 工程时找不到就自动回落到默认库，不会哑掉。
         */
        bank?: string;
        /**
         * 变体号，也就是 MIDI 的 bank MSB。不给 = 0 = 标准那一档。
         *
         * GM 只规定了 128 个标准音色，但音色库普遍在**变体 bank** 上再放一批：
         * MuseScore 的尤克里里在 bank 8 program 24，管风琴的表情控制版在
         * bank 17。实测默认库里有 145 个这样的音色，Roland GS 有 98 个 ——
         * 没有这个字段的话它们一个都选不到。
         *
         * 注意和 `bank` 是两回事：`bank` 是"哪个音色库文件"，这个是"库里的
         * 哪一档变体"。两者都靠 CC0 之外的机制区分 —— 库靠一个库一个合成器，
         * 变体才是真正发 CC0 的那个。
         */
        variant?: number;
    }
    /** scratch-vm music 扩展的 21 个乐器，index 是 0~20。和积木音色逐字节一致。 */
    | {type: 'builtin'; index: number}
    /** 同一个扩展的 18 个打击乐。 */
    | {type: 'drums'}
    | {type: 'synth'; patch: SynthPatch}
    | {type: 'sampler'; patch: SamplerPatch};

/** 出厂乐器的元数据，从 scratch-vm 的 INSTRUMENT_INFO 读出来。 */
export interface BuiltinInstrumentInfo {
    index: number;
    name: string;
    dirName: string;
    releaseTime: Seconds;
    /** 有采样的那些音高。 */
    samples: Midi[];
}

/* ======================================================================
 * 6. 乐谱（设计文档 §3.4、§7）
 * ==================================================================== */

export interface Note {
    id: string;
    start: Beats;
    length: Beats;
    /** 鼓轨里存 1~18 的打击乐编号，或自制鼓组的 zone 序号。 */
    pitch: Midi;
    velocity: number;
    tie?: boolean;
}

/**
 * 一个**片段**：轨道时间线上的一块，里面装着音符。
 *
 * 这是编曲台的基本单位（Medly / FL / Ableton 里的 clip）。第一版没有这个概念，
 * 一条轨道就是一条从头到尾的音符流 —— 那样没法"把这四小节的鼓复制到后面
 * 八次"，而那正是编曲的主要动作。
 *
 * 叫 `Region` 不叫 `Clip`，是因为 `Clip` 已经被采样编辑器占了（那是一段音频，
 * 这是一段音符）。两个东西同名会让每个文件都要先想一秒"这是哪个 Clip"。
 */
/**
 * 摊平之后的音符：绝对时间，外加它该用哪个音色发声。
 *
 * `flattenTrack` 的输出。多这一个字段是因为**音色可以是片段级的** —— 摊平之后
 * 片段这一层就没了，音色必须跟着音符走，否则调度器无从知道这一个音该用谁发声。
 *
 * 继承 `Note` 而不是另起一个类型：所有只读音高时长的地方（画卷帘、导出积木、
 * 算长度）一行都不用改。
 */
export interface FlatNote extends Note {
    instrument: Instrument;
}

/**
 * 片段里放的是**一段音频**，而不是音符。
 *
 * 别的编曲软件里叫「音频片段」：拖一段人声或者鼓循环进播放列表，和写出来的
 * 那些片段并排摆着一起播。我们这里同一个 `Region` 两种都装 —— 有 `audio`
 * 就放音频，没有就放 `notes`。
 *
 * ## 为什么是引用，不是内嵌
 *
 * 乐谱最后是 gzip 成一段 JSON 塞进 Scratch 的声音资源里的。把几兆 PCM 编进
 * 那段 JSON，一首曲子的资源会涨到几十兆，而且**同一段音频用两次就存两份**。
 *
 * 所以只存一个 `soundId`，音频本身仍然是工程里的一个声音：它在声音库里看得见、
 * 能用波形编辑器改，改完曲子里跟着变。采样器的音区也是这么引用的（见
 * `io/vmBridge.ts` 的 `bufferBySoundId`）—— 用 id 不用序号，因为删掉前面一个
 * 声音会让所有序号整体挪位，而 id 不会。
 */
export interface RegionAudio {
    /** 引用工程里哪个声音。 */
    soundId: string;
    /**
     * 那个声音叫什么。
     *
     * 冗余存一份，是为了**它被删掉之后还能说清楚缺的是哪一个** —— 只剩一个
     * `soundId` 的话，界面上只能显示"音频丢了"，用户不知道该去找回什么。
     */
    name?: string;
    /** 从音频的第几秒开始用。裁掉开头用的。 */
    offset: Seconds;
    /** 增益，0~1。 */
    gain: Unit;
    fadeIn: Seconds;
    fadeOut: Seconds;
    /**
     * 播放速度倍率，1 是原速。
     *
     * 默认顺带改音高（和采样器一样，就是改采样率）。想只改长度不改音高，
     * 开 {@link keepPitch}。
     */
    rate?: number;
    /**
     * 变速时保持音高。
     *
     * 开了之后 `rate` 只改长度：借来的 128 BPM 的鼓 loop 塞进 140 BPM 的曲子里，
     * 拍子对得上而鼓组不会跟着升调。做法是**离线**先用相位声码器把这段音频
     * 拉伸好（`model/dsp/stretch.ts`）再按原速放 —— 实时做不了，Web Audio 没有
     * 现成的变速不变调节点。
     *
     * 代价是瞬态会被抹开一点，拉伸比越远越明显，所以界面上把范围夹在
     * 0.5~2 倍。
     */
    keepPitch?: boolean;
}

export interface Region {
    id: string;
    /** 在轨道时间线上从第几拍开始。 */
    at: Beats;
    /**
     * 长度，拍。
     *
     * **超出这个长度的音符不发声**（被裁掉，但数据留着）—— 这样把片段拖短再
     * 拖长，音符不会丢，和所有正经 DAW 的行为一致。
     */
    length: Beats;
    /**
     * 里面的音符。
     *
     * ⚠️ `Note.start` 是**相对片段开头**的，不是绝对时间。这是整个模型最容易
     * 搞错的一条：相对存放，复制片段才是拷一份数据、改 `at` 就完事；绝对存放
     * 的话每复制一次都要重算全部音符。
     */
    notes: Note[];
    /** 片段名，编曲台上显示。不给就按轨道名 + 序号。 */
    name?: string;
    /**
     * 重复几遍。1 = 只放一遍。
     *
     * 循环是**播放时展开**的，不复制音符 —— 一段四小节的鼓循环 64 遍，数据仍然
     * 只有那四小节。
     */
    repeat?: number;
    /** 片段自己的颜色；不给就跟着轨道色。 */
    colour?: number;
    /**
     * 这个片段放的是一段音频。
     *
     * 有它的时候 `notes` 不发声（数据留着，改回音符片段还在）；轨道的
     * `instrument` 也不管它 —— 音频就是音频，没有"用什么音色演奏"这回事。
     */
    audio?: RegionAudio;
    /**
     * 这一段用别的音色。不给就跟着轨道走。
     *
     * ## 为什么放在片段上
     *
     * MIDI 允许**曲子中途给同一条通道换乐器**（0xCn program change），一条
     * "主旋律"通道前半段钢琴、后半段弦乐是常见写法。我们的模型里音色本来是
     * 轨道级的，装不下这件事 —— 导入时只能取第一个音色，后面全用错的音色发声。
     *
     * 放在**片段**上而不是"轨道上的一串换音色点"，理由有三条：
     *
     * 1. **语义正好对上。** MIDI 的 program change 从那一刻起对后续音符生效，
     *    而片段就是一段连续的时间；在换乐器处切一刀，两边各自成段，和 MIDI
     *    的行为逐音符一致（跨界的音符保持它开始时的音色，MIDI 也是这样）。
     * 2. **拖一段走，声音跟着走。** 片段是编曲台上唯一能拖、能复制、能循环的
     *    单位。音色跟着片段，"把副歌那段弦乐挪到第二段"就是拖一下的事。
     * 3. **不用新建一堆轨道。** 换三次乐器不该变成三条轨。
     *
     * 取值规则只有一条：**片段写了就用片段的，没写就用轨道的**（`instrumentOf`）。
     */
    instrument?: Instrument;
    /**
     * 演奏曲线：弯音、揉弦、触后。
     *
     * 和音符一样**相对片段开头**，跟着片段走 —— 把一段солo拖到别的地方，它的
     * 滑音也跟着过去。放在片段里而不是轨道上，就是为了这一条。
     */
    automation?: Automation[];
}

/* ======================================================================
 * 演奏曲线（automation）
 *
 * MIDI 里这几样都是**通道级、逐点变化**的：一个音符发声途中音高连续滑动
 * （弯音）、周期性抖动（揉弦）、按压力度起伏（触后）。它们不属于某一个音符，
 * 所以不放进 `Note`，而是片段里一条独立的曲线。
 * ==================================================================== */

export type AutomationKind =
    /**
     * 效果参数。
     *
     * 和下面那些**不是一类东西**：那些是"演奏"（弯音、揉弦、力度起伏），是乐手
     * 手上的动作，跟着音符走、跟着片段走；这一档是"混音"，是调音台上的动作，
     * 跟着轨道走。所以它住在 `Track.automation` 而不是 `Region.automation`，
     * 而且要 `target` 说明排的是哪个效果的哪个参数。
     *
     * 值一律归一化到 0~1，实际参数值由 `EffectParamSpec` 的 min/max/log 折算 ——
     * 存 0~1 而不是存真实值，是为了让"把截止频率范围从 20k 改到 22k"这种事
     * 不会把已经画好的曲线全部改错。
     */
    | 'effect'
    /** 弯音轮。值域 −1~1，对应 ∓`bendRange` 个半音（默认 ±2）。 */
    | 'bend'
    /** 调制轮（CC1）。0~1，通常是揉弦深度。 */
    | 'modulation'
    /** 表情（CC11）。0~1，音量的连续起伏，和轨道推子是相乘的。 */
    | 'expression'
    /** 触后（channel pressure）。0~1。 */
    | 'pressure'
    /**
     * 声像（CC10）。**0~1，0.5 是正中**，0 全左、1 全右。
     *
     * 值域用 0~1 而不是 −1~1，是为了和 MIDI 的 CC10（0~127，64 居中）一一对应
     * ——导进导出都不用换算，也就不会有"来回一趟偏了一格"的问题。真正推给
     * `StereoPannerNode` 的时候才折算成 −1~1（`audio/graph.ts`）。
     *
     * 和 `Track.pan` 的分工：`Track.pan` 是**摆位置**（这件乐器坐在哪），曲线是
     * **动起来**（一段扫弦从左扫到右）。两者相乘不合适 —— 声像不是增益，叠加
     * 没有物理意义；所以**有曲线时以曲线为准**，`Track.pan` 那个推子仍然管
     * 没有曲线的那些段。
     */
    | 'pan'
    /**
     * 音量包络（CC7）。0~1。
     *
     * ## 和「表情」的分工
     *
     * 两个都让这条轨随时间变响变轻，MIDI 里它们也**确实是相乘的**：CC7 是
     * 推子（这条轨在混音里坐多大），CC11 是表情踏板（演奏时的起伏）。管风琴和
     * 弦乐的谱子里表情是**演奏的一部分**，而推子是混音师的活。
     *
     * 我们照着分：写曲子的人画的是这一条（界面上就叫「音量」），MIDI 导进来时
     * 两条各归各的，导出去也各写各的 CC —— 合成一条的话来回一趟就分不开了。
     *
     * 实现上是**两个串在一起的增益节点**（`TrackBus.envelope` 和
     * `TrackBus.expression`），天然相乘。
     */
    | 'volume';

/** 曲线上的一个点。 */
export interface AutomationPoint {
    /** **相对片段开头**的拍数。 */
    at: Beats;
    /** 归一化的值，含义见 {@link AutomationKind}。 */
    value: number;
}

/**
 * 一条演奏曲线。
 *
 * 点之间**线性插值**，第一个点之前和最后一个点之后取端点值。不做曲线拟合：
 * MIDI 本来就是一串离散的控制器消息，插值出来的平滑度骗不出原文件没有的信息，
 * 而且线性插值在卷帘上画出来是什么样，听起来就是什么样。
 */
export interface Automation {
    kind: AutomationKind;
    /** 按 `at` 升序。空数组 = 这条曲线不存在，等价于没有。 */
    points: AutomationPoint[];
    /**
     * 弯音的半音范围，只有 `kind === 'bend'` 用得上。
     *
     * MIDI 的弯音范围是靠 RPN 0 设的，多数文件不设，默认 ±2 个半音。
     */
    bendRange?: number;
    /**
     * 排的是哪个效果的哪个参数，只有 `kind === 'effect'` 用得上。
     *
     * 格式 `${效果 id}.${参数名}`，比如 `fx7.cutoff`。效果 id 见 `Effect.id`；
     * 老工程里的效果没有 id，那时是 `#下标`（`audio/effects.ts` 的 `effectRef`）。
     *
     * 指不到东西（效果被删了、被旁通了、那个参数不能排）时**什么都不做**，
     * 不报错：曲线是一份数据、效果表是另一份，两者对不上是常态。
     */
    target?: string;
}

export interface Track {
    id: string;
    name: string;
    instrument: Instrument;
    /**
     * 这一轨的片段，按 `at` 升序。
     *
     * 播放、渲染、导出一律不要自己遍历这个数组去算绝对时间 —— 用
     * `model/score.ts` 的 `flattenTrack(track)`，它会处理 `repeat` 展开、
     * 超出 `length` 的裁剪、以及相对时间到绝对时间的换算。
     */
    regions: Region[];
    volume: Unit;
    /** -1 全左，1 全右。 */
    pan: number;
    mute: boolean;
    solo: boolean;
    effects: Effect[];
    /**
     * 往各条总线发多少，键是 `Bus.id`，值 0~1。没有这个字段 = 一条都不发。
     *
     * **后推子**：发送量是在这一轨的推子之后取的，所以把轨道拉小，它送去混响的
     * 量也跟着小 —— 这是所有调音台的默认行为，不然拉小一条轨会听见它的混响
     * 反而变突出。
     */
    sends?: Record<string, Unit>;
    /**
     * 这一轨的声音**送到哪儿**。不给 = 直接进主输出。
     *
     * 给一条总线的 id，这一轨就变成那条总线的成员 —— 也就是别的软件里说的
     * "编组"：五条鼓轨都指向「鼓组」，那条总线的推子就是整组的推子，挂在它
     * 上面的压缩器压的是整组的和。
     *
     * 和 {@link sends} 是两回事，别混：发送是**复制一份**送过去（干声仍然
     * 自己走），输出是**整个搬过去**（原来那条路没有了）。前者用来做共享混响，
     * 后者用来做编组。
     *
     * 指向一条不存在的总线时回落到主输出 —— 总线被删掉之后那一轨不能就此哑掉。
     */
    output?: string;
    /**
     * 混音曲线：效果参数随时间变化。**绝对拍**，不跟片段走。
     *
     * 和 `Region.automation` 分两个家，界线只有一条：**演奏跟着片段走，混音
     * 跟着轨道走**。把混响量画在片段上的话，复制那个片段到别处会把这段混音
     * 动作一起带过去 —— 没人要那个。而"副歌前把低通慢慢打开"这件事本来就
     * 横跨好几个片段，装不进任何一个。
     */
    automation?: Automation[];
    /** 卷帘上这一轨的颜色，取自 render/palette.ts 的 trackColours。 */
    colour: number;
}

export type ScaleMode = 'major' | 'minor' | 'pentatonic' | 'blues' | 'dorian' | 'chromatic';

export interface KeyChange {
    bar: number;
    /** 主音的音级，0 = C。 */
    tonic: number;
    mode: ScaleMode;
}

export interface MeterChange {
    bar: number;
    num: number;
    den: number;
}

export interface TempoChange {
    bar: number;
    bpm: number;
}

export interface Score {
    bpm: number;
    /** 空数组 = 全曲一个速度。 */
    tempoMap: TempoChange[];
    /** 至少有一条，bar 0 的那条。 */
    meter: MeterChange[];
    /** 至少有一条，bar 0 的那条。 */
    key: KeyChange[];
    /** 摇摆量，0 = 平均，1 = 三连音感。 */
    swing: Unit;
    tracks: Track[];
    loop: {from: Beats; to: Beats} | null;
    /**
     * 时间线上的标记（段落）。按 `at` 升序。空/不给 = 一个都没有。
     *
     * 一首曲子的结构 —— 前奏、主歌、副歌 —— 在编曲台上本来只能靠数小节。
     * 标记把它写在标尺上，顺带成了导航的落点：点一下跳过去，双击就循环
     * "这一段"（这个标记到下一个标记之间）。
     */
    markers?: Marker[];
    /**
     * 效果总线（aux）。空/不给 = 一条都没有。
     *
     * 一条总线就是"一份大家共用的效果"：几条轨各送一点进去，混响只算一遍。
     * 和每轨各挂一个混响的区别不只是省 CPU —— **听感也不一样**：共用一个空间
     * 意味着这几件乐器听起来在同一个房间里，而各带一份是各在各的房间。
     */
    buses?: Bus[];
    /**
     * 主输出。
     *
     * **可选**：老工程里没有这个字段，读到 undefined 就当"推子推满、防爆音开着"
     * （`masterOf`）。存进乐谱而不是放在界面状态里，是因为它和轨道推子一样是
     * 作品的一部分 —— 刷一下页面就回到满格的主推子等于没有主推子。
     */
    master?: MasterSettings;
}

/**
 * 时间线上的一个标记。
 *
 * 只有一个位置、没有长度：段落的"长度"由**到下一个标记为止**决定。存成区间的
 * 话，用户就要维护一堆首尾相接的边界，而实际上他心里只有"副歌从这儿开始"。
 */
export interface Marker {
    id: string;
    /** 第几拍。 */
    at: Beats;
    name: string;
}

/**
 * 一条效果总线。
 *
 * 结构上就是**一条没有乐器的轨道**：进来的信号过一遍效果链、过一个推子、送进
 * 主输出。所以音频那边直接复用 `createTrackBus`，不另写一套。
 */
export interface Bus {
    id: string;
    name: string;
    effects: Effect[];
    volume: Unit;
}

/** 主输出的两项设置。 */
export interface MasterSettings {
    volume: Unit;
    /**
     * 防爆音（软削）。默认开。
     *
     * 它不是音色处理，是安全带：多轨叠加很容易冲过 0 dBFS，而数字削顶是最难听
     * 的一种失真。留一个开关是因为"我自己知道我在干什么"这种场合确实存在，
     * 比如要把导出的东西再拿去别处做母带。
     */
    limiter: boolean;
    /**
     * 主输出上的效果，作用在全部轨道汇总之后。
     *
     * 和轨道上的效果是两件事：轨道效果塑造**一件乐器**，主输出效果处理**整首
     * 曲子**（母带那一档的均衡、压缩）。排在主推子**之前** —— 推子是最后一道
     * 音量，压缩器应该听到你推之前的电平。
     */
    effects?: Effect[];
}

/* ======================================================================
 * 7. 文档（设计文档 §3.1）
 * ==================================================================== */

export type DocKind = 'sample' | 'score' | 'instrument';

export interface SampleDoc {
    kind: 'sample';
    clips: Clip[];
    spectral: SpectralOp[];
    effects: Effect[];
    sampleRate: number;
    channels: number;
}

export interface ScoreDoc {
    kind: 'score';
    score: Score;
}

export interface InstrumentDoc {
    kind: 'instrument';
    instrument: Instrument;
    /** 音色的名字，和资源名一致。 */
    name: string;
}

export type SoundDoc = SampleDoc | ScoreDoc | InstrumentDoc;

/* ======================================================================
 * 8. 撤销（设计文档 D6）
 * ==================================================================== */

/**
 * 一步操作。
 *
 * 存的是"怎么改"，不是"改完长什么样" —— 波形一步一份 AudioBuffer 是现在
 * 那版编辑器的做法，一分钟的声音撤销栈能吃掉几百兆。
 *
 * `apply` 必须是纯函数：拿旧文档返回新文档，不原地改。
 */
export interface Command {
    label: string;
    apply: (doc: SoundDoc) => SoundDoc;
    invert: (doc: SoundDoc) => SoundDoc;
}

/* ======================================================================
 * 9. 走带（设计文档 §4.1）
 * ==================================================================== */

export interface TransportState {
    playing: boolean;
    recording: boolean;
    /** 播放头，单位：秒（波形形态）或拍（编谱形态）。 */
    position: number;
    /** 全长，同上单位。 */
    duration: number;
    looping: boolean;
    metronome: boolean;
}

/** 播放一段音频或一段乐谱时，走带回报的东西。 */
export type TransportListener = (state: TransportState) => void;

/* ======================================================================
 * 10. 画布调色板
 * ==================================================================== */

/**
 * canvas 上要用的颜色。
 *
 * theme.css 说得很清楚：除了它自己，任何地方硬编码颜色都是 bug。canvas 读
 * 不到 CSS 变量，所以由 render/palette.ts 用 getComputedStyle 读一次、缓存、
 * 主题切换时失效，再传给每个画东西的函数。**render/ 下面不许出现色值字面量**。
 */
export interface Palette {
    bg: string;
    panel: string;
    line: string;
    lineStrong: string;
    text: string;
    textDim: string;
    accent: string;
    danger: string;
    /** 选区的半透明填充。 */
    selection: string;
    /** 播放头。 */
    playhead: string;
    /** 格子线（每半音、每量化格一条），比 grid 还淡一档，密到几乎只是纹理。 */
    gridSoft: string;
    /** 网格线，比 line 更淡。 */
    grid: string;
    /** 小节线，比 grid 明显。 */
    gridStrong: string;
    /**
     * 编曲台、卷帘和两条标尺上的小节线：比 gridStrong 再亮一档、不带蓝灰（反馈 #365：
     * 小节线和拍线差不多重，翻页之后找不到自己在第几小节）。
     */
    bar: string;
    /** 隔一小节铺的那层极淡的底色，一眼数得出小节。 */
    barBand: string;
    /** 轨道配色，卷帘上一轨一个，按 Track.colour 取模。 */
    track: string[];
    /** 频谱色阶：从底噪到满幅的 256 级，感知均匀，见设计文档 §6.3。 */
    spectral: Uint8ClampedArray;
}

/* ======================================================================
 * 11. 视口
 * ==================================================================== */

/** 一个横向可缩放视图的可见范围。单位由使用者决定（秒 / 拍 / 帧）。 */
export interface TimeViewport {
    from: number;
    to: number;
    /** 画布的 CSS 像素宽度。 */
    width: number;
    /** devicePixelRatio。 */
    dpr: number;
}

/** 卷帘和频谱还要一个纵向范围。 */
export interface PitchViewport {
    /** 底部音高（卷帘）或底部频率的对数（频谱）。 */
    lo: number;
    hi: number;
    height: number;
}

/* ======================================================================
 * 12. 跨模块函数签名
 *
 * 实现方照抄这些别名，调用方只认这些别名。谁都不要在自己的文件里另写一份
 * 结构相同的类型 —— 那样类型是兼容的，但改起来要改两处。
 * ==================================================================== */

/** render/peaks.ts：多分辨率峰值缓存，见设计文档 §11。 */
export interface PeakCache {
    /** 一个声道的采样长度。 */
    readonly length: number;
    readonly sampleRate: number;
    readonly channels: number;
    /**
     * 取某个区间内每一列的极值。
     *
     * `out` 由调用方分配，长度 >= columns*2，写成 [min0,max0,min1,max1,...]。
     * 自动挑最接近的那一级金字塔，不会退化成扫全部采样。
     */
    read: (channel: number, from: Frame, to: Frame, columns: number, out: Float32Array) => void;
}

/** 一个正在发声的音符。合成器和采样器都返回这个。 */
export interface Voice {
    /** 松键：进入 release 段。 */
    release: (when: Seconds) => void;
    /** 立刻掐掉（抢占用），带一点淡出。 */
    steal: (when: Seconds) => void;
    /** release 走完的时刻，调度器据此回收。 */
    readonly endsAt: Seconds;
    /**
     * 这个声部的音高微调，单位**音分**（100 音分 = 一个半音）。
     *
     * 走带把弯音和揉弦写在这上面。给的是 AudioParam 而不是一个 setter，
     * 是因为曲线要**排进未来**（`linearRampToValueAtTime`）：调度器提前
     * 一百多毫秒排音符，那时候曲线上的点还没到，只能交给音频线程自己走。
     *
     * 没有这一项的乐器（AudioWorklet 合成器）自己在 `automate` 里处理，
     * 见 `InstrumentPlayer.automate`。两条路只会走一条。
     */
    readonly detune?: AudioParam | null;
}

/** 起一个音。when 是 AudioContext 时间轴上的绝对时刻。 */
export type VoiceFactory = (
    pitch: Midi,
    velocity: number,
    when: Seconds,
    /** 音符的计划时长；采样器据此决定要不要循环。 */
    duration: Seconds,
    destination: AudioNode
) => Voice | null;

/**
 * 一个可以发声的乐器实例。
 *
 * audio/instruments.ts、audio/sampler.ts、audio/synth.ts 各自提供一个工厂，
 * 由 audio/graph.ts 按 Instrument 的 type 分派。
 */
export interface InstrumentPlayer {
    play: VoiceFactory;
    /** 采样还没加载完时为假，UI 据此显示"加载中"。 */
    readonly ready: boolean;
    /** 等采样加载完。 */
    whenReady: () => Promise<void>;
    /**
     * 把一个演奏曲线的控制点排给这个乐器，**整条通道**一起生效。
     *
     * 只有自己管着一条 MIDI 通道的乐器（GM 音色库的 AudioWorklet 合成器）
     * 实现得了：弯音、揉弦、触后在 SoundFont 里是通道级的参数，不是某一个
     * 声部的。别的乐器不实现，走带会退到逐声部的 `Voice.detune`。
     *
     * @param kind 哪一档曲线
     * @param value 归一化的值。弯音 −1..1（乘 `bendRange` 才是半音），
     *              揉弦、触后、表情 0..1
     * @param when AudioContext 时间轴上的绝对时刻
     * @param destination 这一轨的总线入口，用来找到对应的通道
     * @returns 真的排上了才是 true。离线渲染没有 worklet，这时返回 false，
     *          调用方据此改走逐声部那条路
     */
    automate?: (
        kind: AutomationKind, value: number, when: Seconds, destination: AudioNode,
        /** 弯音专用：`value` 为 ±1 时是几个半音。 */
        bendRange?: number
    ) => boolean;
    dispose: () => void;
}

/** WAV 里我们自己的那几个 chunk，见设计文档 D2。 */
export interface WavChunks {
    /** 乐谱源。 */
    gsco?: Score;
    /** 波形的剪辑链 + 频谱操作表。 */
    gclp?: {clips: Omit<Clip, 'source'>[]; spectral: SpectralOp[]; effects: Effect[]};
    /** 音色定义。 */
    ginst?: Instrument;
}

/** 频谱 Worker 认的活。 */
export type SpectralJob =
    | {job: 'analyse'; channel: Float32Array; params: StftParams; minDb: Db; maxDb: Db}
    | {job: 'apply'; channel: Float32Array; params: StftParams; ops: SpectralOp[]}
    | {job: 'denoise'; channel: Float32Array; params: StftParams; settings: DenoiseSettings}
    | {job: 'profile'; channel: Float32Array; params: StftParams; from: Frame; to: Frame}
    | {job: 'hum'; channel: Float32Array; sampleRate: number; base: 50 | 60; harmonics: number};

export type SpectralResult =
    | {job: 'analyse'; spectrogram: Spectrogram}
    | {job: 'apply'; channel: Float32Array}
    | {job: 'denoise'; channel: Float32Array}
    | {job: 'profile'; profile: NoiseProfile}
    | {job: 'hum'; channel: Float32Array};
