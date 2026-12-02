/**
 * 字体：内置的那一批，加上用户自己传的。
 *
 * 三件事在这里解决：
 *
 * **字族名必须加引号。** canvas 的 `ctx.font` 和 CSS 的 `font` 简写用的是同一
 * 个语法，不加引号的字族名要能当 CSS 标识符解析。中文可以，但 `(` `)` `,` `!`
 * 这些不行 —— 而中文字体下载下来十有八九叫「XX体(商用需授权).ttf」。赋一个非
 * 法的 `ctx.font` 时 canvas 不报错，只是**整句丢掉**，继续用上一次的字体。于
 * 是上传的字体在下拉里好好的、选中了，画布上却一点变化都没有。所有拼 font 串
 * 的地方都要走 `cssFamily`。
 *
 * **大字体不能塞 localStorage。** 一个中文字体三五兆，base64 之后更大，
 * localStorage 只有 5MB，`setItem` 直接抛配额异常，刷新一次上传的字体就没了。
 * 改用 IndexedDB 存原始字节。
 *
 * **加载是异步的，加载完要重画。** 字体是选中之后才去取的（几兆的中文字体不
 * 能进首屏），取回来那一刻画布上已经画完一轮了，所以 `notify()` 之后要有人负
 * 责重画（见 Canvas.tsx）。判断字体在不在别用 `document.fonts.check()` ——
 * 还没加载完时它返回 false，是「还没好」不是「没有」。
 *
 * 内置字体一律按需加载：`?url` 导入只把 URL 编进 bundle，字体文件是独立产物，
 * 不选它就不会下载。
 *
 * 许可：内置的都能免费商用。SIL OFL 1.1 —— Open Sans / Lato / Montserrat /
 * Poppins / Playfair Display / JetBrains Mono / Press Start 2P / Silkscreen /
 * Noto Sans SC / Noto Serif SC / ZCOOL 两款 / Ma Shan Zheng / Zpix；
 * scratch-render-fonts 那几个沿用 Scratch 自己的授权。
 */

import sansUrl from 'scratch-render-fonts/src/NotoSans-Medium.ttf?url';
import {isWoff, unwoff} from './woff';
import {blobCmap, blobInfos, faceOffsets, isCollection, standalone} from './sfnt';
import serifUrl from 'scratch-render-fonts/src/SourceSerifPro-Regular.otf?url';
import handUrl from 'scratch-render-fonts/src/handlee-regular.ttf?url';
import markerUrl from 'scratch-render-fonts/src/Knewave.ttf?url';
import curlyUrl from 'scratch-render-fonts/src/Griffy-Regular.ttf?url';
import pixelUrl from 'scratch-render-fonts/src/Grand9K-Pixel.ttf?url';
import scratchUrl from 'scratch-render-fonts/src/Scratch.ttf?url';
import openSansUrl from '../fonts/open-sans.woff?url';
import latoUrl from '../fonts/lato.woff?url';
import montserratUrl from '../fonts/montserrat.woff?url';
import poppinsUrl from '../fonts/poppins.woff?url';
import playfairUrl from '../fonts/playfair-display.woff?url';
import jetbrainsUrl from '../fonts/jetbrains-mono.woff?url';
import pressStartUrl from '../fonts/press-start-2p.woff?url';
import silkscreenUrl from '../fonts/silkscreen.woff?url';
import notoSansScUrl from '../fonts/noto-sans-sc.woff?url';
import notoSansScLatinUrl from '../fonts/noto-sans-sc-latin.woff?url';
import {t, tm} from '@/i18n';

/** 字体分组，下拉里按这个顺序分段。「本机」是读出来的，不在 BUILT_IN_FONTS 里。 */
export type FontGroup = '基础' | '西文' | '中文' | '像素' | '本机';

export interface FontFile {
    url: string;
    /**
     * 这份文件负责哪些码位。
     *
     * 中文子集里没有西文字形，另配一份西文的：范围窄的那份要**后**注册，CSS
     * 字体匹配里同一字族命中多份时算最后一份。
     */
    range?: string;
}

export interface FontSpec {
    /** 字族名，也是文档里存的值。 */
    name: string;
    /** 下拉里显示的名字。 */
    label: string;
    group: FontGroup;
    /** 字体文件；第一份也是「转为轮廓」拿去解析字形的那份。 */
    files: FontFile[];
    /** 不在本地，要联网下载 —— 这里写给用户看的大小说明。 */
    remote?: string;
}

/** 西文基本区，给中文字体配的那份西文子集用。 */
const LATIN = 'U+0000-00FF, U+2000-206F, U+2074, U+20AC, U+2122, U+2212';

const CDN = 'https://cdn.jsdelivr.net/npm/@fontsource';

export const BUILT_IN_FONTS: FontSpec[] = [
    {name: 'Sans Serif', label: 'Sans Serif', group: '基础', files: [{url: sansUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Noto Sans', label: 'Noto Sans', group: '基础', files: [{url: sansUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Serif', label: 'Serif', group: '基础', files: [{url: serifUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Handwriting', label: 'Handwriting', group: '基础', files: [{url: handUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Marker', label: 'Marker', group: '基础', files: [{url: markerUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Curly', label: 'Curly', group: '基础', files: [{url: curlyUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Scratch', label: 'Scratch', group: '基础', files: [{url: scratchUrl}]}, // @i18n-ignore 组名兼作 id

    {name: 'Open Sans', label: 'Open Sans', group: '西文', files: [{url: openSansUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Lato', label: 'Lato', group: '西文', files: [{url: latoUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Montserrat', label: 'Montserrat', group: '西文', files: [{url: montserratUrl}]}, // @i18n-ignore 组名兼作 id
    {name: 'Poppins', label: 'Poppins', group: '西文', files: [{url: poppinsUrl}]}, // @i18n-ignore 组名兼作 id
    {
        name: 'Playfair Display', label: 'Playfair Display', group: '西文', // @i18n-ignore 组名兼作 id
        files: [{url: playfairUrl}]
    },
    {
        name: 'JetBrains Mono', label: tm('JetBrains Mono（等宽）'), group: '西文', // @i18n-ignore 组名兼作 id
        files: [{url: jetbrainsUrl}]
    },

    {
        name: 'Noto Sans SC', label: tm('思源黑体 Noto Sans SC'), group: '中文', // @i18n-ignore 组名兼作 id
        files: [{url: notoSansScUrl}, {url: notoSansScLatinUrl, range: LATIN}]
    },
    {
        name: 'Noto Serif SC', label: tm('思源宋体 Noto Serif SC'), group: '中文', // @i18n-ignore 组名兼作 id
        remote: tm('联网下载 2.0 MB'),
        files: [
            {url: `${CDN}/noto-serif-sc@5.3.0/files/noto-serif-sc-chinese-simplified-400-normal.woff`},
            {url: `${CDN}/noto-serif-sc@5.3.0/files/noto-serif-sc-latin-400-normal.woff`, range: LATIN}
        ]
    },
    {
        name: 'ZCOOL QingKe HuangYou', label: tm('站酷庆科黄油体'), group: '中文', // @i18n-ignore 组名兼作 id
        remote: tm('联网下载 2.3 MB'),
        files: [
            {url: `${CDN}/zcool-qingke-huangyou@5.3.0/files/zcool-qingke-huangyou-chinese-simplified-400-normal.woff`},
            {url: `${CDN}/zcool-qingke-huangyou@5.3.0/files/zcool-qingke-huangyou-latin-400-normal.woff`, range: LATIN}
        ]
    },
    {
        name: 'ZCOOL XiaoWei', label: tm('站酷小薇体'), group: '中文', // @i18n-ignore 组名兼作 id
        remote: tm('联网下载 2.6 MB'),
        files: [
            {url: `${CDN}/zcool-xiaowei@5.3.0/files/zcool-xiaowei-chinese-simplified-400-normal.woff`},
            {url: `${CDN}/zcool-xiaowei@5.3.0/files/zcool-xiaowei-latin-400-normal.woff`, range: LATIN}
        ]
    },
    {
        name: 'Ma Shan Zheng', label: tm('马善政毛笔楷书'), group: '中文', // @i18n-ignore 组名兼作 id
        remote: tm('联网下载 2.9 MB'),
        files: [
            {url: `${CDN}/ma-shan-zheng@5.3.0/files/ma-shan-zheng-chinese-simplified-400-normal.woff`},
            {url: `${CDN}/ma-shan-zheng@5.3.0/files/ma-shan-zheng-latin-400-normal.woff`, range: LATIN}
        ]
    },

    {name: 'Pixel', label: 'Pixel', group: '像素', files: [{url: pixelUrl}]}, // @i18n-ignore 组名兼作 id
    {
        name: 'Press Start 2P', label: 'Press Start 2P', group: '像素', // @i18n-ignore 组名兼作 id
        files: [{url: pressStartUrl}]
    },
    {name: 'Silkscreen', label: 'Silkscreen', group: '像素', files: [{url: silkscreenUrl}]}, // @i18n-ignore 组名兼作 id
    {
        name: 'Zpix', label: tm('最像素 Zpix（中文像素）'), group: '像素', // @i18n-ignore 组名兼作 id
        remote: tm('联网下载 4.6 MB'),
        files: [{url: 'https://cdn.jsdelivr.net/gh/SolidZORO/zpix-pixel-font/dist/Zpix.ttf'}]
    }
];

const specs = new Map(BUILT_IN_FONTS.map(spec => [spec.name, spec]));

export type FontStatus = 'idle' | 'loading' | 'ready' | 'failed';

/** 已注册到 document.fonts 的 FontFace，按字族名收着，方便删。 */
const faces = new Map<string, FontFace[]>();
/** 字节缓存，给「文字转路径」取字形轮廓用。 */
const bytes = new Map<string, ArrayBuffer>();
const state = new Map<string, FontStatus>();
/** 同一个字体连点几下只下载一次。 */
const loading = new Map<string, Promise<boolean>>();
/** 上传的字体名，按上传顺序。 */
const uploaded: string[] = [];

/* 本机字体 ------------------------------------------------------------------ */

/**
 * 读本机装了哪些字体，用的是 Font Access API（`queryLocalFonts`）。
 *
 * 三件事要知道：
 *
 *  - **只有 Chromium 桌面版有**（Chrome / Edge），Firefox 和 Safari 没有。读不到就
 *    当没有这一组，别的照旧。
 *  - **要用户手势 + 一次授权**，浏览器会弹询问框。所以只在用户点「读取本机字体」时
 *    才调，不能打开下拉时偷偷调 —— 那样会莫名其妙弹一个框。
 *  - **画出来不需要它**。本机装了的字体，CSS 里写字族名浏览器自己就认。这个 API 的
 *    用处只有两个：列出有哪些（不然用户得自己打字猜），以及按 PostScript 名把字节
 *    要回来给「文字转路径」解析字形。
 *
 * 读到的名单存在 localStorage 里，下次开页面直接能用，不用再弹一次框；用户再点一次
 * 就重读（装了新字体、卸了旧字体都靠这一下）。
 */
interface LocalFontData {
    family: string;
    fullName: string;
    postscriptName: string;
    style: string;
    blob: () => Promise<Blob>;
}

type LocalFontQuery = (options?: {postscriptNames?: string[]}) => Promise<LocalFontData[]>;

const queryLocal = (): LocalFontQuery | null =>
    (window as unknown as {queryLocalFonts?: LocalFontQuery}).queryLocalFonts ?? null;

/** 这个浏览器读得到本机字体吗。 */
export const localFontsSupported = (): boolean => Boolean(queryLocal());

/** 本机字族名 → PostScript 名。要字节的时候按后者精确指名。 */
const localPs = new Map<string, string>();
const LOCAL_KEY = 'gandi3.localFonts';

/** 把一批本机字体登记成可选的字体。 */
const takeLocal = (pairs: Array<[string, string]>): void => {
    localPs.clear();
    for (const [family, ps] of pairs) {
        localPs.set(family, ps);
        specs.set(family, {name: family, label: family, group: '本机', files: []}); // @i18n-ignore 组名兼作 id
        // 本机装着的，浏览器按名字就能画，没有要加载的东西。
        state.set(family, 'ready');
    }
};

try {
    const saved = localStorage.getItem(LOCAL_KEY);
    if (saved) {
        takeLocal(JSON.parse(saved) as Array<[string, string]>);
    }
} catch {
    // 存的东西坏了就当没读过，点一下重读即可。
}

/** 读过的本机字体，按字族名排好。 */
export const localFonts = (): string[] => [...localPs.keys()];

/**
 * 问系统要一份本机字体名单。**必须在用户手势里调**。
 * @return 读到几个字族；不支持或者用户拒了就是 0。
 */
export const loadLocalFonts = async (): Promise<number> => {
    const query = queryLocal();
    if (!query) {
        return 0;
    }
    try {
        const list = await query();
        /*
         * 一个字族好几个字重，下拉里只要字族。PostScript 名优先留常规体的：名单按
         * PostScript 名排，留第一个的话 MiSans 留下的是 MiSans-Bold。
         */
        const pairs = new Map<string, string>();
        for (const one of list) {
            const ps = one.postscriptName || one.fullName || one.family;
            if (one.family && (!pairs.has(one.family) || /^(regular|normal|book|roman)$/i.test(one.style))) {
                pairs.set(one.family, ps);
            }
        }
        const sorted = [...pairs.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'));
        takeLocal(sorted);
        // 装了新字体、卸了旧字体：之前按字族记下的各份字重作废。
        localList = null;
        localCandidates.clear();
        localPicked.clear();
        localCmaps.clear();
        try {
            localStorage.setItem(LOCAL_KEY, JSON.stringify(sorted));
        } catch {
            // 存不下也不影响这一次用。
        }
        notify();
        return sorted.length;
    } catch {
        // 用户拒了，或者没有手势。
        return 0;
    }
};

/** 这个名字是本机字体吗。 */
export const isLocalFont = (name: string): boolean => localPs.has(name);

/**
 * Scratch 自带那七个。
 *
 * 渲染器（scratch-svg-renderer 的 font-inliner）画造型之前，会把**这七个**的字体
 * 数据 base64 嵌进 SVG，所以它们在谁的机器上都对。别的字体一个都不在那张表里 ——
 * 造型自己得把字带上，见 io/fontEmbed。
 */
export const SCRATCH_FONTS = new Set([
    'Sans Serif', 'Serif', 'Handwriting', 'Marker', 'Curly', 'Pixel', 'Scratch'
]);

/** 这个字体渲染器自己会内嵌吗。 */
export const isScratchFont = (name: string): boolean => SCRATCH_FONTS.has(name);

/**
 * 已经在手上的字节，**同步**取。
 *
 * 写 SVG 是同步的（每次改动都要写一遍），来不及现去拿字节，所以只看缓存；没有就
 * 先返回空，调用方顺手 `fontBytes` 备一份，下一次写就有了。
 * @param name 字族名。
 * @return 字节；还没备好就是 null。
 */
export const fontBytesCached = (name: string): ArrayBuffer | null => bytes.get(name) ?? null;

/** 本机字体的字节：要常规体那一份（字体内嵌、文字绕路径用的都是不加粗不倾斜的字）。 */
const localBytes = async (name: string): Promise<ArrayBuffer | null> => {
    const face = await localFace(name, 400, false);
    if (face) {
        bytes.set(name, face.buf);
        return face.buf;
    }
    const query = queryLocal();
    const ps = localPs.get(name);
    if (!query || !ps) {
        return null;
    }
    try {
        const list = await query({postscriptNames: [ps]});
        const one = list[0];
        if (!one) {
            return null;
        }
        return keepBytes(name, await (await one.blob()).arrayBuffer());
    } catch {
        return null;
    }
};

/* 按字重挑具体的那份文件 ------------------------------------------------------ */

/**
 * 一份挑定了的字体：能直接交给 opentype.js 的字节，加上它自己的字重、斜体。
 *
 * 「转为轮廓」要的不是「这个字族的某份文件」，而是**屏幕上画这几个字用的那一份**。
 * 一个字族往往装着常规、半粗、粗体好几份（本机的 MiSans 就是三份），以前只记字族里
 * 排第一的那个 PostScript 名 —— 按字母排 MiSans-Bold 在最前，于是字重 400 的字转
 * 出来是粗体。可变字体的几个字重共用一个文件，靠轴的取值区分，所以还要带上 coords。
 */
export interface PickedFace {
    /** 能直接解析的字节：WOFF 已解开、字体集合已拆成单份。 */
    buf: ArrayBuffer;
    /** 可变字体要设的轴；null 表示用字体自己的默认值。 */
    coords: Record<string, number> | null;
    /** 这份字体本身的字重、是不是斜体 —— 决定浏览器要不要合成粗体 / 斜体。 */
    weight: number;
    italic: boolean;
    /** 缓存解析结果用的键。 */
    key: string;
}

/**
 * CSS 的字重匹配（CSS Fonts 4 §5.2 第 4 步）：候选里挑离 want 最近的。
 *
 * 不是简单取差最小：400–500 之间先往重的方向找到 500，再往轻找，再往更重找；低于
 * 400 先往轻找；高于 500 先往重找。浏览器就是这么挑的，挑法不一样，挑出来的字就不一样。
 */
export const matchWeight = <T,>(items: T[], weightOf: (item: T) => number, want: number): T | undefined => {
    const asc = [...items].sort((a, b) => weightOf(a) - weightOf(b));
    const desc = [...asc].reverse();
    const exact = asc.find(it => weightOf(it) === want);
    if (exact) {
        return exact;
    }
    if (want >= 400 && want <= 500) {
        return asc.find(it => weightOf(it) > want && weightOf(it) <= 500) ??
            desc.find(it => weightOf(it) < want) ??
            asc.find(it => weightOf(it) > 500);
    }
    if (want < 400) {
        return desc.find(it => weightOf(it) < want) ?? asc.find(it => weightOf(it) > want);
    }
    return asc.find(it => weightOf(it) > want) ?? desc.find(it => weightOf(it) < want);
};

/** 先按斜体与否分，再按字重挑。要斜体却没有斜体的，挑正体（浏览器会合成倾斜）。 */
export const matchFace = <T extends {weight: number; italic: boolean}>(
    items: T[], weight: number, italic: boolean
): T | undefined => {
    const same = items.filter(it => it.italic === italic);
    return matchWeight(same.length > 0 ? same : items, it => it.weight, weight);
};

let localList: Promise<LocalFontData[] | null> | null = null;

/**
 * 本机字体的完整名单 —— 只在**已经授权**的时候读。
 *
 * 没授权时调 `queryLocalFonts` 会弹询问框（而且要用户手势）。「转为轮廓」不该冒出一个
 * 莫名其妙的框，所以只在用户之前点过「读取本机字体」、浏览器记着授权时才用；没授权
 * 就当读不到，调用方有别的办法（见 model/glyphs 的描字形）。
 */
export const localFontList = (): Promise<LocalFontData[] | null> => {
    if (localList) {
        return localList;
    }
    localList = (async () => {
        const query = queryLocal();
        if (!query) {
            return null;
        }
        try {
            const status = await navigator.permissions.query({name: 'local-fonts' as PermissionName});
            if (status.state !== 'granted') {
                return null;
            }
            return await query();
        } catch {
            return null;
        }
    })();
    // 没读到就别记着：用户稍后可能去授权。
    void localList.then(list => {
        if (!list) {
            localList = null;
        }
    });
    return localList;
};

interface LocalCandidate {
    data: LocalFontData;
    offset: number;
    coords: Record<string, number> | null;
    weight: number;
    italic: boolean;
}

const localCandidates = new Map<string, Promise<LocalCandidate[]>>();
const localPicked = new Map<string, Promise<PickedFace | null>>();

const ITALIC_STYLE = /italic|oblique/i;

/** 一个本机字族的每一份（可变字体的每个命名实例各算一份）各是什么字重。 */
const candidatesOf = (family: string, list: LocalFontData[]): Promise<LocalCandidate[]> => {
    const key = family.toLowerCase();
    const had = localCandidates.get(key);
    if (had) {
        return had;
    }
    const job = (async () => {
        const out: LocalCandidate[] = [];
        for (const data of list.filter(f => f.family.toLowerCase() === key)) {
            // eslint-disable-next-line no-await-in-loop
            const infos = await blobInfos(await data.blob());
            const info = infos.find(i => i.psName === data.postscriptName) ?? infos[0];
            if (!info) {
                continue;
            }
            let weight = info.weight;
            let italic = info.italic || ITALIC_STYLE.test(data.style);
            let coords: Record<string, number> | null = null;
            if (info.instances.length > 0) {
                const inst = info.instances.find(i => i.psName && i.psName === data.postscriptName) ??
                    info.instances.find(i => i.name.toLowerCase() === data.style.toLowerCase());
                if (inst) {
                    coords = inst.coords;
                    weight = inst.coords.wght ?? weight;
                    italic = italic || inst.coords.ital === 1 || (inst.coords.slnt ?? 0) !== 0;
                }
            }
            out.push({data, offset: info.offset, coords, weight, italic});
        }
        return out;
    })();
    localCandidates.set(key, job);
    return job;
};

/**
 * 本机字体里，浏览器画 weight / italic 时会用的那一份。
 * @param family 字族名。
 * @param weight 要的字重。
 * @param italic 要不要斜体。
 * @return 没授权、没这个字族就是 null。
 */
export const localFace = async (family: string, weight: number, italic: boolean): Promise<PickedFace | null> => {
    const list = await localFontList();
    if (!list) {
        return null;
    }
    const pick = matchFace(await candidatesOf(family, list), weight, italic);
    if (!pick) {
        return null;
    }
    const want = `local:${pick.data.postscriptName}`;
    const had = localPicked.get(want);
    if (had) {
        return had;
    }
    const job = (async (): Promise<PickedFace | null> => {
        try {
            const whole = await (await pick.data.blob()).arrayBuffer();
            return {
                // 可变字体的几个实例共用一个文件：按文件记，别同一份解析好几遍。
                key: `local:${pick.data.family}|${pick.offset}|${whole.byteLength}`,
                buf: standalone(whole, pick.offset),
                coords: pick.coords,
                weight: pick.weight,
                italic: pick.italic
            };
        } catch {
            return null;
        }
    })();
    localPicked.set(want, job);
    return job;
};

const localCmaps = new Map<string, Promise<((code: number) => boolean) | null>>();

/**
 * 本机字体（按字重挑出的那一份）有没有这个码位。只读 cmap，不整份读。
 * @return 没授权、没这个字族就是 false。
 */
export const localCovers = async (
    family: string, weight: number, italic: boolean, code: number
): Promise<boolean> => {
    const list = await localFontList();
    if (!list) {
        return false;
    }
    const pick = matchFace(await candidatesOf(family, list), weight, italic);
    if (!pick) {
        return false;
    }
    const key = `${pick.data.postscriptName}|${pick.offset}`;
    let cmap = localCmaps.get(key);
    if (!cmap) {
        cmap = pick.data.blob().then(blob => blobCmap(blob, pick.offset)).catch(() => null);
        localCmaps.set(key, cmap);
    }
    const has = await cmap;
    return has ? has(code) : false;
};

/** 网页字体（内置、上传的）里的一份文件，和它负责的码位。 */
export interface WebFontFile {
    buf: ArrayBuffer;
    /** CSS unicode-range 的写法；没有就是整份都管。 */
    range?: string;
    key: string;
}

const webFiles = new Map<string, Promise<WebFontFile[] | null>>();

/**
 * 是不是我们注册给浏览器的网页字体（内置的、上传的），而且已经能用了。
 *
 * 只有这时浏览器画这个字族用的才是我们手上的字节；没加载好的内置字体浏览器会去找
 * 同名的本机字体或者往后回退。
 */
export const isWebFont = (name: string): boolean =>
    state.get(name) === 'ready' && (uploaded.includes(name) || (specs.get(name)?.files.length ?? 0) > 0);

/**
 * 一个网页字体的全部文件，**按浏览器挑字的先后排**：同一字族注册了几份时，后注册的
 * 先看（中文字体的西文子集就是这么盖在主文件上的），码位不在它的 range 里、或者它
 * 没有这个字，再看前一份。
 *
 * `fontBytes` 只给第一份，用它转「Noto Sans SC」里的西文会取到方框。
 */
export const webFontFiles = (name: string): Promise<WebFontFile[] | null> => {
    const had = webFiles.get(name);
    if (had) {
        return had;
    }
    const job = (async (): Promise<WebFontFile[] | null> => {
        if (uploaded.includes(name)) {
            let buf = await fontBytes(name);
            if (buf && isWoff(buf)) {
                buf = await unwoff(buf);
            }
            // 上传的是字体集合时，浏览器用的是其中第一份。
            if (buf && isCollection(buf)) {
                buf = standalone(buf, faceOffsets(buf)[0] ?? 0);
            }
            return buf ? [{buf, key: `up:${name}`}] : null;
        }
        const spec = specs.get(name);
        if (!spec || spec.files.length === 0) {
            return null;
        }
        const out: WebFontFile[] = [];
        for (const file of spec.files) {
            try {
                const hit = spec.remote ? await idbGet(NET + file.url) : null;
                // eslint-disable-next-line no-await-in-loop
                const raw: ArrayBuffer = hit ?? await fetch(file.url).then(res => res.arrayBuffer());
                // eslint-disable-next-line no-await-in-loop
                const buf = isWoff(raw) ? await unwoff(raw) : raw;
                out.unshift({buf, range: file.range, key: `web:${file.url}`});
            } catch {
                // 一份取不到，别的照用；缺的字后面会走描字形。
            }
        }
        return out.length > 0 ? out : null;
    })();
    webFiles.set(name, job);
    void job.then(files => {
        if (!files) {
            webFiles.delete(name);
        }
    });
    return job;
};

/** unicode-range 管不管这个码位。 */
export const inRange = (range: string | undefined, code: number): boolean => {
    if (!range) {
        return true;
    }
    return range.split(',').some(part => {
        const m = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim());
        if (!m) {
            return false;
        }
        if (m[1].includes('?')) {
            const lo = parseInt(m[1].replace(/\?/g, '0'), 16);
            const hi = parseInt(m[1].replace(/\?/g, 'f'), 16);
            return code >= lo && code <= hi;
        }
        const lo = parseInt(m[1], 16);
        const hi = m[2] ? parseInt(m[2], 16) : lo;
        return code >= lo && code <= hi;
    });
};

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

export const onFontsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/* CSS ---------------------------------------------------------------------- */

/** 这几个是 CSS 关键字，加了引号反而变成找一个真的叫这名字的字族。 */
const GENERIC = new Set([
    'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui'
]);

/**
 * 字族名 → 可以直接拼进 `ctx.font` / CSS `font` 的一段。
 *
 * 一律加引号，这样名字里有括号、逗号、感叹号也不会让整句 font 作废。后面挂一
 * 个 sans-serif 兜底：字体还没加载完、或者这个字形这份字体里没有（中文子集里
 * 没有西文），至少还是个正常字，不是豆腐块。
 */
export const cssFamily = (name: string): string => {
    const clean = (name || '').trim();
    if (!clean) {
        return 'sans-serif';
    }
    if (GENERIC.has(clean.toLowerCase())) {
        return clean;
    }
    return `"${clean.replace(/[\\"]/g, '\\$&')}", sans-serif`;
};

/**
 * CSS 的 font-family 值 → 字族名。
 *
 * `cssFamily` 的逆运算，读 SVG 用：取第一项，去掉引号和转义。读进来的 SVG 不
 * 一定是我们写出去的，`Arial, sans-serif` 这种也认。
 */
export const parseFamily = (value: string): string => {
    const first = (value || '').split(',')[0].trim();
    const quoted = /^"(.*)"$|^'(.*)'$/.exec(first);
    const inner = quoted ? quoted[1] ?? quoted[2] ?? '' : first;
    return inner.replace(/\\(.)/g, '$1').trim();
};

/**
 * 文字节点该用的那串 font-family：画布排版、画、写回 SVG 都用它，三处必须一致。
 *
 * 原文件带着一串备选字体、而且主字体没被换掉时，照原样用那一串（见 TextNode 的
 * fontStack）—— 回退顺序是作者定的，换成 sans-serif 就换了字形。
 */
export const textFamily = (node: {font: string; fontStack?: string}): string =>
    (node.fontStack && parseFamily(node.fontStack) === node.font
        ? node.fontStack
        : cssFamily(node.font));

/** 文字节点那几个属性 → 一句 `ctx.font`。四个地方用，拼法必须一致。 */
export const fontCss = (style: {
    font: string; size: number; weight?: number; italic?: boolean;
}): string => `${style.italic ? 'italic ' : ''}${style.weight ?? 400} ${
    style.size}px ${cssFamily(style.font)}`;

/* IndexedDB ---------------------------------------------------------------- */

/*
 * 上传的字体和下载过的远程字体都存这里。
 *
 * localStorage 装不下（配额 5MB，还要 base64 撑大三分之一），而中文字体动辄
 * 三五兆。IndexedDB 直接存 ArrayBuffer，不用编码，配额也大得多。
 */

const DB_NAME = 'paint2-fonts';
const STORE = 'files';
/** 上传的字体的键前缀；远程字体的缓存用 `net:` + URL。 */
const UP = 'up:';
const NET = 'net:';

let dbOnce: Promise<IDBDatabase | null> | null = null;

const openDb = (): Promise<IDBDatabase | null> => {
    if (dbOnce) {
        return dbOnce;
    }
    dbOnce = new Promise(resolve => {
        try {
            const req = window.indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            // 无痕模式之类：这次还能用，只是不持久。
            resolve(null);
        }
    });
    return dbOnce;
};

const idbRun = async <T,>(
    mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest
): Promise<T | null> => {
    const db = await openDb();
    if (!db) {
        return null;
    }
    return new Promise<T | null>(resolve => {
        try {
            const req = work(db.transaction(STORE, mode).objectStore(STORE));
            req.onsuccess = () => resolve(req.result as T);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
};

const idbGet = (key: string): Promise<ArrayBuffer | null> =>
    idbRun<ArrayBuffer>('readonly', s => s.get(key));

const idbPut = (key: string, data: ArrayBuffer): Promise<unknown> =>
    idbRun('readwrite', s => s.put(data, key));

const idbDelete = (key: string): Promise<unknown> =>
    idbRun('readwrite', s => s.delete(key));

const idbKeys = async (): Promise<string[]> =>
    (await idbRun<IDBValidKey[]>('readonly', s => s.getAllKeys()) ?? []).map(String);

/* 注册 --------------------------------------------------------------------- */

/**
 * 字族名里去掉引号和控制字符。
 *
 * 别的都留着 —— 括号、逗号、感叹号现在都能用，因为拼 CSS 的时候加了引号。
 */
const cleanName = (name: string): string =>
    // eslint-disable-next-line no-control-regex
    name.replace(/["\\\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim();

const addFace = async (
    name: string, source: ArrayBuffer | string, range?: string
): Promise<void> => {
    const face = new FontFace(name, source, range ? {unicodeRange: range} : undefined);
    await face.load();
    document.fonts.add(face);
    const had = faces.get(name);
    if (had) {
        had.push(face);
    } else {
        faces.set(name, [face]);
    }
};

const dropFaces = (name: string): void => {
    for (const face of faces.get(name) ?? []) {
        document.fonts.delete(face);
    }
    faces.delete(name);
};

export const fontStatus = (name: string): FontStatus => state.get(name) ?? 'idle';

/** 内置字体：按 name 拿它的说明，不是内置的返回 undefined。 */
export const fontSpec = (name: string): FontSpec | undefined => specs.get(name);

/** 下拉里显示的名字。 */
export const fontLabel = (name: string): string => specs.get(name)?.label ?? name;

/**
 * 保证这个字体能用了。
 *
 * 已经好了就直接返回；正在下载就等同一个 promise（连点几下只下一次）。远程字
 * 体先看 IndexedDB 里有没有缓存过，有就不联网 —— 第二次起离线也能用。
 */
export const ensureFont = async (name: string): Promise<boolean> => {
    if (state.get(name) === 'ready') {
        return true;
    }
    const running = loading.get(name);
    if (running) {
        return running;
    }
    const spec = specs.get(name);
    if (!spec) {
        // 不是内置字体，也没注册过：文档里存了个本机没有的名字，只能兜底。
        return false;
    }
    state.set(name, 'loading');
    notify();
    const job = (async (): Promise<boolean> => {
        try {
            for (const file of spec.files) {
                if (spec.remote) {
                    const key = NET + file.url;
                    let data = await idbGet(key);
                    if (!data) {
                        const res = await fetch(file.url);
                        if (!res.ok) {
                            throw new Error(`HTTP ${res.status}`);
                        }
                        data = await res.arrayBuffer();
                        void idbPut(key, data);
                    }
                    if (file === spec.files[0]) {
                        void keepBytes(name, data);
                    }
                    await addFace(name, data, file.range);
                } else {
                    // 本地文件交给浏览器自己取，它的 HTTP 缓存比我们再抄一份强。
                    await addFace(name, `url(${JSON.stringify(file.url)})`, file.range);
                }
            }
            state.set(name, 'ready');
            return true;
        } catch {
            dropFaces(name);
            state.set(name, 'failed');
            return false;
        } finally {
            loading.delete(name);
            notify();
        }
    })();
    loading.set(name, job);
    return job;
};

/**
 * 注册一个上传的字体，可用名就是 name。
 *
 * persist=false 用于从 IndexedDB 恢复时不再回写。
 */
export const registerFont = async (
    name: string, data: ArrayBuffer, persist = true
): Promise<string> => {
    const family = cleanName(name) || t('自定义字体');
    dropFaces(family);
    webFiles.delete(family);
    await addFace(family, data);
    bytes.set(family, data);
    state.set(family, 'ready');
    if (!uploaded.includes(family)) {
        uploaded.push(family);
    }
    if (persist) {
        await idbPut(UP + family, data);
    }
    notify();
    return family;
};

export const removeFont = (name: string): void => {
    dropFaces(name);
    webFiles.delete(name);
    bytes.delete(name);
    state.delete(name);
    const at = uploaded.indexOf(name);
    if (at >= 0) {
        uploaded.splice(at, 1);
    }
    void idbDelete(UP + name);
    notify();
};

/** 已注册的自定义字体名。 */
export const customFonts = (): string[] => [...uploaded];

/**
 * 拿一个字体的字节，给「文字转路径」解析字形用。
 *
 * 拿不到返回 null，调用方跳过那个节点。内置字体这里会顺手把它加载起来，不然
 * 一个从没选中过的字体既没字节也没注册。
 */
/**
 * 把一份字体收进缓存，**WOFF 先解开**。
 *
 * 缓存里这份不是给浏览器用的（浏览器认 WOFF），是给 opentype.js 用的 —— 它只认
 * sfnt。我们打包的和 CDN 取的字体全是 WOFF，不解开的话「文字转路径」和「把字形嵌
 * 进造型」这两件事对内置字体都不成立。见 model/woff。
 * @param name 字族名。
 * @param buf 原始字节。
 * @return 解开后的字节。
 */
const keepBytes = async (name: string, buf: ArrayBuffer): Promise<ArrayBuffer> => {
    const out = isWoff(buf) ? await unwoff(buf) : buf;
    bytes.set(name, out);
    return out;
};

export const fontBytes = async (name: string): Promise<ArrayBuffer | null> => {
    const cached = bytes.get(name);
    if (cached) {
        return cached;
    }
    const stored = await idbGet(UP + name);
    if (stored) {
        return keepBytes(name, stored);
    }
    if (localPs.has(name)) {
        return localBytes(name);
    }
    const spec = specs.get(name);
    if (!spec) {
        return null;
    }
    // 轮廓只认第一份文件：中文字体的西文子集是配角，字形以主文件为准。
    const file = spec.files[0];
    try {
        const key = NET + file.url;
        const hit = spec.remote ? await idbGet(key) : null;
        const buf: ArrayBuffer = hit ??
            await fetch(file.url).then(res => res.arrayBuffer());
        if (spec.remote && !hit) {
            void idbPut(key, buf);
        }
        return keepBytes(name, buf);
    } catch {
        return null;
    }
};

/** 从字体文件名取一个干净的字族名。 */
export const fontNameFromFile = (fileName: string): string =>
    cleanName(fileName.replace(/\.(ttf|otf|woff2?|ttc)$/i, '').replace(/[_-]+/g, ' ')) ||
    t('自定义字体');

/* 恢复 --------------------------------------------------------------------- */

const OLD_KEY = 'paint2.fonts';

/** 老版本把字体 base64 塞在 localStorage 里，搬一次就把那份删掉。 */
const migrate = async (): Promise<void> => {
    let map: Record<string, string> = {};
    try {
        map = JSON.parse(window.localStorage.getItem(OLD_KEY) ?? '{}');
    } catch {
        map = {};
    }
    for (const [name, b64] of Object.entries(map)) {
        try {
            const bin = atob(b64);
            const u8 = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) {
                u8[i] = bin.charCodeAt(i);
            }
            await idbPut(UP + cleanName(name), u8.buffer);
        } catch {
            // 坏掉的缓存不挡别的字体。
        }
    }
    try {
        window.localStorage.removeItem(OLD_KEY);
    } catch {
        // 读得到写不了也无所谓，下次再搬一遍是幂等的。
    }
};

let restoring: Promise<void> | null = null;

/** 启动时把上次传的字体重新注册回来。只跑一次。 */
export const restoreFonts = (): Promise<void> => {
    if (restoring) {
        return restoring;
    }
    restoring = (async () => {
        await migrate();
        for (const key of await idbKeys()) {
            if (!key.startsWith(UP)) {
                continue;
            }
            const name = key.slice(UP.length);
            const data = await idbGet(key);
            if (!data) {
                continue;
            }
            try {
                await registerFont(name, data, false);
            } catch {
                // 坏字体文件：下拉里就不该多出这一项。
                void idbDelete(key);
            }
        }
    })();
    return restoring;
};
