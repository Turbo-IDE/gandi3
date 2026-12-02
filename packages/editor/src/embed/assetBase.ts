/*
 * 编辑器自带的静态文件（积木产物、引擎扩展、瓦片示例、本地音色库、runner.html）从哪里取。
 *
 * 独立页面上就是 Vite 的 BASE_URL，和以前一样。嵌进别的网站时页面地址是宿主的，跟这些文件
 * 不在一个目录：mountEditor 在编辑器的模块求值之前调 setAssetBase，把它指到包所在的目录。
 * 所以模块顶层用 assetBase() 算出来的常量也是对的 —— 前提是那些模块晚于 setAssetBase 求值，
 * embed/index.ts 只静态引这一个文件就是为了这个。
 */

let base: string | null = null;

const withSlash = (url: string): string => url.replace(/\/?$/, '/');

export const setAssetBase = (url: string | URL): void => {
    base = withSlash(new URL(String(url), window.location.href).href);
};

/** 以 `/` 结尾的绝对地址。 */
export const assetBase = (): string =>
    base ?? withSlash(new URL(import.meta.env.BASE_URL, window.location.href).href);

/**
 * 包内文件的绝对地址。`/soundfonts/x` 这种以前按站点根写的也认：去掉开头的 `/` 放到包目录下。
 * http(s)、data、blob 地址原样返回。
 */
export const assetUrl = (path: string): string =>
    /^[a-z][a-z0-9+.-]*:/i.test(path) ? path : new URL(path.replace(/^\.?\//, ''), assetBase()).href;
