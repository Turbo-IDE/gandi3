import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createEditorViteConfig} from '../editor/vite.config';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));

export default createEditorViteConfig({
    hostBootstrapPath: path.resolve(desktopDir, 'src', 'hostBootstrap.ts'),
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    clearScreen: false,
    extraFsAllow: [desktopDir],
    extraAliases: {
        '/@gandi-desktop': desktopDir
    },
    // 窗口按钮不等编辑器本体：启动画面那几秒也要能关、能拖（见 src/windowChrome.ts）。
    earlyScripts: ['/@gandi-desktop/src/windowChromeEntry.ts'],
    extraHtmlEntries: {
        launcher: path.resolve(desktopDir, 'launcher.html')
    },
    cacheDir: path.resolve(desktopDir, 'node_modules', '.vite'),
    outDir: path.resolve(desktopDir, 'dist')
});
