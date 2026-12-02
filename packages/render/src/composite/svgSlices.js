/**
 * @fileoverview
 * 把造型编辑器（paint2）画的造型按绘制顺序拆成几片，给舞台合成用。设计见 gandi-gui-3.0 的
 * docs/stage-compositing-design.md 第 3 节。
 *
 * 渲染器把整张 SVG 栅格化成一张纹理，造型根就成了一个隔离组：里面的混合模式只和同一张造型
 * 里画在它下面的图形混，碰不到背景和别的角色；背景模糊在 SVG 里根本没有写法，舞台上不画。
 * 要让这两样和舞台上的一切合成，造型得拆开：连着的普通内容并成一片，每个用了混合模式或
 * 背景模糊的单元单独一片，各自栅格化成一张纹理，渲染器一遍一遍往上画（SVGSkin.getCompositePasses）。
 *
 * 这里只管 DOM 和装载：认出来、展开成单元、切片、做出每片的 SVG 和背景模糊的遮罩，拼成一张交给
 * 浏览器变成图片。不碰 GL。整张造型不受任何影响 —— 一切都做在克隆出来的文档上。
 */
const {serializeSvgToString} = require('scratch-svg-renderer');

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 画得出东西的元素。别的（defs、style、clipPath、渐变、滤镜……）每片原样留着，不是单元。 */
const GRAPHICS = new Set([
    'g', 'a', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'text', 'image', 'use', 'foreignObject', 'svg', 'switch'
]);

/** 不隔离时要往里走的容器。 */
const CONTAINERS = new Set(['g', 'a']);

/**
 * @param {Element} element - 元素。
 * @returns {boolean} 画得出东西（可能是单元，或者要往里走的容器）。
 */
const isGraphics = element => element.namespaceURI === SVG_NS && GRAPHICS.has(element.localName);

/** 合成器认得的混合模式：CSS 合成规范里除 normal 以外的十五种。 */
const BLEND_MODES = new Set([
    'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
    'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
]);

/**
 * 没有根标记（data-p2-composite）的造型 —— 这个标记出现之前存的都是 —— 先按属性粗筛一遍：
 * 写了混合模式，或者效果里有背景模糊。只看这几个属性，不看整份原文：位图造型的原文是几兆的
 * data URI，一个元素一个元素地看属性比在原文里找字要省。
 * @const {string}
 */
const CANDIDATES = '[style*="mix-blend-mode" i], [mix-blend-mode], [data-p2-fx*="backgroundBlur"], [data-p2-backdrop]';

/** 遮罩里把位图的覆盖范围涂满用的滤镜；见 paintCoverage。 */
const COVERAGE_FILTER = 'gandi-composite-coverage';

/** 遮罩里一律去掉的：透明度、滤镜、混合。 */
const COVERAGE_DROPPED = ['opacity', 'fill-opacity', 'stroke-opacity', 'stop-opacity', 'filter', 'mix-blend-mode'];

/**
 * 行内 style 拆成「属性 → 值」。后写的盖过先写的，和 CSS 一样。
 * @param {Element} element - 元素。
 * @returns {?Map<string, string>} 没有 style 是 null。
 */
const parseStyle = element => {
    const text = element.getAttribute('style');
    if (!text) return null;
    const style = new Map();
    for (const declaration of text.split(';')) {
        const colon = declaration.indexOf(':');
        if (colon === -1) continue;
        style.set(
            declaration.slice(0, colon).trim()
                .toLowerCase(),
            declaration.slice(colon + 1).replace(/!\s*important\s*$/i, '')
                .trim()
        );
    }
    return style;
};

/**
 * 元素上写的某个样式：style 里的优先于同名的表现属性。
 * @param {Element} element - 元素。
 * @param {?Map<string, string>} style - 它的 parseStyle。
 * @param {string} property - 属性名。
 * @returns {?string} 没写是 null。
 */
const declared = (element, style, property) => {
    if (style && style.has(property)) return style.get(property);
    const value = element.getAttribute(property);
    return value === null ? null : value.trim();
};

/**
 * 把一个样式从元素上去掉，属性和 style 里的都去。
 * @param {Element} element - 元素。
 * @param {string} property - 属性名。
 */
const removeDeclaration = (element, property) => {
    element.removeAttribute(property);
    const text = element.getAttribute('style');
    if (!text || text.toLowerCase().indexOf(property) === -1) return;
    const kept = text.split(';').filter(declaration => {
        const colon = declaration.indexOf(':');
        return colon !== -1 && declaration.slice(0, colon).trim()
            .toLowerCase() !== property;
    });
    if (kept.length > 0) {
        element.setAttribute('style', kept.join(';'));
    } else {
        element.removeAttribute('style');
    }
};

/**
 * @param {?string} value - 根上的 width / height。
 * @returns {number} 像素数；带别的单位（%、cm……）或者没写是 NaN。
 */
const pixels = value => (/^\s*[+]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?(px)?\s*$/i.test(value || '') ? parseFloat(value) : NaN);

/**
 * @param {string} value - 不透明度，数字或百分数。
 * @returns {number} 0–1；认不出来按 1（CSS 丢掉写错的声明）。
 */
const opacityValue = value => {
    const number = parseFloat(value);
    if (!isFinite(number)) return 1;
    return value.trim().endsWith('%') ? number / 100 : number;
};

/**
 * 这个元素自己是不是隔离组：透明度不足 1、有滤镜、遮罩、裁剪、混合模式、isolation: isolate。
 * 背景模糊另算，见 collectUnits。
 * @param {Element} element - 元素。
 * @param {?Map<string, string>} style - 它的 parseStyle。
 * @returns {boolean} 隔离。
 */
const isolates = (element, style) => {
    const opacity = declared(element, style, 'opacity');
    if (opacity !== null && opacityValue(opacity) < 1) return true;
    for (const property of ['filter', 'mask', 'clip-path']) {
        const value = declared(element, style, property);
        if (value !== null && value !== '' && value !== 'none') return true;
    }
    const blend = declared(element, style, 'mix-blend-mode');
    if (blend !== null && blend !== '' && blend.toLowerCase() !== 'normal') return true;
    const isolation = declared(element, style, 'isolation');
    return isolation !== null && isolation.toLowerCase() === 'isolate';
};

/**
 * @param {Element} element - 元素。
 * @param {?Map<string, string>} style - 它的 parseStyle。
 * @returns {string} 合成器要做的混合模式；不认得的（plus-lighter 之类）按 normal，留给浏览器在片内画。
 */
const blendOf = (element, style) => {
    const value = declared(element, style, 'mix-blend-mode');
    const mode = value === null ? 'normal' : value.toLowerCase();
    return BLEND_MODES.has(mode) ? mode : 'normal';
};

/**
 * 元素（连同它自己的变换）到 SVG 根坐标的缩放，按 paint2 的 scaleOf：两根轴里伸得长的那根。
 *
 * 一项一项乘 transform.baseVal 里的矩阵，不用 consolidate() —— 那个会把列表改写成一个
 * matrix(...)，写回属性里，整张造型序列化出来就和原来不一样了。
 * @param {Element} element - 元素。
 * @param {Element} root - SVG 根；它自己的 viewBox 不算。
 * @returns {number} 缩放。
 */
const scaleToRoot = (element, root) => {
    let a = 1;
    let b = 0;
    let c = 0;
    let d = 1;
    for (let node = element; node && node !== root; node = node.parentNode) {
        const list = node.transform && node.transform.baseVal;
        if (!list) continue;
        for (let i = list.numberOfItems - 1; i >= 0; i--) {
            const m = list.getItem(i).matrix;
            const na = (m.a * a) + (m.c * b);
            const nb = (m.b * a) + (m.d * b);
            const nc = (m.a * c) + (m.c * d);
            const nd = (m.b * c) + (m.d * d);
            a = na;
            b = nb;
            c = nc;
            d = nd;
        }
    }
    return Math.max(Math.hypot(a, b), Math.hypot(c, d));
};

/**
 * 背景模糊的高斯 σ，造型根坐标。
 *
 * 新造型把它写成扁平的 data-p2-backdrop，已经换算好了；老造型只有 data-p2-fx 那份效果 JSON：
 * 开着的 backgroundBlur 的 blur 相加再 /2（paint2 的 blurRadius）是元素自己坐标里的 σ，
 * 再乘元素到根的缩放。
 * @param {Element} element - 元素。
 * @param {Element} root - SVG 根。
 * @returns {number} σ；没有背景模糊是 0。
 */
const backdropOf = (element, root) => {
    const flat = element.getAttribute('data-p2-backdrop');
    if (flat !== null) {
        const sigma = parseFloat(flat);
        return isFinite(sigma) && sigma > 0 ? sigma : 0;
    }
    const fx = element.getAttribute('data-p2-fx');
    if (!fx || fx.indexOf('backgroundBlur') === -1) return 0;
    let effects;
    try {
        effects = JSON.parse(fx);
    } catch (e) {
        return 0;
    }
    if (!Array.isArray(effects)) return 0;
    let blur = 0;
    for (const effect of effects) {
        if (effect && effect.kind === 'backgroundBlur' && effect.on !== false && Number(effect.blur) > 0) {
            blur += Number(effect.blur);
        }
    }
    return blur > 0 ? (blur / 2) * scaleToRoot(element, root) : 0;
};

/**
 * @param {Element} element - 单元。
 * @returns {boolean} 画的东西里有文字（text，或者可能放着 HTML 文字的 foreignObject）。
 */
const hasText = element => element.localName === 'text' || element.localName === 'foreignObject' ||
    element.querySelector('text, foreignObject') !== null;

/**
 * 按绘制顺序把造型展开成单元。
 *
 * 不隔离的组（g、a）往里走，里面的元素照样和舞台混；其余画得出东西的元素 —— 叶子、隔离组 ——
 * 各是一个单元。带背景模糊的组也当一个单元：模糊的是整个组身后的东西，按整个组的形状（CSS
 * 里 backdrop-filter 同样自成一组）。display: none 的什么都不画，不当单元。
 *
 * 单元记成从根往下的子元素下标，克隆出来的文档照着这串下标就找得到同一个元素。
 * @param {SVGSVGElement} root - SVG 根。
 * @returns {Array<{path: Array<number>, mode: string, backdropBlur: number, text: boolean}>} 单元；text 是里面有
 *     文字（见 layoutSlices）。
 */
const collectUnits = root => {
    const units = [];
    const visit = (parent, path) => {
        const children = parent.children;
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (!isGraphics(child)) continue;
            const style = parseStyle(child);
            if (declared(child, style, 'display') === 'none') continue;
            const at = path.concat(i);
            const backdropBlur = backdropOf(child, root);
            if (CONTAINERS.has(child.localName) && backdropBlur === 0 && !isolates(child, style)) {
                visit(child, at);
                continue;
            }
            units.push({path: at, mode: blendOf(child, style), backdropBlur, text: hasText(child)});
        }
    };
    visit(root, []);
    return units;
};

/**
 * 这张造型会不会要合成：paint2 的 SVG 根上有 data-p2-composite，或者（老造型没有这个标记）
 * 哪个元素写了混合模式、带着背景模糊。只是粗筛，定论在 planSlices。
 * @param {SVGSVGElement} svgTag - loadEditorSvg 读出来的造型；别的 SVG 不该拿来问。
 * @returns {boolean} 值得展开看看。
 */
const mayComposite = svgTag => svgTag.hasAttribute('data-p2-composite') ||
    svgTag.querySelector(CANDIDATES) !== null;

/**
 * 切片：连着的普通单元并成一片，每个特殊单元（混合不是 normal，或背景模糊 σ > 0）单独一片。
 * @param {SVGSVGElement} svgTag - 造型。
 * @returns {?{units: Array<object>, slices: Array<object>}} 没有特殊单元就不是合成造型，null。
 *     每片是 {first, last, special, mode, backdropBlur, text}，first..last 是它的单元下标。
 */
const planSlices = svgTag => {
    // 拼版按根的 width / height 排格子，那得是图片自己的像素尺寸：只认纯数字（或 px）。
    if (!(pixels(svgTag.getAttribute('width')) > 0) || !(pixels(svgTag.getAttribute('height')) > 0)) return null;
    const units = collectUnits(svgTag);
    const slices = [];
    let special = false;
    for (let i = 0; i < units.length; i++) {
        const unit = units[i];
        if (unit.mode !== 'normal' || unit.backdropBlur > 0) {
            special = true;
            slices.push({
                first: i,
                last: i,
                special: true,
                mode: unit.mode,
                backdropBlur: unit.backdropBlur,
                text: unit.text
            });
            continue;
        }
        const previous = slices[slices.length - 1];
        if (previous && !previous.special) {
            previous.last = i;
            previous.text = previous.text || unit.text;
        } else {
            slices.push({first: i, last: i, special: false, mode: 'normal', backdropBlur: 0, text: unit.text});
        }
    }
    return special ? {units, slices} : null;
};

/**
 * @param {Element} root - 根。
 * @param {Array<number>} path - 子元素下标。
 * @returns {Element} 那个元素。
 */
const follow = (root, path) => {
    let element = root;
    for (const index of path) {
        element = element.children[index];
    }
    return element;
};

/**
 * 一片：克隆整张，去掉不在这片里的单元，特殊单元自己的混合模式去掉（合成器来做）。
 *
 * 去掉的单元里要是有带 id 的元素，别处可能引用着它（<use>、textPath、放在组里的 clipPath），
 * 就挪进一个 <defs>：不画，但照样引用得到。<defs> 和其他不画的东西本来就不是单元，每片都在；
 * 放进拼版时根上那一层不画的挪到拼版上只留一份（hoist）。
 * @param {SVGSVGElement} svgTag - 造型。
 * @param {object} plan - planSlices 的结果。
 * @param {object} slice - 其中一片。
 * @param {boolean} hoist - 去掉根上那一层不画的元素（拼版上已经有一份）。
 * @returns {{root: SVGSVGElement, unit: ?Element}} 这片的 SVG，特殊片的那个单元。
 */
const sliceDocument = (svgTag, plan, slice, hoist) => {
    const root = svgTag.cloneNode(true);
    const elements = plan.units.map(unit => follow(root, unit.path));
    if (hoist) {
        for (const child of Array.from(root.children)) {
            if (!isGraphics(child)) root.removeChild(child);
        }
    }
    let holder = null;
    for (let i = 0; i < elements.length; i++) {
        if (i >= slice.first && i <= slice.last) continue;
        const element = elements[i];
        if (element.hasAttribute('id') || element.querySelector('[id]') !== null) {
            if (!holder) {
                holder = root.ownerDocument.createElementNS(SVG_NS, 'defs');
                root.appendChild(holder);
            }
            holder.appendChild(element);
        } else {
            element.parentNode.removeChild(element);
        }
    }
    const unit = slice.special ? elements[slice.first] : null;
    if (unit) removeDeclaration(unit, 'mix-blend-mode');
    return {root, unit};
};

/**
 * 从 element 往上找 fill / stroke 继承下来是什么。
 * @param {Element} element - 从它自己开始找。
 * @param {string} property - fill 或 stroke。
 * @param {Element} root - 找到根为止。
 * @returns {string} 值；都没写就是初始值（fill 黑、stroke none）。
 */
const inheritedPaint = (element, property, root) => {
    for (let node = element; node && node.nodeType === 1; node = node.parentNode) {
        const value = declared(node, parseStyle(node), property);
        if (value !== null && value !== '' && value !== 'inherit') return value;
        if (node === root) break;
    }
    return property === 'fill' ? 'black' : 'none';
};

/** 定义用的元素：里面的东西不画，涂遮罩时不碰（遮罩、裁剪、图案的内容本身就是形状或亮度）。 */
const DEFINITIONS = 'defs, clipPath, mask, pattern, marker, symbol, linearGradient, radialGradient, filter';

/**
 * 把一个单元涂成它的覆盖范围：填充、描边一律不透明的黑，透明度、滤镜、混合都去掉。背景模糊按
 * 形状模糊，和填充的不透明度无关 —— 20% 的白玻璃，底下照样整片模糊。
 *
 * 位图没有「填充」可涂，保留它自己的形状：有像素的地方算覆盖，再淡也算（一个滤镜把 alpha 放大
 * 到满）。
 * @param {Element} unit - 单元。
 * @param {SVGSVGElement} root - 它所在的根。
 */
const paintCoverage = (unit, root) => {
    // 单元自己的填充、描边先按继承下来的定死在它身上：它外面那几层不隔离的组可能写着渐变、半透明。
    const fill = inheritedPaint(unit, 'fill', root);
    const stroke = inheritedPaint(unit, 'stroke', root);
    const elements = [unit].concat(Array.from(unit.getElementsByTagName('*')).filter(element => {
        const definition = element.parentNode.closest(DEFINITIONS);
        return !definition || !unit.contains(definition);
    }));
    let images = false;
    for (const element of elements) {
        if (element.matches(DEFINITIONS)) continue;
        const style = parseStyle(element);
        for (const property of ['fill', 'stroke']) {
            const value = declared(element, style, property);
            if (value === null || value === '' || value === 'none' || value === 'inherit') continue;
            removeDeclaration(element, property);
            element.setAttribute(property, '#000');
        }
        for (const property of COVERAGE_DROPPED) {
            removeDeclaration(element, property);
        }
        if (element.localName === 'image') {
            element.setAttribute('filter', `url(#${COVERAGE_FILTER})`);
            images = true;
        }
    }
    removeDeclaration(unit, 'fill');
    removeDeclaration(unit, 'stroke');
    unit.setAttribute('fill', fill === 'none' ? 'none' : '#000');
    unit.setAttribute('stroke', stroke === 'none' ? 'none' : '#000');
    unit.setAttribute('fill-opacity', '1');
    unit.setAttribute('stroke-opacity', '1');
    if (images) {
        const doc = root.ownerDocument;
        const defs = doc.createElementNS(SVG_NS, 'defs');
        const filter = doc.createElementNS(SVG_NS, 'filter');
        filter.setAttribute('id', COVERAGE_FILTER);
        const transfer = doc.createElementNS(SVG_NS, 'feComponentTransfer');
        const alpha = doc.createElementNS(SVG_NS, 'feFuncA');
        alpha.setAttribute('type', 'linear');
        alpha.setAttribute('slope', '255');
        transfer.appendChild(alpha);
        filter.appendChild(transfer);
        defs.appendChild(filter);
        root.insertBefore(defs, root.firstChild);
    }
};

/** 拼版里格子之间空出来的边，造型坐标。 */
const SHEET_GAP = 2;

/**
 * 每片（和每张遮罩）的 SVG 放进哪张图里。
 *
 * 一张 SVG 变成图片，浏览器要开一个独立文档，光这一步就是几毫秒，和内容多少关系不大：一片一张
 * 图时，切成十几片的造型装载要多花上百毫秒，全压在主线程上；造型编辑器每 100 毫秒推一次预览，
 * 装载比这慢，拖着图形时舞台就一直等不到新图。所以没有文字的片都拼进一张「拼版」，只多开一个
 * 文档：每片是拼版里的一格，一个嵌套的 <svg> —— 就是那一片自己的根（同一个 viewBox、同样裁在
 * 自己的视口里），换了个位置；根上那层 <defs>、<style> 在拼版上只放一份。栅格化时用 drawImage 的
 * 源矩形取一格（见 SVGSkin._rasterise）。图形、渐变、图案、滤镜这样取出来和单独一张图画的一样：几遍
 * 按合成公式叠回去，和整张最多差三个灰度级（偶尔有零星一两个边缘像素多差一点）。
 *
 * 文字不行：从一张比格子大的图里取一格，浏览器排字、给字形抗锯齿的方式不一样，字形会挪零点几个
 * 像素（量过：2 倍时两成的字边像素差 8 级以上），和整张对不上，替身换成几遍时字会抖一下。有文字的
 * 片（和遮罩）各自单独一张图，整张画，和整张造型的画法一样。
 *
 * 遮罩的格子排在所有颜色片后面：同一个 id 在拼版里出现好几份时，引用认的是第一份，那得是没涂黑的。
 * @param {SVGSVGElement} svgTag - 造型。
 * @param {object} plan - planSlices 的结果。
 * @returns {{documents: Array<SVGSVGElement>, places: Array<{colour: object, mask: ?object}>}} 要交给浏览器的
 *     几张 SVG，和每片的颜色、遮罩在哪：`{document, box}`，document 是 documents 的下标，box 是拼版里的
 *     格子 `{x, y, width, height}`（拼版坐标 = 拼版图片的像素），单独一张的是 null（整张画）。
 */
const layoutSlices = (svgTag, plan) => {
    const width = pixels(svgTag.getAttribute('width'));
    const height = pixels(svgTag.getAttribute('height'));
    const jobs = [];
    plan.slices.forEach((slice, index) => jobs.push({slice, index, mask: false}));
    plan.slices.forEach((slice, index) => {
        if (slice.backdropBlur > 0) jobs.push({slice, index, mask: true});
    });
    const documents = [];
    const places = plan.slices.map(() => ({colour: null, mask: null}));
    const cells = jobs.filter(job => !job.slice.text);
    if (cells.length > 0) {
        const pitchX = Math.ceil(width) + SHEET_GAP;
        const pitchY = Math.ceil(height) + SHEET_GAP;
        const columns = Math.ceil(Math.sqrt(cells.length));
        const rows = Math.ceil(cells.length / columns);
        const sheet = svgTag.ownerDocument.createElementNS(SVG_NS, 'svg');
        for (const attribute of Array.from(svgTag.attributes)) {
            if (attribute.name.startsWith('xmlns:')) {
                sheet.setAttributeNS('http://www.w3.org/2000/xmlns/', attribute.name, attribute.value);
            }
        }
        sheet.setAttribute('version', '1.1');
        sheet.setAttribute('width', String(columns * pitchX));
        sheet.setAttribute('height', String(rows * pitchY));
        sheet.setAttribute('viewBox', `0 0 ${columns * pitchX} ${rows * pitchY}`);
        for (const child of Array.from(svgTag.children)) {
            if (!isGraphics(child)) sheet.appendChild(child.cloneNode(true));
        }
        cells.forEach((job, i) => {
            const x = (i % columns) * pitchX;
            const y = Math.floor(i / columns) * pitchY;
            const {root, unit} = sliceDocument(svgTag, plan, job.slice, true);
            if (job.mask) paintCoverage(unit, root);
            root.setAttribute('x', String(x));
            root.setAttribute('y', String(y));
            root.setAttribute('overflow', 'hidden');
            sheet.appendChild(root);
            places[job.index][job.mask ? 'mask' : 'colour'] = {document: 0, box: {x, y, width, height}};
        });
        documents.push(sheet);
    }
    for (const job of jobs) {
        if (!job.slice.text) continue;
        const {root, unit} = sliceDocument(svgTag, plan, job.slice, false);
        if (job.mask) paintCoverage(unit, root);
        places[job.index][job.mask ? 'mask' : 'colour'] = {document: documents.length, box: null};
        documents.push(root);
    }
    return {documents, places};
};

/**
 * 把拼版（和有文字的几片）交给浏览器变成图片，和整张造型同一个序列化（带字体）、同一种 blob。
 *
 * 都到了才回调一次；有一张失败就回调 null（这张造型就不合成了，照旧画整张）。
 * @param {SVGSVGElement} svgTag - 造型。
 * @param {object} plan - planSlices 的结果。
 * @param {function(?Array<object>)} done - 拿到按绘制顺序的 `[{colour, mask, mode, backdropBlur}]`：
 *     colour / mask 是 `{image, box}`，从 image 里取 box 那一格画（box 是 null 就整张画）；没有遮罩是 null。
 * @returns {{cancel: function}} 作废：不再回调，blob 放掉。
 */
const loadSlices = (svgTag, plan, done) => {
    const {documents, places} = layoutSlices(svgTag, plan);
    const releases = [];
    let remaining = documents.length;
    let failed = false;
    let cancelled = false;
    // 图片总是异步回调的，回调到这里时 images 早已填好。
    let images = null;
    const settle = () => {
        remaining--;
        if (remaining > 0 || cancelled) return;
        const at = place => (place ? {image: images[place.document], box: place.box} : null);
        done(failed ? null : plan.slices.map((slice, i) => ({
            colour: at(places[i].colour),
            mask: at(places[i].mask),
            mode: slice.mode,
            backdropBlur: slice.backdropBlur
        })));
    };
    images = documents.map(svg => {
        const text = serializeSvgToString(svg, true /* shouldInjectFonts */);
        const image = document.createElement('img');
        let source = null;
        const release = abort => {
            image.onload = null;
            image.onerror = null;
            // 还在路上的先撤掉请求再放 blob，不然浏览器去取一个已经放掉的 blob，控制台报一条
            // ERR_FILE_NOT_FOUND。
            if (abort) image.removeAttribute('src');
            if (source) {
                URL.revokeObjectURL(source);
                source = null;
            }
        };
        releases.push(release);
        image.onload = () => {
            release(false);
            settle();
        };
        image.onerror = () => {
            release(false);
            failed = true;
            settle();
        };
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' &&
            typeof Blob !== 'undefined') {
            source = URL.createObjectURL(new Blob([text], {type: 'image/svg+xml'}));
            image.src = source;
        } else {
            image.src = `data:image/svg+xml;utf8,${encodeURIComponent(text)}`;
        }
        return image;
    });
    return {
        cancel () {
            cancelled = true;
            for (const release of releases) release(true);
        }
    };
};

module.exports = {
    mayComposite,
    planSlices,
    layoutSlices,
    loadSlices
};
