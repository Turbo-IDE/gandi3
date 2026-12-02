/*
 * 编辑器偏好跟着账号走：宿主给了 preferences（client/mode.ts）就把一组 localStorage 键存到宿主那里。
 *
 * 做法照 Gandi 2（useSettingRegister.js）：本机照旧是唯一的读写处，云端只是一份副本；两边各记一个
 * 「最后改动的时间」，谁新用谁。
 *
 * 云端那份要在编辑器模块求值之前落回 localStorage —— 设置、主题、顶栏偏好这些存储在 import 时就把
 * localStorage 读进了缓存，之后再写它们看不见。所以 syncPreferencesEarly 在嵌入入口里、动态 import
 * 编辑器本体之前跑，这个文件因此不能静态引任何会读偏好的模块（toast、i18n 都在后半段动态引）。
 * 来晚了（超时、中途登录、切号）就只写回本机，提示刷新后生效。
 *
 * 本机的改动靠包一层 Storage.prototype.setItem / removeItem 发现：偏好散在十几个模块里，
 * 逐个接线会漏，新加的键也只要进下面的名单。
 */
import type {GandiClientBridge, HostPreferences} from './mode';

/** 跟着账号走的键。只放「用户的选择」：布局、最近用过、这台机器的字体这类跟设备有关的不放。 */
const KEYS = new Set([
    'gandi3.settings',
    'gandi3.theme',
    'gandi3.themes',
    'gandi3.plugins',
    'gandi3.builtinPlugins',
    'gandi3.keymap',
    'gandi3.barPrefs',
    'gandi3.toolboxPrefs',
    'gandi3.paletteLayout',
    'gandi3.lint.rules',
    'gandi3.extensionFavorites',
    'gandi3.comments.noticeSound',
    'gandi3.restorePoints.minutes',
    'gandi3.layouts',
    'gandi3.presetLocks'
]);
/** 插件自己的设置（plugins/loader.ts 的 settingsKey）。 */
const PREFIXES = ['gandi3.plugin.'];

/** 同步状态，只在这台机器上。 */
const META = 'gandi3.prefsSync';
/** 一个键超过这么大就不带（主题里贴了大图的那种），整份也有上限。 */
const MAX_ITEM = 256 * 1024;
const MAX_TOTAL = 1024 * 1024;
const EARLY_WAIT_MS = 2500;
const UPLOAD_DELAY_MS = 1500;

export const isSyncedKey = (key: string): boolean =>
    KEYS.has(key) || PREFIXES.some(prefix => key.startsWith(prefix));

interface Doc {
    v: 1;
    app: 'gandi3';
    /** 最后一次改动的时间（毫秒）。 */
    updatedAt: number;
    items: Record<string, string>;
}

interface Meta {
    /** 本机这份偏好最后对的是哪个账号。 */
    account: string;
    /** 本机最后一次改动。 */
    changedAt: number;
    /** 最后一次和云端一致时的 changedAt。 */
    syncedAt: number;
}

const storage = (): Storage | null => {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
};

// 包之前的原版：同步自己写的东西不算「本机改动」。
const rawSet = Storage.prototype.setItem;
const rawRemove = Storage.prototype.removeItem;

const readMeta = (): Meta | null => {
    try {
        const parsed = JSON.parse(storage()?.getItem(META) || 'null');
        if (parsed && typeof parsed.account === 'string' && typeof parsed.changedAt === 'number' &&
            typeof parsed.syncedAt === 'number') return parsed;
    } catch {
        // 坏了就当没同步过
    }
    return null;
};

const writeMeta = (meta: Meta): void => {
    const store = storage();
    if (!store) return;
    try {
        rawSet.call(store, META, JSON.stringify(meta));
    } catch {
        // 记不住只是下次多对一遍
    }
};

const parseDoc = (text: string | null): Doc | null => {
    if (!text) return null;
    try {
        const doc = JSON.parse(text);
        if (doc?.v !== 1 || doc.app !== 'gandi3' || typeof doc.updatedAt !== 'number' ||
            !doc.items || typeof doc.items !== 'object') return null;
        const items: Record<string, string> = {};
        for (const [key, value] of Object.entries(doc.items)) {
            // 只认名单里的键：云端那份被改过也写不进别的地方
            if (isSyncedKey(key) && typeof value === 'string') items[key] = value;
        }
        return {v: 1, app: 'gandi3', updatedAt: doc.updatedAt, items};
    } catch {
        return null;
    }
};

const syncedKeys = (store: Storage): string[] => {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && isSyncedKey(key)) keys.push(key);
    }
    return keys;
};

const collect = (): Record<string, string> => {
    const store = storage();
    const items: Record<string, string> = {};
    if (!store) return items;
    let total = 0;
    // 小的先放：快满了的时候丢的是大主题，不是设置
    const entries = syncedKeys(store)
        .map(key => [key, store.getItem(key) ?? ''] as const)
        .filter(([, value]) => value.length <= MAX_ITEM)
        .sort((a, b) => a[1].length - b[1].length);
    for (const [key, value] of entries) {
        if (total + value.length > MAX_TOTAL) break;
        items[key] = value;
        total += value.length;
    }
    return items;
};

/** 云端那份整个换上来：云端没有的键删掉（回到默认），有的照写。 */
const applyDoc = (doc: Doc): void => {
    const store = storage();
    if (!store) return;
    for (const key of syncedKeys(store)) {
        if (!(key in doc.items)) rawRemove.call(store, key);
    }
    for (const [key, value] of Object.entries(doc.items)) {
        try {
            rawSet.call(store, key, value);
        } catch {
            // 本机满了：少一项总比整份不换好
        }
    }
};

type Outcome = 'applied' | 'upload' | 'same';

const reconcile = (account: string, text: string | null): Outcome => {
    const cloud = parseDoc(text);
    const meta = readMeta();
    const sameAccount = meta?.account === account;
    // 换了账号（或这台机器第一次对）：云端有就听云端的，本机那份是上一个人的
    if (cloud && (!sameAccount || cloud.updatedAt > (meta as Meta).changedAt)) {
        applyDoc(cloud);
        writeMeta({account, changedAt: cloud.updatedAt, syncedAt: cloud.updatedAt});
        return 'applied';
    }
    if (!sameAccount) {
        // 云端还没有：本机这份就是这个账号的第一份
        writeMeta({account, changedAt: Date.now(), syncedAt: 0});
        return 'upload';
    }
    if (!cloud || (meta as Meta).changedAt > (meta as Meta).syncedAt) return 'upload';
    return 'same';
};

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> =>
    Promise.race([promise, new Promise<typeof TIMEOUT>(resolve => window.setTimeout(() => resolve(TIMEOUT), ms))]);
const TIMEOUT = Symbol('timeout');

let early: {account: string; load: Promise<string | null>; outcome: Outcome | null} | null = null;

/**
 * 编辑器模块求值之前跑：云端那份更新就先写回本机。最多等 EARLY_WAIT_MS，等不到就先开编辑器，
 * 由 startPreferencesSync 接着等。
 */
export const syncPreferencesEarly = async (host: GandiClientBridge): Promise<void> => {
    const prefs = host.preferences;
    const account = prefs?.account();
    if (!prefs || !account) return;
    const load = prefs.load();
    early = {account, load, outcome: null};
    try {
        const text = await withTimeout(load, EARLY_WAIT_MS);
        if (text !== TIMEOUT && prefs.account() === account) early.outcome = reconcile(account, text);
    } catch {
        // 读不到：先用本机的，后半段也不会再试
    }
};

let started = false;

/** 编辑器挂上之后跑：接着等没等到的那份、盯着本机改动往上传、跟着换号。 */
export const startPreferencesSync = (host: GandiClientBridge): void => {
    const prefs: HostPreferences | undefined = host.preferences;
    if (!prefs || started) return;
    started = true;

    let account = prefs.account();
    let timer = 0;
    let queue: Promise<void> = Promise.resolve();
    // 云端那份还没对上之前不传：不然本机的旧东西会先盖掉云端的新东西
    let ready = false;

    const upload = (): void => {
        window.clearTimeout(timer);
        timer = 0;
        const who = account;
        if (!who || !ready) return;
        queue = queue.then(async () => {
            const meta = readMeta();
            if (prefs.account() !== who || meta?.account !== who || meta.changedAt <= meta.syncedAt) return;
            const doc: Doc = {v: 1, app: 'gandi3', updatedAt: meta.changedAt, items: collect()};
            try {
                await prefs.save(JSON.stringify(doc));
                const now = readMeta();
                if (now?.account === who) writeMeta({...now, syncedAt: Math.max(now.syncedAt, doc.updatedAt)});
            } catch (error) {
                // 没传上去：本机的照旧有效，下次改动或重新联网再传
                console.warn('[gandi3] 偏好没能存到云端', error);
            }
        });
    };
    const later = (): void => {
        window.clearTimeout(timer);
        timer = window.setTimeout(upload, UPLOAD_DELAY_MS);
    };

    const noticeApplied = async (): Promise<void> => {
        const [{toast}, {t}] = await Promise.all([import('@/ui/toast'), import('@/i18n')]);
        toast.info(t('已载入这个账号的云端设置，刷新页面后生效'), {
            life: 0,
            action: {label: t('刷新'), run: () => window.location.reload()}
        });
    };

    const settle = async (who: string, pending: Promise<string | null>): Promise<void> => {
        ready = false;
        let outcome: Outcome;
        try {
            const text = await pending;
            if (account !== who) return;
            outcome = reconcile(who, text);
        } catch {
            // 读不到云端：本机的改动先记着，下次换号或重开再对
            return;
        }
        if (account !== who) return;
        ready = true;
        if (outcome === 'applied') void noticeApplied();
        if (outcome === 'upload') later();
    };

    // 本机改了名单里的键：记下时间，过一会儿传上去
    const store = storage();
    if (store) {
        Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
            rawSet.call(this, key, value);
            if (this === store && isSyncedKey(key)) changed();
        };
        Storage.prototype.removeItem = function (this: Storage, key: string) {
            rawRemove.call(this, key);
            if (this === store && isSyncedKey(key)) changed();
        };
    }
    function changed(): void {
        if (!account) return;
        const meta = readMeta();
        if (meta?.account !== account) return;
        writeMeta({...meta, changedAt: Math.max(Date.now(), meta.changedAt + 1)});
        later();
    }

    if (account && early?.account === account && early.outcome) {
        ready = true;
        if (early.outcome === 'upload') later();
    } else if (account) {
        void settle(account, early?.account === account ? early.load.catch(() => prefs.load()) : prefs.load());
    }

    prefs.onAccountChanged?.(() => {
        const next = prefs.account();
        if (next === account) return;
        account = next;
        window.clearTimeout(timer);
        if (next) void settle(next, prefs.load());
        else ready = false;
    });
    window.addEventListener('online', () => {
        if (ready) upload();
    });
    // 关页面前把没传的那份发出去（来不来得及看浏览器）
    window.addEventListener('pagehide', () => {
        if (timer) upload();
    });
};
