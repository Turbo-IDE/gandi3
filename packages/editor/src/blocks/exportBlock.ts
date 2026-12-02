import {blocklyColours} from './colours';
import {drawBlock} from './blockThumbs';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';

/**
 * 把一段积木导出成一张图 —— 而且那张 SVG 还是一段积木。
 *
 * 图是给人看的：贴进文档、发到群里、当封面。可一张图只能看不能用，别人照着敲一遍
 * 才拿得到那段脚本。所以导出的 SVG 里另外藏了一份原始 XML（`<metadata>`，base64），
 * 把这个文件拖回工作区就能原样长出来 —— 一份东西两种读法，给人看的和给机器读的。
 *
 * PNG 只有画面。PNG 也能塞文字块，但一个会被各种工具悄悄剥掉的夹层不如没有：要能
 * 拖回来的就导 SVG。
 *
 * ## 为什么要另起一个工作区画
 *
 * 屏幕上那块积木的 SVG 不能直接拿来用：
 *
 * - 颜色、滤镜、渐变都是按 id 引用**这一份文档里**的 defs，复制出去全是断的引用；
 * - 字是画在一块共用的 canvas 上的（core/text_layer.js 会把 `<text>` 设成
 *   display:none），复制出去就是一堆空壳；
 * - 它身上还带着工作区的缩放和滚动变换。
 *
 * blockThumbs 那个离屏工作区本来就是为这些事准备的（它把文字层摘掉了），照它画一遍，
 * 再把算出来的样式一条条写死在元素上 —— 这样这张 SVG 不依赖任何样式表，浏览器直接
 * 打开就是那块积木。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 积木库那个全局。 */
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/** 藏 XML 的那个元素的 id。 */
const DATA_ID = 'gandi-blocks';

/** 四周留白，像素。贴进文档时积木不至于顶着边。 */
const PAD = 8;

/**
 * 要写死在元素上的样式。
 *
 * 只取画得出东西的那些：积木的形状是 `<path>` 加内联的 fill，字才是真正靠样式表活着
 * 的（字体、字号、字重、对齐）。全量抄 computed style 会让文件大上十几倍，而且把一堆
 * 和画面无关的继承值也抄进去。
 */
const INLINE_PROPS = [
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity',
    'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing',
    'text-anchor', 'dominant-baseline', 'display', 'visibility'
];

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** UTF-8 的字符串 → base64。`btoa` 只认 latin1，中文直接抛。 */
const toBase64 = (text: string): string => {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
};

/** 反过来。 */
const fromBase64 = (data: string): string => {
    const binary = atob(data.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
};

/** 把 live 和 clone 两棵树并排走一遍，把算出来的样式写死在 clone 上。 */
const inlineStyles = (live: Element, clone: Element): void => {
    const computed = window.getComputedStyle(live);
    let css = '';
    for (const prop of INLINE_PROPS) {
        const value = computed.getPropertyValue(prop);
        if (value) {
            css += prop + ':' + value + ';';
        }
    }
    if (css) {
        clone.setAttribute('style', css);
    }
    const liveKids = live.children;
    const cloneKids = clone.children;
    for (let i = 0; i < liveKids.length && i < cloneKids.length; i += 1) {
        inlineStyles(liveKids[i], cloneKids[i]);
    }
};

/**
 * 把这块积木引用到的 `url(#…)` 一并搬进这张图。
 *
 * 渐变色的积木（扩展可以声明 `colorGradient`）填的不是一个颜色，而是
 * `fill: url(#blocklyGradient…)`，而那个 `<linearGradient>` 挂在**另一块 svg** 上 ——
 * 积木库故意把它放在 document.body 而不是某个工作区的 defs 里，因为积木会在工作区、
 * 积木栏、拖动层三块 SVG 之间来回跑，放进其中一块，那块一销毁引用就断了。
 *
 * 对导出来说这意味着：只拷积木那一团 SVG 是不够的，引用会指向一个不存在的 id，导出的
 * 图里那块积木是空的。所以这里把引用到的那些定义找出来、拷一份进去。一直找到没有新的
 * 为止 —— 一个定义自己也可能再引用别的（`xlink:href` 串起来的渐变就是这样）。
 *
 * @param clone 已经内联好样式的那份拷贝。
 * @param svg 要写进去的那张图。
 */
const collectDefs = (clone: Element, svg: SVGElement): void => {
    const wanted = new Set<string>();
    const scan = (node: Element): void => {
        for (const attr of Array.from(node.attributes)) {
            const found = attr.value.match(/url\(\s*['"]?#([^)'"]+)['"]?\s*\)/g) ?? [];
            for (const one of found) {
                const id = one.replace(/^url\(\s*['"]?#/, '').replace(/['"]?\s*\)$/, '');
                if (id) {
                    wanted.add(id);
                }
            }
            // xlink:href="#id" —— 渐变继承另一个渐变时用的就是它
            if ((attr.name === 'href' || attr.name === 'xlink:href') && attr.value.startsWith('#')) {
                wanted.add(attr.value.slice(1));
            }
        }
        for (const kid of Array.from(node.children)) {
            scan(kid);
        }
    };
    scan(clone);
    if (!wanted.size) {
        return;
    }
    const defs = document.createElementNS(SVG_NS, 'defs');
    const done = new Set<string>();
    for (;;) {
        const next = [...wanted].filter(id => !done.has(id));
        if (!next.length) {
            break;
        }
        for (const id of next) {
            done.add(id);
            const node = document.getElementById(id);
            if (!node) {
                continue;
            }
            const copy = node.cloneNode(true) as Element;
            defs.appendChild(copy);
            // 拷进来的这一份自己引用了什么，下一轮接着找
            scan(copy);
        }
    }
    if (defs.childNodes.length) {
        svg.appendChild(defs);
    }
};

/** 一张图的地址换成 data URL；换不成（跨域）就留着原样。 */
const embedImage = async (node: Element): Promise<void> => {
    const href = node.getAttribute('href') ||
        node.getAttributeNS(XLINK_NS, 'href') || '';
    if (!href || href.startsWith('data:')) {
        return;
    }
    try {
        const response = await fetch(href);
        const blob = await response.blob();
        const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
        node.setAttribute('href', data);
        node.setAttributeNS(XLINK_NS, 'href', data);
    } catch {
        // 取不回来就留着地址，至少在联网时打开还是对的。
    }
};

export interface BlockPicture {
    /** 独立的 SVG 文档文本。 */
    svg: string;
    width: number;
    height: number;
}

/**
 * 把一段积木 XML 画成一张独立的 SVG。
 *
 * @param xml 这段积木的 XML（一块积木的 `<block>`，往下的 next 链会一起带上）。
 * @param embed 要不要把 XML 藏进去（导 PNG 时用不着）。
 * @returns 画好的 SVG；画不出来就是 null。
 */
export const blocksToSvg = async (
    xml: string, embed?: boolean
): Promise<BlockPicture | null> => {
    const Blockly = blockly();
    if (!Blockly) {
        return null;
    }
    const dom = new DOMParser().parseFromString(xml, 'text/xml');
    const first = dom.documentElement;
    if (!first || first.tagName === 'parsererror') {
        return null;
    }
    const thumb = drawBlock(Blockly, blocklyColours(), first) as Any;
    if (!thumb) {
        return null;
    }
    try {
        const clone = thumb.node.cloneNode(true) as SVGGElement;
        inlineStyles(thumb.node, clone);
        await Promise.all(
            [...clone.querySelectorAll('image')].map(node => embedImage(node))
        );
        const width = Math.ceil(thumb.width) + (PAD * 2);
        const height = Math.ceil(thumb.height) + (PAD * 2);

        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('xmlns', SVG_NS);
        svg.setAttribute('xmlns:xlink', XLINK_NS);
        svg.setAttribute('width', String(width));
        svg.setAttribute('height', String(height));
        svg.setAttribute('viewBox',
            (thumb.x - PAD) + ' ' + (thumb.y - PAD) + ' ' + width + ' ' + height);
        if (embed) {
            /*
             * 原始 XML 藏在这儿，base64。
             *
             * 不直接写 XML：积木里的文字什么都可能有（`<`、`&`、CDATA 的结束标记），
             * 转义一层再被别的工具重排一次就可能坏掉。base64 过一道，代价是大三分之一，
             * 换来的是「怎么搬都不会坏」。
             */
            const meta = document.createElementNS(SVG_NS, 'metadata');
            meta.setAttribute('id', DATA_ID);
            meta.textContent = toBase64(xml);
            svg.appendChild(meta);
        }
        // 渐变、滤镜这些「按 id 引用」的东西要一起搬，见 collectDefs
        collectDefs(clone, svg);
        svg.appendChild(clone);
        const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
        return {
            svg: head + new XMLSerializer().serializeToString(svg),
            width,
            height
        };
    } finally {
        thumb.dispose();
    }
};

/** 存一个文件到用户的下载目录。 */
const save = (blob: Blob, name: string): void => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // 点完立刻撤销会让浏览器来不及读；一会儿再放。
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** 文件名里不能有的字符换成下划线；太长就截短。 */
const safeName = (text: string): string =>
    (text.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 40) || t('积木'));

/** 导出成 SVG，里面带着这段积木的原始数据。 */
export const exportBlocksAsSvg = async (xml: string, name: string): Promise<void> => {
    const picture = await blocksToSvg(xml, true);
    if (!picture) {
        toast.error(t('无法绘制这段积木'));
        return;
    }
    save(new Blob([picture.svg], {type: 'image/svg+xml'}), safeName(name) + '.svg');
};

/** 导出成 PNG。按两倍画，贴到哪儿都不糊。 */
export const exportBlocksAsPng = async (xml: string, name: string): Promise<void> => {
    const picture = await blocksToSvg(xml, false);
    if (!picture) {
        toast.error(t('无法绘制这段积木'));
        return;
    }
    const scale = 2;
    const url = URL.createObjectURL(new Blob([picture.svg], {type: 'image/svg+xml'}));
    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(t('无法绘制这段积木')));
            img.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = picture.width * scale;
        canvas.height = picture.height * scale;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            return;
        }
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>(
            resolve => canvas.toBlob(resolve, 'image/png'));
        if (blob) {
            save(blob, safeName(name) + '.png');
        }
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
    } finally {
        URL.revokeObjectURL(url);
    }
};

/**
 * 一个 SVG 文件里藏着积木吗 —— 藏着就把那段 XML 读出来。
 *
 * @param text SVG 文件的内容。
 * @returns 那段积木的 XML；没有就是 null。
 */
export const blocksFromSvg = (text: string): string | null => {
    if (!text.includes(DATA_ID)) {
        return null;
    }
    try {
        const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
        const meta = doc.getElementById(DATA_ID);
        const data = meta ? (meta.textContent || '') : '';
        if (!data.trim()) {
            return null;
        }
        const xml = fromBase64(data);
        return xml.includes('<block') ? xml : null;
    } catch {
        return null;
    }
};

/** 框的标题栏高，画面单位。比工作区里的 24 略矮一点没关系，导出的图不用留把手的地方。 */
const TITLE_H = 28;

/**
 * 把一个代码框画成一张独立的 SVG：底、填色、标题、框里的每一串积木。
 *
 * 积木不在框的 DOM 里（见 gandi-blocks 的 core/frame.js 文件头），所以不能拿框的 <g>
 * 去拷；框自己也只有一个矩形加一个 HTML 输入框当标题，拷出去标题是空的。这里按模型重画：
 * 框的矩形和颜色读模型，标题自己写成 <text>，每串积木走 `drawBlock`（离屏工作区，已经摘了
 * 文字层，所以同屏标签再多文字也在），再按它在工作区里的坐标摆回去。
 *
 * 积木坐标取 `getRelativeToSurfaceXY`：屏幕外的积木会被视口剔除摘出文档，`contains`
 * 一类判法会误判，这个方法对摘下的积木也算得对。
 *
 * @param frame 积木库的 Blockly.Frame。
 * @returns 画好的 SVG；框里没有能画的东西也会画出空框；画不出来是 null。
 */
export const frameToSvg = async (frame: Any): Promise<BlockPicture | null> => {
    const Blockly = blockly();
    if (!Blockly || !frame) {
        return null;
    }
    const colours = blocklyColours();
    const bounds = frame.getBoundingFrameRect?.();
    const rect = frame.rect_ ?? {};
    const fx = Number(rect.left ?? bounds?.x ?? 0);
    const fy = Number(rect.top ?? bounds?.y ?? 0);
    const fw = Number(rect.width ?? bounds?.width ?? 400);
    const fh = Number(rect.height ?? bounds?.height ?? 300);
    const color = String(frame.color ?? '45, 140, 255');

    const body = document.createElementNS(SVG_NS, 'g');
    const defsHost = document.createElementNS(SVG_NS, 'g');
    // 内容包围盒（工作区坐标），先放框自己，再并上每串积木
    let minX = fx;
    let minY = fy - TITLE_H;
    let maxX = fx + fw;
    let maxY = fy + fh;

    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('x', String(fx));
    bg.setAttribute('y', String(fy - TITLE_H));
    bg.setAttribute('width', String(fw));
    bg.setAttribute('height', String(fh + TITLE_H));
    // 填色是 12% 的透明色，单独打开时底下得有一层实底，不然在深色看图器里发黑
    bg.setAttribute('fill', '#ffffff');
    body.appendChild(bg);
    const fill = document.createElementNS(SVG_NS, 'rect');
    fill.setAttribute('x', String(fx));
    fill.setAttribute('y', String(fy));
    fill.setAttribute('width', String(fw));
    fill.setAttribute('height', String(fh));
    fill.setAttribute('fill', 'rgb(' + color + ')');
    fill.setAttribute('fill-opacity', '0.12');
    fill.setAttribute('stroke', 'rgb(' + color + ')');
    fill.setAttribute('stroke-opacity', '0.45');
    fill.setAttribute('stroke-width', '1');
    body.appendChild(fill);
    const title = document.createElementNS(SVG_NS, 'text');
    title.setAttribute('x', String(fx + 8));
    title.setAttribute('y', String(fy - TITLE_H / 2));
    title.setAttribute('dominant-baseline', 'central');
    title.setAttribute('fill', 'rgb(' + color + ')');
    title.setAttribute('font-size', '14');
    title.setAttribute('font-weight', '600');
    title.setAttribute('font-family', '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif');
    title.setAttribute('xml:space', 'preserve');
    title.textContent = String(frame.title ?? '');
    body.appendChild(title);

    const members: Any[] = frame.getMembers_?.() ??
        (frame.getBlockIds?.() ?? []).map((id: string) => frame.workspace?.getBlockById?.(id));
    // 从上到下、从左到右，叠放次序稳定
    const stacks = members.filter(Boolean).map(block => ({block, xy: block.getRelativeToSurfaceXY()}));
    stacks.sort((a, b) => (a.xy.y - b.xy.y) || (a.xy.x - b.xy.x));
    const blocksGroup = document.createElementNS(SVG_NS, 'g');
    for (const {block, xy} of stacks) {
        let thumb: Any = null;
        try {
            const text = Blockly.Xml.domToText(Blockly.Xml.blockToDom(block, true, undefined, true));
            const dom = new DOMParser().parseFromString(text, 'text/xml');
            if (!dom.documentElement || dom.documentElement.tagName === 'parsererror') {
                continue;
            }
            thumb = drawBlock(Blockly, colours, dom.documentElement);
            if (!thumb) {
                continue;
            }
            const clone = thumb.node.cloneNode(true) as SVGGElement;
            inlineStyles(thumb.node, clone);
            await Promise.all([...clone.querySelectorAll('image')].map(node => embedImage(node)));
            clone.setAttribute('transform', 'translate(' + xy.x + ',' + xy.y + ')');
            collectDefs(clone, defsHost as unknown as SVGElement);
            blocksGroup.appendChild(clone);
            minX = Math.min(minX, xy.x + thumb.x);
            minY = Math.min(minY, xy.y + thumb.y);
            maxX = Math.max(maxX, xy.x + thumb.x + thumb.width);
            maxY = Math.max(maxY, xy.y + thumb.y + thumb.height);
        } catch (err) {
            console.warn('[frame export] 一串积木画不出来', err);
        } finally {
            thumb?.dispose();
        }
    }
    body.appendChild(blocksGroup);

    const width = Math.ceil(maxX - minX) + (PAD * 2);
    const height = Math.ceil(maxY - minY) + (PAD * 2);
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('xmlns:xlink', XLINK_NS);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', (minX - PAD) + ' ' + (minY - PAD) + ' ' + width + ' ' + height);
    // 画布整体的白底，贴 PAD 的那圈边
    const page = document.createElementNS(SVG_NS, 'rect');
    page.setAttribute('x', String(minX - PAD));
    page.setAttribute('y', String(minY - PAD));
    page.setAttribute('width', String(width));
    page.setAttribute('height', String(height));
    page.setAttribute('fill', '#ffffff');
    svg.appendChild(page);
    // collectDefs 每串积木往传进去的节点里 append 一个 <defs>，全部搬过来
    while (defsHost.firstChild) {
        svg.appendChild(defsHost.firstChild);
    }
    svg.appendChild(body);
    return {
        svg: '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg),
        width,
        height
    };
};

/** 导出框为 SVG 文件。 */
export const exportFrameAsSvg = async (frame: Any): Promise<void> => {
    const picture = await frameToSvg(frame);
    if (!picture) {
        toast.error(t('无法绘制此代码框'));
        return;
    }
    save(new Blob([picture.svg], {type: 'image/svg+xml'}),
        safeName(String(frame?.title ?? '') || t('代码框')) + '.svg');
};

/** 复制框的 SVG 文本到剪贴板。 */
export const copyFrameAsSvg = async (frame: Any): Promise<void> => {
    const picture = await frameToSvg(frame);
    if (!picture) {
        toast.error(t('无法绘制此代码框'));
        return;
    }
    try {
        await navigator.clipboard.writeText(picture.svg);
        toast.success(t('已复制为 SVG'));
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
    }
};

