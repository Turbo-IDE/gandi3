/**
 * 「系统工具」这类扩展靠页面路径判断自己是不是在编辑器里：路径里有 `/gandi/` 或 `/creator/`
 * 一段就是编辑器（Gandi 2 的编辑器就挂在 `/gandi/` 下），「在编辑器中?」回 true、「运行环境」回 dev，
 * 否则 false / prod（#623）。Gandi 3 的独立编辑器在站点根或 `/editor/`，两者都不带这一段，
 * 所以开着编辑器时永远是 false / prod。
 *
 * 这里把地址栏的路径补上这一段（`/editor/` → `/editor/gandi/`）：服务器对 `/editor/` 下的任何
 * 路径都回同一份 index.html（nginx 的 try_files、vite 的 SPA 回退），静态资源走的是绝对基址，
 * 刷新、分享链接都照常能开。只在路径正好是基址时补，已经带这一段的、嵌入别人页面的不动。
 */

/** 扩展里用来认「编辑器」的那条正则（见系统工具的 is_see_inside）。 */
export const EDITOR_PATH = /\/(?:gandi|creator)(?:\/|$)/;

/** 路径正好是编辑器的基址时，返回补上 `gandi/` 的新路径；其余返回 null。 */
export const editorPathFor = (pathname: string, base: string): string | null => {
    if (EDITOR_PATH.test(pathname)) return null;
    const root = base.endsWith('/') ? base : `${base}/`;
    const bare = root.replace(/\/$/, '') || '/';
    if (pathname !== root && pathname !== bare) return null;
    return `${root}gandi/`;
};

export const markEditorPath = (): void => {
    try {
        const next = editorPathFor(window.location.pathname, import.meta.env.BASE_URL);
        if (next) {
            window.history.replaceState(window.history.state, '', next + window.location.search + window.location.hash);
        }
    } catch {
        // 地址栏改不了（沙箱 iframe 等）就保持原样，只是那个扩展认不出来。
    }
};
