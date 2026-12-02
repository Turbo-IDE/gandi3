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
 * @fileoverview Image field.  Used for pictures, icons, etc.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.FieldImage');

goog.require('Blockly.Field');
goog.require('goog.dom');
goog.require('goog.math.Size');
goog.require('goog.userAgent');


/**
 * Class for an image on a block.
 * @param {string} src The URL of the image.
 * @param {number} width Width of the image.
 * @param {number} height Height of the image.
 * @param {string=} opt_alt Optional alt text for when block is collapsed.
 * @param {boolean} flip_rtl Whether to flip the icon in RTL
 * @extends {Blockly.Field}
 * @constructor
 */
Blockly.FieldImage = function(src, width, height, opt_alt, flip_rtl) {
  this.sourceBlock_ = null;

  // Ensure height and width are numbers.  Strings are bad at math.
  this.height_ = Number(height);
  this.width_ = Number(width);
  this.size_ = new goog.math.Size(this.width_, this.height_);
  this.text_ = opt_alt || '';
  this.flipRTL_ = flip_rtl;
  this.setValue(src);
};
goog.inherits(Blockly.FieldImage, Blockly.Field);

/**
 * Construct a FieldImage from a JSON arg object,
 * dereferencing any string table references.
 * @param {!Object} options A JSON object with options (src, width, height, alt,
 *     and flipRtl/flip_rtl).
 * @returns {!Blockly.FieldImage} The new field instance.
 * @package
 * @nocollapse
 */
Blockly.FieldImage.fromJson = function(options) {
  var src = Blockly.utils.replaceMessageReferences(options['src']);
  var width = Number(Blockly.utils.replaceMessageReferences(options['width']));
  var height =
      Number(Blockly.utils.replaceMessageReferences(options['height']));
  var alt = Blockly.utils.replaceMessageReferences(options['alt']);
  var flip_rtl = !!options['flip_rtl'] || !!options['flipRtl'];
  return new Blockly.FieldImage(src, width, height, alt, flip_rtl);
};

/**
 * Editable fields are saved by the XML renderer, non-editable fields are not.
 */
Blockly.FieldImage.prototype.EDITABLE = false;

/**
 * Install this image on a block.
 */
Blockly.FieldImage.prototype.init = function() {
  if (this.fieldGroup_) {
    // Image has already been initialized once.
    return;
  }
  // Build the DOM.
  /** @type {SVGElement} */
  this.fieldGroup_ = Blockly.utils.createSvgElement('g', {}, null);
  if (!this.visible_) {
    this.fieldGroup_.style.display = 'none';
  }
  /** @type {SVGElement} */
  this.imageElement_ = Blockly.utils.createSvgElement(
      'image',
      {
        'height': this.height_ + 'px',
        'width': this.width_ + 'px'
      },
      this.fieldGroup_);
  this.setValue(this.src_);
  this.sourceBlock_.getSvgRoot().appendChild(this.fieldGroup_);

  // Configure the field to be transparent with respect to tooltips.
  this.setTooltip(this.sourceBlock_);
  Blockly.Tooltip.bindMouseEvents(this.imageElement_);
};

/**
 * Dispose of all DOM objects belonging to this text.
 */
Blockly.FieldImage.prototype.dispose = function() {
  goog.dom.removeNode(this.fieldGroup_);
  this.fieldGroup_ = null;
  this.imageElement_ = null;
};

/**
 * Change the tooltip text for this field.
 * @param {string|!Element} newTip Text for tooltip or a parent element to
 *     link to for its tooltip.
 */
Blockly.FieldImage.prototype.setTooltip = function(newTip) {
  this.imageElement_.tooltip = newTip;
};

/**
 * Get the source URL of this image.
 * @return {string} Current text.
 * @override
 */
Blockly.FieldImage.prototype.getValue = function() {
  return this.src_;
};

/**
 * Set the source URL of this image.
 * @param {?string} src New source.
 * @override
 */
Blockly.FieldImage.prototype.setValue = function(src) {
  if (src === null) {
    // No change if null.
    return;
  }
  this.src_ = src;
  if (this.imageElement_) {
    this.imageElement_.setAttributeNS('http://www.w3.org/1999/xlink',
        'xlink:href', src || '');
  }
};

/**
 * Get whether to flip this image in RTL
 * @return {boolean} True if we should flip in RTL.
 */
Blockly.FieldImage.prototype.getFlipRTL = function() {
  return this.flipRTL_;
};

/**
 * Set the alt text of this image.
 * @param {?string} alt New alt text.
 * @override
 */
Blockly.FieldImage.prototype.setText = function(alt) {
  if (alt === null) {
    // No change if null.
    return;
  }
  this.text_ = alt;
};

/**
 * Images are fixed width, no need to render.
 * @private
 */
Blockly.FieldImage.prototype.render_ = function() {
  // NOP
};

/**
 * Images are fixed width, no need to update.
 * @private
 */
Blockly.FieldImage.prototype.updateWidth = function() {
  // NOP
};

Blockly.Field.register('field_image', Blockly.FieldImage);

goog.provide('Blockly.FieldPlus');

/**
 * 积木上那个可以点的 ➕。
 *
 * 用来把「可扩展积木」再长出一格：连接多连一段，如果否则多一条「否则如果」。
 *
 * 为什么不是 FieldImage：FieldImage 的 init 根本不绑鼠标事件（它是纯装饰），
 * 点了没反应。
 *
 * 为什么不是 Mutator 齿轮气泡：那个图标画在积木左上角、要另外定义一套只在气泡
 * 里用的辅助积木，而且在 3.0 的多 workspace 架构下没验证过。
 *
 * 三个不显然但必须这么写的地方：
 *
 *  - `EDITABLE` 必须是 true。Gesture 的 isFieldClick_ 卡的是
 *    `isCurrentlyEditable()`，false 的话点击根本不会走到 showEditor_。字段不给
 *    名字，所以它不会被写进 XML —— EDITABLE 在这里只是「可交互」的意思。
 *  - `getClickTarget_` 必须重写。父类的实现在「整块积木的字段数 ≤ 1 且有输出
 *    连接」时会把**整块积木**当成点击目标 —— 连接积木正好是这种（零个字段 +
 *    有输出），不重写的话点积木任何地方都会加一格。
 *  - 自己画 SVG 而不是引一张图：省一次资源加载，而且颜色能跟着积木自己的配色
 *    走，换主题不用重新导图。
 */

/*
 * 注意声明顺序：构造函数必须写在这些常量之前。
 * 编译之后 goog.provide 是空操作，`Blockly.FieldPlus` 这个命名空间在赋值给它的
 * 函数出现之前根本不存在，先写 `Blockly.FieldPlus.DIAMETER = 16` 会直接抛
 * "Cannot set properties of undefined"，而且是在 Blockly 加载途中抛 —— 整个积
 * 木区都起不来。
 */

/**
 * @param {!Function} onClick 点下去要做的事，`this` 是这个字段。
 * @param {string=} opt_tooltip 鼠标停上去的说明。
 * @param {boolean=} opt_isMinus 画成减号。除了少一笔竖线，其余行为完全一样，
 *     所以不另开一个类。
 * @extends {Blockly.Field}
 * @constructor
 */
Blockly.FieldPlus = function(onClick, opt_tooltip, opt_isMinus) {
  Blockly.FieldPlus.superClass_.constructor.call(this, '');
  this.onClick_ = onClick;
  this.plusTooltip_ = opt_tooltip || '';
  this.isMinus_ = !!opt_isMinus;
  this.size_ = new goog.math.Size(
      Blockly.FieldPlus.DIAMETER + (Blockly.FieldPlus.MARGIN * 2),
      Blockly.FieldPlus.DIAMETER);
};
goog.inherits(Blockly.FieldPlus, Blockly.Field);

/** 圆底的直径，像素。 */
Blockly.FieldPlus.DIAMETER = 16;

/** 圆底左右各留的空隙，像素。 */
Blockly.FieldPlus.MARGIN = 3;

/** 见类注释：这里的「可编辑」只是为了让点击能送到 showEditor_。 */
Blockly.FieldPlus.prototype.EDITABLE = true;

/** 不参与序列化 —— 有几格是记在积木的 mutation 上的，不是记在字段里。 */
Blockly.FieldPlus.prototype.SERIALIZABLE = false;

/**
 * 画出来，并把鼠标事件绑在自己身上。
 */
Blockly.FieldPlus.prototype.init = function() {
  if (this.fieldGroup_) {
    return;
  }
  var radius = Blockly.FieldPlus.DIAMETER / 2;
  var centre = Blockly.FieldPlus.MARGIN + radius;
  var arm = radius - 4.5;

  this.fieldGroup_ = Blockly.utils.createSvgElement('g',
      {'class': 'blocklyPlusField'}, null);
  if (!this.visible_) {
    this.fieldGroup_.style.display = 'none';
  }
  /*
     实心白底 + 积木自己的颜色画符号。
     一开始画的是半透明白圆加白色符号，在绿色的运算积木上几乎看不见 —— 用户第
     一眼没找到这个按钮。反过来（白底、彩色符号）在任何分类的底色上都是最高对
     比度的一组，而且和 Scratch 自定义积木对话框里那些圆按钮是同一套观感。
  */
  var glyph = this.sourceBlock_.getColour ?
      this.sourceBlock_.getColour() : '#4c97ff';
  this.backgroundElement_ = Blockly.utils.createSvgElement('circle',
      {
        'cx': centre,
        'cy': radius,
        'r': radius,
        'fill': '#ffffff',
        'fill-opacity': 0.9
      }, this.fieldGroup_);
  var d = 'M ' + (centre - arm) + ' ' + radius + ' H ' + (centre + arm);
  if (!this.isMinus_) {
    d += ' M ' + centre + ' ' + (radius - arm) + ' V ' + (radius + arm);
  }
  Blockly.utils.createSvgElement('path',
      {
        'd': d,
        'stroke': glyph,
        'stroke-width': 2.4,
        'stroke-linecap': 'round',
        'fill': 'none'
      }, this.fieldGroup_);

  this.sourceBlock_.getSvgRoot().appendChild(this.fieldGroup_);
  this.mouseDownWrapper_ = Blockly.bindEventWithChecks_(
      this.getClickTarget_(), 'mousedown', this, this.onMouseDown_);
  this.hoverWrapper_ = Blockly.bindEvent_(
      this.fieldGroup_, 'mouseenter', this, this.onHover_);
  this.unhoverWrapper_ = Blockly.bindEvent_(
      this.fieldGroup_, 'mouseleave', this, this.onUnhover_);
  if (this.plusTooltip_) {
    /*
     * 直接挂在元素上，而且每个子元素都要挂。
     *
     * 不能走 setTooltip —— Blockly.Field 的那个是空实现。而 Tooltip 的
     * mouseover 是从 e.target 开始顺着 `element.tooltip` 一路往上找字符串的：
     * 鼠标实际压在圆底或者加号那一笔上，它们身上没有 tooltip 就会读到
     * undefined.tooltip 直接抛异常。
     */
    this.fieldGroup_.tooltip = this.plusTooltip_;
    for (var i = 0; i < this.fieldGroup_.childNodes.length; i++) {
      this.fieldGroup_.childNodes[i].tooltip = this.plusTooltip_;
    }
    Blockly.Tooltip.bindMouseEvents(this.fieldGroup_);
  }
};

/**
 * 点击目标就是这个字段自己 —— 绝不是整块积木。见类注释。
 * @return {!Element} 绑事件的元素。
 * @private
 */
Blockly.FieldPlus.prototype.getClickTarget_ = function() {
  return this.fieldGroup_;
};

/** 悬停时白得更实，让人知道这里能点。 */
Blockly.FieldPlus.prototype.onHover_ = function() {
  if (this.backgroundElement_) {
    this.backgroundElement_.setAttribute('fill-opacity', 1);
  }
};

/** 移开恢复。 */
Blockly.FieldPlus.prototype.onUnhover_ = function() {
  if (this.backgroundElement_) {
    this.backgroundElement_.setAttribute('fill-opacity', 0.9);
  }
};

/**
 * 尺寸是固定的，不用量文字。
 * @return {!goog.math.Size} 宽高。
 */
Blockly.FieldPlus.prototype.getSize = function() {
  return this.size_;
};

/**
 * 父类的 render_ 是去量 textElement_ 的宽度，这里没有文字可量。
 * @private
 */
Blockly.FieldPlus.prototype.render_ = function() {
  // 尺寸在构造时就定死了。
};

/**
 * 这个字段是不是长在积木栏里的样板积木上。
 * @return {boolean} 是的话点了不该有任何反应。
 * @private
 */
Blockly.FieldPlus.prototype.isInFlyout_ = function() {
  var block = this.sourceBlock_;
  return !!block && (block.isInFlyout ||
      !!(block.workspace && block.workspace.isFlyout));
};

/**
 * 点下去。Gesture 判定这是一次「字段点击」之后调这里。
 *
 * 积木栏里画出来但是不响应：那里的积木是给人拖的样板，点上面的 ➕ 改的是样板，
 * 改完拖出来的每一个都带着。画出来是为了让人知道这块积木能扩展 —— 积木栏里的
 * 东西本来就都不可交互（点下拉框也没反应），点了没动静不会让人意外。
 *
 * @private
 */
Blockly.FieldPlus.prototype.showEditor_ = function() {
  if (this.onClick_ && !this.isInFlyout_()) {
    this.onClick_.call(this);
  }
};

/**
 * 拆掉。
 */
Blockly.FieldPlus.prototype.dispose = function() {
  if (this.mouseDownWrapper_) {
    Blockly.unbindEvent_(this.mouseDownWrapper_);
    this.mouseDownWrapper_ = null;
  }
  if (this.hoverWrapper_) {
    Blockly.unbindEvent_(this.hoverWrapper_);
    this.hoverWrapper_ = null;
  }
  if (this.unhoverWrapper_) {
    Blockly.unbindEvent_(this.unhoverWrapper_);
    this.unhoverWrapper_ = null;
  }
  goog.dom.removeNode(this.fieldGroup_);
  this.fieldGroup_ = null;
  this.backgroundElement_ = null;
  this.sourceBlock_ = null;
};
