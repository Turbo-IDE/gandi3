/**
 * 扩展 id：整个物理包里只有这一处写着它。
 *
 * 从它来的东西：积木的 opcode 前缀（`<ID>_setVel`）、影子积木（`<ID>_menu_who`）、角色 `extensionStorage` 里
 * 物理自己的那一格（target-reference.js）、扩展库卡片上名字和说明的翻译键（index.js）。
 * 单独放一个不 import 任何东西的文件，是因为 config.js 和 target-reference.js 互相要用对方的东西：
 * 放在 config.js 里，target-reference.js 一载入就读会读到还没赋值的常量。
 */
export const ID = 'gandiPhysics';
