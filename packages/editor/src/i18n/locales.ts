/**
 * 有哪些语言、语言包怎么装进来。
 *
 * **加一门语言只要加一个 JSON**：`src/i18n/locales/ja.json`，文件名就是语言代码。
 * 下面那张 `LOCALE_NAMES` 补一个自称（界面上列的是「日本語」而不是「日语」—— 选语言的人
 * 此刻看不懂当前这门语言，只认得自己那门的写法）。代码要和 Scratch 的对上，积木
 * （`ScratchMsgs`）和扩展（`scratch-l10n`）都按同一个代码查。
 *
 * JSON 是按需装的：中文什么都不用装（源码里就是中文），别的语言点了才去取那一个文件，
 * 不会把八十种语言压进首屏。
 */

import {applyMessages, type LocaleCode, type Messages} from './core';

/**
 * 语言的自称。
 *
 * 只列这里真有语言包的；`available()` 会按 JSON 文件对一遍，名字漏了就退回代码本身。
 * 抄的是 Scratch 的写法（`scratch-l10n` 的 supported-locales），保持一致。
 */
export const LOCALE_NAMES: Record<string, string> = {
    'zh-cn': '简体中文',
    'zh-tw': '繁體中文',
    en: 'English',
    ja: '日本語',
    ko: '한국어',
    ru: 'Русский',
    de: 'Deutsch',
    fr: 'Français',
    es: 'Español',
    'pt-br': 'Português do Brasil',
    it: 'Italiano',
    nl: 'Nederlands',
    pl: 'Polski',
    tr: 'Türkçe',
    vi: 'Tiếng Việt',
    th: 'ไทย',
    id: 'Bahasa Indonesia',
    ar: 'العربية',
    uk: 'Українська'
};

/** 从右往左写的语言。界面要整个镜像过来。 */
const RTL = new Set(['ar', 'he', 'fa', 'ur']);

export const isRtl = (locale: LocaleCode): boolean => RTL.has(locale);

/**
 * 源语言：源码里的原文就是它，没有语言包，也永远不会缺词。
 */
export const SOURCE_LOCALE = 'zh-cn';

/*
 * 语言包的清单。
 *
 * `import.meta.glob` 是 Vite 在构建时展开的：每个 JSON 变成一个独立的块，点到哪门语言
 * 才下载哪一个。写成惰性（不带 eager）就是为了这个。
 */
const FILES = import.meta.glob<{default: Messages}>('./locales/*.json');

const codeOf = (path: string): string =>
    path.replace('./locales/', '').replace('.json', '');

/** 能选哪几门语言：源语言 + 所有语言包。 */
export const available = (): LocaleCode[] => {
    const codes = new Set<string>([SOURCE_LOCALE]);
    Object.keys(FILES).forEach(p => codes.add(codeOf(p)));
    return [...codes].sort((a, b) => (a === SOURCE_LOCALE ? -1 : b === SOURCE_LOCALE ? 1 : a.localeCompare(b)));
};

/** 界面上写的名字。 */
export const nameOf = (locale: LocaleCode): string => LOCALE_NAMES[locale] ?? locale;

/** 装过的留着，来回切不用重下。 */
const loaded = new Map<LocaleCode, Messages>([[SOURCE_LOCALE, {}]]);

/**
 * 换语言。装不到就退回中文 —— 一门语言的包没下来，不该让整个编辑器空着。
 */
export const loadLocale = async (locale: LocaleCode): Promise<void> => {
    const had = loaded.get(locale);
    if (had) {
        applyMessages(locale, had);
        return;
    }
    const file = FILES[`./locales/${locale}.json`];
    if (!file) {
        applyMessages(SOURCE_LOCALE, {});
        return;
    }
    try {
        const mod = await file();
        const table = mod.default ?? (mod as unknown as Messages);
        loaded.set(locale, table);
        applyMessages(locale, table);
    } catch {
        applyMessages(SOURCE_LOCALE, {});
    }
};

/**
 * 浏览器说它想要哪门语言。
 *
 * 第一次打开时用它挑一个默认值：`navigator.languages` 从前往后找第一门我们有的。
 * `zh-Hans-CN` 这种要按 `zh-cn` → `zh` 逐段退。找不到就英文 —— 不认得中文的人
 * 打开一个全中文的编辑器，比打开一个英文的更难办。
 */
export const preferredLocale = (): LocaleCode => {
    const have = new Set(available());
    const wanted = (navigator.languages ?? [navigator.language]).filter(Boolean);
    for (const raw of wanted) {
        const tag = String(raw).toLowerCase();
        if (have.has(tag)) {
            return tag;
        }
        // zh-hans-cn / zh-cn / zh
        const parts = tag.split('-');
        if (parts[0] === 'zh') {
            const hant = tag.includes('hant') || ['tw', 'hk', 'mo'].includes(parts[parts.length - 1]);
            const pick = hant ? 'zh-tw' : 'zh-cn';
            if (have.has(pick)) {
                return pick;
            }
        }
        while (parts.length > 1) {
            parts.pop();
            const shorter = parts.join('-');
            if (have.has(shorter)) {
                return shorter;
            }
        }
    }
    return have.has('en') ? 'en' : SOURCE_LOCALE;
};
