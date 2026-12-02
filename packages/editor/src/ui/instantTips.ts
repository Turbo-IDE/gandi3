import './instantTips.css';

/**
 * 悬停即显的提示，接管 `[data-instant-tips]` 范围里所有控件的 `title`。
 *
 * 原生 `title` 要停住半秒到一秒才出来，时长由浏览器定，网页改不了 —— 造型编辑器的工具条、
 * 属性栏全是图标和缩写，名字和快捷键得等一下才看得到。所以在范围里一碰到带 `title` 的元素就
 * 自己画一个；悬停期间把它的 `title` 摘下来（否则系统那个过一会儿还会再冒一个），移开时原样
 * 放回去。组件照旧只写 `title`，不用改。
 *
 * 文字里最后用两个以上空格隔开的那一段，长得像键位（`V`、`Ctrl + Z`、`Shift + [`）时画成按键：
 * 这是编辑器里「名字  键位」的统一写法，见 paint2 的 toolTitle。
 *
 * 不弹的时候：触屏、按着鼠标（拖数字、拖滑杆）、刚点过还没移开的那个控件。按下、滚动、按键、
 * 窗口失焦都收起。
 */

const SCOPE = '[data-instant-tips]';
/**
 * 编辑器其余地方（顶栏、面板页头、角色栏……）也接管，但停一下才出：原生的要等一秒多，
 * 用户嫌慢记不住按钮（反馈 #621）；完全即显的话，鼠标扫过一排列表行会一路闪。
 * 范围是编辑器挂载的那个元素（boot 里立的旗），嵌在社区站里不碰宿主页面。
 */
const QUICK_SCOPE = '[data-quick-tips]';
const QUICK_DELAY_MS = 250;
const GAP = 6;
const EDGE = 8;

// readable() 写得出来的那些：修饰键、单个字母数字、F 键、方向、符号键，以及几个键的中文名
const KEY = String.raw`(?:Ctrl|Alt|Shift|Cmd|Esc|Delete|Tab|Enter|Space|Backspace|空格|回车|退格|F\d{1,2}|[A-Z0-9]|[←→↑↓\[\]\\/;,.=\-` + '`' + `'])`; // @i18n-ignore
const COMBO = new RegExp(String.raw`^${KEY}(?:\s*\+\s*${KEY})*$`);

/** 「名字  键位」拆成两半；最后一段不像键位就整句当名字。 */
export const splitTip = (text: string): {label: string; keys: string[] | null} => {
    const trimmed = text.trim();
    const at = trimmed.search(/\s{2,}(?=\S+(?:\s\+\s\S+)*$)/);
    if (at > 0) {
        const tail = trimmed.slice(at).trim();
        if (!tail.includes('\n') && COMBO.test(tail)) {
            return {label: trimmed.slice(0, at).trim(), keys: tail.split(/\s*\+\s*/)};
        }
    }
    return {label: trimmed, keys: null};
};

let installed = false;
let tip: HTMLDivElement | null = null;
/** 正挂着提示的元素，它的 title 暂时收在 stash 里。 */
let current: Element | null = null;
let stash = '';
/** 摘 title 时顺手补上的 aria-label（图标按钮的名字原本就靠 title），放回时一起拿掉。 */
let addedLabel = false;
/** 刚点过的那个：指针离开它之前不再弹。 */
let quiet: Element | null = null;
let watcher: MutationObserver | null = null;
/** 快速范围里等着弹的那个，和它的定时器。 */
let pending: Element | null = null;
let pendingTimer: number | null = null;

const cancelPending = (): void => {
    if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }
    pending = null;
};

const ensureTip = (): HTMLDivElement => {
    if (!tip) {
        tip = document.createElement('div');
        tip.className = 'g-tip';
        tip.setAttribute('role', 'tooltip');
        tip.hidden = true;
        document.body.appendChild(tip);
    }
    return tip;
};

const fill = (box: HTMLDivElement, text: string): void => {
    const {label, keys} = splitTip(text);
    box.replaceChildren();
    if (label) {
        const span = document.createElement('span');
        span.className = 'g-tip-label';
        span.textContent = label;
        box.appendChild(span);
    }
    if (keys) {
        const group = document.createElement('span');
        group.className = 'g-tip-keys';
        for (const key of keys) {
            const kbd = document.createElement('kbd');
            kbd.textContent = key;
            group.appendChild(kbd);
        }
        box.appendChild(group);
    }
};

/**
 * 默认放在元素正下方，下面放不下就放上面；左右夹在视口里。
 *
 * 外层写了 `data-tip-side="top"` 的先放上面：悬停会从下面展开菜单的那种按钮（paint2 的
 * 工具组），提示放下面正好盖住菜单。
 */
const place = (box: HTMLDivElement, el: Element): void => {
    const r = el.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const below = r.bottom + GAP;
    const above = r.top - GAP - h;
    const preferTop = el.closest('[data-tip-side]')?.getAttribute('data-tip-side') === 'top';
    const top = preferTop
        ? (above >= EDGE ? above : below)
        : (below + h > vh - EDGE && above >= EDGE ? above : below);
    const left = Math.min(Math.max(EDGE, r.left + (r.width / 2) - (w / 2)), vw - w - EDGE);
    box.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
};

const release = (): void => {
    cancelPending();
    watcher?.disconnect();
    watcher = null;
    const el = current;
    current = null;
    if (tip) {
        tip.hidden = true;
    }
    if (!el) {
        return;
    }
    // 悬停期间组件没自己写回 title 的话，照原样放回去
    if (!el.hasAttribute('title') && stash) {
        el.setAttribute('title', stash);
    }
    if (addedLabel) {
        el.removeAttribute('aria-label');
    }
    stash = '';
    addedLabel = false;
};

const show = (el: Element): void => {
    const text = el.getAttribute('title') ?? '';
    if (!text.trim()) {
        return;
    }
    release();
    current = el;
    stash = text;
    el.removeAttribute('title');
    if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby') && !el.textContent?.trim()) {
        el.setAttribute('aria-label', text);
        addedLabel = true;
    }
    // React 在悬停期间换了 title（比如开关的说明跟着状态变）：换成新文字，再摘一次
    watcher = new MutationObserver(() => {
        const next = el.getAttribute('title');
        if (next === null) {
            return;
        }
        stash = next;
        el.removeAttribute('title');
        if (addedLabel) {
            el.setAttribute('aria-label', next);
        }
        if (tip && !tip.hidden) {
            fill(tip, next);
            place(tip, el);
        }
    });
    watcher.observe(el, {attributes: true, attributeFilter: ['title']});
    const box = ensureTip();
    fill(box, text);
    box.hidden = false;
    place(box, el);
};

/** 指针下面那个归这套管的、带提示的元素。 */
const tipped = (target: EventTarget | null): Element | null => {
    if (!(target instanceof Element)) {
        return null;
    }
    /*
     * 先认正挂着提示的那个：它的 title 已经摘了，指针移到它的图标上时往上找 [title] 会越过它，
     * 找到外面一层带 title 的容器，提示就跳走了。它里面另有自己 title 的子元素例外。
     */
    const inner = target.closest('[title]');
    if (current && current.contains(target) && !(inner && current.contains(inner) && inner !== current)) {
        return current;
    }
    return inner && (inner.closest(SCOPE) || inner.closest(QUICK_SCOPE)) ? inner : null;
};

const onOver = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
        return;
    }
    const el = tipped(e.target);
    if (el === current || (el && el === pending)) {
        return;
    }
    if (!el || e.buttons !== 0 || el === quiet) {
        release();
        return;
    }
    if (el.closest(SCOPE)) {
        show(el);
        return;
    }
    // 快速范围：先收起别的，停够了才弹；这期间 title 留着，原生的要一秒多才出，赶不上
    release();
    pending = el;
    pendingTimer = window.setTimeout(() => {
        pendingTimer = null;
        const target = pending;
        pending = null;
        if (target && target.isConnected) {
            show(target);
        }
    }, QUICK_DELAY_MS);
};

const onOut = (e: PointerEvent): void => {
    const into = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (quiet && !(into && quiet.contains(into))) {
        quiet = null;
    }
    if (pending && !(into && pending.contains(into))) {
        cancelPending();
    }
    if (current && !(into && current.contains(into))) {
        release();
    }
};

const onDown = (): void => {
    if (pending) {
        quiet = pending;
        cancelPending();
    }
    if (current) {
        quiet = current;
        release();
    }
};

const onMove = (): void => {
    // 按钮在悬停时被换掉、拿走了：提示别留在半空
    if (current && !current.isConnected) {
        release();
    }
};

export const installInstantTips = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointerout', onOut, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointermove', onMove, {capture: true, passive: true});
    document.addEventListener('keydown', release, true);
    document.addEventListener('scroll', release, true);
    document.addEventListener('wheel', release, {capture: true, passive: true});
    window.addEventListener('blur', release);
};
