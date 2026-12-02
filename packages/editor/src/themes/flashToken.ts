/**
 * 主题工作室里点一个颜色条目：界面上用到这个颜色令牌的部件，用强调色描边淡入淡出一次。
 *
 * 浏览器没有「哪些元素用了某个 CSS 变量」的接口，这里扫样式表近似：把声明里写了
 * `var(--g-<令牌>)` 的规则找出来，去掉 :hover / ::before 这类状态和伪元素，拿剩下的选择器
 * 去匹配当前页面上看得见的元素。覆盖不到的（画布、Blockly 的 SVG、写在行内样式里的、经别的
 * 变量间接引用的）就不闪，不去追。
 *
 * 描边用元素自己的 inset 阴影、不用 outline：outline 会被祖先的 overflow: hidden 裁掉，
 * 面板里一大半元素都在这种祖先里。
 */

const MAX_ELEMENTS = 400;
const DURATION_MS = 600;

let index: {sheets: number; byToken: Map<string, string[]>} | null = null;

/** 选择器里不影响「是哪个元素」的状态和伪元素。 */
const STATES = /::?(?:hover|focus|focus-visible|focus-within|active|visited|disabled|checked|before|after|placeholder|selection|first-line|first-letter|-webkit-[a-z-]+|-moz-[a-z-]+)/g;

const walk = (rules: CSSRuleList, visit: (rule: CSSStyleRule) => void): void => {
    for (const rule of Array.from(rules)) {
        if ((rule as CSSStyleRule).selectorText !== undefined && (rule as CSSStyleRule).style) {
            visit(rule as CSSStyleRule);
        } else if ((rule as CSSGroupingRule).cssRules) {
            walk((rule as CSSGroupingRule).cssRules, visit);
        }
    }
};

const buildIndex = (): Map<string, string[]> => {
    const byToken = new Map<string, string[]>();
    const used = /var\(\s*--g-([a-z0-9-]+)/g;
    for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
            rules = sheet.cssRules;
        } catch {
            // 跨域样式表读不了
            continue;
        }
        walk(rules, rule => {
            const text = rule.style.cssText;
            if (!text.includes('var(--g-')) {
                return;
            }
            const selectors = rule.selectorText
                .split(',')
                .map(s => s.replace(STATES, '').trim())
                // 根、html、body 上的变量定义铺满整页，闪它没有意义
                .filter(s => s && !/^(?::root|html|body)(?![\w-])/.test(s) && !s.endsWith('>'));
            if (selectors.length === 0) {
                return;
            }
            for (const match of text.matchAll(used)) {
                const list = byToken.get(match[1]) ?? [];
                list.push(...selectors);
                byToken.set(match[1], list);
            }
        });
    }
    return byToken;
};

const tokenIndex = (): Map<string, string[]> => {
    // 样式表一多（热更新、懒加载的面板样式）就重建
    const sheets = document.styleSheets.length;
    if (!index || index.sheets !== sheets) {
        index = {sheets, byToken: buildIndex()};
    }
    return index.byToken;
};

const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
        r.top < window.innerHeight && r.left < window.innerWidth;
};

/** 闪一下用到 `--g-<token>` 的部件。返回闪了几个。 */
export const flashToken = (token: string): number => {
    const root = getComputedStyle(document.documentElement);
    const motion = parseFloat(root.getPropertyValue('--g-motion'));
    if (Number.isFinite(motion) && motion <= 0.1) {
        return 0;
    }
    const selectors = Array.from(new Set(tokenIndex().get(token) ?? []));
    const found = new Set<Element>();
    for (const selector of selectors) {
        let list: NodeListOf<Element>;
        try {
            list = document.querySelectorAll(selector);
        } catch {
            continue;
        }
        for (const el of Array.from(list)) {
            // 工作室自己那一栏是在改颜色的地方，别跟着闪
            if (!el.closest('.tp') && visible(el)) {
                found.add(el);
                if (found.size >= MAX_ELEMENTS) {
                    break;
                }
            }
        }
        if (found.size >= MAX_ELEMENTS) {
            break;
        }
    }
    // 这个令牌本身就是强调色时，描边换成文字色，不然画在自己身上看不见
    const own = root.getPropertyValue(`--g-${token}`).trim();
    const accent = root.getPropertyValue('--g-accent').trim();
    const ring = own && own === accent ? root.getPropertyValue('--g-text').trim() : accent;
    const clear = 'inset 0 0 0 2px transparent';
    const lit = `inset 0 0 0 2px ${ring}`;
    const duration = DURATION_MS * (Number.isFinite(motion) ? motion : 1);
    for (const el of found) {
        el.animate(
            [{boxShadow: clear}, {boxShadow: lit, offset: 0.3}, {boxShadow: clear}],
            {duration, easing: 'ease-in-out', composite: 'add'}
        );
    }
    return found.size;
};
