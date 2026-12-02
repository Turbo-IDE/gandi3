import React, {useRef, useState} from 'react';
import Scrub from './Scrub';
import {Editor, PaintSizes} from './useEditor';
import {BRUSHES, brushSpec} from './brushes';
import {SHAPE_TOOLS, TOOLS, toolTitle} from './Tools';
import {StopsBar, asKind, kindIcon, reverseStops} from './GradientEditor';
import {ColourStop, Fill, Stroke, findNode, isGradient, solid} from '../model/doc';
import {editFills, editStrokes} from '../model/commands';
import {NumberField} from './bits';
import {ColourPicker} from '@/ui/ColourPicker';
import {t, tm} from '@/i18n';

/**
 * 矢量画笔 / 橡皮的小工具条，挂在主工具条底下（跟节点工具那条一个位置、一个样子）。
 *
 * 画笔先选笔型（见 brushes.ts），再调粗细；每种笔型各记各的粗细。颜色就是工具条上那块
 * 当前颜色，橡皮擦的范围由选中定。粗细是文档单位，跟 Scratch 旧编辑器一样 —— 放大了画，
 * 笔不跟着变细。`[` `]` 也能调。
 */
const PaintBar: React.FC<{editor: Editor}> = ({editor}) => {
    const erase = editor.tool === 'eraser';
    const kind = editor.brushKind;
    const sizeKey: keyof PaintSizes = erase ? 'eraser' : kind;
    return (
        <div className="p2-nodebar p2-paintbar">
            {erase ? null : (
                <>
                    <div className="p2-brush-kinds" role="radiogroup" aria-label={t('笔型')}>
                        {BRUSHES.map(b => (
                            <button
                                key={b.kind}
                                type="button"
                                role="radio"
                                aria-checked={b.kind === kind}
                                className={`p2-icon-button p2-brush-kind${b.kind === kind ? ' is-on' : ''}`}
                                title={t(b.name)}
                                // 别把焦点抢过去，不然接着按 [ ] 或 Ctrl Z 之前得先点回画布。
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => editor.setBrushKind(b.kind)}
                            >{b.icon}</button>
                        ))}
                    </div>
                    <span className="p2-sep" />
                </>
            )}
            <Scrub
                label={t('大小')}
                value={editor.paintSizes[sizeKey]}
                min={1}
                max={400}
                log
                onChange={n => editor.setPaintSize(sizeKey, n)}
            />
            {erase ? null : (
                <Scrub
                    label={t('平滑')}
                    value={editor.brushSmooth}
                    min={0}
                    max={100}
                    suffix="%"
                    scale={0.5}
                    title={t('路径平滑与节点精简强度（0% 为最精细）')}
                    onChange={editor.setBrushSmooth}
                />
            )}
            {erase ? (
                <span className="p2-nodebar-hint">{t('有选区时仅擦除选中部分')}</span>
            ) : brushSpec(kind).shape === 'blob' ? (
                <span className="p2-nodebar-hint">{t('接触的同色色块将合并')}</span>
            ) : null}
        </div>
    );
};

/**
 * 一块颜色：点开是共享拾色器。没有颜色（没填充、没描边）时画斜纹。
 *
 * 跟当前颜色（Tools 的 CurrentColour）不同，这里的色块是「这个图形的填充 / 描边」，所以带一个
 * 字说清是哪个；颜色本身就是条上唯一的颜色，不用强调色。
 */
const StyleChip: React.FC<{
    label: string;
    colour: string | null;
    onChange: (colour: string) => void;
}> = ({label, colour, onChange}) => {
    const [at, setAt] = useState<DOMRect | null>(null);
    const chip = useRef<HTMLButtonElement | null>(null);
    /* 拾色器开着时再点色块是收起，见 Tools 的 CurrentColour。 */
    const closedAt = useRef(0);
    return (
        <>
            <span className="p2-style-label">{label}</span>
            <button
                type="button"
                ref={chip}
                className="p2-colour-chip"
                title={label}
                aria-label={label}
                onClick={() => {
                    if (performance.now() - closedAt.current < 400) {
                        return;
                    }
                    setAt(at ? null : chip.current?.getBoundingClientRect() ?? null);
                }}
            >
                <span
                    className="p2-colour-chip-fill"
                    style={{background: colour ?? 'repeating-linear-gradient(135deg, #8a8f99 0 3px, #d5d8de 3px 6px)'}}
                />
            </button>
            {at ? (
                <ColourPicker
                    value={colour ?? '#000000'}
                    onChange={onChange}
                    anchor={at}
                    onClose={() => {
                        closedAt.current = performance.now();
                        setAt(null);
                    }}
                />
            ) : null}
        </>
    );
};

/**
 * 图形和钢笔的填充、描边颜色和描边粗细，放在选项条里，画之前就能设。
 *
 * 读写的是同一份：选中了图形，显示和修改的就是选中的第一个图形（跟右栏一样，多选时改全部）；
 * 没选中，改的是接下来要画的样式（`editor.style`）。选中时也顺手更新 `style`，下一个图形沿用刚设的。
 */
const StyleControls: React.FC<{editor: Editor; fillable?: boolean}> = ({editor, fillable = true}) => {
    const {doc, selection, style} = editor;
    const nodes = selection.map(id => findNode(doc, id)).filter(node => node?.kind === 'path' || node?.kind === 'text');
    const first = nodes[0];
    const picked = first && (first.kind === 'path' || first.kind === 'text') ? first : null;
    const fill: Fill | undefined = (picked ? picked.fills : style.fills)[0];
    const stroke: Stroke | undefined = (picked ? picked.strokes : style.strokes)[0];
    const hexOf = (paint: Fill | undefined): string | null => (paint && paint.kind === 'solid' ? paint.colour : null);

    const setFill = (colour: string): void => {
        const make = (fills: Fill[]): Fill[] => (fills.length
            ? fills.map((f, i) => (i === 0 ? solid(colour, f.opacity) : f))
            : [solid(colour)]);
        editor.setStyle(was => ({...was, fills: make(was.fills)}));
        if (nodes.length) {
            editor.setDoc(editFills(doc, selection, make));
        }
    };
    const setStroke = (edit: (was: Stroke | undefined) => Stroke[]): void => {
        const make = (strokes: Stroke[]): Stroke[] => {
            const next = edit(strokes[0]);
            return next.length ? [next[0], ...strokes.slice(1)] : [];
        };
        editor.setStyle(was => ({...was, strokes: make(was.strokes)}));
        if (nodes.length) {
            editor.setDoc(editStrokes(doc, selection, make));
        }
    };
    const fresh = (colour: string, width: number): Stroke =>
        ({fill: solid(colour), width, join: 'round', cap: 'round'});

    return (
        <>
            {fillable ? (
                <>
                    <StyleChip label={t('填充')} colour={hexOf(fill)} onChange={setFill} />
                    <span className="p2-sep" />
                </>
            ) : null}
            <StyleChip
                label={t('描边')}
                colour={hexOf(stroke?.fill)}
                onChange={colour => setStroke(was => [was ? {...was, fill: solid(colour, was.fill.opacity)} : fresh(colour, 2)])}
            />
            <div className="p2-style-width">
                <NumberField
                    label={t('粗细')}
                    value={stroke?.width ?? 0}
                    min={0}
                    max={400}
                    scale={0.2}
                    onChange={n => setStroke(was => (n > 0
                        ? [was ? {...was, width: n} : fresh(hexOf(fill) ?? '#000000', n)]
                        : []))}
                />
            </div>
        </>
    );
};

/** 钢笔的选项条：只有这三样。 */
export const PenBar: React.FC<{editor: Editor}> = ({editor}) => (
    <div className="p2-nodebar p2-paintbar">
        <StyleControls editor={editor} />
    </div>
);

/**
 * 图形工具的小工具条：几种形状直接排开，点一下就换，后面跟这种形状自己的参数。
 *
 * 跟画笔那排笔型是同一个样子、同一个位置 —— 以前换形状要去点工具条图标上的小三角，
 * 很多人不知道那里还收着别的形状。
 */
export const ShapeBar: React.FC<{editor: Editor}> = ({editor}) => {
    const counted = editor.tool === 'polygon' || editor.tool === 'star';
    return (
        <div className="p2-nodebar p2-paintbar">
            <div className="p2-brush-kinds" role="radiogroup" aria-label={t('形状')}>
                {SHAPE_TOOLS.map(id => (
                    <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={id === editor.tool}
                        className={`p2-icon-button p2-brush-kind${id === editor.tool ? ' is-on' : ''}`}
                        title={toolTitle(id)}
                        // 跟笔型一样不抢焦点：换完形状接着按键位、Ctrl Z 都还在画布上。
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => editor.setTool(id)}
                    >{TOOLS.find(each => each.id === id)?.icon}</button>
                ))}
            </div>
            {counted ? (
                <>
                    <span className="p2-sep" />
                    <Scrub
                        label={editor.tool === 'star' ? t('角数') : t('边数')}
                        value={editor.sides}
                        min={3}
                        max={60}
                        scale={0.1}
                        onChange={n => editor.setSides(Math.round(n))}
                    />
                </>
            ) : null}
            <span className="p2-sep" />
            <StyleControls editor={editor} fillable={editor.tool !== 'line'} />
        </div>
    );
};

/** 油漆桶能倒的颜料：纯色和两种渐变 —— 描边也只接得住这三种（见 Design 的 STROKE_KINDS）。 */
const BUCKET_KINDS: {kind: 'solid' | 'linear' | 'radial'; title: string}[] = [
    {kind: 'solid', title: tm('纯色')},
    {kind: 'linear', title: tm('线性渐变')},
    {kind: 'radial', title: tm('径向渐变')}
];

/**
 * 油漆桶的小工具条：倒纯色还是倒渐变。
 *
 * 纯色就是工具条上那块当前颜色，跟以前一样；选了渐变，后面跟一条色标（跟属性栏里那条是
 * 同一个，双击加、往下拖开丢掉）和选中那个色标的颜色。这条渐变只归油漆桶，当前颜色不跟着变
 * —— 不然画笔、钢笔、新图形拿到的也是渐变。方向倒完之后在画布上拉。
 */
export const BucketBar: React.FC<{editor: Editor}> = ({editor}) => {
    const paint = editor.bucketPaint;
    const kind = paint?.kind ?? 'solid';
    const [selected, setSelected] = useState(0);
    const [picking, setPicking] = useState<DOMRect | null>(null);
    const chip = useRef<HTMLButtonElement | null>(null);
    /* 拾色器开着时再点色块是收起，见 Tools 的 CurrentColour。 */
    const closedAt = useRef(0);

    const stops = paint?.stops ?? [];
    const here = Math.max(0, Math.min(selected, stops.length - 1));
    const setStops = (next: ColourStop[]): void => {
        if (paint) {
            editor.setBucketPaint({...paint, stops: next});
        }
    };

    return (
        <div className="p2-nodebar p2-paintbar">
            <div className="p2-brush-kinds" role="radiogroup" aria-label={t('填充类型')}>
                {BUCKET_KINDS.map(item => (
                    <button
                        key={item.kind}
                        type="button"
                        role="radio"
                        aria-checked={item.kind === kind}
                        className={`p2-icon-button p2-brush-kind${item.kind === kind ? ' is-on' : ''}`}
                        title={t(item.title)}
                        // 跟笔型一样不抢焦点。
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => {
                            if (item.kind === kind) {
                                return;
                            }
                            if (item.kind === 'solid') {
                                editor.setBucketPaint(null);
                                return;
                            }
                            // 头一回选渐变：从当前颜色出发，到白。线性、径向之间换，色标带过去。
                            const from: Fill = paint ?? editor.style.fills[0] ?? solid('#000000');
                            const next = asKind({...from, on: undefined}, item.kind);
                            if (isGradient(next)) {
                                editor.setBucketPaint(next);
                            }
                        }}
                    >{kindIcon(item.kind)}</button>
                ))}
            </div>
            {paint ? (
                <>
                    <span className="p2-sep" />
                    <div className="p2-bucket-stops">
                        <StopsBar
                            stops={stops}
                            selected={here}
                            onSelect={setSelected}
                            onLive={setStops}
                            onEnd={setStops}
                            onChange={setStops}
                        />
                    </div>
                    <button
                        type="button"
                        ref={chip}
                        className="p2-colour-chip"
                        title={t('颜色')}
                        aria-label={t('颜色')}
                        onClick={() => {
                            if (performance.now() - closedAt.current < 400) {
                                return;
                            }
                            setPicking(picking ? null : chip.current?.getBoundingClientRect() ?? null);
                        }}
                    >
                        <span className="p2-colour-chip-fill" style={{background: stops[here]?.colour}} />
                    </button>
                    <button
                        type="button"
                        className="p2-icon-button p2-brush-kind"
                        title={t('反转')}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => setStops(reverseStops(stops))}
                    >
                        <svg width="18" height="18" viewBox="0 0 12 12" aria-hidden="true">
                            <path
                                d="M2 4h6.2M6.4 2 8.6 4 6.4 6M10 8H3.8M5.6 6 3.4 8l2.2 2"
                                fill="none" stroke="currentColor" strokeWidth="1.2"
                                strokeLinecap="round" strokeLinejoin="round"
                            />
                        </svg>
                    </button>
                    {picking ? (
                        <ColourPicker
                            value={stops[here]?.colour ?? '#ffffff'}
                            onChange={colour => setStops(stops.map((s, i) => (i === here ? {...s, colour} : s)))}
                            anchor={picking}
                            onClose={() => {
                                closedAt.current = performance.now();
                                setPicking(null);
                            }}
                        />
                    ) : null}
                </>
            ) : null}
        </div>
    );
};

export default PaintBar;
