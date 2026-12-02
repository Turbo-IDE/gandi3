/**
 * 钢笔的光标：一支笔尖，右下角带一个小记号，说的是「这一下按下去会怎样」。
 *
 * 跟 Figma / Illustrator 同一套说法：什么都不带是落一个新点，圆圈是闭合 / 接到这个点，
 * 斜杠是从这里接着画，加号是在线上加点，尖角号是改刚放下那个点的手柄。按住 Ctrl 时换成
 * 空心箭头（调点），停在线上多一道弧（弯这一段）。
 *
 * 画成 SVG 塞进 data URL：系统光标里没有这些。每一笔下面垫一道白边，深色、浅色画布上都
 * 看得清。热点在笔尖上。
 */

export type PenMark = 'none' | 'close' | 'connect' | 'continue' | 'add' | 'tip';
export type EditMark = 'none' | 'anchor' | 'bend';

const INK = '#1b1b1f';
const HALO = '#ffffff';

/** 笔尖：竖着画好，转 -45° 让尖朝左上，尖在 (3, 3)。 */
const NIB = `<g transform="translate(3.5 3.5) rotate(-45)">
<path d="M0 0 L5.2 9.5 L4.4 14 L-4.4 14 L-5.2 9.5 Z" fill="${INK}" stroke="${HALO}" stroke-width="1.3" stroke-linejoin="round"/>
<rect x="-4.9" y="14.6" width="9.8" height="3.6" rx="1" fill="${INK}" stroke="${HALO}" stroke-width="1.3"/>
<path d="M0 1.2 L0 7" stroke="${HALO}" stroke-width="1.1" stroke-linecap="round"/>
<circle cx="0" cy="8.4" r="1.35" fill="${HALO}"/>
</g>`;

/** 右下角的记号：先一道粗白线垫底，再画黑的。 */
const stroked = (d: string, extra = ''): string =>
    `<path d="${d}" fill="none" stroke="${HALO}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" ${extra}/>` +
    `<path d="${d}" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;

const MARKS: Record<PenMark, string> = {
    none: '',
    // 闭合：一个空心圈。
    close: `<circle cx="24" cy="23" r="3.4" fill="none" stroke="${HALO}" stroke-width="4"/>` +
        `<circle cx="24" cy="23" r="3.4" fill="none" stroke="${INK}" stroke-width="1.6"/>`,
    // 接到别的线上：一小段线接一个圈。
    connect: stroked('M17.5 23 L20.2 23') +
        `<circle cx="24" cy="23" r="3.4" fill="none" stroke="${HALO}" stroke-width="4"/>` +
        `<circle cx="24" cy="23" r="3.4" fill="${INK}" stroke="${INK}" stroke-width="1.6"/>`,
    // 接着画：一道斜杠。
    continue: stroked('M21 27 L27 19'),
    // 加点。
    add: stroked('M24 19 L24 27 M20 23 L28 23'),
    // 改刚放下那个点：尖角号。
    tip: stroked('M20 26 L24 20 L28 26')
};

/** 空心箭头，尖在 (4, 3)。 */
const ARROW = `<path d="M4 3 L4 20 L8.3 16 L11.2 22.6 L14 21.4 L11.2 14.9 L17 14.6 Z" fill="${HALO}" stroke="${INK}" stroke-width="1.3" stroke-linejoin="round"/>`;

const EDIT_MARKS: Record<EditMark, string> = {
    none: '',
    anchor: `<rect x="20" y="20" width="6" height="6" fill="${HALO}" stroke="${INK}" stroke-width="1.4"/>`,
    bend: stroked('M18.5 26 Q23 17 28 25')
};

const url = (body: string, x: number, y: number, fallback: string): string =>
    `url("data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`
    )}") ${x} ${y}, ${fallback}`;

const cache = new Map<string, string>();

export const penCursor = (mark: PenMark): string => {
    const key = `p:${mark}`;
    let hit = cache.get(key);
    if (!hit) {
        hit = url(NIB + MARKS[mark], 3, 3, 'crosshair');
        cache.set(key, hit);
    }
    return hit;
};

export const editCursor = (mark: EditMark): string => {
    const key = `e:${mark}`;
    let hit = cache.get(key);
    if (!hit) {
        hit = url(ARROW + EDIT_MARKS[mark], 4, 3, 'default');
        cache.set(key, hit);
    }
    return hit;
};
