/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2012 Google Inc.
 * https://developers.google.com/blockly/
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @fileoverview Text input field.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.FieldTextInput');

goog.require('Blockly.BlockSvg.render');
goog.require('Blockly.DropDownDiv');
goog.require('Blockly.Colours');
goog.require('Blockly.Xml');
goog.require('Blockly.Field');
goog.require('Blockly.Msg');
goog.require('Blockly.scratchBlocksUtils');
goog.require('Blockly.utils');
goog.require('goog.ui.LabelInput');
goog.require('goog.asserts');
goog.require('goog.dom');
goog.require('goog.dom.TagName');
goog.require('goog.userAgent');
goog.require('goog.string');

/**
 * Class for an editable text field.
 * @param {string} text The initial content of the field.
 * @param {Function=} opt_validator An optional function that is called
 *     to validate any constraints on what the user entered.  Takes the new
 *     text as an argument and returns either the accepted text, a replacement
 *     text, or null to abort the change.
 * @param {RegExp=} opt_restrictor An optional regular expression to restrict
 *     typed text to. Text that doesn't match the restrictor will never show
 *     in the text field.
 * @param {?boolean} verify_when_blur Verify when the input box loses focus
 * @extends {Blockly.Field}
 * @constructor
 */
Blockly.FieldTextInput = function(text, opt_validator, opt_restrictor, verify_when_blur) {
  Blockly.FieldTextInput.superClass_.constructor.call(this, text,
      opt_validator);
  this.setRestrictor(opt_restrictor);
  this.addArgType('text');
  this.verify_when_blur_ = verify_when_blur;
};
goog.inherits(Blockly.FieldTextInput, Blockly.Field);

Blockly.FieldTextInput.DROP_DOWN_CODE = [
  'operator_add',
  'operator_subtract',
  'operator_multiply',
  'operator_divide',
  'operator_random',
  'data_variable',
  'data_listcontents',
  'data_itemoflist',
  'data_itemnumoflist',
  'data_lengthoflist',
  'operator_mod',
  'operator_round',
  'operator_mathop',
  'operator_length',
  'xposition',
  'yposition',
  'direction',
  'costumenumbername',
  'backdropnumbername',
  'size',
  'volume',
  'sensing_distanceto',
  'sensing_mousex',
  'sensing_mousey',
  'loudness',
  'timer',
  'of',
  'current',
  'sensing_dayssince2000',
  'sensing_username',
  'operator_join',
  'operator_letter_of'
];

Blockly.FieldTextInput.HIGHLIGHT_INDEX = -1;
/**
 * Construct a FieldTextInput from a JSON arg object,
 * dereferencing any string table references.
 * @param {!Object} options A JSON object with options (text, class, and
 *                          spellcheck).
 * @returns {!Blockly.FieldTextInput} The new field instance.
 * @package
 * @nocollapse
 */
Blockly.FieldTextInput.fromJson = function(options) {
  // Default to empty string instead of "undefined" in FieldTextInput
  // https://github.com/TurboWarp/extensions/issues/51
  var text = Blockly.utils.replaceMessageReferences(options['text']) || '';
  var field = new Blockly.FieldTextInput(text, options['class']);
  if (typeof options['spellcheck'] === 'boolean') {
    field.setSpellcheck(options['spellcheck']);
  }
  return field;
};

/**
 * Length of animations in seconds.
 */
Blockly.FieldTextInput.ANIMATION_TIME = 0.25;

/**
 * Padding to use for text measurement for the field during editing, in px.
 */
Blockly.FieldTextInput.TEXT_MEASURE_PADDING_MAGIC = 45;

/**
 * The HTML input element for the user to type, or null if no FieldTextInput
 * editor is currently open.
 * @type {HTMLInputElement}
 * @private
 */
Blockly.FieldTextInput.htmlInput_ = null;

/**
 * The dropdown element for the user to select a field
 * @type {HTMLElement}
 * @private
 */
Blockly.FieldTextInput.menuInput_ = null;

/**
 * Mouse cursor style when over the hotspot that initiates the editor.
 */
Blockly.FieldTextInput.prototype.CURSOR = 'text';

/**
 * Allow browser to spellcheck this field.
 * @private
 */
Blockly.FieldTextInput.prototype.spellcheck_ = true;

// CCW: This is a hack to make sure that the text input field is always has prefix in global procedures
Blockly.FieldTextInput.prototype.prefix = '';

/**
 * 纯文本框参与超长截断，见 field.js 的 MAX_DISPLAY_WIDTH。
 *
 * 派生出去的那几个（数字、角度、音符、带下拉的文本、白板音符）在各自的文件里关
 * 掉了 —— `goog.inherits` 会把这个标记原样带下去，不显式关就会漏过去。
 * @type {boolean}
 */
Blockly.FieldTextInput.prototype.TRUNCATE_LONG_TEXT = true;

/**
 * 纯文本框的编辑器允许换行（Shift+Enter / Ctrl+Enter）。同上，派生类要显式关。
 * @type {boolean}
 */
Blockly.FieldTextInput.prototype.MULTILINE_EDIT = true;

/* 两个总闸 ---------------------------------------------------------------- */

/**
 * 积木输入框允不允许换行。
 *
 * 关掉之后编辑器退回单行 input：Shift+Enter 不再换行，长文本也不会展开成面板
 * （面板本来就只在多行编辑器上开，见 shouldOpenPanel_）。
 *
 * 默认关。这两样东西是宿主决定要不要给的 —— 换行会让「回车 = 确认」这个习惯变成
 * 「回车 = 换行」，展开面板更是整个编辑体验的改变，不该在用户没要求时自己冒出来。
 * gandi3 那边由「积木输入框增强」插件打开（见 gandi3-plugin 仓库）。
 *
 * 跟 showDropdownSearchable* 那两个开关是同一个路子：能力放在库里，开不开由外面定。
 * @type {boolean}
 */
Blockly.multilineBlockInput = false;

/**
 * 长文本要不要展开成编辑面板。
 *
 * 单独一个开关而不是跟着换行走：有人想要换行但不想要面板弹出来 —— 面板是个不小的
 * 界面，遮住的东西比一个内联输入框多得多。
 *
 * 只在 multilineBlockInput 也开着时有意义。
 * @type {boolean}
 */
Blockly.expandableBlockInput = false;

/**
 * 多行编辑器里一行占多高，像素（未缩放）。
 *
 * 12pt 的字（16px）配 20px 行高，和 FIELD_HEIGHT_MAX_EDIT(32) 一减正好上下各留
 * 6px —— 所以一行时的总高仍然是 32，和原来那个单行 input 分毫不差。
 * @const
 */
Blockly.FieldTextInput.EDIT_LINE_HEIGHT = 20;

/**
 * 多行编辑器最多长到几行，再多就在里面滚动。
 * @const
 */
Blockly.FieldTextInput.EDIT_MAX_LINES = 8;

/**
 * 长文本编辑器的最小宽度，像素（未缩放）。
 *
 * 字段被截断之后积木变窄了，编辑器要是还贴着字段算宽度，编辑长文本就更难受 ——
 * 所以长文本走另一套：不小于这个数，按内容长到画布可视宽度的一半为止。
 * @const
 */
Blockly.FieldTextInput.LONG_EDIT_MIN_WIDTH = 180;

/**
 * 编辑器离窗口边缘至少留多少，像素。
 * @const
 */
Blockly.FieldTextInput.EDIT_VIEWPORT_MARGIN = 4;

/* 长文本展开编辑面板 ------------------------------------------------------- */

/*
 * 长文本本来就不是内联内容。
 *
 * 内联编辑器不折行时是一条读不了也改不了的长丝带；折行又会让高度跟着内容涨，撑出
 * 一个盖住整块积木的大白框。两条路都不通，因为「高度跟着内容走」这件事本身就是错
 * 的。面板有自己的尺寸，所以它可以正常软折行：高度不涨，一个 `\n` 也终于有了意义
 * —— 软折行之下的换行是看得见的段落分隔。
 *
 * 落在 WidgetDiv 而不是 DropDownDiv 上，理由有三条：
 *
 *   1. 「内联 → 面板」要的是同一个 <textarea> 从药丸长成面板。把一个已经聚焦的元
 *      素挪到另一个容器下面，Chrome 会让它失焦、选区一起没；而这个 textarea 本来
 *      就装在 WidgetDiv 里，在它旁边加头尾、把 div 的几何量动画到目标值，就是一次
 *      真正的形变，光标一帧都没丢。
 *   2. DropDownDiv 每次 show 都从锚点重算位置、用 transform 做动画，没有「用户拖
 *      过、尺寸要记住」这个概念，要支持拖动调整得把它的定位模型整个重写。
 *   3. 外点提交、缩放/滚动时收起、多工作区共存，WidgetDiv 已经全都有了
 *      （Blockly.hideChaff → WidgetDiv.hide，滚轮和缩放各自也 hide）。
 *
 * 代价是遮挡避让要自己算：DropDownDiv 的上/下回退总是把自己居中在锚点上，没有
 * 「侧边」这一档，也不保证不压住积木。见 panelRect_。
 */

/**
 * 面板的默认宽高，像素。用户拖过之后以记住的尺寸为准。
 * @const
 */
Blockly.FieldTextInput.PANEL_WIDTH = 520;

/**
 * @const
 * @see Blockly.FieldTextInput.PANEL_WIDTH
 */
Blockly.FieldTextInput.PANEL_HEIGHT = 300;

/**
 * 面板最小宽度，再拖就不动了，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_MIN_WIDTH = 300;

/**
 * 面板最小高度，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_MIN_HEIGHT = 150;

/**
 * 头部（积木名 · 参数名）的高度，像素。
 *
 * 28 而不是原来的 34：头部只装一行小字和两个图标按钮，34 高的一整条积木色在面板顶上
 * 是一大片空色块，压下来之后重心才回到内容上。
 * @const
 */
Blockly.FieldTextInput.PANEL_HEADER_HEIGHT = 28;

/**
 * 底部状态栏的高度，像素。
 *
 * 「行 3 : 列 12 · 5 行 · 128 字」和快捷键提示挤在同一条里，各占一头。提示原来自己
 * 白占一整行，长内容里那是实打实的可视高度。
 * @const
 */
Blockly.FieldTextInput.PANEL_STATUS_HEIGHT = 26;

/**
 * 面板外框的圆角，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_RADIUS = 10;

/**
 * 查找栏的高度，像素。关着的时候是 0，滑出来才有。
 * @const
 */
Blockly.FieldTextInput.PANEL_SEARCH_HEIGHT = 32;

/**
 * 内容区左右的留白，像素。原来是 10，文字几乎贴着左边，读长文本很累。
 * @const
 */
Blockly.FieldTextInput.PANEL_PADDING_X = 14;

/**
 * 内容区上下的留白，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_PADDING_Y = 10;

/**
 * 行号栏的最小宽度，像素。位数多了按位数加宽。
 * @const
 */
Blockly.FieldTextInput.PANEL_GUTTER_MIN = 34;

/**
 * 最大化时离工作区可视区四边留多少，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_MAX_INSET = 24;

/**
 * 背板最多铺多少行。
 *
 * 行号和查找高亮都靠一块和 textarea 同字体同宽度的背板（见 updateMirror_）。它每次
 * 输入都要重建，行数太多就不值得了 —— 超过这个数就只保留纯文本编辑，不画行号也不
 * 高亮，免得一个几万行的粘贴把编辑器卡死。
 * @const
 */
Blockly.FieldTextInput.PANEL_MAX_MIRROR_LINES = 1200;

/**
 * 内容像代码时用的等宽字体栈。
 * @const
 */
Blockly.FieldTextInput.PANEL_MONO_FONT = 'ui-monospace, SFMono-Regular, ' +
    'Menlo, Consolas, "Liberation Mono", "Courier New", monospace';

/**
 * 面板和它所属的那块积木之间至少留多少，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_GAP = 10;

/**
 * 面板离视口边缘至少留多少，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_MARGIN = 8;

/**
 * 右下角那个拖动把手的边长，像素。
 * @const
 */
Blockly.FieldTextInput.PANEL_RESIZER_SIZE = 20;

/**
 * 四条边上拖动带的厚度，像素（上边另见 PANEL_TOP_GRIP）。
 * @const
 */
Blockly.FieldTextInput.PANEL_EDGE_GRIP = 7;

/**
 * 上边那条拖动带的厚度，像素。它压在头部上，头部右端是按钮，所以薄。
 * @const
 */
Blockly.FieldTextInput.PANEL_TOP_GRIP = 4;

/**
 * 面板的拖动带：四条边和四个角。名字里带 n / s / w / e 就是哪条边跟着指针走。
 * @const
 */
Blockly.FieldTextInput.PANEL_GRIP_AXES = ['e', 'w', 's', 'n', 'se', 'sw', 'ne', 'nw'];

/**
 * 面板内容区的行高，像素。
 *
 * 字号仍然是内联编辑器那个 12pt(16px)，一个像素都不能改 —— 「内联长成面板」那段形
 * 变靠的是内容一次都不重排，字号一变，升级的瞬间整段字会跳一下大小。所以留白只往
 * 行高上加：26/16 ≈ 1.6。
 * @const
 */
Blockly.FieldTextInput.PANEL_LINE_HEIGHT = 26;

/**
 * 一行文字宽到多少就该开面板（未缩放的像素，按字段自己的字体量）。
 *
 * 是个**常量**，这很重要：开不开面板只由内容决定，同一段文字在任何缩放、任何窗口宽
 * 度下都必须给出同一个答案。520 大约是 32 个汉字或 70 个西文字符 —— 再长的一行，内
 * 联那个横向滚动的框就已经读不了也改不了了。
 * @const
 */
Blockly.FieldTextInput.PANEL_TEXT_WIDTH = 520;

/**
 * 输入之后隔多久才判断要不要升级成面板，毫秒。
 *
 * 判据要量一次文本宽度，连着打字时每一下都量是白费。等手停下来那一瞬间再升级，观感
 * 上也比打到一半忽然长出一个面板稳。
 * @const
 */
Blockly.FieldTextInput.PANEL_UPGRADE_DELAY = 90;

/**
 * 展开动画的时长，秒。
 * @const
 */
Blockly.FieldTextInput.PANEL_ANIMATION_TIME = 0.22;

/**
 * 收起动画的时长，秒。
 *
 * 必须短于 ANIMATION_TIME —— WidgetDiv 就是等那么久才把 DOM 拆掉的，超了就会被拆到
 * 一半。
 * @const
 */
Blockly.FieldTextInput.PANEL_CLOSE_TIME = 0.2;

/**
 * 展开动画的缓动。ease-out：起步快、落位稳，看起来是「长出来」而不是「飘」。
 * @const
 */
Blockly.FieldTextInput.PANEL_EASING = 'cubic-bezier(0.2, 0.8, 0.3, 1)';

/**
 * 收起动画的缓动。
 *
 * 收起不能用展开那条 ease-out：它把大半个行程挤在头 60ms 里，展开时这叫干脆，收起时
 * 就成了「啪」地消失 —— 实测 61ms 时不透明度已经只剩 0.26，人眼根本没看见它缩回去。
 * 换成两头慢中间快，再让淡出比形变晚一点开始，收起才看得清是「缩回那个格子里」。
 * @const
 */
Blockly.FieldTextInput.PANEL_CLOSE_EASING = 'cubic-bezier(0.4, 0.02, 0.5, 1)';

/**
 * 面板尺寸记在 localStorage 的哪个键下。
 *
 * 这是用户偏好，不是作品的一部分 —— 写进积木的话，一个人把面板拖大了，作品传给别
 * 人也会跟着变大。
 * @const
 */
Blockly.FieldTextInput.PANEL_SIZE_KEY = 'gandi.fieldEditor.panelSize';

/**
 * 现在这个字段是不是开着面板。
 * @type {boolean}
 * @private
 */
Blockly.FieldTextInput.prototype.panelMode_ = false;

/**
 * 面板打开的那一刻字段的值。
 *
 * 面板期间每敲一个键都会**静默**改 text_（Events 关掉），提交时再把 text_ 拨回这个
 * 值、正常 setText 一次 —— Blockly 的撤销栈上就只留下「这次编辑」一条，而不是一键
 * 一条。面板里的 Ctrl+Z 走 textarea 自己的原生撤销栈（逐词逐段，浏览器已经做好了），
 * 两边各归各的。
 * @type {?string}
 * @private
 */
Blockly.FieldTextInput.prototype.panelOldText_ = null;

/**
 * 包着多行编辑器的那层容器。展开面板之后它就是行号栏 + 背板 + textarea 唯一的滚动条。
 * @type {Element}
 * @private
 */
Blockly.FieldTextInput.prototype.editorScroll_ = null;

/**
 * 一段文本看着像不像代码。
 *
 * 用户往字段里塞的多半是 HTML 或 JSON，这种内容用比例字体读缩进和括号是灾难。命中
 * 任何一条就默认切等宽，头部那个 M 按钮可以手动翻回来。
 *
 * @param {string} text 要判断的文本。
 * @return {boolean} 像代码返回 true。
 * @private
 */
Blockly.FieldTextInput.looksLikeCode_ = function(text) {
  if (!text) {
    return false;
  }
  return /<\/?[a-zA-Z][\w:-]*(\s[^<>]*)?\/?>/.test(text) ||  // 标签
      /^\s*[[{][\s\S]*[\]}]\s*$/.test(text) ||               // 整段 JSON
      /"[^"]*"\s*:/.test(text) ||                            // JSON 的键
      /[;{}]\s*(\n|$)/.test(text) ||                         // 语句结尾 / 花括号
      /^[ \t]{2,}\S/m.test(text) ||                          // 缩进
      /(function|const|let|var|=>|===|#include|def )/.test(text);
};

/**
 * 把 #RRGGBB 拆成 rgb 三元组。
 * @param {string} hex 颜色。
 * @return {!Array.<number>} [r, g, b]；认不出来时返回中灰。
 * @private
 */
Blockly.FieldTextInput.parseHex_ = function(hex) {
  var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex));
  if (!m) {
    return [128, 128, 128];
  }
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
};

/**
 * 把一个颜色朝白色提亮一点，用来做头部那道细渐变。
 * @param {string} hex 颜色。
 * @param {number} amount 0 到 1，越大越白。
 * @return {string} rgb() 字符串。
 * @private
 */
Blockly.FieldTextInput.lighten_ = function(hex, amount) {
  var c = Blockly.FieldTextInput.parseHex_(hex);
  var mix = function(v) {
    return Math.round(v + (255 - v) * amount);
  };
  return 'rgb(' + mix(c[0]) + ',' + mix(c[1]) + ',' + mix(c[2]) + ')';
};

/**
 * 给一个颜色加上透明度。
 * @param {string} hex 颜色。
 * @param {number} alpha 透明度。
 * @return {string} rgba() 字符串。
 * @private
 */
Blockly.FieldTextInput.alpha_ = function(hex, alpha) {
  var c = Blockly.FieldTextInput.parseHex_(hex);
  return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + alpha + ')';
};

/**
 * 用户要求少动画时，所有过渡都直接跳到终点。
 * @return {boolean} 该关掉动画返回 true。
 * @private
 */
Blockly.FieldTextInput.reducedMotion_ = function() {
  return !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
};

/**
 * 把一组宽高收进合法范围：不小于最小值，也不大于视口装得下的部分。
 * @param {number} w 宽。
 * @param {number} h 高。
 * @return {!Object} 收好的 {w, h}。
 * @private
 */
Blockly.FieldTextInput.clampPanelSize_ = function(w, h) {
  var margin = Blockly.FieldTextInput.PANEL_MARGIN;
  var maxW = document.documentElement.clientWidth - 2 * margin;
  var maxH = document.documentElement.clientHeight - 2 * margin;
  return {
    w: Math.max(Math.min(w, maxW), Math.min(
        Blockly.FieldTextInput.PANEL_MIN_WIDTH, maxW)),
    h: Math.max(Math.min(h, maxH), Math.min(
        Blockly.FieldTextInput.PANEL_MIN_HEIGHT, maxH))
  };
};

/**
 * 读回上次记住的面板尺寸。
 * @return {!Object} {w, h}。
 * @private
 */
Blockly.FieldTextInput.readPanelSize_ = function() {
  var w = Blockly.FieldTextInput.PANEL_WIDTH;
  var h = Blockly.FieldTextInput.PANEL_HEIGHT;
  try {
    var saved = JSON.parse(
        window.localStorage.getItem(Blockly.FieldTextInput.PANEL_SIZE_KEY));
    if (saved && saved.w > 0 && saved.h > 0) {
      w = saved.w;
      h = saved.h;
    }
  } catch (e) {
    // 无痕模式、被禁用的第三方存储、跨域 iframe 里读 localStorage 都会抛。
    // 拿不到就用默认尺寸，不该因为一个偏好读不出来就开不了面板。
    w = Blockly.FieldTextInput.PANEL_WIDTH;
    h = Blockly.FieldTextInput.PANEL_HEIGHT;
  }
  return Blockly.FieldTextInput.clampPanelSize_(w, h);
};

/**
 * 记住用户拖出来的面板尺寸。
 * @param {number} w 宽。
 * @param {number} h 高。
 * @private
 */
Blockly.FieldTextInput.writePanelSize_ = function(w, h) {
  try {
    window.localStorage.setItem(Blockly.FieldTextInput.PANEL_SIZE_KEY,
        JSON.stringify({w: Math.round(w), h: Math.round(h)}));
  } catch (e) {
    // 存不进去只是下次回到默认尺寸，不值得打断编辑。
    return;
  }
};

/**
 * 面板挂在哪块积木上。
 *
 * 字段通常长在影子块里（`说 [内容]` 的那个 `text` 影子），而用户眼里「这一块」是外
 * 面那条语句，高亮和避让都该按它来。
 * @return {Blockly.BlockSvg} 拿来定位和高亮的积木。
 * @private
 */
Blockly.FieldTextInput.prototype.panelBlock_ = function() {
  var block = this.sourceBlock_;
  if (block && block.isShadow() && block.getParent()) {
    return block.getParent();
  }
  return block;
};

/**
 * 头部那行字：积木名和参数名。
 *
 * 积木自己没有「名字」这个属性，只有一串标签字段和一串输入。所以积木名就是把所有标
 * 签按顺序拼起来 —— 「说」「第 个字符：」「在 秒内滑行到 x: y:」，人一眼就知道是哪
 * 块。试过按输入的位置把标签拆成「积木名 + 参数名」，中文积木上拆出来的东西很难看
 * （`第 %1 个字符：%2` 会拆成「第」和「个字符：」），不如不拆。
 *
 * 参数名只在**真有名字**的时候才显示：自制积木的参数是用户自己起的名字，直接用。内
 * 置积木的参数没有名字，退而给一个位置（「第 2 个参数」）—— 只有在这块积木有不止一
 * 个参数、说不清在编哪一个的时候才需要。
 *
 * @return {!Object} {block: string, arg: string}。
 * @private
 */
Blockly.FieldTextInput.prototype.panelHeadings_ = function() {
  var owner = this.panelBlock_();
  var result = {block: '', arg: ''};
  if (!owner || !owner.inputList) {
    return result;
  }
  var host = this.sourceBlock_;
  var labels = [];
  var slot = -1;
  var slots = 0;
  for (var i = 0, input; input = owner.inputList[i]; i++) {
    for (var j = 0, field; field = input.fieldRow[j]; j++) {
      // 标签就是「不可编辑又有字」的字段。不用 instanceof 是为了不给这个文件添一条
      // 新的 goog.require —— 未压缩加载器的依赖清单是构建生成的，这里加了那边就对
      // 不上了。
      var text = (!field.EDITABLE && field.getText) ?
          String(field.getText()).trim() : '';
      if (text && text !== Blockly.Field.NBSP) {
        labels.push(text);
      }
    }
    if (input.connection) {
      slots++;
      if (input.connection.targetBlock() === host) {
        slot = slots;
        if (owner.displayNames_ && owner.argumentIds_) {
          var index = owner.argumentIds_.indexOf(input.name);
          if (index >= 0 && owner.displayNames_[index]) {
            result.arg = String(owner.displayNames_[index]);
          }
        }
      }
    }
  }
  result.block = labels.join(' ') || owner.type || '';
  if (!result.arg && slot > 0 && slots > 1) {
    result.arg = (Blockly.Msg.FIELD_PANEL_NTH_ARG || '第 %1 个参数')
        .replace('%1', String(slot));
  }
  return result;
};

/**
 * 内联编辑器最宽画到多少（未缩放的像素）。
 *
 * 这是个**画多大**的上限，不是「开不开面板」的判据 —— 后者只看内容（见
 * PANEL_TEXT_WIDTH）。所以这里跟着缩放走是对的：不管工作区缩到多少，内联编辑器画在
 * 屏幕上都是差不多半个画布宽，不会缩放一小就铺满整个屏幕。
 * @param {number} scale 工作区缩放。
 * @return {number} 上限。
 * @private
 */
Blockly.FieldTextInput.prototype.inlineMaxWidth_ = function(scale) {
  var viewWidth = 0;
  if (this.workspace_ && this.workspace_.getMetrics) {
    var metrics = this.workspace_.getMetrics();
    viewWidth = metrics && metrics.viewWidth;
  }
  if (!viewWidth) {
    viewWidth = document.documentElement.clientWidth;
  }
  return Math.min(Blockly.BlockSvg.FIELD_WIDTH_MAX_EDIT,
      (viewWidth / 2) / scale);
};

/**
 * 点开这个字段该不该开面板。
 *
 * 两种情况算「内联表示不了」：值里有换行（一行的框装不下多行），或者这一行画出来比
 * PANEL_TEXT_WIDTH 还长（那时候框已经顶到上限，剩下的字只能横着滚，读不了也改不
 * 了）。别的都还是内联，一个像素都不变。
 *
 * **只看内容。** 判据里不许出现工作区缩放，也不许出现字段在屏幕上的像素宽度：同一段
 * 文字在 0.25 倍和 2 倍下必须给出同一个答案。缩放只该影响面板画多大、摆在哪儿 ——
 * 以前这里拿「半个画布宽 ÷ scale」当上限，缩小工作区时上限被放大好几倍，同一段长文
 * 本在 0.5 倍下就不开面板了。
 *
 * 宽度用 `Blockly.Field.getTextWidth` 量 —— 它按字段真正的字体来算，和积木上截断
 * 用的是同一套度量，不会出现「积木说画得下、编辑器说画不下」。
 *
 * @return {boolean} 该开面板返回 true。
 * @private
 */
Blockly.FieldTextInput.prototype.shouldOpenPanel_ = function() {
  // 面板有自己的总闸：可以只要换行、不要面板。
  if (!Blockly.expandableBlockInput) {
    return false;
  }
  if (!this.isMultilineEditor_ || !this.sourceBlock_) {
    return false;
  }
  var value = String(Blockly.FieldTextInput.htmlInput_.value);
  if (!value) {
    return false;
  }
  if (value.indexOf('\n') !== -1) {
    return true;
  }
  return Blockly.Field.getTextWidth(value, this.className_) >
      Blockly.FieldTextInput.PANEL_TEXT_WIDTH;
};

/**
 * 输入过程中检查要不要就地升级成面板。
 *
 * 「新建积木、点进去、打一大段」是最常见的一条路，而开面板的判断以前只在 showEditor_
 * 那一刻做过一次 —— 打成什么样都不会升级。这里在输入之后补上这个判断。
 *
 * 只升不降：编到一半框忽然缩回内联比不展开更吓人。
 *
 * 去抖是因为判据要量一次文本宽度，不该每敲一个键都量；连着打字时只在停下来那一下量。
 * @private
 */
Blockly.FieldTextInput.prototype.maybeUpgradeToPanel_ = function() {
  if (this.panelMode_ || !this.isMultilineEditor_ ||
      !Blockly.FieldTextInput.htmlInput_) {
    return;
  }
  if (this.panelUpgradeTimer_) {
    window.clearTimeout(this.panelUpgradeTimer_);
  }
  var self = this;
  this.panelUpgradeTimer_ = window.setTimeout(function() {
    self.panelUpgradeTimer_ = null;
    if (self.panelMode_ || !Blockly.FieldTextInput.htmlInput_ ||
        Blockly.WidgetDiv.owner_ !== self || !self.shouldOpenPanel_()) {
      return;
    }
    /*
     * 形变的起点是药丸**此刻**画在屏幕上的样子。这一下是在输入停下之后跑的，内联
     * 编辑器早已按新内容重排完，所以现量到的就是用户正看着的那个框。
     */
    self.openPanel_(true, Blockly.WidgetDiv.DIV.getBoundingClientRect());
  }, Blockly.FieldTextInput.PANEL_UPGRADE_DELAY);
};

/**
 * 字段自己画在页面上的那个矩形，展开 / 收起动画的起点和终点。
 *
 * 位置和尺寸都要 —— 面板是从这个格子里**长出来**的，只有原点没有尺寸的话，动画看起
 * 来是「在字段附近放大」而不是「从这个格子里长出来」。
 *
 * 尺寸用字段自己的 `size_` 乘缩放算，不问 `getBoundingClientRect`：字段的文字画在工
 * 作区共享的文字层上，量包围盒只量得到下拉箭头那一小块。
 *
 * @return {Object} {x, y, w, h, r}，页面坐标 + 圆角；积木没了返回 null。
 * @private
 */
Blockly.FieldTextInput.prototype.fieldRect_ = function() {
  if (!this.sourceBlock_ || !this.sourceBlock_.workspace || !this.fieldGroup_) {
    return null;
  }
  var scale = this.sourceBlock_.workspace.scale;
  var xy = this.getAbsoluteXY_();
  var size = this.getSize();
  return {
    x: xy.x, y: xy.y,
    w: Math.max(2, size.width * scale),
    h: Math.max(2, size.height * scale),
    r: this.getBorderRadius() * scale
  };
};

/**
 * 窗口大小变了：面板自己重新摆一次，不走 WidgetDiv 那套按字段定位的路。
 * @return {boolean} 自己处理了返回 true。
 * @private
 */
Blockly.FieldTextInput.prototype.repositionWidget_ = function() {
  if (!this.panelMode_ || !this.panelSize_) {
    // 内联输入槽在窗口 resize（如移动端软键盘弹出）时直接走 resizeEditor_ 重新定位并避让可视区（#575）。
    if (Blockly.FieldTextInput.htmlInput_ && this.sourceBlock_) {
      this.resizeEditor_();
      return true;
    }
    return false;
  }
  if (this.panelClosing_) {
    // 正在收起。这时候按尺寸重摆一遍，会把已经缩到一半的面板一把弹回原来那么大。
    return true;
  }
  if (this.panelMax_) {
    // 最大化的按新的可视区重新铺一遍。
    this.panelMax_ = false;
    this.togglePanelMax_();
    return true;
  }
  // 依据永远是用户要的那个尺寸：窗口先小后大时，面板要能长回去，而不是一直停在被
  // 缩小的那一档。
  var size = Blockly.FieldTextInput.clampPanelSize_(
      this.panelWanted_.w, this.panelWanted_.h);
  this.panelPos_ = this.panelRect_(size.w, size.h);
  this.panelSize_ = {w: this.panelPos_.w, h: this.panelPos_.h};
  this.layoutPanel_();
  this.setPanelBox_(this.panelPos_);
  this.updatePanelMirror_();
  return true;
};

/**
 * 所属积木画在页面上的矩形。
 *
 * 用变换矩阵加渲染尺寸算，不问 `getBoundingClientRect` —— 高亮用的是 CSS filter，
 * 它的光晕会把包围盒撑大，拿那个去做避让会让面板莫名其妙地多让开几个像素。
 * @return {Object} {left, top, right, bottom}，页面坐标；取不到返回 null。
 * @private
 */
Blockly.FieldTextInput.prototype.panelAnchorRect_ = function() {
  var block = this.panelBlock_();
  if (!block || !block.workspace || !block.getSvgRoot()) {
    return null;
  }
  var ctm = block.getSvgRoot().getScreenCTM();
  if (!ctm) {
    return null;
  }
  var scale = block.workspace.scale;
  var left = ctm.e + window.pageXOffset;
  var top = ctm.f + window.pageYOffset;
  var width = (block.width || block.getHeightWidth().width) * scale;
  var height = (block.height || block.getHeightWidth().height) * scale;
  return {left: left, top: top, right: left + width, bottom: top + height};
};

/**
 * 面板该摆在哪。
 *
 * 默认摆积木下方，装不下就上方，再装不下就侧边 —— 挑第一个「整块在视口里、而且不和
 * 积木相交」的位置。四个都不合格（窗口实在太小）时以「在视口里」为准，因为一个跑到
 * 屏幕外面的面板是彻底没法用的，而压住积木只是不好看。
 *
 * @param {number} w 面板宽。
 * @param {number} h 面板高。
 * @return {!Object} {x, y, w, h, side}，页面坐标。
 * @private
 */
Blockly.FieldTextInput.prototype.panelRect_ = function(w, h) {
  var gap = Blockly.FieldTextInput.PANEL_GAP;
  var margin = Blockly.FieldTextInput.PANEL_MARGIN;
  var viewW = document.documentElement.clientWidth;
  var viewH = document.documentElement.clientHeight;
  var minX = margin + window.pageXOffset;
  var minY = margin + window.pageYOffset;
  var maxX = minX + viewW - 2 * margin - w;
  var maxY = minY + viewH - 2 * margin - h;
  var anchor = this.panelAnchorRect_();
  if (!anchor) {
    return {x: Math.max(minX, maxX), y: Math.max(minY, maxY), w: w, h: h,
      side: 'below'};
  }
  var cx = (anchor.left + anchor.right) / 2;
  var cy = (anchor.top + anchor.bottom) / 2;
  var clamp = function(v, lo, hi) {
    return Math.max(lo, Math.min(v, hi));
  };
  // 上下两档只允许左右挪，左右两档只允许上下挪 —— 沿着「让开」的那个方向再夹一次
  // 就会把面板推回积木身上，避让就白做了。
  var candidates = [
    {side: 'below', x: clamp(cx - w / 2, minX, maxX), y: anchor.bottom + gap},
    {side: 'above', x: clamp(cx - w / 2, minX, maxX), y: anchor.top - gap - h},
    {side: 'right', x: anchor.right + gap, y: clamp(cy - h / 2, minY, maxY)},
    {side: 'left', x: anchor.left - gap - w, y: clamp(cy - h / 2, minY, maxY)}
  ];
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    var inView = c.x >= minX && c.y >= minY && c.x <= maxX && c.y <= maxY;
    var overlaps = c.x < anchor.right && c.x + w > anchor.left &&
        c.y < anchor.bottom && c.y + h > anchor.top;
    if (inView && !overlaps) {
      return {x: c.x, y: c.y, w: w, h: h, side: c.side};
    }
  }
  /*
   * 四个方向都放不下（窗口太小 / 面板被拖得太大）：先试着**把面板缩小**塞进最宽敞
   * 的那一侧，宁可小一点也不要压住正在编的那块积木 —— 看不见自己在编哪一块，比框
   * 小一圈难受得多。用户记住的尺寸不受影响，那只在手动拖动时才写。
   */
  var room = [
    {side: 'below', x: 0, y: anchor.bottom + gap,
      w: viewW - 2 * margin, h: (minY + viewH - 2 * margin) - (anchor.bottom + gap)},
    {side: 'above', x: 0, y: 0,
      w: viewW - 2 * margin, h: (anchor.top - gap) - minY},
    {side: 'right', x: anchor.right + gap, y: 0,
      w: (minX + viewW - 2 * margin) - (anchor.right + gap), h: viewH - 2 * margin},
    {side: 'left', x: 0, y: 0,
      w: (anchor.left - gap) - minX, h: viewH - 2 * margin}
  ];
  var best = null;
  for (var k = 0; k < room.length; k++) {
    var r = room[k];
    if (r.w < Blockly.FieldTextInput.PANEL_MIN_WIDTH ||
        r.h < Blockly.FieldTextInput.PANEL_MIN_HEIGHT) {
      continue;
    }
    var area = Math.min(r.w, w) * Math.min(r.h, h);
    if (!best || area > best.area) {
      best = {room: r, area: area};
    }
  }
  if (best) {
    var rw = Math.min(w, best.room.w);
    var rh = Math.min(h, best.room.h);
    var rx = best.room.side === 'right' ? best.room.x :
        (best.room.side === 'left' ? anchor.left - gap - rw :
            clamp(cx - rw / 2, minX, minX + viewW - 2 * margin - rw));
    var ry = best.room.side === 'below' ? best.room.y :
        (best.room.side === 'above' ? anchor.top - gap - rh :
            clamp(cy - rh / 2, minY, minY + viewH - 2 * margin - rh));
    return {x: rx, y: ry, w: rw, h: rh, side: best.room.side};
  }
  // 连缩小都塞不下：以「整块在视口里」为准。跑到屏幕外面是彻底没法用，压住积木只是
  // 不好看。
  return {
    x: clamp(cx - w / 2, minX, Math.max(minX, maxX)),
    y: clamp(anchor.bottom + gap, minY, Math.max(minY, maxY)),
    w: w, h: h, side: 'below'
  };
};

/**
 * 头部小按钮里那个图标。
 *
 * 画成 SVG 而不是字母或者纯 CSS 边框：`M` 和一个空心方块在 20px 见方里读不出是什么，
 * 而线条图标在任何缩放下都清楚。用 currentColor 描边，悬停 / 按下态只改按钮的颜色就
 * 够了，图标不用再各写一份。
 *
 * @param {string} d 路径。多段用空格连在一个 path 里。
 * @return {!Element} 一个 14×14 的 svg。
 * @private
 */
Blockly.FieldTextInput.panelIcon_ = function(d) {
  var svg = Blockly.utils.createSvgElement('svg',
      {'width': 14, 'height': 14, 'viewBox': '0 0 16 16'}, null);
  Blockly.utils.createSvgElement('path', {
    'd': d, 'fill': 'none', 'stroke': 'currentColor', 'stroke-width': 1.6,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round'
  }, svg);
  return svg;
};

/**
 * 等宽切换那个图标：`< >`，代码的通用记号。
 * @const
 */
Blockly.FieldTextInput.ICON_MONO = 'M6 4.4 2.8 8 6 11.6 M10 4.4 13.2 8 10 11.6';

/**
 * 最大化：四角朝外的括号。
 * @const
 */
Blockly.FieldTextInput.ICON_MAX = 'M6.2 2.8H2.8v3.4 M9.8 13.2h3.4V9.8';

/**
 * 还原：同样四角，朝里。
 * @const
 */
Blockly.FieldTextInput.ICON_RESTORE = 'M2.8 6.2h3.4V2.8 M13.2 9.8H9.8v3.4';

/**
 * 换掉最大化按钮里的图标。
 * @param {boolean} isMax 现在是不是最大化状态。
 * @private
 */
Blockly.FieldTextInput.prototype.setPanelMaxIcon_ = function(isMax) {
  var btn = this.panelEls_ && this.panelEls_.maxBtn;
  if (!btn) {
    return;
  }
  goog.dom.removeChildren(btn);
  btn.appendChild(Blockly.FieldTextInput.panelIcon_(isMax ?
      Blockly.FieldTextInput.ICON_RESTORE : Blockly.FieldTextInput.ICON_MAX));
  btn.title = (isMax ? (Blockly.Msg.FIELD_PANEL_RESTORE || '还原') :
      (Blockly.Msg.FIELD_PANEL_MAX || '最大化'));
};

/**
 * 造出面板的头部、查找栏、行号栏、高亮背板、状态栏和四边四角的拖动带。
 * @private
 */
Blockly.FieldTextInput.prototype.buildPanelDom_ = function() {
  var div = Blockly.WidgetDiv.DIV;
  var ta = Blockly.FieldTextInput.htmlInput_;
  var heads = this.panelHeadings_();

  var header = goog.dom.createDom('div', 'blocklyFieldPanelHeader');
  var title = goog.dom.createDom('span', 'blocklyFieldPanelTitle');
  title.textContent = heads.arg ? heads.block + ' · ' + heads.arg : heads.block;
  var actions = goog.dom.createDom('div', 'blocklyFieldPanelActions');
  var monoBtn = goog.dom.createDom('div', 'blocklyFieldPanelBtn');
  monoBtn.appendChild(
      Blockly.FieldTextInput.panelIcon_(Blockly.FieldTextInput.ICON_MONO));
  monoBtn.title = Blockly.Msg.FIELD_PANEL_MONO || '等宽字体';
  var maxBtn = goog.dom.createDom('div',
      'blocklyFieldPanelBtn blocklyFieldPanelBtnMax');
  maxBtn.appendChild(
      Blockly.FieldTextInput.panelIcon_(Blockly.FieldTextInput.ICON_MAX));
  maxBtn.title = Blockly.Msg.FIELD_PANEL_MAX || '最大化';
  actions.appendChild(monoBtn);
  actions.appendChild(maxBtn);
  header.appendChild(title);
  header.appendChild(actions);

  var search = goog.dom.createDom('div', 'blocklyFieldPanelSearch');
  var searchInput = goog.dom.createDom('input', 'blocklyFieldPanelSearchInput');
  searchInput.setAttribute('type', 'text');
  searchInput.setAttribute('placeholder', Blockly.Msg.FIELD_PANEL_FIND || '查找…');
  var searchCount = goog.dom.createDom('span', 'blocklyFieldPanelSearchCount');
  var searchClose = goog.dom.createDom('div',
      'blocklyFieldPanelBtn blocklyFieldPanelSearchClose');
  searchClose.appendChild(
      Blockly.FieldTextInput.panelIcon_('M4.4 4.4 11.6 11.6 M11.6 4.4 4.4 11.6'));
  search.appendChild(searchInput);
  search.appendChild(searchCount);
  search.appendChild(searchClose);

  var gutter = goog.dom.createDom('div', 'blocklyFieldPanelGutter');
  var gutterInner = goog.dom.createDom('div', 'blocklyFieldPanelGutterInner');
  gutter.appendChild(gutterInner);
  var mirror = goog.dom.createDom('div', 'blocklyFieldPanelMirror');
  var mirrorInner = goog.dom.createDom('div', 'blocklyFieldPanelMirrorInner');
  mirror.appendChild(mirrorInner);
  mirror.setAttribute('aria-hidden', 'true');
  /*
   * 行号栏、背板、textarea 三个都是绝对定位的，滚动区的高度不能只靠它们撑 —— 撑
   * 一个正常流里的空占位块最保险，各家浏览器对「绝对定位子元素算不算滚动溢出」的
   * 处理并不一致。
   */
  var spacer = goog.dom.createDom('div', 'blocklyFieldPanelSpacer');
  spacer.setAttribute('aria-hidden', 'true');

  var status = goog.dom.createDom('div', 'blocklyFieldPanelStatus');
  var pos = goog.dom.createDom('span', 'blocklyFieldPanelPos');
  var hint = goog.dom.createDom('span', 'blocklyFieldPanelHint');
  hint.textContent = Blockly.Msg.FIELD_PANEL_HINT ||
      'Shift+Enter 换行 · Ctrl+F 查找 · Enter 完成 · Esc 取消';
  status.appendChild(pos);
  status.appendChild(hint);

  var grips = {};
  var axes = Blockly.FieldTextInput.PANEL_GRIP_AXES;
  for (var i = 0, axis; axis = axes[i]; i++) {
    grips[axis] = goog.dom.createDom('div',
        'blocklyFieldPanelGrip blocklyFieldPanelGrip-' + axis);
    grips[axis].setAttribute('data-axis', axis);
    grips[axis].setAttribute('aria-hidden', 'true');
  }

  /*
   * 行号栏和高亮背板插进 textarea 所在的那个滚动容器，而且插在 textarea **前面**；
   * 头部、查找栏、状态栏、把手是面板的外壳，不跟着滚，留在 WidgetDiv 上。
   *
   * 这些元素全是绝对定位、都没有 z-index，谁在 DOM 里靠后谁就画在上面。背板要透过
   * textarea 的透明底色显出高亮，所以得排在下面。`insertBefore` 不会挪动 textarea
   * 自己 —— 一挪它就失焦、选区一起没，而「升级时光标无缝保留」是这个功能的核心。
   */
  var scroll = this.editorScroll_;
  Blockly.utils.addClass(scroll, 'blocklyFieldPanelScroll');
  scroll.insertBefore(gutter, ta);
  scroll.insertBefore(mirror, ta);
  scroll.appendChild(spacer);
  div.appendChild(header);
  div.appendChild(search);
  div.appendChild(status);
  // 角排在边后面：叠在一起的那一小块归角，斜着拉才拿得到。
  for (var j = 0; j < axes.length; j++) {
    div.appendChild(grips[axes[j]]);
  }

  this.panelEls_ = {header: header, title: title, actions: actions,
    monoBtn: monoBtn, maxBtn: maxBtn, search: search, searchInput: searchInput,
    searchCount: searchCount, searchClose: searchClose,
    scroll: scroll, gutter: gutter, gutterInner: gutterInner,
    mirror: mirror, mirrorInner: mirrorInner, spacer: spacer,
    status: status, pos: pos, hint: hint, grips: grips};

  // 内容像代码就默认等宽。这个默认值每次打开都按当前内容重算，不记进偏好 —— 记下
  // 来的话，下次编一段纯中文也会莫名其妙变成等宽。
  this.panelMono_ = Blockly.FieldTextInput.looksLikeCode_(ta.value);

  this.panelBinds_ = axes.map(function(a) {
    return Blockly.bindEvent_(grips[a], 'mousedown', this, this.onPanelResizeStart_);
  }, this).concat([
    Blockly.bindEvent_(monoBtn, 'mousedown', this, this.onPanelMono_),
    Blockly.bindEvent_(maxBtn, 'mousedown', this, this.onPanelMax_),
    Blockly.bindEvent_(header, 'dblclick', this, this.onPanelMax_),
    Blockly.bindEvent_(gutter, 'mousedown', this, this.onPanelGutterClick_),
    Blockly.bindEvent_(searchInput, 'input', this, this.onPanelSearchInput_),
    Blockly.bindEvent_(searchInput, 'keydown', this, this.onPanelSearchKeyDown_),
    Blockly.bindEvent_(searchClose, 'mousedown', this, this.onPanelSearchClose_),
    Blockly.bindEvent_(div, 'focusin', this, this.onPanelFocusIn_),
    Blockly.bindEvent_(div, 'focusout', this, this.onPanelFocusOut_),
    // 捕获阶段：要赶在焦点变化之前把「这一下按在面板里」记下来。
    Blockly.bindEvent_(div, 'mousedown', this, this.onPanelMouseDown_),
    Blockly.bindEvent_(document, 'mouseup', this, this.onPanelMouseUp_),
    // 状态栏要跟着光标走,而光标是键盘、鼠标、拖选三条路都能动的。selectionchange
    // 是唯一一个三条路都覆盖的事件。
    Blockly.bindEvent_(document, 'selectionchange', this, this.updatePanelStatus_)
  ]);
};

/**
 * 面板的配色跟着积木自己的颜色走。
 *
 * 外框和头部用积木的主色 / 描边色，内容区仍然是白的（和内联编辑器一样）—— 这样它
 * 读起来是「这个字段被放大了」，而不是一个凭空冒出来的对话框。
 * @private
 */
Blockly.FieldTextInput.prototype.paintPanel_ = function() {
  var div = Blockly.WidgetDiv.DIV;
  var els = this.panelEls_;
  var block = this.panelBlock_();
  var primary = (block && block.getColour && block.getColour()) ||
      Blockly.Colours.textField;
  var tertiary = (block && block.getColourTertiary && block.getColourTertiary()) ||
      primary;
  this.panelPrimary_ = primary;
  div.style.borderColor = tertiary;
  div.style.borderRadius = Blockly.FieldTextInput.PANEL_RADIUS + 'px';
  /*
   * 三层投影：一条紧贴边缘的接触阴影、一层中距离的、一层很散的环境光。只有一层的话
   * 面板看着是**贴**在画布上的一块色板；分成三层、每层都压得很淡，它才既浮得起来又
   * 不脏。再加一道内侧的白色高光，让积木色的外框和白色内容区之间有一层过渡，不是硬
   * 碰硬。
   */
  this.panelShadow_ = 'inset 0 1px 0 rgba(255, 255, 255, 0.22), ' +
      '0 1px 2px rgba(16, 18, 28, 0.12), ' +
      '0 10px 24px -8px rgba(16, 18, 28, 0.28), ' +
      '0 30px 60px -24px rgba(16, 18, 28, 0.34)';
  div.style.boxShadow = this.panelShadow_;
  // 头部不是纯色块：顶部略亮的一道细渐变 + 底下一条比背景深一档的分隔线。
  els.header.style.background = 'linear-gradient(180deg, ' +
      Blockly.FieldTextInput.lighten_(primary, 0.13) + ' 0%, ' +
      primary + ' 100%)';
  els.header.style.borderBottom = '1px solid ' +
      Blockly.FieldTextInput.alpha_(tertiary, 0.9);
  els.searchCount.style.color = Blockly.FieldTextInput.alpha_(primary, 0.85);
  /*
   * 选区跟着积木色走。
   *
   * 浏览器默认那一片深蓝在打开就全选的场景里非常扎眼，而且和面板的配色完全不搭。
   * `::selection` 只能写在样式表里，所以用一个自定义属性把颜色递进去。
   */
  div.style.setProperty('--blocklyFieldPanelSel',
      Blockly.FieldTextInput.alpha_(primary, 0.26));
};

/**
 * 焦点环：面板里有东西聚焦时，外框套一圈积木色的柔光。
 *
 * 不用浏览器默认的 outline —— 那是一圈生硬的实线，和这块浮起来的面板不搭，而且会
 * 被 overflow:hidden 切掉一半。
 * @param {boolean} on 亮还是灭。
 * @private
 */
Blockly.FieldTextInput.prototype.setPanelFocusRing_ = function(on) {
  var div = Blockly.WidgetDiv.DIV;
  if (!this.panelMode_ || !this.panelShadow_) {
    return;
  }
  div.style.boxShadow = on ?
      ('0 0 0 3px ' +
          Blockly.FieldTextInput.alpha_(this.panelPrimary_, 0.32) + ', ' +
          this.panelShadow_) :
      this.panelShadow_;
};

/**
 * 行号栏该多宽。单行不出现（0），行数多了按位数加宽。
 * @return {number} 宽度，像素；0 表示不显示。
 * @private
 */
Blockly.FieldTextInput.prototype.panelGutterWidth_ = function() {
  var ta = Blockly.FieldTextInput.htmlInput_;
  var lines = (String(ta.value).match(/\n/g) || []).length + 1;
  if (lines < 2 || lines > Blockly.FieldTextInput.PANEL_MAX_MIRROR_LINES) {
    return 0;
  }
  return Math.max(Blockly.FieldTextInput.PANEL_GUTTER_MIN,
      String(lines).length * 9 + 20);
};

/**
 * 把所有子元素按**最终**尺寸绝对定位。
 *
 * 关键是「最终」：它们不跟着容器 100% 宽。进场那段形变里容器是从药丸那点大小长上
 * 来的，如果里面的东西跟着容器走，一段长文本会先在 60px 宽里折成几十行再收回去 ——
 * 那不是形变，是抽搐。按最终尺寸排好、容器 overflow:hidden，长大就只是把已经排好的
 * 内容一点点露出来，一个字都不用重排。
 *
 * @param {boolean=} opt_animate 让子元素也跟着容器一起过渡。最大化、拖尺寸、查找栏
 *     滑出这三种是**真的**在改尺寸，内容重排是对的；进场那次绝不能开。
 * @private
 */
Blockly.FieldTextInput.prototype.layoutPanel_ = function(opt_animate) {
  var els = this.panelEls_;
  var ta = Blockly.FieldTextInput.htmlInput_;
  var w = this.panelSize_.w;
  var h = this.panelSize_.h;
  var head = Blockly.FieldTextInput.PANEL_HEADER_HEIGHT;
  var stat = Blockly.FieldTextInput.PANEL_STATUS_HEIGHT;
  var srch = this.panelSearchOpen_ ?
      Blockly.FieldTextInput.PANEL_SEARCH_HEIGHT : 0;
  var padX = Blockly.FieldTextInput.PANEL_PADDING_X;
  var padY = Blockly.FieldTextInput.PANEL_PADDING_Y;
  var grip = Blockly.FieldTextInput.PANEL_RESIZER_SIZE;
  var edge = Blockly.FieldTextInput.PANEL_EDGE_GRIP;
  var top = head + srch;
  var contentH = Math.max(0, h - top - stat);
  var gutterW = this.panelGutterWidth_();

  var trans = '';
  if (opt_animate && !Blockly.FieldTextInput.reducedMotion_()) {
    trans = 'left ' + Blockly.FieldTextInput.PANEL_ANIMATION_TIME + 's ' +
        Blockly.FieldTextInput.PANEL_EASING +
        ', top ' + Blockly.FieldTextInput.PANEL_ANIMATION_TIME + 's ' +
        Blockly.FieldTextInput.PANEL_EASING +
        ', width ' + Blockly.FieldTextInput.PANEL_ANIMATION_TIME + 's ' +
        Blockly.FieldTextInput.PANEL_EASING +
        ', height ' + Blockly.FieldTextInput.PANEL_ANIMATION_TIME + 's ' +
        Blockly.FieldTextInput.PANEL_EASING;
  }
  var put = function(el, l, t, ww, hh) {
    el.style.transition = trans;
    el.style.left = l + 'px';
    el.style.top = t + 'px';
    el.style.width = ww + 'px';
    el.style.height = hh + 'px';
  };

  put(els.header, 0, 0, w, head);
  put(els.search, 0, head, w, srch);
  // 状态栏用 top 而不是 bottom 定位：动画期间容器高度在变，贴着 bottom 的东西会跟着
  // 底边往下爬，看起来像在抖。
  put(els.status, 0, h - stat, w, stat);
  /*
   * 滚动容器右边让出拖动带那么宽的一条：不让的话右边那条拖动带正好压在滚动条上，
   * 滚动条就拖不动了。让出来之后它看着只是多了一点右内边距。
   */
  put(els.scroll, 0, top, Math.max(0, w - edge), contentH);
  // 内联时它是 inset:0 撑开的，四条边都写着 0；这里改成显式的 left/top/width/height，
  // 剩下那两条得撤掉，不然是一组自相矛盾的约束。
  els.scroll.style.right = 'auto';
  els.scroll.style.bottom = 'auto';
  /*
   * 上边那条压在头部上，只给薄薄一条：头部右端就是等宽、最大化两个按钮，厚了会把按钮的
   * 上半截变成拖动带。上面两个角取圆角那么大的一块 —— 面板按圆角裁掉了里面的东西，
   * 再小就整个落在被切掉的弧外面，按不到；这么大只擦到最大化按钮的一个角。左边那条从
   * 头部下面开始，和右边一样。
   */
  var thin = Blockly.FieldTextInput.PANEL_TOP_GRIP;
  var corner = Blockly.FieldTextInput.PANEL_RADIUS;
  put(els.grips.e, w - edge, top, edge, Math.max(0, h - top - edge));
  put(els.grips.w, 0, top, edge, Math.max(0, h - top - edge));
  put(els.grips.s, 0, h - edge, w, edge);
  put(els.grips.n, 0, 0, w, thin);
  put(els.grips.se, w - grip, h - grip, grip, grip);
  put(els.grips.sw, 0, h - grip, grip, grip);
  put(els.grips.ne, w - corner, 0, corner, corner);
  put(els.grips.nw, 0, 0, corner, corner);

  /*
   * 滚动条吃掉多宽，量一次就够：CSS 里给滚动容器开了 scrollbar-gutter: stable，这个
   * 宽度和内容有没有真的溢出无关，折行位置不会因为多打一行字就整体变一下。
   *
   * 量的是第一次排版（没有过渡动画）那一刻；后面几次可能正在动画中间，clientWidth
   * 拿到的是过渡途中的宽度，所以内容宽度只能按目标尺寸算，不能现量。
   */
  if (!(this.panelScrollbarW_ >= 0)) {
    this.panelScrollbarW_ = Math.max(0,
        els.scroll.offsetWidth - els.scroll.clientWidth);
  }
  var contentW = Math.max(0,
      w - edge - this.panelScrollbarW_ - gutterW);
  // 撑内容高度时也不能现量（同样可能在动画中间），记下目标值。
  this.panelContentH_ = contentH;
  els.gutter.style.left = '0px';
  els.gutter.style.top = '0px';
  els.gutter.style.width = gutterW + 'px';
  // 单行时行号栏宽度是 0，但它那条 1px 的右边框压不掉（border-box 也不行），会在
  // 内容左边留一条莫名其妙的竖线。索性整个不显示。
  els.gutter.style.display = gutterW ? 'block' : 'none';
  els.mirror.style.left = gutterW + 'px';
  els.mirror.style.top = '0px';
  els.mirror.style.width = contentW + 'px';

  ta.style.position = 'absolute';
  ta.style.left = gutterW + 'px';
  ta.style.top = '0px';
  ta.style.width = contentW + 'px';
  // 内容按**最终**尺寸排好，容器负责一点点把它露出来（见函数头那段）。所以内容本身
  // 不参与过渡 —— 让它跟着动只会在动画期间反复折行。
  ta.style.transition = '';
  ta.style.padding = padY + 'px ' + padX + 'px';
  ta.style.lineHeight = Blockly.FieldTextInput.PANEL_LINE_HEIGHT + 'px';
  ta.style.textAlign = 'left';
  ta.style.borderRadius = '0px';
  // 面板里终于可以正常软折行了 —— 高度是固定的，折出多少行都不会撑到别人。
  ta.style.whiteSpace = 'pre-wrap';
  ta.style.overflowWrap = 'break-word';
  /*
   * textarea 自己不再滚：它的高度就是内容的完整高度，滚的是外面那个容器。三块内容
   * 因此活在同一个滚动层里，行号和文字的相对位置是**构造出来的**，不靠任何 JS 同步，
   * 也就不可能有一帧的延迟。
   */
  ta.style.overflow = 'hidden';
  ta.setAttribute('wrap', 'soft');
  ta.placeholder = Blockly.Msg.FIELD_PANEL_PLACEHOLDER || '输入内容…';
  this.applyPanelFont_();
};

/**
 * 切等宽 / 常规字体。
 *
 * 只动 textarea —— 背板的排版是照抄 textarea 的 computed style 的（见
 * syncPanelMirrorStyle_），字体一换那边自然跟着换，不用在两处各写一遍。
 * @private
 */
Blockly.FieldTextInput.prototype.applyPanelFont_ = function() {
  var ta = Blockly.FieldTextInput.htmlInput_;
  var els = this.panelEls_;
  // 字号一个像素都不能改：从内联升级上来的那一瞬间整段字要是跳一下大小，形变就不成
  // 立了。所以这里只换 font-family。
  ta.style.fontFamily = this.panelMono_ ?
      Blockly.FieldTextInput.PANEL_MONO_FONT : '';
  if (this.panelMono_) {
    Blockly.utils.addClass(els.monoBtn, 'blocklyFieldPanelBtnOn');
  } else {
    Blockly.utils.removeClass(els.monoBtn, 'blocklyFieldPanelBtnOn');
  }
};

/**
 * 背板要照抄 textarea 排版的那些属性。
 *
 * 少抄一项，背板的折行位置或行高就会和 textarea 差一点，而那点差每折一行累积一次 ——
 * 行号越往下偏得越多。所以这里逐项抄 computed style，一个都不靠 CSS 里写死的数值。
 * @const
 * @private
 */
Blockly.FieldTextInput.MIRROR_STYLE_PROPS = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'font-feature-settings', 'font-kerning',
  'letter-spacing', 'word-spacing', 'line-height', 'tab-size', 'text-indent',
  'text-transform', 'text-align', 'direction', 'white-space', 'overflow-wrap',
  'word-break', 'line-break', 'hyphens',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left'
];

/**
 * 把 textarea 现在真正生效的排版原样抄到背板上。
 *
 * 每次可能改变排版的操作之后都要重来一遍：换字体、拖尺寸、最大化、查找栏开合 ——
 * 字体一换，行高和折行位置全变。
 * @private
 */
Blockly.FieldTextInput.prototype.syncPanelMirrorStyle_ = function() {
  var ta = Blockly.FieldTextInput.htmlInput_;
  var mirror = this.panelEls_.mirror;
  var cs = window.getComputedStyle(ta);
  var props = Blockly.FieldTextInput.MIRROR_STYLE_PROPS;
  for (var i = 0; i < props.length; i++) {
    var value = cs.getPropertyValue(props[i]);
    if (value) {
      mirror.style.setProperty(props[i], value);
    }
  }
};

/**
 * 一个元素的内容盒宽度（去掉内边距和边框）。
 * @param {!Element} el 元素。
 * @return {number} 宽度，像素。
 * @private
 */
Blockly.FieldTextInput.contentWidth_ = function(el) {
  var cs = window.getComputedStyle(el);
  return el.getBoundingClientRect().width -
      parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) -
      parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
};

/**
 * 抄完样式之后闭一次环：背板和 textarea 的**内容盒**宽度必须逐像素相等。
 *
 * 两个盒子的宽度本来是同一个 `contentW` 算出来的，理论上不会差。但「理论上相等」和
 * 「量出来相等」是两回事：只要哪一次内边距、边框、滚动条预留或者行号栏宽度在某一边
 * 算重了算漏了，折行点就不同了 —— 而且只在长度正好卡在那点差值上的内容里显形，平时
 * 一切正常，用户碰上了却怎么也说不清。所以这里量一次、差多少补多少，让这条不变量是
 * **量出来的**而不是推出来的。
 *
 * 背板是 border-box，所以往 style.width 上加的差值原样落在内容盒上。
 * @private
 */
Blockly.FieldTextInput.prototype.fitPanelMirror_ = function() {
  var ta = Blockly.FieldTextInput.htmlInput_;
  var mirror = this.panelEls_.mirror;
  var delta = Blockly.FieldTextInput.contentWidth_(ta) -
      Blockly.FieldTextInput.contentWidth_(mirror);
  if (Math.abs(delta) > 0.01) {
    mirror.style.width =
        (mirror.getBoundingClientRect().width + delta) + 'px';
    this.panelMirrorFixups_ = (this.panelMirrorFixups_ || 0) + 1;
  }
};

/**
 * 重画高亮背板和行号栏。
 *
 * 背板是一块和 textarea 同字体、同宽度、同内边距、同折行规则的 div，垫在透明的
 * textarea 底下。查找命中的片段在这里画成 `<mark>`，行号则读每个逻辑行 div 的
 * `offsetTop` 来对齐 —— 软折行之下一个逻辑行可能占好几行高，行号只能有一个，位置必
 * 须问排版要，自己算折行永远算不准。
 * @private
 */
Blockly.FieldTextInput.prototype.updatePanelMirror_ = function() {
  var els = this.panelEls_;
  var ta = Blockly.FieldTextInput.htmlInput_;
  if (!els || !ta) {
    return;
  }
  var value = String(ta.value);
  var lines = value.split('\n');
  var needed = (this.panelSearchOpen_ || lines.length > 1) &&
      lines.length <= Blockly.FieldTextInput.PANEL_MAX_MIRROR_LINES;
  goog.dom.removeChildren(els.gutterInner);
  if (!needed) {
    goog.dom.removeChildren(els.mirrorInner);
    // 排版照抄 textarea 现在真正生效的那一份 —— 折行位置和行高都取决于它。
    this.syncPanelMirrorStyle_();
    this.fitPanelMirror_();
    this.sizePanelContent_();
    return;
  }

  /*
   * 建一次、量一次、对不上就再来一次。
   *
   * 背板和 textarea 折出来的总高度必须相等 —— 不等就说明两边在某处分了岔（宽度、字
   * 号、字距、折行规则……），而那正是「行号整体错一行」的样子。与其假设它们相等，不
   * 如量出来：对不上就把样式重抄一遍、盒子重新贴合一次、行重建一次。
   *
   * 这不只是保险。用户碰到的那个「打开时行号是错的、随便改一个字就自己好了」，本质
   * 就是第一次排版的那个瞬间某处不一致，而任何一次输入都会重跑一遍这里。现在打开的
   * 那一次自己就把这个自愈过程跑完了，不用等用户去改。
   */
  var natural = 0;
  for (var pass = 0; pass < 2; pass++) {
    this.syncPanelMirrorStyle_();
    this.fitPanelMirror_();
    this.buildPanelMirrorLines_(lines);
    natural = this.sizePanelContent_();
    var cs = window.getComputedStyle(ta);
    var taContent = natural -
        parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (Math.abs(els.mirrorInner.offsetHeight - taContent) <= 0.5) {
      break;
    }
    this.panelMirrorFixups_ = (this.panelMirrorFixups_ || 0) + 1;
  }
  if (this.panelGutterWidth_()) {
    // 行号的行盒高度跟着 textarea 真正的行高走，不用写死的常量 —— 差一点点，每折一
    // 行就累积一次。
    var lineH = window.getComputedStyle(ta).lineHeight;
    var kids = els.mirrorInner.childNodes;
    for (var j = 0; j < kids.length; j++) {
      var no = goog.dom.createDom('div', 'blocklyFieldPanelLineNo');
      no.textContent = String(j + 1);
      no.style.top = kids[j].offsetTop + 'px';
      no.style.height = lineH;
      no.style.lineHeight = lineH;
      no.setAttribute('data-line', String(j));
      els.gutterInner.appendChild(no);
    }
  }
};

/**
 * 把每个逻辑行铺成背板里的一个 div，查找命中的片段画成 `<mark>`。
 * @param {!Array.<string>} lines 按 `\n` 切开的逻辑行。
 * @private
 */
Blockly.FieldTextInput.prototype.buildPanelMirrorLines_ = function(lines) {
  var els = this.panelEls_;
  goog.dom.removeChildren(els.mirrorInner);
  var matches = this.panelMatches_ || [];
  var cur = this.panelMatchIndex_;
  var offset = 0;
  var mi = 0;
  for (var i = 0; i < lines.length; i++) {
    var text = lines[i];
    var end = offset + text.length;
    var el = goog.dom.createDom('div', 'blocklyFieldPanelLine');
    var at = 0;
    // 查找词里不可能有换行，所以一处命中一定落在同一个逻辑行里。
    while (mi < matches.length && matches[mi].start < end) {
      var s = matches[mi].start - offset;
      var e = matches[mi].end - offset;
      if (s > at) {
        el.appendChild(document.createTextNode(text.substring(at, s)));
      }
      var mark = goog.dom.createDom('mark',
          mi === cur ? 'blocklyFieldPanelMarkCur' : null);
      mark.textContent = text.substring(s, e);
      el.appendChild(mark);
      at = e;
      mi++;
    }
    if (at < text.length) {
      el.appendChild(document.createTextNode(text.substring(at)));
    }
    if (!text) {
      // 空行的 div 高度是 0，塞一个零宽空格把它撑成一行 —— 不然后面所有行号都错位。
      el.appendChild(document.createTextNode('\u200B'));
    }
    els.mirrorInner.appendChild(el);
    offset = end + 1;
  }
};

/**
 * 把 textarea、背板、行号栏都撑到内容的**完整**高度。
 *
 * 三块一样高、一起躺在滚动容器里，滚动就成了容器的原生滚动：零 JS、零延迟，对齐是
 * 构造出来的。textarea 自己不再滚，所以量自然高度前要先把高度交回 auto。
 * @return {number} textarea 的自然高度（含上下内边距），像素。
 * @private
 */
Blockly.FieldTextInput.prototype.sizePanelContent_ = function() {
  var els = this.panelEls_;
  var ta = Blockly.FieldTextInput.htmlInput_;
  if (!els || !ta) {
    return 0;
  }
  ta.style.height = 'auto';
  var natural = ta.scrollHeight;
  // 内容不满一屏时也要铺满：不然点内容下方的空白处落不到 textarea 上，光标不进来。
  var full = Math.max(natural, this.panelContentH_ || 0);
  ta.style.height = full + 'px';
  els.mirror.style.height = full + 'px';
  els.gutter.style.height = full + 'px';
  els.spacer.style.height = full + 'px';
  return natural;
};

/**
 * 刷新状态栏：行号、列号、总行数、字符数。
 *
 * 长内容里「我现在在哪」几乎全靠这一行，所以它比原来那个干巴巴的「18 字」值钱得多。
 * @private
 */
Blockly.FieldTextInput.prototype.updatePanelStatus_ = function() {
  var els = this.panelEls_;
  var ta = Blockly.FieldTextInput.htmlInput_;
  if (!this.panelMode_ || !els || !ta) {
    return;
  }
  var value = String(ta.value);
  var caret = ta.selectionStart || 0;
  var before = value.substring(0, caret);
  var row = before.split('\n').length;
  var col = caret - before.lastIndexOf('\n');
  var lines = (value.match(/\n/g) || []).length + 1;
  var template = Blockly.Msg.FIELD_PANEL_STATUS ||
      '行 %1 : 列 %2 · %3 行 · %4 字';
  els.pos.textContent = template.replace('%1', String(row))
      .replace('%2', String(col)).replace('%3', String(lines))
      .replace('%4', String(value.length));
};

/**
 * 内容变了之后要重跑的那一套：状态栏、背板、行号，必要时重排（行号栏宽度会变）。
 * @private
 */
Blockly.FieldTextInput.prototype.refreshPanel_ = function() {
  if (!this.panelMode_ || !this.panelEls_) {
    return;
  }
  var gutterW = this.panelGutterWidth_();
  if (gutterW !== this.panelGutterW_) {
    // 从一行变多行（或者行号多了一位）时内容区的左边界会挪，得重排一次。
    this.panelGutterW_ = gutterW;
    this.layoutPanel_();
  }
  if (this.panelSearchOpen_) {
    this.runPanelSearch_(true);
  } else {
    this.updatePanelMirror_();
  }
  this.updatePanelStatus_();
};

/**
 * 等宽 / 常规切换。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelMono_ = function(e) {
  // 不让焦点跑到按钮上：一跑，光标和选区就没了。
  e.preventDefault();
  e.stopPropagation();
  this.panelMono_ = !this.panelMono_;
  this.applyPanelFont_();
  this.updatePanelMirror_();
};

/**
 * 最大化 / 还原。头部双击同效。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelMax_ = function(e) {
  if (e.type === 'dblclick' && this.panelEls_ &&
      this.panelEls_.actions.contains(e.target)) {
    // 在按钮上双击已经被 mousedown 处理过两次了，别再翻第三次。
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  this.togglePanelMax_();
};

/**
 * 铺满工作区可视区（留边距），再点还原。
 * @private
 */
Blockly.FieldTextInput.prototype.togglePanelMax_ = function() {
  if (this.panelMax_) {
    /*
     * 还原时重新走一遍定位，而不是直接用当初那个矩形：这中间窗口可能小了、积木可能
     * 被拖走了，照搬旧坐标会把面板扔到一个压着积木或者出了界的位置。
     *
     * 依据是 panelWanted_（用户要的尺寸），不是 panelSize_（当前画出来的尺寸）——
     * 后者可能被「旁边放不下就缩一点」改小过，拿它当还原目标会一次比一次小。
     */
    var back = Blockly.FieldTextInput.clampPanelSize_(
        this.panelWanted_.w, this.panelWanted_.h);
    this.panelPos_ = this.panelRect_(back.w, back.h);
    this.panelSize_ = {w: this.panelPos_.w, h: this.panelPos_.h};
    this.panelMax_ = false;
    Blockly.utils.removeClass(this.panelEls_.maxBtn, 'blocklyFieldPanelBtnOn');
    this.setPanelMaxIcon_(false);
  } else {
    var inset = Blockly.FieldTextInput.PANEL_MAX_INSET;
    var margin = Blockly.FieldTextInput.PANEL_MARGIN;
    var vw = document.documentElement.clientWidth;
    var vh = document.documentElement.clientHeight;
    var box = {left: 0, top: 0, right: vw, bottom: vh};
    if (this.workspace_ && this.workspace_.getParentSvg()) {
      box = this.workspace_.getParentSvg().getBoundingClientRect();
    }
    var l = Math.max(box.left + inset, margin);
    var t = Math.max(box.top + inset, margin);
    var r = Math.min(box.right - inset, vw - margin);
    var b = Math.min(box.bottom - inset, vh - margin);
    this.panelSize_ = {
      w: Math.max(Blockly.FieldTextInput.PANEL_MIN_WIDTH, r - l),
      h: Math.max(Blockly.FieldTextInput.PANEL_MIN_HEIGHT, b - t)
    };
    this.panelPos_ = {x: l + window.pageXOffset, y: t + window.pageYOffset,
      w: this.panelSize_.w, h: this.panelSize_.h, side: 'max'};
    this.panelMax_ = true;
    Blockly.utils.addClass(this.panelEls_.maxBtn, 'blocklyFieldPanelBtnOn');
    this.setPanelMaxIcon_(true);
  }
  this.animatePanelBox_();
};

/**
 * 把面板动到 panelPos_ 上，子元素跟着一起变（这是真的在改尺寸，内容该重排）。
 * @private
 */
Blockly.FieldTextInput.prototype.animatePanelBox_ = function() {
  var div = Blockly.WidgetDiv.DIV;
  if (!Blockly.FieldTextInput.reducedMotion_()) {
    var t = Blockly.FieldTextInput.PANEL_ANIMATION_TIME;
    var ease = Blockly.FieldTextInput.PANEL_EASING;
    div.style.transition = 'left ' + t + 's ' + ease + ', top ' + t + 's ' + ease +
        ', width ' + t + 's ' + ease + ', height ' + t + 's ' + ease +
        ', box-shadow ' + t + 's ' + ease;
  }
  this.layoutPanel_(true);
  this.setPanelBox_(this.panelPos_);
  // 内容是按**目标**宽度立刻排好的（容器再慢慢长过去），所以行号也得立刻跟上，不然
  // 动画那 190ms 里是歪的。
  this.updatePanelMirror_();
  // 落位之后再排一次兜底：字体的实际度量可能要等一帧才稳。
  var self = this;
  window.setTimeout(function() {
    if (self.panelMode_) {
      self.updatePanelMirror_();
    }
  }, Blockly.FieldTextInput.PANEL_ANIMATION_TIME * 1000 + 40);
};

/**
 * 点行号选中整行。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelGutterClick_ = function(e) {
  var attr = e.target && e.target.getAttribute &&
      e.target.getAttribute('data-line');
  if (attr === null || attr === undefined) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  var line = parseInt(attr, 10);
  var ta = Blockly.FieldTextInput.htmlInput_;
  var lines = String(ta.value).split('\n');
  var start = 0;
  for (var i = 0; i < line; i++) {
    start += lines[i].length + 1;
  }
  // 把行尾那个换行也圈进去，删一整行才是一次操作。最后一行后面没有换行可选。
  var end = start + lines[line].length + (line < lines.length - 1 ? 1 : 0);
  ta.focus();
  ta.setSelectionRange(start, end);
  this.updatePanelStatus_();
};

/**
 * 面板里有东西聚焦了。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelFocusIn_ = function() {
  this.setPanelFocusRing_(true);
};

/**
 * 面板里按下了鼠标。
 *
 * 记一笔「这一下是在面板里按的」。按在滚动条、行号栏空白、面板边缘这些不可聚焦的地
 * 方，浏览器会先把焦点甩给 body —— 那不是「用户走了」，不能当成关闭信号。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelMouseDown_ = function() {
  this.panelPointerDown_ = true;
};

/**
 * 松手。
 *
 * 如果这一串操作是在面板里按下去的，而焦点被甩到了 body，就把它捡回正文 —— 拖完滚动
 * 条还能接着打字。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelMouseUp_ = function() {
  if (!this.panelPointerDown_) {
    return;
  }
  this.panelPointerDown_ = false;
  var div = Blockly.WidgetDiv.DIV;
  var ta = Blockly.FieldTextInput.htmlInput_;
  if (this.panelMode_ && !this.panelClosing_ && ta && div &&
      !div.contains(document.activeElement)) {
    ta.focus({preventScroll: true});
  }
};

/**
 * 焦点离开面板。
 *
 * 焦点真的跑到面板外面去了，就按「提交并关闭」处理 —— 和点面板外面是同一个语义，只是
 * 入口不同。切走标签页时焦点会掉到 body 上，用户于是敲什么都没反应，面板却还浮在新
 * 页面上关不掉，这条就是冲着那个来的。
 *
 * 但**不能**一失焦就关。以下几种都会先失一次焦，而它们全是面板内部的正常操作：
 *   - 拖滚动条、点内容区之外的空白（按在不可聚焦的元素上，焦点先去 body）；
 *   - 整个浏览器窗口失活（切到别的程序）；
 *   - 正文和查找框之间跳。
 * 所以要等一拍，看焦点最终落在哪儿，再决定。
 * @param {!Event} e 焦点事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelFocusOut_ = function(e) {
  // 从正文跳到查找框（或反过来）也会走这里，那不算离开，别让焦点环闪一下。
  if (e.relatedTarget && Blockly.WidgetDiv.DIV.contains(e.relatedTarget)) {
    return;
  }
  this.setPanelFocusRing_(false);
  var self = this;
  if (this.panelBlurTimer_) {
    window.clearTimeout(this.panelBlurTimer_);
  }
  this.panelBlurTimer_ = window.setTimeout(function() {
    self.panelBlurTimer_ = null;
    self.maybeCloseOnBlur_();
  }, 0);
};

/**
 * 等焦点落定之后再判断要不要收起。
 * @private
 */
Blockly.FieldTextInput.prototype.maybeCloseOnBlur_ = function() {
  var div = Blockly.WidgetDiv.DIV;
  if (!this.panelMode_ || this.panelClosing_ || !div ||
      div.style.display === 'none' || Blockly.WidgetDiv.owner_ !== this) {
    return;
  }
  if (div.contains(document.activeElement)) {
    // 焦点又回来了（面板内部换了个元素）。
    return;
  }
  if (this.panelPointerDown_) {
    // 正按在面板里（拖滚动条、拖尺寸），松手时会把焦点捡回来。
    return;
  }
  if (document.hasFocus && !document.hasFocus()) {
    // 整个窗口失活了，不是「用户去点了别的地方」。
    return;
  }
  Blockly.WidgetDiv.hide();
};

/* 面板内查找 --------------------------------------------------------------- */

/*
 * 一千字以上的内容没有查找基本没法用：你知道那个 class 名在里面，但翻不到。
 *
 * 高亮全部匹配在 textarea 里做不到，所以走背板：背板和 textarea 同字体同宽度，命中
 * 的片段在背板上画成 <mark>，透过 textarea 的透明底色显出来。当前那一处另给一个颜
 * 色，Enter / Shift+Enter 在它们之间跳。
 */

/**
 * 唤出查找栏。
 * @private
 */
Blockly.FieldTextInput.prototype.openPanelSearch_ = function() {
  if (this.panelSearchOpen_) {
    this.panelEls_.searchInput.select();
    return;
  }
  this.panelSearchOpen_ = true;
  Blockly.utils.addClass(this.panelEls_.search, 'blocklyFieldPanelSearchOn');
  this.layoutPanel_(true);
  var ta = Blockly.FieldTextInput.htmlInput_;
  var sel = ta.value.substring(ta.selectionStart, ta.selectionEnd);
  // 选中一段再按 Ctrl+F，那段就是要找的东西 —— 但别把整篇（打开编辑器时的全选）灌
  // 进去。
  if (sel && sel.length < 60 && sel.indexOf('\n') === -1 &&
      sel.length < ta.value.length) {
    this.panelEls_.searchInput.value = sel;
  }
  this.panelEls_.searchInput.focus();
  this.panelEls_.searchInput.select();
  this.runPanelSearch_();
};

/**
 * 收起查找栏，焦点交回正文。
 * @private
 */
Blockly.FieldTextInput.prototype.closePanelSearch_ = function() {
  if (!this.panelSearchOpen_) {
    return;
  }
  this.panelSearchOpen_ = false;
  Blockly.utils.removeClass(this.panelEls_.search, 'blocklyFieldPanelSearchOn');
  this.panelMatches_ = [];
  this.panelMatchIndex_ = -1;
  this.layoutPanel_(true);
  this.updatePanelMirror_();
  Blockly.FieldTextInput.htmlInput_.focus();
  this.updatePanelStatus_();
};

/**
 * 重新找一遍。
 * @param {boolean=} opt_keepIndex 内容变了但要尽量停在原来那一处。
 * @private
 */
Blockly.FieldTextInput.prototype.runPanelSearch_ = function(opt_keepIndex) {
  var ta = Blockly.FieldTextInput.htmlInput_;
  var query = this.panelEls_.searchInput.value;
  var matches = [];
  if (query) {
    var hay = String(ta.value).toLowerCase();
    var needle = query.toLowerCase();
    var at = hay.indexOf(needle);
    while (at !== -1 && matches.length < 5000) {
      matches.push({start: at, end: at + needle.length});
      at = hay.indexOf(needle, at + needle.length);
    }
  }
  this.panelMatches_ = matches;
  if (!matches.length) {
    this.panelMatchIndex_ = -1;
  } else if (!opt_keepIndex || this.panelMatchIndex_ < 0 ||
      this.panelMatchIndex_ >= matches.length) {
    // 从光标位置往后取第一处，而不是永远跳回第一处 —— 长内容里那才是「下一个」该有
    // 的意思。
    var caret = ta.selectionStart || 0;
    var idx = 0;
    for (var i = 0; i < matches.length; i++) {
      if (matches[i].start >= caret) {
        idx = i;
        break;
      }
    }
    this.panelMatchIndex_ = idx;
  }
  this.updatePanelSearchCount_();
  this.updatePanelMirror_();
  this.revealPanelMatch_();
};

/**
 * 跳到上 / 下一处。
 * @param {number} dir +1 下一处，-1 上一处。
 * @private
 */
Blockly.FieldTextInput.prototype.stepPanelSearch_ = function(dir) {
  var n = this.panelMatches_ ? this.panelMatches_.length : 0;
  if (!n) {
    return;
  }
  this.panelMatchIndex_ = ((this.panelMatchIndex_ + dir) % n + n) % n;
  this.updatePanelSearchCount_();
  this.updatePanelMirror_();
  this.revealPanelMatch_();
};

/**
 * 「第 3 / 12 个」。
 * @private
 */
Blockly.FieldTextInput.prototype.updatePanelSearchCount_ = function() {
  var els = this.panelEls_;
  var n = this.panelMatches_ ? this.panelMatches_.length : 0;
  if (!els.searchInput.value) {
    els.searchCount.textContent = '';
  } else if (!n) {
    els.searchCount.textContent = Blockly.Msg.FIELD_PANEL_NO_MATCH || '无匹配';
  } else {
    els.searchCount.textContent = (Blockly.Msg.FIELD_PANEL_MATCH || '第 %1 / %2 个')
        .replace('%1', String(this.panelMatchIndex_ + 1)).replace('%2', String(n));
  }
};

/**
 * 把当前那一处选中并滚进视野。
 * @private
 */
Blockly.FieldTextInput.prototype.revealPanelMatch_ = function() {
  var m = this.panelMatches_ && this.panelMatches_[this.panelMatchIndex_];
  if (!m) {
    return;
  }
  var ta = Blockly.FieldTextInput.htmlInput_;
  ta.setSelectionRange(m.start, m.end);
  /*
   * 滚动位置问背板要，不指望 textarea 自己滚：焦点在查找框里的时候，改 selection
   * 不会让它滚动一个像素；而且 textarea 现在根本不滚，滚的是外面那个容器。
   */
  var line = String(ta.value).substring(0, m.start).split('\n').length - 1;
  var el = this.panelEls_.mirrorInner.childNodes[line];
  if (el) {
    // 背板贴着滚动内容的原点，所以逻辑行的 offsetTop 就是它在滚动坐标里的位置。
    var scroll = this.panelEls_.scroll;
    var view = scroll.clientHeight;
    var target = el.offsetTop - view / 2;
    scroll.scrollTop = Math.max(0, Math.min(target, scroll.scrollHeight - view));
  }
  this.updatePanelStatus_();
};

/**
 * 查找框里打字。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelSearchInput_ = function() {
  this.runPanelSearch_();
};

/**
 * 查找框里的按键。
 * @param {!Event} e 键盘事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelSearchKeyDown_ = function(e) {
  var enterKey = 13, escKey = 27, fKey = 70;
  if (e.keyCode === enterKey) {
    e.preventDefault();
    e.stopPropagation();
    this.stepPanelSearch_(e.shiftKey ? -1 : 1);
  } else if (e.keyCode === escKey) {
    e.preventDefault();
    e.stopPropagation();
    this.closePanelSearch_();
  } else if (e.keyCode === fKey && (e.ctrlKey || e.metaKey)) {
    // 已经在查找框里了，再按一次就是重新全选，别让浏览器自带的查找弹出来。
    e.preventDefault();
    this.panelEls_.searchInput.select();
  }
};

/**
 * 关掉查找栏那个叉。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelSearchClose_ = function(e) {
  e.preventDefault();
  e.stopPropagation();
  this.closePanelSearch_();
};

/**
 * 把容器摆到给定的矩形上。
 * @param {!Object} rect {x, y, w, h}，页面坐标。
 * @private
 */
Blockly.FieldTextInput.prototype.setPanelBox_ = function(rect) {
  var div = Blockly.WidgetDiv.DIV;
  div.style.left = rect.x + 'px';
  div.style.top = rect.y + 'px';
  div.style.width = rect.w + 'px';
  div.style.height = rect.h + 'px';
};

/**
 * 编辑期间给所属的那块积木加一圈高光。
 * @param {boolean} on 打开还是关掉。
 * @private
 */
Blockly.FieldTextInput.prototype.highlightPanelBlock_ = function(on) {
  var block = this.panelBlock_();
  var root = block && block.getSvgRoot && block.getSvgRoot();
  if (!root) {
    return;
  }
  if (on) {
    Blockly.utils.addClass(root, 'blocklyFieldPanelSource');
  } else {
    Blockly.utils.removeClass(root, 'blocklyFieldPanelSource');
  }
};

/**
 * 把内联编辑器展开成面板。
 *
 * 进场只有一种：**从那个格子里长出来**。容器的起始几何就是字段（或者内联药丸）此刻
 * 画在屏幕上的那个真实矩形 —— 位置和尺寸都是 —— 然后一路位移+放大到面板的最终矩形，
 * 圆角同时从字段的胶囊圆角过到面板圆角。里面的内容早就按最终尺寸排好了，容器
 * overflow:hidden，所以长大的过程只是把已经排好的东西一点点露出来，一个字都不重排。
 *
 * 从内联升级那条路还是唯一一处必须保证光标不动的地方，所以 textarea 从头到尾没换过
 * 父节点。
 *
 * @param {boolean} fromInline 是不是从内联编辑器升级上来的。
 * @param {Object=} opt_pill 药丸此刻的视口矩形；Shift+Enter 升级时要在插入换行**之
 *     前**量好，否则量到的是一个用户还没看见过的两行框。
 * @private
 */
Blockly.FieldTextInput.prototype.openPanel_ = function(fromInline, opt_pill) {
  // 没有那层滚动壳就不是多行编辑器（数字、下拉、只读都走 <input>），面板不该开。
  if (this.panelMode_ || !Blockly.FieldTextInput.htmlInput_ || !this.editorScroll_) {
    return;
  }
  var div = Blockly.WidgetDiv.DIV;
  var ta0 = Blockly.FieldTextInput.htmlInput_;
  /*
   * 先把 textarea 身上那条过渡掐掉，而且要在**任何**一次强制布局之前。
   *
   * showEditor_ 结尾会给它挂一条 `font-size 0.25s` 再把字号从 12px 改成 16px，而开
   * 面板就在同一个任务里紧接着跑。中间只要有一次读布局（算面板位置、量滚动条都会
   * 读），那条过渡就真的跑起来了 —— 之后照抄 computed style 的背板会抄到一个正在动
   * 的字号，折行数当场对不上，行号整体错一行，直到用户随便改一个字才自愈。
   */
  if (ta0) {
    ta0.style.transition = 'none';
  }
  var pill = opt_pill || div.getBoundingClientRect();
  var scale = (this.sourceBlock_ && this.sourceBlock_.workspace &&
      this.sourceBlock_.workspace.scale) || 1;
  /*
   * 起始矩形：内联升级用药丸此刻的样子，直接点开则用字段自己的格子。
   *
   * 药丸是带 scale 变换画出来的，它的圆角在屏幕上也要乘一次缩放 —— 面板里没有变换，
   * 所有量都是屏幕像素。
   */
  var start = fromInline ?
      {x: pill.left + window.pageXOffset, y: pill.top + window.pageYOffset,
        w: pill.width, h: pill.height, r: this.getBorderRadius() * scale} :
      this.fieldRect_();
  this.panelMode_ = true;
  // panelWanted_ 是用户要的尺寸（记住的那个），panelSize_ 是这一刻真正画出来的
  // ——「旁边放不下就缩一点」只改后者，还原和窗口变大时都要能回到前者。
  this.panelWanted_ = Blockly.FieldTextInput.readPanelSize_();
  this.panelSize_ = {w: this.panelWanted_.w, h: this.panelWanted_.h};
  this.panelSearchOpen_ = false;
  this.panelMax_ = false;
  this.panelMatches_ = [];
  this.panelMatchIndex_ = -1;
  this.panelGutterW_ = -1;
  this.panelScrollbarW_ = -1;
  this.panelContentH_ = 0;
  // 背板闭环一共纠了几次。正常是 0；不是 0 就说明有什么在两个盒子之间制造分歧。
  this.panelMirrorFixups_ = 0;
  /*
   * 记下这一刻的值，撤销粒度全靠它。
   *
   * 面板期间每敲一个键仍然会改 text_（积木上要看得见），但那些改动是**静默**的
   * （见 onHtmlInputChange_ 里的 Events.disable）。提交时把 text_ 拨回这个值再正
   * 常 setText 一次，Blockly 的撤销栈上就只留下「这次编辑」一条。面板里的 Ctrl+Z
   * 走的是 textarea 自己的原生撤销栈（逐词逐段，浏览器已经做好了），两边各归各的。
   */
  this.panelOldText_ = this.text_;
  Blockly.utils.addClass(div, 'blocklyFieldPanel');
  // 内联那套的 scale / margin 全部让位：面板的尺寸是用户定的，不该跟着工作区缩放
  // 一起变大变小。位置仍然锚在积木上，所以缩放和滚动照样跟得住。
  div.style.transform = 'none';
  div.style.transformOrigin = '0 0';
  div.style.marginLeft = '0px';
  div.style.marginTop = '0px';
  div.style.transition = '';
  div.style.boxShadow = '';
  this.buildPanelDom_();
  this.paintPanel_();
  // 先定位再排版：位置算完可能会把面板缩一点（旁边放不下整个），排版得按缩完的来。
  this.panelPos_ = this.panelRect_(this.panelSize_.w, this.panelSize_.h);
  this.panelSize_ = {w: this.panelPos_.w, h: this.panelPos_.h};
  this.panelGutterW_ = this.panelGutterWidth_();
  this.layoutPanel_();
  this.updatePanelMirror_();
  this.updatePanelStatus_();
  this.highlightPanelBlock_(true);

  var els = this.panelEls_;
  if (Blockly.FieldTextInput.reducedMotion_()) {
    this.setPanelBox_(this.panelPos_);
    this.setPanelFocusRing_(true);
    return;
  }
  var time = Blockly.FieldTextInput.PANEL_ANIMATION_TIME;
  var ease = Blockly.FieldTextInput.PANEL_EASING;
  els.header.style.opacity = 0;
  els.status.style.opacity = 0;
  els.grips.se.style.opacity = 0;
  if (start) {
    this.setPanelBox_(start);
    div.style.borderRadius = start.r + 'px';
    // 起点不是全透明：完全透明的话前几帧什么都看不见，观感是「凭空出现再长大」，而
    // 不是「从那个格子里长出来」。留一点底，长大的头两帧就已经贴在字段上了。
    div.style.opacity = 0.45;
    // 读一次布局，逼浏览器把上面那几次赋值落实；不读的话它们会和下面的合并，动画
    // 根本不发生。
    this.panelReflow_ = div.offsetHeight;
    div.style.transition = ['left', 'top', 'width', 'height'].map(function(p) {
      return p + ' ' + time + 's ' + ease;
    }).join(', ') + ', border-radius ' + time + 's ' + ease +
        ', opacity ' + (time * 0.5) + 's ' + ease;
    this.setPanelBox_(this.panelPos_);
    div.style.borderRadius = Blockly.FieldTextInput.PANEL_RADIUS + 'px';
    div.style.opacity = 1;
  } else {
    // 积木已经没了（撤销、删除都可能在这一刻发生），量不到字段的格子，就原地淡入。
    this.setPanelBox_(this.panelPos_);
    div.style.opacity = 0;
    this.panelReflow_ = div.offsetHeight;
    div.style.transition = 'opacity ' + time + 's ' + ease;
    div.style.opacity = 1;
  }
  // 头尾晚一点点再淡入：先看见框长出来，再看见里面的东西，层次比一起冒出来清楚。
  var fade = 'opacity ' + time + 's ' + ease + ' ' + (time * 0.45) + 's';
  els.header.style.transition = fade;
  els.status.style.transition = fade;
  els.grips.se.style.transition = fade;
  els.header.style.opacity = 1;
  els.status.style.opacity = 1;
  els.grips.se.style.opacity = 1;
  this.setPanelFocusRing_(true);
};

/**
 * 收起面板：进场动画精确倒放 —— 缩回它长出来的那个格子里。
 *
 * 淡出必须比形变**晚**开始。展开那条 ease-out 把大半个行程挤在头 60ms 里，用在收起
 * 上就成了「啪」地消失（实测 61ms 时不透明度只剩 0.26，人眼根本没看见它缩回去）。所
 * 以收起换一条两头慢的缓动，而且透明度只在后半程才降下来。
 * @private
 */
Blockly.FieldTextInput.prototype.collapsePanel_ = function() {
  var div = Blockly.WidgetDiv.DIV;
  var els = this.panelEls_;
  this.endPanelResize_();
  this.highlightPanelBlock_(false);
  this.panelClosing_ = true;
  // 已经在往回缩了就别再挡着底下的东西了 —— 这两百毫秒里鼠标该能点到画布。
  div.style.pointerEvents = 'none';
  if (Blockly.FieldTextInput.reducedMotion_()) {
    div.style.opacity = 0;
    return;
  }
  var time = Blockly.FieldTextInput.PANEL_CLOSE_TIME;
  var ease = Blockly.FieldTextInput.PANEL_CLOSE_EASING;
  var target = this.fieldRect_();
  if (els) {
    // 头尾条先走：缩到一半还看得见标题和状态栏挤成一团很脏。
    var out = 'opacity ' + (time * 0.45) + 's ' + ease;
    els.header.style.transition = out;
    els.status.style.transition = out;
    els.grips.se.style.transition = out;
    els.header.style.opacity = 0;
    els.status.style.opacity = 0;
    els.grips.se.style.opacity = 0;
  }
  if (target) {
    div.style.transition = ['left', 'top', 'width', 'height'].map(function(p) {
      return p + ' ' + time + 's ' + ease;
    }).join(', ') + ', border-radius ' + time + 's ' + ease +
        ', box-shadow ' + time + 's ' + ease +
        ', opacity ' + (time * 0.45) + 's ' + ease + ' ' + (time * 0.55) + 's';
    this.setPanelBox_(target);
    div.style.borderRadius = target.r + 'px';
    div.style.boxShadow = '';
    div.style.opacity = 0;
  } else {
    // 积木没了，量不到该缩回哪儿，原地淡出。
    div.style.transition = 'opacity ' + time + 's ' + ease;
    div.style.opacity = 0;
  }
};

/**
 * 开始拖尺寸。四条边、四个角走的是同一套逻辑，只是哪几条边跟着指针走不同。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelResizeStart_ = function(e) {
  e.preventDefault();
  e.stopPropagation();
  // 拖动期间必须没有过渡：留着的话每一帧都在追一个 190ms 之后的目标，手感是黏的。
  Blockly.WidgetDiv.DIV.style.transition = '';
  var axis = (e.currentTarget && e.currentTarget.getAttribute &&
      e.currentTarget.getAttribute('data-axis')) || 'se';
  if (this.panelMax_) {
    // 手动拖过就不再算「最大化」了，按钮的按下态也跟着灭。
    this.panelMax_ = false;
    Blockly.utils.removeClass(this.panelEls_.maxBtn, 'blocklyFieldPanelBtnOn');
    this.setPanelMaxIcon_(false);
  }
  var pos = this.panelPos_;
  this.panelDrag_ = {x: e.clientX, y: e.clientY,
    left: pos.x, top: pos.y, w: this.panelSize_.w, h: this.panelSize_.h,
    e: axis.indexOf('e') !== -1, w_: axis.indexOf('w') !== -1,
    s: axis.indexOf('s') !== -1, n: axis.indexOf('n') !== -1};
  this.panelMoveWrapper_ = Blockly.bindEvent_(document, 'mousemove', this,
      this.onPanelResizeMove_);
  this.panelUpWrapper_ = Blockly.bindEvent_(document, 'mouseup', this,
      this.onPanelResizeEnd_);
};

/**
 * 拖把手的过程中。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelResizeMove_ = function(e) {
  var d = this.panelDrag_;
  if (!d) {
    return;
  }
  var margin = Blockly.FieldTextInput.PANEL_MARGIN;
  var gap = Blockly.FieldTextInput.PANEL_GAP;
  var minW = Blockly.FieldTextInput.PANEL_MIN_WIDTH;
  var minH = Blockly.FieldTextInput.PANEL_MIN_HEIGHT;
  var pos = this.panelPos_;
  // 四条边各自能走到哪（页面坐标）：先是视口减去边距。
  var limitL = window.pageXOffset + margin;
  var limitT = window.pageYOffset + margin;
  var limitR = window.pageXOffset + document.documentElement.clientWidth - margin;
  var limitB = window.pageYOffset + document.documentElement.clientHeight - margin;
  // 往积木那一侧长会把它盖住，所以贴着积木的那条边另有上限 —— 面板在积木上方时底边
  // 最多到积木顶边，在下方时顶边最多到积木底边，左右同理。
  var anchor = this.panelAnchorRect_();
  if (anchor && pos.side === 'above') {
    limitB = Math.min(limitB, anchor.top - gap);
  } else if (anchor && pos.side === 'below') {
    limitT = Math.max(limitT, anchor.bottom + gap);
  } else if (anchor && pos.side === 'left') {
    limitR = Math.min(limitR, anchor.left - gap);
  } else if (anchor && pos.side === 'right') {
    limitL = Math.max(limitL, anchor.right + gap);
  }
  var moveX = e.clientX - d.x;
  var moveY = e.clientY - d.y;
  var right = d.left + d.w;
  var bottom = d.top + d.h;
  // 从左边、上边拉时对边不动：先定宽高，再由对边倒推出新的左上角。
  var x = pos.x;
  var y = pos.y;
  var w = this.panelSize_.w;
  var h = this.panelSize_.h;
  if (d.e) {
    w = Math.max(minW, Math.min(d.w + moveX, limitR - d.left));
    x = d.left;
  } else if (d.w_) {
    w = Math.max(minW, Math.min(d.w - moveX, right - limitL));
    x = right - w;
  }
  if (d.s) {
    h = Math.max(minH, Math.min(d.h + moveY, limitB - d.top));
    y = d.top;
  } else if (d.n) {
    h = Math.max(minH, Math.min(d.h - moveY, bottom - limitT));
    y = bottom - h;
  }
  this.panelSize_ = {w: w, h: h};
  this.panelPos_ = {x: x, y: y, w: w, h: h, side: pos.side};
  this.layoutPanel_();
  this.setPanelBox_(this.panelPos_);
  // 宽度一变折行就变，内容的完整高度跟着变，滚动范围也就变了。整块背板重排太贵，
  // 拖动过程中只跟高度，松手时再重排（onPanelResizeEnd_）。
  this.sizePanelContent_();
};

/**
 * 松手：把尺寸记下来。
 * @private
 */
Blockly.FieldTextInput.prototype.onPanelResizeEnd_ = function() {
  if (this.panelDrag_) {
    this.panelWanted_ = {w: this.panelSize_.w, h: this.panelSize_.h};
    Blockly.FieldTextInput.writePanelSize_(this.panelSize_.w, this.panelSize_.h);
    // 宽度变了折行就变了，行号得跟着重排一次。
    this.updatePanelMirror_();
  }
  this.endPanelResize_();
};

/**
 * 拆掉拖动用的临时监听。面板被别的路径关掉（Esc、外点）时也要走这里。
 * @private
 */
Blockly.FieldTextInput.prototype.endPanelResize_ = function() {
  if (this.panelMoveWrapper_) {
    Blockly.unbindEvent_(this.panelMoveWrapper_);
    this.panelMoveWrapper_ = null;
  }
  if (this.panelUpWrapper_) {
    Blockly.unbindEvent_(this.panelUpWrapper_);
    this.panelUpWrapper_ = null;
  }
  this.panelDrag_ = null;
};

/**
 * 收起要不要保留动画。
 *
 * `Blockly.hideChaff` 拿 `noAnimate = true` 调 `WidgetDiv.hide`，面板要把它顶回去
 * ——「点面板外面提交」是最常用的一条关闭路径，它不该是啪一下没了。
 * @return {boolean} 面板开着就返回 true。
 * @private
 */
Blockly.FieldTextInput.prototype.wantsDisposeAnimation_ = function() {
  // 所在的工作区已经被切走了就别演了 —— 收起动画放给谁看，白等两百毫秒。
  return !!this.panelMode_ && Blockly.WidgetDiv.isOwnerVisible();
};

/**
 * 面板关掉之后把状态清干净。
 * @private
 */
Blockly.FieldTextInput.prototype.disposePanel_ = function() {
  this.endPanelResize_();
  this.highlightPanelBlock_(false);
  if (this.panelUpgradeTimer_) {
    window.clearTimeout(this.panelUpgradeTimer_);
    this.panelUpgradeTimer_ = null;
  }
  if (this.panelBlurTimer_) {
    window.clearTimeout(this.panelBlurTimer_);
    this.panelBlurTimer_ = null;
  }
  this.panelPointerDown_ = false;
  if (this.panelBinds_) {
    for (var i = 0; i < this.panelBinds_.length; i++) {
      Blockly.unbindEvent_(this.panelBinds_[i]);
    }
    this.panelBinds_ = null;
  }
  this.panelMode_ = false;
  this.panelClosing_ = false;
  this.panelEls_ = null;
  this.editorScroll_ = null;
  this.panelPos_ = null;
  this.panelSize_ = null;
  this.panelWanted_ = null;
  this.panelMatches_ = null;
  this.panelSearchOpen_ = false;
  this.panelMax_ = false;
  this.panelOldText_ = null;
};

/**
 * Install this text field on a block.
 */
Blockly.FieldTextInput.prototype.init = function() {
  if (this.fieldGroup_) {
    // Field has already been initialized once.
    return;
  }

  /*
   * 影子块通常「就是那个白色输入格」—— 字写在浅底上，所以是深色，也不用再画一个凹槽。
   * 但有一种影子不是输入格：它有自己的身体颜色，字段只是长在它身上的一个名字
   * （声明块 C 口里那块「执行 (…)」）。那种影子按积木上的标签画：白字 + 一个凹槽。
   * 由积木自己在 init 里打开 fieldsOnColouredBody_。
   */
  var notInShadow = !this.sourceBlock_.isShadow() ||
      !!this.sourceBlock_.fieldsOnColouredBody_;

  if (notInShadow) {
    this.className_ += ' blocklyEditableLabel';
  }

  Blockly.FieldTextInput.superClass_.init.call(this);

  // If not in a shadow block, draw a box.
  if (notInShadow) {
    var boxFill = this.sourceBlock_.colourText_ ?
        this.sourceBlock_.getColourSecondary() :
        this.sourceBlock_.getColourTertiary();
    this.box_ = Blockly.utils.createSvgElement('rect',
        {
          'x': 0,
          'y': 0,
          'width': this.size_.width,
          'height': this.size_.height,
          'fill': boxFill
        }
    );
    this.fieldGroup_.insertBefore(this.box_, this.textElement_);
  }
};

/**
 * Close the input widget if this input is being deleted.
 */
Blockly.FieldTextInput.prototype.dispose = function() {
  Blockly.WidgetDiv.hideIfOwner(this);
  Blockly.FieldTextInput.superClass_.dispose.call(this);
};

/**
 * Set the value of this field.
 * @param {?string} newValue New value.
 * @override
 */
Blockly.FieldTextInput.prototype.setValue = function(newValue) {
  if (newValue === null) {
    return;  // No change if null.
  }
  if (this.sourceBlock_) {
    var validated = this.callValidator(newValue);
    // If the new value is invalid, validation returns null.
    // In this case we still want to display the illegal result.
    if (validated !== null) {
      newValue = validated;
    }
  }
  Blockly.Field.prototype.setValue.call(this, newValue);
};

/**
 * Set the text in this field and fire a change event.
 * @param {*} newText New text.
 */
Blockly.FieldTextInput.prototype.setText = function(newText) {
  if (newText === null) {
    // No change if null.
    return;
  }
  newText = String(newText);
  if (newText === this.text_) {
    // No change.
    return;
  }
  if (this.sourceBlock_ && Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockChange(
        this.sourceBlock_, 'field', this.name, this.text_, newText));
  }
  Blockly.Field.prototype.setText.call(this, newText);
};

/**
 * Set the text in this field and fire a change event.
 * @param {string} text New text.
 */
Blockly.FieldTextInput.prototype.updateMenusWithText = function(text) {
  if (this._options) {
    const temporaryOptions = this._options.filter(function(opt) {
      return goog.string.trim(opt.desc).toLocaleUpperCase().includes(
          goog.string.trim(text).toLocaleUpperCase()
      );
    });
    Blockly.FieldTextInput.menuInput_.removeChildren(true);
    Blockly.FieldTextInput.HIGHLIGHT_INDEX = -1;
    this.createMenus(temporaryOptions);
  }
};

/**
 * Set whether this field is spellchecked by the browser.
 * @param {boolean} check True if checked.
 */
Blockly.FieldTextInput.prototype.setSpellcheck = function(check) {
  this.spellcheck_ = check;
};

/**
 * Set the restrictor regex for this text input.
 * Text that doesn't match the restrictor will never show in the text field.
 * @param {?RegExp} restrictor Regular expression to restrict text.
 */
Blockly.FieldTextInput.prototype.setRestrictor = function(restrictor) {
  this.restrictor_ = restrictor;
};

/**
 *  @param {Array.<any>} menuOptions create menus options
 */
Blockly.FieldTextInput.prototype.createMenus = function(menuOptions) {
  this.showMenuOptions_ = menuOptions;
  const contentDiv = Blockly.DropDownDiv.DIV_;
  if (menuOptions.length === 0) {
    contentDiv.style.display = 'none';
  } else {
    contentDiv.style.display = 'block';
  }
  // Maximum of 10 renderings for the first time.
  let maxMenu = Math.min(menuOptions.length, 10);

  const handler = (option, idx) => {
    const {desc, block} = option;
    const key = block.id + desc;
    const svg = Blockly.utils.getBlockSvgImage(block, key);
    if (svg.url) {
      var image = new Image(svg['width'], svg['height']);
      image.src = svg['url'];
      image.alt = desc;
      var menuItem = new goog.ui.MenuItem(image);
      menuItem.setValue(idx);
      Blockly.FieldTextInput.menuInput_.addChild(menuItem, true);
    }
  };

  for (var i = 0; i < maxMenu; i++) {
    handler(menuOptions[i], i);
  }

  if (menuOptions.length > 10) {
    let frameId = null;
    const oldOnHide_ = Blockly.DropDownDiv.onHide_;
    Blockly.DropDownDiv.onHide_ = () => {
      cancelAnimationFrame(frameId);
      oldOnHide_ && oldOnHide_();
    };
    const frameHandler = () => {
      handler(menuOptions[maxMenu], maxMenu);
      maxMenu++;
      if (maxMenu < menuOptions.length) {
        frameId = requestAnimationFrame(frameHandler);
      }
    };
    frameId = requestAnimationFrame(frameHandler);
  }
};

Blockly.FieldTextInput.prototype.handleSetValueToBlock = function(option) {
  Blockly.Events.setGroup(true);
  const xml = document.implementation.createDocument(null, "xml");
  const x = xml.firstChild;
  x.appendChild(option.dom);
  const ids = Blockly.Xml.domToWorkspace(x, this.workspace_);
  const block = this.workspace_.getBlockById(ids[0]);
  const sourceBlockConnections = this.sourceBlock_.getConnections_()[0];
  const localConnection_ = block.getConnections_()[0];
  // _this.widgetDispose_()();
  const closestConnection_ = sourceBlockConnections.dbOpposite_.connections_.find(it =>
    it.x_ === sourceBlockConnections.x_ && it.y_ === sourceBlockConnections.y_);
  localConnection_.connect(closestConnection_);
  Blockly.WidgetDiv.hide(true);
  Blockly.DropDownDiv.hide();
  Blockly.Events.setGroup(false);
};


Blockly.FieldTextInput.prototype.showDropDown = function() {
  const _this = this;
  this.dropDownOpen_ = true;
  this.highlightIndex = -1;
  // hide else dropDown and clear it.
  Blockly.DropDownDiv.hideWithoutAnimation();
  Blockly.DropDownDiv.clearContent();
  const contentDiv = Blockly.DropDownDiv.getContentDiv();
  // set dropDown background color
  var primaryColour = (this.sourceBlock_.isShadow()) ?
  this.sourceBlock_.parentBlock_.getColour() : this.sourceBlock_.getColour();
  Blockly.DropDownDiv.setColour(primaryColour, this.sourceBlock_.getColourTertiary());

  var category = (this.sourceBlock_.isShadow()) ?
  this.sourceBlock_.parentBlock_.getCategory() : this.sourceBlock_.getCategory();
  Blockly.DropDownDiv.setCategory(category);

  // Calculate positioning based on the field position.
  var scale = this.workspace_.scale;
  var bBox = {width: this.size_.width, height: this.size_.height};
  bBox.width *= scale;
  bBox.height *= scale;
  var position = this.fieldGroup_.getBoundingClientRect();
  var primaryX = position.left + bBox.width / 2;
  var primaryY = position.top + bBox.height;
  var secondaryX = primaryX;
  var secondaryY = position.top;

  // var highlightIndex = -1;
  // Set bounds to workspace; show the drop-down.
  Blockly.DropDownDiv.setBoundsElement(this.workspace_.getParentSvg().parentNode);
  Blockly.DropDownDiv.show(
      this, primaryX, primaryY, secondaryX, secondaryY, this.onHide.bind(this));
  // Update colour to look selected.
  if (!this.disableColourChange_) {
    var activeFill = this.sourceBlock_.colourText_ ?
        this.sourceBlock_.getColourSecondary() :
        this.sourceBlock_.getColourTertiary();
    if (this.sourceBlock_.isShadow()) {
      this.sourceBlock_.setShadowColour(activeFill);
    } else if (this.box_) {
      this.box_.setAttribute('fill', activeFill);
    }
  }

  const menu = new goog.ui.Menu();
  Blockly.FieldTextInput.menuInput_ = menu;
  // get blocks
  const toolbox = this.workspace_.getToolbox();
  const toolboxWorkspace = toolbox.flyout_.getWorkspace();
  const topBlocks = toolboxWorkspace.getTopBlocks();
  const fullDom = Blockly.Xml.workspaceToDom(toolboxWorkspace);
  const doms = {};
  const newOptions = [];
  for (const x of fullDom.children) {
    if (x.tagName === "BLOCK") {
      const id = x.getAttribute("id");
      doms[id] = x;
    }
  }
  for (let index = 0; index < topBlocks.length; index++) {
    const block = topBlocks[index];
    const idx = Blockly.FieldTextInput.DROP_DOWN_CODE.findIndex((i) => i === block.type);
    if (idx !== -1) {
      newOptions.push(Blockly.utils.getBlockDesc(block, doms));
    }
  }
  this._options = newOptions;
  this.createMenus(newOptions);

  menu.render(contentDiv);
  var menuDom = menu.getElement();
  function callback(e) {
    var menuItem = e.target;
    if (menuItem) {
      const option = _this.showMenuOptions_[menuItem.getValue()];
      _this.handleSetValueToBlock(option);
    }
  }
  goog.events.listen(menu, goog.ui.Component.EventType.ACTION, callback);
  Blockly.utils.addClass(menuDom, 'blocklyDropdownMenu inputBlocklyDropdownMenu');
};

/**
 * Show the inline free-text editor on top of the text.
 * @param {boolean=} opt_quietInput True if editor should be created without
 *     focus.  Defaults to false.
 * @param {boolean=} opt_readOnly True if editor should be created with HTML
 *     input set to read-only, to prevent virtual keyboards.
 * @param {boolean=} opt_withArrow True to show drop-down arrow in text editor.
 * @param {Function=} opt_arrowCallback Callback for when drop-down arrow clicked.
 * @private
 */
Blockly.FieldTextInput.prototype.showEditor_ = function(
    opt_quietInput, opt_readOnly, opt_withArrow, opt_arrowCallback) {
  if (Blockly.locked) return;

  this.workspace_ = this.sourceBlock_.workspace;
  /*
   * 有的工作区要求「就在积木里改」。
   *
   * 默认那条路是在积木上方浮一个 HTML 输入框（WidgetDiv），它的位置只能一遍遍照着
   * 积木重算 —— 积木一动、外面的面板一做动画，它就对不上。内嵌这条路把输入框放进
   * 字段自己的 <foreignObject> 里：它是积木 SVG 的一部分，积木怎么变换它就怎么变换，
   * 没有「追」这回事。见 showInlineEditor_。
   */
  if (!opt_readOnly && !opt_withArrow && this.workspace_ &&
      this.workspace_.config && this.workspace_.config.inlineFieldEditor) {
    this.showInlineEditor_(opt_quietInput);
    return;
  }
  var quietInput = opt_quietInput || false;
  var readOnly = opt_readOnly || false;
  Blockly.WidgetDiv.show(this, this.sourceBlock_.RTL,
      this.widgetDispose_(), this.widgetDisposeAnimationFinished_(),
      Blockly.FieldTextInput.ANIMATION_TIME);
  var div = Blockly.WidgetDiv.DIV;
  // Apply text-input-specific fixed CSS
  div.className += ' fieldTextInput';

  /*
   * 纯文本字段用 textarea，别的还是原来的 input。
   *
   * 单行的 input 装不下换行，而用户要的是 Shift+Enter 能换行。换成 textarea 之
   * 后要做到「短文本一个像素都不变」：行高撑满内容盒让唯一那行垂直居中、去掉
   * resize 手柄和滚动条，只有真出现第二行时才长高（见 fitEditorHeight_）。
   *
   * 带下拉箭头的（FieldTextDropdown）和只读的不换 —— 前者本来就是选值不是打
   * 字，后者压根不接受输入，换了只是多一份要对齐的样式。
   */
  var multiline = !!this.MULTILINE_EDIT && !this.restrictor_ &&
      !readOnly && !opt_withArrow &&
      // 总闸，见 Blockly.multilineBlockInput 那段说明。
      !!Blockly.multilineBlockInput;
  this.isMultilineEditor_ = multiline;
  // Create the input.
  var htmlInput = multiline ?
      goog.dom.createDom(goog.dom.TagName.TEXTAREA,
          'blocklyHtmlInput blocklyHtmlTextarea') :
      goog.dom.createDom(goog.dom.TagName.INPUT, 'blocklyHtmlInput');
  if (multiline) {
    htmlInput.setAttribute('rows', '1');
    // 不折行：高度只跟真实换行数走，长的单行横向滚动（理由见 css.js 里那段）。
    htmlInput.setAttribute('wrap', 'off');
  }
  htmlInput.setAttribute('spellcheck', this.spellcheck_);
  if (readOnly) {
    htmlInput.setAttribute('readonly', 'true');
  }
  /** @type {!HTMLInputElement} */
  Blockly.FieldTextInput.htmlInput_ = htmlInput;
  if (multiline) {
    /*
     * textarea 从一开始就装在一层容器里。
     *
     * 展开成面板之后，行号栏、高亮背板和 textarea 必须被**同一个滚动条**滚 —— 滚动
     * 跑在合成器线程，scroll 事件是事后才派发到主线程的，谁靠 JS 去追谁就永远慢至少
     * 一帧。这层容器就是那个唯一的滚动条。
     *
     * 它必须在编辑器创建时就存在：等展开面板再套上去，就得给 textarea 换一次父节点，
     * 而换父节点会清掉焦点、选区，还可能连浏览器自己的撤销栈一起清掉。
     *
     * 内联状态下它只是一层贴满内容盒的透明壳 —— 不裁剪、不滚动、不占位，量到的每个
     * 像素和没套时一样。
     */
    this.editorScroll_ = goog.dom.createDom('div', 'blocklyFieldEditorScroll');
    div.appendChild(this.editorScroll_);
    this.editorScroll_.appendChild(htmlInput);
  } else {
    this.editorScroll_ = null;
    div.appendChild(htmlInput);
  }

  if (opt_withArrow) {
    // Move text in input to account for displayed drop-down arrow.
    if (this.sourceBlock_.RTL) {
      htmlInput.style.paddingLeft = (this.arrowSize_ + Blockly.BlockSvg.DROPDOWN_ARROW_PADDING) + 'px';
    } else {
      htmlInput.style.paddingRight = (this.arrowSize_ + Blockly.BlockSvg.DROPDOWN_ARROW_PADDING) + 'px';
    }
    // Create the arrow.
    var dropDownArrow =
        goog.dom.createDom(goog.dom.TagName.IMG, 'blocklyTextDropDownArrow');
    dropDownArrow.setAttribute('src',
        Blockly.mainWorkspace.options.pathToMedia + 'dropdown-arrow-dark.svg');
    dropDownArrow.style.width = this.arrowSize_ + 'px';
    dropDownArrow.style.height = this.arrowSize_ + 'px';
    dropDownArrow.style.top = this.arrowY_ + 'px';
    dropDownArrow.style.cursor = 'pointer';
    // Magic number for positioning the drop-down arrow on top of the text editor.
    var dropdownArrowMagic = '11px';
    if (this.sourceBlock_.RTL) {
      dropDownArrow.style.left = dropdownArrowMagic;
    } else {
      dropDownArrow.style.right = dropdownArrowMagic;
    }
    if (opt_arrowCallback) {
      htmlInput.dropDownArrowMouseWrapper_ = Blockly.bindEvent_(dropDownArrow,
          'mousedown', this, opt_arrowCallback);
    }
    div.appendChild(dropDownArrow);
  }

  htmlInput.value = htmlInput.defaultValue = this.text_;
  htmlInput.oldValue_ = htmlInput.defaultValue;
  /*
   * 编辑器长得和这一格平时一样。
   *
   * 有凹槽的字段（init 里那条 blocklyEditableLabel：字段直接长在积木身上，白字写在
   * 积木自己颜色的凹槽里）平时是白字深底，一点开却弹出一个白底黑字的框 —— 看起来
   * 像在积木上硬贴了一个输入框，而不是在改积木上的那几个字。所以这种字段的编辑器
   * 也画成凹槽：底色取积木的三级色，字和光标仍是白的，选中是一层薄白。
   *
   * 影子块那种「整块就是一格白色输入槽」不走这条：它平时本来就是白底深字。
   */
  if (this.box_) {
    htmlInput.className += ' blocklyLabelInput';
    var labelBg = this.sourceBlock_.colourText_ ?
        this.sourceBlock_.getColourSecondary() :
        this.sourceBlock_.getColourTertiary();
    var labelInk = this.sourceBlock_.colourText_ || '#fff';
    htmlInput.style.backgroundColor = labelBg;
    htmlInput.style.color = labelInk;
    htmlInput.style.caretColor = labelInk;
  }
  this.validate_();
  this.resizeEditor_();
  if (!quietInput) {
    htmlInput.focus();
    if (this.shouldOpenPanel_()) {
      /*
       * 要开面板的，光标落在末尾，不全选（#730）。
       *
       * 全选是给「一格短文本，多半是想整个换掉」准备的。面板装的是一整段长文
       * 本，全选着一个误按就全没了；光标放在末尾既不会误删全文，也方便继续接着输入。
       * 想全选按 Ctrl+A 就是了。
       */
      var endPos = htmlInput.value.length;
      htmlInput.setSelectionRange(endPos, endPos);
    } else {
      htmlInput.select();
      // For iOS only
      htmlInput.setSelectionRange(0, 99999);
    }
  }

  this.bindEvents_(htmlInput, quietInput || readOnly);

  // Add animation transition properties
  var transitionProperties = 'box-shadow ' + Blockly.FieldTextInput.ANIMATION_TIME + 's';
  if (Blockly.BlockSvg.FIELD_TEXTINPUT_ANIMATE_POSITIONING) {
    div.style.transition += ',padding ' + Blockly.FieldTextInput.ANIMATION_TIME + 's,' +
      'width ' + Blockly.FieldTextInput.ANIMATION_TIME + 's,' +
      'height ' + Blockly.FieldTextInput.ANIMATION_TIME + 's,' +
      'margin-left ' + Blockly.FieldTextInput.ANIMATION_TIME + 's';
  }
  div.style.transition = transitionProperties;
  htmlInput.style.transition = 'font-size ' + Blockly.FieldTextInput.ANIMATION_TIME + 's';
  // The animated properties themselves
  htmlInput.style.fontSize = Blockly.BlockSvg.FIELD_TEXTINPUT_FONTSIZE_FINAL + 'pt';
  div.style.boxShadow = '0px 0px 0px 4px ' + Blockly.Colours.fieldShadow;
  // Show drop-down box in the main workspace
  if (this.workspace_ &&
  this.workspace_.config &&
  this.workspace_.config.useInputDropdown &&
  Blockly.showDropdownSearchableDataType) {
    this.showDropDown();
  }
  /*
   * 内联表示不了的内容直接开面板。
   *
   * 排在最后：面板要按最终字号量文本宽度，而字号是上面那句才设上去的。而且这一整
   * 段和上面的内联布局在同一个任务里跑完，中间不会有一帧被画出来 —— 用户看到的只
   * 有面板从字段上展开，不会先闪一下药丸。
   *
   * 安静模式（不聚焦、等着接全局按键）和只读不开：面板是拿来打字的。
   */
  if (!quietInput && !readOnly && this.shouldOpenPanel_()) {
    this.openPanel_(false);
  }
};

/**
 * 现在哪一格开着内嵌编辑器。同一时间只有一个。
 * @type {Blockly.FieldTextInput}
 * @private
 */
Blockly.FieldTextInput.inlineField_ = null;

/**
 * 把正在开着的内嵌编辑器收掉。
 * @param {boolean=} opt_cancel 真表示丢弃这次编辑，把原来的值放回去。
 */
Blockly.FieldTextInput.hideInline = function(opt_cancel) {
  var field = Blockly.FieldTextInput.inlineField_;
  if (field) {
    field.hideInlineEditor_(opt_cancel);
  }
};

/**
 * 就在积木里改这一格。
 *
 * 输入框装在字段自己的 <foreignObject> 里，所以它**就是**积木的一部分：积木换位置、
 * 换大小、跟着面板做动画，它一起走，不需要任何对位代码。字体、颜色、居中方式都照着
 * 这一格平时的样子来，看上去就是光标落进了积木里。
 * @param {boolean=} opt_quietInput 真表示不抢焦点。
 * @private
 */
Blockly.FieldTextInput.prototype.showInlineEditor_ = function(opt_quietInput) {
  if (Blockly.FieldTextInput.inlineField_ === this) {
    return;
  }
  Blockly.FieldTextInput.hideInline();
  if (!this.fieldGroup_ || !this.textElement_) {
    return;
  }
  Blockly.WidgetDiv.hide(true);
  Blockly.DropDownDiv.hideWithoutAnimation();
  Blockly.FieldTextInput.inlineField_ = this;

  var fo = Blockly.utils.createSvgElement('foreignObject',
      {'x': 0, 'y': 0, 'width': 0, 'height': 0}, this.fieldGroup_);
  var input = document.createElementNS('http://www.w3.org/1999/xhtml', 'input');
  input.setAttribute('type', 'text');
  input.setAttribute('class', 'blocklyInlineInput');
  input.setAttribute('spellcheck', String(this.spellcheck_));
  input.value = this.text_;
  fo.appendChild(input);

  /*
   * 字色照这一格平时的样子 —— 直接问那行字现在是什么色，不猜。
   *
   * 长在积木身上的那种是白字（init 里的 blocklyEditableLabel），影子块本身就是一格白底
   * 输入槽，那是主题的深色字。选中的底色也跟着分两种，不然白底上一层白、彩底上一层蓝。
   */
  var ink = '';
  try {
    ink = window.getComputedStyle(this.textElement_).fill || '';
  } catch (e) {
    ink = '';
  }
  if (!ink || ink == 'none') {
    ink = this.box_ ? '#FFFFFF' : '#242731';
  }
  input.style.color = ink;
  input.style.caretColor = ink;
  if (this.box_) {
    input.className += ' blocklyInlineOnBlock';
  }

  this.inlineEditor_ = fo;
  this.inlineInput_ = input;
  this.inlineOldValue_ = this.text_;
  // 画上去的那行字让位给输入框，不然两份叠在一起。
  this.textElement_.style.visibility = 'hidden';
  this.resizeInlineEditor_();

  var field = this;
  this.inlineHandlers_ = [
    Blockly.bindEventWithChecks_(input, 'input', this, function() {
      field.setValue(input.value);
      field.resizeInlineEditor_();
    }),
    Blockly.bindEventWithChecks_(input, 'keydown', this, function(e) {
      if (e.keyCode == goog.events.KeyCodes.ENTER) {
        e.preventDefault();
        field.hideInlineEditor_();
      } else if (e.keyCode == goog.events.KeyCodes.ESC) {
        e.preventDefault();
        field.hideInlineEditor_(true);
      }
      e.stopPropagation();
    }),
    Blockly.bindEventWithChecks_(input, 'blur', this, function() {
      /*
       * 失焦等一拍再收。
       *
       * 输入框长在积木里，积木库有几处会搬这棵子树、或者把焦点抢到画布上，那都是
       * 「这一下点击」自己的动作，不是用户要离开。等一拍，焦点回来了就当没发生。
       */
      setTimeout(function() {
        if (field.inlineInput_ === input && document.activeElement !== input) {
          field.hideInlineEditor_();
        }
      }, 0);
    }),
    // 在输入框里点、拖着选字，都不该传到工作区去（那会当成拖积木）。
    Blockly.bindEventWithChecks_(input, 'mousedown', this, function(e) {
      e.stopPropagation();
    })
  ];

  if (!opt_quietInput) {
    input.focus();
    input.select();
  }
};

/**
 * 让内嵌输入框贴合这一格现在的大小。
 *
 * render_ 每次重画都会叫它，所以打字把这一格撑宽的同时输入框就跟着宽了 —— 两者永远
 * 是同一个矩形。
 * @private
 */
Blockly.FieldTextInput.prototype.resizeInlineEditor_ = function() {
  if (!this.inlineEditor_) {
    return;
  }
  this.inlineEditor_.setAttribute('width', Math.max(this.size_.width, 1));
  this.inlineEditor_.setAttribute('height', Math.max(this.size_.height, 1));
  // 积木上的字基线比正中间低半格（FIELD_TOP_PADDING），输入框也照着落。
  this.inlineEditor_.setAttribute('y', Blockly.BlockSvg.FIELD_TOP_PADDING);
};

/**
 * 收掉内嵌编辑器。
 * @param {boolean=} opt_cancel 真表示把原来的值放回去。
 * @private
 */
Blockly.FieldTextInput.prototype.hideInlineEditor_ = function(opt_cancel) {
  if (!this.inlineEditor_) {
    return;
  }
  var handlers = this.inlineHandlers_ || [];
  for (var i = 0; i < handlers.length; i++) {
    Blockly.unbindEvent_(handlers[i]);
  }
  this.inlineHandlers_ = null;
  goog.dom.removeNode(this.inlineEditor_);
  this.inlineEditor_ = null;
  this.inlineInput_ = null;
  if (Blockly.FieldTextInput.inlineField_ === this) {
    Blockly.FieldTextInput.inlineField_ = null;
  }
  if (this.textElement_) {
    this.textElement_.style.visibility = '';
  }
  if (opt_cancel && this.inlineOldValue_ != null) {
    this.setValue(this.inlineOldValue_);
  }
  this.inlineOldValue_ = null;
};

/**
 * Callback for when the drop-down is hidden.
 */
Blockly.FieldTextInput.prototype.onHide = function() {
  this.dropDownOpen_ = false;
  Blockly.FieldTextInput.HIGHLIGHT_INDEX = -1;
  // Update colour to look selected.
  if (!this.disableColourChange_ && this.sourceBlock_) {
    if (this.sourceBlock_.isShadow()) {
      this.sourceBlock_.clearShadowColour();
    } else if (this.box_) {
      this.box_.setAttribute('fill', this.sourceBlock_.getColour());
    }
  }
};

/**
 * Bind handlers for user input on this field and size changes on the workspace.
 * @param {!HTMLInputElement} htmlInput The htmlInput created in showEditor, to
 *     which event handlers will be bound.
 * @param {boolean} bindGlobalKeypress Whether to bind a keypress listener to enable
 *     keyboard editing without focusing the field.
 * @private
 */
Blockly.FieldTextInput.prototype.bindEvents_ = function(
    htmlInput, bindGlobalKeypress) {
  // Bind to keydown -- trap Enter without IME and Esc to hide.
  htmlInput.onKeyDownWrapper_ =
      Blockly.bindEventWithChecks_(htmlInput, 'keydown', this,
          this.onHtmlInputKeyDown_);
  // Bind to keyup -- trap Enter; resize after every keystroke.
  htmlInput.onKeyUpWrapper_ =
      Blockly.bindEventWithChecks_(htmlInput, 'keyup', this,
          this.onHtmlInputChange_);
  // Bind to keyPress -- repeatedly resize when holding down a key.
  htmlInput.onKeyPressWrapper_ =
      Blockly.bindEventWithChecks_(htmlInput, 'keypress', this,
          this.onHtmlInputChange_);
  // Bind to keyPress -- repeatedly resize when holding down a key.
  // For modern browsers (IE 9+, Chrome, Firefox, etc.) that support the
  // DOM input event, also trigger onHtmlInputChange_ then. The input event
  // is triggered on keypress but after the value of the text input
  // has updated, allowing us to resize the block at that time.
  htmlInput.onInputWrapper_ =
      Blockly.bindEvent_(htmlInput, 'input', this, this.onHtmlInputChange_);
  /*
   * 字号是带过渡动画开出来的（showEditor_ 末尾那句 fontSize）。动画走完之前量到
   * 的是动画前那个小字号，多行编辑器据此算出来的上下内边距会偏大，一行字被顶到
   * 框底下去。动画一结束再量一次就对了。
   */
  htmlInput.onTransitionEndWrapper_ =
      Blockly.bindEvent_(htmlInput, 'transitionend', this, this.resizeEditor_);
  htmlInput.onWorkspaceChangeWrapper_ = this.resizeEditor_.bind(this);
  this.workspace_.addChangeListener(htmlInput.onWorkspaceChangeWrapper_);

  if (bindGlobalKeypress) {
    htmlInput.onDocumentKeyDownWrapper_ =
      Blockly.bindEventWithChecks_(document, 'keydown', this,
          this.onDocumentKeyDown_);
  }
};

/**
 * Unbind handlers for user input and workspace size changes.
 * @param {!HTMLInputElement} htmlInput The html for this text input.
 * @private
 */
Blockly.FieldTextInput.prototype.unbindEvents_ = function(htmlInput) {
  Blockly.unbindEvent_(htmlInput.onKeyDownWrapper_);
  Blockly.unbindEvent_(htmlInput.onKeyUpWrapper_);
  Blockly.unbindEvent_(htmlInput.onKeyPressWrapper_);
  Blockly.unbindEvent_(htmlInput.onInputWrapper_);
  if (htmlInput.onTransitionEndWrapper_) {
    Blockly.unbindEvent_(htmlInput.onTransitionEndWrapper_);
    htmlInput.onTransitionEndWrapper_ = null;
  }
  this.workspace_.removeChangeListener(
      htmlInput.onWorkspaceChangeWrapper_);

  // Remove document handler only if it was added (e.g. in quiet mode)
  if (htmlInput.onDocumentKeyDownWrapper_) {
    Blockly.unbindEvent_(htmlInput.onDocumentKeyDownWrapper_);
  }
};

/**
 * @param {!Event} event Keyboard event.
 */
Blockly.FieldTextInput.prototype.handleKeyDown = function(event) {
  var highlightClassName = 'goog-menuitem-highlight';
  let highlightIndex = Blockly.FieldTextInput.HIGHLIGHT_INDEX;
  if (event.key === "ArrowDown" || event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const menu = Blockly.FieldTextInput.menuInput_;
    var totalChild = menu.getChildCount();
    if (totalChild === 0) {
      return;
    }
    highlightIndex !== -1 &&
      Blockly.utils.removeClass(menu.getChildAt(highlightIndex).getElement(), highlightClassName);
    if (event.key === 'ArrowDown') {
      highlightIndex = (highlightIndex + 1) % totalChild;
    } else {
      highlightIndex = (highlightIndex + totalChild - 1) % totalChild;
    }
    Blockly.FieldTextInput.HIGHLIGHT_INDEX = highlightIndex;
    var currentMenu = menu.getChildAt(highlightIndex).getElement();
    Blockly.utils.addClass(currentMenu, highlightClassName);
    // 计算scroll滚动
    var menuContent = menu.getElement();
    var currentMenuTop = currentMenu.offsetTop;
    // var currentMenuBottom = currentMenu.offsetTop + currentMenu.offsetHeight;

    var scrollTop = menuContent.scrollTop;
    var scrollHeight = menuContent.offsetHeight;
    var scrollEnd = scrollTop + scrollHeight;
    if (scrollTop > currentMenuTop - 30) {
      menuContent.scrollTop = currentMenuTop - 30;
    } else if (currentMenuTop > scrollEnd) {
      menuContent.scrollTop = currentMenuTop - scrollHeight;
    }
    return;
  }
  if (event.key === 'Enter') {
    const option = this.showMenuOptions_[highlightIndex];
    this.handleSetValueToBlock(option);
    return;
  }
};


/**
 * Handle key down to the editor.
 * @param {!Event} e Keyboard event.
 * @private
 */
Blockly.FieldTextInput.prototype.onHtmlInputKeyDown_ = function(e) {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  var tabKey = 9, enterKey = 13, escKey = 27, fKey = 70;
  if (this.panelMode_ && e.keyCode == fKey && (e.ctrlKey || e.metaKey)) {
    // 挡掉浏览器自带的查找 —— 它找的是整个页面，在一个 textarea 里没有意义。
    e.preventDefault();
    e.stopPropagation();
    this.openPanelSearch_();
    return;
  }
  if (this.panelMode_ && this.panelSearchOpen_ && e.keyCode == escKey) {
    // Esc 分两层：先收查找栏，再按一次才关面板。
    e.preventDefault();
    e.stopPropagation();
    this.closePanelSearch_();
    return;
  }
  if (e.keyCode == enterKey && !(this.dropDownOpen_ && Blockly.FieldTextInput.HIGHLIGHT_INDEX !== -1)) {
    if (this.isMultilineEditor_ && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      /*
       * Shift+Enter / Ctrl+Enter 换行，单独 Enter 仍然是提交并关掉编辑器。
       *
       * 两种组合都自己插，不再让 Shift+Enter 走浏览器默认：内联编辑器插完这一下
       * 就要就地升级成面板，而形变动画的起点是**插入之前**那个药丸的样子。插入的
       * 时机握在自己手里才量得到它。插完自己调一次 resize：手动改 value 不会触发
       * input 事件。
       */
      e.preventDefault();
      var pill = this.panelMode_ ?
          null : Blockly.WidgetDiv.DIV.getBoundingClientRect();
      this.insertNewline_(htmlInput);
      // 只升不降：编到一半框忽然缩回内联比不展开更吓人，所以没有反向的自动降级。
      if (!this.panelMode_) {
        this.openPanel_(true, pill);
      }
      return;
    }
    // 单独 Enter：先拦掉 textarea 的默认插入，再提交，免得值里多一个换行。
    e.preventDefault();
    Blockly.WidgetDiv.hide();
    Blockly.DropDownDiv.hideWithoutAnimation();
  } else if (e.keyCode == escKey) {
    htmlInput.value = htmlInput.defaultValue;
    Blockly.WidgetDiv.hide();
    Blockly.DropDownDiv.hideWithoutAnimation();
  } else if (e.keyCode == tabKey) {
    Blockly.WidgetDiv.hide();
    Blockly.DropDownDiv.hideWithoutAnimation();
    this.sourceBlock_.tab(this, !e.shiftKey);
    e.preventDefault();
  } else if (this.dropDownOpen_ && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
    this.handleKeyDown(e);
    // drop down addEventListener down up enter
  }
};

/**
 * 在光标处插一个换行。
 *
 * @param {!HTMLTextAreaElement} htmlInput 编辑器。
 * @private
 */
Blockly.FieldTextInput.prototype.insertNewline_ = function(htmlInput) {
  /*
   * 走 execCommand 而不是直接改 value。
   *
   * 直接给 textarea 的 value 赋值会把浏览器的原生撤销栈**清空** —— 面板里的
   * Ctrl+Z 靠的正是那个栈（逐词逐段撤销），换行一插撤销就断了。execCommand 的
   * insertText 是「像用户敲的一样」插入，撤销栈完整保留。
   *
   * 它在别的引擎上可能没实现（返回 false 或抛），那就退回原来那套：撤销栈没了总比
   * 换行插不进去强。
   */
  var ok = false;
  try {
    ok = document.execCommand('insertText', false, '\n');
  } catch (err) {
    ok = false;
  }
  if (!ok) {
    var start = htmlInput.selectionStart;
    var end = htmlInput.selectionEnd;
    var value = htmlInput.value;
    htmlInput.value = value.substring(0, start) + '\n' + value.substring(end);
    htmlInput.selectionStart = htmlInput.selectionEnd = start + 1;
  }
  this.resizeEditor_();
  this.refreshPanel_();
};

Blockly.FieldTextInput.prototype.onDocumentKeyDown_ = function(e) {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  var targetMatches = e.target === htmlInput;
  var targetIsInput = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA';
  if (targetMatches || !targetIsInput) { // Ignore keys into other inputs
    htmlInput.removeAttribute('readonly');
    htmlInput.value = ''; // Reset the input, new value is picked up by input keypress
    htmlInput.focus();
    Blockly.unbindEvent_(htmlInput.onDocumentKeyDownWrapper_);
    htmlInput.onDocumentKeyDownWrapper_ = null;
  }
};

/**
 * Key codes that are whitelisted from the restrictor.
 * These are only needed and used on Gecko (Firefox).
 * See: https://github.com/LLK/scratch-blocks/issues/503.
 */
Blockly.FieldTextInput.GECKO_KEYCODE_WHITELIST = [
  97, // Select all, META-A.
  99, // Copy, META-C.
  118, // Paste, META-V.
  120 // Cut, META-X.
];

/**
 * Handle a change to the editor.
 * @param {!Event} e Keyboard event.
 * @private
 */
Blockly.FieldTextInput.prototype.onHtmlInputChange_ = function(e) {
  // Check if the key matches the restrictor.
  // don't check when verify_when_blur_
  if (e.type === 'keypress' && this.restrictor_ && !this.verify_when_blur_) {
    var keyCode;
    var isWhitelisted = false;
    if (goog.userAgent.GECKO) {
      // e.keyCode is not available in Gecko.
      keyCode = e.charCode;
      // Gecko reports control characters (e.g., left, right, copy, paste)
      // in the key event - whitelist these from being restricted.
      // < 32 and 127 (delete) are control characters.
      // See: http://www.theasciicode.com.ar/ascii-control-characters/delete-ascii-code-127.html
      if (keyCode < 32 || keyCode == 127) {
        isWhitelisted = true;
      } else if (e.metaKey || e.ctrlKey) {
        // For combos (ctrl-v, ctrl-c, etc.), Gecko reports the ASCII letter
        // and the metaKey/ctrlKey flags.
        isWhitelisted = Blockly.FieldTextInput.GECKO_KEYCODE_WHITELIST.indexOf(keyCode) > -1;
      }
    } else {
      keyCode = e.keyCode;
    }
    var char = String.fromCharCode(keyCode);
    if (!isWhitelisted && !this.restrictor_.test(char) && e.preventDefault) {
      // Failed to pass restrictor.
      e.preventDefault();
      return;
    }
  }
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  // Update source block.
  var text = goog.string.trim(htmlInput.value);
  if (text !== htmlInput.oldValue_) {
    htmlInput.oldValue_ = text;
    this.updateMenusWithText(text);
    if (this.panelMode_) {
      /*
       * 面板期间静默改。
       *
       * 积木上仍然要跟着变（正在编哪一块得看得见），但这些中间状态不该一个一个进
       * Blockly 的撤销栈 —— 在一个文本编辑器里「Ctrl+Z 退一个字」是缺陷。提交时
       * maybeSaveEdit_ 会补一条从打开面板那一刻到最终值的记录，撤销栈上就只有这一
       * 条。面板里的 Ctrl+Z 走 textarea 自己的原生栈，逐词逐段，浏览器已经做好了。
       */
      Blockly.Events.disable();
      try {
        this.setText(text);
      } finally {
        Blockly.Events.enable();
      }
    } else {
      this.setText(text);
    }
    this.validate_();
  } else if (goog.userAgent.WEBKIT) {
    // Cursor key.  Render the source block to show the caret moving.
    // Chrome only (version 26, OS X).
    this.sourceBlock_.render();
  }
  this.refreshPanel_();
  this.resizeEditor_();
  // 内联里打着打着变长了也要升级 —— 「新建积木、点进去、打一大段」是最常见的一条路。
  this.maybeUpgradeToPanel_();
};

/**
 * 上游在这里按校验结果给输入框加 blocklyInvalidInput 样式；编辑器不显示这种样式，
 * 所以留空（调用方仍然会调它）。
 * @private
 */
Blockly.FieldTextInput.prototype.validate_ = function() {
};

/**
 * 现在编辑的这段文本算不算「长文本」。
 *
 * 两种算长：里面有换行，或者它在积木上已经被截断了（也就是画不下）。别的都按原
 * 来那套贴着字段算宽度，行为一点不变。
 *
 * @return {boolean} 长文本返回 true。
 * @private
 */
Blockly.FieldTextInput.prototype.needsLongEditor_ = function() {
  if (!this.isMultilineEditor_) {
    return false;
  }
  var value = String(Blockly.FieldTextInput.htmlInput_.value);
  if (value.indexOf('\n') !== -1) {
    return true;
  }
  if (!this.shouldTruncate_()) {
    return false;
  }
  // 和 updateTextNode_ 里量的是同一份文本（空白已换成不断行空格），免得两处对
  // 「画得下画不下」给出不同答案。
  var shown = value.replace(/\s/g, Blockly.Field.NBSP);
  return Blockly.Field.getTextWidth(shown, this.className_) >
      Blockly.Field.MAX_DISPLAY_WIDTH;
};

/**
 * 长文本编辑器该多宽（已缩放的像素，和调用方的 width 同一单位）。
 *
 * @param {number} width 按原来那套算出来的宽度。
 * @param {number} scale 工作区缩放。
 * @return {number} 新的宽度。
 * @private
 */
Blockly.FieldTextInput.prototype.longEditorWidth_ = function(width, scale) {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  var lines = String(htmlInput.value).split('\n');
  var content = 0;
  for (var i = 0; i < lines.length; i++) {
    content = Math.max(content, Blockly.scratchBlocksUtils.measureText(
        htmlInput.style.fontSize, htmlInput.style.fontFamily,
        htmlInput.style.fontWeight, lines[i]));
  }
  content += Blockly.FieldTextInput.TEXT_MEASURE_PADDING_MAGIC;

  // 上限：画布可视宽度的一半（见 inlineMaxWidth_，和「要不要开面板」用的是同一条
  // 线 —— 顶到这个宽度还画不下的内容，本来就该换面板了）。
  var maxUnscaled = this.inlineMaxWidth_(scale);
  var unscaled = Math.max(content, width / scale,
      Blockly.FieldTextInput.LONG_EDIT_MIN_WIDTH);
  return Math.min(unscaled, maxUnscaled) * scale;
};

/**
 * 按内容把多行编辑器调到该有的高度，返回 WidgetDiv 的高度（未缩放）。
 *
 * 先用固定行高、零内边距量一次，`scrollHeight` 就正好是「行数 × 行高」（包含用
 * 户敲的换行和折行）。然后：
 *
 *   - 只有一行：行高设成内容盒的高度，那一行就正好垂直居中 —— 这是原来那个
 *     `<input>` 的表现（input 天生把唯一一行居中），也是「短文本一个像素都不变」
 *     的关键。高度还是 FIELD_HEIGHT_MAX_EDIT。
 *   - 多行：换成固定行高，上下各留 (FIELD_HEIGHT_MAX_EDIT - 行高) / 2，所以第一
 *     行的位置和单行时一模一样，只是下面接着长。超过 EDIT_MAX_LINES 行就在里面
 *     滚动，不无限长。
 *
 * @return {number} WidgetDiv 的高度，像素（未缩放，含 1px 边框）。
 * @private
 */
Blockly.FieldTextInput.prototype.fitEditorHeight_ = function() {
  var ta = Blockly.FieldTextInput.htmlInput_;
  var lineHeight = Blockly.FieldTextInput.EDIT_LINE_HEIGHT;
  ta.style.lineHeight = lineHeight + 'px';
  ta.style.padding = '0px';
  ta.style.height = 'auto';
  ta.style.overflowY = 'hidden';
  /*
   * 行数按值里真实的换行数算，不看 scrollHeight。
   *
   * scrollHeight 反映的是**折出来**多少行。以前按它算，一段没有任何换行的长文本
   * 会被折成十几行、把编辑器撑成一个盖住整块积木的大白框——用户一次 Shift+Enter
   * 都没按过，却拿到了多行编辑器。现在不折行（wrap=off），高度只由 \n 决定。
   */
  var lines = Math.max(1, (ta.value.match(/\n/g) || []).length + 1);
  if (lines <= 1) {
    /*
     * 单行：行高交回 normal，再用上下内边距把这一行顶到正中间。
     *
     * 不能图省事把行高撑成内容盒那么高 —— 那样字是居中了，但**选中时的高亮**会
     * 跟着行盒一起变高，比原来的 <input> 厚一圈（实测上下各多 5 个像素）。行高
     * 保持 normal、靠内边距居中，画出来的每个像素才和原来一样。
     */
    ta.style.lineHeight = 'normal';
    ta.style.textAlign = '';
    var natural = ta.scrollHeight;
    // 交还给 CSS 的 height:100%，这时 clientHeight 就是内容盒的高度。
    ta.style.height = '';
    var slack = Math.max(0, (ta.clientHeight - natural) / 2);
    ta.style.padding = slack + 'px 0px';
    return Blockly.BlockSvg.FIELD_HEIGHT_MAX_EDIT + 1;
  }
  // 交还给 CSS 的 height:100%。
  ta.style.height = '';
  var pad = (Blockly.BlockSvg.FIELD_HEIGHT_MAX_EDIT - lineHeight) / 2;
  ta.style.padding = pad + 'px 0px';
  // 多行时居中排版没法看（每行长短不一），靠左。单行仍然是 CSS 里的居中。
  ta.style.textAlign = 'left';
  var shown = Math.min(lines, Blockly.FieldTextInput.EDIT_MAX_LINES);
  ta.style.overflowY =
      lines > Blockly.FieldTextInput.EDIT_MAX_LINES ? 'auto' : 'hidden';
  return (shown * lineHeight) + (2 * pad) + 1;
};

/**
 * 把编辑器挪回窗口里。
 *
 * `transform-origin` 是 `0 0`，所以画在屏幕上的框就是从 left/top 往右下铺开
 * 「宽 × scale」这么大。靠近右边缘的字段如果不管，编辑器会有一半在屏幕外面。
 * 挪的是 margin，`left` 仍然锚在字段上（那是动画用的基准）。
 *
 * @param {!Element} div WidgetDiv。
 * @param {!goog.math.Coordinate} xy 字段的绝对位置。
 * @param {number} width 编辑器宽度（已缩放）。
 * @param {number} scale 工作区缩放。
 * @private
 */
Blockly.FieldTextInput.prototype.keepEditorOnScreen_ = function(
    div, xy, width, scale) {
  var margin = Blockly.FieldTextInput.EDIT_VIEWPORT_MARGIN;
  // 移动端软键盘弹出时 visualViewport 会缩小而 clientHeight 可能不变，优先读 visualViewport（#575）。
  var vv = window.visualViewport;
  var vpLeft = vv ? vv.offsetLeft : 0;
  var vpTop = vv ? vv.offsetTop : 0;
  var viewportWidth = vv ? vv.width : document.documentElement.clientWidth;
  var viewportHeight = vv ? vv.height : document.documentElement.clientHeight;
  var visualWidth = width + scale;
  var marginLeft = parseFloat(div.style.marginLeft) || 0;
  var left = xy.x + marginLeft;
  if (left + visualWidth > vpLeft + viewportWidth - margin) {
    left = vpLeft + viewportWidth - margin - visualWidth;
  }
  if (left < vpLeft + margin) {
    left = vpLeft + margin;
  }
  div.style.marginLeft = (left - xy.x) + 'px';

  var visualHeight = (parseFloat(div.style.height) || 0) * scale;
  var top = xy.y;
  if (top + visualHeight > vpTop + viewportHeight - margin) {
    top = Math.max(vpTop + margin, vpTop + viewportHeight - margin - visualHeight);
    div.style.top = top + 'px';
  }
  if (top < vpTop + margin) {
    div.style.top = (vpTop + margin) + 'px';
  }
};

/**
 * Resize the editor and the underlying block to fit the text.
 * @private
 */
Blockly.FieldTextInput.prototype.resizeEditor_ = function() {
  /*
   * 面板自己管几何。
   *
   * 它的尺寸是用户拖出来的、位置是绕着积木算的，跟字段有多宽一点关系都没有。这里
   * 要是继续按字段算一遍，每敲一个键都会把面板打回药丸的大小。
   */
  if (this.panelMode_) {
    return;
  }
  var scale = this.sourceBlock_.workspace.scale;
  var div = Blockly.WidgetDiv.DIV;

  var initialWidth;
  if (this.sourceBlock_.isShadow()) {
    initialWidth = this.sourceBlock_.getHeightWidth().width * scale;
  } else {
    initialWidth = this.size_.width * scale;
  }

  var width;
  if (Blockly.BlockSvg.FIELD_TEXTINPUT_EXPAND_PAST_TRUNCATION) {
    // Resize the box based on the measured width of the text, pre-truncation
    var textWidth = Blockly.scratchBlocksUtils.measureText(
        Blockly.FieldTextInput.htmlInput_.style.fontSize,
        Blockly.FieldTextInput.htmlInput_.style.fontFamily,
        Blockly.FieldTextInput.htmlInput_.style.fontWeight,
        Blockly.FieldTextInput.htmlInput_.value
    );
    // Size drawn in the canvas needs padding and scaling
    textWidth += Blockly.FieldTextInput.TEXT_MEASURE_PADDING_MAGIC;
    textWidth *= scale;
    width = textWidth;
  } else {
    // Set width to (truncated) block size.
    width = initialWidth;
  }
  // The width must be at least FIELD_WIDTH and at most FIELD_WIDTH_MAX_EDIT
  width = Math.max(width, Blockly.BlockSvg.FIELD_WIDTH_MIN_EDIT * scale);
  width = Math.min(width, Blockly.BlockSvg.FIELD_WIDTH_MAX_EDIT * scale);
  /*
   * 长文本单独一套宽度。
   *
   * 上面那套是贴着积木字段算的，而字段被截断之后积木是窄的 —— 编辑一段几百字的
   * 文本却只给一个 240px 的框，比不截断还难受。所以只要内容是「被截过的」或者
   * 「本来就带换行」，就改成按内容算：不小于 LONG_EDIT_MIN_WIDTH，最大到画布可
   * 视宽度的一半，再宽就在里面折行。
   *
   * 短文本一个字节都不走这条路，行为和改之前完全一样。
   */
  var longEdit = this.needsLongEditor_();
  if (longEdit) {
    width = this.longEditorWidth_(width, scale);
  }
  // Add 1px to width and height to account for border (pre-scale)
  div.style.width = (width / scale + 1) + 'px';
  div.style.height = (Blockly.BlockSvg.FIELD_HEIGHT_MAX_EDIT + 1) + 'px';
  div.style.transform = 'scale(' + scale + ')';
  // 高度按内容定，必须排在宽度之后 —— 折不折行取决于宽度。
  if (this.isMultilineEditor_) {
    div.style.height = this.fitEditorHeight_() + 'px';
  }

  // Use margin-left to animate repositioning of the box (value is unscaled).
  // This is the difference between the default position and the positioning
  // after growing the box.
  div.style.marginLeft = -0.5 * (width - initialWidth) + 'px';

  // Add 0.5px to account for slight difference between SVG and CSS border
  var borderRadius = this.getBorderRadius() + 0.5;
  div.style.borderRadius = borderRadius + 'px';
  Blockly.FieldTextInput.htmlInput_.style.borderRadius = borderRadius + 'px';
  // Pull stroke colour from the existing shadow block
  var strokeColour = this.sourceBlock_.getColourTertiary();
  div.style.borderColor = strokeColour;

  var xy = this.getAbsoluteXY_();
  // Account for border width, post-scale
  xy.x -= scale / 2;
  xy.y -= scale / 2;
  // In RTL mode block fields and LTR input fields the left edge moves,
  // whereas the right edge is fixed.  Reposition the editor.
  if (this.sourceBlock_.RTL) {
    xy.x += width;
    xy.x -= div.offsetWidth * scale;
    xy.x += 1 * scale;
  }
  // Shift by a few pixels to line up exactly.
  xy.y += 1 * scale;
  if (goog.userAgent.GECKO && Blockly.WidgetDiv.DIV.style.top) {
    // Firefox mis-reports the location of the border by a pixel
    // once the WidgetDiv is moved into position.
    xy.x += 2 * scale;
    xy.y += 1 * scale;
  }
  if (goog.userAgent.WEBKIT) {
    xy.y -= 1 * scale;
  }
  // Finally, set the actual style
  div.style.left = xy.x + 'px';
  div.style.top = xy.y + 'px';
  // 长了之后或移动端软键盘缩窄可视区时可能顶出屏幕，往回让一让。位置仍然锚在字段上，只是不许越界（#575）。
  if (longEdit || this.isMultilineEditor_ || window.visualViewport) {
    this.keepEditorOnScreen_(div, xy, width, scale);
  }

  //CCW: adjust custom reporter
  if (this.sourceBlock_.isReporter_ && this.sourceBlock_.type === 'procedures_declaration') {
    borderRadius = Blockly.BlockSvg.TEXT_FIELD_CORNER_RADIUS + 0.5;
    div.style.borderRadius = borderRadius + 'px';
    Blockly.FieldTextInput.htmlInput_.style.borderRadius = borderRadius + 'px';
    var list = this.sourceBlock_.procCode_.split(' %').filter(function(str) {
      return !(str === 'b' || str === 's');
    });
    if (list.length === 1) { //CCW: only adjust layout when there is only one text label
      div.style.marginLeft = '10px';
      div.style.marginTop = '5px';
    }
  }
};

/**
 * Border radius for drawing this field, called when rendering the owning shadow block.
 * @return {Number} Border radius in px.
*/
Blockly.FieldTextInput.prototype.getBorderRadius = function() {
  if (this.sourceBlock_.getOutputShape() == Blockly.OUTPUT_SHAPE_ROUND) {
    return Blockly.BlockSvg.NUMBER_FIELD_CORNER_RADIUS;
  }
  return Blockly.BlockSvg.TEXT_FIELD_CORNER_RADIUS;
};

/**
 * Close the editor, save the results, and start animating the disposal of elements.
 * @return {!Function} Closure to call on destruction of the WidgetDiv.
 * @private
 */
Blockly.FieldTextInput.prototype.widgetDispose_ = function() {
  var thisField = this;
  return function() {
    var div = Blockly.WidgetDiv.DIV;
    var htmlInput = Blockly.FieldTextInput.htmlInput_;
    /*
     * 挂着的那个「要不要升级成面板」的定时器现在就得撤。
     *
     * 收起动画还要跑两百多毫秒，这期间 WidgetDiv 的 owner_ 和 htmlInput_ 都还在，
     * 定时器一响就会在正在关掉的编辑器上开一个面板。
     */
    if (thisField.panelUpgradeTimer_) {
      window.clearTimeout(thisField.panelUpgradeTimer_);
      thisField.panelUpgradeTimer_ = null;
    }
    // Save the edit (if it validates).
    thisField.maybeSaveEdit_(thisField.prefix);

    thisField.unbindEvents_(htmlInput);
    if (htmlInput.dropDownArrowMouseWrapper_) {
      Blockly.unbindEvent_(htmlInput.dropDownArrowMouseWrapper_);
    }
    if (!Blockly.showDropdownSearchableDataType) {
      Blockly.Events.setGroup(false);
    }


    // Animation of disposal
    if (thisField.panelMode_) {
      // 面板有自己的收起动画（进场倒放），不能再按字段尺寸缩一次 —— 那会让它先塌
      // 成一条药丸再消失。
      thisField.collapsePanel_();
      return;
    }
    htmlInput.style.fontSize = Blockly.BlockSvg.FIELD_TEXTINPUT_FONTSIZE_INITIAL + 'pt';
    div.style.boxShadow = '';
    // Resize to actual size of final source block.
    if (thisField.sourceBlock_) {
      if (thisField.sourceBlock_.isShadow()) {
        var size = thisField.sourceBlock_.getHeightWidth();
        div.style.width = (size.width + 1) + 'px';
        div.style.height = (size.height + 1) + 'px';
      } else {
        div.style.width = (thisField.size_.width + 1) + 'px';
        div.style.height = (Blockly.BlockSvg.FIELD_HEIGHT_MAX_EDIT + 1) + 'px';
      }
    }
    div.style.marginLeft = 0;
  };
};

/**
 * Final disposal of the text field's elements and properties.
 * @return {!Function} Closure to call on finish animation of the WidgetDiv.
 * @private
 */
Blockly.FieldTextInput.prototype.widgetDisposeAnimationFinished_ = function() {
  var thisField = this;
  return function() {
    thisField.disposePanel_();
    // Delete style properties.
    var style = Blockly.WidgetDiv.DIV.style;
    style.width = 'auto';
    style.height = 'auto';
    style.fontSize = '';
    // Reset class
    Blockly.WidgetDiv.DIV.className = 'blocklyWidgetDiv';
    // Remove all styles
    Blockly.WidgetDiv.DIV.removeAttribute('style');
    Blockly.FieldTextInput.htmlInput_.style.transition = '';
    Blockly.FieldTextInput.htmlInput_ = null;
  };
};

Blockly.FieldTextInput.prototype.maybeSaveEdit_ = function(prefix) {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  // Save the edit (if it validates).
  var text = htmlInput.value;
  if (prefix && !text.startsWith(prefix)) {
    text = prefix + text;
  }
  if (this.sourceBlock_) {
    var text1 = this.callValidator(text);
    if (text1 === null) {
      // Invalid edit.
      text = htmlInput.defaultValue;
    } else {
      // Validation function has changed the text.
      text = text1;
      if (this.onFinishEditing_) {
        this.onFinishEditing_(text);
      }
    }
  }
  if (this.panelMode_ && this.panelOldText_ !== null) {
    /*
     * 把 text_ 拨回打开面板那一刻的值，再正常 setText 一次。
     *
     * 面板期间的每一次输入都是静默改的（见 onHtmlInputChange_），所以到这里
     * `text_` 已经等于最终值了，直接 setText 会因为「没变化」而一个事件都不发。先
     * 悄悄退回起点，下面那句才发得出**唯一**的一条 old→new 记录 —— 这就是「一次编
     * 辑 = 一步撤销」。
     *
     * Esc 也走这条路：它把 value 恢复成了原值，于是 text 等于 panelOldText_，
     * setText 判定无变化、不发事件，撤销栈上干干净净。
     */
    var opened = this.panelOldText_;
    this.panelOldText_ = null;
    Blockly.Events.disable();
    try {
      this.setText(opened);
    } finally {
      Blockly.Events.enable();
    }
  }
  this.setText(text);
  this.sourceBlock_.rendered && this.sourceBlock_.render();
};

/**
 * Ensure that only a number may be entered.
 * @param {string} text The user's text.
 * @return {?string} A string representing a valid number, or null if invalid.
 */
Blockly.FieldTextInput.numberValidator = function(text) {
  console.warn('Blockly.FieldTextInput.numberValidator is deprecated. ' +
               'Use Blockly.FieldNumber instead.');
  if (text === null) {
    return null;
  }
  text = String(text);
  // TODO: Handle cases like 'ten', '1.203,14', etc.
  // 'O' is sometimes mistaken for '0' by inexperienced users.
  text = text.replace(/O/ig, '0');
  // Strip out thousands separators.
  text = text.replace(/,/g, '');
  var n = parseFloat(text || 0);
  return isNaN(n) ? null : String(n);
};

/**
 * Ensure that only a nonnegative integer may be entered.
 * @param {string} text The user's text.
 * @return {?string} A string representing a valid int, or null if invalid.
 */
Blockly.FieldTextInput.nonnegativeIntegerValidator = function(text) {
  var n = Blockly.FieldTextInput.numberValidator(text);
  if (n) {
    n = String(Math.max(0, Math.floor(n)));
  }
  return n;
};

Blockly.Field.register('field_input', Blockly.FieldTextInput);
