/**
 * 界面文案的多语言 —— 对外的那一面。
 *
 * ```ts
 * import {t} from '@/i18n';
 *
 * t('新建作品')
 * t('已打开 {name}', {name: file.name})
 * ```
 *
 * 怎么设计的、为什么用中文原文当键，见 {@link ./core}。加一门语言只要往
 * `src/i18n/locales/` 放一个 JSON，见 {@link ./locales}。
 */

export {t, te, tm, format, addMessages, getLocale, onLocaleChanged, type LocaleCode, type Messages, type Params} from './core';
export {available, nameOf, isRtl, loadLocale, preferredLocale, SOURCE_LOCALE, LOCALE_NAMES} from './locales';
export {useLocale, I18nBoundary} from './react';

import {getSettings, onSettingsChanged, setSetting, wasChosen} from '@/settings';
import {getLocale, onLocaleChanged} from './core';
import {isRtl, loadLocale, preferredLocale} from './locales';

/**
 * 把语言接到设置上，并让页面本身也知道现在是哪门语言。
 *
 * `<html lang>` 不是摆设：读屏软件按它挑发音，浏览器按它断行和选字体（同一个字
 * 在中日韩三门语言里的字形不一样，`lang` 不对就会挑错那一版）。`dir` 是阿拉伯语、
 * 希伯来语要的整体镜像。
 *
 * **要 await**：语言包是异步装的，而组件的 `useState(() => t('…'))` 这种初始值**只算
 * 一次**，抢在语言包到位之前跑的话，那句话就永远停在中文上了（作品标题栏踩过这个坑）。
 * 所以 `main.tsx` 等它装完再挂载 —— 反正那之前屏幕上还是加载动画。
 */
export const installI18n = async (): Promise<void> => {
    const paint = (): void => {
        const locale = getLocale();
        document.documentElement.lang = locale;
        document.documentElement.dir = isRtl(locale) ? 'rtl' : 'ltr';
    };
    onLocaleChanged(paint);
    paint();

    // 没选过就按浏览器说的挑一门。选过了（哪怕选的正好是出厂值）就听用户的。
    if (!wasChosen('locale')) {
        setSetting('locale', preferredLocale());
    }

    let current = getSettings().locale;
    await loadLocale(current);
    onSettingsChanged(settings => {
        if (settings.locale !== current) {
            current = settings.locale;
            void loadLocale(current);
        }
    });
};
