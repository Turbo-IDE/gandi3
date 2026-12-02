import {ask, tell} from '@/ui/ask';
import {t} from '@/i18n';

/**
 * 积木库要说话时，用这个编辑器的对话框说。
 *
 * `Blockly.alert` / `Blockly.confirm` 是积木库留给宿主的两个口子，不接的话一路落到
 * `window.alert` / `window.confirm` —— 浏览器自己那个框，顶上写着「gandi.kuke.ink
 * 显示」，不认主题也不认排版，蹦出来像是网页出了错。名字那个口子（`Blockly.prompt`）
 * 早就接了，见 variablePrompt。
 *
 * 顺带把「话说不出来」的情况兜住：消息是空的时候，浏览器的框会老老实实写一个
 * `undefined` 给用户看。那多半是某个扩展在调 alert，或者某条文案漏了 —— 往控制台留
 * 一份带调用栈的记录，界面上则说一句人话。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const say = (message: unknown): string => {
    if (typeof message === 'string' && message.trim()) {
        return message;
    }
    console.warn('[blocks] 有人弹了一个空消息的对话框', message, new Error('stack').stack);
    return t('发生错误，未返回详细信息。');
};

/**
 * 连 window.alert 也接过来。
 *
 * 积木库里还有十来处是直接调全局 alert() 的（右键删一个还有人在用的自制积木就是
 * 一处），扩展更是想弹就弹 —— 那些都绕开了 Blockly.alert。既然要接就接干净，编辑器
 * 里不该再出现浏览器自己的框。
 *
 * confirm 不接：它要当场返回一个布尔值，而这个编辑器的对话框是异步的，接了就只能
 * 骗调用方，还不如让它弹。
 */
export const installNativeAlert = (): void => {
    const w = window as unknown as {alert: Any};
    if (w.alert?.gandiWrapped) {
        return;
    }
    const alertFn = (message?: unknown): void => {
        void tell(say(message));
    };
    alertFn.gandiWrapped = true;
    w.alert = alertFn;
};

export const installDialogs = (blockly: Any): void => {
    if (blockly.alert?.gandiWrapped) {
        return;
    }
    const alertFn = (message: string, callback?: () => void): void => {
        void tell(say(message)).then(() => callback?.());
    };
    alertFn.gandiWrapped = true;
    blockly.alert = alertFn;

    const confirmFn = (message: string, callback?: (ok: boolean) => void): void => {
        void ask({title: say(message), danger: true}).then(ok => callback?.(ok));
    };
    confirmFn.gandiWrapped = true;
    blockly.confirm = confirmFn;
};
