import {Doc, NodeId, SceneNode, tightBoundsIn} from './doc';
import {IDENTITY, Mat, Rect, Vec, apply, compose, vec} from './geom';

/**
 * 智能参考线。
 *
 * 拖动的时候和别的图形对齐 —— 边对边、中对中，以及造型的旋转中心。这是排版
 * 类工具里最省事的一个功能：不用打开对齐面板，也不用事后微调，手拖到差不多的
 * 位置它自己就贴上去了。
 *
 * 阈值是屏幕像素而不是文档单位：放大到 800% 的时候，六个屏幕像素只是文档里的
 * 一点点，那时候人是在做精细调整，不该被吸走；缩到 20% 时六个屏幕像素是文档
 * 里的三十个单位，那时候人本来也看不出三十个单位的差别。
 */

/** 一条画出来的参考线，文档坐标。 */
export interface Guide {
    /** 竖线给 x，横线给 y。 */
    x?: number;
    y?: number;
    /** 线画多长：沿着另一个方向的范围。 */
    from: number;
    to: number;
    /*
     * 弱线：吸到网格上时画的那条，比对齐别的图形那条淡。
     *
     * 两种吸附同样都要给反馈（不给的话人不知道自己为什么停在这儿），但份量不一样：
     * 跟另一个图形对齐是一件「有对象」的事，值得一条实洋红；吸到网格只是量化到最近
     * 的格子，格子本来就画在那儿，再来一条同样重的线会满屏都是。
     */
    weak?: boolean;
}

/** 一段等距标注:沿某个方向的一段间隔,带数值。 */
export interface SpacingGuide {
    /** true = 横向的一段间隔(量的是 x 距离)。 */
    horizontal: boolean;
    /** 另一轴上画在哪:横段给 y,竖段给 x。 */
    at: number;
    from: number;
    to: number;
    /** 标注的距离(文档单位)。 */
    dist: number;
}

export interface Snap {
    dx: number;
    dy: number;
    guides: Guide[];
    spacing: SpacingGuide[];
}

const NONE: Snap = {dx: 0, dy: 0, guides: [], spacing: []};

/**
 * 舞台尺寸：吸附到舞台边/舞台中心、画舞台框和框外那圈压暗，都用它。
 *
 * 默认是 Scratch 的 480×360，但舞台比例是可以改的（设置里能选 16:9），改了之后这里
 * 要跟上 —— 否则造型编辑器里那个框还是 4:3，跟实际舞台对不上，用户照着框摆的东西
 * 到了舞台上就不在该在的地方。
 *
 * 做成模块级的可变值而不是塞进 Doc：舞台尺寸是整个作品的属性，不是某一张造型的，
 * 放 Doc 里每张造型都要存一份，还得考虑写进 SVG 之后别人打开怎么办。engine 改尺寸
 * 时调 setStageSize 通知过来就行。
 */
let STAGE_W = 480;
let STAGE_H = 360;

/**
 * 告诉造型编辑器舞台多大。
 *
 * engine 在应用舞台尺寸时调（见 vm/engine 的 applyStageSize）。
 */
export const setStageSize = (width: number, height: number): void => {
    if (width > 0 && height > 0) {
        STAGE_W = width;
        STAGE_H = height;
    }
};

/**
 * 舞台在造型坐标里的那个框。
 *
 * 旋转中心就是角色摆到舞台正中时的落点,所以这个框以它为中心;边长要乘上位图分
 * 辨率,因为造型坐标和舞台坐标差的正是这个倍数。吸附和画舞台边界用的是同一份计
 * 算 —— 两处各算一遍的话,总有一天会有一处忘了改。
 */
export const stageRect = (doc: Doc): Rect => {
    const res = doc.bitmapResolution ?? 1;
    const width = STAGE_W * res;
    const height = STAGE_H * res;
    return {
        x: doc.rotationCentre.x - (width / 2),
        y: doc.rotationCentre.y - (height / 2),
        width,
        height
    };
};

/**
 * 网格的格距：一个随缩放变的「整数」。
 *
 * 1、2、5、10、20、50…… 这样跳，保证屏幕上两条线不会挨得比 ~24 像素更近，缩到很
 * 远时也不会去画上万条线。
 *
 * 放在 model 里而不是 render 里，是因为画网格和吸附到网格必须用同一个数 —— 各算
 * 各的，总有一天会有一处忘了改，然后表现成「明明吸住了，却不在格子线上」。render
 * 那边的 drawGrid 从这里取。
 */
export const gridStep = (zoom: number): number => {
    const wanted = 24 / zoom;
    const power = Math.pow(10, Math.floor(Math.log10(wanted)));
    for (const n of [1, 2, 5]) {
        if (power * n >= wanted) {
            return power * n;
        }
    }
    return power * 10;
};

/** 一个盒子上参与吸附的三个位置：两条边和中线。 */
const stops = (box: Rect): {x: number[]; y: number[]} => ({
    x: [box.x, box.x + (box.width / 2), box.x + box.width],
    y: [box.y, box.y + (box.height / 2), box.y + box.height]
});

/**
 * 一次手势里那些不会变的吸附候选，算一遍存起来。
 *
 * 这是这套东西唯一会随图形数量退化的地方：`tightBoundsIn` 要走一遍节点的几何，
 * 一份几千条路径的稿子算一次就要几十毫秒 —— 而拖动一次能来上百个 pointermove。
 * 所以按「底稿 + 正在拖的那几个 + 当前视野」算一次缓存住（见 useEditor 的
 * snapTargetsFor）：手势期间这三样都不动，整趟拖动只算这一次。
 *
 * 另外两道闸：
 *  - 只收视野内（外扩一屏）的图形。看不见的东西吸上去也画不出参考线，人只会觉得
 *    「它自己跳了一下」；顺手把无限画布上远处的几千个图形挡在外面。
 *  - 还是太多就截断到 MAX_TARGETS。到这个量级时屏幕上早就密到看不出对齐了，
 *    多算的那些不改变手感，只是在烧时间。
 */
export interface SnapTargets {
    /** 边/中线吸附的全部目标：兄弟图形 + 旋转中心 + 舞台框。 */
    boxes: Rect[];
    /** 只有真实的兄弟图形，等距分布只看这些。 */
    siblings: Rect[];
    /** 网格的零点（造型的旋转中心），和 drawGrid 用的是同一个。 */
    gridOrigin: Vec;
}

/** 视野内最多收这么多个吸附目标。 */
const MAX_TARGETS = 2000;

const intersects = (a: Rect, b: Rect): boolean =>
    a.x <= b.x + b.width && a.x + a.width >= b.x &&
    a.y <= b.y + b.height && a.y + a.height >= b.y;

/**
 * 收集吸附目标。`ids` 是正在拖的那些（不参与，否则会和自己对齐）；`visible` 给
 * null 表示不按视野筛（没有视口信息时的退路）。
 */
export const snapTargets = (
    doc: Doc, ids: NodeId[], visible: Rect | null
): SnapTargets => {
    const skip = new Set(ids);
    const boxes: Rect[] = [];
    const siblings: Rect[] = [];
    for (const node of doc.children) {
        if (skip.has(node.id) || node.hidden) {
            continue;
        }
        if (siblings.length >= MAX_TARGETS) {
            break;
        }
        const box = tightBoundsIn(node);
        if (box && (!visible || intersects(box, visible))) {
            boxes.push(box);
            siblings.push(box);
        }
    }
    /*
     * 旋转中心也是一个吸附目标。
     *
     * 它决定角色转起来绕着哪儿，把主体对准它是很常见的一步；而它在画布上只是
     * 一个十字，没有边界，所以只能当成一个零宽零高的盒子参与。
     */
    boxes.push({
        x: doc.rotationCentre.x, y: doc.rotationCentre.y, width: 0, height: 0
    });
    /*
     * 舞台框(480×360,以旋转中心为中心)。
     *
     * 旋转中心就是角色摆到舞台正中时的落点,所以这个框的四条边就是舞台的边、
     * 中心就是舞台中心。加进来之后,拖到舞台中心/贴着舞台边都能自己吸上。
     */
    boxes.push(stageRect(doc));
    return {boxes, siblings, gridOrigin: doc.rotationCentre};
};

export interface SnapOptions {
    /** 网格格距（文档单位）。0 或不给＝不吸网格。 */
    grid?: number;
    /** 关掉边/中线和等距，只留网格。 */
    objects?: boolean;
    /**
     * 网格参考线比图形本身两头各长出多少（文档单位）。
     *
     * 不给的话，那条线正好画在图形自己的边上，被自己的轮廓盖得一点都看不出来 ——
     * 也就等于没有反馈。调用方按屏幕像素换算（`40 / zoom`），这样在哪个缩放下伸
     * 出来的那一截都是一样长。
     */
    reach?: number;
    /**
     * 中心磁吸：拖着的盒子的中心落进 `at` 周围 `radius`（文档单位）以内，就整个吸到 `at`，
     * 压过别的吸附。
     *
     * 给「选中图形的中心 ↔ 造型中心」用（反馈 #513）。按轴的边 / 中线吸附阈值只有几个
     * 像素，那是给「贴着谁的边」准备的，半径小才不会到处乱吸；可把主体对正造型中心是画
     * 角色时最常做的一步，几个像素的圈手一抖就出去了。这里按距离算、圈大一档，进了圈
     * x、y 一起落到中心上。调用方按屏幕像素换算，跟别的阈值一样不随缩放变。
     */
    centre?: {at: Vec; radius: number};
}

/**
 * 把一个盒子吸到别的图形、舞台、以及网格上。
 *
 * `moving` 是拖到当前位置的包围盒。返回的是还要再挪多少，以及该画哪几条线。
 *
 * 优先级是「图形 > 网格」：跟另一个图形对齐是人当下在做的事，网格只是没有别的可
 * 对齐时的落脚点。两者在同一条轴上抢的话让图形赢，否则会出现「明明贴着人家的边了，
 * 却被网格拽开半格」。x 和 y 各自独立判，所以「横向跟图形对齐、纵向落在格子上」是
 * 允许的。
 */
export const snapBox = (
    targets: SnapTargets, moving: Rect, threshold: number, opts: SnapOptions = {}
): Snap => {
    if (threshold <= 0) {
        return NONE;
    }
    const useObjects = opts.objects !== false;
    if (useObjects && opts.centre && opts.centre.radius > 0) {
        const {at, radius} = opts.centre;
        const cdx = at.x - (moving.x + (moving.width / 2));
        const cdy = at.y - (moving.y + (moving.height / 2));
        if (Math.hypot(cdx, cdy) <= radius) {
            // 十字过中心，两头比图形各长出一截，跟网格弱线伸出去的一样长。
            const reach = opts.reach ?? 0;
            const top = moving.y + cdy;
            const left = moving.x + cdx;
            return {
                dx: cdx,
                dy: cdy,
                guides: [
                    {x: at.x, from: top - reach, to: top + moving.height + reach},
                    {y: at.y, from: left - reach, to: left + moving.width + reach}
                ],
                spacing: []
            };
        }
    }
    const mine = stops(moving);
    let best: {delta: number; at: number; other: Rect} | null = null;
    let bestY: {delta: number; at: number; other: Rect} | null = null;

    if (useObjects) {
        for (const other of targets.boxes) {
            const theirs = stops(other);
            for (const from of mine.x) {
                for (const to of theirs.x) {
                    const delta = to - from;
                    if (Math.abs(delta) <= threshold &&
                        (!best || Math.abs(delta) < Math.abs(best.delta))) {
                        best = {delta, at: to, other};
                    }
                }
            }
            for (const from of mine.y) {
                for (const to of theirs.y) {
                    const delta = to - from;
                    if (Math.abs(delta) <= threshold &&
                        (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) {
                        bestY = {delta, at: to, other};
                    }
                }
            }
        }
    }

    const guides: Guide[] = [];

    /*
     * 等距分布(Figma 那招)。
     *
     * 拖动的盒子夹在同一行/列的两个图形之间时,自动吸到「左右间距相等」,并画出两
     * 段带数值的等距标注。只在这条轴还没被边/中线吸附占用时才做 —— 否则两种吸附会
     * 打架。
     */
    let dx = best?.delta ?? 0;
    let dy = bestY?.delta ?? 0;
    const spacing: SpacingGuide[] = [];
    if (useObjects && !best) {
        const sp = equalSpacing(moving, targets.siblings, threshold, true);
        if (sp) {
            dx = sp.delta;
            spacing.push(...sp.guides);
        }
    }
    if (useObjects && !bestY) {
        const sp = equalSpacing(moving, targets.siblings, threshold, false);
        if (sp) {
            dy = sp.delta;
            spacing.push(...sp.guides);
        }
    }

    /*
     * 网格：这条轴上没有别的东西可吸时的落脚点。
     *
     * 三个位置（左边、中线、右边）各量到最近一条格线的距离，取最近的那个 —— 只看
     * 左边的话，拖一个宽度不是整格数的图形永远对不齐右边，而人想要的往往正是那条边。
     *
     * O(1)，跟画布上有多少图形没关系。
     */
    let gridX: number | null = null;
    let gridY: number | null = null;
    const step = opts.grid ?? 0;
    if (step > 0) {
        const origin = targets.gridOrigin;
        const toGrid = (values: number[], base: number): {delta: number; at: number} | null => {
            let pick: {delta: number; at: number} | null = null;
            for (const from of values) {
                const at = base + (Math.round((from - base) / step) * step);
                const delta = at - from;
                if (Math.abs(delta) <= threshold &&
                    (!pick || Math.abs(delta) < Math.abs(pick.delta))) {
                    pick = {delta, at};
                }
            }
            return pick;
        };
        if (!best && spacing.length === 0) {
            const hit = toGrid(mine.x, origin.x);
            if (hit) {
                dx = hit.delta;
                gridX = hit.at;
            }
        }
        if (!bestY && spacing.length === 0) {
            const hit = toGrid(mine.y, origin.y);
            if (hit) {
                dy = hit.delta;
                gridY = hit.at;
            }
        }
    }

    /*
     * 参考线按吸附之后的盒子画。
     *
     * 线的两头要对着图形落定的位置：这里 dx、dy 已经是两条轴最终的挪动量。拿吸附前的
     * 盒子去算，线就比图形本身短一截或长一截（最多一个阈值那么多，放大后是明显的几个
     * 像素），看上去参考线和图形错开了；更糟的是横向吸附的量被加到纵向的坐标上。
     */
    const landed: Rect = {x: moving.x + dx, y: moving.y + dy, width: moving.width, height: moving.height};
    const reach = opts.reach ?? 0;
    if (best) {
        // 线从两个盒子里更靠上的那条边画到更靠下的那条，一眼能看出在跟谁对齐。
        guides.push({
            x: best.at,
            from: Math.min(landed.y, best.other.y),
            to: Math.max(landed.y + landed.height, best.other.y + best.other.height)
        });
    }
    if (bestY) {
        guides.push({
            y: bestY.at,
            from: Math.min(landed.x, bestY.other.x),
            to: Math.max(landed.x + landed.width, bestY.other.x + bestY.other.width)
        });
    }
    // 弱线两头各伸出一截，否则它正好被图形自己的轮廓盖住，等于没给反馈。
    if (gridX !== null) {
        guides.push({x: gridX, from: landed.y - reach, to: landed.y + landed.height + reach, weak: true});
    }
    if (gridY !== null) {
        guides.push({y: gridY, from: landed.x - reach, to: landed.x + landed.width + reach, weak: true});
    }

    return {dx, dy, guides, spacing};
};

const overlaps1d = (a0: number, a1: number, b0: number, b1: number): boolean =>
    Math.max(a0, b0) < Math.min(a1, b1);

/**
 * 把 moving 吸到「夹在两个邻居正中间、左右等距」的位置。horizontal=true 调 x。
 *
 * 邻居得跟 moving 在另一轴上有重叠(算同一行/列),一个在左一个在右。等距位置是
 * `(左邻居右边 + 右邻居左边 - moving 宽)/2`。取需要挪动最少的那一对。
 */
const equalSpacing = (
    moving: Rect, siblings: Rect[], threshold: number, horizontal: boolean
): {delta: number; guides: SpacingGuide[]} | null => {
    const lo = horizontal ? moving.x : moving.y;
    const size = horizontal ? moving.width : moving.height;
    const centre = lo + (size / 2);
    // 另一轴的范围,判重叠。
    const cA0 = horizontal ? moving.y : moving.x;
    const cA1 = cA0 + (horizontal ? moving.height : moving.width);

    const mates = siblings.filter(s => {
        const s0 = horizontal ? s.y : s.x;
        const s1 = s0 + (horizontal ? s.height : s.width);
        return overlaps1d(cA0, cA1, s0, s1);
    });

    const lefts: Rect[] = [];
    const rights: Rect[] = [];
    for (const s of mates) {
        const s0 = horizontal ? s.x : s.y;
        const sSize = horizontal ? s.width : s.height;
        (s0 + (sSize / 2) < centre ? lefts : rights).push(s);
    }

    let bestDelta: number | null = null;
    let bestPair: {l: Rect; r: Rect; target: number} | null = null;
    for (const l of lefts) {
        const lRight = (horizontal ? l.x + l.width : l.y + l.height);
        for (const r of rights) {
            const rLeft = horizontal ? r.x : r.y;
            if (rLeft <= lRight) {
                continue;
            }
            const target = (lRight + rLeft - size) / 2;
            const delta = target - lo;
            if (Math.abs(delta) <= threshold &&
                (bestDelta === null || Math.abs(delta) < Math.abs(bestDelta))) {
                bestDelta = delta;
                bestPair = {l, r, target};
            }
        }
    }
    if (bestDelta === null || !bestPair) {
        return null;
    }
    const {l, r, target} = bestPair;
    const lRight = horizontal ? l.x + l.width : l.y + l.height;
    const rLeft = horizontal ? r.x : r.y;
    const gap = target - lRight;
    // 标注画在 moving 的中线(另一轴)上。
    const cross = (horizontal ? moving.y : moving.x) + ((horizontal ? moving.height : moving.width) / 2);
    return {
        delta: bestDelta,
        guides: [
            {horizontal, at: cross, from: lRight, to: target, dist: gap},
            {horizontal, at: cross, from: target + size, to: rLeft, dist: rLeft - (target + size)}
        ]
    };
};

/** 一个点的吸附，画锚点和钢笔用。 */
export const snapPoint = (
    targets: SnapTargets, at: Vec, threshold: number, opts: SnapOptions = {}
): {at: Vec; guides: Guide[]} => {
    const snap = snapBox(
        targets, {x: at.x, y: at.y, width: 0, height: 0}, threshold, opts
    );
    return {at: vec(at.x + snap.dx, at.y + snap.dy), guides: snap.guides};
};

/**
 * 拖节点时的吸附候选：对象吸附的那一套盒子，加上画布上别的锚点。
 *
 * 跟 SnapTargets 一样是「按下时算一次」的东西（见上面那段说明），拖动的每一帧只拿
 * 来比，不重新收集。
 */
export interface AnchorSnapTargets {
    /** 别的锚点，文档坐标。整个点对上用它。 */
    points: Vec[];
    /** 边 / 中线 / 网格用的盒子，锚点已经当成零宽零高的盒子并进去了。 */
    boxes: SnapTargets;
}

/** 视野内最多收这么多个锚点。比图形的上限宽：一条路径就有几十个点。 */
const MAX_POINTS = 4000;

/**
 * 收集拖节点时的吸附候选。
 *
 * `moving(id, sub, index)` 说这个锚点是不是正被拖着 —— 它们不参与，否则点会被自己
 * 原来的位置吸住，挪不出阈值那一小圈。`base` 是照对象吸附那样收好的盒子（调用方
 * 已经把正在改的那几条路径排除了：它们的包围盒随着拖动在变，按下时那份是过期的）。
 */
export const anchorSnapTargets = (
    doc: Doc, base: SnapTargets,
    moving: (id: NodeId, sub: number, index: number) => boolean,
    visible: Rect | null
): AnchorSnapTargets => {
    const points: Vec[] = [];
    // 用显式的栈而不是递归：导入的 SVG 里组套组可以很深。
    const stack: {nodes: SceneNode[]; m: Mat}[] = [{nodes: doc.children, m: IDENTITY}];
    while (stack.length > 0 && points.length < MAX_POINTS) {
        const {nodes, m} = stack.pop()!;
        for (const node of nodes) {
            if (node.hidden) {
                continue;
            }
            const into = compose(m, node.transform);
            if (node.kind === 'group') {
                stack.push({nodes: node.children, m: into});
            } else if (node.kind === 'path') {
                node.path.subPaths.forEach((sub, s) => sub.anchors.forEach((a, i) => {
                    if (points.length >= MAX_POINTS || moving(node.id, s, i)) {
                        return;
                    }
                    const p = apply(into, a.at);
                    if (!visible || (p.x >= visible.x && p.x <= visible.x + visible.width &&
                        p.y >= visible.y && p.y <= visible.y + visible.height)) {
                        points.push(p);
                    }
                }));
            }
        }
    }
    return {
        points,
        boxes: {
            boxes: [...base.boxes, ...points.map(p => ({x: p.x, y: p.y, width: 0, height: 0}))],
            /*
             * 等距分布不给点用。
             *
             * 那是「一个图形夹在两个图形正中间」的吸附，配的是两段带数值的间距标注；
             * 一个点没有宽度，夹在中间这件事对它没意义，标注也画不出来，只会变成
             * 「点莫名其妙停在一个什么都没有的地方」。
             */
            siblings: [],
            gridOrigin: base.gridOrigin
        }
    };
};

/**
 * 把正在拖的锚点吸到候选上。
 *
 * 先看能不能整个落在另一个锚点上，不能再按轴分别对齐（别的锚点、图形的边和中线、
 * 舞台、网格）。两步分开是因为按轴各取最近的话，x 可能吸到甲点、y 吸到乙点，结果
 * 落在两个点之间的一个空位上 —— 而把一个点拖到另一个点跟前，要的就是叠上去。
 */
export const snapAnchor = (
    targets: AnchorSnapTargets, at: Vec, threshold: number, opts: SnapOptions = {}
): {at: Vec; guides: Guide[]} => {
    if (threshold <= 0) {
        return {at, guides: []};
    }
    let near: Vec | null = null;
    let nearest = threshold;
    for (const p of targets.points) {
        // 先用包围框筛一遍，绝大多数点在这里就出局了，不用开方。
        const dx = Math.abs(p.x - at.x);
        const dy = Math.abs(p.y - at.y);
        if (dx > nearest || dy > nearest) {
            continue;
        }
        const d = Math.hypot(dx, dy);
        if (d <= nearest) {
            near = p;
            nearest = d;
        }
    }
    if (near) {
        /*
         * 叠在另一个点上：过这个点画一个小十字。
         *
         * 两个点重合时「从我画到它」的线长度是零，什么都看不见；十字两头各伸出一截
         * （和网格弱线伸出去的是同一个长度），人才知道是吸住了而不是碰巧停在这儿。
         */
        const reach = opts.reach ?? threshold;
        return {
            at: near,
            guides: [
                {x: near.x, from: near.y - reach, to: near.y + reach},
                {y: near.y, from: near.x - reach, to: near.x + reach}
            ]
        };
    }
    return snapPoint(targets.boxes, at, threshold, opts);
};
