// SPDX-License-Identifier: MIT
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mergeConfig, type ConfigEnv, type Plugin, type UserConfig} from 'vite';
import base from '../../../packages/editor/vite.config';

/**
 * 给浏览器验收用的开发服务器：**不监视文件、不热更新**。
 *
 * 普通开发服务器一看到文件落盘就整页刷新，验收脚本跑到一半上下文就没了，报的都是
 * 「Execution context was destroyed」这种和被测功能无关的错。这台服务器在脚本跑完之前纹丝不动。
 * 代价是改了编辑器源码要重启它才看得到。积木库产物不受影响：见下面的 freshBlocks。
 *
 *     pnpm --filter @gandi3/editor exec vite --config ../../tests/e2e/dev/vite.config.ts --port 5230 --strictPort
 *
 * 验一份没写回工作区的积木产物时，用 GANDI_BLOCKS_DIR 指过去（见 packages/editor/vite.config.ts）。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const editor = path.resolve(here, '..', '..', '..', 'packages', 'editor');

/** 这几个名字的文件每次请求都从磁盘现读。 */
const BLOCK_BUNDLES = /(blockly_compressed_vertical|blocks_compressed(_vertical)?|scratch_msgs|messages)\.js$/;

const freshBlocks = (): Plugin => ({
    name: 'gandi-probe-fresh-blocks',
    configureServer(server) {
        server.middlewares.use((req, _res, next) => {
            const url = (req.url || '').split('?')[0];
            if (url.startsWith('/@fs/') && BLOCK_BUNDLES.test(url)) {
                const file = decodeURIComponent(url.slice('/@fs/'.length));
                for (const mod of server.moduleGraph.getModulesByFile(file) ?? []) {
                    server.moduleGraph.invalidateModule(mod);
                }
            }
            next();
        });
    }
});

export default async (env: ConfigEnv): Promise<UserConfig> => {
    const resolved = typeof base === 'function' ? await base(env) : base;
    return mergeConfig(resolved, {
        root: editor,
        // 预打包缓存另放一份。这份配置跟 vite.config.ts 的指纹不一样，共用
        // node_modules/.vite 的话两边谁启动都要重打一遍依赖，把正开着的那台打断。
        cacheDir: process.env.GANDI_PROBE_CACHE_DIR ? path.resolve(process.env.GANDI_PROBE_CACHE_DIR) :
            path.resolve(editor, 'node_modules', '.vite-e2e'),
        plugins: [freshBlocks()],
        server: {
            hmr: false,
            watch: {ignored: ['**/*']}
        }
    });
};
