import {toast} from '@/ui/toast';

/**
 * 「你改的引擎代码没生效」—— 在浏览器里说一声。
 *
 * 配套的是 `vite-plugin-engine-stale.ts`：它盯着 scratch-vm / scratch-render /
 * scratch-paint 的源码，一有改动就发这条消息过来。原因见那个文件的注释，一句话是
 * 这几个包走 `optimizeDeps` 预打包，改了源码而不重起 dev server，页面会**一声不吭地**
 * 继续跑旧副本。
 *
 * 提示只在开发服务器上出现（`import.meta.hot` 在构建产物里是 undefined，
 * 整段会被摇掉）。不自动重起：重新预打包要重起整个 server，正在编辑的作品会没。
 */

interface StalePayload {
    pkg: string;
    file: string;
    how: string;
}

/** 同一个包只说一次，免得存一次文件弹一个。 */
const told = new Set<string>();

export const installEngineStaleNotice = (): void => {
    if (!import.meta.hot) {
        return;
    }
    import.meta.hot.on('gandi:engine-stale', (data: StalePayload) => {
        if (!data || told.has(data.pkg)) {
            return;
        }
        told.add(data.pkg);
        toast.warn(
            `${data.pkg} 改了，但页面跑的还是旧的一份 —— 停掉 dev server 再 ${data.how}`,
            {life: 12000}
        );
    });
};
