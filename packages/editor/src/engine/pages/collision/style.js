/**
 * 碰撞页的样式。
 *
 * 扩展装进来的时候没有构建步骤，CSS 只能自己往 document.head 里插一份；插过就不再插。
 * 颜色全部走宿主的 `--g-*` 主题变量，换主题时跟着变；只有碰撞自己那三个色是写死的
 * （青 = 碰撞体、红 = 没盖住、橙 = 多余），它们表达的是数据含义，不该跟主题走。
 */

const ID = 'gandi-physics-collision-page';

const CSS = `

/* ==========================================================================
 * 整页骨架：一张铺满的网格，没有浮窗
 *
 * 行：标题条 / 主体 / 状态条。列：造型栏 / 画布 / 检视器。
 * 三栏之间只有一条 1px 的线 —— 卡片、圆角、阴影那一套是造型编辑器的语言，
 * 这一页要的是一张固定的工作台，眼睛不用先找面板在哪。
 * ========================================================================== */

.cbox-pg {
    /* 碰撞自己那三个色：青 = 碰撞体、红 = 没覆盖到、橙 = 超出。定义在页根上，
       标题条、工具轨、状态条、左右栏都在它里面，取得到。 */
    --cbox-tint: #35d0c4;
    --cbox-miss: #ff5c7a;
    --cbox-over: #ffa94d;

    display: grid;
    grid-template-columns: var(--rig-left, 220px) 62px minmax(0, 1fr) var(--rig-right, 276px);
    grid-template-rows: 42px minmax(0, 1fr);
    grid-template-areas:
        'head head head head'
        'left rail canvas right';
    width: 100%;
    height: 100%;
    min-height: 0;
    /*
     * 外壳（标题条、状态条、工具轨、画布）走 --g-page，比三块面板暗一档。
     * 反过来会把视觉重心压到上下两条横带上，中间的内容反而退后 —— --g-panel-head
     * 是「面板内部的小标题条」，不是整页外壳，拿它当背景就是这个毛病。
     */
    background: var(--g-page);
    color: var(--g-text);

    /* 控件只有三档高、两档圆角：上一版一屏里六种高度四种圆角，每一块都像单独做的 */
    --cb-h-sm: 22px;
    --cb-h-md: 28px;
    --cb-h-lg: 36px;
    --cb-r: 7px;
    --cb-r-lg: 10px;
    /* 字号也只有三档：标题 / 正文 / 次要 */
    --cb-fs-t: 13px;
    --cb-fs: 12px;
    --cb-fs-s: 11px;

    font-size: var(--cb-fs);
}

.cbox-pg-head {
    grid-area: head;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 12px 0 14px;
    border-bottom: 1px solid var(--g-line);
}

.cbox-pg-title {
    font-size: var(--cb-fs-t);
    font-weight: 600;
    letter-spacing: 0.02em;
}

.cbox-pg-title::before {
    content: '';
    display: inline-block;
    width: 3px;
    height: 12px;
    margin-right: 8px;
    border-radius: 2px;
    background: var(--cbox-tint);
    vertical-align: -1px;
}

/* 现在看的是哪张造型：做成一枚小药丸，而不是跟标题连成一串字 */
.cbox-pg-where:not(:empty) {
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--g-sunken, rgba(127, 127, 127, 0.14));
    color: var(--g-text-dim);
    font-size: 11px;
}

.cbox-pg-head-r {
    display: flex;
    align-items: center;
    gap: 1px;
    margin-left: auto;
    padding: 2px;
    border-radius: 8px;
    background: var(--g-sunken, rgba(127, 127, 127, 0.12));
}

.cbox-pg-head-r .cbox-btn {
    min-width: 22px;
    height: 22px;
    padding: 0 7px;
    border-radius: 6px;
    white-space: nowrap;
}

.cbox-pg-zoom {
    min-width: 44px;
    text-align: center;
    color: var(--g-text-dim);
    font-variant-numeric: tabular-nums;
}

.cbox-pg-left,
.cbox-pg-right {
    display: flex;
    min-width: 0;
    min-height: 0;
    flex-direction: column;
    background: var(--g-panel);
}

.cbox-pg-left {
    grid-area: left;
    border-right: 1px solid var(--g-line);
}

.cbox-pg-right {
    grid-area: right;
    border-left: 1px solid var(--g-line);
}

.cbox-pg-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
}

/*
 * 工具轨：贴在画布左边的一竖排，不是浮在画布上的药丸。
 *
 * 形状是拿一把工具在画布上拖出来的，所以工具得一直在视线里、一眼看出现在拿着哪把。
 */
.cbox-pg-rail {
    grid-area: rail;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    padding: 8px 6px;
    border-right: 1px solid var(--g-line);
}

/* 两组之间的分隔：选择/选区 是「操作」，下面四把是「画形状」 */
.cbox-pg-sep {
    height: 1px;
    margin: 6px 8px;
    background: var(--g-line);
}

/*
 * 一把工具一个格子：图标在上、名字在下。
 *
 * 只有图标的话，六个抽象形状排成一列谁也认不出哪个是哪个 —— 这一页的用户第一次进来
 * 就是要「画一个框」，名字直接写出来比让他挨个悬停试要快。
 */
.cbox-btn.cbox-pg-tool {
    position: relative;
    flex-direction: column;
    gap: 3px;
    width: 100%;
    min-height: 46px;
    padding: 6px 0 5px;
    border-color: transparent;
    border-radius: var(--cb-r-lg);
    font-size: 10px;
    color: var(--g-text-dim);
    transition: color var(--g-motion, 0.15s) ease, background var(--g-motion, 0.15s) ease;
}

.cbox-pg-tool-n {
    line-height: 1;
    letter-spacing: 0.02em;
}

.cbox-btn.cbox-pg-tool:hover {
    color: var(--g-text);
    background: var(--g-hover, rgba(127, 127, 127, 0.14));
}

.cbox-btn.cbox-pg-tool.is-on {
    color: #06201e;
    background: linear-gradient(180deg, color-mix(in srgb, var(--cbox-tint) 88%, #fff), var(--cbox-tint));
    box-shadow: 0 3px 10px -5px color-mix(in srgb, var(--cbox-tint) 80%, transparent);
}

/* 选中那把左边探出一条亮边，眼睛沿着轨扫下来一眼就定位 */
.cbox-btn.cbox-pg-tool.is-on::before {
    content: '';
    position: absolute;
    left: -6px;
    top: 10px;
    bottom: 10px;
    width: 2px;
    border-radius: 1px;
    background: var(--cbox-tint);
}

.cbox-pg-tool .cbox-i,
.cbox-pg-tool .cbox-i svg {
    width: 18px;
    height: 18px;
}

/* 画布那一格：宿主的画布 portal 进来，跟着这一格的尺寸走，所以不能是 static */
.cbox-pg-canvas {
    grid-area: canvas;
    position: relative;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
}

/* 整页接管之后，两栏的内容是贴边的，不再是卡片里的东西 */
.cbox-pg .cbox {
    height: auto;
}

/* 造型树借画板的列表，那边宽度写死 216px；这一栏可以拖宽，列表要跟着铺满 */
.cbox-pg-left .p2-layers-head,
.cbox-pg-left .p2-layers-list {
    width: auto;
}

.cbox-pg .cbox-scroll {
    padding: 4px 4px 12px;
}

/*
 * 这一页会被挂进两种容器，两种都是 flex column：左边的抽屉卡片、右边的属性栏。
 * 不写 flex: none 的话默认会被压扁（flex-shrink: 1），内容溢出来直接盖在宿主
 * 那几块上，字叠字 —— 用户第一眼看到的就是这个。
 */
.cbox {
    display: flex;
    flex: none;
    flex-direction: column;
    width: 100%;
    min-width: 0;
    min-height: 0;
    font-size: 12px;
    color: var(--g-text);
}

/* 容器自己会滚（抽屉、属性栏都有滚动）；这里再套一层滚动会出现两条滚动条 */
.cbox-scroll {
    flex: 1;
    min-height: 0;
    padding: 6px 6px 10px;
}

/* 作用域开关贴在选中那张造型底下 */
.cbox-scope {
    padding: 2px 7px 8px 20px;
}

.cbox-scope .cbox-seg {
    display: flex;
    width: 100%;
}

.cbox-scope .cbox-seg .cbox-btn {
    flex: 1;
}

/* ---------- 小标题条 ---------- */

.cbox-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 12px 8px 2px;
    padding: 10px 0 4px;
    border-top: 1px solid var(--g-line);
    font-size: var(--cb-fs-s);
    letter-spacing: 0.06em;
    color: var(--g-text-dim);
}

/* 栏里第一条不画线：上面本来就是边界 */
.cbox-scroll > .cbox-head:first-child {
    margin-top: 4px;
    padding-top: 2px;
    border-top: 0;
}

.cbox-head-t {
    font-weight: 600;
}

.cbox-head-r {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
}

/* ---------- 行 ---------- */

.cbox-row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: var(--cb-h-md);
    padding: 4px 8px;
    border: 0;
    border-radius: var(--cb-r);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
}

.cbox-row:hover {
    background: var(--g-hover, rgba(127, 127, 127, 0.12));
}

.cbox-row.is-on {
    background: color-mix(in srgb, var(--cbox-tint) 18%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cbox-tint) 40%, transparent);
}

.cbox-row.is-kid {
    padding-left: 20px;
}

.cbox-row.is-muted .cbox-name {
    color: var(--g-text-dim);
}

.cbox-row.is-off .cbox-name {
    opacity: 0.45;
    text-decoration: line-through;
}

.cbox-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.cbox-tag {
    flex: none;
    padding: 1px 5px;
    border-radius: 5px;
    font-size: 10px;
    color: var(--g-text-dim);
    background: var(--g-sunken, rgba(127, 127, 127, 0.14));
}

.cbox-tag.is-own {
    color: color-mix(in srgb, var(--cbox-tint) 70%, var(--g-text));
    background: color-mix(in srgb, var(--cbox-tint) 16%, transparent);
}

/* 新作品里没画碰撞箱是常态，不是错：这里以前是红的，成了整页最抢眼的东西 */
.cbox-tag.is-none {
    color: var(--g-text-dim);
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--g-line);
}

.cbox-i {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    color: var(--g-text-dim);
}

.cbox-i svg {
    width: 16px;
    height: 16px;
}

.cbox-row.is-on .cbox-i {
    color: var(--cbox-tint);
}

/* 缩略图：造型行左边那一小张 */
.cbox-thumb {
    flex: none;
    width: 24px;
    height: 24px;
    border-radius: 5px;
    object-fit: contain;
    background: var(--g-sunken, rgba(127, 127, 127, 0.1));
}

.cbox-thumb-fallback {
    width: 24px;
    height: 24px;
}

/* 左栏那棵树是造型页共用的 CostumeTree，这里只加碰撞自己的角标和一行标题 */
.cbox-tree-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 8px 6px;
    font-size: var(--cb-fs-s);
    font-weight: 600;
    letter-spacing: 0.06em;
    color: var(--g-text-dim);
}

/* 根目录那一行：树里没有它，但它也是一组 */
.cbox-root {
    margin: 2px 6px 0;
    border-radius: var(--cb-r);
}

.cbox-root.is-on {
    background: color-mix(in srgb, var(--cbox-tint) 18%, transparent);
}

.cbox-tree-badge {
    flex: none;
    min-width: 16px;
    padding: 0 5px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--cbox-tint) 20%, transparent);
    color: color-mix(in srgb, var(--cbox-tint) 70%, var(--g-text));
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    text-align: center;
}

/* 文件夹那一行：和资源栏一样，箭头在最左边，点一下收起 */
.cbox-row.is-folder {
    padding-left: 4px;
    font-weight: 600;
}

.cbox-row.is-folder .cbox-name {
    color: var(--g-text);
}

.cbox-row.is-here .cbox-name {
    color: color-mix(in srgb, var(--cbox-tint) 55%, var(--g-text));
}

.cbox-turn {
    flex: none;
    width: 12px;
    height: 12px;
    transition: transform var(--g-motion, 0.15s) ease;
}

.cbox-turn svg {
    width: 12px;
    height: 12px;
}

.cbox-turn.is-open {
    transform: rotate(90deg);
}

.cbox-row.is-kid {
    padding-left: 22px;
}

.cbox-empty-how {
    margin-top: 6px;
    color: color-mix(in srgb, var(--cbox-tint) 60%, var(--g-text-dim));
}

/* 一键套框：三颗并排，图标在上、字在下 */
.cbox-fit {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 5px;
    padding: 2px 6px 4px;
}

/* 这一页的主操作，给它主按钮的分量：上一版它是灰字透明底 10px，比旁边的角标还轻 */
.cbox-fit .cbox-btn {
    flex-direction: column;
    gap: 4px;
    min-height: var(--cb-h-lg);
    padding: 7px 2px;
    border-radius: var(--cb-r-lg);
    border-color: color-mix(in srgb, var(--cbox-tint) 35%, transparent);
    background: color-mix(in srgb, var(--cbox-tint) 9%, transparent);
    font-size: var(--cb-fs-s);
    white-space: nowrap;
    color: color-mix(in srgb, var(--cbox-tint) 62%, var(--g-text));
}

.cbox-fit .cbox-btn:hover:not([disabled]) {
    border-color: transparent;
    background: linear-gradient(180deg, color-mix(in srgb, var(--cbox-tint) 88%, #fff), var(--cbox-tint));
    color: #06201e;
}

.cbox-fit .cbox-btn .cbox-i,
.cbox-fit .cbox-btn .cbox-i svg {
    width: 17px;
    height: 17px;
}

/* 小注解：这一组现在作用在哪 */
/* 一行，太长就截断，完整那句在 title 里：面板不是说明书 */
.cbox-note {
    overflow: hidden;
    padding: 0 8px 6px;
    color: var(--g-text-dim);
    font-size: var(--cb-fs-s);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.cbox-btn.cbox-wee {
    min-height: 18px;
    padding: 0 6px;
    font-size: 10px;
}

/* 形状表里的一行：形状本身 + 开关 + 删 */
.cbox-line {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-right: 4px;
}

/* ---------- 按钮 ---------- */

.cbox-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: var(--cb-h-sm);
    padding: 0 9px;
    border: 1px solid var(--g-line, rgba(127, 127, 127, 0.28));
    border-radius: var(--cb-r);
    background: transparent;
    color: var(--g-text);
    font: inherit;
    font-size: var(--cb-fs-s);
    cursor: pointer;
    transition: color var(--g-motion, 0.15s) ease, background var(--g-motion, 0.15s) ease, border-color var(--g-motion, 0.15s) ease;
}

.cbox-btn:hover {
    background: var(--g-hover, rgba(127, 127, 127, 0.12));
}

.cbox-btn.is-on {
    border-color: transparent;
    background: color-mix(in srgb, var(--cbox-tint) 82%, #fff);
    color: #06201e;
}

.cbox-btn.cbox-ghost {
    width: 22px;
    padding: 0;
    border-color: transparent;
    color: var(--g-text-dim);
    opacity: 0.65;
}

.cbox-btn.cbox-ghost:hover {
    color: var(--g-text);
    opacity: 1;
}

.cbox-btn.cbox-danger:hover {
    color: var(--cbox-miss);
    background: color-mix(in srgb, var(--cbox-miss) 14%, transparent);
}

.cbox-btn .cbox-i {
    width: 14px;
    height: 14px;
    color: inherit;
}

.cbox-btn .cbox-i svg {
    width: 14px;
    height: 14px;
}

.cbox-btn.cbox-wide {
    width: 100%;
    min-height: var(--cb-h-md);
}

.cbox-btn[disabled] {
    opacity: 0.45;
    cursor: default;
}

.cbox-seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 7px;
    background: var(--g-sunken, rgba(127, 127, 127, 0.14));
}

.cbox-seg .cbox-btn {
    min-height: var(--cb-h-sm);
    border: 0;
    border-radius: calc(var(--cb-r) - 2px);
}

.cbox-seg .cbox-btn.is-on {
    background: var(--g-raised, rgba(255, 255, 255, 0.1));
    color: var(--g-text);
    box-shadow: 0 1px 3px -1px rgba(0, 0, 0, 0.4);
}

/* 新建那一排：四个形状 */
.cbox-new {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    padding: 2px 6px 8px;
}

.cbox-new .cbox-btn {
    flex-direction: column;
    gap: 3px;
    min-height: 46px;
    padding: 0 2px;
    font-size: 10px;
    white-space: nowrap;
    color: var(--g-text-dim);
}

.cbox-new .cbox-btn .cbox-i,
.cbox-new .cbox-btn .cbox-i svg {
    width: 18px;
    height: 18px;
}

.cbox-new .cbox-btn:hover {
    color: var(--cbox-tint);
    border-color: color-mix(in srgb, var(--cbox-tint) 45%, transparent);
}

/* ---------- 属性 ---------- */

.cbox-field {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 7px;
}

.cbox-label {
    flex: none;
    width: 46px;
    color: var(--g-text-dim);
}

.cbox-controls {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    min-width: 0;
}

/*
 * 数字格：和造型编辑器属性栏的数字框一个样（paint2 的 .p2-number）。整格都能左右拖着
 * 改值，所以整格给 ew-resize；进了编辑（聚焦）才换成文本光标。没有上下箭头。
 */
.cbox-num {
    display: flex;
    flex: 1 1 0;
    gap: 4px;
    align-items: center;
    min-width: 44px;
    height: var(--cb-h-md);
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--cb-r);
    background: var(--g-input, rgba(127, 127, 127, 0.12));
    cursor: ew-resize;
    touch-action: none;
    user-select: none;
    transition:
        border-color calc(130ms * var(--g-motion, 1)) ease,
        background calc(130ms * var(--g-motion, 1)) ease,
        box-shadow calc(130ms * var(--g-motion, 1)) ease;
}

.cbox-num:hover {
    border-color: var(--g-line, rgba(127, 127, 127, 0.28));
}

.cbox-num.is-scrub {
    border-color: var(--cbox-tint);
    background: color-mix(in srgb, var(--cbox-tint) 12%, var(--g-input, transparent));
}

.cbox-num:focus-within {
    cursor: text;
    background: var(--g-panel);
    border-color: var(--cbox-tint);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--cbox-tint) 22%, transparent);
}

.cbox-num-l,
.cbox-num-s {
    flex: none;
    font-size: 10.5px;
    color: var(--g-text-dim);
}

.cbox-num-in {
    flex: 1 1 0;
    min-width: 0;
    padding: 0;
    border: 0;
    outline: none;
    background: none;
    color: var(--g-text);
    font: inherit;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    cursor: inherit;
}

.cbox-slider {
    flex: 1;
    min-width: 0;
    accent-color: var(--cbox-tint);
}

.cbox-readout {
    flex: none;
    min-width: 26px;
    color: var(--g-text-dim);
    font-variant-numeric: tabular-nums;
}

/* ---------- 物理（右栏顶上那一节，见 body.js） ---------- */

/* 这一节在栏里排第一，标题上面不画线 */
.cbox-scroll > .cbox-body:first-child > .cbox-head:first-child {
    margin-top: 4px;
    padding-top: 2px;
    border-top: 0;
}

/* 类型那一排占满整行：这一节里最要紧的一个选择 */
.cbox-body-wide {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 2px 7px 6px;
}

.cbox-body-kind {
    display: flex;
    flex: 1;
}

.cbox-body-kind .cbox-btn {
    flex: 1;
    padding: 0 4px;
    white-space: nowrap;
}

/* 这一节的名字比形状那几行长（「单向平台」「前后遮挡」） */
.cbox-body-field .cbox-label {
    width: 58px;
}

.cbox-body-field .cbox-controls {
    flex-wrap: nowrap;
}

.cbox-body-field .cbox-num {
    min-width: 0;
}

/* 段选可以被挤窄（四个选项那几行），但不许把右栏撑出横向滚动条 */
.cbox-body-field .cbox-seg {
    flex: 0 1 auto;
    min-width: 0;
}

.cbox-body-field .cbox-seg .cbox-btn {
    flex: 1 1 auto;
    min-width: 0;
    padding: 0 6px;
    white-space: nowrap;
}

/* 没在这一层改过、跟着上一级的：值调灰（名字不动，还得看得清是哪一行） */
.cbox-body .is-inherit .cbox-num,
.cbox-body .is-inherit .cbox-seg,
.cbox-body .is-inherit .cbox-body-chips,
.cbox-body .is-inherit .cbox-body-text {
    opacity: 0.5;
}

/* 改过的行尾那个标记：是个按钮，点一下改回跟着上一级 */
.cbox-body-own {
    border: 0;
    font: inherit;
    font-size: 10px;
    cursor: pointer;
}

.cbox-body-own:hover {
    background: color-mix(in srgb, var(--cbox-tint) 30%, transparent);
}

.cbox-body-note {
    padding: 2px 8px 4px;
    color: var(--g-text-dim);
    font-size: var(--cb-fs-s);
}

.cbox-body-more {
    display: flex;
    align-items: center;
    gap: 6px;
    width: calc(100% - 14px);
    margin: 4px 7px 2px;
    padding: 5px 0;
    border: 0;
    background: none;
    color: var(--g-text-dim);
    font: inherit;
    font-size: var(--cb-fs-s);
    text-align: left;
    cursor: pointer;
}

.cbox-body-more:hover {
    color: var(--g-text);
}

.cbox-body-more .cbox-i,
.cbox-body-more .cbox-i svg {
    flex: none;
    width: 12px;
    height: 12px;
}

.cbox-body-more-t {
    flex: none;
    white-space: nowrap;
}

.cbox-body-sum {
    overflow: hidden;
    min-width: 0;
    margin-left: auto;
    opacity: 0.8;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 碰撞层那十六个小格 */
.cbox-body-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
}

.cbox-body-chips .cbox-btn {
    min-width: 22px;
    min-height: 20px;
    padding: 0 5px;
    font-size: 10px;
}

.cbox-body-text {
    flex: 1 1 0;
    min-width: 0;
    height: var(--cb-h-md);
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--cb-r);
    outline: none;
    background: var(--g-input, rgba(127, 127, 127, 0.12));
    color: var(--g-text);
    font: inherit;
}

.cbox-body-text:focus {
    border-color: var(--cbox-tint);
    background: var(--g-panel);
}

/* ---------- 覆盖检查 ---------- */

.cbox-cover {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin: 2px 6px 0;
    padding: 8px 9px;
    border-radius: 8px;
    background: var(--g-sunken, rgba(127, 127, 127, 0.1));
}

.cbox-meter {
    display: flex;
    align-items: center;
    gap: 7px;
}

.cbox-meter-l {
    flex: none;
    width: 38px;
    color: var(--g-text-dim);
}

.cbox-meter-n {
    flex: none;
    min-width: 30px;
    text-align: right;
    font-variant-numeric: tabular-nums;
}

.cbox-bar {
    position: relative;
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: rgba(127, 127, 127, 0.22);
    overflow: hidden;
}

.cbox-bar-fill {
    display: block;
    height: 100%;
    border-radius: 2px;
}

.cbox-busy {
    color: var(--g-text-dim);
}

/* ---------- 运行期那一句 ---------- */

.cbox-verdict {
    margin: 8px 6px 0;
    padding: 7px 9px;
    border-radius: 8px;
    border-left: 3px solid var(--g-text-dim);
    background: var(--g-sunken, rgba(127, 127, 127, 0.1));
    line-height: 1.5;
}

.cbox-verdict.is-ok {
    border-left-color: #3fd8a4;
}

.cbox-verdict.is-warn {
    border-left-color: var(--cbox-over);
}

.cbox-verdict b {
    display: block;
    margin-bottom: 2px;
    font-weight: 600;
}

.cbox-verdict span {
    color: var(--g-text-dim);
}

.cbox-empty {
    padding: 14px 10px;
    color: var(--g-text-dim);
    text-align: center;
    line-height: 1.6;
}

/* ==========================================================================
 * 窄了
 *
 * 档位按这一页自己的宽度分（full.js 量，写在 data-w 上）。照宽屏那四栏排，七百来宽的
 * 装配面板里画布只剩一百多像素，什么都画不了。
 *   md（< 1000）：两边栏各让一点。
 *   sm（< 820）：造型栏收起，点标题条上的造型名浮出来，盖在画布上；工具轨只留图标。
 *   xs（< 600）：属性栏也收起，标题条最右那颗开关。
 * 收起的栏还是同一块元素，只是挪出网格浮到画布上，内容和滚动位置都在。
 * ========================================================================== */

.cbox-pg {
    position: relative;
}

/* 画布里宿主那些层有自己的 z-index，关在这一格里，浮出来的栏才压得住 */
.cbox-pg-canvas {
    isolation: isolate;
}

.cbox-pg-switch,
.cbox-pg-props {
    display: none;
}

.cbox-pg[data-w='md'] {
    grid-template-columns: var(--rig-left, 184px) 56px minmax(0, 1fr) var(--rig-right, 244px);
}

.cbox-pg[data-w='sm'] {
    grid-template-columns: 48px minmax(0, 1fr) var(--rig-right, 244px);
    grid-template-areas:
        'head head head'
        'rail canvas right';
}

.cbox-pg[data-w='xs'] {
    grid-template-columns: 48px minmax(0, 1fr);
    grid-template-areas:
        'head head'
        'rail canvas';
}

.cbox-pg[data-w='sm'] .cbox-pg-head,
.cbox-pg[data-w='xs'] .cbox-pg-head {
    gap: 8px;
    padding: 0 8px 0 12px;
}

/* 工具轨只留图标，名字在悬停提示里 */
.cbox-pg[data-w='sm'] .cbox-pg-rail,
.cbox-pg[data-w='xs'] .cbox-pg-rail {
    padding: 8px 5px;
}

.cbox-pg[data-w='sm'] .cbox-pg-tool-n,
.cbox-pg[data-w='xs'] .cbox-pg-tool-n {
    display: none;
}

.cbox-pg[data-w='sm'] .cbox-btn.cbox-pg-tool,
.cbox-pg[data-w='xs'] .cbox-btn.cbox-pg-tool {
    min-height: 36px;
    padding: 0;
}

.cbox-pg[data-w='sm'] .cbox-btn.cbox-pg-tool.is-on::before,
.cbox-pg[data-w='xs'] .cbox-btn.cbox-pg-tool.is-on::before {
    left: -5px;
    top: 8px;
    bottom: 8px;
}

/* 造型名那枚药丸换成开关：还是写着现在这张，多一个图标和箭头 */
.cbox-pg[data-w='sm'] .cbox-pg-where,
.cbox-pg[data-w='xs'] .cbox-pg-where {
    display: none;
}

.cbox-pg[data-w='sm'] .cbox-pg-switch,
.cbox-pg[data-w='xs'] .cbox-pg-switch,
.cbox-pg[data-w='xs'] .cbox-pg-props {
    display: inline-flex;
}

.cbox-btn.cbox-pg-switch {
    gap: 5px;
    min-width: 0;
    max-width: 180px;
    height: var(--cb-h-sm);
    padding: 0 6px 0 8px;
    border-color: transparent;
    border-radius: 999px;
    background: var(--g-sunken, rgba(127, 127, 127, 0.14));
    color: var(--g-text-dim);
}

.cbox-btn.cbox-pg-switch:hover,
.cbox-btn.cbox-pg-switch.is-on {
    border-color: transparent;
    background: var(--g-hover, rgba(127, 127, 127, 0.2));
    color: var(--g-text);
}

.cbox-pg-switch-n {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.cbox-pg-switch .cbox-i,
.cbox-pg-switch .cbox-i svg {
    width: 13px;
    height: 13px;
}

.cbox-pg-caret {
    transition: transform calc(160ms * var(--g-motion, 1)) ease;
}

.cbox-pg-switch.is-on .cbox-pg-caret {
    transform: rotate(180deg);
}

.cbox-btn.cbox-ghost.cbox-pg-props {
    flex: none;
    width: var(--cb-h-md);
    height: var(--cb-h-md);
}

.cbox-btn.cbox-ghost.cbox-pg-props.is-on {
    background: color-mix(in srgb, var(--cbox-tint) 18%, transparent);
    color: var(--cbox-tint);
    opacity: 1;
}

/* 收起的栏：挪出网格，浮在画布上，从它那一侧滑进来 */
.cbox-pg[data-w='sm'] .cbox-pg-left,
.cbox-pg[data-w='xs'] .cbox-pg-left,
.cbox-pg[data-w='xs'] .cbox-pg-right {
    position: absolute;
    top: 42px;
    bottom: 0;
    z-index: 6;
    grid-area: auto;
    box-shadow: 0 18px 40px -18px rgba(0, 0, 0, 0.55);
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition:
        transform calc(180ms * var(--g-motion, 1)) ease,
        opacity calc(140ms * var(--g-motion, 1)) ease,
        visibility 0s linear calc(180ms * var(--g-motion, 1));
}

.cbox-pg[data-w='sm'] .cbox-pg-left,
.cbox-pg[data-w='xs'] .cbox-pg-left {
    left: 48px;
    width: min(236px, calc(100% - 48px));
    transform: translateX(-12px);
}

.cbox-pg[data-w='xs'] .cbox-pg-right {
    right: 0;
    width: min(276px, calc(100% - 48px));
    transform: translateX(12px);
}

.cbox-pg.is-left-open[data-w='sm'] .cbox-pg-left,
.cbox-pg.is-left-open[data-w='xs'] .cbox-pg-left,
.cbox-pg.is-right-open[data-w='xs'] .cbox-pg-right {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transform: none;
    transition:
        transform calc(180ms * var(--g-motion, 1)) ease,
        opacity calc(140ms * var(--g-motion, 1)) ease,
        visibility 0s;
}
`;

/** 插一份样式；已经有了就不动。 */
export const ensureStyle = () => {
    if (typeof document === 'undefined' || document.getElementById(ID)) {
        return;
    }
    const tag = document.createElement('style');
    tag.id = ID;
    tag.textContent = CSS;
    document.head.append(tag);
};
