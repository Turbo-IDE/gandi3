/**
 * 右栏：最上面是「物理」（这个角色怎么动，见 body.js），下面是这一张（或这一组）上的
 * 形状、选中那一件的属性、覆盖检查。
 *
 * 「怎么动」和「长什么形状」是两件事，所以各占一节、不混着排；但它们得在同一页里 ——
 * 画完碰撞箱下一步就是说它是地面还是会掉下去的箱子，让人换个地方去找等于藏起来。
 */

import {btn, clear, el, field, head, icon, numField, seg, slider} from './dom.js';
import {polyOf} from './shape-math.js';
import {drawBody} from './body.js';
import {tr} from './l10n.js';

const GLYPH = {
    box: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="3.5" width="11" height="9" rx="1"/></svg>',
    circle: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5"/></svg>',
    capsule: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="5" width="11" height="6" rx="3"/></svg>',
    polygon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 2.5 13.5 6.5 11.5 13 4.5 13 2.5 6.5Z"/></svg>',
    costume: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 12.5c1.5-5 3-7 5-7s3.5 2 5 7z"/></svg>'
};
const LABEL = {box: '方框', circle: '圆', capsule: '胶囊', polygon: '多边形', costume: '按造型轮廓'};
/** 形状种类的叫法（当前语言）；不认识的种类给 undefined。 */
const labelOf = source => (LABEL[source] ? tr(LABEL[source]) : undefined);
const EYE_ON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.6 8s2.6-4 6.4-4 6.4 4 6.4 4-2.6 4-6.4 4-6.4-4-6.4-4z"/><circle cx="8" cy="8" r="1.8"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.6 5.4C1.9 6.3 1.6 8 1.6 8s2.6 4 6.4 4c1.2 0 2.2-.4 3.1-.9M6.2 4.3c.6-.2 1.2-.3 1.8-.3 3.8 0 6.4 4 6.4 4s-.6.9-1.7 1.9"/><path d="M3 3l10 10"/></svg>';
const TRASH = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.6 8h4.8l.6-8"/></svg>';

/** 比例写成百分数；不是零但不到 1% 的写「<1」，免得看成「一点都没差」。 */
const pct = v => (v > 0 && v * 100 < 0.5 ? '<1' : String(Math.round(v * 100)));

/** 一行：形状本身 + 开关 + 删。 */
const shapeLine = (row, ...tail) => el('div', 'cbox-line', row, ...tail);

/**
 * 这一栏里有没有正在改的控件：正拖着改的数字格、焦点所在的输入框，以及正按着拖的滑杆。
 * @param {HTMLElement} host 右栏容器。
 * @returns {boolean} 有。
 */
const editingIn = host => {
    // 数字格拖着改的时候不聚焦（按下时拦了默认行为），所以单独认
    if (host.querySelector('.cbox-num.is-scrub')) {
        return true;
    }
    const a = document.activeElement;
    if (!a || a === host || !host.contains(a) || a.tagName !== 'INPUT') {
        return false;
    }
    // 滑杆松手之后焦点还留在它上面，那时候照常重画
    return a.type !== 'range' || a.matches(':active');
};

/**
 * @param {HTMLElement} host 右栏容器。
 * @param {object} ui 页面共享状态（见 index.js 的 makeUi）。
 * @returns {function(): void} 重画这一栏。
 */
export const renderRight = (host, ui) => {
    /*
     * 正在输入、正在拖的那一格不能换掉。
     *
     * 这一栏每次重画都是整栏重建，而改一个数本身就会触发重画（写进数据 → 宿主通知 →
     * 整页 draw）：输入框每打一个字就被换成新的，焦点丢了要再点一下才能打下一个字；
     * 滑杆一拖就被换掉，只能点不能拖。焦点在这一栏的输入控件上时先不重建，等它
     * 失去焦点再补一次。
     */
    let deferred = false;
    const draw = () => {
        if (editingIn(host)) {
            deferred = true;
            return;
        }
        deferred = false;
        drawNow();
    };
    const settle = () => {
        if (deferred) {
            // 焦点这时还没落到下一处（可能是这一栏的下一格），等这一轮事件走完再看
            setTimeout(draw, 0);
        }
    };
    host.addEventListener('focusout', settle);
    host.addEventListener('pointerup', settle);
    const drawNow = () => drawRight(host, ui);
    return draw;
};

const drawRight = (host, ui) => {
    const api = ui.api();
    const box = clear(host);
    const object = ui.object();
    if (!object) {
        box.append(el('div', 'cbox-empty', tr('当前角色没有造型')));
        return;
    }
    /* ---- 物理：这个角色怎么动（装了物理扩展才有） ---- */
    drawBody(box, ui);

    const merged = ui.merged();
    const items = merged.items;
    const scope = ui.scope();
    const selected = items.find(i => i.id === ui.selected()) || null;
    const bounds = ui.bounds();

    /* ---- 覆盖检查 ---- */
    box.append(head(tr('覆盖检查'), seg(
        [{value: false, label: tr('只看形状')}, {value: true, label: tr('覆盖度'), title: tr('红色为造型未被覆盖的部分，橙色为形状超出造型的部分')}],
        ui.coverOn(),
        v => ui.setCover(v)
    )));
    if (ui.coverOn()) {
        const r = ui.cover();
        /* 两条量表：数字说多少，长度让人一眼看出「差一点」还是「差远了」 */
        const meter = (colour, label, v) => {
            const fill = el('i', 'cbox-bar-fill');
            fill.style.background = colour;
            fill.style.width = Math.max(v > 0 ? 3 : 0, Math.min(100, v * 100)) + '%';
            const bar = el('span', 'cbox-bar', fill);
            return el('div', 'cbox-meter', el('span', 'cbox-meter-l', label), bar, el('span', 'cbox-meter-n', pct(v) + '%'));
        };
        box.append(r
            ? el('div', 'cbox-cover', meter('#ff5c7a', tr('未覆盖'), r.miss), meter('#ffa94d', tr('超出'), r.over))
            : el('div', 'cbox-cover', el('span', 'cbox-busy', tr('计算中…'))));
    }

    /* ---- 一键套框 ---- */
    const area = ui.area();
    box.append(head(tr('一键套框'), area ? btn(tr('清除选区'), () => ui.clearArea(), {cls: 'cbox-ghost cbox-wee'}) : null));
    const note = el('div', 'cbox-note', area ? tr('仅包围所选区域') : tr('包围整张造型'));
    note.title = area ? tr('仅统计选区内的不透明像素') : tr('如需仅包围局部，请先使用左侧选区工具框选');
    box.append(note);
    const fitRow = el('div', 'cbox-fit');
    for (const [kind, label] of [['box', '矩形'], ['circle', '圆形'], ['polygon', '多边形']]) {
        const b = btn([icon(GLYPH[kind]), el('span', null, tr(label))], () => ui.fit(kind), {
            title: tr('生成包围{what}的{shape}：凸形状、顶点数少，判定开销更低', {what: area ? tr('所选区域') : tr('整张造型'), shape: tr(label)})
        });
        b.disabled = ui.fitting();
        fitRow.append(b);
    }
    box.append(fitRow);

    /* ---- 形状 ---- */
    const where = scope.kind === 'group'
        ? tr('分组「{name}」', {name: scope.id || tr('根目录')})
        : tr('造型「{name}」', {name: String(scope.id).split('//').pop()});
    box.append(head(tr('形状 · 共 {n} 件', {n: items.length})));
    const hint = el('div', 'cbox-note', tr('新画的加到{where}', {where}));
    hint.title = tr('分组的那几件这一组的造型都有；造型自己那几件只有这一张有。两边一起生效。');
    box.append(hint);
    if (items.length === 0) {
        box.append(el('div', 'cbox-empty', tr('尚未添加形状，运行时按造型的不透明像素判定')));
    }
    items.forEach((item, at) => {
        const d = {...ui.defaults, ...item};
        const on = item.id === ui.selected();
        // 前 fromObject 件来自分组，其余是这张造型自己加的
        const shared = at < merged.fromObject;
        const owner = () => ui.ownerOf(item.id);
        const row = el('button', 'cbox-row' + (on ? ' is-on' : '') + (d.on === false ? ' is-off' : ''),
            icon(GLYPH[d.source] || GLYPH.box),
            el('span', 'cbox-name', item.name || labelOf(d.source) || tr('碰撞体', {_: '一件'})),
            el('span', 'cbox-tag' + (shared ? '' : ' is-own'), shared ? tr('分组') : tr('这张')));
        row.type = 'button';
        row.title = (shared ? tr('这一组共用的') : tr('只有这张造型有的')) + tr('：') + (labelOf(d.source) || d.source);
        row.addEventListener('click', () => ui.select(item.id));
        box.append(shapeLine(row,
            btn(icon(d.on === false ? EYE_OFF : EYE_ON), () => {
                owner().setItem(ui.ns, item.id, {on: d.on === false});
                ui.refresh();
            }, {cls: 'cbox-ghost', title: d.on === false ? tr('已停用，点击重新启用') : tr('停用这一项：不参与判定，但不会使整个角色退回逐像素')}),
            btn(icon(TRASH), () => {
                owner().removeItem(ui.ns, item.id);
                if (ui.selected() === item.id) {
                    ui.select(null);
                }
                ui.refresh();
            }, {cls: 'cbox-ghost cbox-danger', title: tr('删除这一项')})));
    });

    /* ---- 选中那一件 ---- */
    if (!selected) {
        return;
    }
    const d = {...ui.defaults, ...selected};
    /*
     * keyed：数字格拖着改的那一串写（连同松手时那一下）并成一条撤销 —— 同一个 key、
     * 连着来的写，宿主会合并（见 objects 的 MERGE_MS）。
     */
    const set = (patch, keyed) => {
        // 改的是哪一层由这一件自己决定，不看左栏现在选着谁
        ui.ownerOf(selected.id).setItem(ui.ns, selected.id, patch, keyed ? {key: 'cbox:' + selected.id} : undefined);
        ui.refresh();
    };
    box.append(head((selected.name || labelOf(d.source) || tr('碰撞体', {_: '一件'})) + ' · ' + (labelOf(d.source) || d.source)));

    /*
     * 位置按舞台的方向写：y 向上为正，和 Scratch 的坐标一样。存档里的 dy 是造型的本地
     * 坐标（y 向下，和画布、SVG 一个方向），所以进出都取个负号。
     */
    box.append(field(tr('位置'),
        numField(d.dx, v => set({dx: Math.round(v)}, true), {label: 'x'}),
        numField(-d.dy, v => set({dy: -Math.round(v)}, true), {label: 'y'})));

    if (d.source === 'circle') {
        // 两个半径分开填：相等是正圆，不等就是椭圆（角色的碰撞箱常是竖着的椭圆）
        box.append(field(tr('半径'),
            numField(d.radius, v => set({radius: Math.max(1, Math.round(v))}, true), {min: 1, label: tr('横'), title: tr('横向半径')}),
            numField(d.ry ?? d.radius, v => set({ry: Math.max(1, Math.round(v))}, true), {min: 1, label: tr('纵'), title: tr('纵向半径')})));
        box.append(field(tr('角度'), numField(d.angle, v => set({angle: Math.round(v)}, true), {min: -180, max: 180, suffix: '°'})));
    } else if (d.source === 'box' || d.source === 'capsule') {
        box.append(field(tr('尺寸'),
            numField(d.width, v => set({width: Math.max(1, Math.round(v))}, true), {min: 1, label: 'W', title: tr('宽')}),
            numField(d.height, v => set({height: Math.max(1, Math.round(v))}, true), {min: 1, label: 'H', title: tr('高')})));
        box.append(field(tr('角度'), numField(d.angle, v => set({angle: Math.round(v)}, true), {min: -180, max: 180, suffix: '°'})));
    } else if (d.source === 'polygon') {
        const n = polyOf(d).length;
        box.append(field(tr('顶点', {_: '多边形'}), el('span', 'cbox-readout', tr('{n} 个', {n}) + (n < 3 ? tr('（少于三个，该项无效）') : ''))));
    }

    box.append(field(tr('只检测'), seg(
        [{value: false, label: tr('关')}, {value: true, label: tr('开'), title: tr('仅上报接触，不产生碰撞反应')}],
        d.sensor === true,
        v => set({sensor: v})
    )));

    /*
     * 简化：只有按轮廓描出来的多边形才有。拖的时候只动读数，松手就按新的数重新描一遍
     * （连同同一次描出来的另外几块），一条撤销 —— 以前这个数只存着，要再点一次「重新
     * 生成」才用上，拖了看不出任何变化。
     */
    const traced = d.source === 'polygon' && Boolean(d.traced);
    if (traced) {
        const read = el('span', 'cbox-readout', String(d.simplify ?? 1));
        const bar = slider(Number(d.simplify ?? 1), (v, done) => {
            read.textContent = String(v);
            if (done && v !== Number(d.simplify ?? 1)) {
                ui.trace(selected, {simplify: v});
            }
        }, {min: 0, max: 8, step: 0.5});
        bar.disabled = ui.tracing();
        bar.title = tr('数越大顶点越少、轮廓越粗');
        box.append(field(tr('简化'), bar, read));
    }
    const trace = btn(ui.tracing() ? tr('生成中…') : (traced ? tr('按轮廓重新生成') : tr('按轮廓生成多边形')), () => ui.trace(selected), {
        cls: 'cbox-wide',
        title: tr('沿当前造型的不透明区域生成多边形，互不相连的区域各生成一项')
    });
    trace.disabled = ui.tracing();
    box.append(el('div', 'cbox-field', el('div', 'cbox-controls', trace)));
};
