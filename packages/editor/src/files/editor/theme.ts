/**
 * 代码文件编辑器的外观：Monaco 主题跟着 `--g-*` 令牌走，字体用等宽字体栈。
 *
 * 主题的生成本身在 `themes/editors.ts`（括号配对色、缩进线、粘性滚动、查找高亮、小地图、右键菜单
 * 这些都在那里按令牌配好了）；这里只管「什么时候重新套一遍」和字体。
 */
import {applyMonacoTheme, MONACO_THEME} from '@/themes/editors';
import {DEFAULT_FONTS} from '@/themes/model';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export {MONACO_THEME};

/** 主题（任何一个颜色）变了就调一次：重新 defineTheme 并 setTheme。 */
export const applyFileTheme = (monaco: Any): void => applyMonacoTheme(monaco);

/**
 * 等宽字体栈：JetBrains Mono / Cascadia Code / Consolas 优先；主题里自己挑过等宽字体就排在最前。
 * 读 `--g-font-mono`（主题工作室里设的），没设过就是默认值，这时用我们的优先顺序。
 */
export const fontFamily = (): string => {
    const theme = getComputedStyle(document.documentElement).getPropertyValue('--g-font-mono').trim();
    const stack = ["'JetBrains Mono'", "'Cascadia Code'", "'Cascadia Mono'", 'Consolas',
        "'SF Mono'", 'Menlo', "'Liberation Mono'", 'monospace'];
    return theme && theme !== DEFAULT_FONTS.mono ? `${theme}, ${stack.join(', ')}` : stack.join(', ');
};
