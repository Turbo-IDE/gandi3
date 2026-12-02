/**
 * 碰撞页自己的字。
 *
 * 这一页是命令式画 DOM 的 js 文件，宿主的提取脚本不扫它，所以译文不进 `src/i18n/locales`，
 * 放在这里、用 `addMessages` 交给 i18n（和引擎扩展交自己那一半译文是同一条路）。
 * 写法照旧：**中文原文就是键**，画的地方包一层 `tr('原文')`，缺译文就退回中文。
 *
 * `tr` 先查这张表、再查宿主的语言包：同一个词在这一页和在别处可以不是一个说法
 * （这里的「分组」是一行尾巴上的小标记 Group，宿主的「分组」是菜单里的 Groups）。
 * 用户起的名字（造型名、形状名）不许送进来。
 */
import {addMessages, onLocaleChanged, te} from '@/i18n';

/** 语境分隔符（和 i18n/core.ts 一样）：`碰撞体` + 它 + `一件` 是单数那一条。 */
const C = '\u0004';

const EN = {
    /* 标题条、工具轨 */
    '碰撞箱': 'Hitboxes',
    '造型': 'Costumes',
    '属性': 'Properties',
    '选择': 'Select',
    '选区': 'Area',
    '方框': 'Box',
    '圆': 'Circle',
    '胶囊': 'Capsule',
    '多边形': 'Polygon',
    '点击选中碰撞箱，拖动手柄调整形状': 'Click a hitbox to select it, drag the handles to reshape',
    '框选需要包围的区域，然后使用右侧「一键套框」': 'Drag over the part to wrap, then use Auto Fit on the right',
    '在画布上拖动生成矩形': 'Drag on the canvas to draw a box',
    '从圆心向外拖动，拖动距离即为半径': 'Drag out from the center to set the radius',
    '拖动生成胶囊，短边决定半径': 'Drag to draw a capsule; the short side sets the radius',
    '逐个点击添加顶点，按 Enter 闭合': 'Click to add points, press Enter to close',
    '缩小': 'Zoom out',
    '放大': 'Zoom in',
    '适应': 'Fit',
    '缩放到完整显示当前造型': 'Zoom to fit the whole costume',

    /* 右栏：覆盖检查、一键套框、形状表 */
    '当前角色没有造型': 'This sprite has no costumes',
    '覆盖检查': 'Coverage',
    '只看形状': 'Shapes',
    '覆盖度': 'Coverage',
    '红色为造型未被覆盖的部分，橙色为形状超出造型的部分': 'Red: costume not covered. Orange: shape outside the costume',
    '未覆盖': 'Missed',
    '超出': 'Outside',
    '计算中…': 'Working…',
    '一键套框': 'Auto Fit',
    '清除选区': 'Clear Area',
    '仅包围所选区域': 'Wraps the selected area',
    '包围整张造型': 'Wraps the whole costume',
    '仅统计选区内的不透明像素': 'Only opaque pixels inside the area count',
    '如需仅包围局部，请先使用左侧选区工具框选': 'To wrap only a part, drag over it with the Area tool first',
    '矩形': 'Box',
    '圆形': 'Circle',
    '所选区域': 'the selected area',
    '整张造型': 'the whole costume',
    '生成包围{what}的{shape}：凸形状、顶点数少，判定开销更低': 'Fit a {shape} around {what}. Convex shapes with few points are cheaper to test',
    '分组「{name}」': 'Group “{name}”',
    '造型「{name}」': 'Costume “{name}”',
    '根目录': 'Root',
    '形状 · 共 {n} 件': 'Shapes · {n}',
    '新画的加到{where}': 'New shapes go to {where}',
    '分组的那几件这一组的造型都有；造型自己那几件只有这一张有。两边一起生效。': 'Group shapes apply to every costume in the group; a costume’s own shapes apply to that costume only. Both are active.',
    '尚未添加形状，运行时按造型的不透明像素判定': 'No shapes yet. Collisions use the costume’s opaque pixels',
    '碰撞体': 'Colliders',
    [`碰撞体${C}一件`]: 'Collider',
    '分组': 'Group',
    '这张': 'Costume',
    '这组': 'Group',
    '上一级': 'Parent',
    '这一组共用的': 'Shared by the group',
    '只有这张造型有的': 'This costume only',
    '：': ': ',
    '已停用，点击重新启用': 'Disabled. Click to enable',
    '停用这一项：不参与判定，但不会使整个角色退回逐像素': 'Disable this shape: it stops colliding, and the sprite stays on shapes',
    '删除这一项': 'Delete this shape',

    /* 右栏：选中那一件 */
    '位置': 'Position',
    '半径': 'Radius',
    '横': 'X',
    '纵': 'Y',
    '横向半径': 'Horizontal radius',
    '纵向半径': 'Vertical radius',
    '角度': 'Angle',
    '尺寸': 'Size',
    '宽': 'Width',
    '高': 'Height',
    [`顶点${C}多边形`]: 'Points',
    '{n} 个': '{n}',
    '（少于三个，该项无效）': ' (needs at least 3)',
    '只检测': 'Sensor',
    '关': 'Off',
    '开': 'On',
    '仅上报接触，不产生碰撞反应': 'Reports contact without blocking',
    '简化': 'Simplify',
    '数越大顶点越少、轮廓越粗': 'Higher means fewer points and a rougher outline',
    '生成中…': 'Tracing…',
    '按轮廓重新生成': 'Retrace Outline',
    '按轮廓生成多边形': 'Trace Outline',
    '沿当前造型的不透明区域生成多边形，互不相连的区域各生成一项': 'Traces the opaque parts of this costume into polygons, one per separate part',

    /* 右栏顶上「物理」一节的壳（行名是物理扩展交的） */
    '更多': 'More',
    '改「{name}」的{what}': 'Edit {what} of “{name}”',
    '只有{mine}是这个值，点一下改回跟着{above}': 'Overridden here. Click to inherit again',
    '灰的跟着{above}，改过的只归{mine}': 'Gray rows are inherited',
    '没改的行跟着{above}走；改过的行尾有「{mine}」，点一下改回去': 'Unchanged rows follow the level above. Changed rows get a tag: click it to inherit again',
    '{mine}改了 {n} 项': '{n} overridden',

    /* 状态条那一句、碰撞体一节、工具 */
    '尚未添加碰撞体，按造型的不透明像素判定': 'No colliders yet. Collisions use the costume’s opaque pixels',
    '形状为「按造型轮廓」，整个角色退回逐像素判定': 'A shape is set to Costume Outline, so the whole sprite falls back to per-pixel',
    '顶点少于三个，或自相交、无法分解为凸多边形': 'Fewer than three points, or it crosses itself',
    '宽或高为 0': 'Width or height is 0',
    '第 {n} 件': 'Shape {n}',
    '、': ', ',
    ' 等': ' and more',
    '；': '; ',
    '；作品中还有 {n} 个角色未配置碰撞体（{names}{etc}），与其判定时仍按逐像素': '; {n, plural, one {# sprite has} other {# sprites have}} no colliders ({names}{etc}) and still collide per pixel',
    '；该角色被非等比拉伸，圆和胶囊需按椭圆处理，大量重叠时开销更高（等比缩放无此开销）': '; this sprite is stretched unevenly, so circles and capsules are tested as ellipses, which costs more',
    '{n} 个形状': '{n, plural, one {# shape} other {# shapes}}',
    '「碰到角色?」按这些形状判定': '“touching sprite?” uses these shapes',
    '「{name}」{why}': '“{name}”: {why}',
    '。其余手动绘制的形状一并失效': '. The other shapes are ignored too',
    '退回逐像素': 'Back to per pixel',
    '逐像素': 'Per pixel',
    '按造型的不透明像素判定': 'Collisions use the costume’s opaque pixels',
    '没有碰撞体': 'No colliders',
    '该物体尚未配置碰撞体': 'This object has no colliders yet',
    '{n} 个形状没生效': '{n, plural, one {# shape} other {# shapes}} ignored',
    '按造型轮廓': 'Costume Outline',
    '其中 {n} 项为「按造型轮廓」，整个角色退回逐像素判定': '{n} set to Costume Outline, so the whole sprite falls back to per-pixel',
    '这些形状会同步至物理引擎': 'These shapes are sent to the physics engine',
    '按轮廓生成碰撞体': 'Trace colliders',
    '形状': 'Shape',
    '中心': 'Center',
    '不足三个顶点': 'Fewer than three points',
    '轮廓自己缠在一起了': 'The outline crosses itself',
    '只报接触，不碰撞': 'Reports contact without blocking',
    '拖动生成矩形 · 单击放置默认尺寸 · Shift 单击绘制多边形 · Enter 完成': 'Drag to draw a box · Click for the default size · Shift-click to draw a polygon · Enter to finish',
    '拖动框选需要包围的区域 · 然后使用右侧「一键套框」': 'Drag over the part to wrap · then use Auto Fit on the right'
};

addMessages('en', EN);

/** 这一页的一句话，翻译过的。语境写法同 `t()`：`tr('碰撞体', {_: '一件'})`。 */
export const tr = (text, params) => te(text, params);

/** 换了语言叫一声（这一页是命令式画的，得自己重画）。返回取消订阅的函数。 */
export const onLanguage = fn => onLocaleChanged(fn);
