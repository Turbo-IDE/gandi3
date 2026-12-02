/**
 * 图钉和画面之间的换算：一个 Anchor 现在在屏幕的哪儿、屏幕上的一点落下去是什么 Anchor。
 *
 * 画面就是协作指针用的那些（collab/surfaces）：同一个 key、同一套"文档坐标 ⇄ 屏幕"的换算，所以两个人
 * 缩放、滚动不一样，图钉也钉在同一处内容上。积木工作区另有一条：钉在积木上的图钉跟着那块积木走。
 */
import {allSurfaces, type Surface} from '../surfaces';
import type {Anchor} from './model';
import {locationFor} from './location';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 画面是积木工作区时，它的 Blockly 工作区（collab/cursors 登记的 surface 上挂着） */
const wsOf = (s: Surface): Any => (s as Surface & {ws?: Any}).ws ?? null;

/** 一个画面上能看见的 key 都有哪些：key 相同的画面可能不止一个（同一页开了两个面板） */
export const surfacesFor = (key: string): Surface[] => allSurfaces().filter(s => s.key === key && s.host.isConnected);

/**
 * 钉在积木上的图钉：它现在的文档坐标。积木在工作区里找得到就按积木算（跟着它走），找不到（删了、
 * 在别的页）就用落图钉时记下的那一点。
 */
export const anchorPoint = (s: Surface, a: Anchor): {x: number; y: number; lost?: boolean} => {
    const ws = wsOf(s);
    if (ws && a.block) {
        const block = ws.getBlockById?.(a.block);
        if (block && !block.isInsertionMarker?.()) {
            const xy = block.getRelativeToSurfaceXY?.();
            if (xy) {
                return {x: xy.x + (a.dx ?? 0), y: xy.y + (a.dy ?? 0)};
            }
        }
        return {x: a.x, y: a.y, lost: true};
    }
    return {x: a.x, y: a.y};
};

/** 图钉在屏幕上的位置（相对画面宿主的左上角）；画面外返回 null */
export const pinPosition = (s: Surface, a: Anchor): {left: number; top: number; lost?: boolean} | null => {
    const p = anchorPoint(s, a);
    const c = s.toClient(p);
    if (!c) {
        return null;
    }
    const box = s.host.getBoundingClientRect();
    const left = c.x - box.left;
    const top = c.y - box.top;
    // 滚到画面外面的不画（留一点边，图钉有大小）
    if (left < -24 || top < -24 || left > box.width + 24 || top > box.height + 24) {
        return null;
    }
    return {left, top, lost: p.lost};
};

/**
 * 在屏幕上 (clientX, clientY) 落一个图钉：落在哪个画面、文档坐标多少；点在积木上就钉在那块积木上。
 * 不在任何画面上返回 null（积木栏、角色列表、顶栏这些不能评论）。
 */
export const anchorAt = (clientX: number, clientY: number): Anchor | null => {
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) {
        return null;
    }
    // 最里面的那个画面（浮窗里的画面压在停靠格的画面上面）
    let best: Surface | null = null;
    for (const s of allSurfaces()) {
        if (s.host.contains(el) && (!best || best.host.contains(s.host))) {
            best = s;
        }
    }
    if (!best) {
        return null;
    }
    // 积木栏（工作区里的内置积木栏）不算：那里的积木不是作品的
    if ((el as Element).closest?.('.blocklyFlyout, .blocklyToolboxDiv, .blocks-toolbox')) {
        return null;
    }
    const p = best.toDoc(clientX, clientY);
    if (!p) {
        return null;
    }
    const anchor: Anchor = {key: best.key, x: p.x, y: p.y};
    const ws = wsOf(best);
    if (ws) {
        const target = (ws.__collabTargetId as string | undefined) ?? undefined;
        if (target) {
            anchor.target = target;
        }
        // 点在哪块积木上：从被点的元素往上找，第一个带 data-id、而且是这个工作区里的积木的 <g>。
        // 影子积木（参数里的数字框）往外再找一层，钉到它所在的那块真积木上。
        let block: Any = null;
        for (let n: Element | null = el as Element; n && !block; n = n.parentElement) {
            const id = n.getAttribute?.('data-id');
            const b = id ? ws.getBlockById?.(id) : null;
            if (b && !b.isShadow?.() && !b.isInsertionMarker?.()) {
                block = b;
            }
        }
        if (block) {
            const xy = block.getRelativeToSurfaceXY();
            anchor.block = block.id;
            anchor.label = String(block.toString?.() ?? '').replace(/\s+/g, ' ').trim();
            anchor.dx = Math.round((p.x - xy.x) * 10) / 10;
            anchor.dy = Math.round((p.y - xy.y) * 10) / 10;
        }
    }
    anchor.location = locationFor(anchor);
    return anchor;
};

/** 把一个讨论串挪到视口中间（评论面板里点一条时用） */
export const revealAnchor = (a: Anchor): boolean => {
    const s = surfacesFor(a.key)[0];
    if (!s) {
        return false;
    }
    const p = anchorPoint(s, a);
    if (s.panTo) {
        s.panTo(p.x, p.y, 1);
    }
    return true;
};
