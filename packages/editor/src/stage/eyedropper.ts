/**
 * 从舞台取色。
 *
 * 「碰到颜色 ◯ ?」这类积木上的颜色，几乎总是要跟舞台上已经存在的某个像素对上。
 * 拿三条 HSV 滑杆去凑是猜，所以积木那边的拾色面板留了一个挂钩
 * （`Blockly.FieldColourSlider.activateEyedropper_`）：按下吸管，宿主负责让用户
 * 在舞台上点一下，再把颜色交回去。挂钩在 gandi-blocks 里一直是空的，这个文件是
 * 补上的那一半（接线在 src/blocks/eyedropper.ts）。
 *
 * ## 像素从哪来
 *
 * 不读 `<canvas>`。舞台的 WebGL 上下文没开 `preserveDrawingBuffer`，帧画完缓冲
 * 就作废，`drawImage`／`getImageData` 只在「同一个任务里先 draw 再读」时才有效
 * （`Engine.captureStage` 就是那么干的），跟着鼠标动一读一大片显然不合适。
 *
 * 走的是渲染器自己的 `extractColor(x, y, radius)`：它把 drawList 重画进一张离屏
 * 查询缓冲再 `readPixels`，于是
 *
 * - 跟画布上看到的是同一套东西（背景色、画笔层、所有角色都在）；
 * - 顺带把光标周围 radius 见方那一块 RGBA 一起给回来 —— 放大镜要显示的正是这一
 *   块，不用再读第二次；
 * - 不动可见的那张画布，VM 停着也能取。
 *
 * 传进去的坐标是画布的 client 像素（CSS 尺寸），渲染器内部自己换算到舞台坐标，
 * 所以舞台被拖大拖小、进全屏都不用这里操心。radius 的单位则是**舞台坐标**，于是
 * 放大镜里永远是同样多的舞台像素，跟显示缩放无关 —— 这是对的，用户要挑的是舞台
 * 上的那个点，不是屏幕上的那个点。
 *
 * ## 浮层
 *
 * 用 `stageOverlays.addOverlay()` 要一层，不自己往 DOM 里插：画布归引擎管，会随
 * 布局变化、全屏、面板开关被搬来搬去，「覆盖层跟着画布走」那边已经做好了。
 */
import {addOverlay, removeOverlay, getCanvas} from './stageOverlays';
import {engine} from '@/vm/engine';
import './eyedropper.css';
import {t} from '@/i18n';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Any = any;

/** 放大镜一次看多少舞台像素（半径）。 */
const RADIUS = 20;

/** 放大镜的直径，单位是屏幕像素。 */
const LOUPE_SIZE = 120;

/** 取色中的那一次调用的取消函数；同时只允许一次。 */
let activeCancel: (() => void) | null = null;

/**
 * 一个字节转成两位十六进制。
 * @param n 0–255。
 * @returns 两位小写十六进制。
 */
const hex2 = (n: number): string =>
    Math.max(0, Math.min(255, n | 0)).toString(16).padStart(2, '0');

/**
 * 正在取色吗。面板那边用不着，写出来是给探针和调试用的。
 * @returns 真表示取色模式开着。
 */
export const isPicking = (): boolean => activeCancel !== null;

/** 取消正在进行的取色。那次调用会拿到 null。 */
export const cancelPick = (): void => {
    activeCancel?.();
};

/**
 * 进入取色模式，等用户在舞台上点一下。
 *
 * 舞台没挂载（面板被关掉了）就直接当取消处理 —— 为此弹一句「请先打开舞台」不值
 * 得，用户看得见吸管按钮的时候舞台基本都在。
 * @returns 取到的颜色 '#RRGGBB'；按 Esc、按右键、或者点到舞台外面是 null。
 */
export const pickColourFromStage = (): Promise<string | null> => {
    // 上一次还没结束就先收掉，别叠两层浮层。
    cancelPick();

    const canvas = getCanvas();
    const renderer = (engine.vm as Any)?.renderer;
    if (!canvas || !renderer?.extractColor) {
        return Promise.resolve(null);
    }

    return new Promise<string | null>(resolve => {
        const layer = addOverlay({interactive: true, name: 'eyedropper'});
        layer.classList.add('eyedropper-layer');

        const loupe = document.createElement('div');
        loupe.className = 'eyedropper-loupe';
        const view = document.createElement('canvas');
        view.width = LOUPE_SIZE;
        view.height = LOUPE_SIZE;
        loupe.appendChild(view);
        // 取到的值：一小格颜色 + 十六进制，贴在放大镜下面。
        const chip = document.createElement('div');
        chip.className = 'eyedropper-chip';
        const chipDot = document.createElement('i');
        const chipText = document.createElement('span');
        chip.appendChild(chipDot);
        chip.appendChild(chipText);
        loupe.appendChild(chip);
        layer.appendChild(loupe);

        const hint = document.createElement('div');
        hint.className = 'eyedropper-hint';
        hint.textContent = t('点击取色，Esc 取消');
        layer.appendChild(hint);

        const ctx = view.getContext('2d');
        /*
         * 放大靠「先画进一张原尺寸的离屏画布，再整张放大着贴过来」：ImageData 本身
         * 没有放大的 API，而 drawImage 关掉平滑之后每个舞台像素就是一个整齐的方
         * 块 —— 放大镜要的正是看清单个像素。
         */
        const src = document.createElement('canvas');
        const srcCtx = src.getContext('2d');

        /** 光标底下那个像素，'#RRGGBB'；鼠标在舞台外面时是 null。 */
        let current: string | null = null;
        let done = false;

        const sample = (clientX: number, clientY: number): void => {
            const box = canvas.getBoundingClientRect();
            const x = clientX - box.left;
            const y = clientY - box.top;
            if (x < 0 || y < 0 || x > box.width || y > box.height) {
                /*
                 * 鼠标滑出舞台：放大镜收起来，但不退出取色 —— 手抖划出去一下不该
                 * 让人重按一次吸管。
                 */
                loupe.classList.remove('is-on');
                current = null;
                return;
            }

            const got = renderer.extractColor(x, y, RADIUS);
            if (!got || !ctx || !srcCtx) {
                return;
            }
            const colour =
                `#${hex2(got.color.r)}${hex2(got.color.g)}${hex2(got.color.b)}`.toUpperCase();
            current = colour;

            src.width = got.width;
            src.height = got.height;
            const image = srcCtx.createImageData(got.width, got.height);
            image.data.set(got.data);
            srcCtx.putImageData(image, 0, 0);

            ctx.imageSmoothingEnabled = false;
            ctx.clearRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
            ctx.drawImage(src, 0, 0, LOUPE_SIZE, LOUPE_SIZE);

            /*
             * 中心那一格。extractColor 取的是以光标为中心、边长 2×radius 的一块，
             * 待取的像素就在数据正中间，放大之后也在画面正中间。描两圈（一黑一
             * 白）是因为单一颜色的描边总会在某种底色上消失。
             */
            const zoom = LOUPE_SIZE / got.width;
            const half = LOUPE_SIZE / 2;
            ctx.lineWidth = 1;
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
            ctx.strokeRect(half - (zoom / 2) - 1, half - (zoom / 2) - 1, zoom + 2, zoom + 2);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
            ctx.strokeRect(half - (zoom / 2), half - (zoom / 2), zoom, zoom);

            chipDot.style.background = colour;
            chipText.textContent = colour;
            loupe.style.left = `${x}px`;
            loupe.style.top = `${y}px`;
            loupe.classList.add('is-on');
        };

        const teardown = (): void => {
            activeCancel = null;
            layer.removeEventListener('pointermove', onMove);
            layer.removeEventListener('pointerdown', onDown);
            layer.removeEventListener('contextmenu', onContext);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('pointerdown', onOutside, true);
            removeOverlay(layer);
        };

        const finish = (colour: string | null): void => {
            if (done) {
                return;
            }
            done = true;
            teardown();
            resolve(colour);
        };

        const onMove = (e: PointerEvent): void => sample(e.clientX, e.clientY);

        const onDown = (e: PointerEvent): void => {
            e.preventDefault();
            e.stopPropagation();
            if (e.button !== 0) {
                finish(null);
                return;
            }
            // 按下的那一刻再取一次：这可能是浮层出现后的第一个事件，还没 move 过。
            sample(e.clientX, e.clientY);
            finish(current);
        };

        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                finish(null);
            }
        };

        const onContext = (e: MouseEvent): void => {
            e.preventDefault();
            finish(null);
        };

        /*
         * 点到舞台外面算取消。浮层只盖住舞台，所以这一条挂在 window 上，而且用捕获
         * 阶段 —— 取消这一下不该顺带点开下面的什么东西。
         */
        const onOutside = (e: PointerEvent): void => {
            if (!layer.contains(e.target as Node)) {
                e.preventDefault();
                e.stopPropagation();
                finish(null);
            }
        };

        layer.addEventListener('pointermove', onMove);
        layer.addEventListener('pointerdown', onDown);
        layer.addEventListener('contextmenu', onContext);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('pointerdown', onOutside, true);
        activeCancel = () => finish(null);
    });
};
