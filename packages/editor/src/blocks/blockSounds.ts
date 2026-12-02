/**
 * 积木自己发出的那两个声音的开关。
 *
 * 积木库会在两处出声：两块积木接上时「咔」一下，积木被丢掉时「啵」一下。它们不归
 * 作品管（作品里的声音是另一回事），也不该由每个面板各自去猴补丁，所以积木库那边
 * 留了一个 `Blockly.WorkspaceAudio.SILENCED` —— 往里面记下不想听的名字就行。
 *
 * 这里做的事只有一件：把设置里那两个开关翻译成那张表，并且在设置变了的时候跟着改。
 */

import {getSettings, onSettingsChanged, Settings} from '@/settings';
import {installThemeBlockSounds} from '@/themes/sounds';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

const apply = (settings: Settings): void => {
    const audio = blockly()?.WorkspaceAudio;
    if (!audio) {
        return;
    }
    // 整张表重写，而不是逐个删 —— 将来多一个声音，这里不用跟着改。
    audio.SILENCED = {
        click: !settings.blockConnectSound,
        delete: !settings.blockDeleteSound
    };
};

let installed = false;

/**
 * 装上开关，并把当前设置应用一次。
 *
 * 可以重复调用：第二次起只是重新应用一遍当前设置（面板重建时会走到这里）。
 */
export const installBlockSounds = (): void => {
    apply(getSettings());
    // 主题自带的音效（接上 / 删除 / 拿起 / 放下 / 撤销）也在这一刻挂到积木库上。
    installThemeBlockSounds();
    if (installed) {
        return;
    }
    installed = true;
    onSettingsChanged(apply);
};
