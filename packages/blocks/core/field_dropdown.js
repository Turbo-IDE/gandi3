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
 * @fileoverview Dropdown input field.  Used for editable titles and variables.
 * In the interests of a consistent UI, the toolbox shares some functions and
 * properties with the context menu.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.FieldDropdown');

goog.require('Blockly.Field');
goog.require('Blockly.DropDownDiv');
goog.require('goog.dom');
goog.require('goog.events');
goog.require('goog.style');
goog.require('goog.ui.Menu');
goog.require('goog.ui.MenuItem');
goog.require('goog.ui.LabelInput');
goog.require('goog.events.EventType');
goog.require('goog.userAgent');
goog.require('goog.string');


/**
 * Class for an editable dropdown field.
 * @param {(!Array.<!Array>|!Function)} menuGenerator An array of options
 *     for a dropdown list, or a function which generates these options.
 * @param {Function=} opt_validator A function that is executed when a new
 *     option is selected, with the newly selected value as its sole argument.
 *     If it returns a value, that value (which must be one of the options) will
 *     become selected in place of the newly selected option, unless the return
 *     value is null, in which case the change is aborted.
 * @extends {Blockly.Field}
 * @constructor
 */
Blockly.FieldDropdown = function(menuGenerator, opt_validator) {
  this.menuGenerator_ = menuGenerator;
  this.trimOptions_();
  var firstTuple = this.getOptions()[0];

  // Call parent's constructor.
  Blockly.FieldDropdown.superClass_.constructor.call(this, firstTuple[1],
      opt_validator);
  this.addArgType('dropdown');
};

goog.inherits(Blockly.FieldDropdown, Blockly.Field);

/**
 * Construct a FieldDropdown from a JSON arg object.
 * @param {!Object} element A JSON object with options.
 * @returns {!Blockly.FieldDropdown} The new field instance.
 * @package
 * @nocollapse
 */
Blockly.FieldDropdown.fromJson = function(element) {
  return new Blockly.FieldDropdown(element['options']);
};

/**
 * Horizontal distance that a checkmark overhangs the dropdown.
 */
Blockly.FieldDropdown.CHECKMARK_OVERHANG = 25;

/**
 * Mouse cursor style when over the hotspot that initiates the editor.
 */
Blockly.FieldDropdown.prototype.CURSOR = 'default';

/**
 * Closure menu item currently selected.
 * @type {?goog.ui.MenuItem}
 */
Blockly.FieldDropdown.prototype.selectedItem = null;

/**
 * Language-neutral currently selected string or image object.
 * @type {string|!Object}
 * @private
 */
Blockly.FieldDropdown.prototype.value_ = '';

/**
 * SVG image element if currently selected option is an image, or null.
 * @type {SVGElement}
 * @private
 */
Blockly.FieldDropdown.prototype.imageElement_ = null;

/**
 * Object with src, height, width, and alt attributes if currently selected
 * option is an image, or null.
 * @type {Object}
 * @private
 */
Blockly.FieldDropdown.prototype.imageJson_ = null;

/**
 * Install this dropdown on a block.
 */
Blockly.FieldDropdown.prototype.init = function() {
  if (this.fieldGroup_) {
    // Dropdown has already been initialized once.
    return;
  }
  // Add dropdown arrow: "option ▾" (LTR) or "▾ אופציה" (RTL)
  // Positioned on render, after text size is calculated.
  /** @type {Number} */
  this.arrowSize_ = 12;
  /** @type {Number} */
  this.arrowX_ = 0;
  /** @type {Number} */
  this.arrowY_ = 11;
  this.arrow_ = Blockly.utils.createSvgElement('image', {
    'height': this.arrowSize_ + 'px',
    'width': this.arrowSize_ + 'px'
  });
  this.arrow_.setAttributeNS('http://www.w3.org/1999/xlink',
      'xlink:href', Blockly.mainWorkspace.options.pathToMedia + 'dropdown-arrow.svg');
  this.className_ += ' blocklyDropdownText';

  Blockly.FieldDropdown.superClass_.init.call(this);
  // If not in a shadow block, draw a box.
  if (!this.sourceBlock_.isShadow()) {
    this.box_ = Blockly.utils.createSvgElement('rect', {
      'rx': Blockly.BlockSvg.CORNER_RADIUS,
      'ry': Blockly.BlockSvg.CORNER_RADIUS,
      'x': 0,
      'y': 0,
      'width': this.size_.width,
      'height': this.size_.height,
      'stroke': this.sourceBlock_.getColourTertiary(),
      'fill': this.sourceBlock_.getColour(),
      'class': 'blocklyBlockBackground',
      'fill-opacity': 1
    }, null);
    this.fieldGroup_.insertBefore(this.box_, this.textElement_);
  }
  // Force a reset of the text to add the arrow.
  var text = this.text_;
  this.text_ = null;
  this.setText(text);
};

/**
 * Create a dropdown menu under the text.
 * @private
 */
Blockly.FieldDropdown.prototype.showEditor_ = function() {
  var options = this.getOptions();
  var menu = new goog.ui.Menu();
  var labelInput;
  if (options.length == 0 || Blockly.locked) return;

  this.dropDownOpen_ = true;
  // If there is an existing drop-down someone else owns, hide it immediately and clear it.
  Blockly.DropDownDiv.hideWithoutAnimation();
  Blockly.DropDownDiv.clearContent();

  var contentDiv = Blockly.DropDownDiv.getContentDiv();

  var thisField = this;
  var highlightIndex = -1;

  function createMenus(menuOptions) {
    for (var i = 0; i < menuOptions.length; i++) {
      var content = menuOptions[i][0]; // Human-readable text or image.
      var value = menuOptions[i][1];   // Language-neutral value.
      if (typeof content == 'object') {
        // An image, not text.
        var image = new Image(content['width'], content['height']);
        image.src = content['src'];
        image.alt = content['alt'] || '';
        content = image;
      }
      var menuItem = new goog.ui.MenuItem(content);
      menuItem.setValue(value);
      /*
       * 第三项是附加信息（变量下拉按分类分组用的，见 FieldVariable.groupedOptions_）：
       * `header` 是一行点不了的小标题，`indent` 是标题底下往里缩一格的那几项。
       */
      var extra = menuOptions[i][2];
      if (extra && extra.header) {
        menuItem.setEnabled(false);
        menu.addChild(menuItem, true);
        Blockly.utils.addClass(menuItem.getElement(), 'blocklyDropdownHeader');
        continue;
      }
      menuItem.setCheckable(true);
      menu.addChild(menuItem, true);
      if (extra && extra.indent) {
        Blockly.utils.addClass(menuItem.getElement(), 'blocklyDropdownIndented');
      }
      var checked = thisField.isEqual(value, thisField.value_);
      menuItem.setChecked(checked);
      if (checked) {
        thisField.selectedItem = menuItem;
      }
    }
  }

  var CREATE_BROADCAST_PREFIX = '__GANDI_CREATE_BROADCAST__:';
  var isBroadcastMenu = false;
  for (var bi = 0; bi < options.length; bi++) {
    if (options[bi][1] === Blockly.NEW_BROADCAST_MESSAGE_ID) {
      isBroadcastMenu = true;
      break;
    }
  }

  function selectMenuItem(menuItem) {
    if (!menuItem) {
      return;
    }
    var val = menuItem.getValue && menuItem.getValue();
    if (typeof val == 'string' && val.indexOf(CREATE_BROADCAST_PREFIX) === 0) {
      var msgName = val.slice(CREATE_BROADCAST_PREFIX.length);
      var ws = thisField.sourceBlock_ && thisField.sourceBlock_.workspace;
      if (ws && ws.isFlyout && ws.targetWorkspace) {
        ws = ws.targetWorkspace;
      }
      if (ws && msgName) {
        var existing = ws.getVariable(msgName, Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE);
        var variable = existing || ws.createVariable(msgName, Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE);
        if (variable) {
          thisField.setValue(variable.getId());
        }
      }
      return;
    }
    thisField.onItemSelected(menu, menuItem);
  }

  function handleInputChange() {
    var rawQuery = goog.string.trim(labelInput.getValue());
    var query = rawQuery.toUpperCase();
    /*
     * 按 `search`（有的话）匹配：分组底下只写名字，真名里带着分类，搜分类名也找得到。
     * 小标题自己不参与匹配，底下有一项留下来它才留下来。
     */
    var temporaryOptions = [];
    var header = null;
    var exactMatch = false;
    for (var i = 0; i < options.length; i++) {
      var opt = options[i];
      var extra = opt[2];
      if (extra && extra.header) {
        header = opt;
        continue;
      }
      if (!(extra && extra.indent)) {
        header = null;
      }
      var words = (extra && extra.search) || opt[0];
      if (typeof words != 'string') {
        words = (words && words.alt) || '';
      }
      if (rawQuery && opt[1] !== Blockly.NEW_BROADCAST_MESSAGE_ID &&
          words.toUpperCase() === query) {
        exactMatch = true;
      }
      if (words.toUpperCase().includes(query)) {
        if (header) {
          temporaryOptions.push(header);
          header = null;
        }
        temporaryOptions.push(opt);
      }
    }
    // 广播菜单搜索输入新消息名时，直接提供「创建消息“xxx”」入口（类似 TurboWarp）
    if (isBroadcastMenu && rawQuery && !exactMatch) {
      var createPrefix = Blockly.Msg.NEW_BROADCAST_MESSAGE || '新消息';
      temporaryOptions.push([
        createPrefix + ' \u201c' + rawQuery + '\u201d',
        CREATE_BROADCAST_PREFIX + rawQuery
      ]);
    }
    menu.removeChildren(true);
    highlightIndex = -1;
    createMenus(temporaryOptions);
  }

  function handleKeyDown(event) {
    var highlightClassName = 'goog-menuitem-highlight';
    if (event.key === "ArrowDown" || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      var totalChild = menu.getChildCount();
      if (totalChild === 0) {
        return;
      }
      highlightIndex !== -1 &&
      Blockly.utils.removeClass(menu.getChildAt(highlightIndex).getElement(), highlightClassName);
      // 小标题点不了，方向键也跳过它
      for (var tries = 0; tries < totalChild; tries++) {
        if (event.key === 'ArrowDown') {
          highlightIndex = (highlightIndex + 1) % totalChild;
        } else {
          highlightIndex = (highlightIndex + totalChild - 1) % totalChild;
        }
        if (menu.getChildAt(highlightIndex).isEnabled()) {
          break;
        }
      }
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
      var chosen = highlightIndex < 0 ? null : menu.getChildAt(highlightIndex);
      if (!chosen) {
        // 搜索后未按方向键直接回车：选中第一项可点击的候选（如新建消息项）
        for (var ci = 0; ci < menu.getChildCount(); ci++) {
          var cand = menu.getChildAt(ci);
          if (cand && cand.isEnabled()) {
            chosen = cand;
            break;
          }
        }
      }
      if (!chosen || !chosen.isEnabled()) {
        return;
      }
      event.preventDefault();
      selectMenuItem(chosen);
      Blockly.DropDownDiv.hide();
      Blockly.Events.setGroup(false);
      return;
    }
  }

  if (Blockly.showDropdownSearchableDropdowns) {
    labelInput = new goog.ui.LabelInput('');
    labelInput.render(contentDiv);
    Blockly.utils.addClass(labelInput.getElement(), 'blocklyDropdownInput');
    goog.events.listen(labelInput.getElement(), goog.events.EventType.INPUT, handleInputChange);
    goog.events.listen(labelInput.getElement(), goog.events.EventType.KEYDOWN, handleKeyDown);
  }

  function callback(e) {
    var menuItem = e.target;
    if (menuItem) {
      selectMenuItem(menuItem);
    }
    Blockly.DropDownDiv.hide();
    Blockly.Events.setGroup(false);
  }
  createMenus(options);
  // Listen for mouse/keyboard events.
  goog.events.listen(menu, goog.ui.Component.EventType.ACTION, callback);

  // Record windowSize and scrollOffset before adding menu.
  menu.render(contentDiv);
  var menuDom = menu.getElement();
  Blockly.utils.addClass(menuDom, 'blocklyDropdownMenu');
  if (Blockly.showDropdownSearchableDropdowns) {
    Blockly.utils.addClass(menuDom, 'blocklyDropdownMenuWithSearch');
  }
  // Record menuSize after adding menu.
  var menuSize = goog.style.getSize(menuDom);
  // Recalculate height for the total content, not only box height.
  menuSize.height = menuDom.scrollHeight;

  var primaryColour = (this.sourceBlock_.isShadow()) ?
    this.sourceBlock_.parentBlock_.getColour() : this.sourceBlock_.getColour();

  Blockly.DropDownDiv.setColour(primaryColour, this.sourceBlock_.getColourTertiary());

  var category = (this.sourceBlock_.isShadow()) ?
    this.sourceBlock_.parentBlock_.getCategory() : this.sourceBlock_.getCategory();
  Blockly.DropDownDiv.setCategory(category);

  // Calculate positioning based on the field position.
  var scale = this.sourceBlock_.workspace.scale;
  var bBox = {width: this.size_.width, height: this.size_.height};
  bBox.width *= scale;
  bBox.height *= scale;
  /*
   * Where the field starts, taken from the group's transform rather than from
   * what it happens to have painted.
   *
   * A field's text is drawn by Blockly.TextLayer, not by an SVG <text> under
   * the field's own group -- so the group's rendered box is only the drop-down
   * arrow, sitting at the field's right-hand end.  Measuring it put the menu a
   * whole field-width too far right, and the wider the field the worse it got.
   */
  var ctm = this.fieldGroup_.getScreenCTM();
  var position = ctm ? {left: ctm.e, top: ctm.f} :
      this.fieldGroup_.getBoundingClientRect();
  var primaryX = position.left + bBox.width / 2;
  var primaryY = position.top + bBox.height;
  var secondaryX = primaryX;
  var secondaryY = position.top;
  // Set bounds to workspace; show the drop-down.
  Blockly.DropDownDiv.setBoundsElement(this.sourceBlock_.workspace.getParentSvg().parentNode);
  Blockly.DropDownDiv.show(
      this, primaryX, primaryY, secondaryX, secondaryY, this.onHide.bind(this));

  menu.setAllowAutoFocus(true);
  menuDom.focus();

  // Update colour to look selected.
  // 深色/高对比度配色下 tertiary 是提亮的描边色，不能拿来当亮字后面的背景，改用 secondary（#655）。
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
};

/**
 * 下拉框平时和积木同色，深的那一档留给「菜单正开着」。
 *
 * 和原版 Scratch 一致：`绝对值 ▾` 是一块跟积木一个绿、只描了一圈深绿边的牌子，
 * 不是一块深绿的牌子。
 * @return {?string} 颜色。
 * @protected
 */
Blockly.FieldDropdown.prototype.boxFillAtRest_ = function() {
  return this.sourceBlock_ ? this.sourceBlock_.getColour() : null;
};

/**
 * Callback for when the drop-down is hidden.
 */
Blockly.FieldDropdown.prototype.onHide = function() {
  this.dropDownOpen_ = false;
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
 * Handle the selection of an item in the dropdown menu.
 * @param {!goog.ui.Menu} menu The Menu component clicked.
 * @param {!goog.ui.MenuItem} menuItem The MenuItem selected within menu.
 */
Blockly.FieldDropdown.prototype.onItemSelected = function(menu, menuItem) {
  var value = menuItem.getValue();
  if (this.sourceBlock_) {
    // Call any validation function, and allow it to override.
    value = this.callValidator(value);
  }
  // If the value of the menu item is a function, call it and do not select it.
  if (typeof value == 'function') {
    value();
    return;
  }
  if (value !== null) {
    this.setValue(value);
  }
};

/**
 * Factor out common words in statically defined options.
 * Create prefix and/or suffix labels.
 * @private
 */
Blockly.FieldDropdown.prototype.trimOptions_ = function() {
  this.prefixField = null;
  this.suffixField = null;
  var options = this.menuGenerator_;
  if (!Array.isArray(options)) {
    return;
  }
  var hasImages = false;

  // Localize label text and image alt text.
  for (var i = 0; i < options.length; i++) {
    var label = options[i][0];
    if (typeof label == 'string') {
      options[i][0] = Blockly.utils.replaceMessageReferences(label);
    } else {
      if (label.alt != null) {
        options[i][0].alt = Blockly.utils.replaceMessageReferences(label.alt);
      }
      hasImages = true;
    }
  }
  if (hasImages || options.length < 2) {
    return;  // Do nothing if too few items or at least one label is an image.
  }
  var strings = [];
  for (var i = 0; i < options.length; i++) {
    strings.push(options[i][0]);
  }
  var shortest = Blockly.utils.shortestStringLength(strings);
  var prefixLength = Blockly.utils.commonWordPrefix(strings, shortest);
  var suffixLength = Blockly.utils.commonWordSuffix(strings, shortest);
  if (!prefixLength && !suffixLength) {
    return;
  }
  if (shortest <= prefixLength + suffixLength) {
    // One or more strings will entirely vanish if we proceed.  Abort.
    return;
  }
  if (prefixLength) {
    this.prefixField = strings[0].substring(0, prefixLength - 1);
  }
  if (suffixLength) {
    this.suffixField = strings[0].substr(1 - suffixLength);
  }
  // Remove the prefix and suffix from the options.
  var newOptions = [];
  for (var i = 0; i < options.length; i++) {
    var text = options[i][0];
    var value = options[i][1];
    text = text.substring(prefixLength, text.length - suffixLength);
    newOptions[i] = [text, value];
  }
  this.menuGenerator_ = newOptions;
};

/**
 * @return {boolean} True if the option list is generated by a function.
 *     Otherwise false.
 */
Blockly.FieldDropdown.prototype.isOptionListDynamic = function() {
  return (typeof this.menuGenerator_ == 'function');
};

/**
 * Return a list of the options for this dropdown.
 * @return {!Array.<!Array>} Array of option tuples:
 *     (human-readable text or image, language-neutral name).
 */
Blockly.FieldDropdown.prototype.getOptions = function() {
  if ((typeof this.menuGenerator_ == 'function')) {
    return this.menuGenerator_.call(this);
  }
  return /** @type {!Array.<!Array.<string>>} */ (this.menuGenerator_);
};

/**
 * Get the language-neutral value from this dropdown menu.
 * @return {string} Current text.
 */
Blockly.FieldDropdown.prototype.getValue = function() {
  return this.value_;
};

/**
 * Set the language-neutral value for this dropdown menu.
 * @param {string} newValue New value to set.
 */
Blockly.FieldDropdown.prototype.setValue = function(newValue) {
  if (newValue === null || newValue === this.value_) {
    return;  // No change if null.
  }
  if (this.sourceBlock_ && Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockChange(
        this.sourceBlock_, 'field', this.name, this.value_, newValue));
  }
  // Clear menu item for old value.
  if (this.selectedItem) {
    this.selectedItem.setChecked(false);
    this.selectedItem = null;
  }
  this.value_ = newValue;
  // Look up and display the human-readable text.
  var options = this.getOptions();
  for (var i = 0; i < options.length; i++) {
    // Options are tuples of human-readable text and language-neutral values.
    if (this.isEqual(options[i][1], newValue)) {
      var content = options[i][0];
      if (typeof content == 'object') {
        this.imageJson_ = content;
        this.text_ = content.alt;
      } else {
        this.imageJson_ = null;
        this.text_ = content;
      }
      // Always rerender if either the value or the text has changed.
      this.forceRerender();
      return;
    }
  }
  // Value not found.  Add it, maybe it will become valid once set
  // (like variable names).
  this.text_ = newValue;
  this.forceRerender();
};

Blockly.FieldDropdown.prototype.isEqual = function(value, other) {
  // The value of the field is not necessarily a string type.
  if (typeof value === 'boolean') {
    return value.toString() === other.toString();
  }
  return value == other;
};

/**
 * Sets the text in this field.  Trigger a rerender of the source block.
 * @param {?string} text New text.
 */
Blockly.FieldDropdown.prototype.setText = function(text) {
  if (text === null || text === this.text_) {
    // No change if null.
    return;
  }
  this.text_ = text;
  this.updateTextNode_();

  if (this.textElement_) {
    this.textElement_.parentNode.appendChild(this.arrow_);
  }
  if (this.sourceBlock_ && this.sourceBlock_.rendered) {
    this.sourceBlock_.render();
    this.sourceBlock_.bumpNeighbours_();
  }
};

/**
 * Position a drop-down arrow at the appropriate location at render-time.
 * @param {number} x X position the arrow is being rendered at, in px.
 * @return {number} Amount of space the arrow is taking up, in px.
 */
Blockly.FieldDropdown.prototype.positionArrow = function(x) {
  if (!this.arrow_) {
    return 0;
  }

  var addedWidth = 0;
  if (this.sourceBlock_.RTL) {
    this.arrowX_ = this.arrowSize_ - Blockly.BlockSvg.DROPDOWN_ARROW_PADDING;
    addedWidth = this.arrowSize_ + Blockly.BlockSvg.DROPDOWN_ARROW_PADDING;
  } else {
    this.arrowX_ = x + Blockly.BlockSvg.DROPDOWN_ARROW_PADDING / 2;
    addedWidth = this.arrowSize_ + Blockly.BlockSvg.DROPDOWN_ARROW_PADDING;
  }
  if (this.box_) {
    // Bump positioning to the right for a box-type drop-down.
    this.arrowX_ += Blockly.BlockSvg.BOX_FIELD_PADDING;
  }
  this.arrow_.setAttribute('transform',
      'translate(' + this.arrowX_ + ',' + this.arrowY_ + ')');
  return addedWidth;
};

/**
 * Close the dropdown menu if this input is being deleted.
 */
Blockly.FieldDropdown.prototype.dispose = function() {
  this.selectedItem = null;
  Blockly.WidgetDiv.hideIfOwner(this);
  Blockly.FieldDropdown.superClass_.dispose.call(this);
};

Blockly.Field.register('field_dropdown', Blockly.FieldDropdown);
