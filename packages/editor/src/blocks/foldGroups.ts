/**
 * 积木栏：每一条标题都能折叠。
 *
 * 一个扩展长到四十多块之后，积木栏就成了一条滚不到头的带子：常用的那几块和
 * 「卸载所有闲置场景」这种一年用一次的躺在同一列里，谁也找不着谁。分类是 VM
 * 给的、一个扩展一个，再切不细；能切细的地方只有分类内部。
 *
 * **折叠是用户的权利，不是扩展的许可。** 积木栏里任何一条标题（分类自己那条除外，
 * 那条是 Toolbox 生成的、不在这份 XML 里）都能点、能收；扩展写的 `|fold` /
 * `|fold-closed` **只决定初始状态**。第三方扩展 —— 四次元口袋那种，几十条平铺标题、
 * 上百块积木，一句折叠声明都没写 —— 因此不用改一行，用户就能一节一节把用不到的收起来。
 *
 * **「一节」是一个容器，不是「一条带箭头的标题」。** 一节里能装下积木栏能装的任何
 * 东西 —— 积木、更小的标题、按钮、分隔 —— 折起来时整段一起消失，**只留下那条标题**
 * （不然就没法再展开了）。
 *
 * 声明长在扩展已有的 `'---组名'` 约定上（VM 转成 `<sep/><label text=…/>`，见
 * runtime._convertSeparatorForScratchBlocks）：
 *
 *     '---高级|fold'           开一节，默认展开
 *     '---很少用|fold-closed'  开一节，默认折起
 *     '---小标题'              普通标题（老写法，不变；它自己也能折）
 *     '---'                    显式收节：后面的东西不再属于任何一节
 *
 * **范围**：一条标题管到**下一条同级或更高级的标题**、一条 `'---'`、或者分类结束
 * 为止。层级只有两层（见 scanSections）：带声明的标题是**组**（第 0 层）；普通标题
 * 落在一个声明过的组里面时是它的**小节**（第 1 层），否则自成第 0 层。最后这条是
 * 关键 —— 没有任何声明的扩展，那几十条标题各自成节、互不嵌套，正好是用户要的
 * 「一节一节自己收」。
 *
 * 老写法一点没变，而收节标记天生无害：`'---'` 在别的宿主里本来就只是一段间距。
 *
 * **用法上的规矩**（写进 CLAUDE.md 那一节了）：最常用的五到八块**不装进任何一节**，
 * 直接铺在最上面 —— 一进分类第一眼要看见积木，不是一排灰条。折叠是用来把复杂度
 * 藏起来的，不是给每一节都戴顶帽子。
 *
 * 做法是**改写 toolbox XML**，和排序偏好（toolboxPrefs）、搜索（paletteSearch）
 * 一路：折起的那节，它的内容压根不进文档，所以连影子块（shadow）都不会存在 ——
 * 比「画出来再藏起来」干净得多，也顺带省掉了几十块积木的渲染。标题本身换成一个
 * `<button>`：Blockly 的 flyout 只认 block / label / button 三种东西，其中只有
 * button 有回调，而 `web-class` 属性又正好能给它一个 CSS 抓手（见 gandi-blocks 的
 * flyout_button.js）—— 于是不用动积木库就能把它画成一条分节线。
 *
 * 后缀是编辑器自己剥掉的，VM 一行没改：`|fold` 只在这里被认出来，别的宿主拿到的
 * 仍然是一条普通标题，最多多几个字符。
 *
 * **只做两层**是刻意的：再深一层的交互（爷爷折起来时孙子的状态怎么算、竖线怎么排）
 * 值得单独想清楚，而两层已经覆盖了「组 / 小节」这个真实需求。真要做的话，
 * scanSections 里那个栈放开深度、`counts` 的 `items` 照旧数幸存条目、竖线按层级
 * 继续右移就行。
 *
 * **整套能关**（积木栏设置「标题可折叠」，settings 的 `toolboxFoldSections`，默认开）。
 * 关着时积木栏和原版 Scratch 一样：标题还是 `<label>`（后缀剥掉）、没有三角、点了没
 * 反应，什么都不折。折叠的记忆（`gandi3.toolboxFolds`）只是不读，不清：再打开时用户
 * 收起的那几节原样回来。判断一律现读设置（foldingOn），不缓存 —— 开关一拨，积木栏
 * 整份重建一次（ToolboxPanel），这里每一处都跟上。
 */
import {getSettings} from '@/settings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 标题折叠这套现在开着吗（积木栏设置里的开关）。 */
export const foldingOn = (): boolean => getSettings().toolboxFoldSections !== false;

/**
 * 折叠行的回调名。注册在积木栏自己的工作区上 —— flyout 是在
 * `targetWorkspace` 上找按钮回调的，而积木栏的 targetWorkspace 就是它自己。
 */
const CALLBACK_KEY = 'GANDI_FOLD_GROUP';

/**
 * 这一下松手是不是在把拖着的积木放下来。
 *
 * 从代码区拖来的积木落在折叠标题上，是「拖到积木栏上删除」，不是点标题：不问一句的话
 * 分组会被折起来（组标题那种还会让积木删不掉）。拖动的手势挂在代码区的工作区上，
 * 积木栏自己的手势是空的，所以要问全部工作区。
 */
const droppingBlock = (): boolean =>
    Boolean((window as unknown as {Blockly?: Any}).Blockly?.Gesture?.isDraggingAnywhere?.());

/** 认后缀。只认最后一个 `|` 之后的那一截，组名里带 `|` 也不会误伤。 */
const MARKER = /^([\s\S]*)\|(fold|fold-closed)$/;

/** 画在折叠行上的类名，CSS、键盘和动画都靠它认人。 */
const ROW_CLASS = 'toolboxFoldRow';
const CLOSED_CLASS = 'toolboxFoldClosed';
/** 组**里**的小节。样式上和组一样 —— 用户要的是「原样的标题」。 */
const SUB_CLASS = 'toolboxFoldSub';

/** flyout 左右各留的边距，和 Blockly.Flyout.prototype.MARGIN 一致。 */
const FLYOUT_MARGIN = 12;

/** 一个 flyout 按钮占的高度，Blockly.FlyoutButton.prototype.height。 */
const ROW_HEIGHT = 40;

/** 标题行和它下面第一条内容之间的距离。默认的 24 太松，读不出「一组」。 */
const HEADER_GAP = 12;

/**
 * 展开 / 收起的动画。
 *
 * 时长和缓动取自面板里已有的那一套（sound2/ui/css/tokens.css 的 `--s2-t-slow`
 * 与 `--s2-out`：起步快、收尾慢，看着像被放下而不是被扔进来）。这里写成字面量
 * 是因为 WAAPI 收的是值，读不了 CSS 变量。
 */
export const FOLD_DURATION = 200;
export const FOLD_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)';

const STORAGE_KEY = 'gandi3.toolboxFolds';

/** 点开 / 收起的记忆：`分类id::组名` → 是否折起。 */
const read = (): Record<string, boolean> => {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
        return {};
    }
};

let folds = read();

/**
 * 每个组装了些什么，改写 XML 的时候顺手数下来的。
 *
 * `blocks` 是给标题行右边那句「N 块」用的（只数积木，小标题和按钮不算）。
 * `items` 是**条目总数**（积木 + 小标题 + 按钮，`<sep>` 不算），画左边那条竖线要
 * 用它 —— flyout 铺完之后所有条目按 y 排成一列，组的内容就是标题行后面紧接着的
 * 这么多条。
 *
 * 走这张表而不是把数字塞进 `text` 属性：名字和块数要画成两段不同深浅的字，挤在
 * 同一个字符串里就分不开了。按 `callbackData`（也就是折叠键）对上。
 */
const counts = new Map<string, {blocks: number; items: number; level: 0 | 1}>();

/** `分类id::组名`，一个组在偏好里的名字。 */
export const foldKey = (categoryId: string, name: string): string =>
    `${categoryId}::${name}`;

/**
 * 这个组现在是不是折起的。
 *
 * 扩展声明的 `fold-closed` 只是**初值**：用户点过一次之后，听用户的。
 */
const isCollapsed = (key: string, closedByDefault: boolean): boolean =>
    foldingOn() && (key in folds ? folds[key] : closedByDefault);

const setCollapsed = (key: string, collapsed: boolean): void => {
    folds = {...folds, [key]: collapsed};
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(folds));
    } catch {
        // 配额满了或者无痕窗口：这一次会话里照样是折起的，只是记不住。
    }
};

/** 给动态分类（自制积木）用的：这一节现在折着吗。 */
export const isFoldCollapsed = (key: string, closedByDefault = false): boolean =>
    isCollapsed(key, closedByDefault);

/**
 * 标题行左边的色点：键 → 颜色。
 *
 * 自制积木的分类标题带着这一组积木的颜色（Blockly.Procedures.dominantColour），
 * 标题前画一个小圆点，和左边分类条上每一类前面那颗点是一个意思。按钮上放不下
 * 任意属性，所以走这张表，铺完之后 decorate 按折叠键查。
 */
const swatches = new Map<string, string>();

/**
 * 造一条可折叠的标题行，给不走 toolbox XML 那条路的动态分类用。
 *
 * 自制积木那一类是 `Blockly.Procedures.flyoutCategory` 现生成的一串 DOM 节点，不经过
 * applyFoldGroups；它的分类小标题要折叠，就用这个造出和 applyFoldGroups 一模一样的
 * 一行（同样的 callbackKey、同样的类名），铺完之后 decorate 认得，点了走同一条
 * toggle → rebuild 的路。
 *
 * @param doc 造节点用的文档。
 * @param key 折叠键（foldKey）。
 * @param name 标题文字。
 * @param collapsed 现在折着吗（调用方用 isFoldCollapsed 问过）。
 * @param blocks 这一节里有几块积木。
 * @param colour 标题前色点的颜色；空串不画。
 * @returns `<button>` 节点，后面跟着的内容由调用方自己决定放不放。
 */
export const foldRowElement = (
    doc: Document, key: string, name: string, collapsed: boolean, blocks: number, colour = ''
): Element => {
    counts.set(key, {blocks, items: blocks, level: 0});
    if (colour) {
        swatches.set(key, colour);
    } else {
        swatches.delete(key);
    }
    const row = doc.createElement('button');
    row.setAttribute('text', name);
    row.setAttribute('callbackKey', CALLBACK_KEY);
    row.setAttribute('callbackData', key);
    row.setAttribute('web-class', [ROW_CLASS, collapsed ? CLOSED_CLASS : ''].filter(Boolean).join(' '));
    return row;
};

/**
 * 点了折叠行之后，用来把积木栏按回原位的那几个数。
 *
 * 「展开之后积木栏不能跳」是这个功能好不好用的关键：用户点的是那一行，那一行就
 * 该留在原地，下面的内容往下推。重建 flyout 会把滚动位置清掉，所以点的那一刻先
 * 记下「这一行在文档里的 y」和「当时滚到哪」，重建完再按新的 y 补回去。
 */
export interface FoldAnchor {
    key: string;
    /** 点的那一行在 flyout 工作区坐标里的 y。 */
    rowY: number;
    /** 点的那一刻的滚动位置，同样是工作区坐标。 */
    scroll: number;
    /** 是键盘点的，重建之后要把焦点还回去。 */
    focus: boolean;
    /** 点之前这一节是折着的（决定箭头往哪边转）。 */
    wasClosed: boolean;
    /**
     * 重建完之后要选中并滚过去的分类。
     *
     * 用户在左边分类条上点了一个**折起的**分类：他的意思是「我要看这一类」，所以
     * 顺手展开再滚过去 —— 这时候「那一行别动」反而是错的。
     */
    selectCategory?: string;
}

/* --------------------------------------------------------------------------
 * 改写 XML
 * ------------------------------------------------------------------------ */

/** 这条 `<label>` 带了折叠声明吗？带了就是一个**组**（第 0 层）。 */
const foldLabel = (el: Element): {name: string; closedByDefault: boolean} | null => {
    if (el.tagName !== 'label') {
        return null;
    }
    const found = MARKER.exec(el.getAttribute('text') ?? '');
    return found ? {name: found[1], closedByDefault: found[2] === 'fold-closed'} : null;
};

/**
 * 这一条是「显式收组」吗？
 *
 * 扩展写 `'---'`（光秃秃的三个横杠）时，VM 只给一个 `<sep gap="36"/>`，后面**没有**
 * `<label>`；写 `'---名字'` 时给的是 `<sep/><label/>` 一对。所以「后面不跟标题的
 * 分隔」就是收组标记 —— 它在别的宿主里本来就只是一段间距，什么也不会露出来。
 * @param el 要判断的元素。
 * @param next 它后面那个元素（没有就是分类结尾）。
 * @returns 是不是收组标记。
 */
const closesGroup = (el: Element, next: Element | undefined): boolean =>
    el.tagName === 'sep' && (!next || next.tagName !== 'label');

/**
 * 一块积木都不剩的标题，不画。
 *
 * 标题下面挂的可能全是 `filter: ['stage']` 的积木（场景扩展的「卸载」那一节就是），
 * 在角色的积木栏里 VM 早就把它们滤掉了 —— 剩一条光秃秃的标题指着下一条标题，比没有
 * 还难看，而且它折起来也没东西可藏。连它前面那条 `<sep>` 一起拿掉：留着的话它就成了
 * 一条「收组标记」（见 closesGroup），会把上一段提前切断。
 *
 * **带折叠声明的组不在此列**：组的内容可能是「一条小标题加它下面那几块」，直接跟在
 * 组标题后面的第一样东西就是那条小标题，照这个判据会被误杀。
 * @param category 一个分类元素，就地改。
 */
const dropEmptyHeadings = (category: Element): void => {
    const children = [...category.children];
    for (let i = 0; i < children.length; i++) {
        const el = children[i];
        if (el.tagName !== 'label' || foldLabel(el)) {
            continue;
        }
        let empty = true;
        for (let j = i + 1; j < children.length; j++) {
            const next = children[j];
            if (next.tagName === 'label') {
                break;
            }
            if (next.tagName === 'block' || next.tagName === 'button') {
                empty = false;
                break;
            }
        }
        if (empty) {
            const before = children[i - 1];
            if (before && before.tagName === 'sep') {
                category.removeChild(before);
            }
            category.removeChild(el);
        }
    }
};

/** 扫出来的一节：一条标题，加上它管到哪儿。 */
interface Section {
    /** 那条 `<label>`。 */
    el: Element;
    /** 标题上写的字。 */
    name: string;
    /** 0 = 组 / 顶层小节，1 = 组里的小节。只做两层。 */
    level: 0 | 1;
    /** 存偏好用的名字：顶层是 `分类id::名`，里层是 `分类id::父名/名`。 */
    key: string;
    /** 扩展声明的初值（只有带 `|fold-closed` 的组才是 true）。 */
    closedByDefault: boolean;
    /** 它管的范围，children 里的 [from, to)。 */
    from: number;
    to: number;
}

/**
 * 把一个分类扫成一串「节」。
 *
 * 规则一句话：**每一条标题都开一节，管到下一条同级或更高级的标题、一条 `'---'`、
 * 或者分类结束为止**。层级只有两层：
 *
 *  - 带 `|fold` / `|fold-closed` 声明的标题是**组**，永远是第 0 层；
 *  - 普通标题落在一个**声明过的组**里面时是第 1 层（组里的小节），否则自成第 0 层。
 *
 * 最后一条是关键：第三方扩展（四次元口袋那种）一句折叠声明都没写、几十条平铺的
 * 标题，按这条规则它们各自成节、互不嵌套，正好是用户想要的「一节一节自己收」。
 * 而场景扩展里「启动与停止」落在「并行运行|fold-closed」里，就自动成了它的小节。
 *
 * 只做两层是刻意的：再深一层的交互（爷爷折起来时孙子的状态怎么算、竖线怎么排）
 * 得单独想，而两层已经覆盖了「组 / 小节」这个真实需求。
 * @param categoryId 分类 id，拼偏好键用。
 * @param children 分类的子元素快照。
 * @returns 扫出来的所有节，按出现顺序。
 */
const scanSections = (categoryId: string, children: Element[]): Section[] => {
    const sections: Section[] = [];
    /** 还开着的节，最多两层：[组, 小节]。 */
    const open: {section: Section; declared: boolean}[] = [];
    const closeDownTo = (level: number, at: number): void => {
        while (open.length > level) {
            const done = open.pop();
            if (done) {
                done.section.to = at;
            }
        }
    };
    for (let i = 0; i < children.length; i++) {
        const el = children[i];
        if (closesGroup(el, children[i + 1])) {
            closeDownTo(0, i);
            continue;
        }
        if (el.tagName !== 'label') {
            continue;
        }
        const declared = foldLabel(el);
        const nested = !declared && open.length > 0 && open[0].declared;
        const level: 0 | 1 = nested ? 1 : 0;
        closeDownTo(level, i);
        const name = declared ? declared.name : (el.getAttribute('text') ?? '');
        const parent = level === 1 ? `${open[0].section.name}/` : '';
        const section: Section = {
            el,
            name,
            level,
            key: `${categoryId}::${parent}${name}`,
            closedByDefault: declared ? declared.closedByDefault : false,
            from: i + 1,
            to: children.length
        };
        sections.push(section);
        open.push({section, declared: !!declared});
    }
    closeDownTo(0, children.length);
    return sections;
};

/**
 * 折叠关着时的积木栏：标题原样是标签，只把扩展写的 `|fold` / `|fold-closed` 后缀剥掉
 * （不剥的话标签上就露出这串字）。空标题照旧拿掉 —— 那和折叠无关，是 VM 滤掉了角色
 * 用不了的积木之后剩下的一条光秃秃的标题。
 * @param xml 已经按用户偏好排好的积木栏文档。
 * @returns 该显示成什么样。
 */
const plainHeadings = (xml: string): string => {
    let root: Element;
    try {
        root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    } catch {
        return xml;
    }
    if (!root || root.tagName === 'parsererror') {
        return xml;
    }
    for (const category of [...root.children]) {
        if (category.tagName !== 'category') {
            continue;
        }
        dropEmptyHeadings(category);
        for (const el of [...category.children]) {
            const declared = foldLabel(el);
            if (declared) {
                el.setAttribute('text', declared.name);
            }
        }
    }
    return new XMLSerializer().serializeToString(root);
};

/**
 * 把每一条标题换成可点的一行，并把折起的那几节的内容从文档里拿掉。
 *
 * **折叠是用户的权利，不是扩展的许可**：任何一条标题都能点，扩展写的
 * `|fold` / `|fold-closed` 只决定**初始**是开还是关。第三方扩展（几十条平铺标题、
 * 上百块积木，一句折叠声明都没写）因此不用改一行就能一节一节收起来。
 *
 * @param xml 已经按用户偏好排好的积木栏文档。
 * @returns 该显示成什么样。
 */
export const applyFoldGroups = (xml: string): string => {
    // 一条标题都没有就没什么可折的，省掉一次 DOM 解析加序列化。
    if (xml.indexOf('<label') < 0) {
        return xml;
    }
    if (!foldingOn()) {
        return plainHeadings(xml);
    }
    let root: Element;
    try {
        root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    } catch {
        return xml;
    }
    if (!root || root.tagName === 'parsererror') {
        return xml;
    }

    for (const category of [...root.children]) {
        if (category.tagName !== 'category') {
            continue;
        }
        const categoryId = category.getAttribute('id') ?? '';
        dropEmptyHeadings(category);
        const children = [...category.children];
        const sections = scanSections(categoryId, children);

        /*
         * 哪些东西这一趟不该出现。
         *
         * 折起的一节，它管的范围整段拿掉 —— 里面要是还套着一条小节标题，那条标题
         * 也在范围里，跟着一起消失（父组收起来了，子标题当然不该露在外面）。它自己
         * 的折叠状态另存一份键，父组再展开时原样回来。
         */
        const doomed = new Set<Element>();
        for (const section of sections) {
            if (!isCollapsed(section.key, section.closedByDefault)) {
                continue;
            }
            for (let k = section.from; k < section.to; k++) {
                doomed.add(children[k]);
            }
        }

        for (const section of sections) {
            if (doomed.has(section.el)) {
                // 父组折着，这条小节标题这一趟根本不画。
                continue;
            }
            let blocks = 0;
            let items = 0;
            for (let k = section.from; k < section.to; k++) {
                const el = children[k];
                // 「N 块」说的是「点开能看到几块」，所以数的是原始范围，
                // 不管它自己或者里面的小节现在折没折。
                if (el.tagName === 'block') {
                    blocks += 1;
                }
                // 竖线要圈住的是**这一趟真的画出来**的那几条，所以数的是幸存者。
                // `<sep>` 在 flyout 里不占位置，它只改上一条的间距。
                if (!doomed.has(el) && el.tagName !== 'sep') {
                    items += 1;
                }
            }
            const collapsed = isCollapsed(section.key, section.closedByDefault);
            counts.set(section.key, {blocks, items, level: section.level});

            const row = root.ownerDocument.createElement('button');
            row.setAttribute('text', section.name);
            row.setAttribute('callbackKey', CALLBACK_KEY);
            row.setAttribute('callbackData', section.key);
            row.setAttribute('web-class', [
                ROW_CLASS,
                collapsed ? CLOSED_CLASS : '',
                section.level === 1 ? SUB_CLASS : ''
            ].filter(Boolean).join(' '));
            category.replaceChild(row, section.el);

            // `<sep>` 改的是**它前面那一项**的间距，所以这一条收紧的是标题行和它
            // 下面第一条内容之间的距离；折起来的时候，收紧的就是两条标题之间。
            const gap = root.ownerDocument.createElement('sep');
            gap.setAttribute('gap', String(HEADER_GAP));
            category.insertBefore(gap, row.nextSibling);
        }

        for (const el of doomed) {
            if (el.parentNode === category) {
                category.removeChild(el);
            }
        }
    }
    return new XMLSerializer().serializeToString(root);
};

/** 上一份排好序的积木栏，拆成「分类 id → 这个分类的 XML」，见 foldCategoryContents。 */
let arrangedSource = '';
let arrangedCategories: Map<string, string> | null = null;

/** Blockly 的分类只收这几种子元素（Toolbox.Category.parseContents_）。 */
const CATEGORY_ITEMS = new Set(['block', 'shadow', 'label', 'button', 'sep', 'text']);

/**
 * 只重算一个分类：点了某个组的折叠行时，整份积木栏里变的只有这一类。
 *
 * 不必再走一遍「生成积木清单 → 排序偏好 → 折叠 → 整份交给 updateToolbox」：清单和
 * 排序跟上一次重建时一模一样（折叠状态不在里面），只把这一类按新的折叠状态再折
 * 一遍，换进工具箱的分类里就行。
 * @param arranged 上一次重建用的、排好序但没折叠的积木栏（buildArrangedToolboxXml）。
 * @param categoryId 哪一类。
 * @returns 这一类现在该有的内容；这一类不在里面时返回 null。
 */
export const foldCategoryContents = (arranged: string, categoryId: string): Element[] | null => {
    if (arranged !== arrangedSource || !arrangedCategories) {
        arrangedSource = arranged;
        arrangedCategories = new Map();
        const root = new DOMParser().parseFromString(arranged, 'text/xml').documentElement;
        const serializer = new XMLSerializer();
        for (const category of [...(root?.children ?? [])]) {
            if (category.tagName === 'category') {
                arrangedCategories.set(category.getAttribute('id') ?? '', serializer.serializeToString(category));
            }
        }
    }
    const one = arrangedCategories.get(categoryId);
    if (one === undefined) {
        return null;
    }
    const root = new DOMParser().parseFromString(applyFoldGroups(`<xml>${one}</xml>`), 'text/xml').documentElement;
    const category = root ? [...root.children].find(el => el.tagName === 'category') : null;
    if (!category) {
        return null;
    }
    return [...category.children].filter(el => CATEGORY_ITEMS.has(el.tagName.toLowerCase()));
};

/**
 * 分类那一条标题的折叠键，就是分类 id 本身。
 *
 * 和组 / 小节共用一套存储：组是 `分类id::组名`、小节是 `分类id::组名/小节名`，
 * 分类是光秃秃的 `分类id` —— 没有 `::`，撞不上。
 * @param categoryId 分类 id。
 * @returns 存偏好用的键。
 */
export const categoryKey = (categoryId: string): string => categoryId;

/**
 * 折起来的分类，把它底下的东西整段摘掉，只留那条分类标题。
 *
 * 分类标题不在我们改写的那份 toolbox XML 里 —— 它是 `Toolbox.showAll_` 现拼的
 * （`<label category-label="true" id=…>`），后面紧跟着这个分类的全部内容，
 * 一直到下一条分类标题为止。所以这一层只能在**铺之前**拦一道。
 *
 * 顺带把动态分类（变量 / 自制积木）也办了：它们在这个列表里是一个**字符串**
 * （`'VARIABLE'` 这种），`Flyout.show` 走到它才去叫生成函数。折起来的时候把
 * 这个字符串一起丢掉，那几百块积木和「建立一个变量」那两颗按钮压根不会被生出来。
 * @param xmlList showAll_ 拼好的那一串（DOM 节点和动态分类的名字混着）。
 * @returns 该铺出来的那一串。
 */
const withoutCollapsedCategories = (xmlList: Any[]): Any[] => {
    if (!foldingOn()) {
        return xmlList;
    }
    const out: Any[] = [];
    let skipping = false;
    for (const node of xmlList) {
        const tag = node && node.tagName ? String(node.tagName).toUpperCase() : '';
        if (tag === 'LABEL' && node.getAttribute('category-label') === 'true') {
            out.push(node);
            skipping = isCollapsed(
                categoryKey(String(node.getAttribute('id') ?? '')), false);
            continue;
        }
        if (!skipping) {
            out.push(node);
        }
    }
    return out;
};

/* --------------------------------------------------------------------------
 * 画出来
 * ------------------------------------------------------------------------ */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 值不一样才写：重铺时留下来的行大多什么都没变，同值重写也会让样式重算。 */
const setAttr = (el: Element, name: string, value: string): void => {
    if (el.getAttribute(name) !== value) {
        el.setAttribute(name, value);
    }
};

/** 折起时朝右、展开时转 90° 朝下的小三角。以自己的中心为原点，好转。 */
const CHEVRON_PATH = 'M-3.2 -4.6 L3.2 0 L-3.2 4.6 Z';

/**
 * 给一行标题挂上右边那个折叠小三角。
 * @param group 标题那个 SVG 组。
 * @param x 小三角摆在哪（工作区坐标）。
 * @param closed 现在是折着的吗。
 */
/**
 * 折叠三角摆在哪（工作区坐标）。
 *
 * 不能直接贴着右边缘：flyout 的滚动条就压在那儿（`Blockly.Scrollbar.scrollbarThickness`，
 * 平时 11px、触屏 14px，都是**屏幕**像素），三角会被它盖掉半个。让开滚动条再留 4px 的缝；
 * 换算成工作区坐标要除以缩放 —— 积木栏是 0.675 倍，差出来二十多个单位，肉眼很明显。
 *
 * @param width 这一行有多宽（工作区坐标）
 * @param scale 积木栏的缩放
 * @returns 三角的 x
 */
const chevronX = (width: number, scale: number): number => {
    const bar = (window as Any).Blockly?.Scrollbar?.scrollbarThickness ?? 11;
    return width - 8 - ((bar + 4) / (scale || 1));
};

/**
 * 三角跟在标题文字后面，而不是甩到行的最右边。
 *
 * 一行的点击区是整行，但**看**的时候「场景参数 ▸」比「场景参数 ⋯⋯⋯⋯ ▸」好读得多：
 * 眼睛不用横跨半个积木栏去找那个记号，标题多长三角就跟到哪儿。
 *
 * 标题长到三角跟不下（会压在字上）时就不画三角，返回 null：长标题本身已经把这一行
 * 占满了，三角压上去两样都看不清；整行照样能点、能用键盘开合。
 *
 * @param group 这一行的 svg 组
 * @param width 这一行有多宽（工作区坐标）
 * @param scale 积木栏的缩放
 * @param cap 三角最多能放到哪（扩展分类头上右边有按钮时，要让开它们）
 * @returns 三角的 x；放不下是 null
 */
const chevronAfterText = (group: SVGElement, width: number, scale: number, cap = Infinity): number | null => {
    const limit = Math.min(chevronX(width, scale), cap);
    const text = group.querySelector('text') as SVGTextElement | null;
    if (!text) {
        return limit;
    }
    const right = textRight(group, text);
    if (right === null) {
        return limit;
    }
    return right + 10 > limit ? null : right + 10;
};

/*
 * 标题文字的右端，用 canvas 量，不问布局。
 *
 * 原来是 `text.getBBox()`：每问一次都要把整个积木栏排一遍版，而每挂一个三角又把它
 * 弄脏 —— 一次重建里读一次、写一次交替几百回。装十个大扩展（九百多块积木、两百多条
 * 标题）时折叠一下要 6 秒，其中 4 秒在这里。canvas 的 measureText 和 SVG 排出来的
 * 宽度差不到百分之一像素（gandi-blocks 的 Field.getTextWidth 也是这么量的）。
 *
 * 字体要从这一行自己的 `<text>` 上读：组标题的字号、字重是 panels.css 按
 * `.toolboxFoldRow` 另给的，按类名去量会量成积木文字的字体。每种行读一次
 * （decorate 开头清空），读样式只算样式、不排版。
 */
const passFonts = new Map<string, string>();
const textWidths = new Map<string, number>();
let measureContext: CanvasRenderingContext2D | null = null;
let measureFont = '';

const fontOfRow = (group: SVGElement, text: SVGTextElement): string => {
    const key = `${group.classList.contains('blocklyFlyoutLabel') ? 'label' : 'button'}|${text.getAttribute('class') ?? ''}`;
    let font = passFonts.get(key);
    if (font === undefined) {
        const style = getComputedStyle(text);
        font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        passFonts.set(key, font);
    }
    return font;
};

/**
 * 文字在这一行坐标里的右端；量不出来返回 null。
 * @param group 这一行的 svg 组
 * @param text 行里的文字
 * @returns 右端的 x
 */
const textRight = (group: SVGElement, text: SVGTextElement): number | null => {
    const content = text.textContent ?? '';
    if (!content) {
        return null;
    }
    measureContext ??= document.createElement('canvas').getContext('2d');
    if (!measureContext) {
        return null;
    }
    const font = fontOfRow(group, text);
    const key = `${font}\n${content}`;
    let w = textWidths.get(key);
    if (w === undefined) {
        // 赋值 font 要重新解析字体串，同一个就别再赋。
        if (measureFont !== font) {
            measureContext.font = font;
            measureFont = font;
        }
        w = measureContext.measureText(content).width;
        textWidths.set(key, w);
    }
    if (!w) {
        return null;
    }
    const x = parseFloat(text.getAttribute('x') ?? '0') || 0;
    const anchor = text.getAttribute('text-anchor');
    const start = anchor === 'middle' ? x - (w / 2) : (anchor === 'end' ? x - w : x);
    return start + w;
};

const addChevron = (group: SVGElement, x: number | null, closed: boolean): void => {
    const existing = group.querySelector('.toolboxFoldChevron') as SVGElement | null;
    // 标题太长、三角放不下（见 chevronAfterText）：不画。
    if (x === null) {
        existing?.parentNode?.parentNode?.removeChild(existing.parentNode);
        return;
    }
    /*
     * 已经有了就只对齐位置和朝向：积木栏重铺时没变的行是原样留下来的（gandi-blocks
     * 的 Flyout.show_），分类那一行折没折、积木栏多宽都可能变了。只在不一样时才写，
     * 同一个值再写一遍也会让样式重算。
     */
    if (existing) {
        const place = `translate(${x}, ${ROW_HEIGHT / 2})`;
        const holder = existing.parentNode as SVGElement | null;
        if (holder && holder.getAttribute('transform') !== place) {
            holder.setAttribute('transform', place);
        }
        const turn = closed ? 'rotate(0deg)' : 'rotate(90deg)';
        const style = (existing as unknown as HTMLElement).style;
        if (style.transform !== turn) {
            style.transform = turn;
        }
        return;
    }
    const at = document.createElementNS(SVG_NS, 'g');
    at.setAttribute('transform', `translate(${x}, ${ROW_HEIGHT / 2})`);
    const chevron = document.createElementNS(SVG_NS, 'path');
    chevron.setAttribute('class', 'toolboxFoldChevron');
    chevron.setAttribute('d', CHEVRON_PATH);
    /*
     * 转的时候要绕**自己**转。SVG 元素上 CSS transform 的默认参照系是整个 viewBox，
     * 写 `transform-origin: center` 会绕画布中心转出画面去；
     * `transform-box: fill-box` 才是「以自己的包围盒为准」。
     */
    (chevron as unknown as HTMLElement).style.transformBox = 'fill-box';
    (chevron as unknown as HTMLElement).style.transformOrigin = 'center';
    (chevron as unknown as HTMLElement).style.transform =
        closed ? 'rotate(0deg)' : 'rotate(90deg)';
    at.appendChild(chevron);
    group.appendChild(at);
};

/** 色点的直径和它与文字之间的距离（工作区坐标）。 */
const SWATCH_R = 5;
const SWATCH_GAP = 8;

/**
 * 标题前画一个这一组积木颜色的圆点，文字往右让开。
 *
 * 自制积木的分类标题才有：一眼看出这一节的积木是什么颜色，和积木本身呼应。
 * 没有颜色（这一组的积木都没配色）就不画，文字留在 x=0。
 * @param group 标题那个 SVG 组。
 * @param colour #RRGGBB 或空串。
 */
const addSwatch = (group: SVGElement, colour: string): void => {
    if (!colour) {
        return;
    }
    // 留下来的行：点已经在了，但 decorate 刚把文字挪回 x=0，要再让开。
    const existing = group.querySelector('.toolboxFoldSwatch');
    if (existing) {
        if (existing.getAttribute('fill') !== colour) {
            existing.setAttribute('fill', colour);
        }
        group.querySelector('text')?.setAttribute('x', String(SWATCH_R * 2 + SWATCH_GAP));
        return;
    }
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('class', 'toolboxFoldSwatch');
    dot.setAttribute('cx', String(SWATCH_R));
    dot.setAttribute('cy', String(ROW_HEIGHT / 2));
    dot.setAttribute('r', String(SWATCH_R));
    dot.setAttribute('fill', colour);
    group.appendChild(dot);
    const text = group.querySelector('text');
    if (text) {
        text.setAttribute('x', String(SWATCH_R * 2 + SWATCH_GAP));
    }
};

/**
 * 让一行标题能 Tab 到、能用回车空格开合。
 * @param group 标题那个 SVG 组。
 * @param closed 现在是折着的吗。
 * @param press 按下去要干什么。
 */
const makeReachable = (
    group: SVGElement, closed: boolean, press: () => void
): void => {
    group.setAttribute('tabindex', '0');
    group.setAttribute('role', 'button');
    group.setAttribute('aria-expanded', closed ? 'false' : 'true');
    // 同一行会被 decorate 好几次（没变的行重铺时留下来了），键盘只挂一次，按的是最新的那个。
    const holder = group as unknown as {__foldPress?: () => void};
    const bound = holder.__foldPress !== undefined;
    holder.__foldPress = press;
    if (bound) {
        return;
    }
    group.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        holder.__foldPress?.();
    });
};

/**
 * 分类自己那条标题（动作 / 外观 / 场景 / 第三方扩展…）也做成可折的。
 *
 * 它和组标题不是一路货：它是一个 `<label>`（`FlyoutButton` 的 isLabel 分支，扩展分类
 * 还是子类 `FlyoutExtensionCategoryHeader`），**不能**换成 `<button>` ——
 * `getIsCategoryLabel()` 是 `recordCategoryScrollPositions_` 认分类段落的凭据，换掉
 * 左边那条分类条就不知道该滚到哪儿了；扩展分类头上那颗状态按钮和警示条也挂在子类上。
 * 所以这里保留它本来的样子，只补三样：整行的点击区、右边的小三角、键盘。
 * @param button flyout 里那个按钮对象。
 * @param group 它的 SVG 组。
 * @param width flyout 现在有多宽（工作区坐标）。
 * @param categoryId 这条标题是哪个分类的。
 * @param toggle 点了之后叫谁。
 */
const decorateCategoryRow = (
    button: Any, group: SVGElement, width: number, scale: number, categoryId: string,
    toggle: (key: string, button: Any, fromKeyboard: boolean) => void
): void => {
    const key = categoryKey(categoryId);
    const closed = isCollapsed(key, false);
    button.__foldKey = key;
    // 重铺时原样留下来的一行（gandi-blocks 的 Flyout.show_）：什么都没变就不用再打扮一遍。
    const look = `${key}|${closed}|${width}|${scale}`;
    if (button.__foldLook === look) {
        return;
    }
    button.__foldLook = look;
    group.classList.add(ROW_CLASS);
    group.classList.toggle(CLOSED_CLASS, closed);

    // 标签的背景块本来只有文字那么宽（而且是透明的），撑满整行才点得着。
    const back = group.querySelector('.blocklyFlyoutLabelBackground');
    // 原来多大先记下：折叠关掉时这一行会被原样留下来（Flyout.show_ 的复用），要还原。
    if (back && !button.__foldBack) {
        button.__foldBack = {width: back.getAttribute('width'), height: back.getAttribute('height')};
    }
    if (back) {
        setAttr(back, 'width', String(width));
        setAttr(back, 'height', String(ROW_HEIGHT));
    }
    /*
     * 小三角要让开扩展分类头上那几颗按钮（状态灯、警示条），它们就摆在右边。那几个
     * 矩形的 x 已经是工作区坐标了（FlyoutExtensionCategoryHeader 自己除过 scale）。
     */
    const menus = [...group.querySelectorAll('.extensionHeaderMenuBackground')];
    const leftmost = menus.length ?
        Math.min(...menus.map(el => parseFloat(el.getAttribute('x') || '0'))) :
        Infinity;
    addChevron(group, chevronAfterText(group, width, scale, leftmost - 10), closed);
    makeReachable(group, closed, () => toggle(key, button, true));

    const bound = group as unknown as {__foldClickBound?: boolean};
    if (bound.__foldClickBound) {
        return;
    }
    bound.__foldClickBound = true;
    group.addEventListener('mouseup', (e: MouseEvent) => {
        if (droppingBlock()) {
            return;
        }
        // 扩展分类头上那颗状态按钮 / 警示条有自己的事要做，别抢。
        const target = e.target as Element | null;
        if (target && target.closest &&
            target.closest('.extensionHeaderMenu, .extensionHeaderMenuBackground')) {
            return;
        }
        toggle(String(button.__foldKey ?? key), button, false);
    });
};

/**
 * 折叠关掉之后，把分类标题上打扮过的东西拿掉，变回一条普通标签。
 *
 * 分类标题是 `<label>`，XML 前后没变，Flyout.show_ 会把上一趟那一行原样留下来 ——
 * 三角、整行的点击区、tabindex 都还在。监听器不用摘：它们走 toggle，toggle 关着时什么都
 * 不做（见 installFoldGroups）。
 * @param button flyout 里那个按钮对象。
 * @param group 它的 SVG 组。
 */
const undecorateCategoryRow = (button: Any, group: SVGElement): void => {
    if (button.__foldLook === undefined) {
        return;
    }
    button.__foldLook = undefined;
    group.classList.remove(ROW_CLASS, CLOSED_CLASS);
    const chevron = group.querySelector('.toolboxFoldChevron');
    chevron?.parentNode?.parentNode?.removeChild(chevron.parentNode);
    const back = group.querySelector('.blocklyFlyoutLabelBackground');
    const was = button.__foldBack as {width: string | null; height: string | null} | undefined;
    if (back && was) {
        for (const name of ['width', 'height'] as const) {
            if (was[name] === null) {
                back.removeAttribute(name);
            } else {
                setAttr(back, name, was[name] as string);
            }
        }
    }
    group.removeAttribute('tabindex');
    group.removeAttribute('role');
    group.removeAttribute('aria-expanded');
};

/**
 * 让这一行看着**还是原来那条标题**，只在右边多一个折叠图标。
 *
 * 它其实是一颗 flyout 按钮（flyout 里只有按钮能接回调），而按钮天生长成一颗按文字
 * 宽度定宽、居中排字的胶囊。这里把那身打扮全脱掉：底色和描边交给 CSS 抹掉，文字挪回
 * 左边 x=0 —— 真正的 `<label>` 宽度就等于文字宽度、居中即等于从 0 开始，所以挪到 0
 * 之后两者一个像素都不差。背景矩形留着当**整行的点击区**，右边加一个小三角。
 *
 * 只能在 flyout 铺完之后做：宽度要问 flyout 现在有多宽（面板是可以拖窄的），而 DOM
 * 是 `layout_` 里才建的。SVG 的 `x` / `width` 是属性不是样式，也只能在这儿写。
 * @param flyout 积木栏的 flyout。
 * @param toggle 点了某一行时叫的那个函数。
 */
const decorate = (
    flyout: Any,
    toggle: (key: string, button: Any, fromKeyboard: boolean) => void
): void => {
    const scale = flyout.getWorkspace?.()?.scale || 1;
    const width = Math.max(60, (flyout.getWidth() / scale) - (2 * FLYOUT_MARGIN));
    // 字体每铺一遍重新读：主题可以换字体。
    passFonts.clear();
    const on = foldingOn();
    /*
     * 分类标题没带 id 过来（FlyoutButton 只留了文字），只能靠**出现顺序**跟工具箱
     * 里的分类对上 —— 这也正是 Blockly 自己 recordCategoryScrollPositions_ 的做法。
     */
    let categoryIndex = 0;
    for (const button of (flyout.buttons_ ?? []) as Any[]) {
        const group = button.svgGroup_ as SVGElement | null;
        if (!group) {
            continue;
        }
        if (button.getIsCategoryLabel && button.getIsCategoryLabel()) {
            const category = flyout.parentToolbox_?.getCategoryByIndex?.(categoryIndex);
            categoryIndex += 1;
            if (!on) {
                undecorateCategoryRow(button, group);
            } else if (category && category.id_) {
                decorateCategoryRow(button, group, width, scale, String(category.id_), toggle);
            }
            continue;
        }
        if (!group.classList.contains(ROW_CLASS)) {
            continue;
        }
        const key = String(button.callbackData_ ?? '');
        button.__foldKey = key;
        const closed = group.classList.contains(CLOSED_CLASS);
        const look = `${closed}|${width}|${scale}|${swatches.get(key) ?? ''}`;
        if (button.__foldLook === look) {
            continue;
        }
        button.__foldLook = look;

        // 背景矩形不画出来（CSS 抹掉了填充和描边），只当整行的点击区。
        const back = group.querySelector('.blocklyFlyoutButtonBackground');
        if (back) {
            setAttr(back, 'x', '0');
            setAttr(back, 'y', '0');
            setAttr(back, 'width', String(width));
            setAttr(back, 'height', String(ROW_HEIGHT));
        }
        // 文字回到标题该在的地方：左对齐、x=0。
        const text = group.querySelector('text');
        if (text) {
            setAttr(text, 'text-anchor', 'start');
            setAttr(text, 'x', '0');
        }
        addSwatch(group, swatches.get(key) ?? '');

        addChevron(group, chevronAfterText(group, width, scale), closed);
        /*
         * flyout 是 SVG，里面没有一个能 Tab 到的东西 —— 但 SVG 元素照样吃 tabindex，
         * 加上 role/aria 之后读屏和键盘就都认得这是一个可展开的东西。
         */
        makeReachable(group, closed, () => toggle(key, button, true));
    }
};

/* --------------------------------------------------------------------------
 * 动画
 * ------------------------------------------------------------------------ */

/** 重建之前每个顶层元素在屏幕上的位置，FLIP 的 F。 */
interface Frame {
    rows: Map<string, number>;
    blocks: Map<string, number>;
}

let lastFrame: Frame | null = null;

/**
 * 为 flyout 中的每一行（按钮 / 分类说明标签）生成唯一 FLIP 键。
 *
 * 「变量」和「列表」下都有同名的作用域说明标签（全局 / 本场景 / 本角色），它们没有
 * callbackData_ 或 __foldKey。如果只按文本做键，后面的「列表 · 全局」会覆盖前面的
 * 「变量 · 全局」，折叠时「变量 · 全局」会从下面列表的位置飘上来（反馈 #760）。
 * 拼上所属分组/分类前缀和同键序号即可彻底区分。
 */
const rowKeyOf = (button: Any, section: string, seen: Map<string, number>): string => {
    const base = String(button.callbackData_ ?? button.__foldKey ?? `${section}::${button.getText?.() ?? ''}`);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
};

const captureFrame = (flyout: Any): Frame => {
    const rows = new Map<string, number>();
    const blocks = new Map<string, number>();
    const clip = flyout.svgGroup_?.getBoundingClientRect();
    const scale = flyout.getWorkspace()?.scale || 1;
    const scroll = flyout.getScrollPos();
    const start = scroll - 40 / scale;
    const end = scroll + (clip?.height ?? 0) / scale + 40 / scale;
    let section = '';
    const seen = new Map<string, number>();
    for (const button of (flyout.buttons_ ?? []) as Any[]) {
        if (button.__foldKey) {
            section = String(button.__foldKey);
        } else if (button.callbackData_) {
            section = String(button.callbackData_);
        }
        const key = rowKeyOf(button, section, seen);
        const group = button.svgGroup_ as SVGElement | null;
        if (group && button.getPosition().y >= start && button.getPosition().y <= end) {
            rows.set(key, group.getBoundingClientRect().top);
        }
    }
    for (const block of flyout.getWorkspace().getTopBlocks(false) as Any[]) {
        const root = block.getSvgRoot?.();
        const y = block.getRelativeToSurfaceXY().y;
        if (root && y + block.getHeightWidth().height >= start && y <= end) {
            blocks.set(String(block.id), root.getBoundingClientRect().top);
        }
    }
    return {rows, blocks};
};

export const reducedMotion = (): boolean => {
    try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
};

/**
 * Blockly 给积木和按钮写的 transform 只有一种形状：`translate(x, y)`
 * （BlockSvg.translate / FlyoutButton.updateTransform_）。这里把那两个数读出来，
 * 好在它的基础上再叠一段位移。
 * @param el 要读的元素。
 * @returns 它现在被平移到哪儿，单位是工作区坐标。
 */
const baseTranslate = (el: Element): {x: number; y: number} => {
    const found = /translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/.exec(
        el.getAttribute('transform') ?? '');
    return found ? {x: Number(found[1]), y: Number(found[2])} : {x: 0, y: 0};
};

/**
 * 让重建看起来是滑过去的。
 *
 * flyout 是 SVG，展开 / 收起走的是「整份文档重新铺一遍」那条路 —— 没有可以过渡的
 * CSS 状态，重建那一瞬间新旧两份之间什么关系都没有。所以自己做 FLIP：重建**前**
 * 记下每个顶层元素在屏幕上的 y（captureFrame），重建并把滚动补偿好之后再量一次，
 * 把差值当起点动画回 0。新冒出来的内容没有旧位置，改成淡入 + 轻轻往下落。
 *
 * 动的是 CSS 的 `transform` 属性而不是 SVG 的 `transform` 属性：CSS 那份优先级
 * 更高，会盖住 Blockly 写的那份，所以要把 Blockly 的平移量原样抄进关键帧里；
 * 动画结束（fill 默认 none）CSS 那份消失，SVG 属性自动接管，不留痕迹。
 *
 * **只动看得见的那些**。积木栏里两百多块积木，全都动一遍是二百多个主线程动画
 * （SVG 的 transform 上不了合成层），而屏幕外面那些动了也没人看见。
 * @param flyout 积木栏的 flyout。
 * @param frame 重建之前记下的位置。
 */
const playFlip = (flyout: Any, frame: Frame): void => {
    /*
     * 「看得见」的那一格。
     *
     * 积木栏的 flyout 自己就是一个 `<svg>`（Toolbox 用 `createDom('svg')` 建的），
     * 而一个不嵌在别的 svg 里的 `<svg>`，它的 `ownerSVGElement` 是 **null** ——
     * 照着 ownerSVGElement 取会在这里直接 return，一个 FLIP 都放不出来。
     */
    const root = flyout.svgGroup_ as SVGElement | null;
    const host = root?.ownerSVGElement ??
        ((root as unknown as Element)?.tagName === 'svg' ? root : null);
    const clip = host?.getBoundingClientRect();
    if (!clip) {
        return;
    }
    const scale = flyout.getWorkspace?.()?.scale || 1;
    const top = clip.top - 40;
    const bottom = clip.bottom + 40;
    const scroll = flyout.getScrollPos();
    const start = scroll - 40 / scale;
    const end = scroll + clip.height / scale + 40 / scale;

    /*
     * 先把所有位置读完，再一起放动画。
     *
     * 读一个、放一个的话，每个 animate 都把样式弄脏，下一次 getBoundingClientRect
     * 就得重算 —— 一屏几十个元素就是几十次。
     */
    const jobs: Array<{el: SVGElement; from: number | undefined; now: DOMRect}> = [];
    const move = (el: SVGElement, from: number | undefined, now: DOMRect): void => {
        jobs.push({el, from, now});
    };
    const play = ({el, from, now}: {el: SVGElement; from: number | undefined; now: DOMRect}): void => {
        if (now.height === 0) {
            return;
        }
        /*
         * 看得见的判据要把**旧位置**也算上：被推出屏幕的那些，用户是眼看着它们滑
         * 出去的，只看新位置会把它们当成「反正看不见」直接跳掉，画面上就是下半截
         * 突然闪一下。
         */
        const wasSeen = from !== undefined && from + now.height >= top && from <= bottom;
        if (!wasSeen && (now.bottom < top || now.top > bottom)) {
            return;
        }
        const base = baseTranslate(el);
        if (from === undefined) {
            // 刚冒出来的：淡入，外加一点点往下落的位移。
            el.animate([
                {opacity: 0, transform: `translate(${base.x}px, ${base.y - (6 / scale)}px)`},
                {opacity: 1, transform: `translate(${base.x}px, ${base.y}px)`}
            ], {duration: FOLD_DURATION, easing: FOLD_EASING});
            return;
        }
        const delta = (from - now.top) / scale;
        if (Math.abs(delta) < 0.5) {
            return;
        }
        el.animate([
            {transform: `translate(${base.x}px, ${base.y + delta}px)`},
            {transform: `translate(${base.x}px, ${base.y}px)`}
        ], {duration: FOLD_DURATION, easing: FOLD_EASING});
    };

    let section = '';
    const seen = new Map<string, number>();
    for (const button of (flyout.buttons_ ?? []) as Any[]) {
        if (button.__foldKey) {
            section = String(button.__foldKey);
        } else if (button.callbackData_) {
            section = String(button.callbackData_);
        }
        const group = button.svgGroup_ as SVGElement | null;
        const key = rowKeyOf(button, section, seen);
        if (group && (frame.rows.has(key) || (button.getPosition().y >= start && button.getPosition().y <= end))) {
            move(group, frame.rows.get(key),
                group.getBoundingClientRect());
        }
    }
    for (const block of flyout.getWorkspace().getTopBlocks(false) as Any[]) {
        const blockRoot = block.getSvgRoot?.() as SVGElement | null;
        const y = block.getRelativeToSurfaceXY().y;
        if (blockRoot && (frame.blocks.has(String(block.id)) ||
            (y + block.getHeightWidth().height >= start && y <= end))) {
            move(blockRoot, frame.blocks.get(String(block.id)), blockRoot.getBoundingClientRect());
        }
    }
    jobs.forEach(play);
};

/** 被点的那一行，箭头转过去。 */
const turnChevron = (row: Any, wasClosed: boolean): void => {
    const chevron = row?.svgGroup_?.querySelector?.('.toolboxFoldChevron') as SVGElement | null;
    if (!chevron) {
        return;
    }
    chevron.animate([
        {transform: `rotate(${wasClosed ? 0 : 90}deg)`},
        {transform: `rotate(${wasClosed ? 90 : 0}deg)`}
    ], {duration: FOLD_DURATION, easing: FOLD_EASING});
};

/**
 * 重建之后，把用户点的那一行放回它原来的位置，再让别的东西滑过去。
 * @param paletteWorkspace 积木栏的工作区。
 * @param anchor 点下去那一刻记下的位置。
 */
export const restoreFoldAnchor = (paletteWorkspace: Any, anchor: FoldAnchor): void => {
    const frame = lastFrame;
    lastFrame = null;
    const flyout = paletteWorkspace?.getFlyout?.();
    if (!flyout) {
        return;
    }
    // 选中分类会顺手给 flyout 排一段滚动动画（Toolbox.scrollFlyoutToPosition），
    // 不掐掉的话它会在下一帧把我们刚补好的位置又拉走。
    flyout.scrollTarget = null;
    if (anchor.selectCategory) {
        /*
         * 用户点的是左边分类条上一个折起的分类：他要的是「带我去这一类」，
         * 所以展开之后直接选中并滚过去，别去补什么位置。
         */
        paletteWorkspace?.getToolbox?.()?.setSelectedCategoryById?.(anchor.selectCategory);
        return;
    }
    const row = (flyout.buttons_ ?? []).find((button: Any) =>
        String(button.callbackData_ ?? button.__foldKey ?? '') === anchor.key);
    if (row) {
        const workspace = flyout.getWorkspace?.();
        const scale = workspace?.scale || 1;
        let wanted = (anchor.scroll + (row.getPosition().y - anchor.rowY)) * scale;
        const metrics = workspace?.getMetrics?.();
        if (metrics) {
            wanted = Math.min(wanted, metrics.contentHeight - metrics.viewHeight);
        }
        flyout.setScrollPos(Math.max(0, wanted) / scale);
        if (anchor.focus) {
            (row.svgGroup_ as SVGElement | null)?.focus?.();
        }
    }
    /*
     * 动画放在补偿**之后**：FLIP 的「新位置」必须是最终位置，先动再滚的话每个
     * 元素都会带着一整屏的偏移飞过去。
     */
    if (frame && !reducedMotion()) {
        /*
         * 滚动补好之后先把视口外的积木摘掉，再量。积木库本来要等下一帧才摘（见
         * gandi-blocks 的 IntersectionObserver），可 playFlip 马上就要读位置 ——
         * 那会把刚滚过去那一屏之外的所有积木连同文字一起排一遍版。
         */
        flyout.getWorkspace?.()?.intersectionObserver?.checkForIntersections?.();
        playFlip(flyout, frame);
        turnChevron(row, anchor.wasClosed);
    }
};

/**
 * 把折叠行接上：注册它的回调，并在每次 flyout 铺完之后重画那几行。
 *
 * @param paletteWorkspace 积木栏的工作区（flyout 的 targetWorkspace）。
 * @param rebuild 重建积木栏；带上 anchor 时它负责把滚动位置补回去。
 */
export const installFoldGroups = (
    paletteWorkspace: Any,
    rebuild: (anchor: FoldAnchor) => void,
    host: HTMLElement
): void => {
    /*
     * 给探针留的口子，和 `window.__engine` / `window.__paint2` 是一路。
     * 分组的解析规则（谁属于哪一组、`'---'` 收组、小标题不切断组）值得单独喂几段
     * XML 验，而这套规则平时只在积木栏重建里跑，从外面够不着。
     */
    (window as Any).__foldGroups = {applyFoldGroups, foldKey, categoryKey};

    const toggle = (key: string, button: Any, fromKeyboard: boolean): void => {
        const flyout = paletteWorkspace?.getFlyout?.();
        // 折叠关着：重铺时原样留下来的分类标题身上还挂着点击 / 键盘监听，在这儿拦住。
        if (!flyout || !foldingOn()) {
            return;
        }
        // 正在滚动动画的中途点的：先按停，不然记下来的滚动位置是个中间值。
        flyout.scrollTarget = null;
        const closed = !!button.svgGroup_?.classList?.contains(CLOSED_CLASS);
        lastFrame = reducedMotion() ? null : captureFrame(flyout);
        setCollapsed(key, !closed);
        rebuild({
            key,
            rowY: button.getPosition().y,
            scroll: flyout.getScrollPos(),
            focus: fromKeyboard,
            wasClosed: closed
        });
    };

    paletteWorkspace.registerButtonCallback(CALLBACK_KEY, (button: Any) => {
        toggle(String(button.callbackData_ ?? ''), button, false);
    });

    /*
     * 左边那条分类条：点一个**折起的**分类，顺手把它展开再滚过去。
     *
     * 抢在捕获阶段停住事件 —— Blockly 把自己的处理挂在分类条那一项的 mouseup 上
     * （Category.createDom），而展开会重建整条分类条，它那个 DOM 节点当场就没了，
     * 让它跑反而什么都不会发生。展开完由 restoreFoldAnchor 负责选中并滚过去，
     * 和它本来要做的事一模一样。
     */
    host.addEventListener('mouseup', (e: MouseEvent) => {
        // 拖着积木落在分类条上：那一下松手得留给拖动去收尾（删除），这里一拦它就收不到了。
        if (droppingBlock()) {
            return;
        }
        const target = e.target as Element | null;
        const item = target?.closest?.('.scratchCategoryMenuItem');
        if (!item) {
            return;
        }
        const marker = [...item.classList].find(name =>
            name.indexOf('scratchCategoryId-') === 0);
        const id = marker ? marker.slice('scratchCategoryId-'.length) : '';
        if (!id || !isCollapsed(categoryKey(id), false)) {
            return;
        }
        e.stopPropagation();
        const flyout = paletteWorkspace?.getFlyout?.();
        const row = (flyout?.buttons_ ?? []).find((button: Any) =>
            String(button.__foldKey ?? '') === categoryKey(id));
        lastFrame = reducedMotion() || !flyout ? null : captureFrame(flyout);
        setCollapsed(categoryKey(id), false);
        rebuild({
            key: categoryKey(id),
            rowY: row ? row.getPosition().y : 0,
            scroll: flyout ? flyout.getScrollPos() : 0,
            focus: false,
            wasClosed: true,
            selectCategory: id
        });
    }, true);

    const flyout = paletteWorkspace?.getFlyout?.();
    if (!flyout || flyout.__foldRowsInstalled) {
        return;
    }
    flyout.__foldRowsInstalled = true;
    const show = flyout.show.bind(flyout);
    flyout.show = (xmlList: Any): void => {
        // 折起来的**分类**只能在这儿拦：它的标题和内容都是 showAll_ 现拼的。
        show(withoutCollapsedCategories(xmlList as Any[]));
        decorate(flyout, toggle);
    };
};
