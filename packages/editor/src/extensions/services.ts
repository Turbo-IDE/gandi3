import {t} from '@/i18n';
/**
 * Where the editor looks for extensions it does not carry itself.
 *
 * Gandi's official extensions are not files in this repository: they are a
 * JavaScript bundle -- an "extension service" -- that the VM loads as a script
 * and which registers everything it offers. Hundreds of extensions arrive from
 * one URL, and a project refers to them by bare id (`box2d`, `layerManager`)
 * with no URL of its own to fall back on.
 *
 * Which matters most when opening a project. The VM resolves each id against
 * the extensions it already knows, and a bare id it has never heard of is a
 * hard failure: `Extension not found: WitCatIndexedDB`, and *nothing* loads --
 * not the sprites, not the costumes, not the rest of the extensions. So the
 * service has to be in place before a project is deserialised, not merely by
 * the time somebody opens the extension library.
 *
 * The deployment names a service through the host page or
 * `VITE_GANDI_EXTENSION_SERVICES` (see config/site.ts); with neither, the
 * editor falls back to its bundled mirror (public/extensions-service/).
 * Only when even that is unavailable does a project that names an official
 * extension by bare id open with the extension recorded as missing and its
 * blocks kept as placeholders.
 */

import {extensionServiceURLs} from '@/config/site';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const serviceURLs = (): string[] => extensionServiceURLs();

/** The fetch, kept so that asking twice does not fetch twice. */
let pending: Promise<void> | null = null;

/**
 * Make sure the VM knows about the official extensions.
 *
 * Idempotent, and never rejects: an editor that cannot reach the service is an
 * editor without Gandi's extensions, which is a smaller problem than an editor
 * that will not open a project.
 */
/**
 * The bundled mirror's bootstrap rewrites its webpack public path to read
 * this global (see scripts/sync-extension-service.mjs): the VM executes the
 * fetched source through `new Function`, so there is no script element to
 * derive the mirror's own base URL from inside the bundle. Set it to the
 * mirror directory before the service loads. An externally configured
 * (unpatched) service URL must NOT set it -- that bundle carries its own
 * literal public path.
 */
export const EXTENSION_SERVICE_BASE_GLOBAL = '__TURBO_EXT_SERVICE_BASE__';

const injectMirrorBase = (urls: string[]): void => {
    if (typeof window === 'undefined') {
        return;
    }
    const mirror = urls.find(url => /(?:^|\/)extensions-service\/main\.js(?:[?#].*)?$/.test(url));
    if (!mirror) {
        return;
    }
    let base: string;
    try {
        const url = new URL(mirror);
        base = `${url.origin}${url.pathname.slice(0, url.pathname.length - 'main.js'.length)}`;
    } catch {
        return;
    }
    (window as unknown as Record<string, unknown>)[EXTENSION_SERVICE_BASE_GLOBAL] = base;
};

export const loadExtensionServices = (manager: Any): Promise<void> => {
    if (pending) {
        return pending;
    }
    const configured = serviceURLs();
    injectMirrorBase(configured);
    const current = manager?.getGandiExternalExtensionServices?.() ?? [];
    if (current.join(',') !== configured.join(',')) {
        manager?.setGandiExternalExtensionServices?.(configured);
    }
    // Setting them does not fetch them; this does.
    pending = Promise.resolve(manager?.loadGandiExternalExtensionServers?.())
        .then(() => undefined)
        .catch(() => {
            // Let the next caller try again -- the network may come back.
            pending = null;
        });
    return pending;
};

/**
 * Why the services could not be loaded, in words a user can act on.
 *
 * The script loader only knows that the module failed; it cannot see the
 * response. So ask for the file again with fetch and look at what comes back.
 * The case worth naming is a 200 that is a web page: nothing on the way to the
 * CDN is allowed to do that over HTTPS except something on the user's own side
 * -- a browser's "cloud acceleration" or VPN mode, an extension, a gateway that
 * installed its own certificate -- and "被拦截" points them there, where
 * "加载失败" would send them to clear the cache for nothing.
 */
export const describeServiceFailure = async (): Promise<string> => {
    const [url] = serviceURLs();
    if (!url) {
        return t('未配置');
    }
    try {
        const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}probe=${Date.now()}`, {
            mode: 'cors',
            cache: 'no-store'
        });
        const type = res.headers.get('content-type') ?? '';
        if (res.ok && /javascript|ecmascript/i.test(type)) {
            // It is there now -- the failure was transient, or the loader's.
            return t('加载失败');
        }
        if (res.ok) {
            return /html/i.test(type)
                ? t('请求被网络拦截，返回了网页')
                : t('返回的不是脚本（{type}）', {type: type || t('未知类型')});
        }
        return `HTTP ${res.status}`;
    } catch {
        return t('网络连接失败');
    }
};
