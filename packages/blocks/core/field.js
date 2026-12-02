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
 * @fileoverview Field.  Used for editable titles, variables, etc.
 * This is an abstract class that defines the UI on the block.  Actual
 * instances would be Blockly.FieldTextInput, Blockly.FieldDropdown, etc.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.Field');

goog.require('Blockly.Events.BlockChange');
goog.require('Blockly.Gesture');

goog.require('goog.asserts');
goog.require('goog.dom');
goog.require('goog.math.Size');
goog.require('goog.style');
goog.require('goog.userAgent');


/**
 * Abstract class for an editable field.
 * @param {string} text The initial content of the field.
 * @param {Function=} opt_validator An optional function that is called
 *     to validate any constraints on what the user entered.  Takes the new
 *     text as an argument and returns either the accepted text, a replacement
 *     text, or null to abort the change.
 * @constructor
 */
Blockly.Field = function(text, opt_validator) {
  this.size_ = new goog.math.Size(
      Blockly.BlockSvg.FIELD_WIDTH,
      Blockly.BlockSvg.FIELD_HEIGHT);
  this.setValue(text);
  this.setValidator(opt_validator);

  /**
   * Maximum characters of text to display before adding an ellipsis.
   * Same for strings and numbers.
   * @type {number}
   */
  this.maxDisplayLength = Blockly.BlockSvg.MAX_DISPLAY_LENGTH;
};


/**
 * The set of all registered fields, keyed by field type as used in the JSON
 * definition of a block.
 * @type {!Object<string, !{fromJson: Function}>}
 * @private
 */
Blockly.Field.TYPE_MAP_ = {};

/**
 * Registers a field type. May also override an existing field type.
 * Blockly.Field.fromJson uses this registry to find the appropriate field.
 * @param {!string} type The field type name as used in the JSON definition.
 * @param {!{fromJson: Function}} fieldClass The field class containing a
 *     fromJson function that can construct an instance of the field.
 * @throws {Error} if the type name is empty, or the fieldClass is not an
 *     object containing a fromJson function.
 */
Blockly.Field.register = function(type, fieldClass) {
  if (!(typeof type == 'string') || goog.string.isEmptyOrWhitespace(type)) {
    throw new Error('Invalid field type "' + type + '"');
  }
  if (!(typeof fieldClass == 'object' && fieldClass !== null || typeof fieldClass == 'function') || !(typeof fieldClass.fromJson == 'function')) {
    throw new Error('Field "' + fieldClass +
        '" must have a fromJson function');
  }
  Blockly.Field.TYPE_MAP_[type] = fieldClass;
};

/**
 * Construct a Field from a JSON arg object.
 * Finds the appropriate registered field by the type name as registered using
 * Blockly.Field.register.
 * @param {!Object} options A JSON object with a type and options specific
 *     to the field type.
 * @returns {?Blockly.Field} The new field instance or null if a field wasn't
 *     found with the given type name
 * @package
 */
Blockly.Field.fromJson = function(options) {
  var fieldClass = Blockly.Field.TYPE_MAP_[options['type']];
  if (fieldClass) {
    return fieldClass.fromJson(options);
  }
  return null;
};

/**
 * Temporary cache of text widths.
 * @type {Object}
 * @private
 */
Blockly.Field.cacheWidths_ = null;

/**
 * Number of current references to cache.
 * @type {number}
 * @private
 */
Blockly.Field.cacheReference_ = 0;


/**
 * Name of field.  Unique within each block.
 * Static labels are usually unnamed.
 * @type {string|undefined}
 */
Blockly.Field.prototype.name = undefined;

/**
 * CSS class name for the text element.
 * @type {string}
 * @package
 */
Blockly.Field.prototype.className_ = 'blocklyText';

/**
 * Visible text to display.
 * @type {string}
 * @private
 */
Blockly.Field.prototype.text_ = '';

/**
 * Block this field is attached to.  Starts as null, then in set in init.
 * @type {Blockly.Block}
 * @private
 */
Blockly.Field.prototype.sourceBlock_ = null;

/**
 * Is the field visible, or hidden due to the block being collapsed?
 * @type {boolean}
 * @private
 */
Blockly.Field.prototype.visible_ = true;

/**
 * Null, or an array of the field's argTypes (for styling).
 * @type {Array}
 * @private
 */
Blockly.Field.prototype.argType_ = null;

/**
 * Validation function called when user edits an editable field.
 * @type {Function}
 * @private
 */
Blockly.Field.prototype.validator_ = null;

/**
 * Whether to assume user is using a touch device for interactions.
 * Used to show different UI for touch interactions, e.g.
 * @type {boolean}
 * @private
 */
Blockly.Field.prototype.useTouchInteraction_ = false;

/**
 * Non-breaking space.
 * @const
 */
Blockly.Field.NBSP = '\u00A0';

/**
 * Text offset used for IE/Edge.
 * @const
 */
Blockly.Field.IE_TEXT_OFFSET = '0.3em';

/**
 * Editable fields usually show some sort of UI for the user to change them.
 * @type {boolean}
 * @public
 */
Blockly.Field.prototype.EDITABLE = true;

/**
 * Serializable fields are saved by the XML renderer, non-serializable fields
 * are not.  Editable fields should be serialized.
 * @type {boolean}
 * @public
 */
Blockly.Field.prototype.SERIALIZABLE = true;

/**
 * Attach this field to a block.
 * @param {!Blockly.Block} block The block containing this field.
 */
Blockly.Field.prototype.setSourceBlock = function(block) {
  goog.asserts.assert(!this.sourceBlock_, 'Field already bound to a block.');
  this.sourceBlock_ = block;
};

/**
 * Install this field on a block.
 */
Blockly.Field.prototype.init = function() {
  if (this.fieldGroup_) {
    // Field has already been initialized once.
    return;
  }
  // Build the DOM.
  this.fieldGroup_ = Blockly.utils.createSvgElement('g', {}, null);
  if (!this.visible_) {
    this.fieldGroup_.style.display = 'none';
  }
  // Add an attribute to cassify the type of field.
  if (this.getArgTypes() !== null) {
    if (this.sourceBlock_.isShadow()) {
      this.sourceBlock_.svgGroup_.setAttribute('data-argument-type',
          this.getArgTypes());
    } else {
      // Fields without a shadow wrapper, like square dropdowns.
      this.fieldGroup_.setAttribute('data-argument-type', this.getArgTypes());
    }
  }
  // Adjust X to be flipped for RTL. Position is relative to horizontal start of source block.
  var size = this.getSize();
  var fieldX = (this.sourceBlock_.RTL) ? -size.width / 2 : size.width / 2;
  /** @type {!Element} */
  this.textElement_ = Blockly.utils.createSvgElement('text',
      {
        'class': this.className_,
        'x': fieldX,
        'y': size.height / 2 + Blockly.BlockSvg.FIELD_TOP_PADDING,
        'dominant-baseline': 'middle',
        'dy': goog.userAgent.EDGE_OR_IE ? Blockly.Field.IE_TEXT_OFFSET : '0',
        'text-anchor': 'middle'
      }, this.fieldGroup_);

  this.updateEditable();
  this.sourceBlock_.getSvgRoot().appendChild(this.fieldGroup_);
  // Force a render.
  this.render_();
  this.size_.width = 0;
  this.mouseDownWrapper_ = Blockly.bindEventWithChecks_(
      this.getClickTarget_(), 'mousedown', this, this.onMouseDown_);
};

/**
 * Initializes the model of the field after it has been installed on a block.
 * No-op by default.
 */
Blockly.Field.prototype.initModel = function() {
};

/**
 * Dispose of all DOM objects belonging to this editable field.
 */
Blockly.Field.prototype.dispose = function() {
  // 积木重画会把这一格整个换掉；开着的内嵌编辑器要跟着这一格走，不然它会指着一个
  // 已经不在文档里的节点。
  if (this.hideInlineEditor_) {
    this.hideInlineEditor_();
  }
  if (this.mouseDownWrapper_) {
    Blockly.unbindEvent_(this.mouseDownWrapper_);
    this.mouseDownWrapper_ = null;
  }
  this.sourceBlock_ = null;
  goog.dom.removeNode(this.fieldGroup_);
  this.fieldGroup_ = null;
  this.textElement_ = null;
  this.validator_ = null;
};

/**
 * Add or remove the UI indicating if this field is editable or not.
 */
Blockly.Field.prototype.updateEditable = function() {
  var group = this.fieldGroup_;
  if (!this.EDITABLE || !group) {
    return;
  }
  if (this.sourceBlock_.isEditable()) {
    Blockly.utils.addClass(group, 'blocklyEditableText');
    Blockly.utils.removeClass(group, 'blocklyNonEditableText');
    this.fieldGroup_.style.cursor = this.CURSOR;
  } else {
    Blockly.utils.addClass(group, 'blocklyNonEditableText');
    Blockly.utils.removeClass(group, 'blocklyEditableText');
    this.fieldGroup_.style.cursor = '';
  }
};

/**
 * Check whether this field is currently editable.  Some fields are never
 * editable (e.g. text labels).  Those fields are not serialized to XML.  Other
 * fields may be editable, and therefore serialized, but may exist on
 * non-editable blocks.
 * @return {boolean} whether this field is editable and on an editable block
 */
Blockly.Field.prototype.isCurrentlyEditable = function() {
  return this.EDITABLE && !!this.sourceBlock_ && this.sourceBlock_.isEditable();
};

/**
 * Gets whether this editable field is visible or not.
 * @return {boolean} True if visible.
 */
Blockly.Field.prototype.isVisible = function() {
  return this.visible_;
};

/**
 * Sets whether this editable field is visible or not.
 * @param {boolean} visible True if visible.
 */
Blockly.Field.prototype.setVisible = function(visible) {
  if (this.visible_ == visible) {
    return;
  }
  this.visible_ = visible;
  var root = this.getSvgRoot();
  if (root) {
    root.style.display = visible ? 'block' : 'none';
    this.render_();
  }
};

/**
 * Adds a string to the field's array of argTypes (used for styling).
 * @param {string} argType New argType.
 */
Blockly.Field.prototype.addArgType = function(argType) {
  if (this.argType_ == null) {
    this.argType_ = [];
  }
  this.argType_.push(argType);
};

/**
 * Gets the field's argTypes joined as a string, or returns null (used for styling).
 * @return {string} argType string, or null.
 */
Blockly.Field.prototype.getArgTypes = function() {
  if (this.argType_ === null || this.argType_.length === 0) {
    return null;
  } else {
    return this.argType_.join(' ');
  }
};

/**
 * Sets a new validation function for editable fields.
 * @param {Function} handler New validation function, or null.
 */
Blockly.Field.prototype.setValidator = function(handler) {
  this.validator_ = handler;
};

/**
 * Gets the validation function for editable fields.
 * @return {Function} Validation function, or null.
 */
Blockly.Field.prototype.getValidator = function() {
  return this.validator_;
};

/**
 * Validates a change.  Does nothing.  Subclasses may override this.
 * @param {string} text The user's text.
 * @return {string} No change needed.
 */
Blockly.Field.prototype.classValidator = function(text) {
  return text;
};

/**
 * Calls the validation function for this field, as well as all the validation
 * function for the field's class and its parents.
 * @param {string} text Proposed text.
 * @return {?string} Revised text, or null if invalid.
 */
Blockly.Field.prototype.callValidator = function(text) {
  var classResult = this.classValidator(text);
  if (classResult === null) {
    // Class validator rejects value.  Game over.
    return null;
  } else if (classResult !== undefined) {
    text = classResult;
  }
  var userValidator = this.getValidator();
  if (userValidator) {
    var userResult = userValidator.call(this, text);
    if (userResult === null) {
      // User validator rejects value.  Game over.
      return null;
    } else if (userResult !== undefined) {
      text = userResult;
    }
  }
  return text;
};

/**
 * Gets the group element for this editable field.
 * Used for measuring the size and for positioning.
 * @return {!Element} The group element.
 */
Blockly.Field.prototype.getSvgRoot = function() {
  return /** @type {!Element} */ (this.fieldGroup_);
};

/**
 * Draws the border with the correct width.
 * Saves the computed width in a property.
 * @private
 */
Blockly.Field.prototype.render_ = function() {
  if (this.visible_ && this.textElement_) {
    // Replace the text.
    this.textElement_.textContent = this.getDisplayText_();
    /*
     * 被截掉一截的字段，把全文挂成 tooltip。
     *
     * 挂在这里而不是 getDisplayText_ 里：那是个纯取值的函数，好几处只是要一份字
     * 符串（比如 field_label_serializable），不该顺手改 DOM。真正把字画上去的是
     * 这一条路，所以标记也在这里落地。
     */
    if (this.shouldTruncate_()) {
      this.setTruncatedTooltip_(this.textTruncated_ ? this.text_ : '');
    } else if (this.truncationTooltipBound_) {
      this.textTruncated_ = false;
      this.setTruncatedTooltip_('');
    }
    this.updateWidth();

    // Update text centering, based on newly calculated width.
    var centerTextX = (this.size_.width - this.arrowWidth_) / 2;
    if (this.sourceBlock_.RTL) {
      centerTextX += this.arrowWidth_;
    }

    // In a text-editing shadow block's field,
    // if half the text length is not at least center of
    // visible field (FIELD_WIDTH), center it there instead,
    // unless there is a drop-down arrow.
    if (this.sourceBlock_.isShadow() && !this.positionArrow) {
      var minOffset = Blockly.BlockSvg.FIELD_WIDTH / 2;
      if (this.sourceBlock_.RTL) {
        // X position starts at the left edge of the block, in both RTL and LTR.
        // First offset by the width of the block to move to the right edge,
        // and then subtract to move to the same position as LTR.
        var minCenter = this.size_.width - minOffset;
        centerTextX = Math.min(minCenter, centerTextX);
      } else {
        // (width / 2) should exceed Blockly.BlockSvg.FIELD_WIDTH / 2
        // if the text is longer.
        centerTextX = Math.max(minOffset, centerTextX);
      }
    }

    // Apply new text element x position.
    this.textElement_.setAttribute('x', centerTextX);
  }

  // Update any drawn box to the correct width and height.
  if (this.box_) {
    this.box_.setAttribute('width', this.size_.width);
    this.box_.setAttribute('height', this.size_.height);
    /*
     * 带圆角的底框（下拉框）：圆角不超过高度的一半，横竖两个半径一起夹。
     * 只写 rx = ry = CORNER_RADIUS 的话，主题把圆角拉大时 SVG 会把 rx 夹到宽的一半、ry 夹到
     * 高的一半，两头成了椭圆而不是胶囊。圆角随主题变（applyShape），所以每次排版都重写。
     */
    if (this.box_.hasAttribute('rx')) {
      var r = Math.min(Blockly.BlockSvg.CORNER_RADIUS, this.size_.height / 2);
      this.box_.setAttribute('rx', r);
      this.box_.setAttribute('ry', r);
    }
  }

  // 就在积木里改这一格时，输入框和这一格是同一个矩形（见 showInlineEditor_）。
  if (this.resizeInlineEditor_) {
    this.resizeInlineEditor_();
  }
};

/**
 * Updates the width of the field. This calls getCachedWidth which won't cache
 * the approximated width on IE/Edge when `getComputedTextLength` fails. Once
 * it eventually does succeed, the result will be cached.
 **/
Blockly.Field.prototype.updateWidth = function() {
  // Calculate width of field
  var width = Blockly.Field.getCachedWidth(this.textElement_);

  // Add padding to left and right of text.
  if (this.EDITABLE) {
    width += Blockly.BlockSvg.EDITABLE_FIELD_PADDING;
  }

  // Adjust width for drop-down arrows.
  this.arrowWidth_ = 0;
  if (this.positionArrow) {
    this.arrowWidth_ = this.positionArrow(width);
    width += this.arrowWidth_;
  }

  // Add padding to any drawn box.
  if (this.box_) {
    width += 2 * Blockly.BlockSvg.BOX_FIELD_PADDING;
  }

  // Set width of the field.
  this.size_.width = width;
};

/**
 * Gets the width of a text element, caching it in the process.
 * @param {!Element} textElement An SVG 'text' element.
 * @return {number} Width of element.
 */
Blockly.Field.getCachedWidth = function(textElement) {
  // 几段字号不同的文字（变量名后面那行小号分类，见 field_variable.js），按段量
  var segments = textElement.blocklySegments_;
  if (segments) {
    var width = 0;
    for (var i = 0; i < segments.length; i++) {
      width += Blockly.Field.getTextWidth(segments[i].text,
          textElement.className.baseVal) * segments[i].scale;
    }
    return width;
  }
  return Blockly.Field.getTextWidth(textElement.textContent,
      textElement.className.baseVal);
};

/**
 * Widths of every (text, class) pair measured so far.  Text metrics only
 * change when the font does, so this cache lives for the session rather than
 * for a single render pass.
 * @private
 */
Blockly.Field.textWidths_ = Object.create(null);

/**
 * CSS shorthand font string for each field class.
 * @private
 */
Blockly.Field.fontStrings_ = Object.create(null);

/**
 * Offscreen 2D context used to measure text.
 * @private
 */
Blockly.Field.measureContext_ = null;

/**
 * Hidden SVG text element used to resolve a class name to a font.
 * @private
 */
Blockly.Field.fontProbe_ = null;

/**
 * Resolve the CSS font shorthand that a field class renders with.
 * @param {string} className Space-separated class list.
 * @return {string} A font string for CanvasRenderingContext2D.font.
 * @private
 */
Blockly.Field.getFontString_ = function(className) {
  var cached = Blockly.Field.fontStrings_[className];
  if (cached !== undefined) {
    return cached;
  }
  if (!Blockly.Field.fontProbe_) {
    // A detached element has no computed style, and the field being measured
    // may itself be detached (its stack culled out of the viewport), so the
    // font is resolved through a probe that is always in the document.
    var svg = Blockly.utils.createSvgElement('svg',
        {'width': 0, 'height': 0,
         'style': 'position:absolute;visibility:hidden;top:-1000px;left:-1000px'},
        null);
    Blockly.Field.fontProbe_ = Blockly.utils.createSvgElement('text', {}, svg);
    document.body.appendChild(svg);
  }
  var probe = Blockly.Field.fontProbe_;
  probe.setAttribute('class', className);
  var style = window.getComputedStyle(probe);
  var font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize +
      ' ' + style.fontFamily;
  Blockly.Field.fontStrings_[className] = font;
  return font;
};

/**
 * Measure the rendered width of a string.
 *
 * Canvas metrics agree with SVG's getComputedTextLength to well under a
 * hundredth of a pixel, and unlike getComputedTextLength they cost no layout
 * flush and work on elements that are not in the document -- which is what
 * lets a culled stack re-render correctly.
 * @param {string} text The string to measure.
 * @param {string} className Class the text is rendered with.
 * @return {number} Width in pixels.
 */
Blockly.Field.getTextWidth = function(text, className) {
  var key = text + '\n' + className;
  var width = Blockly.Field.textWidths_[key];
  if (width !== undefined) {
    return width;
  }
  width = Blockly.Field.measureTextUncached_(text, className);
  Blockly.Field.textWidths_[key] = width;
  return width;
};

/**
 * 量一段文字的宽度，**不**记进缓存。
 *
 * 截断时的二分要试十来个前缀，那些前缀之后再也不会被问到第二次。全塞进
 * textWidths_ 的话，用户在一个长字段里每敲一个键就往那张表里灌十条永远用不上的
 * 记录（每敲一下都会 setText → 重新渲染 → 重新截断）。
 *
 * @param {string} text The string to measure.
 * @param {string} className Class the text is rendered with.
 * @return {number} Width in pixels.
 * @private
 */
Blockly.Field.measureTextUncached_ = function(text, className) {
  if (!Blockly.Field.measureContext_) {
    Blockly.Field.measureContext_ =
        document.createElement('canvas').getContext('2d');
  }
  var context = Blockly.Field.measureContext_;
  var font = Blockly.Field.getFontString_(className);
  // Assigning .font reparses the CSS font shorthand, so only do it on change.
  if (font !== Blockly.Field.currentFont_) {
    context.font = font;
    Blockly.Field.currentFont_ = font;
  }
  return context.measureText(text).width;
};

/**
 * Drop every cached measurement.  Call this if the fonts change under Blockly.
 */
Blockly.Field.clearTextWidthCache = function() {
  Blockly.Field.textWidths_ = Object.create(null);
  Blockly.Field.fontStrings_ = Object.create(null);
  Blockly.Field.currentFont_ = null;
  Blockly.Field.truncations_ = Object.create(null);
  Blockly.Field.truncationCount_ = 0;
};

/* 超长文本的显示截断 ------------------------------------------------------- */

/*
 * 一个字段里塞进几百个字（比如往「创建HTML内容」的代码参数里粘一整段 HTML），积
 * 木就会横着长到屏幕外面去，整条脚本没法看也没法拖。
 *
 * Scratch 本来是有截断的 —— `Blockly.Field` 的 maxDisplayLength 和
 * `updateTextNode_` 里那段省略号逻辑 —— 但 `MAX_DISPLAY_LENGTH` 被设成了
 * Infinity，所以永远不触发。这里不去动那个常量（它是按**字符数**卡的，中文一个
 * 字约等于两个西文字符宽，按字数卡的结果是中文积木仍然很长、英文积木又切太早），
 * 而是另起一条按**渲染宽度**卡的路。
 *
 * 只截显示，不动值：`text_` 和 `getValue()` 永远是全文，序列化、VM、导出拿到的
 * 都是全文。点开编辑器编辑的也是全文。
 */

/**
 * 一个字段的文本最宽画到多少像素，工作区 scale 为 1 时。
 *
 * 240 是照着「一行读着舒服的长度」定的：默认 12pt 下大约 30 个汉字或 55 个西文
 * 字符，比原版最宽的那几块积木（`移到 x: () y: ()`）还宽一点，所以正常长度的参
 * 数一个都不会被切到，而粘进来的长文本会被收在一个屏幕装得下的宽度里。
 */
Blockly.Field.MAX_DISPLAY_WIDTH = 240;

/**
 * 这个字段的文本参不参与超长截断。
 *
 * 默认不参与 —— 只有纯文本输入框才打开（见 field_textinput.js）。数字、下拉、
 * 角度、音符这些要么本来就短，要么截了就没法用；变量名和自制积木的参数名走的是
 * 别的字段类，也不受影响。
 * @type {boolean}
 */
Blockly.Field.prototype.TRUNCATE_LONG_TEXT = false;

/**
 * 超长文本截断的总开关，编辑器设置里那一项写的就是它。
 *
 * 关掉以后所有字段都按全文画。改了它之后要清掉宽度缓存、把工作区整个重排一遍
 * （编辑器那边的 blockTruncate.ts 负责），已经画出来的积木不会自己变。
 * @type {boolean}
 */
Blockly.Field.TRUNCATE_ENABLED = true;

/**
 * 每一组（上限, 类名, 原文）算出来的截断结果。
 *
 * `getDisplayText_` 和 `updateTextNode_` 每次渲染都会走这里，而二分要量十来次
 * 文本宽度，不缓存的话每帧都白算一遍。和 textWidths_ 一样，结果只跟字体有关，
 * 所以跟着 clearTextWidthCache 一起失效就够了。
 * @private
 */
Blockly.Field.truncations_ = Object.create(null);

/**
 * 上面那张表里现在有多少条。
 * @private
 */
Blockly.Field.truncationCount_ = 0;

/**
 * 截断结果最多攒多少条，超了整张丢掉重来。
 * @const
 */
Blockly.Field.TRUNCATION_CACHE_LIMIT = 2000;

/**
 * 把一段文本按渲染宽度截成「前面一段 + …」。
 *
 * 二分找最长的、加上省略号之后仍然不超过上限的前缀。度量走
 * `Blockly.Field.getTextWidth`（canvas 度量，不触发排版，也能量没进文档的元素）。
 *
 * @param {string} text 原文。
 * @param {string} className 这段文字渲染时的类名，决定字体。
 * @param {number} maxWidth 上限，像素。
 * @return {string} 截断后的文本；本来就不超宽的原样返回。
 */
Blockly.Field.truncateToWidth = function(text, className, maxWidth) {
  var key = maxWidth + '\n' + className + '\n' + text;
  var cached = Blockly.Field.truncations_[key];
  if (cached !== undefined) {
    return cached;
  }
  /*
   * 每敲一个键都会算一次（setText -> 重新渲染），敲的每一版都是一个新键，所以这
   * 张表会一直长。攒够一批就整个丢掉重来 —— 缓存的只是算得出来的东西，丢了最多
   * 是下一帧多算一次二分。
   */
  if (Blockly.Field.truncationCount_ >= Blockly.Field.TRUNCATION_CACHE_LIMIT) {
    Blockly.Field.truncations_ = Object.create(null);
    Blockly.Field.truncationCount_ = 0;
  }
  var result = text;
  if (text && Blockly.Field.getTextWidth(text, className) > maxWidth) {
    var ellipsis = '…';
    var budget = maxWidth - Blockly.Field.getTextWidth(ellipsis, className);
    var lo = 0;
    var hi = text.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (Blockly.Field.measureTextUncached_(text.substring(0, mid), className) <=
          budget) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    // 别把一个代理对（emoji 之类）从中间切开，切开的半个码位会渲染成方框。
    var code = text.charCodeAt(lo);
    if (lo > 0 && code >= 0xDC00 && code <= 0xDFFF) {
      lo--;
    }
    // 一个字都放不下时也留一个，免得只剩一个孤零零的省略号。
    result = text.substring(0, Math.max(1, lo)) + ellipsis;
  }
  Blockly.Field.truncations_[key] = result;
  Blockly.Field.truncationCount_++;
  return result;
};

/**
 * 这个字段现在该不该截断。
 *
 * 除了字段类自己表态（TRUNCATE_LONG_TEXT），还要排除**带输入限制器**的字段 ——
 * restrictor_ 意味着这个框只收特定格式（数字、坐标之类），内容天然短，截了反而
 * 让人以为值被改了。
 * @return {boolean} 该截返回 true。
 * @private
 */
Blockly.Field.prototype.shouldTruncate_ = function() {
  if (!Blockly.Field.TRUNCATE_ENABLED) {
    return false;
  }
  // 影子输入如果被父积木声明为「全宽」（fullWidthTextInputs_，例如注释积木的正文），
  // 内容就是积木要展示的东西，不截断。
  var block = this.sourceBlock_;
  var parent = block && block.isShadow() && block.getParent();
  if (parent && parent.fullWidthTextInputs_) {
    var input = parent.getInputWithBlock(block);
    if (input && parent.fullWidthTextInputs_.indexOf(input.name) !== -1) {
      return false;
    }
  }
  return !!this.TRUNCATE_LONG_TEXT && !this.restrictor_;
};

/**
 * 上一次算显示文本时有没有真的截掉了东西。由 `getDisplayText_` 写，`render_` 读。
 * @type {boolean}
 * @private
 */
Blockly.Field.prototype.textTruncated_ = false;

/**
 * 截断时把全文挂成 tooltip，鼠标停上去看得到。
 *
 * 不能走 `setTooltip` —— `Blockly.Field` 的那个是空实现。而 Tooltip 的 mouseover
 * 是从 `e.target` 顺着 `element.tooltip` 一路找字符串的，鼠标实际压在字段的底框
 * 或者文字上，所以那些子元素得指回字段组，由字段组拿着那串字。
 *
 * @param {string} tip 全文；没截断时传空串（Tooltip 对空串直接返回，不弹）。
 * @private
 */
Blockly.Field.prototype.setTruncatedTooltip_ = function(tip) {
  var group = this.fieldGroup_;
  if (!group) {
    return;
  }
  group.tooltip = tip;
  for (var i = 0; i < group.childNodes.length; i++) {
    group.childNodes[i].tooltip = group;
  }
  if (!this.truncationTooltipBound_) {
    Blockly.Tooltip.bindMouseEvents(group);
    this.truncationTooltipBound_ = true;
  }
};

/**
 * Font the measuring context is currently set to.
 * @private
 */
Blockly.Field.currentFont_ = null;

/**
 * Start caching field widths.  Every call to this function MUST also call
 * stopCache.  Caches must not survive between execution threads.
 */
Blockly.Field.startCache = function() {
  Blockly.Field.cacheReference_++;
  if (!Blockly.Field.cacheWidths_) {
    Blockly.Field.cacheWidths_ = {};
  }
};

/**
 * Stop caching field widths.  Unless caching was already on when the
 * corresponding call to startCache was made.
 */
Blockly.Field.stopCache = function() {
  Blockly.Field.cacheReference_--;
  if (!Blockly.Field.cacheReference_) {
    Blockly.Field.cacheWidths_ = null;
  }
};

/**
 * 这个字段自己画的那个底框（`box_`），**没在编辑时**该填什么颜色。
 *
 * 默认是三级色：可编辑的文本格就是这么画的（见 field_textinput 的 init），白字
 * 压在比积木更深的一格上。下拉框不一样，它平时和积木同色、只有菜单展开的那一刻
 * 才变深（见 field_dropdown），所以它覆盖这个方法。
 *
 * 换色的时候渲染器按这个重刷一遍（block_render_svg_vertical 的 updateColour）：
 * 底框的颜色只在 init 时取过一次，不重刷的话换主题、换自制积木的颜色之后它会
 * 停在旧色上。
 *
 * @return {?string} 颜色；没有宿主积木时是 null。
 * @protected
 */
Blockly.Field.prototype.boxFillAtRest_ = function() {
  return this.sourceBlock_ ? this.sourceBlock_.getColourTertiary() : null;
};

/**
 * Returns the height and width of the field.
 * @return {!goog.math.Size} Height and width.
 */
Blockly.Field.prototype.getSize = function() {
  if (!this.size_.width) {
    this.render_();
  }
  return this.size_;
};

/**
 * 这个字段的编辑器「属于」页面上的哪一块。
 *
 * `Blockly.WidgetDiv` 是挂在 document 上的浮层，和承载工作区的那个面板没有父子关系
 * ——工作区所在的标签页被切走时它一无所知，会一直浮在新页面上面关都关不掉。给它一个
 * 元素盯着，它就能自己发现「我依附的东西已经看不见了」。
 *
 * @return {Element} 工作区的根 SVG；拿不到返回 null。
 * @private
 */
Blockly.Field.prototype.getHostElement_ = function() {
  var workspace = this.sourceBlock_ && this.sourceBlock_.workspace;
  if (!workspace || !workspace.getParentSvg) {
    return null;
  }
  return workspace.getParentSvg();
};

/**
 * Returns the bounding box of the rendered field, accounting for workspace
 * scaling.
 * @return {!Object} An object with top, bottom, left, and right in pixels
 *     relative to the top left corner of the page (window coordinates).
 * @private
 */
Blockly.Field.prototype.getScaledBBox_ = function() {
  var size = this.getSize();
  var scaledHeight = size.height * this.sourceBlock_.workspace.scale;
  var scaledWidth = size.width * this.sourceBlock_.workspace.scale;
  var xy = this.getAbsoluteXY_();
  return {
    top: xy.y,
    bottom: xy.y + scaledHeight,
    left: xy.x,
    right: xy.x + scaledWidth
  };
};

/**
 * Get the text from this field as displayed on screen.  May differ from getText
 * due to ellipsis, and other formatting.
 * @return {string} Currently displayed text.
 * @private
 */
Blockly.Field.prototype.getDisplayText_ = function() {
  var text = this.text_;
  if (!text) {
    // Prevent the field from disappearing if empty.
    return Blockly.Field.NBSP;
  }
  if (text.length > this.maxDisplayLength) {
    // Truncate displayed string and add an ellipsis ('...').
    text = text.substring(0, this.maxDisplayLength - 2) + '\u2026';
  }
  // Replace whitespace with non-breaking spaces so the text doesn't collapse.
  text = text.replace(/\s/g, Blockly.Field.NBSP);
  // 按宽度截断，理由见 updateTextNode_ 里那段注释（顺序必须和那边一致，
  // 两条路算出来的显示文本要是不一样，量出来的宽度就对不上画出来的字）。
  if (this.shouldTruncate_()) {
    var shown = Blockly.Field.truncateToWidth(
        text, this.className_, Blockly.Field.MAX_DISPLAY_WIDTH);
    // 给 render_ 留个标记，让它决定挂不挂 tooltip。
    this.textTruncated_ = shown !== text;
    text = shown;
  }
  if (this.sourceBlock_.RTL) {
    // The SVG is LTR, force text to be RTL unless a number.
    if (this.sourceBlock_.editable_ && this.sourceBlock_.type === 'math_number') {
      text = '\u202A' + text + '\u202C';
    } else {
      text = '\u202B' + text + '\u202C';
    }
  }
  return text;
};

/**
 * Get the text from this field.
 * @return {string} Current text.
 */
Blockly.Field.prototype.getText = function() {
  return this.text_;
};

/**
 * Set the text in this field.  Trigger a rerender of the source block.
 * @param {*} newText New text.
 */
Blockly.Field.prototype.setText = function(newText) {
  if (newText === null) {
    // No change if null.
    return;
  }
  newText = String(newText);
  if (newText === this.text_) {
    // No change.
    return;
  }
  this.text_ = newText;
  this.forceRerender();
};

/**
 * Force a rerender of the block that this field is installed on, which will
 * rerender this field and adjust for any sizing changes.
 * Other fields on the same block will not rerender, because their sizes have
 * already been recorded.
 * @package
 */
Blockly.Field.prototype.forceRerender = function() {
  // Set width to 0 to force a rerender of this field.
  this.size_.width = 0;

  if (this.sourceBlock_ && this.sourceBlock_.rendered) {
    this.sourceBlock_.render();
    this.sourceBlock_.bumpNeighbours_();
  }
};

/**
 * Update the text node of this field to display the current text.
 * @private
 */
Blockly.Field.prototype.updateTextNode_ = function() {
  if (!this.textElement_) {
    // Not rendered yet.
    return;
  }
  var text = this.text_;
  if (text.length > this.maxDisplayLength) {
    // Truncate displayed string and add an ellipsis ('...').
    text = text.substring(0, this.maxDisplayLength - 2) + '\u2026';
    // Add special class for sizing font when truncated
    this.textElement_.setAttribute('class', this.className_ + ' blocklyTextTruncated');
  } else {
    this.textElement_.setAttribute('class', this.className_);
  }
  // Empty the text element.
  goog.dom.removeChildren(/** @type {!Element} */ (this.textElement_));
  // Replace whitespace with non-breaking spaces so the text doesn't collapse.
  text = text.replace(/\s/g, Blockly.Field.NBSP);
  /*
   * 按宽度截断。
   *
   * 放在空白替换**之后**：换行和制表符这时已经变成不断行空格了，量出来的宽度就
   * 是真正画出来的宽度。放在前面的话，canvas 对 `\n` 的度量和 SVG 画出来的那个
   * 空格对不上，切点会偏。
   *
   * 不套 blocklyTextTruncated 那个类：它会把字号缩到 11pt，一个长参数忽然变小
   * 字反而更难认，而且字体一变，下面 updateWidth 量的就不是这份文本的宽度了。
   *
   * 这一步同时决定了三样东西，它们必须是同一份文本：
   *   - SVG <text> 里画的字；
   *   - `updateWidth` 量出来的字段宽度（它读的就是 textContent）；
   *   - TextLayer 画进 canvas 的那份（`collectLabelItems_` 读的也是 textContent）。
   */
  if (this.shouldTruncate_()) {
    var shown = Blockly.Field.truncateToWidth(
        text, this.className_, Blockly.Field.MAX_DISPLAY_WIDTH);
    this.setTruncatedTooltip_(shown === text ? '' : this.text_);
    text = shown;
  } else if (this.truncationTooltipBound_) {
    // 截断刚被关掉：之前挂上的全文提示不能留着。
    this.setTruncatedTooltip_('');
  }
  if (this.sourceBlock_.RTL && text) {
    // The SVG is LTR, force text to be RTL.
    if (this.sourceBlock_.editable_ && this.sourceBlock_.type === 'math_number') {
      text = '\u202A' + text + '\u202C';
    } else {
      text = '\u202B' + text + '\u202C';
    }
  }
  if (!text) {
    // Prevent the field from disappearing if empty.
    text = Blockly.Field.NBSP;
  }
  var textNode = document.createTextNode(text);
  this.textElement_.appendChild(textNode);

  // Cached width is obsolete.  Clear it.
  this.size_.width = 0;
  // So does the copy of this string Blockly.TextLayer is painting.  Changing
  // a field's text does not necessarily move anything, so nothing else would
  // invalidate the labels it has cached for this stack.
  if (this.sourceBlock_ && this.sourceBlock_.workspace &&
      this.sourceBlock_.workspace.bumpGeometryGeneration) {
    this.sourceBlock_.workspace.bumpGeometryGeneration();
  }
};

/**
 * By default there is no difference between the human-readable text and
 * the language-neutral values.  Subclasses (such as dropdown) may define this.
 * @return {string} Current value.
 */
Blockly.Field.prototype.getValue = function() {
  return this.getText();
};

/**
 * By default there is no difference between the human-readable text and
 * the language-neutral values.  Subclasses (such as dropdown) may define this.
 * @param {string} newValue New value.
 */
Blockly.Field.prototype.setValue = function(newValue) {
  if (newValue === null) {
    // No change if null.
    return;
  }
  var oldValue = this.getValue();
  if (oldValue == newValue) {
    return;
  }
  if (this.sourceBlock_ && Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockChange(
        this.sourceBlock_, 'field', this.name, oldValue, newValue));
  }
  this.setText(newValue);
};

/**
 * Handle a mouse down event on a field.
 * @param {!Event} e Mouse down event.
 * @private
 */
Blockly.Field.prototype.onMouseDown_ = function(e) {
  if (!this.sourceBlock_ || !this.sourceBlock_.workspace) {
    return;
  }
  var gesture = this.sourceBlock_.workspace.getGesture(e);
  if (gesture) {
    gesture.setStartField(this);
  }
  // 这里原来读的是全局 `event` 而不是参数 `e`。触摸事件在现代浏览器上根本不设
  // window.event，于是拿到 undefined，判定恒为 true —— 手指按在积木的参数上时
  // 字段以为自己正被触摸操作，把这次按下吃掉，积木就拖不动了。
  this.useTouchInteraction_ = Blockly.Touch.getTouchIdentifierFromEvent(e) !== 'mouse';
};

/**
 * Change the tooltip text for this field.
 * @param {string|!Element} _newTip Text for tooltip or a parent element to
 *     link to for its tooltip.
 * @abstract
 */
Blockly.Field.prototype.setTooltip = function(_newTip) {
  // Non-abstract sub-classes may wish to implement this.  See FieldLabel.
};

/**
 * Select the element to bind the click handler to. When this element is
 * clicked on an editable field, the editor will open.
 *
 * If the block has only one field and no output connection, we handle clicks
 * over the whole block. Otherwise, handle clicks over the the group containing
 * the field.
 *
 * @return {!Element} Element to bind click handler to.
 * @private
 */
Blockly.Field.prototype.getClickTarget_ = function() {
  var nFields = 0;

  for (var i = 0, input; input = this.sourceBlock_.inputList[i]; i++) {
    nFields += input.fieldRow.length;
  }
  /*
   * A menu block is all dropdown, so the whole block is the field.
   *
   * Only a shadow one, though.  A reporter you click to see its value --
   * "[cos v] of ()" is the plain example, and every extension block shaped
   * like it -- also has one field and an output, and handing the field its
   * whole body left nowhere to click to run it: every press anywhere on the
   * block, edge included, opened the menu.  A shadow menu block has nothing
   * to run, so for that one the block and the field really are the same
   * thing.
   */
  if (nFields <= 1 && this.sourceBlock_.outputConnection &&
      this.sourceBlock_.isShadow()) {
    return this.sourceBlock_.getSvgRoot();
  } else {
    return this.getSvgRoot();
  }
};

/**
 * Return the absolute coordinates of the top-left corner of this field.
 * The origin (0,0) is the top-left corner of the page body.
 * @return {!goog.math.Coordinate} Object with .x and .y properties.
 * @private
 */
Blockly.Field.prototype.getAbsoluteXY_ = function() {
  return goog.style.getPageOffset(this.getClickTarget_());
};

/**
 * Whether this field references any Blockly variables.  If true it may need to
 * be handled differently during serialization and deserialization.  Subclasses
 * may override this.
 * @return {boolean} True if this field has any variable references.
 * @package
 */
Blockly.Field.prototype.referencesVariables = function() {
  return false;
};
