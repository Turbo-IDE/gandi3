import path from 'node:path';
import type {Plugin, ViteDevServer} from 'vite';

/**
 * 引擎源码改了、而页面上跑的还是旧副本 —— 说出来。
 *
 * `scratch-vm` / `scratch-render` / `scratch-paint` 是 CommonJS，又住在
 * node_modules 外面，所以它们走的是 `optimizeDeps.include`：Vite 在启动时把它们
 * 预打包成一份 ESM 放进 `node_modules/.vite/deps`，此后页面加载的一直是那一份。
 * 编辑器自己的源码改一下就热更新了，改引擎却**什么都不会发生**，而且不报任何错 ——
 * 页面照常跑，跑的是上一次预打包的代码。
 *
 * 这一条在一天之内把四个人（含两个 agent）各坑了一次：改完 VM 去浏览器里验，
 * 看到的是改动前的行为，于是开始怀疑代码。所以这里把它变成一件说得出口的事：
 * 终端里打一条醒目的提示，同时给页面发一条自定义 HMR 消息，让编辑器自己弹个
 * toast（见 src/dev/engineStale.ts）—— 盯着浏览器的人才是需要知道的那个。
 *
 * 为什么不干脆自动重启：重新预打包要重起整个 dev server，正在编辑的作品会没；
 * 什么时候重起该由人来定。这里只负责让人知道。
 */

/** 提示里给出的那条命令。 */
const HOW = 'npx vite --force';

export const engineStaleWarning = (dirs: string[]): Plugin => {
    const roots = dirs.map(dir => path.resolve(dir));
    /** 已经说过的包，不必每存一次文件都喊一遍。 */
    const told = new Set<string>();

    const rootFor = (file: string): string | null =>
        roots.find(root => file.startsWith(root + path.sep)) ?? null;

    return {
        name: 'gandi-engine-stale',
        // 只在 dev server 上有意义：构建时这些包是正经打进产物的。
        apply: 'serve',
        configureServer (server: ViteDevServer) {
            // 这些目录在 root 外面，watcher 默认不看。
            roots.forEach(root => server.watcher.add(root));

            const onChange = (file: string): void => {
                const root = rootFor(path.resolve(file));
                if (!root) {
                    return;
                }
                const name = path.basename(root);
                const rel = path.relative(root, file).split(path.sep).join('/');
                if (told.has(name)) {
                    return;
                }
                told.add(name);
                server.config.logger.warn(
                    `\n  ⚠  ${name}/${rel} 改了，但页面上跑的还是预打包的那一份。\n` +
                    `     改动不会生效，也不会报错。要它生效：停掉再 ${HOW}\n`,
                    {timestamp: true}
                );
                server.ws.send({
                    type: 'custom',
                    event: 'gandi:engine-stale',
                    data: {pkg: name, file: rel, how: HOW}
                });
            };

            server.watcher.on('change', onChange);
            server.watcher.on('add', onChange);
        }
    };
};

export default engineStaleWarning;
