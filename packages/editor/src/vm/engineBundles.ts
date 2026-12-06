import {ENGINE_EXTENSIONS} from '@/extensions/catalogue';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/*
 * 引擎三件套（光照 / 粒子 / 物理）是跟着编辑器一起发的：永远装这份编辑器自己带的那个包。
 *
 * 作品、角色文件、协作房间里记的是「存档那一刻那台机器」的地址（`http://localhost:5173/engine/…`、
 * 另一个站点的 `/editor/engine/…`）。照着那个地址装，换个地方打开要么装不上、整套积木变成占位块，
 * 要么装上别处的旧包，和这份编辑器的界面、存档格式对不上。所以凡是指向引擎包的地址，一律换成自己的。
 *
 * 只写 id 不写地址的作品（生成器出的演示作品）本来就走 ccwApi 的 getExtensionURLById，不经过这里。
 */
const BUNDLE = /\/engine\/(gandi-(?:lighting|particles|physics|kamera)\.js)(?:[?#].*)?$/;

/**
 * 这个地址指的是不是别处的引擎包。
 * @param url 作品里记的扩展地址。
 * @returns 是的话给出这份编辑器自己的地址；不是引擎包、或者本来就是自己的，返回 null。
 */
export const ownEngineBundle = (url: unknown): string | null => {
    if (typeof url !== 'string') {
        return null;
    }
    const hit = BUNDLE.exec(url);
    if (!hit) {
        return null;
    }
    const mine = ENGINE_EXTENSIONS.find(entry => entry.extensionURL?.endsWith(`/${hit[1]}`))?.extensionURL;
    return mine && mine !== url ? mine : null;
};

/** 作品 JSON 里记的地址在装之前就换掉：VM 会把它原样并进 wildExtensions，再存回作品里。 */
const rewrite = (json: Any): void => {
    const urls = json?.extensionURLs;
    if (urls && typeof urls === 'object') {
        for (const [id, url] of Object.entries(urls)) {
            const mine = ownEngineBundle(url);
            if (mine) {
                urls[id] = mine;
            }
        }
    }
    const wild = json?.gandi?.wildExtensions;
    if (wild && typeof wild === 'object') {
        for (const record of Object.values(wild) as Any[]) {
            const mine = ownEngineBundle(record?.url);
            if (mine) {
                record.url = mine;
            }
        }
    }
};

/**
 * 装上去。两道：作品 JSON 进 VM 之前改一遍；真正去拉脚本的那一步再拦一遍
 * （角色文件、协作里别人装的扩展不经过 deserializeProject）。
 * @param vm 要装的那个 VM。
 */
export const installOwnEngineBundles = (vm: Any): void => {
    const manager = vm.extensionManager;
    const load = manager.loadExtensionURL.bind(manager);
    manager.loadExtensionURL = (url: unknown, ...rest: Any[]): Any => load(ownEngineBundle(url) ?? url, ...rest);
    const deserialize = vm.deserializeProject.bind(vm);
    vm.deserializeProject = (json: Any, ...rest: Any[]): Any => {
        try {
            rewrite(json);
        } catch (err) {
            // 改不成不能拦住作品打开：原样交给 VM
            console.warn('[引擎扩展] 地址没换成：', err);
        }
        return deserialize(json, ...rest);
    };
};
