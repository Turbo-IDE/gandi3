import type {Plugin, Declaration, Rule, Container} from 'postcss';
import path from 'node:path';

/**
 * 界面大小（见 src/ui/uiScale.ts）：编辑器自己的样式表里写死的像素，构建时统一乘上一个全局系数。
 *
 *     font-size: 12px     →  font-size: calc(12px * var(--g-ui-text, 1))
 *     padding: 4px 10px   →  padding: calc(4px * var(--g-ui, 1)) calc(10px * var(--g-ui, 1))
 *
 * 为什么在构建时做、不改源码：样式表有五万多行、一千多处字号，手改既改不全，也会和别的改动
 * 天天打架；源码照旧按「100% 时多少像素」写，读起来不变。没装运行时那段（嵌入的播放器、
 * 单独的页面）的地方 `var(--g-ui, 1)` 取 1，和以前一个像素都不差。
 *
 * 不缩的东西：
 * - 1.5px 及以下：细线、描边，缩了只会糊。
 * - 边框、描边、阴影、模糊这些「质感」属性：它们本来就是按物理像素调的。
 * - Blockly 画出来的东西（选择器里带 blockly / scratchXxx 的规则；Blockly 的下拉、右键菜单、提示
 *   这些 HTML 浮层和分类条除外）：积木区有自己的缩放，积木的尺寸是它在 JS 里量出来的，积木本身的
 *   缩放在 ToolboxPanel / BlocksPanel 里乘系数。
 * - 不在 src/ 下的样式（Monaco、xterm 这些依赖自带的）。
 * - 规则里、或者文件开头写了 `ui-scale: off` 注释的：按画布坐标对齐的东西（标尺、钢琴卷帘、
 *   时间轴的轨道头）在 JS 里用的是固定像素，CSS 一缩就对不齐，各自在那里关掉。
 */

const PX = /(-?\d*\.?\d+)px\b/g;

/** 这些属性里的像素是线宽、阴影、模糊：不缩。 */
const KEEP = /^(border(?!-radius)|outline|box-shadow|text-shadow|filter|backdrop-filter|-webkit-backdrop-filter|stroke|-webkit-text-stroke|column-rule|text-decoration|text-underline-offset|scrollbar)/;

/** 跟着文字走的属性用 --g-ui-text（它有下限，见 uiScale.ts），其余用 --g-ui。 */
const TEXT = /^(font-size|font|line-height|letter-spacing)$/;

/** Blockly 浮在页面上的 HTML 浮层：它们是普通 DOM，跟着界面一起缩。 */
const BLOCKLY_HTML = /blockly(DropDownDiv|WidgetDiv|ContextMenu|Menu|Tooltip)|goog-menu|goog-tooltip|scratchCategory/;
const BLOCKLY_DRAWN = /[bB]lockly|scratch[A-Z]/;

/**
 * 分类条（scratchCategory*）也是普通 DOM，跟着缩；条宽 68px 在 gandi-blocks 里是 NO_FLYOUT_WIDTH，
 * ToolboxPanel 给每个积木栏实例改成缩放后的值，并写到 `--g-strip-w` 上给 CSS 用。
 *
 * 和 JS 里写死的像素对齐的东西，整条规则不缩（加一条要写明对的是哪个常量）：
 * - 造型编辑器的标尺：Rulers.tsx 的 RULER = 18，画刻度、换算指针都按它。
 */
const PINNED = /\.p2-ruler|\.has-rulers/;

const OFF = /ui-scale:\s*off/;

const scaleValue = (value: string, factor: string): string => {
    // url(...) 里的东西原样留着
    const parts = value.split(/(url\([^)]*\))/);
    return parts.map((part, i) => i % 2 ? part : part.replace(PX, (whole, n: string) => {
        const v = Math.abs(parseFloat(n));
        if (v <= 1.5) return whole;
        return `calc(${n}px * var(${factor}, 1))`;
    })).join('');
};

const optedOut = (node: Container): boolean =>
    Boolean(node.nodes?.some(child => child.type === 'comment' && OFF.test(child.text)));

export const uiScale = (srcDir: string): Plugin => {
    const root = path.resolve(srcDir).replace(/\\/g, '/').toLowerCase() + '/';
    return {
        postcssPlugin: 'gandi-ui-scale',
        Once(css) {
            const file = (css.source?.input.file ?? '').replace(/\\/g, '/').toLowerCase();
            if (!file.startsWith(root)) return;
            // 文件开头的注释关掉整个文件
            const first = css.first;
            if (first?.type === 'comment' && OFF.test(first.text)) return;
            css.walkRules((rule: Rule) => {
                if (optedOut(rule)) return;
                if (BLOCKLY_DRAWN.test(rule.selector) && !BLOCKLY_HTML.test(rule.selector)) return;
                if (PINNED.test(rule.selector)) return;
                rule.each(node => {
                    if (node.type !== 'decl' || !node.value.includes('px')) return;
                    const decl = node as Declaration;
                    const prop = decl.prop.toLowerCase();
                    if (KEEP.test(prop)) return;
                    const factor = TEXT.test(prop) ? '--g-ui-text' : '--g-ui';
                    const next = scaleValue(decl.value, factor);
                    if (next !== decl.value) decl.value = next;
                });
            });
        }
    };
};
uiScale.postcss = true;
