import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import type {ThemeDoc} from './model';
import {currentThemeId, findTheme, MAX_THEMES, updateTheme} from './store';

/**
 * 改当前主题。内置的会自动另存，那时候说一声。
 *
 * 当前是哪套从 store 里现读，不用渲染时拿到的那个：拖滑块一帧里来好几次，渲染
 * 还没跟上，旧值会让每一次都以为自己在改内置主题。
 */
export const editCurrentTheme = (label: string, change: (doc: ThemeDoc) => void): void => {
    const before = currentThemeId();
    const after = updateTheme(before, doc => {
        change(doc);
        return doc;
    }, label);
    if (after && after !== before) {
        toast.info(t('内置主题无法修改，已另存为「{name}」', {name: findTheme(after)?.name ?? ''}));
    } else if (!after) {
        toast.warn(t('最多保存 {max} 套主题，请先删除部分主题', {max: MAX_THEMES}));
    }
};
