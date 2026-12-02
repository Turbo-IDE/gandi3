/*
 * 频谱编辑的工具栏和动作浮条（设计文档 §6.4、§6.5）。
 *
 * 整个组件是一层浮在频谱画布上的**透明覆盖层**：自己不吃指针事件，只有那两块
 * 玻璃面板吃。所以它要放在 `<SpectrogramView>` 的 children 里 —— 画布该怎么拖
 * 还怎么拖，工具面板浮在上面。
 *
 * 版式按 UI-SPEC §0：左上角那条浮条上**只留六个工具**（它们是互斥的工具选择，
 * 每次编辑都要用），降噪和去嗡嗡那一摊参数收进 ⋯ 弹出层。动作浮条只在真的选
 * 中了东西之后才浮出来；没选中时那块地方也不空着，写一句话告诉人下一步做什么。
 *
 * 它不改文档：选好区域按了按钮，就把一条 `SpectralOp` 交给外壳，由外壳去调
 * `workers/spectralClient` 并落进撤销栈。自己动手的只有两件事 ——
 *   1. **学习噪声**：拿当前时间选区去算 `NoiseProfile`，这是降噪面板自己的状态，
 *      交给外壳反而要多传一个来回；
 *   2. **衰减实时试听**：只把选区那几十毫秒重算一遍就地放出来。滑块要跟耳朵对
 *      得上，走一圈外壳 + 撤销栈是做不到的。
 *
 * 两个默认值是这个面板存在的一半意义（设计文档 §6.4、§6.5）：羽化默认 3 不是 0，
 * 保留度默认 0.05 且不许拉到 0。硬边缘出金属味、全减出水下咕噜声，都是新手第一
 * 次就会踩、踩了还不知道为什么难听的坑。
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {
    Db, DenoiseSettings, Frame, NoiseProfile, SpectralOp, SpectralRegion, StftParams, Unit
} from '../model/types';
import {frameToSample} from '../model/dsp/stft';
import {applySpectral, learnNoise} from '../workers/spectralClient';
import {ctx, master} from '../audio/context';
import {Btn, Group, Hint, Row, Select, Sep, Slider} from './bits';
import './css/wave.css';
import {t as i18nT, tm} from '@/i18n';

/* ======================================================================
 * 对外的类型
 * ==================================================================== */

/** 六个工具（设计文档 §6.4）。图标名字和 icons.tsx 里一致，不是巧合。 */
export type SpectralTool = 'rect' | 'lasso' | 'brush' | 'harmonic' | 'column' | 'row';

export interface SpectralToolsProps {
    tool: SpectralTool;
    onTool: (tool: SpectralTool) => void;
    /** 当前选区。null 就不浮出动作浮条 —— 没选东西时那一条只是碍事。 */
    region: SpectralRegion | null;
    /** 羽化宽度，受控：频谱视图画选区边缘时用的是同一个值。 */
    feather: number;
    onFeather: (feather: number) => void;
    /** 当前声道数据，学习噪声和试听要用。 */
    channel: Float32Array | null;
    params: StftParams;
    /** 提交一次频谱操作（衰减/静音/修复/提升）。 */
    onOp: (op: SpectralOp) => void;
    /** 提取为新声音：把选中的内容分出去，本体减掉它。 */
    onExtract: (op: SpectralOp) => void;
    /** 复制选中的内容（不动原声音）。 */
    onCopy?: (op: SpectralOp) => void;
    /** 降噪：外壳拿这份设置去跑 `denoise`。 */
    onDenoise: (settings: DenoiseSettings) => void;
    /** 去嗡嗡：50 Hz（中国）或 60 Hz。 */
    onHum: (base: 50 | 60) => void;
    /** 外面有活在跑（Worker 忙着），动作按钮变灰。 */
    busy?: boolean;
    /**
     * 把这一页的工具挂到哪儿去。
     *
     * 给了就整块 portal 到走带条上那条槽位里 —— 界面上**只有一条工具栏**，
     * 而它的右半边跟着"现在在哪一页"变。上一版这几套工具各自浮在画布左上角，
     * 于是每一页都有两条栏，而顶上那条不管在哪一页都长得一模一样。
     *
     * 只搬**工具**那一条；选中一块之后出现的那个动作面板（`.s2-sp-float`）
     * 留在画布上 —— 它是跟着选区走的上下文，离选区越近越好。
     */
    toolsHost?: HTMLElement | null;
    className?: string;
}

/* ======================================================================
 * 常量
 * ==================================================================== */

const TOOLS: {tool: SpectralTool; icon: 'rect' | 'lasso' | 'brush' | 'harmonic' | 'column' | 'row'; label: string}[] = [
    {tool: 'rect', icon: 'rect', label: tm('框选：选取时间和频率范围')},
    {tool: 'lasso', icon: 'lasso', label: tm('套索：框选任意形状')},
    {tool: 'brush', icon: 'brush', label: tm('画笔：涂抹选区，重复涂抹可加深')},
    {tool: 'harmonic', icon: 'harmonic', label: tm('谐波选择：点击一个音，选中其全部泛音')},
    {tool: 'column', icon: 'column', label: tm('时间选择：整列，等同于波形上的选区')},
    {tool: 'row', icon: 'row', label: tm('频率选择：整行，例如 60 Hz 附近的全部频率')}
];

/** 提升一次给多少 dB。再多就该提醒人了（设计文档 §6.2）。 */
const BOOST_DB: Db = 6;

/** 试听最多重算多长，秒。选区再长也只放开头这一截，等不起。 */
const PREVIEW_MAX = 0.6;

/* ======================================================================
 * 区域上的小工具
 * ==================================================================== */

/** hop 恒为 size/4，这是 types.ts 写死的地基，不是这里的假设。 */
const hopOf = (size: StftParams['size']): number => size / 4;

/**
 * 一块区域覆盖的时间范围，单位是**采样**。
 *
 * 区域里存的是 STFT 帧号，而 `learnNoise` 这类接口收的是采样序号 —— 换算只该
 * 有一处，就是这里，而且走 `frameToSample`，不自己写 `frame * hop`：STFT 首尾
 * 各补了半个窗的零，第 0 帧的窗中心是负的，自己算会整体偏半个窗（N=2048 下
 * 23 毫秒）。选区里没有时间信息（比如空的画笔）就返回 null。
 */
export const regionTimeRange = (
    region: SpectralRegion, size: StftParams['size']
): {from: Frame; to: Frame} | null => {
    const params: StftParams = {size, sampleRate: 1};
    const span = (t0: number, t1: number): {from: Frame; to: Frame} => ({
        // 补零区不是真的音频，钳到 0；末尾由调用方按数组长度再钳一次。
        from: Math.max(0, frameToSample(t0, params)),
        to: Math.max(0, frameToSample(t1, params))
    });
    if (region.type === 'rect' || region.type === 'harmonic') {
        return span(region.t0, region.t1);
    }
    if (region.type === 'lasso') {
        const pts = region.polygon;
        if (pts.length < 2) {
            return null;
        }
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < pts.length; i += 2) {
            lo = Math.min(lo, pts[i]);
            hi = Math.max(hi, pts[i]);
        }
        return span(lo, hi);
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const stroke of region.strokes) {
        for (let i = 0; i < stroke.points.length; i += 2) {
            lo = Math.min(lo, stroke.points[i] - stroke.radiusFrames);
            hi = Math.max(hi, stroke.points[i] + stroke.radiusFrames);
        }
    }
    return Number.isFinite(lo) ? span(lo, hi) : null;
};

/**
 * 把一块区域整体沿时间轴挪 `frames` 个 STFT 帧。
 *
 * 试听只把选区那一小段切出来单独算，切片的第 0 帧不是全曲的第 0 帧，区域坐标
 * 得跟着挪，否则试听的是隔壁。
 */
const shiftRegion = (region: SpectralRegion, frames: number): SpectralRegion => {
    if (region.type === 'rect') {
        return {...region, t0: region.t0 + frames, t1: region.t1 + frames};
    }
    if (region.type === 'harmonic') {
        return {...region, t0: region.t0 + frames, t1: region.t1 + frames};
    }
    if (region.type === 'lasso') {
        const moved = new Float32Array(region.polygon);
        for (let i = 0; i < moved.length; i += 2) {
            moved[i] += frames;
        }
        return {type: 'lasso', polygon: moved};
    }
    return {
        type: 'brush',
        strokes: region.strokes.map(s => {
            const moved = new Float32Array(s.points);
            for (let i = 0; i < moved.length; i += 2) {
                moved[i] += frames;
            }
            return {...s, points: moved};
        })
    };
};

let opSeq = 0;
const nextId = (): string => `sop-${++opSeq}`;

/* ======================================================================
 * 组件
 * ==================================================================== */

/**
 * 频谱工具栏 + 动作浮条。
 *
 * 放在 `<SpectrogramView>` 里当 children。自身 `pointer-events: none`，只有面板
 * 本身可点，画布的拖拽不受影响。
 */
export const SpectralTools: React.FC<SpectralToolsProps> = ({
    tool, onTool, region, feather, onFeather, channel, params,
    onOp, onExtract, onCopy, onDenoise, onHum, busy, className, toolsHost
}) => {
    const [amount, setAmount] = useState<Db>(-18);
    const [more, setMore] = useState(false);
    const [profile, setProfile] = useState<NoiseProfile | null>(null);
    const [learning, setLearning] = useState(false);
    const [alpha, setAlpha] = useState(2);
    const [floor, setFloor] = useState<Unit>(0.05);
    const [hum, setHum] = useState<50 | 60>(50);

    /* 正在响的那次试听，和排队中的那次。换了值要先把上一次掐掉。 */
    const voice = useRef<AudioBufferSourceNode | null>(null);
    const timer = useRef(0);
    /* ⋯ 弹出层的宿主，点到它外面就收起来。 */
    const moreHost = useRef<HTMLDivElement>(null);

    const opOf = useCallback((
        action: SpectralOp['action'], db?: Db
    ): SpectralOp | null => (
        region ? {id: nextId(), region, action, amountDb: db, feather} : null
    ), [region, feather]);

    const fire = (action: SpectralOp['action'], db?: Db): void => {
        const op = opOf(action, db);
        if (op) {
            onOp(op);
        }
    };

    /* ---- 试听 --------------------------------------------------------- */

    const stopVoice = (): void => {
        if (voice.current) {
            try {
                voice.current.stop();
            } catch {
                /* 已经自己停了，不是错。 */
            }
            voice.current = null;
        }
    };

    useEffect(() => () => {
        window.clearTimeout(timer.current);
        stopVoice();
    }, []);

    /*
     * 点到 ⋯ 浮层外面、或者按 Esc，就收起来。
     *
     * 捕获阶段监听：频谱画布自己吃 pointerdown 并且会 setPointerCapture，冒泡
     * 阶段挂在 window 上的这一份可能永远等不到。
     */
    useEffect(() => {
        if (!more) {
            return;
        }
        const away = (e: PointerEvent): void => {
            if (!(e.target instanceof Node) || !moreHost.current?.contains(e.target)) {
                setMore(false);
            }
        };
        const esc = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setMore(false);
            }
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc, true);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', esc, true);
        };
    }, [more]);

    /**
     * 衰减滑块的实时试听。
     *
     * 只重算选区开头那几百毫秒 —— 全曲重算一遍要几百毫秒，滑块就变成"拖完等一
     * 下再听"，那就不叫试听了。
     */
    const preview = useCallback((db: Db): void => {
        if (!channel || !region) {
            return;
        }
        const range = regionTimeRange(region, params.size);
        if (!range) {
            return;
        }
        const from = Math.max(0, Math.floor(range.from));
        const to = Math.min(channel.length, Math.ceil(Math.min(
            range.to, from + (params.sampleRate * PREVIEW_MAX)
        )));
        if (to - from < params.size) {
            return;
        }
        const slice = channel.slice(from, to);
        const op: SpectralOp = {
            id: 'preview',
            region: shiftRegion(region, -from / hopOf(params.size)),
            action: 'attenuate',
            amountDb: db,
            feather
        };
        applySpectral(slice, params, [op]).then(out => {
            const audio = ctx();
            const buffer = audio.createBuffer(1, out.length, params.sampleRate);
            // copyToChannel 只收 Float32Array<ArrayBuffer>，而从 Worker 回来的
            // 数组推导成 ArrayBufferLike（理论上可能是 SharedArrayBuffer）。
            // 我们这条路上不会有共享内存，断言掉。
            buffer.copyToChannel(out as Float32Array<ArrayBuffer>, 0);
            stopVoice();
            const node = audio.createBufferSource();
            node.buffer = buffer;
            node.connect(master());
            node.start();
            voice.current = node;
        }).catch(() => {
            /* 试听失败不该打断编辑，静静地算了。 */
        });
    }, [channel, region, params, feather]);

    const onAmount = (db: Db): void => {
        setAmount(db);
        // 拖动中每一帧都开一次 Worker 是自找卡顿，停手 180ms 再试听。
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => preview(db), 180);
    };

    /* ---- 降噪 --------------------------------------------------------- */

    const learn = (): void => {
        if (!channel || !region) {
            return;
        }
        const range = regionTimeRange(region, params.size);
        if (!range) {
            return;
        }
        setLearning(true);
        learnNoise(channel.slice(), params, Math.floor(range.from), Math.ceil(range.to))
            .then(got => setProfile(got))
            .catch(() => setProfile(null))
            .finally(() => setLearning(false));
    };

    const noRegion = region === null;

    /*
     * ⋯ 弹出层：降噪和去嗡嗡。
     *
     * 这两样都是"整段处理"，不是每一步都要用的编辑动作，所以不占浮条上的位置。
     * 拆成一个变量而不是直接写在 return 里：嵌到第五层之后每行只剩四十来列能写
     * 字，一句中文提示要断成三行。
     */
    const overflow = (
        <div className="s2-overflow s2-sp-more">
            <div className="s2-pop-title">{i18nT('降噪')}</div>
            <Row label={i18nT('噪声')}>
                <Btn
                    size="sm"
                    disabled={noRegion || learning || !channel}
                    onClick={learn}
                >{learning ? i18nT('学习中…') : i18nT('学习噪声')}</Btn>
                <span className="s2-sp-num">{profile ? i18nT('已学到') : i18nT('未学习')}</span>
            </Row>
            <Hint>{i18nT('先用「时间选择」选取一段只有噪声、没有人声的部分，通常是开头的静音段。')}</Hint>
            <Row label={i18nT('力度')} value={alpha.toFixed(1)}>
                <Slider value={alpha} min={1} max={3} step={0.1} reset={2} onChange={setAlpha} />
            </Row>
            <Row label={i18nT('保留度')} value={floor.toFixed(2)}>
                <Slider
                    value={floor}
                    min={0.01}
                    max={0.2}
                    step={0.01}
                    reset={0.05}
                    onChange={setFloor}
                />
            </Row>
            <Hint>
                {i18nT('保留少量底噪的效果优于完全消除，完全消除会产生类似水下的咕噜声。力度不宜过大，若声音发闷，请适当调低。')}
            </Hint>
            <div className="s2-sp-actions">
                <Btn
                    variant="primary"
                    size="sm"
                    disabled={!profile || busy}
                    onClick={() => {
                        if (profile) {
                            setMore(false);
                            onDenoise({profile, alpha, floor});
                        }
                    }}
                >{i18nT('降噪')}</Btn>
            </div>

            <div className="s2-pop-title">{i18nT('去嗡嗡')}</div>
            <Row label={i18nT('市电')}>
                <Select<50 | 60>
                    value={hum}
                    aria-label={i18nT('市电频率')}
                    options={[{value: 50, label: '50 Hz'}, {value: 60, label: '60 Hz'}]}
                    onChange={setHum}
                />
                <Btn
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                        setMore(false);
                        onHum(hum);
                    }}
                >{i18nT('去嗡嗡')}</Btn>
            </Row>
            <Hint>{i18nT('中国市电频率为 50 Hz，日本和美国为 60 Hz。选错不会造成负面影响，但不会产生效果。')}</Hint>
        </div>
    );

    /*
     * 这一页的工具。
     *
     * 六个工具是互斥选择、每次编辑都要用，留在面上；降噪和去嗡嗡那一摊参数
     * 一年用两次，收进 ⋯。给了 `toolsHost` 就整块搬到走带条上。
     */
    const tools = (
        <div
            className={toolsHost
                ? 's2-tools'
                : (more ? 's2-float is-tools is-open' : 's2-float is-tools')}
        >
            <Group>
                {TOOLS.map(t => (
                    <Btn
                        key={t.tool}
                        icon={t.icon}
                        size="sm"
                        on={tool === t.tool}
                        title={i18nT(t.label)}
                        onClick={() => onTool(t.tool)}
                    />
                ))}
            </Group>
            <Sep />
            <div className="s2-overflow-host" ref={moreHost}>
                <Btn
                    size="sm"
                    className="s2-more"
                    on={more}
                    title={i18nT('更多：降噪、去嗡嗡')}
                    onClick={() => setMore(v => !v)}
                >⋯</Btn>
                {more ? overflow : null}
            </div>
        </div>
    );

    return (
        <div className={className ? `s2 s2-sp-tools ${className}` : 's2 s2-sp-tools'}>
            {toolsHost ? createPortal(tools, toolsHost) : tools}

            {region
                ? (
                    <div className="s2-float s2-sp-float">
                        <div className="s2-sp-float-row">
                            <Btn size="sm" disabled={busy} onClick={() => fire('attenuate', amount)}>{i18nT('衰减')}</Btn>
                            <Slider
                                value={amount}
                                min={-60}
                                max={-1}
                                step={1}
                                reset={-18}
                                aria-label={i18nT('衰减量')}
                                onChange={onAmount}
                            />
                            <span className="s2-sp-num">{Math.round(amount)} dB</span>
                            <Sep />
                            <Btn size="sm" disabled={busy} title={i18nT('完全衰减')} onClick={() => fire('silence')}>{i18nT('静音')}</Btn>
                            <Btn
                                size="sm"
                                variant="primary"
                                disabled={busy}
                                title={i18nT('用相邻区域的内容填补选区')}
                                onClick={() => fire('repair')}
                            >{i18nT('修复')}</Btn>
                            <Btn
                                size="sm"
                                disabled={busy}
                                title={i18nT('提升 +{BOOST_DB} dB', {BOOST_DB})}
                                onClick={() => fire('gain', BOOST_DB)}
                            >{i18nT('提升')}</Btn>
                        </div>
                        <div className="s2-sp-float-row">
                            <Btn
                                size="sm"
                                disabled={busy}
                                title={i18nT('分离为新声音，并从当前声音中减去')}
                                onClick={() => {
                                    const op = opOf('extract');
                                    if (op) {
                                        onExtract(op);
                                    }
                                }}
                            >{i18nT('提取为新声音')}</Btn>
                            <Btn
                                size="sm"
                                disabled={busy || !onCopy}
                                title={i18nT('复制选中的内容，原声音保持不变')}
                                onClick={() => {
                                    const op = opOf('extract');
                                    if (op && onCopy) {
                                        onCopy(op);
                                    }
                                }}
                            >{i18nT('复制')}</Btn>
                            <Sep />
                            <span className="s2-sp-label">{i18nT('羽化')}</span>
                            <Slider
                                value={feather}
                                min={0}
                                max={16}
                                step={1}
                                reset={3}
                                aria-label={i18nT('羽化宽度')}
                                onChange={onFeather}
                            />
                            <span className="s2-sp-num">{Math.round(feather)}</span>
                        </div>
                        <Hint>
                            {i18nT('羽化指选区边缘的过渡宽度。建议设为 3 左右以使边缘自然过渡；设为 0 会产生金属质感的“叮”声。')}
                        </Hint>
                    </div>
                )
                : (
                    /* 没选中东西时这块地方也不空着 —— 告诉人下一步该做什么。 */
                    <div className="s2-badge s2-sp-tip">
                        {i18nT('使用左上角的工具在频谱上选取区域，此处将显示可用的操作')}
                    </div>
                )}
        </div>
    );
};

export default SpectralTools;
