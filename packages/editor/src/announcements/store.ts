/**
 * 公告：从哪来、看过没有、什么时候弹。
 *
 * 公告的内容不在这个仓库里。发版的人打包时往包里放一个 `announcements/` 目录
 * （和 gandi3.js 同级，里面一份 `announcements.json`，外加正文要用的图），编辑器启动时
 * 按 assetUrl 取；没有这个目录就是没有公告，开源版自己构建出来的就是这样。宿主也可以用
 * `GandiClientBridge.announcements` 直接给，给了就以宿主的为准（以后公告改由后台配置时走这条）。
 *
 * 正文是 Markdown（见 ./markdown.tsx），图片的相对地址按 announcements.json 所在的目录算。
 * 内容是别人给的：渲染不经过 innerHTML，链接只认 http(s)。
 */
import {assetUrl} from '@/embed/assetBase';
import {clientBridge} from '@/client/mode';
import {getLocale, SOURCE_LOCALE} from '@/i18n';

/** 一段文字：直接写，或者按语言写（`{"zh-cn": "…", "en": "…"}`）。 */
export type AnnouncementText = string | Record<string, string>;

export interface Announcement {
    /** 看过没有按它记，发出去之后别改。 */
    id: string;
    /** YYYY-MM-DD，越新越靠前。 */
    date: string;
    /** 一个短标签，比如「先锋测试」。 */
    tag?: AnnouncementText;
    title: AnnouncementText;
    /** 署名，显示在标题下面。 */
    author?: AnnouncementText;
    /** 正文，Markdown。 */
    content: AnnouncementText;
    /** 底部的按钮。 */
    link?: {label: AnnouncementText; href: string};
    /** 正文里相对地址的基准：公告文件自己的地址。 */
    base: string;
}

const SEEN_KEY = 'gandi3.announcementsSeen';
const FILE = 'announcements/announcements.json';

const isText = (v: unknown): v is AnnouncementText =>
    typeof v === 'string' ||
    (!!v && typeof v === 'object' && !Array.isArray(v) &&
        Object.values(v as object).every(s => typeof s === 'string'));

export const isHttp = (href: unknown): href is string => {
    if (typeof href !== 'string') {
        return false;
    }
    try {
        return /^https?:$/.test(new URL(href).protocol);
    } catch {
        return false;
    }
};

/** 不合格式的条目整条丢掉，不让一条写错的公告把其它的也带走。 */
const clean = (raw: unknown, base: string): Announcement | null => {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const a = raw as Record<string, unknown>;
    if (typeof a.id !== 'string' || !a.id || typeof a.date !== 'string' || !isText(a.title) ||
        !isText(a.content)) {
        return null;
    }
    const link = a.link as Record<string, unknown> | undefined;
    return {
        id: a.id,
        date: a.date,
        tag: isText(a.tag) ? a.tag : undefined,
        title: a.title,
        author: isText(a.author) ? a.author : undefined,
        content: a.content,
        link: link && isText(link.label) && isHttp(link.href) ? {label: link.label, href: link.href} : undefined,
        base
    };
};

export const cleanAnnouncements = (raw: unknown, base: string = document.baseURI): Announcement[] => {
    const items = Array.isArray(raw) ? raw :
        raw && typeof raw === 'object' ? (raw as {announcements?: unknown}).announcements : null;
    if (!Array.isArray(items)) {
        return [];
    }
    return items
        .map(item => clean(item, base))
        .filter((a): a is Announcement => a !== null)
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
};

/** 当前语言的那一份；没有就退回中文，再没有就随便哪一种。 */
export const textOf = (text: AnnouncementText | undefined): string => {
    if (text === undefined || typeof text === 'string') {
        return text ?? '';
    }
    const locale = getLocale();
    return text[locale] ?? text[locale.split('-')[0]] ?? text[SOURCE_LOCALE] ?? Object.values(text)[0] ?? '';
};

let list: Announcement[] = [];
let loading: Promise<Announcement[]> | null = null;
const changed = new Set<() => void>();

/**
 * 开发时预览公告：`?announcements=<announcements.json 的地址>`。公告内容不在这个仓库里，
 * 开发服务器上本来没有；只在开发构建里认这个参数，发出去的包里没有这条路。
 */
const devSource = (): string | null =>
    (import.meta.env.DEV ? new URLSearchParams(window.location.search).get('announcements') : null);

const fromPackage = async (): Promise<Announcement[]> => {
    const url = devSource() ?? assetUrl(FILE);
    const res = await fetch(url, {cache: 'no-cache'});
    // 没有这份文件是常态（开源版），不算错
    return res.ok ? cleanAnnouncements(await res.json(), url) : [];
};

/** 取一次，之后都用这一份。取不到就当没有公告，不打扰人。 */
export const loadAnnouncements = (): Promise<Announcement[]> => {
    loading ??= (async () => {
        try {
            const host = clientBridge()?.announcements;
            list = host ? cleanAnnouncements(await host()) : await fromPackage();
        } catch {
            list = [];
        }
        for (const fn of [...changed]) {
            fn();
        }
        return list;
    })();
    return loading;
};

export const announcements = (): Announcement[] => list;

export const onAnnouncementsChanged = (fn: () => void): (() => void) => {
    changed.add(fn);
    return () => {
        changed.delete(fn);
    };
};

const readSeen = (): Set<string> | null => {
    try {
        const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
        return new Set(Array.isArray(raw) ? raw.filter(x => typeof x === 'string') : []);
    } catch {
        return null;
    }
};

/** 看过的那些；读不了 localStorage 时当全都看过，免得列表上一排未读点永远消不掉。 */
export const isAnnouncementSeen = (id: string): boolean => readSeen()?.has(id) ?? true;

export const markAnnouncementsSeen = (ids: string[]): void => {
    const seen = readSeen() ?? new Set<string>();
    ids.forEach(id => seen.add(id));
    try {
        localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
    } catch {
        // 记不住也不影响使用
    }
};

/**
 * 这一次要自动弹的：还没看过的那几条。
 *
 * 和新手引导同样的规矩：地址带 ?announcement 总是弹（预览用），自动化浏览器不弹，
 * 读不了 localStorage 的不弹（不然每次打开都弹一遍）。
 */
export const unseenAnnouncements = (): Announcement[] => {
    if (new URLSearchParams(window.location.search).has('announcement')) {
        return list;
    }
    if (navigator.webdriver) {
        return [];
    }
    const seen = readSeen();
    return seen ? list.filter(a => !seen.has(a.id)) : [];
};

const openers = new Set<() => void>();

/** 设置里「查看公告」：公告框是 App 的局部状态，和 openTour 一样走事件。 */
export const openAnnouncements = (): void => {
    for (const fn of [...openers]) {
        fn();
    }
};

export const onOpenAnnouncements = (fn: () => void): (() => void) => {
    openers.add(fn);
    return () => {
        openers.delete(fn);
    };
};
