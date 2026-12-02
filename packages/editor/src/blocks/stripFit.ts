/**
 * 分类条装不下时自己收紧，所有分类都在眼前，不用滚。
 *
 * 分类条原来只有一种排法：竖条每项 58px（图标 + 一行字），网格那条最多三行、多了
 * 就在条里滚。装上五六个扩展，竖条最上面几个被滚出去、最下面一个压在设置按钮
 * 底下；网格那条选中一个靠后的分类，最上面一行就被滚没了 —— 「最上面那排分类
 * 看不到」。
 *
 * 现在按地方大小挑一档，从宽松往紧凑试，第一档放得下就用它：
 *
 *   竖条（靠左 / 靠右）  ''      原样
 *                        tight   上下留白减半，字小一号
 *                        icons   只留图标（悬停出名字）
 *                        icons2  图标排两列
 *   网格（顶上一条）     ''      图标 + 名字的胶囊，三行以内或不到积木栏六分之一高
 *                        icons   只留图标的小方块
 *
 * 档位写在 `.toolbox-area` 的 `data-strip` 上，样子全在 panels.css。条宽始终是
 * 68px，所以折叠（裁到 69px）不受影响。最紧那档还放不下（几十个分类的矮面板）才
 * 退回滚动。
 *
 * 积木栏设置里有两个开关管这件事（都存在 settings.ts）：
 *
 *   toolboxStripFit   自动收紧，默认开。关掉时永远是 ''（原样）：竖条放不下就在条里滚，
 *                     和原版 Scratch 一样；网格那条照旧最多占 GRID_CAP，剩下的在条里滚。
 *   stripTwoColumns   竖条最紧一档可不可以排成两列（icons2），默认关：有人不喜欢分类条
 *                     自己变成两列。关着时最紧只到「只留图标」的一列，再放不下就滚动。
 *
 * 什么时候量：积木栏重建之后（分类变了，而且分类条的 DOM 是整个重建的）、面板尺寸
 * 变了、换摆法。每次都从最宽松那档试起，结果只取决于当下的尺寸，拖分隔条来回拉
 * 不会卡在紧的那档。
 */

const LIST_STEPS = ['', 'tight', 'icons', 'icons2'];
const GRID_STEPS = ['', 'icons'];
/** 不允许自动分两列时，竖条最紧只到只留图标的一列。 */
const LIST_STEPS_ONE_COLUMN = LIST_STEPS.filter(step => step !== 'icons2');

/** 网格那条带名字时最多占积木栏多高（比例）；至少给三行。再多就换成只有图标的。 */
const GRID_SHARE = 0.16;
const GRID_MIN = 90;

/** 最紧的一档还放不下时，网格那条最多占多高（比例），剩下的滚。 */
const GRID_CAP = 0.45;

const fits = (menu: HTMLElement, grid: boolean, room: number): boolean => {
    if (grid) {
        return menu.scrollHeight <= Math.max(GRID_MIN, room * GRID_SHARE) + 0.5;
    }
    return menu.scrollHeight <= menu.clientHeight + 0.5;
};

/**
 * 挑一档、落到 `data-strip` 上。
 * @param area `.toolbox-area`。
 * @param grid 是不是网格摆法。
 * @param twoColumns 竖条放不下时可不可以自动排成两列；默认不可以。
 * @param auto 放不下时要不要自动换档；关掉时只用原样那一档。
 * @returns 分类条的高度变没变（网格时要让 flyout 重新量一次）。
 */
export const fitCategoryStrip = (
    area: HTMLElement | null, grid: boolean, twoColumns = false, auto = true
): boolean => {
    const menu = area?.querySelector<HTMLElement>('.scratchCategoryMenu');
    const host = area?.querySelector<HTMLElement>('.toolbox-host');
    if (!area || !menu || !host) {
        return false;
    }
    const room = host.clientHeight;
    // 没排版（面板收在页签后面、display: none）时什么都量不出来，维持原样。
    if (room === 0 || menu.clientHeight === 0) {
        return false;
    }
    const before = menu.offsetHeight;
    const was = area.dataset.strip ?? '';
    const steps = !auto ? [''] : (grid ? GRID_STEPS : (twoColumns ? LIST_STEPS : LIST_STEPS_ONE_COLUMN));
    menu.style.maxHeight = '';
    let chosen = steps[steps.length - 1];
    for (const step of steps) {
        area.dataset.strip = step;
        if (fits(menu, grid, room)) {
            chosen = step;
            break;
        }
    }
    area.dataset.strip = chosen;
    if (grid && !fits(menu, grid, room)) {
        menu.style.maxHeight = `${Math.round(room * GRID_CAP)}px`;
    }
    // 不带字的档位靠悬停提示认分类。
    const bare = chosen === 'icons' || chosen === 'icons2';
    for (const item of menu.querySelectorAll<HTMLElement>('.scratchCategoryMenuItem')) {
        const name = item.querySelector('.scratchCategoryMenuItemLabel')?.textContent ?? '';
        if (bare && name) {
            item.title = name;
        } else {
            item.removeAttribute('title');
        }
    }
    return chosen !== was || menu.offsetHeight !== before;
};
