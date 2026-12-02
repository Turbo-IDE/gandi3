/**
 * 「仅查看源码」的作品（社区站的作品设置）：能打开、能看积木和素材、能运行，但作品、角色、场景、
 * 素材、代码文件都不能带出这个页面 —— 不能存到电脑、不能导出、不能打包、不能放进背包、
 * 不能让本机 CLI 读走。和 Gandi 2 的只读一样，是界面上的约定，不是加密。
 *
 * 宿主在 GandiClientBridge.sourceReadOnly 里说这一份是不是。所有把作品内容交给浏览器下载的地方
 * 开头都过一次 `allowTakeOut()`；入口能藏的（文件菜单、右键菜单）也藏起来，免得点了才被拦。
 */
import {clientBridge} from './mode';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';

/** 这份作品是不是只开放查看源码。 */
export const isSourceReadOnly = (): boolean => Boolean(clientBridge()?.sourceReadOnly);

/**
 * 能不能把作品里的东西带出去（下载、导出、打包、放进背包、给 CLI）。不能时顺带提示一句。
 * @returns 可以就是 true。
 */
export const allowTakeOut = (): boolean => {
    if (!isSourceReadOnly()) {
        return true;
    }
    toast.error(t('这个作品只开放查看源码，不能保存到本机或导出'));
    return false;
};
