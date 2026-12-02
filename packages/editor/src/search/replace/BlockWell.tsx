import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {catalog} from '@/quickadd/catalog';
import {chainXml} from '@/quickadd/build';
import {parseSentence} from '@/quickadd/parse';
import {SuggestBlock, type BlockSuggestion} from './BlockReplace';
import {drawWell, type SlotRect, type WellDrawing} from './wellDraw';
import {pickBlockFromWorkspace, registerBlockDropZone} from './wellSources';
import {
    allAny,
    captureGroups,
    defaultMode,
    groupMark,
    listXmlSlots,
    nextGroup,
    stateOfSlot,
    trimToSingle,
    wellOf,
    withSlot,
    type BlockWellValue,
    type SlotKind,
    type SlotState
} from './wellValue';
import './blockWell.css';
import {t, tm} from '@/i18n';

/**
 * 查找替换面板里的一格输入位。
 *
 * 一格里既能打字也能放一块真积木，两者互斥：打了字就是在找一个值，放进积木就是在找一块
 * 积木。**模式由内容决定**，不再让用户先选，所以文本框和积木归同一个控件管。
 *
 * 往里放积木有三条路：
 *
 * | 路 | 怎么走 | 落点 |
 * |---|---|---|
 * | 吸一块 | 点右边的吸管，再点工作区里的积木 | `wellSources.pickBlockFromWorkspace` |
 * | 拖进来 | 从积木栏或工作区直接拖到这一格 | `wellSources.registerBlockDropZone` |
 * | 打字造句 | `typing === 'block'` 时打一句「移动 10 步」回车 | `quickadd` 的 parse + build |
 *
 * 拖放不画按钮：面板上每多一颗按钮就多一次选择，而指针拖着积木进入这一格时边框自己会亮。
 *
 * 画的是真积木，用 `blocks/blockThumbs` 那套离屏工作区加 `<use>` 引用。槽（`(10)` 那种
 * 圆槽）能点，点一下换一种状态，怎么换见 `cycle`。
 *
 * 默认是「就这个值」：吸进来的是 `移动 10 步`，默认就只找 `移动 10 步`。要一次放开，底下
 * 那行「全设为任意」一下就够，它只在槽有两个以上时才出现。
 */

/** 这一格是哪一侧的，决定槽能轮换成什么。 */
export type WellSide =
    /** 「找什么」：就这个值 → 任意 → 任意①。 */
    | 'find'
    /** 「换成」：填死的值 → 引用①②… → 留空。 */
    | 'replace'
    /** 不给槽状态这一档，只是个放积木的地方。 */
    | 'plain';

/** 打字算什么。 */
export type WellTyping =
    /** 一串字，也就是要找的值。 */
    | 'value'
    /** 一句话，走造句解析成积木。 */
    | 'block'
    /** 这一格不收字，只收积木。 */
    | 'off';

export interface BlockWellProps {
    /** 这一格里放着的积木；`null` 是没放。受控。 */
    value: BlockWellValue | null;
    /** 积木变了，含清空。 */
    onChange: (next: BlockWellValue | null) => void;
    /** 默认 `'plain'`。 */
    side?: WellSide;
    /** `side === 'replace'` 时能引用的编号，从「找什么」那一格上 `captureGroups()` 取。 */
    refGroups?: number[];
    /** 压在上面的一行小字。面板里不用，标题由面板排在左边。 */
    label?: string;
    /** 空着时写的那句话。 */
    placeholder?: string;
    /**
     * 只收一块积木：填进来的东西先摘掉下半截、肚子和注释。
     *
     * 积木替换是一块换一块，下半截和肚子不参与匹配，替换时从旧的那块原样接回去。
     */
    single?: boolean;
    /** 打字算什么，默认 `'value'`。 */
    typing?: WellTyping;
    /** 打进去的字。不传就由控件自己记。 */
    text?: string;
    /** 字变了。 */
    onText?: (next: string) => void;
    /**
     * 打的这个词像哪几块积木的名字。由面板算好传进来（`BlockReplace.suggestBlocks`），
     * 这一格里还空着时画在底下，点一下就把那块积木放进来。
     */
    suggestions?: BlockSuggestion[];
    /**
     * 格子里已经有积木了，还要不要继续画建议条。
     *
     * 那块积木是按名字自动认下来的时候要画：认得对不对得让人一眼看见，
     * 换一块也就一下的事，不用先把它删掉。
     */
    keepTips?: boolean;
    /** 挂上来就把光标放进文本框。 */
    autoFocus?: boolean;
    /** 补在底下那行轻提示里的东西。 */
    aux?: React.ReactNode;
}

/** 积木画多大：比工作区里小一号。 */
const SCALE = 0.82;
/** 右边那两颗图标按钮占掉的宽度。 */
const ICONS_PX = 64;
/** 建议条前面那句话：认下来之后是陈述句，认之前是问句。 */
const TIPS_LABEL = {
    find: {off: tm('是否要查找此积木：'), on: tm('按此积木查找：')},
    replace: {off: tm('是否要替换为此积木：'), on: tm('替换为此积木：')}
};

const FALLBACK_WIDTH = 320;
const MAX_HEIGHT = 76;

/**
 * 点一下，这个槽变成什么。
 *
 * 「找什么」那侧三档循环；「换成」那侧是填死的值 → 引用每一个编号 → 留空，左边一个编号
 * 都没记时只剩两档。
 *
 * 输入槽（这一格插着一块真积木）第一档不是「就这个值」而是「任意积木」：吸
 * `移动 (x坐标) 步` 进来，多半是想找「移动 (随便什么报告块) 步」，而不是死盯着 `x坐标`
 * 那一块。要死盯的话再点一下就有。
 */
const cycle = (
    side: WellSide, kind: SlotKind, state: SlotState, value: BlockWellValue, refGroups: number[]
): SlotState => {
    if (side === 'find') {
        if (kind === 'input') {
            if (state.mode === 'anyBlock') {
                return {mode: 'capture', group: nextGroup(value)};
            }
            return state.mode === 'capture' ? {mode: 'exact'} : {mode: 'anyBlock'};
        }
        if (state.mode === 'exact') {
            return {mode: 'any'};
        }
        if (state.mode === 'any') {
            return {mode: 'capture', group: nextGroup(value)};
        }
        return {mode: 'exact'};
    }
    // 'replace'
    if (state.mode === 'exact') {
        return refGroups.length ? {mode: 'ref', group: refGroups[0]} : {mode: 'blank'};
    }
    if (state.mode === 'ref') {
        const at = refGroups.indexOf(state.group ?? 0);
        const nextRef = refGroups[at + 1];
        return nextRef ? {mode: 'ref', group: nextRef} : {mode: 'blank'};
    }
    return {mode: 'exact'};
};

/** 一个槽现在的状态，写在点击区的 title 上。 */
const describe = (state: SlotState, kind: SlotKind, side: WellSide): string => {
    switch (state.mode) {
        case 'any':
            return t('任意：此槽匹配任意内容');
        case 'anyBlock':
            return t('任意积木：此槽须含有积木，种类不限。点击可改为记住它');
        case 'capture':
            return kind === 'input' ?
                t('任意积木{p}：匹配槽中的任意积木，并保存整块积木供「换成」引用', {p: groupMark(state.group ?? 1)}) :
                t('任意{p}：匹配任意内容，并保存供「换成」引用', {p: groupMark(state.group ?? 1)});
        case 'ref':
            return t('引用 {p} 保存的内容', {p: groupMark(state.group ?? 1)});
        case 'blank':
            return t('留空：此槽使用积木的默认值');
        default:
            if (side === 'replace') {
                return kind === 'input' ?
                    t('指定积木：生成的积木将插入此积木。点击可改为引用或留空') :
                    t('固定值：生成的积木使用此值。点击可改为引用或留空');
            }
            return kind === 'input' ?
                t('指定积木：槽中须为完全相同的积木') :
                t('指定值：须完全一致。点击可改为任意');
    }
};

/**
 * 输入槽上盖的那颗小牌子写什么。
 *
 * 字段槽的状态是把字段上的字换掉画出来的（见 `wellDraw`），输入槽不能这么干：一格里是一
 * 整块积木，换成一段文字既要猜它是圆的还是六边形的，换错了积木库接不上去。所以子树原样
 * 画，状态另盖一张牌子。
 */
const inputBadge = (state: SlotState): string | null => {
    switch (state.mode) {
        case 'anyBlock':
            return t('任意积木');
        case 'capture':
            return t('任意积木{p}', {p: groupMark(state.group ?? 1)});
        case 'ref':
            return groupMark(state.group ?? 1);
        case 'blank':
            return t('留空');
        default:
            return null;
    }
};

/** 打字那条路：一句话 → 一段积木 XML。认不出来给 null。 */
export const xmlFromSentence = (text: string): string | null => {
    if (!text.trim()) {
        return null;
    }
    try {
        const nodes = parseSentence(text, catalog());
        if (!nodes.length) {
            return null;
        }
        return new XMLSerializer().serializeToString(chainXml(nodes));
    } catch {
        return null;
    }
};

/** 吸管。 */
const PickIcon: React.FC = () => (
    <svg
        viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
        <path d="M17.3 2.9a2.6 2.6 0 0 1 3.8 3.8l-1.3 1.3-3.8-3.8 1.3-1.3z" />
        <path d="M14.7 6.1 18 9.4" />
        <path d="M15.6 7 6.1 16.5 5.2 19.8l3.3-.9L18 9.4" />
    </svg>
);

const BlockWell: React.FC<BlockWellProps> = ({
    value, onChange, side = 'plain', refGroups = [], label,
    placeholder = t('输入文字，或从工作区拾取积木'), single = false,
    typing = 'value', text: outerText, onText, suggestions = [], keepTips = false,
    autoFocus = false, aux
}) => {
    const box = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const [ownText, setOwnText] = useState('');
    const [over, setOver] = useState(false);
    const [picking, setPicking] = useState(false);
    const [drawn, setDrawn] = useState<WellDrawing | null>(null);
    const [width, setWidth] = useState(FALLBACK_WIDTH);

    const text = outerText ?? ownText;
    const setText = onText ?? setOwnText;

    /** 三条路都从这儿进来，`single` 的摘法只写一遍。 */
    const take = useCallback((xml: string): void => {
        setText('');
        onChange(wellOf(single ? trimToSingle(xml) : xml));
    }, [onChange, setText, single]);

    /* 落点登记：拖着积木松手在这一格上就收下。 */
    useEffect(() => {
        const el = box.current;
        if (!el) {
            return undefined;
        }
        return registerBlockDropZone(el, take, setOver);
    }, [take]);

    /* 这一格有多宽，积木要缩到装得下。 */
    useEffect(() => {
        const el = box.current;
        if (!el || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const measure = (): void => setWidth(Math.max(80, el.clientWidth - ICONS_PX));
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        measure();
        return () => ro.disconnect();
    }, []);

    useEffect(() => {
        if (autoFocus) {
            input.current?.focus();
            input.current?.select();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /*
     * 画。
     *
     * 推到下一帧：画一次要在离屏工作区里真的造一块积木、跑一遍排版、再量每个槽的位置，
     * 摊在渲染途中会让点一下槽卡一帧。换内容或卸载时必须 dispose，不然那块积木会一直留在
     * 共享的离屏工作区里。
     */
    const signature = value ? `${value.xml}|${JSON.stringify(value.slots)}` : '';
    useEffect(() => {
        if (!value) {
            setDrawn(null);
            return undefined;
        }
        let made: WellDrawing | null = null;
        const frame = window.requestAnimationFrame(() => {
            made = drawWell(value);
            setDrawn(made);
        });
        return () => {
            window.cancelAnimationFrame(frame);
            made?.dispose();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature]);

    const pick = useCallback(async () => {
        setPicking(true);
        const xml = await pickBlockFromWorkspace();
        setPicking(false);
        if (xml) {
            take(xml);
        }
    }, [take]);

    const clear = useCallback(() => {
        setText('');
        onChange(null);
        window.requestAnimationFrame(() => input.current?.focus());
    }, [onChange, setText]);

    const clickSlot = (rect: SlotRect): void => {
        if (!value || side === 'plain') {
            return;
        }
        const was = stateOfSlot(value, rect, side);
        const now = cycle(side, rect.kind, was, value, refGroups);
        onChange(withSlot(value, rect.key, now, defaultMode(rect.kind, side)));
    };

    /* 打字造句那一档：一边敲一边看拼出来的是什么。 */
    const sentence = useMemo(
        () => (typing === 'block' && !value ? xmlFromSentence(text) : null),
        [typing, value, text]
    );
    const sentenceValue = useMemo(
        () => (sentence ? wellOf(single ? trimToSingle(sentence) : sentence) : null),
        [sentence, single]
    );

    const scale = drawn ?
        Math.min(SCALE, width / drawn.width, MAX_HEIGHT / drawn.height) : SCALE;
    const captures = side === 'find' ? captureGroups(value) : [];
    /* 「全设为任意」只在放得开的槽有两个以上时出现，一个槽的话点它不如直接点那个槽。 */
    const manySlots = side === 'find' && value ? listXmlSlots(value.xml).length >= 2 : false;
    /* 已经放着一块积木了就不再劝人换一块。 */
    const tips = value && !keepTips ? [] : suggestions;
    /*
     * 建议里哪一条就是格子里现在这块。两边都过一遍 `wellOf` 再比 —— 它会摘掉 id 和
     * 命名空间，不然同一块积木从两条路进来字符串对不上。
     */
    const tipXml = useMemo(
        () => tips.map(one => wellOf(single ? trimToSingle(one.xml) : one.xml)?.xml ?? ''),
        [tips, single]
    );
    /*
     * 「认不出这是哪块积木」只在连建议都给不出来时才说：给得出来的时候，底下那排积木
     * 本身就是答案，再红一句纯属添堵。
     */
    const badSentence = typing === 'block' && !value && Boolean(text.trim()) &&
        !sentence && !tips.length;

    /*
     * 自动认下来的那块得看得见。建议条里高亮的那条就是它时不再重画一遍；造句拼出来的
     * 那种建议条里没有，画在底下。
     */
    const autoArt = keepTips && value && !tipXml.some(one => one === value.xml) ? value : null;
    const hint = badSentence ? t('无法识别该积木，请换一种写法，例如「移动 10 步」') :
        (sentenceValue ? t('按 Enter 放入') : '');
    const showAux = Boolean(aux) || captures.length > 0 || manySlots || Boolean(hint) ||
        Boolean(autoArt);

    return (
        <div className="bw">
            {label ? <div className="bw-label">{label}</div> : null}
            <div
                ref={box}
                className={`bw-box${over ? ' is-over' : ''}${badSentence ? ' is-bad' : ''}`}
                onMouseDown={e => {
                    // 点空白处等于点进文本框，整格都是输入位。
                    if (!value && e.target === box.current) {
                        input.current?.focus();
                    }
                }}
            >
                {/* 积木拿掉的那一帧 drawn 还是旧的（它在 effect 里才清）：不看 value 的话，输入框会被
                    卸掉一帧再重建，打字中的焦点和输入法组字就此中断。 */}
                {value && drawn && !keepTips ? (
                    <div
                        className="bw-art"
                        style={{width: drawn.width * scale, height: drawn.height * scale}}
                    >
                        <svg
                            viewBox={`${drawn.x} ${drawn.y} ${drawn.width} ${drawn.height}`}
                            width={drawn.width * scale}
                            height={drawn.height * scale}
                        >
                            <use href={`#${drawn.id}`} />
                        </svg>
                        {side !== 'plain' && drawn.slots.map(rect => {
                            const state = stateOfSlot(value, rect, side);
                            const badge = rect.kind === 'input' ? inputBadge(state) : null;
                            const wild = state.mode === 'exact' ? '' : ' is-wild';
                            return (
                                <div
                                    key={rect.key}
                                    className={`bw-slot${wild}${badge ? ' has-badge' : ''}`}
                                    title={describe(state, rect.kind, side)}
                                    style={{
                                        left: (rect.x - drawn.x) * scale,
                                        top: (rect.y - drawn.y) * scale,
                                        width: rect.width * scale,
                                        height: rect.height * scale
                                    }}
                                    onClick={e => {
                                        e.stopPropagation();
                                        clickSlot(rect);
                                    }}
                                >{badge}</div>
                            );
                        })}
                    </div>
                ) : value && !keepTips ? (
                    <span className="bw-dead">{t('无法显示，所用扩展可能未安装')}</span>
                ) : (
                    <input
                        ref={input}
                        className="bw-input"
                        value={text}
                        spellCheck={false}
                        placeholder={placeholder}
                        disabled={typing === 'off'}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => {
                            // 这句话拼得出积木，回车就是把它放进来；拼不出就交给面板，
                            // 那边的回车等于「替换」。
                            if (e.key === 'Enter' && sentence) {
                                e.preventDefault();
                                e.stopPropagation();
                                take(sentence);
                            }
                        }}
                    />
                )}
                <button
                    type="button"
                    className={`bw-icon${picking ? ' is-on' : ''}`}
                    title={t('拾取积木：点击此处，再点击工作区中的积木')}
                    onClick={pick}
                ><PickIcon /></button>
                <button
                    type="button"
                    className="bw-icon bw-x"
                    title={t('清空')}
                    hidden={!value && !text}
                    onClick={clear}
                >{'×'}</button>
            </div>
            {showAux ? (
                <div className="bw-aux">
                    {sentenceValue ? <SentenceArt value={sentenceValue} /> : null}
                    {autoArt ? (
                        <>
                            <span>{side === 'replace' ? t('换成：') : t('按此积木查找：')}</span>
                            <SentenceArt value={autoArt} big />
                        </>
                    ) : null}
                    {hint ? <span className={badSentence ? 'bw-bad' : ''}>{hint}</span> : null}
                    {captures.length ?
                        <span>{t('已记录 {p}，可在「换成」中引用', {p: captures.map(groupMark).join(' ')})}</span> :
                        null}
                    {aux}
                    {manySlots ? (
                        <button
                            type="button"
                            className="bw-flat"
                            title={t('将每个槽设为「任意」')}
                            onClick={() => value && onChange(allAny(value))}
                        >{t('全设为任意')}</button>
                    ) : null}
                </div>
            ) : null}
            {tips.length ? (
                <div className="bw-tips">
                    <span className="bw-tips-t">{t(TIPS_LABEL[side === 'replace' ? 'replace' : 'find'][keepTips ? 'on' : 'off'])}</span>
                    {tips.map((item, i) => (
                        <SuggestBlock
                            key={item.key}
                            item={item}
                            active={Boolean(value) && tipXml[i] === value?.xml}
                            onPick={take}
                        />
                    ))}
                </div>
            ) : null}
            {picking ? createPortal(
                <div className="bw-picking-tip">{t('点击工作区中的积木，按 Esc 取消')}</div>,
                document.body
            ) : null}
        </div>
    );
};

/** 打字造句时的小预览：只画，不能点。 */
const SentenceArt: React.FC<{value: BlockWellValue; big?: boolean}> = ({value, big = false}) => {
    const [drawn, setDrawn] = useState<WellDrawing | null>(null);
    useEffect(() => {
        let made: WellDrawing | null = null;
        const frame = window.requestAnimationFrame(() => {
            made = drawWell(value);
            setDrawn(made);
        });
        return () => {
            window.cancelAnimationFrame(frame);
            made?.dispose();
        };
    }, [value]);
    if (!drawn) {
        return null;
    }
    // 造句那条是打字时瞟一眼的预览，收得小；自动认下来的那块是结论，按格子里的大小画。
    const scale = big ?
        Math.min(SCALE, 240 / drawn.width, MAX_HEIGHT / drawn.height) :
        Math.min(0.7, 240 / drawn.width, 26 / drawn.height);
    return (
        <svg
            className="bw-mini"
            viewBox={`${drawn.x} ${drawn.y} ${drawn.width} ${drawn.height}`}
            width={drawn.width * scale}
            height={drawn.height * scale}
        >
            <use href={`#${drawn.id}`} />
        </svg>
    );
};

export default BlockWell;
export type {BlockWellValue, SlotState} from './wellValue';
export {captureGroups, listXmlSlots, slotKey, slotStateOf} from './wellValue';
