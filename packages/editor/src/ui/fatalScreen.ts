/**
 * 编辑器起不来时的那一页：说清楚是浏览器 / 网络的事还是编辑器的事，下一步该做什么。
 *
 * @i18n-ignore-file 起不来时语言包可能还没到，中英两份文案写死在这里。
 *
 * 只用 DOM 和行内样式：出事的时候 React 可能还没挂上（引擎在模块顶层就建渲染器，WebGL 拿不到
 * 时 import 就抛了），样式表、语言包也可能没到。所以文案中英两份写死在这里，不走 t()。
 * 挂上以后编辑器内部的错由 history/Recovery 的 AppBoundary 接，那一页能存版本、能下载；这里只管
 * 「连编辑器都没起来」的情况，以及起来之后渲染器整个用不了这一种。
 */

type Kind = 'webgl' | 'network' | 'memory' | 'unknown';

interface Copy {
    title: string;
    body: string;
    steps: string[];
}

const zh = (): boolean => {
    try {
        // 界面语言存在设置里（settings.ts 的 gandi3.settings.locale）
        const saved = JSON.parse(localStorage.getItem('gandi3.settings') || '{}')?.locale;
        if (typeof saved === 'string' && saved) return saved.toLowerCase().startsWith('zh');
    } catch { /* 读不了就看浏览器 */ }
    return (navigator.language || 'zh').toLowerCase().startsWith('zh');
};

const COPY: Record<Kind, {zh: Copy; en: Copy}> = {
    webgl: {
        zh: {
            title: '浏览器暂时不能使用显卡',
            body: 'Turbo-IDE G3 Advanced Studio 的舞台需要 WebGL，但浏览器现在拿不到它。这通常是浏览器在显卡出过几次问题后暂时停用了硬件加速，不是作品或编辑器坏了。',
            steps: [
                '完全关闭浏览器（所有窗口），再重新打开这个页面。',
                '还不行：在浏览器设置里打开「使用硬件加速」，或更新显卡驱动。',
                '在地址栏打开 chrome://gpu（Edge 是 edge://gpu），看 WebGL 是不是 Disabled。'
            ]
        },
        en: {
            title: 'The browser can\'t use the graphics card right now',
            body: 'Turbo-IDE G3 Advanced Studio needs WebGL for the stage, and the browser isn\'t providing it. Browsers usually turn it off for a while after the graphics driver has had problems. Your projects and the editor are fine.',
            steps: [
                'Quit the browser completely (all windows) and open this page again.',
                'If that doesn\'t help, turn on "Use hardware acceleration" in the browser settings, or update the graphics driver.',
                'Open chrome://gpu (edge://gpu in Edge) and check whether WebGL is Disabled.'
            ]
        }
    },
    network: {
        zh: {
            title: '编辑器没有下载完整',
            body: '有一部分编辑器文件没能加载，多半是网络中断，或者编辑器刚更新、浏览器里还留着旧文件。',
            steps: ['检查网络后刷新页面。', '还不行：按 Ctrl + F5 强制刷新。', '用了加速器或代理的，换一条线路或暂时关掉再试。']
        },
        en: {
            title: 'The editor didn\'t finish downloading',
            body: 'Some editor files failed to load, usually because the connection dropped or the editor was just updated and the browser still has old files.',
            steps: ['Check your connection and reload.', 'If that doesn\'t help, press Ctrl + F5 to force a reload.', 'If you use a VPN or proxy, try without it.']
        }
    },
    memory: {
        zh: {
            title: '内存不够了',
            body: '浏览器没有足够的内存来打开编辑器或这个作品。',
            steps: ['关掉不用的标签页和程序后刷新页面。', '作品很大的话，换一台内存更大的电脑打开。']
        },
        en: {
            title: 'Out of memory',
            body: 'The browser doesn\'t have enough memory to open the editor or this project.',
            steps: ['Close tabs and programs you don\'t need, then reload.', 'For a very large project, try a computer with more memory.']
        }
    },
    unknown: {
        zh: {
            title: '编辑器没能启动',
            body: '启动时遇到了一个意外错误。刷新页面通常就能解决；如果一直出现，请把下面的错误信息发给我们。',
            steps: ['刷新页面。', '还不行：完全关闭浏览器后重新打开。']
        },
        en: {
            title: 'The editor couldn\'t start',
            body: 'Something unexpected went wrong while starting. Reloading usually fixes it. If it keeps happening, send us the error below.',
            steps: ['Reload the page.', 'If that doesn\'t help, quit the browser completely and open it again.']
        }
    }
};

/** 按错误认出是哪一类。 */
export const classifyFatal = (error: unknown): Kind => {
    const text = String((error as {message?: string})?.message ?? error ?? '');
    const name = String((error as {name?: string})?.name ?? '');
    if (/webgl|graphics context|getContext/i.test(text)) return 'webgl';
    if (/out of memory|allocation failed|Array buffer allocation|RangeError: Invalid array length/i.test(text)) {
        return 'memory';
    }
    if (name === 'ChunkLoadError' ||
        /dynamically imported module|Failed to fetch|Importing a module script failed|error loading dynamically|Loading chunk|NetworkError/i
            .test(text)) {
        return 'network';
    }
    return 'unknown';
};

/** 这个错误是不是「编辑器再也跑不下去」那一类（起来之后的未捕获错误里，只有这几类值得整页提示）。 */
export const isFatalAfterBoot = (error: unknown): boolean => {
    const kind = classifyFatal(error);
    return kind === 'webgl' || kind === 'network';
};

let shown = false;

/**
 * 把整页换成说明。重复调用只显示第一次的那个原因（后面的多半是它引起的连锁错误）。
 * @param error 错误。
 * @param host 盖在哪里；不给就盖整个页面。
 */
export const showFatal = (error: unknown, host?: HTMLElement | null): void => {
    if (shown) return;
    shown = true;
    const kind = classifyFatal(error);
    const copy = COPY[kind][zh() ? 'zh' : 'en'];
    const dark = (() => {
        try {
            return localStorage.getItem('gandi3.theme') !== 'light';
        } catch {
            return true;
        }
    })();
    const fg = dark ? '#e6e8eb' : '#262b33';
    const dim = dark ? '#9aa1ab' : '#5b6370';
    const bg = dark ? '#16191f' : '#eef1f4';
    const card = dark ? '#1f232b' : '#ffffff';
    const line = dark ? '#2c313b' : '#d7dde4';

    const page = document.createElement('div');
    page.setAttribute('role', 'alert');
    page.setAttribute('data-gandi-fatal', kind);
    page.style.cssText = `position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;` +
        `padding:24px;background:${bg};color:${fg};font:14px/1.6 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;`;
    const box = document.createElement('div');
    box.style.cssText = `max-width:520px;width:100%;padding:28px 28px 22px;background:${card};border:1px solid ${line};border-radius:12px;`;
    const h = document.createElement('h1');
    h.textContent = copy.title;
    h.style.cssText = 'margin:0 0 10px;font-size:18px;font-weight:600;';
    const p = document.createElement('p');
    p.textContent = copy.body;
    p.style.cssText = `margin:0 0 14px;color:${dim};`;
    const ol = document.createElement('ol');
    ol.style.cssText = 'margin:0 0 18px;padding-left:20px;';
    for (const step of copy.steps) {
        const li = document.createElement('li');
        li.textContent = step;
        li.style.cssText = 'margin:2px 0;';
        ol.appendChild(li);
    }
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = zh() ? '刷新页面' : 'Reload';
    reload.style.cssText = `padding:7px 16px;border:0;border-radius:8px;background:#3d7eff;color:#fff;font:inherit;cursor:pointer;`;
    reload.onclick = () => window.location.reload();
    const more = document.createElement('button');
    more.type = 'button';
    more.textContent = zh() ? '错误信息' : 'Error details';
    more.style.cssText = `padding:7px 12px;border:1px solid ${line};border-radius:8px;background:transparent;color:${dim};font:inherit;cursor:pointer;`;
    const pre = document.createElement('pre');
    pre.style.cssText = `display:none;margin:14px 0 0;padding:10px;max-height:180px;overflow:auto;white-space:pre-wrap;` +
        `word-break:break-all;font:12px/1.5 ui-monospace,Consolas,monospace;color:${dim};background:${bg};border-radius:8px;`;
    const err = error as {stack?: string; message?: string};
    pre.textContent = String(err?.stack || err?.message || error);
    more.onclick = () => {
        pre.style.display = pre.style.display === 'none' ? 'block' : 'none';
    };
    row.append(reload, more);
    box.append(h, p, ol, row, pre);
    page.appendChild(box);
    (host ?? document.body).appendChild(page);
    // eslint-disable-next-line no-console
    console.error('[gandi3] 编辑器起不来：', kind, error);
};

/**
 * 启动期间：未捕获的错误、被拒绝的 Promise 都当致命错误。起来以后只拦 WebGL / 文件加载这两类
 * （其余的由各面板的错误边界和 AppBoundary 管，不能因为一个扩展抛了错就整页盖住）。
 * @returns 启动完成时调用，切到「起来以后」的规则。
 */
export const installFatalCatch = (): (() => void) => {
    let booting = true;
    const onError = (event: ErrorEvent): void => {
        const error = event.error ?? event.message;
        if (booting || isFatalAfterBoot(error)) showFatal(error);
    };
    const onRejection = (event: PromiseRejectionEvent): void => {
        if (booting || isFatalAfterBoot(event.reason)) showFatal(event.reason);
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    // vite 动态 import 的预加载失败（换版本后旧文件 404）
    window.addEventListener('vite:preloadError', ((event: Event & {payload?: unknown}) => {
        showFatal(event.payload ?? new Error('Failed to fetch dynamically imported module'));
    }) as EventListener);
    return () => {
        booting = false;
    };
};
