/**
 * 素材 / 角色的显示名：界面上所有显示名字的地方都走这里。
 *
 * `name` 是运行名，导入的老作品里可能带着 `A//1` 这样的前缀，一个字节都不改（积木引用、读名字积木、
 * 导出都用它）；`folder` 只给界面分层。要给人看的名字去掉前缀现算，实现只有一份，在 scratch-vm 的
 * `util/folder-tree`，这里只是转一手，所以编辑器和 VM 对「显示名是什么」不会有两个答案。
 */
import VM from 'scratch-vm';

interface Named {
    name: string;
    folder?: string;
}

/** 显示名。角色名（isSprite）还认单个 `/`，那只影响显示。 */
export const displayName = (name: unknown, isSprite = false): string =>
    VM.displayNameOf(name, isSprite) as string;

/** 一个条目的显示名。 */
export const displayNameOfItem = (item: {name?: string} | null | undefined, isSprite = false): string =>
    displayName(item?.name ?? '', isSprite);

/**
 * 同一个下拉里一组条目的显示文字：显示名重复的才加文件夹区分（`A/1`、`B/1`），value 仍是真实 name。
 * 和 items 一一对应。
 */
export const menuLabels = (items: Named[], isSprite = false): string[] =>
    VM.menuLabelsOf(items, isSprite) as string[];

/**
 * 造型在引擎存档里的「全名」（也是 `costumes[全名]` 的键）：没有文件夹就是 name，否则
 * `文件夹各级//显示名`。用显示名拼，所以导入的老造型 `A//1`（folder A）仍是 `A//1`，不会拼成 `A//A//1`，
 * 作品里已经存着的键也一个都不用改。实现在 VM（util/folder-tree 的 pathNameOf），运行期读这些键的
 * 也是它，两边规则天然一致。
 */
export const costumeKey = (c: Named & {rawName?: string}): string =>
    VM.pathNameOf({name: c.rawName ?? c.name, folder: c.folder}) as string;
