/**
 * 和某个站点绑在一起的地址，全部从这里读。
 *
 * 编辑器本身不认识任何站点：官方扩展从哪里拉、素材从哪里取、扩展集市在哪、
 * 「文档中心」指向哪，都是部署的人决定的。来源有两个，先到先得：
 *
 *   1. 嵌入它的页面在运行时给（`window.GandiEditorHost`，见 client/mode.ts 的 GandiClientBridge）；
 *   2. 构建时的环境变量（`VITE_GANDI_*`，见 gandi-gui-3.0/.env.example）。
 *
 * 都没给就是空：对应的功能不出现，或者明说「没配置」，绝不偷偷连别人的服务器。
 * 例外：官方扩展服务在两者都没给时回退到随编辑器发布的镜像副本
 * （public/extensions-service/，见 extensionServiceURLs），那是本站自己的文件，不连任何人。
 */

import {clientBridge as readBridge, type GandiClientBridge} from '@/client/mode';
import {assetUrl} from '@/embed/assetBase';

/** 宿主对象；不在浏览器里（测试、无头运行）时就是没有宿主。 */
const clientBridge = (): GandiClientBridge | null =>
    typeof window === 'undefined' ? null : readBridge();

const env = (value: string | undefined): string => (value ?? '').trim();

const list = (value: string | undefined): string[] =>
    env(value).split(',').map(s => s.trim()).filter(Boolean);

const trimSlash = (url: string): string => url.replace(/\/+$/, '');

/** 只收 http(s) 的绝对地址，或以 / 开头的站内路径；别的一律当没填。 */
const httpUrl = (raw: string): string => {
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    try {
        const url = new URL(raw);
        return url.protocol === 'http:' || url.protocol === 'https:' ? raw : '';
    } catch {
        return '';
    }
};

/**
 * 官方扩展服务（一个注册几百个扩展的脚本包）的地址，可以有好几个。
 * 作品里只写了扩展 id 的，要靠它才认得出来；空表示这个部署没有官方扩展。
 */
export const extensionServiceURLs = (): string[] => {
    const host = clientBridge()?.extensionServiceURLs;
    const fromHost = Array.isArray(host) ? host.filter((s): s is string => typeof s === 'string') : [];
    const configured = (fromHost.length > 0 ? fromHost : list(import.meta.env.VITE_GANDI_EXTENSION_SERVICES))
        .map(httpUrl).filter(Boolean);
    if (configured.length > 0) {
        return configured;
    }
    // Bundled mirror (public/extensions-service/, synced by
    // scripts/sync-extension-service.mjs): the same-origin copy of Gandi's
    // official extension service, so the library is populated without any
    // deployment configuration and without reaching the upstream host.
    // Absolute via assetUrl, like the engine extensions, because the VM
    // loader only accepts absolute URLs.
    if (typeof window === 'undefined') {
        return [];
    }
    try {
        return [assetUrl('extensions-service/main.js')];
    } catch {
        return [];
    }
};

/**
 * 作品里只记了 md5 的素材去哪个站取（`<assetHost>/<md5>.<ext>`）。
 * 空表示没有自己的素材站：造型和声音只问 Scratch 官方的，Gandi 的代码文件取不到时换成空文件。
 */
export const assetHost = (): string =>
    trimSlash(httpUrl(env(clientBridge()?.assetHost)) || httpUrl(env(import.meta.env.VITE_GANDI_ASSET_HOST)));

/**
 * 社区扩展集市：按扩展 id 查它最新一版的代码地址。
 *
 * `lookup` 是一个模板，`{id}` 换成扩展 id，返回的 JSON 里 `body.versions[0].assetUri` 是代码地址
 * （和 Gandi 2 社区站的扩展接口同一个形状）。`page` 是集市页面地址的模板，用来把用户贴进来的
 * 页面网址认出 id。两个都空就是没有集市：扩展库只收 .js 网址。
 */
export interface Marketplace {
    lookup: string;
    page: string;
}

export const marketplace = (): Marketplace | null => {
    const host = clientBridge()?.extensionMarketplace;
    const lookup = httpUrl(env(host?.lookup ?? import.meta.env.VITE_GANDI_MARKETPLACE_LOOKUP));
    if (!lookup.includes('{id}')) return null;
    const page = httpUrl(env(host?.page ?? import.meta.env.VITE_GANDI_MARKETPLACE_PAGE));
    return {lookup, page: page.includes('{id}') ? page : ''};
};

/*
 * 允许连本机 CLI 的线上网站不在这里：agent/deviceConnection.ts 自己读 VITE_GANDI_CLI_TRUSTED_SITES
 * （那个文件要能单独加载）。
 */

/** 扩展库右上角「文档中心」指向哪；空就不画这个链接。 */
export const extensionDocsURL = (): string =>
    httpUrl(env(clientBridge()?.extensionDocsURL)) || httpUrl(env(import.meta.env.VITE_GANDI_EXTENSION_DOCS));
