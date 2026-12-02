/**
 * 积木栏拉到底，最后一块积木缺一截：flyout 以为自己比实际显示出来的高。
 *
 * flyout 的高度是 `画布 viewHeight - MARGIN_TOP - MARGIN_BOTTOM`
 * （gandi-blocks 的 `flyout_vertical.position`），它按这个高度算能滚多远；而它实际
 * 住在 `.toolboxBody` 里，显示出来的只有 body 留给它的那一块。两个数不相等，多出来
 * 的那一截内容就永远滚不到、点不着、拖不出来 ——「管理场景…」那颗按钮够不着也是这个。
 *
 * gandi-blocks 在 `Blockly.Toolbox.prototype.position` 里算 `MARGIN_TOP`，两种版式
 * 都算错过：
 *
 *   list（左 / 右）：一律写 0。可 `.toolboxBody` 是 `calc(100% - 29px)` —— 顶上那条
 *       29px 的折叠条（«« 那一行）是真占位置的，于是 flyout 比容器高出一整条头部。
 *       实测（1500×950）：body 高 832.7，flyout 高 863。
 *   grid：写的是「分类条高度 - 29」，按「body 是 `calc(100% - 29px)`、头部藏掉了要把
 *       29 补回来」算。可网格版式的样式早已让 body 占满 100%，这 29 就成了多补的：
 *       分类条两行时 flyout 高 537、显示出来的只有 508，滚到底最后一块被遮住 23px
 *       （积木栏按 0.675 缩放）。加了扩展、分类多了之后最容易撞上：最后一类比可视区
 *       高时，底下只留一个 MARGIN 的余量，这 29 就直接吃进积木里。
 *
 * **为什么不去上游改**：gandi-blocks 的 `core/` 要重新编译才能生效，编辑器这边
 * 补一层改动面最小。这里包一层 `toolbox.position`：原方法跑完
 * 之后按实际量到的尺寸把 `MARGIN_TOP` 补对，再让 flyout 重新量一次自己。量出来的数
 * 本来就对时什么也不改，所以上游哪天修好了，这一层自然失效，不会补过头。
 *
 * 读实际尺寸而不是写死 29：头部在 grid 版式里是隐藏的，分类条换几行看面板宽度和这个
 * 作品有哪些分类，以后有人给谁加个内边距，这里也不用跟着改。
 *
 * 高度对上之后还有一件：左下角那颗「积木栏设置」按钮浮在积木上面（靠右版式；
 * 靠左时它压在分类条上，网格时在搜索栏右端）。最后一类比可视区高时，flyout 底下只留一个 MARGIN，滚到底
 * 最后一块积木的开头正好压在按钮底下。所以按钮压着积木区时，内容高度多算上按钮占的
 * 那一截，最后一块能滚到按钮上面去。最后一类很短时 flyout 本来就在底下补了一大截空白，
 * 这一截被那段空白吸收，滚动范围不变。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 按钮从积木区底边往上占了多高（像素）；没压着积木区就是 0。
 *
 * 在 position 里量：那里本来就在读布局，而 flyout 每滚一下都要问一次内容多高，
 * 不能在那儿读。
 */
const settingsClearance = (paletteWorkspace: Any, body: Element | null): number => {
    const div = paletteWorkspace.getInjectionDiv?.();
    const button = div?.closest?.('.toolbox-host')?.parentElement
        ?.querySelector?.(':scope > .toolbox-settings-button');
    const flyout = div?.querySelector?.('.blocklyFlyout');
    if (!button || !flyout || !body) {
        return 0;
    }
    const b = button.getBoundingClientRect();
    const f = flyout.getBoundingClientRect();
    // 网格摆法里按钮挪到了搜索栏右端，在积木区上面，不压积木。
    if (b.width === 0 || f.width === 0 || b.right <= f.left || b.left >= f.right || b.bottom <= f.top) {
        return 0;
    }
    return Math.max(0, body.getBoundingClientRect().bottom - b.top);
};

/** 让 flyout 的内容高度把按钮占的那一截算进去。 */
const reserveBottom = (flyout: Any): void => {
    if (!flyout || flyout.__bottomReserved || typeof flyout.getContentBoundingBox_ !== 'function') {
        return;
    }
    flyout.__bottomReserved = true;
    const bounds = flyout.getContentBoundingBox_.bind(flyout);
    flyout.getContentBoundingBox_ = (): Any => {
        const box = bounds();
        const clear = flyout.__bottomClearance ?? 0;
        const scale = flyout.workspace_?.scale || 1;
        if (clear > 0 && box.height > 0) {
            box.height += clear / scale;
        }
        return box;
    };
};

export const installToolboxGeometry = (paletteWorkspace: Any): void => {
    const toolbox = paletteWorkspace?.getToolbox?.();
    if (!toolbox || typeof toolbox.position !== 'function' || toolbox.__geometryPatched) {
        return;
    }
    toolbox.__geometryPatched = true;

    /**
     * flyout 在 body 里分到多高，换算成 MARGIN_TOP；量不到就是 null（信原方法的）。
     *
     * grid 版式分类条横在它上面、同在 body 里，要扣掉；list 版式分类条在旁边，整个
     * body 都是它的。量的是「画布比这块地方高多少」，不是「头部有多高」：
     * `calc(100% - 29px)` 算在一个小数高度上会留下一点零头，照头部高度补会剩一两像素
     * 还是够不着。
     */
    const marginTop = (body: Element | null, grid: boolean): number | null => {
        const metrics = paletteWorkspace.getMetrics?.();
        let height: number;
        if (body && metrics) {
            const strip = grid ? (toolbox.categoryMenu_?.table?.getBoundingClientRect().height ?? 0) : 0;
            const room = body.getBoundingClientRect().height - strip;
            height = metrics.viewHeight - (toolbox.MARGIN_BOTTOM ?? 0) - room;
        } else if (grid) {
            return null;
        } else {
            height = toolbox.toolboxHeader_?.container_?.offsetHeight ?? 0;
        }
        return Math.max(0, Math.round(height * 10) / 10);
    };

    const position = toolbox.position.bind(toolbox);
    toolbox.position = (): void => {
        position();
        const body = toolbox.toolboxBody_ ?? null;
        const flyout = toolbox.flyout_;
        let stale = false;
        if (flyout) {
            reserveBottom(flyout);
            const clear = settingsClearance(paletteWorkspace, body);
            if (Math.abs((flyout.__bottomClearance ?? 0) - clear) >= 0.5) {
                flyout.__bottomClearance = clear;
                stale = true;
            }
        }
        const height = marginTop(body, toolbox.getPaletteLayout?.() === 'grid');
        if (height !== null && Math.abs(toolbox.MARGIN_TOP - height) >= 0.05) {
            toolbox.MARGIN_TOP = height;
            stale = true;
        }
        // 只让 flyout 重新量一次，不要再叫 toolbox.position —— 那会绕回这里。
        if (stale) {
            flyout?.position?.();
        }
    };

    // 装上就先跑一次：面板注入的时候 position 已经跑过了，不补这一次要等到下一次
    // 尺寸变化（拖分隔条、换版式）才生效。
    toolbox.position();
};

/**
 * flyout 以为的高度比它实际显示出来的多多少（像素，正数表示底下有内容够不着）。
 *
 * 探针拿它当断言，也方便以后有人怀疑这条补丁还在不在时看一眼。量的是 `height_`
 * 而不是 svg 的外框：svg 被容器截住时外框和容器一样高，看不出差来。
 * @param paletteWorkspace 积木栏的工作区。
 * @returns 溢出的像素数；量不到就是 null。
 */
export const flyoutOverflow = (paletteWorkspace: Any): number | null => {
    const div = paletteWorkspace?.getInjectionDiv?.();
    const body = div?.querySelector?.('.toolboxBody');
    const flyout = div?.querySelector?.('.blocklyFlyout');
    const height = paletteWorkspace?.getFlyout?.()?.height_;
    if (!body || !flyout || typeof height !== 'number') {
        return null;
    }
    const top = flyout.getBoundingClientRect().top;
    return (top + height) - body.getBoundingClientRect().bottom;
};
