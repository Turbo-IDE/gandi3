/**
 * 右栏顶上的「物理」一节：这个角色怎么动（静止、动态、角色……）和它的材质。
 *
 * 行是扩展注册的（`registerObjectSection` 里 `page: 'collision'` 的那几节，现在只有物理
 * 扩展的「物理」），这里只管画成这一页的样子。没装那个扩展就什么都不画 —— 碰撞箱照样
 * 给「碰到」判定用。
 *
 * **改的是左栏选中的那一层。** 选着一组就改这一组，选着一张造型就只改这一张。里面一层
 * 只存它改过的那几项：没改的行是灰的，跟着上一级走；改过的行带一个「这张」/「这组」的
 * 标记，点一下拿掉这一层的改动，改回跟着上一级。最外面那一层（整个物体）没有「跟着谁」，
 * 所以什么标记都不画。读写规则见 objects.ts 的 dataLayers。
 */

import {btn, el, head, icon, numField, seg} from './dom.js';
import {tr} from './l10n.js';

/** 扩展写在行定义里的字（行名、选项、提示）：有就翻，没有原样。 */
const x = text => (text ? tr(text) : text);

const CARET_R = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4.5 9.5 8 6 11.5"/></svg>';
const CARET_D = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>';

/** 「更多」开没开：按节记，重画、换造型都不动它。 */
const opened = new Map();

/** 这一行管着哪几项。 */
const keysOf = row => {
    if (row.keys) {
        return row.keys;
    }
    if (row.kind === 'group') {
        return row.children.flatMap(keysOf);
    }
    return row.key ? [row.key] : [];
};

const optionsOf = row => row.options.map(o => (typeof o === 'string' ? {value: o, label: o} : {...o, label: x(o.label), title: x(o.title)}));

/**
 * 画一节。
 * @param {HTMLElement} box 右栏。
 * @param {object} ui 页面共享状态（见 index.js）。
 * @param {object} def 这一节的定义（SectionDef）。
 */
const drawSection = (box, ui, def) => {
    const api = ui.api();
    const target = api?.target;
    const objects = ui.objects;
    if (!target || !objects?.resolveData) {
        return;
    }
    const scope = ui.scope();
    const perCostume = scope.kind === 'costume';
    const layerId = perCostume ? objects.costumeScope(scope.id) : scope.id;
    const resolved = objects.resolveData(target, def.id, layerId);
    const d = {...def.defaults, ...resolved.data};
    // 最外面那一层：没有上一级可跟
    const outer = resolved.layers[0] === layerId;
    const mine = perCostume ? tr('这张') : tr('这组');
    const above = perCostume ? tr('分组') : tr('上一级');

    // 撤销菜单里那句话：「改「滑行」的物理」
    const label = tr('改「{name}」的{what}', {name: String(scope.id).split('//').pop() || tr('根目录'), what: x(def.title)});

    /*
     * 数字格拖着改的那一串写并成一条撤销：同一个 key、连着来的写，宿主会合并
     * （见 objects 的 MERGE_MS）。
     */
    /** 这一层自己写着的那几项（不含默认值、不含别的层）。 */
    const ownData = () => objects.layerData?.(target, layerId, def.id) ?? {};
    const write = (patch, mergeKey) => {
        // 这一层头一回写：把这一节的版本号一起写进去（以后数据要改形状，靠它认是哪一版）
        const stamp = def.version && !('v' in ownData()) ? {v: def.version} : null;
        objects.setLayerData(target, layerId, def.id, {...stamp, ...patch},
            {label, ...(mergeKey ? {key: 'cbody:' + layerId + ':' + mergeKey} : {})});
        ui.refresh();
    };
    const reset = keys => {
        // 拿掉之后这一层只剩版本号了，就连它一起拿掉：一项都不剩，这一层的这一节才会整个消失
        const left = Object.keys(ownData()).filter(k => k !== 'v' && !keys.includes(k));
        objects.clearLayerData(target, layerId, def.id, left.length ? keys : [...keys, 'v'], {label});
        ui.refresh();
    };
    const ownOf = row => !outer && keysOf(row).some(k => resolved.from[k] === layerId);
    const shown = row => (!row.when || row.when(d)) && !(row.shared && !outer);

    /** 改过的行尾那个标记：点一下改回跟着上一级。 */
    const ownTag = row => {
        const tag = el('button', 'cbox-tag is-own cbox-body-own', mine);
        tag.type = 'button';
        tag.title = tr('只有{mine}是这个值，点一下改回跟着{above}', {mine, above});
        tag.addEventListener('click', ev => {
            ev.preventDefault();
            ev.stopPropagation();
            reset(keysOf(row));
        });
        return tag;
    };

    /** 一个控件。`inner` 为真时是一行里并排的几个之一，名字写进格子里。 */
    const control = (row, inner) => {
        const patchOf = v => (row.patch ? row.patch(v, d) : {[row.key]: v});
        switch (row.kind) {
        case 'seg': {
            const current = row.value ? row.value(d) : d[row.key];
            return seg(optionsOf(row), current, v => write(patchOf(v)));
        }
        case 'switch':
            return seg([{value: false, label: tr('关')}, {value: true, label: tr('开')}], Boolean(d[row.key]),
                v => write(patchOf(v)));
        case 'number': {
            const step = row.step ?? 1;
            return numField(Number(d[row.key]) || 0, v => write(patchOf(v), row.key), {
                label: inner ? x(row.label) : undefined,
                suffix: row.suffix,
                min: row.min,
                max: row.max,
                step,
                snap: step,
                scale: step,
                title: x(row.title)
            });
        }
        case 'tags': {
            const have = new Set((Array.isArray(d[row.key]) ? d[row.key] : []).map(String));
            const chips = el('div', 'cbox-body-chips');
            for (const o of optionsOf(row)) {
                chips.append(btn(o.label, () => {
                    const next = new Set(have);
                    if (!next.delete(o.value)) {
                        next.add(o.value);
                    }
                    write(patchOf(optionsOf(row).map(x => x.value).filter(x => next.has(x))));
                }, {on: have.has(o.value)}));
            }
            return chips;
        }
        case 'text': {
            const input = el('input', 'cbox-body-text');
            input.type = 'text';
            const fallback = String(def.defaults[row.key] ?? '');
            const now = String(d[row.key] ?? '');
            // 和默认值一样就空着，露出占位字（「默认」）
            input.value = now === fallback ? '' : now;
            input.placeholder = x(row.placeholder) || '';
            const commit = () => {
                const next = input.value.trim() || fallback;
                if (next !== now) {
                    write(patchOf(next));
                }
            };
            input.addEventListener('blur', commit);
            input.addEventListener('keydown', ev => {
                if (ev.key === 'Enter') {
                    input.blur();
                } else if (ev.key === 'Escape') {
                    input.value = now === fallback ? '' : now;
                    input.blur();
                }
                // 画布的快捷键（删除、方向键挪、Ctrl+Z）不该在打字时触发
                ev.stopPropagation();
            });
            return input;
        }
        default:
            return null;
        }
    };

    /** 一行：名字 + 控件（+ 改过的标记）。没改过、跟着上一级的整行调灰。 */
    const line = row => {
        if (row.kind === 'note') {
            return [el('div', 'cbox-body-note', x(row.text))];
        }
        const own = ownOf(row);
        const cls = !outer && !own ? ' is-inherit' : '';
        const out = [];
        if (row.kind === 'seg' && row.wide) {
            const wide = control(row, false);
            wide.classList.add('cbox-body-kind');
            out.push(el('div', 'cbox-body-wide' + cls, wide, own ? ownTag(row) : null));
        } else {
            const kids = row.kind === 'group'
                ? row.children.filter(shown).map(c => control(c, true))
                : [control(row, false)];
            const node = el('div', 'cbox-field cbox-body-field' + cls,
                el('label', 'cbox-label', x(row.label) || ''),
                el('div', 'cbox-controls', ...kids),
                own ? ownTag(row) : null);
            if (row.title) {
                node.title = x(row.title);
            }
            out.push(node);
        }
        const hint = x(row.hint?.(d));
        if (hint) {
            out.push(el('div', 'cbox-note', hint));
        }
        return out;
    };

    const where = perCostume
        ? tr('造型「{name}」', {name: String(scope.id).split('//').pop()})
        : tr('分组「{name}」', {name: String(scope.id).split('//').pop() || tr('根目录')});
    const section = el('div', 'cbox-body');
    section.append(head(x(def.title), el('span', 'cbox-tag' + (perCostume ? ' is-own' : ''), where)));
    if (!outer) {
        const note = el('div', 'cbox-note', tr('灰的跟着{above}，改过的只归{mine}', {above, mine}));
        note.title = tr('没改的行跟着{above}走；改过的行尾有「{mine}」，点一下改回去', {above, mine});
        section.append(note);
    }

    const rows = (def.rows || []).filter(shown);
    for (const row of rows.filter(r => !r.more)) {
        section.append(...line(row));
    }

    const more = rows.filter(r => r.more);
    if (more.length) {
        const open = opened.get(def.id) === true;
        const changed = more.filter(ownOf).length;
        // 收着的时候说里面有什么；这一层在里面改过东西就说改了几项，免得藏着看不见
        const summary = changed ? tr('{mine}改了 {n} 项', {mine, n: changed}) : more.map(r => x(r.label)).filter(Boolean).join(' · ');
        const toggle = el('button', 'cbox-body-more',
            icon(open ? CARET_D : CARET_R),
            el('span', 'cbox-body-more-t', tr('更多')),
            open ? null : el('span', 'cbox-body-sum', summary));
        toggle.type = 'button';
        toggle.addEventListener('click', ev => {
            ev.preventDefault();
            opened.set(def.id, !open);
            ui.refresh();
        });
        section.append(toggle);
        if (open) {
            for (const row of more) {
                section.append(...line(row));
            }
        }
    }
    box.append(section);
};

/**
 * 画在碰撞页的那几节（没有就什么都不画）。
 * @param {HTMLElement} box 右栏。
 * @param {object} ui 页面共享状态。
 */
export const drawBody = (box, ui) => {
    for (const def of ui.bodySections()) {
        try {
            drawSection(box, ui, def);
        } catch (err) {
            // 一节画坏了别把整栏带走：下面的形状表还得能用
            console.error('[碰撞页]「' + def.title + '」一节画不出来', err);
        }
    }
};
