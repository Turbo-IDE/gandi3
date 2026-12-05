/**
 * 协作服务地址与邀请链接/邀请码的纯函数工具。
 * 与 DOM/浏览器环境解耦，方便桌面端、网页端和单测共同复用。
 */

/** 规范化 http(s) 地址（允许以 / 开头的站内路径）；非法时返回空串。 */
export const normalizeCollabUrl = (raw: string | null | undefined): string => {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        return trimmed.replace(/\/+$/, '');
    }
    try {
        const u = new URL(trimmed);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
        u.hash = '';
        u.search = '';
        return u.toString().replace(/\/+$/, '');
    } catch {
        return '';
    }
};

/** 判断协作服务地址与当前页面是否同源（决定是否能直接走同源站点 Cookie 登录）。 */
export const isSameOriginUrl = (targetUrl: string, currentHref: string): boolean => {
    try {
        const current = new URL(currentHref);
        if (current.protocol !== 'http:' && current.protocol !== 'https:') {
            return false;
        }
        const target = new URL(targetUrl, currentHref);
        return target.origin === current.origin;
    } catch {
        return false;
    }
};

/** 当前页面是否属于公开可分享的网页源（桌面端 Tauri / file:// / localhost 不能作为分享链接发给别人）。 */
export const isShareablePageOrigin = (currentHref: string): boolean => {
    try {
        const u = new URL(currentHref);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        const host = u.hostname.toLowerCase();
        if (host === 'tauri.localhost' || host.endsWith('.tauri.localhost')) return false;
        if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return false;
        return true;
    } catch {
        return false;
    }
};

export interface InviteShare {
    /** 完整的网页邀请链接（若无法构造公开链接则为 null，仅分享邀请码）。 */
    url: string | null;
    /** 纯邀请码（可在桌面端「通过邀请码加入」直接粘贴）。 */
    code: string;
}

/**
 * 构造可分享的邀请信息：
 *  1. 若配置了公开邀请前缀（VITE_GANDI_COLLAB_INVITE_BASE / host.collabInviteBase），优先拼在该前缀后；
 *  2. 否则若当前在公开网页上，沿用当前页地址；
 *  3. 桌面端未配置公开前缀时，不拼出无意义的 `https://tauri.localhost/...`，仅提供邀请码。
 */
export const formatInviteShare = (
    token: string,
    opts: {currentHref: string; inviteBase?: string; queryCollab?: string | null}
): InviteShare => {
    const code = token.trim();
    const base = normalizeCollabUrl(opts.inviteBase);
    let urlObj: URL | null = null;
    if (base) {
        try {
            urlObj = new URL(base.startsWith('/') ? base : `${base}/`, opts.currentHref);
            // 保留原始路径尾斜杠状态（除非只是根域名）
            if (!base.startsWith('/')) {
                const raw = new URL(base);
                urlObj = raw;
            }
        } catch {
            urlObj = null;
        }
    } else if (isShareablePageOrigin(opts.currentHref)) {
        try {
            urlObj = new URL(opts.currentHref);
        } catch {
            urlObj = null;
        }
    }
    if (!urlObj) {
        return {url: null, code};
    }
    urlObj.search = '';
    urlObj.hash = '';
    urlObj.searchParams.set('invite', code);
    if (opts.queryCollab) {
        urlObj.searchParams.set('collab', opts.queryCollab);
    }
    return {url: urlObj.toString(), code};
};

/**
 * 仅从明确的协作邀请链接中提取邀请 token（用于剪贴板自动识别，避免把普通文本或哈希误判为邀请码）。
 * 支持 http(s)://.../?invite=<token>、#...invite=<token> 与 gandi3://invite?token=<token>。
 */
export const extractInviteLinkToken = (raw: string): string => {
    const text = raw.trim();
    if (!text) return '';
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) {
        try {
            const u = new URL(text);
            const isGandiScheme = u.protocol.toLowerCase() === 'gandi3:';
            const fromQuery = isGandiScheme
                ? (u.searchParams.get('invite') || u.searchParams.get('token'))
                : u.searchParams.get('invite');
            if (fromQuery && /^[A-Za-z0-9_-]{8,128}$/.test(fromQuery.trim())) {
                return fromQuery.trim();
            }
            const hashMatch = /[?&]invite=([A-Za-z0-9_-]{8,128})/.exec(u.hash);
            if (hashMatch) return hashMatch[1];
        } catch {
            return '';
        }
    }
    const urlMatch = /https?:\/\/[^\s"'<>]+?[?&#]invite=([A-Za-z0-9_-]{8,128})(?:$|[&#\s"'<>])/.exec(text);
    if (urlMatch) return urlMatch[1];
    return '';
};

/**
 * 从用户输入（完整邀请链接、带 ?invite= 的任意文本或纯邀请码）中提取邀请 token。
 * 返回空串表示无法识别。
 */
export const extractInviteToken = (raw: string): string => {
    const fromLink = extractInviteLinkToken(raw);
    if (fromLink) return fromLink;
    const text = raw.trim();
    if (!text) return '';
    // 1. 兼容 gandi3:// 或自定义 URL 带 ?token=
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) {
        try {
            const u = new URL(text);
            const fromQuery = u.searchParams.get('invite') || u.searchParams.get('token');
            if (fromQuery && /^[A-Za-z0-9_-]{8,128}$/.test(fromQuery.trim())) {
                return fromQuery.trim();
            }
        } catch {
            // 继续按文本兜底
        }
    }
    // 2. 从任意粘贴片段里匹配 invite=<token>
    const paramMatch = /(?:^|[?&#\s])invite=([A-Za-z0-9_-]{8,128})(?:$|[&#\s])/.exec(text);
    if (paramMatch) return paramMatch[1];
    // 3. 纯邀请码（服务端生成的是 base64url / hex / 字母数字下划线短横线）
    if (/^[A-Za-z0-9_-]{8,128}$/.test(text)) {
        return text;
    }
    return '';
};
