/**
 * CLI 改了一页积木之后，正开着这个角色的工作区里给改动配一个「描边成形」的效果（2026-11-06 设计稿定的）：
 *
 *   新出现的脚本  从上往下一块接一块：先用强调色把轮廓画出来，再填上颜色和字
 *   改过的脚本    一道细光沿着每块的轮廓从上往下走一遍
 *   删掉的脚本    从下往上一块接一块：先褪掉填色只剩轮廓，再把轮廓擦掉
 *
 * CLI 是一次性整页写进来的，这样演出来才有「被画出来」的过程。不画粒子、不整块发白 —— 动的只有积木自己的轮廓和透明度。
 *
 * CLI 改作品之前（localMcp 调工具之前）记下开着的工作区里每段脚本的结构指纹，并把每段脚本的 SVG 复制一份
 * （删掉的脚本写完就没了，退场动画要用它）；工具返回后再算一遍。整页重写时 CLI 可能给没动过的脚本换了新 id，
 * 所以先按内容配对：内容还在的算没动；再按 id 分改过 / 新的。工作区收到 VM 的更新会整页重建，所以等它重建完再找积木。
 * 动画只动透明度和描边：积木根节点的位置在 transform 属性上，CSS transform 会盖掉它，不碰。
 */
import {engine} from '@/vm/engine';
import {getSettings} from '@/settings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const RETRY_MS = [250, 650, 1400];

/* ---- 哪些脚本变了 ---------------------------------------------------------- */

/** 一段脚本的结构：沿 next 和输入口走一遍（用栈，不递归：几千块一条链会爆栈）。 */
const printOf = (blocks: Record<string, Any>, topId: string): string => {
    const out: string[] = [];
    const stack = [topId];
    const seen = new Set<string>();
    while (stack.length) {
        const id = stack.pop()!;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const block = blocks[id];
        if (!block) continue;
        out.push(`${block.opcode}|${JSON.stringify(block.fields ?? {})}|${JSON.stringify(block.mutation ?? null)}`);
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (input?.block) stack.push(input.block);
            if (input?.shadow && input.shadow !== input.block) stack.push(input.shadow);
        }
        if (block.next) stack.push(block.next);
    }
    return out.join('\n');
};

const printsOf = (targetId: string): Map<string, string> => {
    const target = engine.vm.runtime.getTargetById?.(targetId);
    const blocks = target?.blocks?._blocks ?? {};
    const prints = new Map<string, string>();
    for (const [id, block] of Object.entries(blocks) as Array<[string, Any]>) {
        if (block?.topLevel && !block.shadow) prints.set(id, printOf(blocks, id));
    }
    return prints;
};

/** 先按内容配对，剩下的按 id 分：改过的、新出现的、删掉的。 */
export const diffScripts = (old: Map<string, string>, now: Map<string, string>):
    {added: string[]; changed: string[]; removed: string[]} => {
    const pool = new Map<string, number>();
    for (const print of old.values()) pool.set(print, (pool.get(print) ?? 0) + 1);
    const unmatchedOld = new Set(old.keys());
    const keptPrints = new Map<string, number>();
    const added: string[] = [];
    const changed: string[] = [];
    for (const [id, print] of now) {
        const left = pool.get(print) ?? 0;
        if (left > 0) {
            pool.set(print, left - 1);
            keptPrints.set(print, (keptPrints.get(print) ?? 0) + 1);
            continue;
        }
        if (old.has(id)) changed.push(id);
        else added.push(id);
    }
    // 旧的里面：同 id 还在的（改过）、内容被配走的（没动）都不算删
    for (const [id, print] of old) {
        if (now.has(id)) { unmatchedOld.delete(id); continue; }
        const kept = keptPrints.get(print) ?? 0;
        if (kept > 0) { keptPrints.set(print, kept - 1); unmatchedOld.delete(id); }
    }
    return {added, changed, removed: [...unmatchedOld]};
};

const workspacesOf = (targetId: string): Any[] => {
    const B = (window as Any).Blockly;
    return (Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[])
        .filter(ws => !ws.isFlyout && ws.documentId === targetId && ws.getInjectionDiv?.()?.isConnected);
};

/** 工作区在屏幕上看得见吗（被收起、没布局的不算）。 */
const visible = (ws: Any): boolean => {
    const r = ws.getInjectionDiv?.()?.getBoundingClientRect?.() as DOMRect | undefined;
    return Boolean(r && r.width > 4 && r.height > 4);
};

/* ---- 动画 ------------------------------------------------------------------ */

/** 主题的动画倍数（关掉时接近 0）；系统要求少动画时也当关掉。 */
const motion = (): number => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--g-motion'));
    return Number.isFinite(v) ? v : 1;
};
const accent = (): string => getComputedStyle(document.documentElement).getPropertyValue('--g-accent').trim() || '#4c8dff';

interface Piece {parts: Element[]; outline: SVGPathElement | null; order: number}

/**
 * 一段脚本按从上到下拆成「一块一块」：每块是它自己的那几样（外轮廓、字段、文字），不含套在里面的子积木
 * （子积木有自己的一份）。order 是出场顺序；影子积木（输入框里的数字，组上没有 blocklyDraggable）跟它的父积木同一拍。
 * 用 DOM 而不是 Blockly 的积木对象：退场动画用的是写之前复制下来的 SVG，那边已经没有积木对象了。
 */
const piecesOf = (root: Element): Piece[] => {
    const isBlock = (el: Element): boolean => el.tagName === 'g' &&
        [...el.children].some(c => c.tagName === 'path' && c.classList.contains('blocklyBlockBackground'));
    const groups = [root, ...root.querySelectorAll('g')].filter(isBlock);
    const blocks = new Set(groups);
    const order = new Map<Element, number>();
    let n = 0;
    for (const g of groups) {
        const shadow = !g.classList.contains('blocklyDraggable') && g !== root;
        let parent: Element | null = g.parentElement;
        while (parent && !blocks.has(parent)) parent = parent.parentElement;
        order.set(g, shadow && parent && order.has(parent) ? order.get(parent)! : n++);
    }
    return groups.map(g => ({
        parts: [...g.children].filter(c => !blocks.has(c)),
        outline: g.querySelector(':scope > path.blocklyBlockBackground') as SVGPathElement | null,
        order: order.get(g) ?? 0
    }));
};

/** 每块之间隔多久：块多了压短，整段不超过 ~0.8 秒。 */
const stepFor = (count: number, base: number): number => Math.min(base, 800 / Math.max(1, count));
const countOf = (pieces: Piece[]): number => pieces.reduce((m, p) => Math.max(m, p.order), 0) + 1;

const run = (el: Element, frames: Keyframe[], options: KeyframeAnimationOptions): void => {
    if (typeof (el as Any).animate === 'function') (el as HTMLElement).animate(frames, options);
};

const traceFrames = (color: string, length: number, from: number, to: number, fillFrom: number, fillTo: number): Keyframe[] => [
    {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: `${from}`, fillOpacity: fillFrom},
    {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: `${to}`, fillOpacity: fillFrom, offset: 0.55},
    {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: `${to}`, fillOpacity: fillTo, offset: 0.8},
    {strokeDasharray: `${length}`, strokeDashoffset: `${to}`, fillOpacity: fillTo}
];

const appear = (root: Element, k: number): void => {
    const color = accent();
    const pieces = piecesOf(root);
    const step = stepFor(countOf(pieces), 90) * k;
    for (const piece of pieces) {
        const delay = piece.order * step;
        // 先描出外轮廓，再填上颜色和字
        const length = piece.outline?.getTotalLength?.() ?? 0;
        if (piece.outline && length > 0) {
            run(piece.outline, traceFrames(color, length, length, 0, 0, 1), {duration: 700 * k, delay, easing: 'ease-in-out', fill: 'backwards'});
        }
        for (const part of piece.parts) {
            if (part === piece.outline) continue;
            run(part, [{opacity: 0}, {opacity: 1}], {duration: 220 * k, delay: delay + 420 * k, easing: 'ease-out', fill: 'backwards'});
        }
    }
};

/** 改过的：一道细光从上往下沿着每块的外轮廓走过去。 */
const changed = (root: Element, k: number): void => {
    const color = accent();
    const pieces = piecesOf(root);
    const step = stepFor(countOf(pieces), 45) * k;
    for (const piece of pieces) {
        if (!piece.outline) continue;
        run(piece.outline, [
            {stroke: color, strokeWidth: '1px'},
            {stroke: color, strokeWidth: '2px', offset: 0.3},
            {strokeWidth: '1px'}
        ], {duration: 620 * k, delay: piece.order * step, easing: 'ease-out'});
    }
};

/** 删掉的脚本：把写之前复制的 SVG 放回原位，从下往上先褪填色、再擦轮廓，演完拿掉。 */
const vanish = (ghost: Ghost, k: number): void => {
    const canvas = ghost.ws.getCanvas?.();
    if (!canvas) return;
    const node = ghost.clone.cloneNode(true) as SVGGElement;
    node.setAttribute('pointer-events', 'none');
    node.classList.add('agent-ghost');
    canvas.appendChild(node);
    const color = accent();
    const pieces = piecesOf(node);
    const count = countOf(pieces);
    const step = stepFor(count, 70) * k;
    let longest = 0;
    for (const piece of pieces) {
        const delay = (count - 1 - piece.order) * step;
        const length = piece.outline?.getTotalLength?.() ?? 0;
        if (piece.outline && length > 0) {
            run(piece.outline, [
                {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: '0', fillOpacity: 1},
                {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: '0', fillOpacity: 0, offset: 0.35},
                {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: `${-length}`, fillOpacity: 0, strokeOpacity: 1, offset: 0.95},
                {stroke: color, strokeWidth: '1.6px', strokeDasharray: `${length}`, strokeDashoffset: `${-length}`, fillOpacity: 0, strokeOpacity: 0}
            ], {duration: 620 * k, delay, easing: 'ease-in-out', fill: 'forwards'});
        }
        for (const part of piece.parts) {
            if (part !== piece.outline) run(part, [{opacity: 1}, {opacity: 0}], {duration: 180 * k, delay, fill: 'forwards'});
        }
        longest = Math.max(longest, delay + 620 * k);
    }
    window.setTimeout(() => node.remove(), longest + 80);
};

/* ---- 接上写入 -------------------------------------------------------------- */

interface Ghost {ws: Any; clone: SVGGElement}
interface Before {prints: Map<string, string>; ghosts: Map<string, Ghost>}

const beforeOf = (targetId: string): Before => {
    const ghosts = new Map<string, Ghost>();
    for (const ws of workspacesOf(targetId)) {
        if (!visible(ws)) continue;
        for (const block of ws.getTopBlocks?.(false) ?? []) {
            const root = block.getSvgRoot?.() as SVGGElement | undefined;
            if (root && !ghosts.has(block.id)) ghosts.set(block.id, {ws, clone: root.cloneNode(true) as SVGGElement});
        }
    }
    return {prints: printsOf(targetId), ghosts};
};

const show = (targetId: string, before: Before): void => {
    const {added, changed: edited, removed} = diffScripts(before.prints, printsOf(targetId));
    const k = Math.min(1.5, motion());
    if (k < 0.1 || (!added.length && !edited.length && !removed.length)) return;
    for (const id of removed) {
        const ghost = before.ghosts.get(id);
        if (ghost && visible(ghost.ws) && ghost.ws.getCanvas?.()?.isConnected) vanish(ghost, k);
    }
    // 新的、改过的：等工作区重建完，找得到积木再动
    let pending = new Map<string, 'in' | 'change'>([...added.map(id => [id, 'in'] as const), ...edited.map(id => [id, 'change'] as const)]);
    const attempt = (): void => {
        if (!pending.size) return;
        for (const ws of workspacesOf(targetId)) {
            if (!visible(ws)) continue;
            for (const [id, kind] of [...pending]) {
                const root = ws.getBlockById?.(id)?.getSvgRoot?.();
                if (!root) continue;
                pending.delete(id);
                if (kind === 'in') appear(root, k);
                else changed(root, k);
            }
        }
    };
    // 第一次尽早找：重建得快的话，积木一出现就从透明开始，不先闪一下
    requestAnimationFrame(attempt);
    for (const ms of RETRY_MS) window.setTimeout(attempt, ms);
    window.setTimeout(() => { pending = new Map(); }, RETRY_MS[RETRY_MS.length - 1] + 50);
};

/** 写之前：现在开着的每个工作区，记下它那个角色的脚本指纹和 SVG。效果关着就什么都不记。 */
export interface Captured {targets: Map<string, Before>}

export const captureBlocks = (): Captured => {
    if (!getSettings().cliBlockMagic) return {targets: new Map()};
    const B = (window as Any).Blockly;
    const targets = new Map<string, Before>();
    for (const ws of Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[]) {
        const id = ws.documentId;
        if (ws.isFlyout || typeof id !== 'string' || targets.has(id) || !ws.getInjectionDiv?.()?.isConnected || !visible(ws)) continue;
        targets.set(id, beforeOf(id));
    }
    return {targets};
};

/** 写完：和写之前比，给开着的工作区里的改动配效果。 */
export const showBlockChanges = (captured: Captured): void => {
    for (const [targetId, before] of captured.targets) show(targetId, before);
};
