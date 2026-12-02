import {toast} from '@/ui/toast';
import {t} from '@/i18n';

/**
 * 翻译积木没拿到结果时说一声。
 *
 * 积木本身照旧交回原文（作品里常拿它当「翻不了就原样显示」用，改成报错会弄坏现有作品），
 * 可什么都不说，用户看到的就是「翻译积木输入什么返回什么」。一个会话只说一次：积木常在
 * 循环里，翻译服务不通时每一帧都会失败。
 */
let shown = false;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const installTranslateNotice = (runtime: any): void => {
    runtime.on('TRANSLATE_SERVICE_FAILED', () => {
        if (shown) {
            return;
        }
        shown = true;
        toast.warn(t('翻译服务暂时不可用，翻译积木将返回原文'));
    });
};
