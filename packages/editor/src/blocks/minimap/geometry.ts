/**
 * 小地图的几何：工作区坐标 ↔ 地图像素。
 *
 * 单独一层，因为这里每一条都得在没有 DOM 的情况下成立 —— 画布只负责把算好的
 * 矩形涂出来，什么都不决定。工作区坐标一律是**未缩放**的那一套（Blockly 的
 * metrics 是乘过 scale 的像素，进来之前先除掉），这样地图不必跟着编辑器的缩放
 * 一起变形。
 */

export interface Rect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface Box extends Rect {
    right: number;
    bottom: number;
}

export const boxOf = (rect: Rect): Box => ({
    left: rect.left,
    top: rect.top,
    width: Math.max(0, rect.width),
    height: Math.max(0, rect.height),
    right: rect.left + Math.max(0, rect.width),
    bottom: rect.top + Math.max(0, rect.height)
});

export const unionOf = (a: Box | null, b: Box | null): Box | null => {
    if (!a) {
        return b;
    }
    if (!b) {
        return a;
    }
    const left = Math.min(a.left, b.left);
    const top = Math.min(a.top, b.top);
    return boxOf({
        left,
        top,
        width: Math.max(a.right, b.right) - left,
        height: Math.max(a.bottom, b.bottom) - top
    });
};

export const padBox = (box: Box, pad: number): Box => boxOf({
    left: box.left - pad,
    top: box.top - pad,
    width: box.width + (pad * 2),
    height: box.height + (pad * 2)
});

/**
 * 地图画的是哪一块工作区。
 *
 * 脚本那一片，加一圈留白，再并上当前视野 —— 视野必须在里面，否则那个白框会跑到
 * 地图外面去，就没法用它判断自己在哪了。留白按内容的尺度走：小作品给固定的一点
 * 余量，大作品按比例，免得几千块积木旁边留出一片没人去过的空白。
 *
 * 反过来，在脚本之间平移时视野本来就在里面，这个矩形一动不动 —— 地图上的积木
 * 因此是钉住的，只有白框在走。只有当视野真的越过内容之外，地图才需要缩放。
 */
export const worldOf = (content: Box | null, view: Box): Box => {
    const reach = reachOf(content);
    return reach ? unionOf(reach, view) as Box : view;
};

/**
 * 脚本那一片加一圈留白 —— 点地图能到的范围。
 *
 * 也是取景的下限。留白按内容的尺度走：小作品给固定的一点余量，大作品按比例，免得
 * 几千块积木旁边留出一片没人去过的空白。
 */
export const reachOf = (content: Box | null): Box | null => {
    if (!content || content.width <= 0 || content.height <= 0) {
        return null;
    }
    return padBox(content, Math.max(24, Math.min(160, Math.max(content.width, content.height) * 0.06)));
};

/**
 * 点地图要去的那个视野中心，夹在 bounds 里。
 *
 * 不夹的话会打架：视野一旦被带到脚本之外，取景就得扩大去容纳它，地图跟着缩小，
 * 手指底下的那一点就不再是原来那一点了 —— 拖着地图走，工作区会像在逃。夹住之后
 * 取景在导航期间是钉死的，指哪去哪。
 *
 * 某一边比视野还窄（脚本一共就那么点，屏幕比它宽），那一边没得选，居中。
 */
export const centreWithin = (bounds: Box, view: Box, point: {x: number; y: number}): {x: number; y: number} => ({
    x: bounds.width <= view.width ?
        bounds.left + (bounds.width / 2) :
        clamp(point.x, bounds.left + (view.width / 2), bounds.right - (view.width / 2)),
    y: bounds.height <= view.height ?
        bounds.top + (bounds.height / 2) :
        clamp(point.y, bounds.top + (view.height / 2), bounds.bottom - (view.height / 2))
});

/** 一次投影：世界坐标乘 scale 再加偏移，就是地图上的像素。 */
export interface Fit {
    scale: number;
    x: number;
    y: number;
}

/** 把 world 等比放进 width × height 的地图里，居中，四周留 inset 像素。 */
export const fitInto = (world: Box, width: number, height: number, inset: number): Fit => {
    const innerW = Math.max(1, width - (inset * 2));
    const innerH = Math.max(1, height - (inset * 2));
    const scale = Math.max(1e-6, Math.min(innerW / Math.max(1, world.width), innerH / Math.max(1, world.height)));
    return {
        scale,
        x: (width - (world.width * scale)) / 2,
        y: (height - (world.height * scale)) / 2
    };
};

/** 地图上的一点落在工作区的哪里。 */
export const worldAt = (world: Box, fit: Fit, x: number, y: number): {x: number; y: number} => ({
    x: world.left + ((x - fit.x) / fit.scale),
    y: world.top + ((y - fit.y) / fit.scale)
});

/**
 * 指数趋近：每帧把 from 往 to 挪一截，剩下的距离按时间常数衰减。
 *
 * 用它而不是定时长的补间，是因为目标随时会变（手指还在地图上划、积木还在改）。
 * 定时长的补间目标一变就得重新起一段，看着会顿；指数趋近没有起点终点，改目标
 * 只是改了它要去的地方。跟帧率也无关：dt 大一点就多走一截。
 */
export const approach = (from: number, to: number, dt: number, response: number): number => {
    if (response <= 0 || dt <= 0) {
        return to;
    }
    return from + ((to - from) * (1 - Math.exp(-dt / response)));
};

export const approachBox = (from: Box, to: Box, dt: number, response: number): Box => boxOf({
    left: approach(from.left, to.left, dt, response),
    top: approach(from.top, to.top, dt, response),
    width: approach(from.width, to.width, dt, response),
    height: approach(from.height, to.height, dt, response)
});

/** 两个矩形已经近到一个地图像素以内 —— 再动也看不出来，可以停了。 */
export const boxSettled = (a: Box, b: Box, epsilon: number): boolean =>
    Math.abs(a.left - b.left) < epsilon && Math.abs(a.top - b.top) < epsilon &&
    Math.abs(a.width - b.width) < epsilon && Math.abs(a.height - b.height) < epsilon;

export const clamp = (value: number, low: number, high: number): number =>
    Math.max(low, Math.min(high, value));
