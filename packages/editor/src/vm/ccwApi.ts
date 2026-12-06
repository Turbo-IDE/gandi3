/**
 * The host services Gandi's extensions expect to find.
 *
 * `runtime.ccwAPI` is how an extension asks the editor it is running in for
 * things the VM does not have: which project this is, who is logged in, where
 * the cloud services live.  On CCW's own site it is backed by CCW's servers.
 * The VM starts it as `{}` and leaves filling it to the host -- and 3.0 never
 * did, so the first extension to ask anything got
 *
 *     this.runtime.ccwAPI.getProjectUUID is not a function
 *
 * every frame it ran.  The project still opened; it just did not work.
 *
 * What is here is truthful rather than pretend. 3.0 has no accounts, no CCW
 * project ids and no cloud hosts, so those answer with nothing -- an extension
 * that checks gets a clear "no" and can degrade, which is what the better ones
 * already do ("CCW MMO: host is not provided, stop init"). What it must not do
 * is throw.
 *
 * The names are 2.0's, taken from the reference host it ships in
 * `src/playground/render-gui.jsx`; that is the closest thing to a written
 * contract these extensions have.
 */

import {ENGINE_EXTENSIONS} from '@/extensions/catalogue';
import {serviceURLs} from '@/extensions/services';
import {addOverlay, getCanvas, getContainer, removeOverlay} from '@/stage/stageOverlays';
import {clientBridge} from '@/client/mode';
import {registerProvider} from '@/datapanel/providers';

/** VM 自己调的几项：换掉它们等于让宿主决定装什么代码、拿到 VM，所以不给宿主改。 */
const CORE = new Set(['getExtensionURLById', 'getOnlineExtensionsConfig', 'getOpenVM', 'getGandiHost']);


// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** This editor's own id for the project, kept so it is the same next time. */
const projectUUID = (): string => {
    const KEY = 'gandi3.projectUUID';
    let id = window.localStorage.getItem(KEY);
    if (!id) {
        id = `gandi3-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
        window.localStorage.setItem(KEY, id);
    }
    return id;
};

const services = (vm?: Any): Record<string, Any> => {
    let fromHost: Record<string, Any> = {};
    try {
        fromHost = clientBridge()?.extensionServices?.() ?? {};
    } catch {
        fromHost = {};
    }
    const {fileSrc: _ignoredSrc, hosts: _ignoredHosts, ...sections} = fromHost;
    const own = ownServices();
    return {
        ...(vm ? fallbackSections(vm) : {}),
        ...sections,
        ...own,
        hosts: {...own.hosts, ...hostServers()}
    };
};

/*
 * 「成就与排行」这类扩展的展示积木：「显示排行榜 / 成就列表并暂停」会在 100ms 后把运行时暂停，
 * 暂停那一步不看宿主有没有实现。没有宿主面板（独立导出的作品、没有宿主的编辑器）时，如果什么都不做，
 * 作品就永远停在暂停里。所以宿主没有提供这一段时，给一个「立刻关掉」的兜底：等暂停落下之后发关闭事件，
 * 扩展收到后自己恢复运行并触发「界面关闭」。宿主提供了就完全用宿主的。
 */
const PANEL_CLOSE_DELAY_MS = 250;
const fallbackSections = (vm: Any): Record<string, Any> => {
    const closeSoon = (event: string) => () => {
        setTimeout(() => vm?.runtime?.emit?.(event), PANEL_CLOSE_DELAY_MS);
    };
    return {
        GandiAchievementAndLeaderboard: {
            api: {
                showLeaderboard: closeSoon('GANDI_EVENT_CLOSE_LEADERBOARD'),
                showAchievementList: closeSoon('GANDI_EVENT_CLOSE_ACHIEVEMENT')
            }
        }
    };
};
/** 宿主给的服务地址：只收字符串名对应的 http(s)/ws(s) 地址，其余丢掉。 */
const hostServers = (): Record<string, string> => {
    let raw: Record<string, unknown> = {};
    try {
        raw = clientBridge()?.extensionHosts?.() ?? {};
    } catch {
        raw = {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
        if (typeof value === 'string' && /^(https?|wss?):\/\/[^\s]+$/i.test(value)) out[key] = value;
    }
    return out;
};

const ownServices = (): Record<string, Any> => ({
    // Where the official extensions come from; the same list the loader uses.
    fileSrc: serviceURLs()[0],
    /*
     * Empty on purpose.  These are CCW's cloud database and multiplayer
     * servers, and 3.0 is not CCW: naming somebody else's host here would
     * point a stranger's project at a stranger's server.  Extensions that
     * need one check and say so.
     *
     * 只有一项是自己的：独立编辑器（没有宿主）的翻译扩展走本站的同源转发 /api/translate/
     * （nginx 转到 Scratch 的翻译服务，开发服务器在 vite.config 里转）。Scratch 的服务只许
     * scratch.mit.edu 跨域，直连会被浏览器拦下，积木就原样返回输入的文字。嵌在别人页面里时
     * 那个站点上没有这条转发，翻译服务由宿主给（hosts.translate）。
     */
    hosts: clientBridge() ? {} : {scratchTranslate: `${window.location.origin}/api/translate/`}
});

const asked = new Set<string>();

export const makeCcwAPI = (vm: Any): Record<string, Any> => {
    const api: Record<string, Any> = {
        // -- what the VM itself calls ------------------------------------
        /*
         * The extension services are loaded before any project is, so an id
         * that is still unknown by now is one this editor does not have --
         * except the bundled engine extensions (光照 / 粒子 / 物理 / G-Kamera), which ship with the
         * editor itself under public/engine/ and so are in no service: a
         * project that uses one only names its id. Anything else answers
         * nothing, which lets the loader record it as missing (no longer
         * fatal); 2.0's fallback here is a `prompt()` per extension, which for
         * a project like this would be forty dialogs.
         */
        getExtensionURLById: (id: string) =>
            Promise.resolve(ENGINE_EXTENSIONS.find(entry => entry.id === id)?.extensionURL ?? null),
        getOnlineExtensionsConfig: () => services(vm),
        getOpenVM: () => ({runtime: vm.runtime}),

        /*
         * -- 3.0 自己的东西 ------------------------------------------------
         *
         * 这一条是 `Scratch.gandi` 的来源（VM 那边是
         * scratch-vm/src/extension-support/gandi-host.js）。扩展不直接调它，调的
         * 是 `Scratch.gandi.isGandi3` / `Scratch.gandi.stage.addOverlay()`。
         *
         * **必须同步返回一个普通对象。** 上面那个 Proxy 会给不认识的名字回一个
         * 返回 Promise 的函数，VM 那边正是靠「返回的是不是 thenable」来分辨
         * 「宿主实现了」和「宿主没有」的。
         */
        getGandiHost: () => ({
            isGandi3: true,
            stage: {getCanvas, getContainer, addOverlay, removeOverlay},
            // 数据面板的开放接口，见 src/datapanel/providers.ts
            data: {registerProvider}
        }),

        // -- what extensions call ----------------------------------------
        getProjectUUID: projectUUID,
        getProjectSb3Id: () => null,
        getUserInfo: () => Promise.resolve(null),
        getDeviceType: () => Promise.resolve(
            // Several extensions lay themselves out differently on a phone.
            navigator.maxTouchPoints > 0 ? 'Mobile' : 'PC'
        ),
        isLiked: () => Promise.resolve(false),
        isMyFans: () => Promise.resolve(false),
        getCoinCount: () => Promise.resolve(0),
        setAvatar: () => Promise.resolve(false),
        showShare: () => Promise.resolve(),
        redirect: () => Promise.resolve(false),
        sendPlayEventCode: () => undefined
    };

    /*
     * Anything else answers "nothing", once complainingly.
     *
     * There is no list of what an extension may ask for -- they are written
     * against whatever CCW's host happened to offer that year -- so a name
     * nobody here has heard of is normal, and a TypeError in the middle of a
     * running project is not a useful way to say so.  The warning makes it
     * findable; the resolved promise keeps the project running.
     */
    return new Proxy(api, {
        get: (target, prop: string) => {
            const api = clientBridge()?.extensionApi;
            // 只认宿主对象自己的属性，不碰原型链和 then（Proxy 被 await 时会来问 then）。
            const fromHost = typeof prop === 'string' && prop !== 'then' && !CORE.has(prop) && api &&
                Object.prototype.hasOwnProperty.call(api, prop) ? api[prop] : undefined;
            if (typeof fromHost === 'function') {
                return fromHost;
            }
            if (prop in target) {
                return target[prop];
            }
            if (typeof prop !== 'string' || prop === 'then') {
                return undefined;
            }
            return (...args: Any[]) => {
                if (!asked.has(prop)) {
                    asked.add(prop);
                    // eslint-disable-next-line no-console
                    console.warn(`扩展要了 ccwAPI.${prop}，这个编辑器没有`, args);
                }
                return Promise.resolve(undefined);
            };
        }
    });
};

/**
 * 「用户名」积木读的是 VM 的 `ioDevices.userData`，只有宿主知道是谁登录着，编辑器自己没有账号。
 * 宿主照 Gandi 2 的 ccwAPI 约定给 `getUserInfo() → {userName}` 时，取它的名字；没给、没登录、
 * 取不到都是空字符串（和原版 Scratch 没登录时一样）。参数 false：只问不弹登录框。
 */
export const hostUsername = async (): Promise<string> => {
    const api = clientBridge()?.extensionApi;
    const ask = api && Object.prototype.hasOwnProperty.call(api, 'getUserInfo') ? api.getUserInfo : undefined;
    if (typeof ask !== 'function') return '';
    try {
        const info = await ask(false) as {userName?: unknown; username?: unknown} | null | undefined;
        const name = info?.userName ?? info?.username;
        return typeof name === 'string' ? name : '';
    } catch {
        return '';
    }
};
