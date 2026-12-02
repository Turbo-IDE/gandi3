/**
 * 积木栏里的长积木：横着滚过去看，不往面板外面铺。
 *
 * 积木栏是一条窄条，而扩展里一大把长积木（「配置.生成单位碰撞 类型 … 额外 …」
 * 这种）比它宽一倍，右半截被切掉。以前的做法是鼠标放上去就**把积木列表临时加宽**
 * 到装得下最宽的那块，伸出去的一截浮在旁边的工作区上（blocks/paletteWiden，已删）。
 * 那条路是把 `<svg>`、注入容器、裁剪矩形三层的裁剪一起放开，代价是积木栏的内容
 * 整个跑到面板外面去画，用户连着报了三类症状：
 *
 *   - 折叠态悬停揭开时，加宽出去的那一截要铺底（不然积木悬空），于是面板右边多出
 *     一大片毛玻璃 —— 只有几行长积木，底却是整条面板那么高。「背景不应该这么长」。
 *   - 按住鼠标在积木栏里拖 / 滚的时候，超宽积木的右半截留在面板外面，叠在工作区上。
 *   - 加宽改了 flyout 的视口，积木栏偶尔整片空白，只剩左边的分类条。
 *
 * 所以现在反过来：**积木栏的内容一律被面板裁住**（panels.css 把 gandi-blocks 自带
 * 的 `:hover { overflow: visible }` 压回去），长积木靠横向滚动看 —— 触控板左右滑，
 * 或者 Shift + 滚轮。
 *
 * flyout 自己只认竖着滚（`VerticalFlyout.prototype.wheel_` 只看 deltaY），横向这一
 * 半这里补上：改 `workspace_.scrollX`，再照 `setMetrics_` 的算法重新 translate 一次。
 * 用 scrollX 而不是自己给画布加 transform，是因为 flyout 每次竖着滚都会在
 * `setMetrics_` 里按 `scrollX + absoluteLeft` 重算 translate —— 存在 scrollX 里，
 * 横向的位置竖着滚一下不会被抹掉。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 滚到头之后再留一点余量，免得最右边那块积木正好贴着边。 */
const END_SLACK = 8;

export const installPaletteScrollX = (paletteWorkspace: Any, host: HTMLElement): void => {
    const flyout = paletteWorkspace?.getFlyout?.();
    const svg = flyout?.svgGroup_ as SVGElement | undefined;
    if (!flyout || !svg || flyout.__scrollXInstalled) {
        return;
    }
    flyout.__scrollXInstalled = true;

    /** 现在横着滚了多远（像素，>= 0）。 */
    let offset = 0;

    /**
     * 视口里最靠右的那块积木的右边在哪（相对积木列表左边，像素）；视口里没积木就是 null。
     *
     * 只看**现在看得见**的那些，不看整条积木栏最宽的那块：所有分类的积木摞在同一块
     * 画布上，拿整条的宽度当上限的话，在一块长积木那里横着滚到头、再跳到「动作」，
     * 那一片就是空的 —— 积木都在左边看不见的地方。用户报的「积木栏整片空白，只剩
     * 分类条」就是这个样子。按视口算，竖着滚到窄的一段，横向自己就被夹回去了。
     */
    const viewportRight = (): number | null => {
        const ws = flyout.workspace_;
        if (!ws) {
            return null;
        }
        const scale: number = ws.scale || 1;
        const scrollY: number = ws.scrollY || 0;
        const viewHeight: number = flyout.height_ || (svg as unknown as HTMLElement).getBoundingClientRect().height;
        let right: number | null = null;
        for (const block of ws.getTopBlocks(false) as Any[]) {
            const xy = block.getRelativeToSurfaceXY();
            const hw = block.getHeightWidth ? block.getHeightWidth() : {width: block.width, height: block.height};
            const top = xy.y * scale + scrollY;
            if (top + (hw.height * scale) <= 0 || top >= viewHeight) {
                continue;
            }
            const edge = (xy.x + hw.width) * scale;
            if (right === null || edge > right) {
                right = edge;
            }
        }
        return right;
    };

    /** 最多能滚多远：视口里装不下的那一截，再加一点余量。装得下就是 0。 */
    const limit = (): number => {
        const metrics = flyout.getMetrics_?.();
        const right = viewportRight();
        if (!metrics || right === null) {
            return 0;
        }
        return Math.max(0, right + flyout.MARGIN + END_SLACK - metrics.viewWidth);
    };

    /** 把 offset 落到画布上。照 VerticalFlyout.setMetrics_ 的算法来。 */
    const apply = (): void => {
        const metrics = flyout.getMetrics_?.();
        if (!metrics) {
            return;
        }
        const ws = flyout.workspace_;
        ws.scrollX = -offset;
        ws.translate(ws.scrollX + metrics.absoluteLeft, ws.scrollY + metrics.absoluteTop);
    };

    /** 滚过头了就拉回来（竖着滚到窄的一段、换分类、面板变窄都会用到）。 */
    const clamp = (): void => {
        /*
         * 没横着滚过就没什么可夹的（上限不会小于 0）。竖着滚的每一步都走到这里，
         * 而 limit() 要把积木栏里每块积木的位置都问一遍 —— 装了几个大扩展就是上千块，
         * 每一步好几毫秒，绝大多数时候白算。
         */
        if (offset <= 0) {
            return;
        }
        const max = limit();
        if (offset > max) {
            offset = max;
            apply();
        }
    };

    const scrollBy = (dx: number): boolean => {
        const next = Math.min(Math.max(0, offset + dx), limit());
        if (next === offset) {
            return false;
        }
        offset = next;
        apply();
        return true;
    };

    /*
     * 捕获阶段：flyout 自己的 wheel 处理器挂在同一个元素上，里面无条件
     * `preventDefault` + `stopPropagation`。横向这一下先接住，接住了就不再当成竖着滚
     * （Shift + 滚轮在 Chrome 里进的是 deltaX，但触控板两个方向会同时有值）。
     */
    svg.addEventListener('wheel', (e: WheelEvent) => {
        if (e.shiftKey) {
            /*
             * 按着 Shift 就只横着滚，滚到头也不放给 flyout。
             *
             * 不拦的话滚到最右边之后，剩下的几下就变成竖着滚了 —— 手还按着 Shift，
             * 分类却自己往下翻过去了。
             */
            scrollBy(e.deltaX || e.deltaY);
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        // 触控板斜着划：竖的那一半更多就还是竖着滚，交给 flyout 自己处理。
        if (!e.deltaX || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) {
            return;
        }
        if (scrollBy(e.deltaX)) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, {capture: true});

    /*
     * 竖着滚一下就重新夹一次。
     *
     * 竖向滚动（滚轮、滚动条、点分类跳过去）最后都落到滚动条上，滚动条调的是
     * **工作区的** `setMetrics` —— flyout 在构造时就 `bind` 了一份塞进 workspace 的
     * options（`workspaceOptions.setMetrics = this.setMetrics_.bind(this)`），所以改
     * `flyout.setMetrics_` 是没用的，得换掉工作区上的那一份。
     *
     * 它自己就是按 `scrollX` 重算 translate 的 —— 横向的位置不会被它抹掉，这里只管
     * 「现在这一段还允不允许滚这么远」。夹回去时才动画布，一般情况下什么都不做。
     */
    const ws = flyout.workspace_;
    const setMetrics = ws.setMetrics.bind(ws);
    ws.setMetrics = (xyRatio: Any): void => {
        setMetrics(xyRatio);
        clamp();
    };

    /*
     * 换一个分类、折叠一个分组：横向回到最左边。
     *
     * 点分类不重铺积木（所有分类摞在同一块画布上，点一下只是跳过去），跳过去之后
     * 上面那条只会把横向夹到「这一段最宽的那块」，也就是仍然偏在右边 —— 新选的分类
     * 一上来每块积木的左边都被切掉一点。所以分类跳转单独归零：跳法有按名字和按 id
     * 两种，它们都落到 toolbox 的 scrollFlyoutToPosition。
     */
    const toolbox = paletteWorkspace.getToolbox?.();
    if (toolbox?.scrollFlyoutToPosition) {
        const scrollTo = toolbox.scrollFlyoutToPosition.bind(toolbox);
        toolbox.scrollFlyoutToPosition = (pos: number): void => {
            offset = 0;
            scrollTo(pos);
            apply();
        };
    }

    /* 积木真的重铺了（扩展加载完、变量改了名）也归零。 */
    const show = flyout.show.bind(flyout);
    flyout.show = (xmlList: Any): void => {
        offset = 0;
        show(xmlList);
        apply();
    };

    /* 面板宽度变了（拖分隔条、折叠、收起）走的是 position()，跟着夹一次。 */
    const position = flyout.position.bind(flyout);
    flyout.position = (): void => {
        position();
        clamp();
    };

    // 指针离开积木栏（折叠态揭开的浮层收回去，可视宽度变了）也夹一次。
    host.addEventListener('pointerleave', clamp);
};
