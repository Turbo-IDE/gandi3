/**
 * 社区扩展集市：按 id 查一个扩展最新一版的代码地址。
 *
 * 官方扩展服务只带一部分扩展；集市上的社区扩展是另一批，两边不重合 —— 只在集市上的扩展，
 * 直接把 id 交给 VM 就是 `Extension not found`。所以 id 找不到时再来集市问一次。
 *
 * 集市在哪由部署决定（config/site.ts 的 marketplace()）。接口是一个带 `{id}` 的地址，返回
 * `{body: {versions: [{assetUri}]}}`，`versions[0].assetUri` 就是最新一版的 .js 地址，和 Gandi 2
 * 社区站的扩展接口同一个形状。集市页面的地址（给人看的网页）另有一个模板，用来从用户贴进来的
 * 网址里认出 id；页面本身喂给 VM 只会拿回一篇 HTML。
 *
 * 没配置集市时这里什么都不做：页面地址认不出、查询一律返回 null。
 */

import {marketplace} from '@/config/site';

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 页面模板变成正则：`https://example.com/extension/{id}` → 认出最后那段 id。 */
const pagePattern = (template: string): RegExp | null => {
    const [before, after = ''] = template.split('{id}');
    if (!before) return null;
    return new RegExp(`^${escape(before)}([\\w.-]+)${escape(after.replace(/\/+$/, ''))}\\/?(?:[?#].*)?$`, 'i');
};

/** 是否配置了集市；没配置时界面不提「集市」。 */
export const hasMarketplace = (): boolean => marketplace() !== null;

/** 从集市页面地址里取出扩展 id；不是这种地址（或没配置集市）就返回 null。 */
export const marketplaceId = (input: string): string | null => {
    const page = marketplace()?.page;
    const pattern = page ? pagePattern(page) : null;
    return pattern?.exec(input.trim())?.[1] ?? null;
};

/** 查询接口的地址；没配置集市或 id 不合法时是 null。 */
export const marketplaceLookupURL = (id: string): string | null => {
    const market = marketplace();
    // 只认扩展 id：带斜杠、协议、空白的一律不是。
    if (!market || !/^[\w.-]{1,64}$/.test(id)) return null;
    return market.lookup.replace('{id}', encodeURIComponent(id));
};

/** 给人看的集市页面地址；没有页面模板就是 null。 */
export const marketplacePageURL = (id: string): string | null => {
    const page = marketplace()?.page;
    return page ? page.replace('{id}', encodeURIComponent(id)) : null;
};

/**
 * 问集市要这个 id 最新一版的代码地址；没有就返回 null。
 *
 * 从不抛错：查不到只说明这条路走不通，调用方还要回去报它原来那个错。
 */
export const marketplaceURL = async (id: string): Promise<string | null> => {
    const url = marketplaceLookupURL(id);
    if (!url) {
        return null;
    }
    try {
        const res = await fetch(url);
        if (!res.ok) {
            return null;
        }
        // 查无此扩展时有的集市照样回 200、只是 body 里没有版本，所以不能只看 res.ok。
        const json = await res.json() as {
            body?: {versions?: Array<{assetUri?: string}>};
        };
        const uri = json?.body?.versions?.[0]?.assetUri;
        return typeof uri === 'string' && /^https:\/\//i.test(uri) ? uri : null;
    } catch {
        // 断网、接口改版、返回的不是 JSON：都当作没查到。
        return null;
    }
};
