import {definePlugin} from '../types';
import {t, tm} from '@/i18n';

/**
 * 积木输入框增强：换行，以及长文本展开成编辑面板。
 *
 * 能力本身在积木库里（gandi-blocks 的 field_textinput.js）—— 面板那一套有五十来个
 * 方法：软折行、行号、面板内搜索、等宽字体、拖拽改大小、最大化。这个插件不重做它们，
 * 只管两个总闸和它们的细节设置。
 *
 * 为什么不把实现搬进插件：那五十个方法跟 showEditor_、WidgetDiv、软折行的测量缠得
 * 很深（panelMode_ 在关键路径上被读九次），搬出来等于在插件里重写半个字段编辑器，
 * 而且以后库一动就得跟着改。留在库里、外面给开关，跟 showDropdownSearchable* 是同
 * 一个路子。
 *
 * 默认全关：换行会把「回车 = 确认」变成「回车 = 换行」，面板更是整个编辑体验的改变，
 * 不该在用户没要求时自己冒出来。
 *
 * 跟「下拉可搜索」插件的关系：那个插件让输入框在打字时给出积木候选，走的是
 * showDropdownSearchableDataType 那条路，跟这里的换行/面板是两套东西，可以同时开
 * —— 面板打开时库会把候选下拉收起来，不会两个界面叠在一起。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 面板的几个尺寸设置：键名跟库里的常量对应。 */
const SIZES: Array<{
    key: string;
    constant: string;
    label: string;
    fallback: number;
    hint?: string;
}> = [
    {
        key: 'panelWidth',
        constant: 'PANEL_WIDTH',
        label: tm('面板默认宽度'),
        fallback: 520,
        hint: tm('单位为像素。手动调整大小后，以调整后的尺寸为准')
    },
    {
        key: 'panelHeight',
        constant: 'PANEL_HEIGHT',
        label: tm('面板默认高度'),
        fallback: 300,
        hint: tm('像素')
    },
    {
        key: 'panelLineHeight',
        constant: 'PANEL_LINE_HEIGHT',
        label: tm('面板行高'),
        fallback: 26,
        hint: tm('单位为像素。字号不随之变化，以保持输入框展开为面板的动画对齐')
    },
    {
        key: 'textWidth',
        constant: 'PANEL_TEXT_WIDTH',
        label: tm('展开面板的宽度'),
        fallback: 520,
        hint: tm('单行文字宽度达到该值（像素）时展开为面板；含换行的文本始终展开')
    }
];

export default definePlugin({
    id: 'block-input-editor',
    name: tm('积木输入框增强'),
    description: tm('积木输入框支持换行，长文本展开为编辑面板'),
    credits: [tm('gandi-blocks 里的实现')],
    setup(ctx) {
        const blockly = ctx.blockly as Any;
        const field = blockly?.FieldTextInput;
        if (!field) {
            console.warn('[block-input-editor] 这个积木库里没有 FieldTextInput');
            return;
        }
        if (typeof blockly.multilineBlockInput === 'undefined') {
            console.warn(t('[block-input-editor] 积木库太旧，没有 multilineBlockInput ') +
                t('此开关需要重新编译的 gandi-blocks'));
            return;
        }

        /*
         * 记下库里原来的值，卸载时还回去。
         *
         * 不能假定原值就是我们的 fallback：别的插件、或者以后库自己改了默认值，都会
         * 让「还原」变成「改成另一个数」。
         */
        const original: Record<string, unknown> = {
            multiline: blockly.multilineBlockInput,
            expandable: blockly.expandableBlockInput
        };
        for (const row of SIZES) {
            original[row.key] = field[row.constant];
        }

        /*
         * 换行默认开，展开面板默认也开 —— 它们是一套。
         *
         * 换行会把「回车 = 确认」变成「回车 = 换行」，是这几个内置插件里最改习惯的
         * 一个。但真正想输入长文本的人（一段说明、一串 JSON）本来就在这上面吃苦，
         * 而习惯了回车确认的人按 Esc 或者点别处一样能收 —— 两边权衡，给能力更值。
         * 不要的人关掉，关掉会记住。
         */
        let multiline = ctx.settings.get('multiline', true);
        let expandable = ctx.settings.get('expandable', true);

        const apply = (): void => {
            blockly.multilineBlockInput = multiline;
            // 面板只在换行开着时有意义，库里也是这么判的。
            blockly.expandableBlockInput = multiline && expandable;
        };
        apply();

        for (const row of SIZES) {
            const v = ctx.settings.get(row.key, row.fallback);
            if (typeof v === 'number' && v > 0) {
                field[row.constant] = v;
            }
        }

        /*
         * 多行时上下键归光标，不归候选清单。
         *
         * 库里的 onHtmlInputKeyDown_ 只看 dropDownOpen_ 就把 ↑ ↓ 交给 handleKeyDown，后者一上来
         * 就 preventDefault。可那个标记在候选清单被收起之后还留着（面板打开时清单是直接藏掉的，
         * 不走 onHide），于是面板里上下键哪儿也去不了，只剩左右键能挪光标。
         *
         * 只放过两种情况：面板开着；或者内联编辑器里已经有换行、而清单此刻并没有画出来。
         * 单行输入框照旧 —— 那里上下键就是选候选。
         */
        const originalKeyDown = field.prototype.handleKeyDown;
        const patchedKeyDown = function (this: Any, event: KeyboardEvent): unknown {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                const input = blockly.FieldTextInput.htmlInput_ as HTMLTextAreaElement | null;
                const listShown = Boolean(blockly.DropDownDiv?.isVisible?.());
                if (this.panelMode_ || (!listShown && input?.value?.includes('\n'))) {
                    return undefined;
                }
            }
            return originalKeyDown.call(this, event);
        };
        if (typeof originalKeyDown === 'function') {
            field.prototype.handleKeyDown = patchedKeyDown;
        }

        const reg = ctx.registerSettings(t('积木输入框增强'), [
            {
                key: 'multiline',
                label: t('输入框可以换行'),
                type: 'switch',
                value: multiline,
                hint: t('启用后，Shift+Enter 或 Ctrl+Enter 可在积木输入框中换行；') +
                    t('关闭时按 Enter 确认，与原有行为一致'),
                onChange: v => {
                    multiline = Boolean(v);
                    apply();
                }
            },
            {
                key: 'expandable',
                label: t('长文本展开成面板'),
                type: 'switch',
                value: expandable,
                hint: t('文本过长或含换行时，输入框将展开为可调整大小的编辑面板；') +
                    t('需先启用上方的换行选项'),
                onChange: v => {
                    expandable = Boolean(v);
                    apply();
                }
            },
            ...SIZES.map(row => ({
                key: row.key,
                label: row.label,
                type: 'number' as const,
                value: ctx.settings.get(row.key, row.fallback),
                hint: row.hint,
                onChange: (v: string | number | boolean) => {
                    const n = Number(v);
                    // 0 或者负数会把面板画没，忽略掉比画出个看不见的面板强。
                    if (Number.isFinite(n) && n > 0) {
                        field[row.constant] = n;
                    }
                }
            }))
        ]);

        return () => {
            reg.dispose();
            // 别的插件后来又包了一层的话不动它，免得把人家的也拆掉。
            if (field.prototype.handleKeyDown === patchedKeyDown) {
                field.prototype.handleKeyDown = originalKeyDown;
            }
            blockly.multilineBlockInput = original.multiline;
            blockly.expandableBlockInput = original.expandable;
            for (const row of SIZES) {
                field[row.constant] = original[row.key];
            }
        };
    }
});
