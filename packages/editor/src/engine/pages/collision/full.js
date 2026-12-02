/**
 * 碰撞页的骨架：整页自己画。
 *
 * 不再往造型编辑器的壳里填东西 —— 那套壳（浮在画布上的卡片、工具带、缩放条）是给
 * 画画用的，画碰撞箱要的是一张固定的表：左边选造型，中间看形状，右边调参数，底下
 * 一句话告诉你跑起来会怎么判。所以这里是一张铺满的网格，没有浮窗，三栏之间只有一条线。
 *
 * 画布本体是宿主那块，用 `api.mountCanvas` 原样搬进中间那格：缩放平移、吸附、撤销、
 * 快捷键作用域、命中测试全是同一套，一行不用改。搬过来的只有画布、手柄层和标尺，
 * 外壳归这里出。
 */

import {btn, el, icon} from './dom.js';
import {renderLeft} from './left.js';
import {renderRight} from './right.js';
import {onEngineChanged} from '../../registry';
import {onLanguage, tr} from './l10n.js';
import {COLLISION_SPLITS, installSplitters} from '../splitters';

/** 这一页的宽度分档，从宽到窄；每档排成什么样见 style.js 末尾「窄了」那段。 */
const TIERS = [[1000, 'lg'], [820, 'md'], [600, 'sm'], [0, 'xs']];

const ICON_LEFT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M6.5 2.5v11"/></svg>';
const ICON_RIGHT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M9.5 2.5v11"/></svg>';
const ICON_CARET = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>';

/**
 * @param {HTMLElement} host 整页的容器。
 * @param {object} ui 页面共享状态（见 index.js）。
 * @returns {{draw: function(): void, dispose: function(): void}} 重画、卸载。
 */
export const renderPage = (host, ui) => {
    const title = el('span', 'cbox-pg-title', tr('碰撞箱'));
    const where = el('span', 'cbox-pg-where');
    const leftScroll = el('div', 'cbox-scroll');
    const rightScroll = el('div', 'cbox-scroll');
    const leftBody = el('div', 'cbox-pg-body', el('div', 'cbox', leftScroll));
    const rightBody = el('div', 'cbox-pg-body', el('div', 'cbox', rightScroll));
    const canvasSlot = el('div', 'cbox-pg-canvas');
    const rail = el('div', 'cbox-pg-rail');

    /*
     * 窄了之后两边栏收起来，浮在画布上，由标题条上这两颗开关叫出来（排法见 style.js
     * 末尾「窄了」那段）。左边那颗写着现在这张造型，替掉宽的时候那枚药丸。
     */
    const open = {left: false, right: false};
    const switchName = el('span', 'cbox-pg-switch-n');
    const switcher = btn([icon(ICON_LEFT), switchName, icon(ICON_CARET, 'cbox-pg-caret')],
        () => setOpen('left', !open.left), {cls: 'cbox-pg-switch', title: tr('造型')});
    const propsToggle = btn(icon(ICON_RIGHT), () => setOpen('right', !open.right),
        {cls: 'cbox-ghost cbox-pg-props', title: tr('属性')});

    const zoomBox = el('span', 'cbox-pg-head-r');
    const page = el('div', 'cbox-pg',
        el('header', 'cbox-pg-head', title, where, switcher, zoomBox, propsToggle),
        el('aside', 'cbox-pg-left', leftBody),
        rail,
        canvasSlot,
        el('aside', 'cbox-pg-right', rightBody));
    host.append(page);
    // 造型树、右栏的宽度可以拖（栏间那条线），按页记在本机
    const offSplit = installSplitters(page, 'collision', COLLISION_SPLITS);

    const setOpen = (side, on) => {
        open[side] = on;
        page.classList.toggle(`is-${side}-open`, on);
        (side === 'left' ? switcher : propsToggle).classList.toggle('is-on', on);
    };

    /*
     * 按这一页自己的宽度分档，不是窗口：装配面板停在 dock 里，办公本上整块面板也就
     * 七百来宽。一换档，浮出来的栏就收回去 —— 宽了它回到网格里，窄了从收着开始。
     */
    const tierOf = width => TIERS.find(([min]) => width >= min)[1];
    const applyTier = width => {
        const tier = tierOf(width);
        if (page.dataset.w === tier) {
            return;
        }
        page.dataset.w = tier;
        setOpen('left', false);
        setOpen('right', false);
    };
    // 先同步量一次：等观察器回调的话，头一帧会按宽屏那四栏画出来再跳
    applyTier(page.getBoundingClientRect().width || Infinity);
    const sizes = new ResizeObserver(entries => applyTier(entries[0].contentRect.width));
    sizes.observe(page);

    /*
     * 浮出来的栏：在画布上按下、或者按 Esc，就收回去（和粒子页一样）。按下照常落到
     * 画布上，不吃掉；Esc 吃掉，不然同一下还会把画布上的选中也清掉。
     */
    const shut = () => {
        setOpen('left', false);
        setOpen('right', false);
    };
    const onCanvasDown = () => {
        if (open.left || open.right) {
            shut();
        }
    };
    const onKey = ev => {
        if (ev.key === 'Escape' && (open.left || open.right)) {
            ev.preventDefault();
            ev.stopPropagation();
            shut();
        }
    };
    canvasSlot.addEventListener('pointerdown', onCanvasDown, true);
    document.addEventListener('keydown', onKey, true);

    // 在浮出来的造型栏里点了一张造型（或一组），就是要回画布上干活了
    const drawLeft = renderLeft(leftScroll, ui, () => setOpen('left', false));
    const drawRight = renderRight(rightScroll, ui);

    /*
     * 工具轨：选择 + 四种形状。
     *
     * 形状是「拿起一把工具，到画布上拖出来」，不是「点一下按钮凭空多一件」—— 后者
     * 作者根本不知道该去哪儿画，而且放出来的位置永远要再调一次。
     */
    const TOOLS = [
        {id: 'pick', label: '选择', key: 'V', glyph: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.6l8.2 5.1-3.4.7 2 3.7-1.6.9-2-3.7-2.4 2.5z"/></svg>'},
        {id: 'area', label: '选区', glyph: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 2.4"><rect x="2.5" y="2.5" width="11" height="11" rx="1"/></svg>'},
        {id: 'box', label: '方框', key: 'B', gap: true, glyph: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="3.5" width="11" height="9" rx="1"/></svg>'},
        {id: 'circle', label: '圆', glyph: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5"/></svg>'},
        {id: 'capsule', label: '胶囊', glyph: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="5" width="11" height="6" rx="3"/></svg>'},
        {id: 'polygon', label: '多边形', glyph: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 2.5 13.5 6.5 11.5 13 4.5 13 2.5 6.5Z"/></svg>'}
    ];
    const HOW = {
        pick: '点击选中碰撞箱，拖动手柄调整形状',
        area: '框选需要包围的区域，然后使用右侧「一键套框」',
        box: '在画布上拖动生成矩形',
        circle: '从圆心向外拖动，拖动距离即为半径',
        capsule: '拖动生成胶囊，短边决定半径',
        polygon: '逐个点击添加顶点，按 Enter 闭合'
    };
    const drawRail = () => {
        rail.replaceChildren();
        const now = ui.pending() ?? 'pick';
        for (const t of TOOLS) {
            const b = btn([icon(t.glyph), el('span', 'cbox-pg-tool-n', tr(t.label))], () => ui.pick(t.id === 'pick' ? null : t.id), {
                cls: 'cbox-pg-tool' + (t.id === now ? ' is-on' : ''),
                title: tr(t.label) + (t.key ? '  ' + t.key : '') + ' · ' + tr(HOW[t.id])
            });
            if (t.gap) {
                rail.append(el('i', 'cbox-pg-sep'));
            }
            rail.append(b);
        }

    };

    /*
     * 缩放放在标题条右边，而不是浮在画布上的那颗药丸 —— 页面上每一样东西都该有固定的位置。
     */
    const drawZoom = () => {
        const api = ui.api();
        zoomBox.replaceChildren();
        if (!api || typeof api.zoom !== 'number' || !api.setZoom) {
            return;
        }
        const step = k => () => api.setZoom(api.zoom * k);
        zoomBox.append(
            btn('−', step(1 / 1.25), {cls: 'cbox-ghost', title: tr('缩小')}),
            el('span', 'cbox-pg-zoom', Math.round(api.zoom * 100) + '%'),
            btn('+', step(1.25), {cls: 'cbox-ghost', title: tr('放大')}),
            btn(tr('适应'), () => api.fitView(), {cls: 'cbox-ghost', title: tr('缩放到完整显示当前造型')})
        );
    };

    /*
     * 画布底下不再压任何东西。
     *
     * 从前这里有三样叠在一块：一张「当前造型尚未配置碰撞箱」的卡片、一条写着跑起来
     * 怎么判的状态条，再加上宿主那条造型胶片。三样说的都是右栏已经写着的话，而且互相
     * 盖着，底下那一横带看上去像坏了。现在空态只在右栏说一次，造型在左栏选。
     */
    const draw = () => {
        const api = ui.api();
        drawRail();
        drawZoom();
        where.textContent = api?.costume ? String(api.costume).split('//').pop() : '';
        switchName.textContent = where.textContent;
        drawLeft();
        drawRight();
    };

    // 开着这一页时扩展才装上（页签条上点「+ 物理」）：右栏顶上那几节是扩展注册的，注册表一变就重画
    const offEngine = onEngineChanged(() => draw());
    // 换了语言：只建一次的那几样（标题、两颗开关的提示）改字，其余整页重画
    const offLanguage = onLanguage(() => {
        title.textContent = tr('碰撞箱');
        switcher.title = tr('造型');
        propsToggle.title = tr('属性');
        draw();
    });

    const offCanvas = ui.api()?.mountCanvas ? ui.api().mountCanvas(canvasSlot) : null;
    /*
     * 这里**不要**自己调 fitView。
     *
     * 画布刚 portal 进来时宿主自己也在摆镜头（onReady → poseCamera），这一帧插一脚
     * 会打断它：实测画面直接变成一片空白，网格和造型都不见了。要放大缩小，标题条上
     * 有「适应」那颗。
     */

    return {
        draw,
        dispose: () => {
            sizes.disconnect();
            offEngine();
            offLanguage();
            canvasSlot.removeEventListener('pointerdown', onCanvasDown, true);
            document.removeEventListener('keydown', onKey, true);
            offCanvas?.();
            offSplit();
            host.replaceChildren();
        }
    };
};
