import React, {useSyncExternalStore} from 'react';
import {getLocale, onLocaleChanged, type LocaleCode} from './core';

/**
 * i18n 的 React 那一头。
 *
 * `t()` 返回的是普通字符串，在渲染里读到的是**调用那一刻**的语言。所以换语言要让读过
 * 它的组件重新渲染一遍 —— 这里的做法是在根上挂一个 `key`，整棵树重挂。
 *
 * 为什么不给每个组件挂订阅：五千个调用点分布在四百个文件里，逐个插 hook 既容易插错
 * （hook 不能写在回调里），又会在每次渲染时多出几百个订阅；而换语言是**一辈子按一两次**
 * 的操作。重挂丢掉的只有 React 自己的临时状态 —— 布局在 localStorage、设置在设置模块、
 * 作品在 VM 里，都不在 React 里，所以重挂之后界面还是原样。
 *
 * 顺带：积木面板本来就按语言重建工作区（见 BlocksPanel 的 `locale` 依赖），重挂和它
 * 要做的事是一回事，不是额外代价。
 */

/**
 * 当前语言，变了这个组件就重渲染。
 *
 * 组件光调 `t()` 是不会跟着变的（它是普通函数）。绝大多数地方不用管 —— 根上的
 * {@link I18nBoundary} 会让整棵树重来。只有那种**自己管着缓存、不肯重算**的地方
 * （memo 过的大表、自己存了一份文案的画布）才需要显式读一下它。
 */
export const useLocale = (): LocaleCode =>
    useSyncExternalStore(onLocaleChanged, getLocale, getLocale);

/**
 * 换语言时把里面整棵树重挂一次。
 *
 * 套在应用最外层。它自己不画任何东西，只出一个 key。
 */
export const I18nBoundary: React.FC<{children: React.ReactNode}> = ({children}) => {
    const locale = useLocale();
    return <React.Fragment key={locale}>{children}</React.Fragment>;
};
