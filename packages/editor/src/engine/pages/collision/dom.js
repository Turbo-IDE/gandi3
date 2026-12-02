/**
 * 碰撞页自己画 DOM 用的几样零件。
 *
 * 这一页不走宿主的分节表单（那套是给「一节里排几行属性」用的），它是一个独立的
 * 产品面，左右两栏的排布、行的形状都和通用那套不一样，所以直接写 DOM。
 */

/** 建元素：`el('div', 'cls', 子, 子…)`，子可以是字符串、节点、null。 */
export const el = (tag, cls, ...kids) => {
    const node = document.createElement(tag);
    if (cls) {
        node.className = cls;
    }
    add(node, kids);
    return node;
};

/** 往元素里塞东西，字符串当文本，null 跳过，数组摊平。 */
export const add = (node, kids) => {
    for (const k of kids) {
        if (k === null || k === undefined || k === false) {
            continue;
        }
        if (Array.isArray(k)) {
            add(node, k);
        } else {
            node.append(k.nodeType ? k : document.createTextNode(String(k)));
        }
    }
    return node;
};

/** 一段 SVG 串变成节点（图标都是常量串，不接外来内容）。 */
export const icon = (markup, cls) => {
    const box = el('span', cls ? 'cbox-i ' + cls : 'cbox-i');
    box.innerHTML = markup;
    return box;
};

/** 按钮：`btn('名字', onClick, {cls, title, on})`。 */
export const btn = (label, onClick, opts = {}) => {
    const b = el('button', 'cbox-btn' + (opts.cls ? ' ' + opts.cls : '') + (opts.on ? ' is-on' : ''));
    b.type = 'button';
    add(b, [label]);
    if (opts.title) {
        b.title = opts.title;
    }
    b.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        onClick(ev);
    });
    return b;
};

/**
 * 数字格：和造型编辑器属性栏里那种一样（paint2/ui/bits.tsx 的 NumberField）—— 整格
 * 左右拖着改值，点一下进编辑，没有上下箭头。
 *
 * - 横着拖（过 3px 才算拖）：边拖边写 `onInput(v, false)`，画布上立刻看得到；松手再报
 *   一次最终值 `onInput(v, true)`。Shift 精调，Alt 十倍。
 * - 点一下（没拖）：进编辑、全选。回车或失焦落定，Esc 放弃；上下键按步长调，Shift 十倍。
 * - 打字的时候不边打边写：打到一半的「-」或者清空，会把形状先甩到 0 去。
 *
 * 选项：`label` 格子里左边那个小字（x、y、W、H），`suffix` 右边的单位，`min` / `max`，
 * `step` 上下键一次改多少，`scale` 拖一像素改多少，`snap` 拖出来的数对齐到多少的倍数
 * （默认 1，摩擦这种小数给 0.01），`title` 悬停提示。
 */
export const numField = (value, onInput, opts = {}) => {
    const step = opts.step ?? 1;
    const scale = opts.scale ?? 1;
    const snap = opts.snap ?? 1;
    const clamp = n => Math.min(opts.max ?? Infinity, Math.max(opts.min ?? -Infinity, n));
    // 对齐到 snap 的倍数；再过一遍 toFixed，0.1 + 0.2 那种尾巴才不会写进存档
    const snapped = n => Number((Math.round(n / snap) * snap).toFixed(6));
    const shown = n => String(Math.round(Number(n) * 1000) / 1000);
    let current = Number(value) || 0;
    const input = el('input', 'cbox-num-in');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.value = shown(current);
    const box = el('span', 'cbox-num',
        opts.label ? el('span', 'cbox-num-l', opts.label) : null,
        input,
        opts.suffix ? el('span', 'cbox-num-s', opts.suffix) : null);
    if (opts.title) {
        box.title = opts.title;
    }
    let drag = null;
    box.addEventListener('pointerdown', ev => {
        // 已经在编辑、又点在字上：照常选字
        if (ev.button !== 0 || (document.activeElement === input && ev.target === input)) {
            return;
        }
        ev.preventDefault();
        drag = {from: ev.clientX, base: current, moved: false};
        box.setPointerCapture?.(ev.pointerId);
    });
    box.addEventListener('pointermove', ev => {
        if (!drag) {
            return;
        }
        const dx = ev.clientX - drag.from;
        if (!drag.moved && Math.abs(dx) < 3) {
            return;
        }
        if (!drag.moved) {
            drag.moved = true;
            box.classList.add('is-scrub');
        }
        const speed = ev.shiftKey ? 0.1 : ev.altKey ? 10 : 1;
        const next = clamp(snapped(drag.base + (dx * scale * speed)));
        if (next !== current) {
            current = next;
            input.value = shown(current);
            onInput(current, false);
        }
    });
    const release = ev => {
        const d = drag;
        drag = null;
        box.releasePointerCapture?.(ev.pointerId);
        if (!d) {
            return;
        }
        if (d.moved) {
            box.classList.remove('is-scrub');
            onInput(current, true);
        } else if (ev.type === 'pointerup') {
            // 没拖动 = 一次点击，进编辑
            input.focus();
            input.select();
        }
    };
    box.addEventListener('pointerup', release);
    box.addEventListener('pointercancel', release);
    const commit = () => {
        const n = Number(input.value);
        if (input.value.trim() !== '' && Number.isFinite(n) && clamp(n) !== current) {
            current = clamp(n);
            onInput(current, true);
        }
        input.value = shown(current);
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') {
            input.blur();
        } else if (ev.key === 'Escape') {
            input.value = shown(current);
            input.blur();
        } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
            ev.preventDefault();
            current = clamp(snapped(current + ((ev.key === 'ArrowUp' ? 1 : -1) * (ev.shiftKey ? step * 10 : step))));
            input.value = shown(current);
            onInput(current, true);
        }
        // 画布的快捷键（删除、方向键挪、Ctrl+Z）不该在打字时触发
        ev.stopPropagation();
    });
    return box;
};

/** 一行「标签 + 控件」。 */
export const field = (label, ...controls) => el('div', 'cbox-field', el('label', 'cbox-label', label), el('div', 'cbox-controls', ...controls));

/** 滑杆。 */
export const slider = (value, onInput, opts = {}) => {
    const s = el('input', 'cbox-slider');
    s.type = 'range';
    s.min = String(opts.min ?? 0);
    s.max = String(opts.max ?? 8);
    s.step = String(opts.step ?? 0.5);
    s.value = String(value);
    s.addEventListener('input', () => onInput(Number(s.value), false));
    s.addEventListener('change', () => onInput(Number(s.value), true));
    return s;
};

/** 两三个互斥的小段。 */
export const seg = (options, current, onPick) => {
    const box = el('div', 'cbox-seg');
    for (const o of options) {
        const b = btn(o.label, () => onPick(o.value), {on: o.value === current, title: o.title});
        box.append(b);
    }
    return box;
};

/** 小标题条，右边可以放几个按钮。 */
export const head = (title, ...right) => el('div', 'cbox-head', el('span', 'cbox-head-t', title), el('span', 'cbox-head-r', ...right));

/** 清空。 */
export const clear = node => {
    node.replaceChildren();
    return node;
};
