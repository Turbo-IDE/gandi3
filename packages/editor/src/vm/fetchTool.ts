/**
 * scratch-storage 取素材用的工具，换成浏览器自己的 fetch。
 *
 * scratch-storage 自带的两个工具（worker 里的 FetchWorkerTool、主线程的 FetchTool）底下都是 cross-fetch
 * 的 ponyfill：它不用浏览器的 fetch，自己拿 XMLHttpRequest 以 blob 方式收响应。几 MB 以上的文件
 * （实测 6 MB 左右起）这样收会在浏览器里报 net::ERR_FAILED，服务器明明回了 200 和完整的字节 ——
 * 于是大的声音、位图加载失败，被换成默认素材，原来的字节就此丢掉。原生 fetch 取同一个地址没有这个问题。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface GetRequest {
    url: string;
    [option: string]: unknown;
}

/*
 * 同时取素材的上限。
 *
 * VM 装作品时一次把所有造型、声音都要（sb3.js 里的 Promise.all）。几千个素材的作品一下子发几千个请求，
 * 浏览器会直接拒掉一部分（net::ERR_INSUFFICIENT_RESOURCES），被拒的造型换成问号占位图，用户再一保存，
 * 原来的造型就没了（#303）。排队发，同时最多这么多个。
 *
 * 素材站（m.ccw.site，EdgeOne CDN）走 HTTP/2，一条连接上能同时跑很多个请求，不受「每个域名 6 个」的限制，
 * 所以这个数决定的就是一次往返里能取多少个。实测（2026-11，801 个素材 30 MB、1751 个 47 MB 两个作品）：
 * 24 → 17 s / 28 s，64 → 16 s / 26 s，128 → 13 s / 19 s，256 和 128 差不多；不限时两千个请求里会失败三分之一。
 */
const MAX_IN_FLIGHT = 128;
/** 网络出错、服务器临时出错（5xx、429）时再试几次；404 不试，那是「这里没有」。 */
const RETRY_DELAYS_MS = [400, 1200, 3000];

let inFlight = 0;
const waiting: Array<() => void> = [];
const slot = (): Promise<void> => new Promise(resolve => {
    if (inFlight < MAX_IN_FLIGHT) {
        inFlight++;
        resolve();
    } else {
        waiting.push(resolve);
    }
});
const release = (): void => {
    const next = waiting.shift();
    if (next) {
        next();
    } else {
        inFlight--;
    }
};
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const retryable = (status: number): boolean => status === 429 || status >= 500;

const getOnce = (url: string, options: Record<string, unknown>): Promise<Uint8Array | null> =>
    fetch(url, {method: 'GET', ...options} as RequestInit).then(res => {
        if (res.ok) {
            return res.arrayBuffer().then(b => new Uint8Array(b));
        }
        // 404 是「这里没有，问下一个素材源」
        if (res.status === 404) {
            return null;
        }
        return Promise.reject(res.status);
    });

const getWithRetry = async (url: string, options: Record<string, unknown>): Promise<Uint8Array | null> => {
    const signal = options.signal as AbortSignal | undefined;
    for (let attempt = 0; ; attempt++) {
        await slot();
        let error: unknown;
        try {
            if (signal?.aborted) throw new DOMException('Prefetch canceled', 'AbortError');
            return await getOnce(url, options);
        } catch (err) {
            error = err;
        } finally {
            release();
        }
        // fetch 自己抛的（TypeError）是网络错误；数字是 HTTP 状态码；取消了就不再试
        const again = !signal?.aborted && (typeof error === 'number' ? retryable(error) : true);
        if (!again || attempt >= RETRY_DELAYS_MS.length) {
            throw error;
        }
        // 等着重试的时候不占名额：几个慢的不该把后面几百个堵住
        await wait(RETRY_DELAYS_MS[attempt]);
    }
};

/*
 * 预取：作品还在校验、反序列化（大作品要一秒多，这段时间网络是闲的）时就先把素材要起来，
 * VM 轮到它的时候直接接上这一次请求。见 vm/prefetch.ts。
 *
 * 一项一直留到这次装作品结束（`prefetchAssets` 返回的函数）：同一个素材被几个造型引用时，
 * 后来的也接得上。第一个拿到的是原来那份字节，后来的各拿一份拷贝 —— 字节会被存进各自的造型里。
 */
interface Prefetched {
    promise: Promise<Uint8Array | null>;
    taken: boolean;
    controller: AbortController;
}
const prefetched = new Map<string, Prefetched>();
/** 正在取、不是预取来的：同一个网址同时被要好几次时只取一次。 */
const running = new Map<string, Promise<Uint8Array | null>>();

const copyOf = (bytes: Uint8Array | null): Uint8Array | null => (bytes ? bytes.slice() : bytes);

/**
 * 先把这些网址取起来。返回的函数在这次装作品结束时调：没人来拿的作废（还没取完的就地取消），
 * 拿走了的照常取完。
 */
export const prefetchAssets = (urls: string[]): (() => void) => {
    const mine: string[] = [];
    for (const url of urls) {
        if (prefetched.has(url) || running.has(url)) continue;
        const controller = new AbortController();
        const promise = getWithRetry(url, {signal: controller.signal});
        // 没人来拿就没人 await：别让它变成「未处理的拒绝」
        promise.catch(() => undefined);
        prefetched.set(url, {promise, taken: false, controller});
        mine.push(url);
    }
    return () => {
        for (const url of mine) {
            const entry = prefetched.get(url);
            if (!entry) continue;
            prefetched.delete(url);
            if (!entry.taken) entry.controller.abort();
        }
    };
};

const nativeFetchTool = {
    isGetSupported: true,
    async get ({url, ...options}: GetRequest): Promise<Uint8Array | null> {
        const early = prefetched.get(url);
        if (early) {
            const first = !early.taken;
            early.taken = true;
            try {
                const bytes = await early.promise;
                return first ? bytes : copyOf(bytes);
            } catch {
                // 预取那一次（连重试）都失败了：照常再取一遍，和没有预取时一样
            }
        }
        const same = running.get(url);
        if (same) {
            return same.then(copyOf);
        }
        const request = getWithRetry(url, options);
        running.set(url, request);
        try {
            return await request;
        } finally {
            running.delete(url);
        }
    },
    isSendSupported: true,
    send ({url, withCredentials = false, ...options}: GetRequest & {withCredentials?: boolean}): Promise<string> {
        return fetch(url, {credentials: withCredentials ? 'include' : 'omit', ...options} as RequestInit)
            .then(res => (res.ok ? res.text() : Promise.reject(res.status)));
    }
};

/** 让 storage 的素材请求都走 {@link nativeFetchTool}。 */
export const useNativeFetch = (storage: Any): void => {
    const web = storage.webHelper;
    if (web) {
        web.assetTool = nativeFetchTool;
    }
};
