/**
 * 内置插件的名册。
 *
 * 这些插件跟编辑器一起构建、一起发版，不用填地址也不用连网 —— 在设置里一个开关就
 * 开关掉。**默认全都开着** —— loader 的 wantedOn() 在没存过开关状态时返回这里的全部 id。
 * （这行以前写的是「默认全都关着」，和实现对不上，2026-09-09 核实后改正。）
 *
 * **加一个新插件只要动这一个文件**：
 *
 *   1. 在 builtin/ 下写一个 xxx.ts，照现有任何一个的样子（definePlugin({id, name,
 *      description, setup})）；
 *   2. 在这里 import 进来，加进下面的数组。
 *
 * 剩下的（设置里的开关、开关状态记住、装载卸载）都是自动的。
 *
 * 用静态 import 而不是动态：这几个插件加起来五十多 KB，跟编辑器本体比可以忽略；
 * 换成 import() 会多出四个网络往返和一堆 loading 状态，不值当。
 */

import {PluginModule} from '../types';
import blockInputEditor from './block-input-editor';
import codeBatchSelect from './code-batch-select';
import dropdownSearchable from './dropdown-searchable';
import findDefinition from './find-definition';

export const BUILTIN_PLUGINS: PluginModule[] = [
    codeBatchSelect,
    dropdownSearchable,
    findDefinition,
    blockInputEditor
];
