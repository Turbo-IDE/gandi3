/**
 * 借着舞台画别的东西（地图页）时，渲染器的投影由借的一方说了算。
 *
 * 作品里的镜头扩展（GandiKamera 这类）每走一步都直接写 `renderer._projection`。借舞台的一方
 * 以前每帧看一眼、被换掉就写回自己的：VM 一秒 60 步，显示器一秒刷 240 次，于是四帧里有一帧
 * 画的是作品的镜头、三帧是编辑器的镜头，画面一秒闪 240 次（录屏里更明显）。
 *
 * 这里把 `_projection` 换成一对取值器：读到的永远是借的一方给的矩阵，别人写进来的先收着，
 * 归还时放回去 —— 作品的镜头一个字节都不丢，离开以后照样生效。
 */

type Matrix = Float32Array | number[];

interface Held {
    /** 谁借的：只有它能归还（另一处后来借走舞台时，先借的那一方收摊不能把别人的拆掉）。 */
    owner: object;
    /** 借的一方要的投影。 */
    matrix: Matrix;
    /** 借用期间别人（舞台尺寸变化、镜头扩展）写进来的最后一份，归还时放回去。 */
    outside: Matrix;
}

const HELD = Symbol('gandi3.heldProjection');

type Holder = {_projection: Matrix; dirty: boolean; [HELD]?: Held};

/**
 * 让渲染器从现在起用这张投影画，直到 `releaseProjection`。重复调用只换矩阵；换了借的人就转给他。
 * @param renderer 渲染器。
 * @param owner 借的一方（同一个对象才能归还）。
 * @param matrix 投影矩阵。
 */
export const holdProjection = (renderer: object, owner: object, matrix: Matrix): void => {
    const r = renderer as Holder;
    let held = r[HELD];
    if (!held) {
        const state: Held = {owner, matrix, outside: r._projection};
        held = state;
        Object.defineProperty(r, '_projection', {
            configurable: true,
            enumerable: true,
            get: () => state.matrix,
            set: (value: Matrix) => {
                state.outside = value;
            }
        });
        r[HELD] = state;
    }
    held.owner = owner;
    held.matrix = matrix;
    r.dirty = true;
};

/** 渲染器现在是不是在用借的一方给的投影。 */
export const isProjectionHeld = (renderer: object): boolean => Boolean((renderer as Holder)[HELD]);

/**
 * 归还：拆掉取值器，把借用期间别人写进来的那份投影放回去。不是自己借的就什么都不做。
 * @param renderer 渲染器。
 * @param owner 借的时候给的那个对象。
 */
export const releaseProjection = (renderer: object, owner: object): void => {
    const r = renderer as Holder;
    const held = r[HELD];
    if (!held || held.owner !== owner) {
        return;
    }
    delete r[HELD];
    delete (r as Partial<Holder>)._projection;
    r._projection = held.outside;
    r.dirty = true;
};
