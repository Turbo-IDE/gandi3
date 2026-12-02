/**
 * 积木 schema 缓存的令牌：令牌不变就复用上一份 runtimeSchema()。
 *
 * 只数积木个数不够：扩展原地重载（runtime._refreshExtensionPrimitives 就地改同一个 category 对象、
 * 重建 blocks / menus 数组）之后个数、version、url 都可能没变，参数或菜单却变了。所以令牌里带上每个
 * 扩展的积木定义（json + 工具箱 xml）和菜单定义的摘要；摘要按 blocks / menus 数组的身份缓存，
 * 重载会换新数组，没重载就是几次指针比较。
 */
import {sha256} from './sha256';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const digests = new WeakMap<object, {blocks: unknown; menus: unknown; blockCount: number; menuCount: number; digest: string}>();

const categoryDigest = (category: Any): string => {
    if (!category || typeof category !== 'object') return '';
    const blocks = category.blocks;
    const menus = category.menus;
    const blockCount = Array.isArray(blocks) ? blocks.length : 0;
    const menuCount = Array.isArray(menus) ? menus.length : 0;
    const hit = digests.get(category);
    if (hit && hit.blocks === blocks && hit.menus === menus && hit.blockCount === blockCount && hit.menuCount === menuCount)
        return hit.digest;
    let digest: string;
    try {
        digest = sha256(JSON.stringify([
            (Array.isArray(blocks) ? blocks : []).map((block: Any) => [block?.json ?? block?.info ?? null, block?.xml ?? null]),
            (Array.isArray(menus) ? menus : []).map((menu: Any) => menu?.json ?? menu ?? null),
            category.menuInfo ?? null
        ]));
    } catch {
        // 带环或放不进 JSON 的定义：退回按对象身份，每次重载都换新对象
        digest = `unserializable:${blockCount}:${menuCount}`;
    }
    digests.set(category, {blocks, menus, blockCount, menuCount, digest});
    return digest;
};

/** @param blocklyBlockCount Object.keys(Blockly.Blocks).length @param info runtime._blockInfo */
export const schemaToken = (blocklyBlockCount: number, info: Any[]): string =>
    `${blocklyBlockCount}|${info.map(category =>
        `${category.id}:${category.blocks?.length ?? 0}:${category.version ?? ''}:${category.url ?? ''}:${categoryDigest(category)}`).join(',')}`;
