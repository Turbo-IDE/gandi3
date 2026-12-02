/**
 * 「原版增强」开关管的那几处下拉。
 *
 * 补全的核心积木（docs/features/core-blocks.md）默认不出现：用到它们的作品原版 Scratch
 * 打不开，得用户在设置里明确打开。新积木本身靠积木栏的 XML 藏（makeToolboxXml.js），
 * 这里藏的是**原有积木下拉里新加的几项**：
 *
 * - 带下拉的算术 `^`、带下拉的比较 `≠` `≡`；
 * - 特效下拉的饱和度、明度（外观两块、补帧一块）。
 *
 * 关着的时候这几项不出现在菜单里，但**当前值正好是它们的**照样显示 —— 开关关着也能
 * 打开别人用了这些积木的作品，积木不能因此变成一块读不懂的东西。
 *
 * 选项改成函数，每次打开菜单时现问开关，切换开关不用重建积木。积木定义留在
 * gandi-blocks 里不动（改那边要重新编译积木库），这里只在定义外面包一层。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 读开关的地方。开关是作品设置（vm/projectSettings.ts 在加载时把读法交过来）；这个文件
 * 由 loadBlockly 引入，直接 import engine 会成环。
 */
let source: () => boolean = () => false;

/**
 * 交代怎么读开关。
 * @param fn 返回当前作品的原版增强开没开。
 */
export const setEnhancedBlocksSource = (fn: () => boolean): void => {
    source = fn;
};

/** 原版增强开着吗。 */
export const enhancedBlocksOn = (): boolean => source();

/** 带下拉的算术 / 比较里要藏的运算符。 */
const EXTRA_OPERATORS = new Set(['^', '≠', '≡']);

/** 特效下拉里要藏的两项。 */
const EXTRA_EFFECTS = new Set(['SATURATION', 'LIGHTNESS']);

/** 带特效下拉的原有积木（新加的「() 特效值」整块都在开关后面，不用管）。 */
const EFFECT_BLOCKS = ['looks_seteffectto', 'looks_changeeffectby', 'interpolation_seteffect'];

/**
 * 包一层：开关关着时去掉 extra 里的选项，但留下当前选中的那一项。
 * @param options 原来的选项（数组或者生成函数）。
 * @param extra 要藏的值。
 * @returns 给 FieldDropdown 的生成函数，调用时 this 是字段。
 */
const gated = (options: Any, extra: Set<string>) => function (this: Any): Any[] {
    const all = typeof options === 'function' ? options.call(this) : options;
    if (enhancedBlocksOn()) {
        return all;
    }
    const current = this && typeof this.getValue === 'function' ? this.getValue() : null;
    return all.filter((option: Any) => !extra.has(option[1]) || option[1] === current);
};

let installed = false;

/**
 * 装上。积木库加载完、任何积木建出来之前调一次。
 * @param blockly 积木库。
 */
export const installEnhancedBlockGates = (blockly: Any): void => {
    if (installed) {
        return;
    }
    installed = true;

    const specs = blockly.Blocks.VARIADIC_OPERATOR_SPEC;
    for (const type of ['operator_arithmetic', 'operator_compare']) {
        const spec = specs && specs[type];
        if (spec && typeof spec.ops === 'function') {
            const ops = spec.ops;
            // appendVariadicSlot_ 拿 ops() 的结果去建 FieldDropdown，函数它也认
            spec.ops = () => gated(() => ops(), EXTRA_OPERATORS);
        }
    }

    for (const type of EFFECT_BLOCKS) {
        const def = blockly.Blocks[type];
        if (!def || typeof def.init !== 'function') {
            continue;
        }
        const init = def.init;
        def.init = function (this: Any, ...args: Any[]): Any {
            const out = init.apply(this, args);
            const field = this.getField && this.getField('EFFECT');
            if (field && field.menuGenerator_) {
                field.menuGenerator_ = gated(field.menuGenerator_, EXTRA_EFFECTS);
            }
            return out;
        };
    }
};
