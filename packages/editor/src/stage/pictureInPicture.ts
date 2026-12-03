import React from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {engine} from '@/vm/engine';
import PipControls from './PipControls';
import MonitorLayer from './MonitorLayer';
import {attachKeyboardInput} from './stageInput';
import {isActive, onChanged, setActive} from './pipState';
import {getSettings, onSettingsChanged, stageSizeFrom} from '@/settings';
import {t} from '@/i18n';
import {clientBridge} from '@/client/mode';

/**
 * 把舞台放进浏览器的画中画窗口。
 *
 * 用的是 **Document Picture-in-Picture**，不是视频那个画中画：它开出来的是一个空的
 * 浏览器窗口，里面能放任意 DOM。好处是这个窗口**始终置顶**、可以拖到副屏、不占网页
 * 的地方 —— 边写代码边看作品跑，或者演示时把舞台单独拎出来。
 *
 * 舞台能整块搬过去，是因为画布是引擎的、不是某个面板的（`Engine.mountStage` 本来就
 * 支持把它搬到任意容器）。实测跨文档搬 WebGL 画布**不会丢上下文**，所以渲染器、画笔层、
 * 扩展盖的那些层都原样跟着走，不用重建。
 *
 * 只有 Chromium 系有这个 API，别的浏览器里 `supported()` 返回 false，按钮不显示。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

interface PipApi {
    requestWindow: (options?: {
        width?: number;
        height?: number;
        preferInitialWindowPlacement?: boolean;
    }) => Promise<Window>;
    window: Window | null;
}

const api = (): PipApi | null =>
    ((window as Any).documentPictureInPicture as PipApi | undefined) ?? null;

/** 这个浏览器支不支持，宿主有没有把它关掉（桌面版关了，见 client/mode.ts 的 disabledFeatures）。 */
export const supported = (): boolean =>
    Boolean(api()) && !clientBridge()?.disabledFeatures?.includes('stagePictureInPicture');

/** 画布本来待在哪。退出画中画时搬回去。 */
let origin: HTMLElement | null = null;
let detachKeys: (() => void) | null = null;
let pipWindow: Window | null = null;
/** 画中画那个文档里控制条的 React 根。 */
let barRoot: Root | null = null;
/**
 * 小窗里的监视器层。监视器是舞台面板里 React 子树的一部分，画布搬走时它不会跟着走，
 * 所以小窗里要自己挂一份（只读：和全屏一样，只是看读数；滑杆照样能拖）。
 */
let monitorRoot: Root | null = null;
const renderMonitors = (scale: number): void => {
    monitorRoot?.render(React.createElement(MonitorLayer, {scale, readOnly: true}));
};
/** 小窗里跟着窗口重算画面大小的那几路监听，退出时一起摘掉。 */
let stopFitting: (() => void) | null = null;

/** 上次在小窗里画面有多宽，下次按这个宽度开。 */
const WIDTH_KEY = 'gandi3.pipWidth';

export {isActive, onChanged};

/**
 * 把主文档的样式搬一份过去。
 *
 * 画中画开出来的是一个**干净的文档**：一条 CSS 都没有，连主题那套 `--g-*` 变量也没有
 * （它们是写在 documentElement 的行内样式上的）。不搬的话舞台是裸的。
 *
 * 同源的样式表直接把规则文本倒出来；跨源的读不到 cssRules，就照着原样再引一次。
 * @param doc 画中画窗口的文档
 */
const copyStyles = (doc: Document): void => {
    // 主题的变量和 data-theme 都挂在根元素上
    doc.documentElement.style.cssText = document.documentElement.style.cssText;
    for (const attr of ['data-theme', 'class', 'lang']) {
        const value = document.documentElement.getAttribute(attr);
        if (value !== null) {
            doc.documentElement.setAttribute(attr, value);
        }
    }
    for (const sheet of Array.from(document.styleSheets)) {
        try {
            const css = Array.from(sheet.cssRules).map(rule => rule.cssText).join('\n');
            const style = doc.createElement('style');
            style.textContent = css;
            doc.head.append(style);
        } catch {
            // 跨源样式表读不到规则，再引一次即可
            if (sheet.href) {
                const link = doc.createElement('link');
                link.rel = 'stylesheet';
                link.href = sheet.href;
                doc.head.append(link);
            }
        }
    }
};

/** 顶上那条控制条多高：照舞台面板里那条量，量不到按 46。 */
const barHeight = (): number => {
    const bar = document.querySelector('.stage-toolbar');
    const height = bar ? bar.getBoundingClientRect().height : 0;
    return height > 20 ? Math.ceil(height) : 46;
};

/**
 * 小窗开多大：画面按舞台的比例，再加上顶上那条控制条。
 *
 * 以前只按舞台的大小开，没算控制条 —— 画面能放的地方比舞台矮一条，一打开底下就被
 * 裁掉一截。宽度用上次在小窗里的宽度（拉过就记住），没有就照舞台此刻在页面上多宽；
 * 高度由宽度按比例算出来，打开时画面刚好装满，不留边也不裁。
 *
 * `preferInitialWindowPlacement`：浏览器默认会用上次那扇小窗的尺寸，那个尺寸可能是
 * 别的比例；让它按这里给的开。
 */
const wantedSize = (): {width: number; height: number} => {
    const canvas = (engine as Any).canvas as HTMLCanvasElement | null;
    let remembered = 0;
    try {
        remembered = Number(window.localStorage.getItem(WIDTH_KEY)) || 0;
    } catch {
        // 存不了就不记
    }
    const ratio = (engine.stageWidth || 480) / (engine.stageHeight || 360);
    const bar = barHeight();
    const maxWidth = Math.round(window.screen.availWidth * 0.8);
    const maxHeight = Math.round(window.screen.availHeight * 0.8);
    let width = Math.round(remembered || canvas?.getBoundingClientRect().width || 480);
    width = Math.max(360, Math.min(width, maxWidth));
    let height = Math.round(width / ratio) + bar;
    if (height > maxHeight) {
        height = maxHeight;
        width = Math.max(360, Math.round((maxHeight - bar) * ratio));
    }
    return {width, height};
};

/**
 * 按小窗里画面那块地方重算舞台，跟舞台面板同一套算法（见 StagePanel 的 fit）。
 *
 * 量的是控制条下面那块（`.pip-holder`），不是整扇窗 —— 按整扇窗算，画面比能放的
 * 地方高出一条控制条，底下被裁掉。动态舞台尺寸时先按这块地方的形状定舞台多少格，
 * 再按比例铺满，放不满的方向留黑边。
 * @param doc 画中画窗口的文档
 * @param immediate 绘制缓冲立刻跟上（打开时）；拖窗口边时由引擎节流
 */
const fit = (doc: Document, immediate = false): void => {
    const box = doc.querySelector('.pip-holder') as HTMLElement | null;
    const width = box ? box.clientWidth : 0;
    const height = box ? box.clientHeight : 0;
    if (width < 1 || height < 1) {
        return;
    }
    const want = getSettings();
    if (want.stageSizing !== 'fixed') {
        const size = stageSizeFrom(want, {width, height});
        engine.setStageSize(size.width, size.height);
    }
    const stageWidth = engine.stageWidth || 480;
    const stageHeight = engine.stageHeight || 360;
    const scale = Math.min(width / stageWidth, height / stageHeight);
    renderMonitors(scale);
    engine.setStageDisplaySize(
        Math.max(1, Math.floor(stageWidth * scale)),
        Math.max(1, Math.floor(stageHeight * scale)),
        immediate
    );
    try {
        window.localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
    } catch {
        // 存不了就不记
    }
};

/** 退出画中画：画布搬回原处，窗口关掉。 */
export const exit = (): void => {
    if (!isActive()) {
        return;
    }
    setActive(false);
    detachKeys?.();
    detachKeys = null;
    stopFitting?.();
    stopFitting = null;
    /*
     * 先把 React 根拆了再关窗口。留着的话它还指着一个已经没了的文档，下一次进画中画
     * 时 React 会对着旧节点做事。
     */
    const root = barRoot;
    barRoot = null;
    if (root) {
        // 卸载要排到这一轮之后：正在处理的事件里同步卸载自己，React 会告警
        setTimeout(() => root.unmount(), 0);
    }
    const monitors = monitorRoot;
    monitorRoot = null;
    if (monitors) {
        setTimeout(() => monitors.unmount(), 0);
    }
    /*
     * 原来那块容器可能已经没了 —— 用户在画中画开着的时候把舞台面板关掉了，这是允许的
     * （画布在另一个文档里，关面板碰不到它）。那就先不搬，等舞台面板再打开时它自己的
     * mountStage 会把画布接回去。
     */
    if (origin && origin.isConnected) {
        engine.mountStage(origin);
    }
    origin = null;
    const win = pipWindow;
    pipWindow = null;
    try {
        win?.close();
    } catch {
        // 用户自己关的，已经没了
    }
};

/** 进画中画。必须由用户手势触发（点击）。 */
export const enter = async (): Promise<void> => {
    const pip = api();
    if (!pip || isActive()) {
        return;
    }
    const canvas = (engine as Any).canvas as HTMLCanvasElement | null;
    if (!canvas) {
        return;
    }
    const win = await pip.requestWindow({...wantedSize(), preferInitialWindowPlacement: true});
    const doc = win.document;
    copyStyles(doc);
    doc.title = t('舞台');
    doc.body.className = 'pip-body';

    /*
     * 容器照搬舞台面板里那两层的类名，样式就直接适用了 —— 监视器、提问框、扩展盖上去
     * 的层（stage/stageOverlays.ts）都按这两层定位。
     */
    /*
     * 控制条在上、画面在下，和网页里那块舞台一个排法。
     *
     * 它在这个文档里自己挂一个 React 根 —— React 的事件委托在根容器上，把主树的东西
     * portal 过来那边点了不会有反应。
     */
    const bar = doc.createElement('div');
    bar.className = 'stage-toolbar pip-bar';
    doc.body.append(bar);

    const holder = doc.createElement('div');
    holder.className = 'stage-holder pip-holder';
    const stack = doc.createElement('div');
    stack.className = 'stage-stack';
    holder.append(stack);
    doc.body.append(holder);
    barRoot = createRoot(bar);
    barRoot.render(React.createElement(PipControls));
    const monitorHost = doc.createElement('div');
    monitorHost.style.display = 'contents';
    stack.append(monitorHost);
    monitorRoot = createRoot(monitorHost);

    origin = canvas.parentElement;
    pipWindow = win;
    setActive(true);
    // 鼠标（坐标、按下、拖角色）跟着画布走：mountStage 会把舞台的输入重新接到这个文档上
    engine.mountStage(stack);
    // 焦点在这个窗口时按键进的是它的文档，主文档收不到
    detachKeys = attachKeyboardInput(doc);
    /*
     * 画面那块地方一变就重算：拉窗口边、控制条换行变高都算。用小窗自己的
     * ResizeObserver，观察的是它文档里的元素。设置里的舞台尺寸、作品的舞台尺寸
     * 变了也重算 —— 舞台在小窗里时，舞台面板不再管这些（见 StagePanel 的 fit）。
     */
    const refit = (): void => fit(doc);
    const Observer = ((win as Any).ResizeObserver ?? ResizeObserver) as typeof ResizeObserver;
    const observer = new Observer(refit);
    observer.observe(holder);
    const offSettings = onSettingsChanged(refit);
    const offStage = engine.onStageSizeChanged(refit);
    stopFitting = () => {
        observer.disconnect();
        offSettings();
        offStage();
    };
    win.addEventListener('pagehide', exit);
    fit(doc, true);
};

/** 开则关、关则开。 */
export const toggle = async (): Promise<void> => {
    if (isActive()) {
        exit();
    } else {
        await enter();
    }
};
