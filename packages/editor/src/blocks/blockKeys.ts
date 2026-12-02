/**
 * 把设置里的键位推给积木库。
 *
 * 撤销、复制、删除、建代码框这些按下之后要做的事都在积木库里 —— 它得知道选中的是
 * 哪块积木、在哪个工作区、正不正拖着。所以这里不接管执行，只接管「按什么」：积木
 * 库那边留了一张 `Blockly.Keys` 的动作表，这里把用户的键位写进去。
 *
 * **只推改过的那些。** 没改过的留给积木库自己的出厂值，那份出厂值里一个动作可以认
 * 好几组键 —— Ctrl 和 Cmd 都认、Delete 和退格都认。设置里一行只放得下一组键，全推
 * 过去反而会把这些默认的别名抹掉。
 *
 * 推的时候 **Ctrl 那条要带上 Cmd 那条**。设置里录的是 `ctrl+c`，推过去就只有
 * `ctrl+c`，Mac 上的 Cmd+C 当场失灵 —— 只要在设置里动过「复制」这一行。所以每条
 * `ctrl+` 的绑定都展开成两条一起推，跟外壳那边「Cmd 当 Ctrl 用」是同一个意思，只
 * 是那边能在匹配时归一化，这边只能把两种写法都列出来。见 ui/keymap.asMeta。
 */

import {COMMANDS, asMeta, comboFor, isFactoryCombo, onKeymapChanged} from '@/ui/keymap';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/** 设置里的命令 id -> 积木库里的动作名。 */
const ACTIONS: Record<string, string> = {
    'blocks.undo': 'undo',
    'blocks.redo': 'redo',
    'blocks.copy': 'copy',
    'blocks.cut': 'cut',
    'blocks.paste': 'paste',
    'blocks.delete': 'delete',
    'blocks.createFrame': 'createFrame',
    'blocks.cancel': 'cancel'
};

/**
 * 出厂表里排错序的那一条，补一份认得出来的。
 *
 * 积木库的 `Blockly.Keys.DEFAULTS` 把「重做」的 Cmd 那条写成 `meta+shift+z`，可它自己
 * 的 comboOf 是按 ctrl → alt → shift → meta 拼的，Cmd+Shift+Z 算出来是 `shift+meta+z`
 * —— 两边对不上，于是 **Mac 上出厂就没有重做**。实测出厂状态下
 * `Keys.is('redo', {metaKey: true, shiftKey: true, key: 'z'})` 是 false，只有这一条中招
 * （别的动作的 Cmd 别名都只带一个修饰键，排不出顺序问题）。
 *
 * 病根在积木库那边（gandi-blocks/core/blockly.js），不归这个仓库改；在它改好之前这里
 * 补上。等它改好了，这里推的就是和出厂值一模一样的东西，留着也不碍事。
 */
const FACTORY_FIXES: Record<string, string[]> = {
    // Ctrl+Y 是 Windows 上的惯用重做键（声音、造型编辑器已经认），代码区也认。
    redo: ['ctrl+shift+z', 'shift+meta+z', 'ctrl+y']
};

const apply = (): void => {
    const Keys = blockly()?.Keys;
    if (!Keys?.set) {
        return;
    }
    // 每次都从出厂状态重算：改回默认的那一条得把别名还回去。
    Keys.reset();
    // 用户改过的那些接在后面，会盖掉这里补的。
    const map: Record<string, string[]> = {...FACTORY_FIXES};
    for (const c of COMMANDS) {
        const action = ACTIONS[c.id];
        if (!action || isFactoryCombo(c.id)) {
            continue;
        }
        const combo = comboFor(c.id);
        const meta = combo ? asMeta(combo) : '';
        map[action] = combo ? (meta ? [combo, meta] : [combo]) : [];
    }
    if (Object.keys(map).length) {
        Keys.set(map);
    }
};

let installed = false;

/**
 * 装上这座桥，并把当前键位应用一次。
 *
 * 可以重复调用 —— 面板重建时会走到这里，第二次起只是重新应用一遍。
 */
export const installBlockKeys = (): void => {
    apply();
    if (installed) {
        return;
    }
    installed = true;
    // Blockly's last workspace is a paste destination, not keyboard ownership.
    // In a multi-panel editor a visible workspace must not consume keys after
    // the user starts working in a costume, sound, sprite tree or dialog.
    const scope = '.blocklyWorkspace, .blocklyToolboxDiv, .blocklyWidgetDiv, .blocklyDropDownDiv, .blocklyContextMenu';
    let ownsKeyboard = false;
    const take = (e: Event): void => {
        const el = e.target as Element | null;
        ownsKeyboard = Boolean(el?.closest?.(scope));
    };
    document.addEventListener('pointerdown', take, true);
    document.addEventListener('focusin', take, true);
    blockly().Keys.canHandleEvent = (): boolean => ownsKeyboard;
    onKeymapChanged(apply);
};
