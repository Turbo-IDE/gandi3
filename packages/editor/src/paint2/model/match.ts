import {Rect, Vec} from './geom';
import {SceneNode} from './doc';
import {tightBoundsIn} from './doc';

/**
 * 两帧之间「谁是谁」。
 *
 * 补间要拿两张造型的图层配对。以前只按下标配（a.children[i] ↔ b.children[i]），这在两帧
 * 图层顺序完全一致时才对 —— 而只要在尾帧里调过层序、删了又加过一个形状、或者用了布尔
 * 运算/编组，下标就错位了。一错位「披风」就会去和「刀」插值：两条形状不相干，几何保持
 * 不变，但变换、填充、透明度照插不误，于是没动过的部分反而被拖走、染上别人的颜色。
 *
 * 现在分三轮：
 *
 * 1. **按身份**。节点 id 现在能穿过 SVG 往返（见 svgOut 的 data-p2-id），复制帧时两边
 *    天然是同一个 id，配对是确定的，不用猜。
 * 2. **按外观**。外面导入的 SVG 没有那个属性，或者形状被重建过（布尔运算会生成新节点），
 *    就比长相：形状、颜色、大小、位置各算一个分数，加权到 0..1。够像才算同一个东西。
 * 3. **剩下的按下标**。两边都还剩的，顺序对上就配，这是原来的行为，作为兜底。
 *
 * 配不上的就是「新增」或「删除」，交给调用方决定是突然出现还是淡入淡出。
 */

/** 外观相似到这个程度才认为是同一个东西。 */
export const SIMILAR_ENOUGH = 0.9;

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/** 两个数有多接近，1 是一样，0 是差了一倍以上。 */
const nearness = (a: number, b: number): number => {
    const big = Math.max(Math.abs(a), Math.abs(b));
    if (big < 1e-9) {
        return 1;
    }
    return clamp01(1 - (Math.abs(a - b) / big));
};

const centreOf = (box: Rect): Vec => ({
    x: box.x + (box.width / 2),
    y: box.y + (box.height / 2)
});

export interface Pair {
    from: SceneNode;
    to: SceneNode;
}

export type MatchMode = 'motion' | 'identity';

/** 配对的可调项；见 tween.ts 的 TweenOptions。 */
export interface MatchOptions {
    /** 外观轮的门槛，越高越保守。 */
    threshold: number;
    /** 前三轮都配不上时，是否按剩下的顺序硬配。 */
    indexFallback: boolean;
}

export const DEFAULT_MATCH: MatchOptions = {
    threshold: SIMILAR_ENOUGH,
    indexFallback: true
};

export interface Matched {
    pairs: Pair[];
    /** 只在前一帧有的：这一段里要退场。 */
    gone: SceneNode[];
    /** 只在后一帧有的：这一段里要入场。 */
    born: SceneNode[];
}

/* ---- 长得像不像 --------------------------------------------------------- */

/** 一个节点的「形状指纹」：子路径数、每条的锚点数、闭合与否。 */
const shapeKey = (node: SceneNode): string => {
    if (node.kind !== 'path') {
        return node.kind;
    }
    return `p:${node.path.subPaths.map(sub =>
        `${sub.anchors.length}${sub.closed ? 'c' : 'o'}`).join(',')}`;
};

/**
 * 节点不算位置时的完整指纹。
 *
 * 老造型没有 data-p2-id，但复制一帧后移动/旋转图层时，节点自己的路径和样式仍然逐项
 * 相同。先拿这些不随摆放变化的数据认人，比只看「几个锚点、什么颜色」可靠得多；截图里
 * 的刀、刀鞘、披风都是同色细长路径，粗略指纹很容易互相认错。
 *
 * transform 和 opacity 故意不放进来，它们正是补间最常改变的东西。JSON.stringify 在这里
 * 是稳定的：这些对象都由同一套 SVG reader 按固定字段顺序生成。
 */
const contentKey = (node: SceneNode): string => {
    switch (node.kind) {
    case 'path':
        return JSON.stringify({
            kind: node.kind,
            path: node.path,
            fills: node.fills,
            strokes: node.strokes,
            fillRule: node.fillRule,
            cornerRadius: node.cornerRadius,
            cornerSmoothing: node.cornerSmoothing,
            outline: node.outline,
            effects: node.effects,
            blend: node.blend
        });
    case 'text':
        return JSON.stringify({
            kind: node.kind,
            text: node.text,
            font: node.font,
            size: node.size,
            weight: node.weight,
            italic: node.italic,
            align: node.align,
            lineHeight: node.lineHeight,
            letterSpacing: node.letterSpacing,
            fills: node.fills,
            strokes: node.strokes,
            effects: node.effects,
            blend: node.blend
        });
    case 'raster':
        return JSON.stringify({
            kind: node.kind,
            width: node.width,
            height: node.height,
            source: node.source,
            cornerRadius: node.cornerRadius,
            effects: node.effects,
            blend: node.blend
        });
    case 'group':
        return JSON.stringify({
            kind: node.kind,
            clip: node.clip,
            children: node.children.map(contentKey),
            effects: node.effects,
            blend: node.blend
        });
    }
};

/** 第一层填充的颜色，用来分辨「同样是个圆，一个红一个蓝」。 */
const mainColour = (node: SceneNode): string | null => {
    if (node.kind !== 'path' && node.kind !== 'text') {
        return null;
    }
    const fill = node.fills.find(f => f.on !== false);
    if (fill && fill.kind === 'solid') {
        return fill.colour;
    }
    const stroke = node.strokes.find(st => st.on !== false);
    if (stroke && stroke.fill.kind === 'solid') {
        return stroke.fill.colour;
    }
    return null;
};

/**
 * 两个节点有多像，0..1。
 *
 * 四项加权。形状占的比重最大：一个角色身上真正把零件区分开的是轮廓，颜色和位置都可能
 * 在两帧之间大改（这本来就是动画在做的事），唯独「几个子路径、各多少个锚点」很少变 ——
 * 变了通常就说明真的是另一个东西了。
 *
 * 位置只占一成：补间的两帧之间零件本来就会移动，位置太重了会把「同一只手抬起来」判成
 * 两个不同的东西。但完全不看也不行 —— 一个角色身上常有好几个一模一样的零件（两只手、
 * 两条腿），那时候只有位置能分辨谁是谁。
 */
export const similarity = (a: SceneNode, b: SceneNode): number => {
    if (a.kind !== b.kind) {
        return 0;
    }
    // 形状对不上就直接不是一个东西，不必再算别的。
    const shape = shapeKey(a) === shapeKey(b) ? 1 : 0;
    if (shape === 0) {
        return 0;
    }

    const ca = mainColour(a);
    const cb = mainColour(b);
    // 都没有纯色可比（渐变、图片填充）就不扣分，交给别的项去分辨。
    const colour = ca === null || cb === null ? 0.5 : (ca === cb ? 1 : 0);

    const ba = tightBoundsIn(a);
    const bb = tightBoundsIn(b);
    let size = 0.5;
    let place = 0.5;
    if (ba && bb) {
        size = (nearness(ba.width, bb.width) + nearness(ba.height, bb.height)) / 2;
        const pa = centreOf(ba);
        const pb = centreOf(bb);
        // 用两者尺寸做尺度：差出自己一个身位就算完全不在一处。
        const span = Math.max(ba.width, ba.height, bb.width, bb.height, 1);
        place = clamp01(1 - (Math.hypot(pa.x - pb.x, pa.y - pb.y) / (span * 2)));
    }

    return (shape * 0.45) + (colour * 0.25) + (size * 0.2) + (place * 0.1);
};

/**
 * 除了「在哪儿」之外都像不像：形状、颜色、大小。
 *
 * 兜底那一轮用。位置在两帧之间本来就该变（那是动画在做的事），但一个东西不会一边挪
 * 位置一边换颜色又改尺寸 —— 那种就是两个不同的东西，该一个退场一个入场。
 */
const alikeIgnoringPlace = (a: SceneNode, b: SceneNode): boolean => {
    if (a.kind !== b.kind || shapeKey(a) !== shapeKey(b)) {
        return false;
    }
    const ca = mainColour(a);
    const cb = mainColour(b);
    if (ca !== null && cb !== null && ca !== cb) {
        return false;
    }
    const ba = tightBoundsIn(a);
    const bb = tightBoundsIn(b);
    if (!ba || !bb) {
        return true;
    }
    // 长宽各自差得不超过一半，才算还是同一个东西被拉伸了。
    return nearness(ba.width, bb.width) >= 0.5 && nearness(ba.height, bb.height) >= 0.5;
};

/** 两个节点中心差多远，配对打平时用它决胜。 */
const apart = (a: SceneNode, b: SceneNode): number => {
    const ba = tightBoundsIn(a);
    const bb = tightBoundsIn(b);
    if (!ba || !bb) {
        return Infinity;
    }
    const pa = centreOf(ba);
    const pb = centreOf(bb);
    return Math.hypot(pa.x - pb.x, pa.y - pb.y);
};

/* ---- 配对 --------------------------------------------------------------- */

/**
 * 把两串节点配起来：先认身份，再认长相，剩下的按下标。
 *
 // 外观轮不是「挨个找最像的就定下来」—— 那样先轮到的会把后面的人要的名额占掉（贪心的
 * 老毛病：a1 勉强够到 b1，而真正该配 b1 的 a2 排在后面，只好去配一个更差的）。这里改成
 * 把所有够格的候选先算完、按分数从高到低排，再依次落实；分数一样时取中心距离近的那个。
 * 一个角色身上常有两只一模一样的手，分数会打平，这时候只有位置能分辨谁是谁。
 *
 * 复杂度是候选对的数量，也就是 |a|×|b|。一张造型的图层撑死几百个，几万次比较对一次
 * 补间来说无所谓；真到了那个量级，慢的也不会是这里。
 */
export const matchNodes = (
    a: SceneNode[], b: SceneNode[], mode: MatchMode = 'motion',
    opts: MatchOptions = DEFAULT_MATCH
): Matched => {
    const pairs: Pair[] = [];
    const usedA = new Set<number>();
    const usedB = new Set<number>();

    // 第一轮：身份。id 能穿过 SVG 往返，对上就是确定的，没有猜的余地。
    const byId = new Map<string, number>();
    b.forEach((node, j) => {
        if (node.id && !byId.has(node.id)) {
            byId.set(node.id, j);
        }
    });
    a.forEach((node, i) => {
        const j = node.id === undefined ? undefined : byId.get(node.id);
        if (j !== undefined && !usedB.has(j)) {
            pairs.push({from: node, to: b[j]});
            usedA.add(i);
            usedB.add(j);
        }
    });

    /*
     * 第二轮：完整内容。旧造型没有稳定 id，复制帧后通常仍能靠局部几何和样式确定身份。
     * transform 故意不参与：同一个图层从 A 移到 B，路径和样式不变，淡入模式也应该把它
     * 当成同一元素正常移动，而不是生成一份原地淡出和一份原地淡入的重影。
     *
     * 真正新增/删除但外观不同的节点不会通过这一轮；identity 模式又不会继续走模糊外观
     * 配对，因此仍然只改变各自透明度，不会从别的图层位置飞入。
     */
    const keyOf = contentKey;
    const byContent = new Map<string, number[]>();
    b.forEach((node, j) => {
        if (usedB.has(j)) {
            return;
        }
        const key = keyOf(node);
        const list = byContent.get(key) ?? [];
        list.push(j);
        byContent.set(key, list);
    });
    a.forEach((node, i) => {
        if (usedA.has(i)) {
            return;
        }
        const choices = byContent.get(keyOf(node));
        if (!choices) {
            return;
        }
        const available = choices.filter(j => !usedB.has(j));
        if (available.length === 0) {
            return;
        }
        // 两只完全一样的手之类会有多个候选；取当前位置最近的，避免左右互换。
        const j = available.reduce((best, candidate) =>
            (apart(node, b[candidate]) < apart(node, b[best]) ? candidate : best));
        pairs.push({from: node, to: b[j]});
        usedA.add(i);
        usedB.add(j);
    });

    /*
     * 淡入淡出模式到这里就停。
     *
     * 前两轮认出的都是确定身份（稳定 id，或局部几何和样式逐项一致）。剩下的节点即使外观
     * 相似，也可能正是「删掉旧零件、添加新零件」；把它们配起来就会从旧坐标飞到新坐标，
     * 违背淡入淡出只改变透明度的语义。
     */
    if (mode === 'identity') {
        return {
            pairs,
            gone: a.filter((_, i) => !usedA.has(i)),
            born: b.filter((_, j) => !usedB.has(j))
        };
    }

    // 第三轮：长相。移动补间允许外观推断，够像的都记下来，排完序再落实。
    const cand: {i: number; j: number; score: number; dist: number}[] = [];
    a.forEach((from, i) => {
        if (usedA.has(i)) {
            return;
        }
        b.forEach((to, j) => {
            if (usedB.has(j)) {
                return;
            }
            const score = similarity(from, to);
            if (score >= opts.threshold) {
                cand.push({i, j, score, dist: apart(from, to)});
            }
        });
    });
    cand.sort((x, y) => (y.score - x.score) || (x.dist - y.dist));
    for (const c of cand) {
        if (usedA.has(c.i) || usedB.has(c.j)) {
            continue;
        }
        pairs.push({from: a[c.i], to: b[c.j]});
        usedA.add(c.i);
        usedB.add(c.j);
    }

    /*
     * 第四轮：下标兜底。两边都还剩的，按各自剩下的顺序对上。
     *
     * 但**仍然要过一道相似度**，只是门槛低一些。到这一步的都是既没身份、长相也不够像的，
     * 无条件按顺序配就等于把原来那个 bug 请回来 —— 一个要删掉的小挂件会去和一个新加的
     * 大方块插值，中间帧里就是个从这儿飘到那儿、顺便变色的东西。宁可让它老老实实地
     * 一个退场一个入场。
     *
     * 门槛比第二轮低，低在**只放宽位置**：颜色和大小仍然要对得上。
     *
     * 不能简单地把总分砍一半 —— 形状指纹只认「几个锚点、闭不闭合」，于是所有矩形都长得
     * 一样，一个 9×4 的绿挂件和一个 20×20 的蓝方块光凭形状就能拿到 0.45，再加上别的零头
     * 就越过半阈值了。真正区分它们的是颜色和尺寸，所以兜底这关盯的是这两样。
     */
    const restA = a.map((_, i) => i).filter(i => !usedA.has(i));
    const restB = b.map((_, j) => j).filter(j => !usedB.has(j));
    const both = opts.indexFallback ? Math.min(restA.length, restB.length) : 0;
    for (let k = 0; k < both; k++) {
        const from = a[restA[k]];
        const to = b[restB[k]];
        if (!alikeIgnoringPlace(from, to)) {
            continue;
        }
        pairs.push({from, to});
        usedA.add(restA[k]);
        usedB.add(restB[k]);
    }

    /*
     * 输出顺序按后一帧来。
     *
     * 补出来的中间帧是在往后一帧走，层叠关系也该是后一帧那套，否则最后一张补间帧和真正
     * 的尾帧之间会有一次层序突变。只在前一帧有的（要退场的）插在它原来的邻居后面，让它
     * 消失的过程里不会突然跳到最上面去。
     */
    const order = new Map<SceneNode, number>();
    b.forEach((node, j) => order.set(node, j));
    pairs.sort((x, y) => (order.get(x.to) ?? 0) - (order.get(y.to) ?? 0));

    return {
        pairs,
        gone: a.filter((_, i) => !usedA.has(i)),
        born: b.filter((_, j) => !usedB.has(j))
    };
};
