import React from 'react';
import {LuSlidersHorizontal} from 'react-icons/lu';
import {Segmented} from './bits';
import {Editor} from './useEditor';
import {addSwatch, onSwatchesChanged, removeSwatch, swatches} from './swatches';
import {CanvasView} from './Tools';
import {ColourPair, Toggle} from './BitmapControls';
import {Scrub} from './Scrub';
import {byId} from './BitmapRail';
import {bitmapCombo, toolKey} from './bitmapKeys';
import {readable} from '@/ui/keymap';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';

/**
 * 像素模式的顶栏。
 *
 * 只有一行，从左到右：当前工具的名字、这个工具的选项、（留白）、前景 / 背景一对
 * 颜色和色板、画布那三颗开关、「完成编辑」。
 *
 * 工具本身在画布左边的竖栏里（BitmapRail）。以前工具、颜色、色板、画布开关、
 * 「完成」挤在第一行，选项被迫另起一行，条子一窄两行都往下掉。工具搬走之后一行
 * 就够了，选项也终于能跟一个名字挨着 —— 那个名字不是装饰：工具不在这条上了，
 * 光看「大小 / 硬度 / 压感」并不知道是谁的选项。
 *
 * 装不下的时候按档往「更多」里收（见 useTier），从不换行：换行会把最要紧的
 * 「完成」挤成半截。
 */

/** 命令的键位对外还从这里拿（CostumeEditor 的快捷键分发在用）。 */
export {bitmapCombo, transformKey} from './bitmapKeys';

/**
 * 这条工具条现在能用多宽，折成 0~3 档。
 *
 * 量的是工具条自己而不是窗口：造型编辑器是块可停靠、可浮动的面板，窗口多宽跟
 * 这条能用多宽没有固定关系，媒体查询在这里是猜。工具条铺满顶栏，宽度只由外面
 * 决定，所以往里收控件不会反过来改它的宽度，不存在测量抖动。
 */
const useTier = (ref: React.RefObject<HTMLElement>): number => {
    const [tier, setTier] = React.useState(0);
    React.useEffect(() => {
        const el = ref.current;
        if (!el) {
            return undefined;
        }
        // 分界点比控件实际占的宽再留一口气：卡在临界线上时选项行会被裁掉半颗。
        const measure = (width: number): void => setTier(
            width >= 1180 ? 0 : width >= 960 ? 1 : width >= 780 ? 2 : 3
        );
        measure(el.clientWidth);
        const ro = new ResizeObserver(list => measure(list[0].contentRect.width));
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return tier;
};

const BitmapTools: React.FC<{editor: Editor; children?: React.ReactNode}> = ({
    editor, children
}) => {
    const {brush} = editor;
    const bar = React.useRef<HTMLDivElement>(null);
    const tier = useTier(bar);
    const set = (patch: Partial<typeof brush>): void => editor.setBrush({...brush, ...patch});

    const palette = (limit: number): React.ReactNode => (
        <BrushSwatches
            limit={limit}
            current={brush.colour}
            onPick={colour => set({colour})}
        />
    );

    return (
        <div ref={bar} className={`p2-tools p2-tools-bitmap${tier >= 3 ? ' is-tight' : ''}`}>
            <div className="p2-bmp-row">
                {/* 选项的锚：工具在左边竖栏里，这条上得有个名字说清楚下面这些是谁的。 */}
                <span className="p2-bmp-tool">
                    {editor.pixelTransform ? t('自由变换') : t(byId(brush.tool)?.name ?? '')}
                </span>
                {/* 组与组之间一道发丝线：名字 | 选项 | 颜色 | 画布 | 出口。 */}
                <div className="p2-sep" />
                <div className="p2-bmp-options">
                    <ToolOptions editor={editor} />
                </div>
                <div className="p2-bmp-spacer" />
                <ColourPair
                    front={brush.colour}
                    back={brush.back}
                    onFront={colour => set({colour})}
                    onBack={back => set({back})}
                    onSwap={editor.swapColours}
                    onReset={editor.resetColours}
                    swapKey={toolKey('swap')}
                    resetKey={toolKey('reset')}
                />
                {tier < 1 ? palette(8) : null}
                {/* 画布底色和舞台边界在像素模式里同样要能开关。 */}
                {tier < 2 ? (<>
                    <div className="p2-sep" />
                    <CanvasView pixel />
                </>) : null}
                {tier >= 1 ? (
                    <BrushMore>
                        <div className="p2-more-row">
                            <span className="p2-more-label">{t('色板')}</span>
                            {palette(12)}
                        </div>
                        {tier >= 2 ? (
                            <div className="p2-more-row">
                                <span className="p2-more-label">{t('画布')}</span>
                                <CanvasView pixel />
                            </div>
                        ) : null}
                    </BrushMore>
                ) : null}
                <div className="p2-sep" />
                <button
                    type="button"
                    className="p2-done"
                    title={t('完成编辑  Esc')}
                    onClick={editor.exitBitmap}
                >{tier >= 3 ? t('完成') : t('完成编辑  Esc')}</button>
                {children}
            </div>
        </div>
    );
};

/**
 * 当前工具的选项。
 *
 * 每个工具只露自己用得上的那几个：画笔的硬度对油漆桶没意义，一直摆着只会让条子
 * 越来越长。共用的（不透明度、抗锯齿）放在各自那行的同一位置，换工具时眼睛不用
 * 重新找。
 */
const ToolOptions: React.FC<{editor: Editor}> = ({editor}) => {
    const {brush} = editor;
    const set = (patch: Partial<typeof brush>): void => editor.setBrush({...brush, ...patch});
    const {tool} = brush;

    const opacity = (
        <Scrub
            label={t('不透明')}
            value={Math.round(brush.opacity * 100)}
            min={1}
            max={100}
            scale={0.5}
            suffix="%"
            onChange={n => set({opacity: n / 100})}
        />
    );
    /* 抗锯齿 / 像素：像素画要方头、取整、不抗锯齿。 */
    const edge = (
        <Segmented
            value={brush.hard ? 'hard' : 'soft'}
            onChange={v => set({hard: v === 'hard'})}
            title={t('抗锯齿：边缘平滑；像素：硬边方头，适用于像素画')}
            options={[
                {value: 'soft', label: t('抗锯齿')},
                {value: 'hard', label: t('像素')}
            ]}
        />
    );
    const tolerance = (
        <Scrub
            label={t('容差')}
            value={brush.tolerance}
            min={0}
            max={255}
            scale={0.6}
            title={t('颜色差在多大范围内视为同一区域')}
            onChange={n => set({tolerance: n})}
        />
    );
    const spread = (
        <Segmented
            value={brush.contiguous ? 'contiguous' : 'global'}
            onChange={v => set({contiguous: v === 'contiguous'})}
            title={t('连续：仅选取与点击处相连的区域；全局：选取整张图中颜色相近的所有区域')}
            options={[
                {value: 'contiguous', label: t('连续')},
                {value: 'global', label: t('全局')}
            ]}
        />
    );
    const width = (
        <Scrub
            label={t('线宽')}
            value={brush.strokeWidth}
            min={1}
            max={200}
            scale={0.4}
            onChange={n => set({strokeWidth: n})}
        />
    );
    const selectionActions = (
        <div className="p2-bmp-actions">
            <button
                type="button"
                onClick={() => {
                    const b = editor.bitmap;
                    if (b) {
                        editor.selectAllPixels(b.canvas.width, b.canvas.height);
                    }
                }}
                title="Ctrl + A"
            >{t('全选')}</button>
            <button
                type="button"
                disabled={!editor.region}
                onClick={editor.clearRegion}
                title={readable(bitmapCombo('deselect'))}
            >{t('取消')}</button>
            <button
                type="button"
                onClick={editor.invertPixels}
                title={readable(bitmapCombo('invert'))}
            >{t('反选')}</button>
            {/* 有选区变换选区，没有就变换整层，所以不用按选区置灰。 */}
            <button
                type="button"
                onClick={editor.beginPixelTransform}
                title={readable(bitmapCombo('transform'))}
            >{t('自由变换')}</button>
        </div>
    );

    /*
     * 自由变换到一半：这一行换成变换自己的选项，手上是哪个工具都一样。
     *
     * 采样方式用的就是画笔那个「抗锯齿 / 像素」—— 画像素画的人已经把它拨到「像素」
     * 了，变换出来的边也该是硬的，不该再问一遍。读数只写尺寸和角度：位置看画布。
     */
    if (editor.pixelTransform) {
        const f = editor.pixelTransform;
        const degrees = Math.round((((f.angle * 180) / Math.PI) % 360) * 10) / 10;
        return (<>
            {edge}
            <span className="p2-bmp-hint">
                {`${Math.round(Math.abs(f.w * f.sx))} × ${Math.round(Math.abs(f.h * f.sy))} · ${degrees}°`}
            </span>
            <span className="p2-bmp-hint">{t('Shift 等比 / 锁 15° · Alt 从中心 · 框外拖动旋转')}</span>
            <div className="p2-bmp-actions">
                <button type="button" onClick={editor.cancelPixelTransform} title="Esc">{t('取消')}</button>
                <button type="button" onClick={editor.applyPixelTransform} title="Enter">
                    {t('应用', {_: '变换'})}
                </button>
            </div>
        </>);
    }

    switch (tool) {
    case 'brush':
    case 'eraser':
        return (<>
            <Scrub
                label={t('大小')}
                value={brush.size}
                min={1}
                max={400}
                log
                scale={0.4}
                title={t('笔尖直径（像素）。也可用 [ 和 ] 调整')}
                onChange={size => set({size})}
            />
            <Scrub
                label={t('硬度')}
                value={Math.round(brush.hardness * 100)}
                min={0}
                max={100}
                scale={0.5}
                suffix="%"
                title={t('笔尖实心部分的占比。也可用 Shift + [ 和 ] 调整')}
                onChange={n => set({hardness: n / 100})}
            />
            {opacity}
            <Scrub
                label={t('平滑')}
                value={Math.round(brush.smoothing * 100)}
                min={0}
                max={100}
                scale={0.5}
                suffix="%"
                title={t('稳定器：值越大线条越平滑，但跟手性越差')}
                onChange={n => set({smoothing: n / 100})}
            />
            <Toggle
                on={brush.pressure}
                onChange={pressure => set({pressure})}
                label={t('压感')}
                title={t('笔压影响粗细')}
            />
            {edge}
        </>);
    case 'pencil':
        return (<>
            <Scrub
                label={t('大小')}
                value={brush.pencilSize}
                min={1}
                max={8}
                scale={0.1}
                title={t('铅笔粗细，1 到 8 像素，硬边不抗锯齿')}
                onChange={pencilSize => set({pencilSize})}
            />
            {opacity}
            <span className="p2-bmp-hint">{t('一像素对齐的硬边线；Alt 单击取色')}</span>
        </>);
    case 'fill':
        return (<>
            {tolerance}
            {spread}
            {opacity}
            <span className="p2-bmp-hint">{t('Alt 单击取色')}</span>
        </>);
    case 'wand':
        return (<>
            {tolerance}
            {spread}
            {selectionActions}
        </>);
    case 'line':
        return (<>
            {width}
            {opacity}
            {edge}
            <span className="p2-bmp-hint">{t('按住 Shift 锁定 45°')}</span>
        </>);
    case 'rect':
    case 'ellipse':
        return (<>
            <Segmented
                value={brush.shape}
                onChange={shape => set({shape})}
                title={t('描边使用背景色，填充使用前景色')}
                options={[
                    {value: 'stroke', label: t('描边')},
                    {value: 'fill', label: t('填充')},
                    {value: 'both', label: t('两者')}
                ]}
            />
            {brush.shape === 'fill' ? null : width}
            {opacity}
            {edge}
            <span className="p2-bmp-hint">{t('Shift 约束比例 · Alt 从中心绘制')}</span>
        </>);
    case 'marquee':
    case 'lasso':
        return (<>
            {selectionActions}
            <span className="p2-bmp-hint">
                {t('在选区内拖动可移动选区；画笔、形状和油漆桶仅作用于选区内')}
            </span>
        </>);
    case 'pick':
        return <span className="p2-bmp-hint">{t('单击取前景色；透明处不取')}</span>;
    case 'move':
        return (<>
            <div className="p2-bmp-actions">
                <button
                    type="button"
                    onClick={editor.beginPixelTransform}
                    title={readable(bitmapCombo('transform'))}
                >{t('自由变换')}</button>
            </div>
            <span className="p2-bmp-hint">
                {t('拖动移动选区；无选区时移动整张图。方向键微调，Shift 每次 10 像素')}
            </span>
        </>);
    default:
        return null;
    }
};

/**
 * 条子窄了之后，装不下的设置收进这个弹层。
 *
 * 不用横向滚动：滚动条能把溢出藏掉，但要用被滚出去的那个控件还是得先滚，等于
 * 把「挤没了」换成「找不着」。收进一个有名字的按钮里，至少知道东西在哪。
 */
const BrushMore: React.FC<{children: React.ReactNode}> = ({children}) => {
    const [open, setOpen] = React.useState(false);
    const host = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (!open) {
            return undefined;
        }
        const onDown = (e: PointerEvent): void => {
            if (!host.current?.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        return () => window.removeEventListener('pointerdown', onDown, true);
    }, [open]);
    return (
        <div className="p2-more" ref={host}>
            <button
                type="button"
                className={`p2-tool${open ? ' is-on' : ''}`}
                title={t('更多')}
                aria-expanded={open}
                onClick={() => setOpen(o => !o)}
            ><LuSlidersHorizontal size={17} /></button>
            {open ? <div className="p2-more-panel">{children}</div> : null}
        </div>
    );
};

/**
 * 位图模式里那排色板,跟矢量模式共用同一套存储。
 *
 * limit 是「条上摆得下几个」，不是「一共有几个」—— 摆不下的在「更多」里全都有。
 */
const BrushSwatches: React.FC<{
    current: string;
    onPick: (colour: string) => void;
    limit: number;
}> = ({current, onPick, limit}) => {
    const [list, setList] = React.useState(swatches());
    React.useEffect(() => onSwatchesChanged(() => setList(swatches())), []);
    return (
        <div className="p2-brush-swatches">
            {list.slice(0, limit).map(colour => (
                <button
                    type="button"
                    key={colour}
                    className="p2-swatch"
                    style={{background: colour}}
                    title={t('{colour}，右键从色板删除', {colour})}
                    onClick={() => onPick(colour)}
                    onContextMenu={e => {
                        e.preventDefault();
                        removeSwatch(colour);
                    }}
                />
            ))}
            <button
                type="button"
                className="p2-swatch p2-swatch-add"
                title={t('将当前颜色存入色板')}
                onClick={() => {
                    // 本来就排在最前面时画面确实一动不动，那就说一句
                    if (addSwatch(current) === 'same') {
                        toast.info(t('该颜色已在色板最前'));
                    }
                }}
            >＋</button>
        </div>
    );
};

export default BitmapTools;
