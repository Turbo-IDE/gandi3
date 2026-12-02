/**
 * 猫猫帽子积木。
 *
 * Scratch 2020 年愚人节把帽子积木换成了猫头。这里把它做成主题的一部分：选一只预设，
 * 或者自己画一只。
 *
 * ## 谁画的
 *
 * **积木库画的**（`gandi-blocks/core/cat_blocks.js`），不是编辑器这边贴上去的。
 * 猫头和积木是同一次绘制出来的，所以拖一百块积木和平时一样快 —— 换成在外面钩
 * Blockly 的原型、每次渲染后再遍历一遍工作区补画，那才是会卡的做法。
 *
 * 这个文件只管三件事：有哪些猫、当前该用哪只、自定义那只怎么进出。
 *
 * ## 一只猫由什么组成
 *
 * - **耳朵的轮廓**：帽子那条曲线（`hatPath`）。预设都用同一副猫耳，自定义可以换。
 * - **耳朵内侧、眼睛嘴巴的颜色**：`ear` 和 `face`。
 * - **装饰图**：最多两张 SVG，盖在脸上面（帽子、头花那些）。预设的图内置在
 *   `./cats/` 里；自己画的存成 data URL，跟着主题走。
 *
 * 装饰图的画布固定是 **121.75 × 89.5**，原点对着积木左上角往上偏 (-1, -33)。
 * 这个数是 2020 年那只猫定下来的，脸上那几条路径都按它画，别改。
 */

import {t, tm} from '@/i18n';
import presetList from './cats/presets.json';

/** 装饰图的画布。改了脸就对不上了，见上面。 */
export const CAT_CANVAS = {width: 121.75, height: 89.5, offsetX: -1, offsetY: -33};

/**
 * 没说的就用这一套。
 *
 * 一只猫的配置里**只写它和默认不一样的地方**：多数猫的耳朵内侧还是原版那个粉，
 * 只有换了配色的（春夏秋是白、几只喵喵是紫粉）才写。漏掉这层默认的话，
 * 十五只猫的耳朵里会一片空白 —— 那不是「没有内侧」，那是忘了填。
 *
 * 真的不要内侧的猫会**明写**一个全透明（`#00000000`，比如斧头喵喵，它的耳朵是
 * 装饰图自己画的）。所以「没写」和「不要」是两回事，这里正好把它们分开。
 */
const CAT_DEFAULTS = {ear: '#ffd5e6', face: '#00000099'};

/** 一只猫。 */
export interface Cat {
    /** 预设的 id，自己画的是 `custom`。 */
    id: string;
    /** 界面上显示的名字。 */
    name?: string;
    /** 谁画的。 */
    author?: string;
    /** 耳朵内侧的颜色，`#00000000` 表示不要内侧。 */
    ear?: string;
    /** 眼睛和嘴的颜色。 */
    face?: string;
    /** 装饰图，最多两张。预设是文件名，自定义是 data URL。 */
    images: string[];
    /** 换一副耳朵轮廓（SVG 路径的 d）。不给就用 2020 年那副。 */
    hatPath?: string;
    /** 配合 hatPath：帽子有多高。 */
    hatHeight?: number;
}

/** 主题里存的那一份。 */
export interface ThemeCat {
    /** 选了哪只预设；自己画的是 `custom`。 */
    id: string;
    /** 自己画的那只，`id === 'custom'` 时才有。 */
    custom?: Omit<Cat, 'id'>;
    /** 眼睛跟着鼠标转。默认不开 —— 它是这个功能里唯一一直有开销的部分。 */
    eyes?: boolean;
}

/*
 * 预设的装饰图。
 *
 * `?url` 而不是内联：28 只猫一共 260 KB，内联进主包的话每个人都要下，而实际上
 * 一次只用得到一只。分成单独的文件，浏览器按 `<image href>` 用到哪张下哪张。
 */
const FILES = import.meta.glob<string>('./cats/*.svg', {query: '?url', import: 'default', eager: true});

const urlOf = (file: string): string => FILES[`./cats/${file}`] ?? '';

/**
 * 内置的猫。
 *
 * 数据是从 Gandi 的 BlockStyle 扩展搬过来的（KYSTEAM 做的那个），作者署名保留在
 * `author` 上。搬过来是因为那是个扩展：装了才有，作品里带着它，换个编辑器就没了；
 * 而这件事本该属于主题。
 */
export const CAT_PRESETS: Cat[] = (presetList as Array<Omit<Cat, 'images'> & {images: string[]}>)
    .map(p => ({
        ...CAT_DEFAULTS,
        ...p,
        images: p.images.map(urlOf).filter(Boolean)
    }));

/**
 * 2020 年那只原版。
 *
 * 没有装饰图 —— 它就是一张猫脸，所以这一只永远在最前面，也是「只想要猫头、
 * 不要花样」时选的那只。
 */
export const PLAIN_CAT: Cat = {
    id: 'scratch-cat',
    name: tm('原版猫'),
    author: 'Scratch',
    ear: '#ffd5e6',
    face: '#00000099',
    images: []
};

export const ALL_CATS: Cat[] = [PLAIN_CAT, ...CAT_PRESETS];

export const catById = (id: string): Cat | undefined => ALL_CATS.find(c => c.id === id);

/**
 * 主题里存的那一份 → 积木库要的那一份。
 *
 * 没开、或者指的猫已经不在了，返回 null（积木库收到 null 就是关掉）。
 */
export const resolveCat = (cat: ThemeCat | null | undefined): Cat | null => {
    if (!cat) {
        return null;
    }
    if (cat.id === 'custom') {
        return cat.custom ? {id: 'custom', ...cat.custom} : null;
    }
    return catById(cat.id) ?? null;
};

/* ---------------- 自己画一只 ---------------- */

/**
 * 给用户下载的模板。
 *
 * 是一张**能直接在画图软件里打开**的 SVG：画布就是装饰图的画布，里面有一层浅灰的
 * 猫脸参考（耳朵、眼睛、嘴在哪），标着 `data-cat-guide`。用户在上面画自己的东西，
 * 存回来再传上来。
 *
 * 参考层为什么要标记：传回来的时候要把它扔掉，不然每只自定义猫都会多一张灰脸。
 * 用属性而不是 id，是因为很多画图软件会重排 id，但不认识的属性一般会原样留着 ——
 * 认不出来也不要紧，见 `readTemplate` 的兜底。
 */
export const makeTemplate = (): string => {
    const {width, height} = CAT_CANVAS;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <title>${t('猫猫头模板')}</title>
  <desc>${t('在此画布上绘制自己的猫头。浅灰色图层仅作参考，将被自动移除；画布范围之外的内容不会显示。')}</desc>
  <g data-cat-guide="1" opacity="0.18" fill="none" stroke="#000" stroke-width="1">
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" stroke-dasharray="3 3"/>
    <path d="M1,33 c2.6,-2.3 5.5,-4.3 8.5,-6.2 c-1,-12.5 5.3,-23.3 8.4,-24.8c3.7,-1.8 16.5,13.1 18.4,15.4 c8.4,-1.3 17,-1.3 25.4,0c1.9,-2.3 14.7,-17.2 18.4,-15.4 c3.1,1.5 9.4,12.3 8.4,24.8c3,1.8 5.9,3.9 8.5,6.1"/>
    <circle cx="30.4" cy="29.8" r="3.4" fill="#000" stroke="none"/>
    <circle cx="44.4" cy="29.8" r="3.4" fill="#000" stroke="none"/>
    <path d="M36.4,37.6c-0.7,0-1.4-0.2-2-0.5" stroke-width="1.6"/>
  </g>
</svg>
`;
};

/**
 * 用户传回来的 SVG → 一只猫。
 *
 * 做三件事：
 *
 * 1. **确认它是 SVG**，不是别的东西改了扩展名；
 * 2. **扔掉参考层**（带 `data-cat-guide` 的），不然灰脸会跟着一起显示；
 * 3. **认一认有没有自定义耳朵**：画布里 id 是 `hat` 的那条路径会拿去当帽子的轮廓。
 *
 * 认不出参考层也不要紧 —— 那只是会多一层浅灰，用户看得见、删得掉，比直接报错好。
 */
export const readTemplate = (svg: string): {image: string; hatPath?: string} | {error: string} => {
    let doc: Document;
    try {
        doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    } catch {
        return {error: t('无法读取此文件')};
    }
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
        return {error: t('这不是一个 SVG 文件')};
    }
    for (const guide of [...root.querySelectorAll('[data-cat-guide]')]) {
        guide.remove();
    }
    const hat = root.querySelector('#hat');
    const hatPath = hat?.getAttribute('d') ?? undefined;
    if (hat) {
        hat.remove();
    }
    const clean = new XMLSerializer().serializeToString(root);
    return {
        image: `data:image/svg+xml;charset=utf8,${encodeURIComponent(clean)}`,
        hatPath: hatPath || undefined
    };
};

/**
 * 从别处读进来的一份（导入的主题、老存档）洗干净。
 *
 * 只认两样东西：预设的 id，和自己画的那只。装饰图必须是 `data:image/`——主题文件
 * 里塞一个外部地址的话，打开这个主题就会往那个地址发请求，那是**打开一份别人给的
 * 主题就被追踪**，不能给。
 */
export const normalizeCat = (raw: unknown): ThemeCat | undefined => {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.slice(0, 40) : '';
    if (!id) {
        return undefined;
    }
    const out: ThemeCat = {id, eyes: r.eyes === true ? true : undefined};
    const rc = r.custom;
    if (rc && typeof rc === 'object') {
        const c = rc as Record<string, unknown>;
        const images = Array.isArray(c.images)
            ? c.images.filter((s): s is string => typeof s === 'string' && s.startsWith('data:image/')).slice(0, 2)
            : [];
        if (images.length) {
            out.custom = {
                name: typeof c.name === 'string' ? c.name.slice(0, 40) : undefined,
                images,
                ear: typeof c.ear === 'string' ? c.ear.slice(0, 32) : undefined,
                face: typeof c.face === 'string' ? c.face.slice(0, 32) : undefined,
                // 路径可以很长，但不该没有上限 —— 一条几十万字符的 d 会把渲染拖死
                hatPath: typeof c.hatPath === 'string' && c.hatPath.length < 4000 ? c.hatPath : undefined,
                hatHeight: typeof c.hatHeight === 'number' && c.hatHeight > 0 && c.hatHeight < 200
                    ? c.hatHeight : undefined
            };
        }
    }
    // 指着 custom 但没有 custom：退回原版猫，别显示成「开着却什么都没有」
    if (out.id === 'custom' && !out.custom) {
        out.id = PLAIN_CAT.id;
    }
    return out;
};
