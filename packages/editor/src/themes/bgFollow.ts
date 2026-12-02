/**
 * 背景图跟随积木工作区的镜头（主题背景的「跟随镜头」选项）。
 *
 * 图画在 `.injectionDiv::before` 上（theme.css）。开着跟随时，这一层改成平铺，起点放在
 * 工作区画布原点（`WorkspaceSvg#translate(x, y)` 收到的就是它），大小是图的原始尺寸乘当前缩放，
 * 于是平移和缩放都带着图走。每个工作区各有各的镜头，所以变量写在各自的 injectionDiv 行内，
 * 不写根元素。
 *
 * 钩在 `WorkspaceSvg.prototype.translate` 上而不是挨个工作区挂监听：新开的工作区、积木栏
 * 都自然覆盖，关掉跟随时钩子只做一次属性判断。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let installed = false;
let natural: {url: string; w: number; h: number} | null = null;
let wanted: string | null = null;

const on = (): boolean => document.documentElement.dataset.bgFollow === 'on';

/** 把一个工作区当前的镜头写到它的容器上。 */
const paint = (ws: Any): void => {
    const div: HTMLElement | null = ws?.getInjectionDiv?.() ?? null;
    if (!div || ws.isFlyout) {
        return;
    }
    const at = ws.bgFollowAt_ as [number, number] | undefined;
    if (!on() || !natural || !at) {
        if (div.dataset.bgFollow) {
            delete div.dataset.bgFollow;
            div.style.removeProperty('--g-bg-x');
            div.style.removeProperty('--g-bg-y');
            div.style.removeProperty('--g-bg-k');
        }
        return;
    }
    div.dataset.bgFollow = '1';
    div.style.setProperty('--g-bg-x', `${at[0]}px`);
    div.style.setProperty('--g-bg-y', `${at[1]}px`);
    div.style.setProperty('--g-bg-k', String(ws.scale ?? 1));
};

/** 画布原点按模型现算：和 translate 收到的是同一个值。缩放、刚开启跟随时都要靠它。 */
const refollow = (ws: Any): void => {
    if (!on() || ws.isFlyout || typeof ws.getMetrics !== 'function') {
        return;
    }
    const m = ws.getMetrics();
    if (m) {
        ws.bgFollowAt_ = [ws.scrollX + m.absoluteLeft, ws.scrollY + m.absoluteTop];
        paint(ws);
    }
};

const paintAll = (): void => {
    const Blockly = (window as Any).Blockly;
    for (const ws of (Blockly?.Workspace?.getAll?.() ?? []) as Any[]) {
        if (on() && ws.rendered) {
            refollow(ws);
        } else {
            paint(ws);
        }
    }
};

/** 注入第一个工作区之前调一次（prepareBlockly）。重复调没有副作用。 */
export const installBgFollow = (Blockly: Any): void => {
    const proto = Blockly?.WorkspaceSvg?.prototype;
    if (installed || !proto || typeof proto.translate !== 'function') {
        return;
    }
    installed = true;
    // 镜头有三条路会变：平移（translate）、缩放（setScale 落定）、滚轮缩放的预览
    // （updateZoomPreview_ 只给拖动面层一个 transform，不经过 translate）。
    const original = proto.translate;
    proto.translate = function (this: Any, x: number, y: number) {
        original.call(this, x, y);
        this.bgFollowAt_ = [x, y];
        if (on()) {
            paint(this);
        }
    };
    for (const name of ['setScale', 'updateZoomPreview_']) {
        const fn = proto[name];
        if (typeof fn === 'function') {
            proto[name] = function (this: Any, ...args: unknown[]) {
                const out = fn.apply(this, args);
                refollow(this);
                return out;
            };
        }
    }
};

/**
 * 主题应用后调：`url` 为 null 表示不跟随。图的原始尺寸要等它加载出来才知道，
 * 加载完再把所有工作区重画一遍。
 */
export const syncBgFollow = (root: HTMLElement, url: string | null): void => {
    wanted = url;
    if (root !== document.documentElement) {
        return;
    }
    if (!url) {
        paintAll();
        return;
    }
    if (natural && natural.url === url) {
        paintAll();
        return;
    }
    const img = new Image();
    img.onload = () => {
        // 加载期间主题又换了：不理这一张
        if (wanted !== url || !img.naturalWidth) {
            return;
        }
        natural = {url, w: img.naturalWidth, h: img.naturalHeight};
        root.style.setProperty('--g-bg-w', `${img.naturalWidth}px`);
        root.style.setProperty('--g-bg-h', `${img.naturalHeight}px`);
        paintAll();
    };
    img.src = url;
};
