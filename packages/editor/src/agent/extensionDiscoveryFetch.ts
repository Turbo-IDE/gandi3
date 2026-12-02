/** Bounded text-only discovery transport. It never imports, evaluates or installs fetched scripts. */
export const DISCOVERY_FETCH_LIMITS = {fileBytes: 2 * 1024 * 1024, cacheBytes: 12 * 1024 * 1024,
    cacheEntries: 24, cacheMs: 5 * 60 * 1000, timeoutMs: 8000};
const cache = new Map<string, {text: string; bytes: number; expires: number}>();
let retainedBytes = 0;
export const discoveryURL = (input: string, parent?: string): string => {
    const url = new URL(input, parent);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Unsupported discovery URL');
    if (parent) {
        const base = new URL(parent);
        // Catalogue-controlled links cannot redirect a readonly query to arbitrary network hosts.
        if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1))) {
            throw new Error('Discovery asset is outside the configured service directory');
        }
    }
    return url.href;
};
export const publicDiscoveryURL = (input: string): string => {
    try {const url = new URL(input); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.href;}
    catch {return 'invalid-service-url';}
};
export const fetchDiscoveryText = async (input: string, parent?: string, signal?: AbortSignal): Promise<string> => {
    const url = discoveryURL(input, parent);
    if (signal?.aborted) throw signal.reason ?? new Error('Discovery cancelled');
    const now = Date.now();
    for (const [key, item] of cache) if (item.expires <= now) {retainedBytes -= item.bytes; cache.delete(key);}
    const cached = cache.get(url);
    if (cached) return cached.text;
    const controller = new AbortController();
    const cancel = (): void => controller.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, {once: true});
    const timeout = setTimeout(() => controller.abort(new Error('Discovery fetch timed out')), DISCOVERY_FETCH_LIMITS.timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
        const response = await fetch(url, {signal: controller.signal, credentials: 'omit', redirect: 'error'});
        if (!response.ok) throw new Error(`Discovery HTTP ${response.status}`);
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > DISCOVERY_FETCH_LIMITS.fileBytes) throw new Error('Discovery source exceeds byte limit');
        if (!response.body) throw new Error('Discovery response has no bounded readable body');
        reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8', {fatal: true});
        let bytes = 0; let text = '';
        for (;;) {
            const part = await reader.read();
            if (part.done) break;
            bytes += part.value.byteLength;
            if (bytes > DISCOVERY_FETCH_LIMITS.fileBytes) throw new Error('Discovery source exceeds byte limit');
            text += decoder.decode(part.value, {stream: true});
        }
        text += decoder.decode();
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Discovery cancelled');
        // Reject common interception pages, but source extraction itself remains fail-closed.
        if (/^\s*(?:<!doctype\s+html|<html)/i.test(text)) throw new Error('Discovery source is HTML, not a catalogue');
        while (cache.size >= DISCOVERY_FETCH_LIMITS.cacheEntries || retainedBytes + bytes > DISCOVERY_FETCH_LIMITS.cacheBytes) {
            const first = cache.entries().next().value;
            if (!first) break;
            retainedBytes -= first[1].bytes; cache.delete(first[0]);
        }
        cache.set(url, {text, bytes, expires: Date.now() + DISCOVERY_FETCH_LIMITS.cacheMs}); retainedBytes += bytes;
        return text;
    } finally {
        clearTimeout(timeout); signal?.removeEventListener('abort', cancel);
        try {await reader?.cancel();} catch { /* Do not mask the primary bounded-fetch outcome. */ }
    }
};
