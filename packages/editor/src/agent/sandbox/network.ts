/**
 * 沙箱脚本的联网：默认不许，逐次问用户。
 *
 * - 只许 https；地址不能是本机、局域网、链路本地、云元数据这些（按主机名 / 字面 IP 判断，
 *   浏览器拿不到 DNS 结果，所以名字解析到内网的情况由浏览器自己的私有网络访问限制兜底）；
 * - 不带 Cookie、不带登录态（credentials: 'omit'）、不跟随重定向到别处（redirect: 'manual' 之外的只认同源）；
 * - 每次运行按「主机 + 方法」问一次，用户允许的只在这次运行里有效；GET / HEAD 以外的每个请求都单独问；
 * - 请求次数、响应大小、超时都有上限。
 */
import {FileError} from '../virtualFiles';

export interface NetRequest {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    /** 返回 text（默认）/ json / base64 */
    as?: 'text' | 'json' | 'base64';
    /** 给用户看的用途说明 */
    purpose?: string;
}

export interface NetLimits {
    requests: number;
    responseBytes: number;
    timeoutMs: number;
}

export const DEFAULT_NET_LIMITS: NetLimits = {requests: 20, responseBytes: 5 * 1024 * 1024, timeoutMs: 15000};

/** 问用户：返回 true 允许 */
export type Approve = (request: {host: string; method: string; url: string; purpose?: string; script: string}) =>
    Promise<boolean>;

const PRIVATE_V4 = [
    /^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
    /^192\.0\.0\./, /^198\.1[89]\./, /^22[4-9]\./, /^2[3-5]\d\./
];

/** 这个主机能不能连（不能返回原因） */
export const blockedHost = (host: string): string | null => {
    const name = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!name) return 'empty host';
    if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name.endsWith('.internal') ||
        name.endsWith('.lan') || name.endsWith('.home.arpa')) return 'local network name';
    if (name === 'metadata.google.internal' || name === 'metadata') return 'cloud metadata';
    if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) {
        if (PRIVATE_V4.some(pattern => pattern.test(name))) return 'private or reserved IPv4';
        return null;
    }
    // 纯数字、十六进制之类的奇怪 IPv4 写法（http://2130706433/）
    if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/.test(name)) return 'numeric host';
    if (name.includes(':')) {
        if (name === '::' || name === '::1' || /^fe[89ab]/.test(name) || /^f[cd]/.test(name) || /^::ffff:/.test(name) ||
            /^ff/.test(name)) return 'private or reserved IPv6';
        return null;
    }
    if (!name.includes('.')) return 'single-label host';
    return null;
};

export class NetGate {
    private count = 0;
    private readonly allowed = new Set<string>();
    private readonly denied = new Set<string>();
    constructor(private readonly approve: Approve, private readonly script: string,
        private readonly limits: NetLimits = DEFAULT_NET_LIMITS, private readonly fetcher: typeof fetch = fetch,
        private readonly operation?: {check(): void; signal: AbortSignal}) {}

    async request(raw: unknown): Promise<unknown> {
        this.operation?.check();
        const request = (raw ?? {}) as NetRequest;
        if (typeof request.url !== 'string') throw new FileError('E_NET', 'net.request needs {url}');
        let url: URL;
        try { url = new URL(request.url); } catch { throw new FileError('E_NET', `Invalid URL: ${request.url}`); }
        if (url.protocol !== 'https:') throw new FileError('E_NET_DENIED', 'Only https:// URLs are allowed');
        if (url.username || url.password) throw new FileError('E_NET_DENIED', 'URLs with credentials are not allowed');
        if (url.port && url.port !== '443') throw new FileError('E_NET_DENIED', 'Only the default HTTPS port is allowed');
        const reason = blockedHost(url.hostname);
        if (reason) throw new FileError('E_NET_DENIED', `Host not allowed (${reason}): ${url.hostname}`);
        if (url.origin === location.origin) throw new FileError('E_NET_DENIED', 'The editor\'s own server is not reachable from scripts');
        const method = String(request.method ?? 'GET').toUpperCase();
        if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method)) throw new FileError('E_NET', `Unsupported method ${method}`);
        if (++this.count > this.limits.requests) throw new FileError('E_LIMIT', `More than ${this.limits.requests} requests`);
        // GET / HEAD：同一主机问一次；会改外面东西的方法：每个请求都问
        const key = `${method === 'HEAD' ? 'GET' : method} ${url.host}`;
        const safe = method === 'GET' || method === 'HEAD';
        if (this.denied.has(key)) throw new FileError('E_NET_DENIED', `User denied ${method} ${url.host}`);
        if (!safe || !this.allowed.has(key)) {
            const ok = await this.approve({host: url.host, method, url: url.href, purpose: request.purpose,
                script: this.script});
            if (!ok) {
                this.denied.add(key);
                throw new FileError('E_NET_DENIED', `User denied ${method} ${url.host}`);
            }
            if (safe) this.allowed.add(key);
        }
        this.operation?.check();
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(request.headers ?? {})) {
            // 凭据类的头一律不带
            if (/^(cookie|authorization|proxy-authorization)$/i.test(name)) continue;
            headers[name] = String(value);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.limits.timeoutMs);
        const cancel = (): void => { controller.abort(); };
        this.operation?.signal.addEventListener('abort', cancel, {once: true});
        controller.signal.addEventListener('abort', () => this.operation?.signal.removeEventListener('abort', cancel), {once: true});
        let response: Response;
        try {
            response = await this.fetcher(url.href, {method, headers, body: safe ? undefined : request.body,
                credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer', signal: controller.signal,
                cache: 'no-store'});
        } catch (error) {
            clearTimeout(timer);
            this.operation?.signal.removeEventListener('abort', cancel);
            const aborted = (error as Error)?.name === 'AbortError';
            // 浏览器里跨域被拦、连不上都会走到这里，fetch 不给细节
            throw new FileError(aborted ? 'E_TIMEOUT' : 'E_NET',
                aborted ? `Request timed out after ${this.limits.timeoutMs} ms` :
                    `Request failed (network error or the site does not allow cross-origin requests): ${url.host}`);
        }
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
            clearTimeout(timer);
            this.operation?.signal.removeEventListener('abort', cancel);
            throw new FileError('E_NET_REDIRECT', `Redirects are not followed (${response.status}); request the final URL`);
        }
        const reader = response.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
            while (reader) {
                const {done, value} = await reader.read();
                if (done) break;
                size += value.length;
                if (size > this.limits.responseBytes) {
                    await reader.cancel();
                    throw new FileError('E_LIMIT', `Response exceeds ${this.limits.responseBytes} bytes`);
                }
                chunks.push(value);
            }
        } finally {
            clearTimeout(timer);
            this.operation?.signal.removeEventListener('abort', cancel);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const text = request.as === 'base64' ? null : new TextDecoder().decode(bytes);
        let body: unknown;
        if (request.as === 'base64') {
            let binary = '';
            for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
            body = btoa(binary);
        } else if (request.as === 'json') {
            try { body = JSON.parse(text!); } catch { throw new FileError('E_NET', 'Response is not JSON'); }
        } else body = text;
        return {status: response.status, ok: response.ok, headers: Object.fromEntries(response.headers.entries()),
            body, bytes: size};
    }
}
