/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2016 Massachusetts Institute of Technology
 * All rights reserved.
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
 * @fileoverview Field for numbers. Includes validator and numpad on touch.
 * @author tmickel@mit.edu (Tim Mickel)
 */
'use strict';

goog.provide('Blockly.FieldNumber');

goog.require('Blockly.FieldTextInput');
goog.require('Blockly.Touch');
goog.require('goog.math');
goog.require('goog.userAgent');

/**
 * Class for an editable number field.
 * In scratch-blocks, the min/max/precision properties are only used
 * to construct a restrictor on typable characters, and to inform the pop-up
 * numpad on touch devices.
 * These properties are included here (i.e. instead of just accepting a
 * decimalAllowed, negativeAllowed) to maintain API compatibility with Blockly
 * and Blockly for Android.
 * @param {(string|number)=} opt_value The initial content of the field. The value
 *     should cast to a number, and if it does not, '0' will be used.
 * @param {(string|number)=} opt_min Minimum value.
 * @param {(string|number)=} opt_max Maximum value.
 * @param {(string|number)=} opt_precision Precision for value.
 * @param {Function=} opt_validator An optional function that is called
 *     to validate any constraints on what the user entered.  Takes the new
 *     text as an argument and returns the accepted text or null to abort
 *     the change.
 * @param {?boolean} verify_when_blur Verify when the input box loses focus
 * @extends {Blockly.FieldTextInput}
 * @constructor
 */
Blockly.FieldNumber = function(opt_value, opt_min, opt_max, opt_precision,
    opt_validator, verify_when_blur) {
  var numRestrictor = this.getNumRestrictor(opt_min, opt_max, opt_precision);
  opt_value = (opt_value && !isNaN(opt_value)) ? String(opt_value) : '0';
  Blockly.FieldNumber.superClass_.constructor.call(
      this, opt_value, opt_validator, numRestrictor, verify_when_blur);
  this.addArgType('number');
  this.setValidator((value) => /^-?\d+(\.\d+)?$/.test(value) ? value : null);
};
goog.inherits(Blockly.FieldNumber, Blockly.FieldTextInput);

/*
 * 数字字段不截断、也不许换行。
 *
 * 它继承自 FieldTextInput，那边为了长文本打开的两个开关会**默认漏下来**，
 * 必须显式关掉：这个框的内容天然短，截了会让人以为值被改了；而多行输入对它
 * 更是没有意义（换行进不了值，只会把编辑器撑高）。
 */
Blockly.FieldNumber.prototype.TRUNCATE_LONG_TEXT = false;
Blockly.FieldNumber.prototype.MULTILINE_EDIT = false;

/**
 * Construct a FieldNumber from a JSON arg object.
 * @param {!Object} options A JSON object with options (value, min, max, and
 *                          precision).
 * @returns {!Blockly.FieldNumber} The new field instance.
 * @package
 * @nocollapse
 */
Blockly.FieldNumber.fromJson = function(options) {
  return new Blockly.FieldNumber(options['value'],
      options['min'], options['max'], options['precision'], undefined, true);
};

/**
 * Fixed width of the num-pad drop-down, in px.
 * @type {number}
 * @const
 */
Blockly.FieldNumber.DROPDOWN_WIDTH = 224;

/**
 * Buttons for the num-pad, in order from the top left.
 * Values are strings of the number or symbol will be added to the field text
 * when the button is pressed.
 * @type {Array.<string>}
 * @const
 */
/*
 * 四列：右边一列是功能键（退格、减一、加一、换系统键盘），最底下一整行「确定」。
 *
 * 原版是三列，只有数字、小数点、负号和退格。反馈 #537 要的是跟原版一样的小键盘再加上
 * 加减：手指点不准光标、也不方便连打，「转 15 度再多转一点」这种事按加减最顺手。换系统
 * 键盘给要粘贴、要打长串的人（连点两下输入框也行），编辑器自己的数字框用的是同一种排法
 * （gandi-gui-3.0 的 ui/numpad.tsx），两处长得一样。
 * 'back' / 'step-' / 'step+' / 'keyboard' / 'ok' 是功能键，别的照原版：按下去把字插进光标处。
 */
Blockly.FieldNumber.NUMPAD_BUTTONS =
    ['7', '8', '9', 'back', '4', '5', '6', 'step-', '1', '2', '3', 'step+',
      '-', '0', '.', 'keyboard', 'ok'];

/** 两下点在输入框上、间隔不超过这么久算连点，换系统键盘。 */
Blockly.FieldNumber.DOUBLE_TAP_MS = 350;

/** 功能键的图标（线条风格跟编辑器一致，颜色跟着积木的文字色走）。 */
Blockly.FieldNumber.NUMPAD_ICONS_ = {
  'step-': '<path d="M6 12h12"/>',
  'step+': '<path d="M6 12h12M12 6v12"/>',
  'keyboard': '<rect x="2" y="5" width="20" height="14" rx="2"/>' +
      '<path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10"/>',
  'ok': '<path d="M5 12.5l4.5 4.5L19 7.5"/>'
};

/**
 * Src for the delete icon to be shown on the num-pad.
 * @type {string}
 * @const
 */
Blockly.FieldNumber.NUMPAD_DELETE_ICON = 'data:image/svg+xml;utf8,' +
  '<svg ' +
  'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">' +
  '<path d="M28.89,11.45H16.79a2.86,2.86,0,0,0-2,.84L9.09,1' +
  '8a2.85,2.85,0,0,0,0,4l5.69,5.69a2.86,2.86,0,0,0,2,.84h12' +
  '.1a2.86,2.86,0,0,0,2.86-2.86V14.31A2.86,2.86,0,0,0,28.89' +
  ',11.45ZM27.15,22.73a1,1,0,0,1,0,1.41,1,1,0,0,1-.71.3,1,1' +
  ',0,0,1-.71-0.3L23,21.41l-2.73,2.73a1,1,0,0,1-1.41,0,1,1,' +
  '0,0,1,0-1.41L21.59,20l-2.73-2.73a1,1,0,0,1,0-1.41,1,1,0,' +
  '0,1,1.41,0L23,18.59l2.73-2.73a1,1,0,1,1,1.42,1.41L24.42,20Z" fill="' +
  Blockly.Colours.numPadText + '"/></svg>';

/**
 * Currently active field during an edit.
 * Used to give a reference to the num-pad button callbacks.
 * @type {?FieldNumber}
 * @private
 */
Blockly.FieldNumber.activeField_ = null;

/**
 * Return an appropriate restrictor, depending on whether this FieldNumber
 * allows decimal or negative numbers.
 * @param {number|string|undefined} opt_min Minimum value.
 * @param {number|string|undefined} opt_max Maximum value.
 * @param {number|string|undefined} opt_precision Precision for value.
 * @return {!RegExp} Regular expression for this FieldNumber's restrictor.
 */
Blockly.FieldNumber.prototype.getNumRestrictor = function(opt_min, opt_max,
    opt_precision) {
  this.setConstraints_(opt_min, opt_max, opt_precision);
  var pattern = "[\\d]"; // Always allow digits.
  if (this.decimalAllowed_) {
    pattern += "|[\\.]";
  }
  if (this.negativeAllowed_) {
    pattern += "|[-]";
  }
  if (this.exponentialAllowed_) {
    pattern += "|[eE]";
  }
  return new RegExp(pattern);
};

/**
 * Set the constraints for this field.
 * @param {number=} opt_min Minimum number allowed.
 * @param {number=} opt_max Maximum number allowed.
 * @param {number=} opt_precision Step allowed between numbers
 */
Blockly.FieldNumber.prototype.setConstraints_ = function(opt_min, opt_max,
    opt_precision) {
  this.decimalAllowed_ = (typeof opt_precision == 'undefined') ||
      isNaN(opt_precision) || (opt_precision == 0) ||
      (Math.floor(opt_precision) != opt_precision);
  this.negativeAllowed_ = (typeof opt_min == 'undefined') || isNaN(opt_min) ||
      opt_min < 0;
  this.exponentialAllowed_ = this.decimalAllowed_;
};

/**
 * Show the inline free-text editor on top of the text and the num-pad if
 * appropriate.
 * @private
 */
Blockly.FieldNumber.prototype.showEditor_ = function() {
  if (Blockly.locked) return;
  Blockly.FieldNumber.activeField_ = this;
  // Do not focus on mobile devices so we can show the num-pad
  var showNumPad = this.useTouchInteraction_;
  Blockly.FieldNumber.superClass_.showEditor_.call(this, false, showNumPad);

  // Show a numeric keypad in the drop-down on touch
  if (showNumPad) {
    this.showNumPad_();
  }
};

/**
 * Show the number pad.
 * @private
 */
Blockly.FieldNumber.prototype.showNumPad_ = function() {
  // If there is an existing drop-down someone else owns, hide it immediately
  // and clear it.
  Blockly.DropDownDiv.hideWithoutAnimation();
  Blockly.DropDownDiv.clearContent();

  var contentDiv = Blockly.DropDownDiv.getContentDiv();

  // Accessibility properties
  contentDiv.setAttribute('role', 'menu');
  contentDiv.setAttribute('aria-haspopup', 'true');

  this.addButtons_(contentDiv);

  // Set colour and size of drop-down
  Blockly.DropDownDiv.setColour(this.sourceBlock_.parentBlock_.getColour(),
      this.sourceBlock_.getColourTertiary());
  contentDiv.style.width = Blockly.FieldNumber.DROPDOWN_WIDTH + 'px';

  this.position_();
};

/**
 * Figure out where to place the drop-down, and move it there.
 * @private
 */
Blockly.FieldNumber.prototype.position_ = function() {
  // Calculate positioning for the drop-down
  // sourceBlock_ is the rendered shadow field input box
  var scale = this.sourceBlock_.workspace.scale;
  var bBox = this.sourceBlock_.getHeightWidth();
  bBox.width *= scale;
  bBox.height *= scale;
  var position = this.getAbsoluteXY_();
  // If we can fit it, render below the shadow block
  var primaryX = position.x + bBox.width / 2;
  var primaryY = position.y + bBox.height;
  // If we can't fit it, render above the entire parent block
  var secondaryX = primaryX;
  var secondaryY = position.y;

  Blockly.DropDownDiv.setBoundsElement(
      this.sourceBlock_.workspace.getParentSvg().parentNode);
  Blockly.DropDownDiv.show(this, primaryX, primaryY, secondaryX, secondaryY,
      this.onHide_.bind(this));
};

/**
 * Add number, punctuation, and erase buttons to the numeric keypad's content
 * div.
 * @param {Element} contentDiv The div for the numeric keypad.
 * @private
 */
Blockly.FieldNumber.prototype.addButtons_ = function(contentDiv) {
  var buttonColour = this.sourceBlock_.parentBlock_.getColour();
  var buttonBorderColour = this.sourceBlock_.parentBlock_.getColourTertiary();

  var handlers = {
    'back': Blockly.FieldNumber.numPadEraseButtonTouch,
    'step-': Blockly.FieldNumber.numPadStepTouch_,
    'step+': Blockly.FieldNumber.numPadStepTouch_,
    'keyboard': Blockly.FieldNumber.numPadKeyboardTouch_,
    'ok': Blockly.FieldNumber.numPadOkTouch_
  };
  var titles = {
    'back': 'Delete', 'step-': '-1', 'step+': '+1', 'keyboard': 'Keyboard', 'ok': 'OK'
  };
  var buttons = Blockly.FieldNumber.NUMPAD_BUTTONS;
  for (var i = 0, buttonText; buttonText = buttons[i]; i++) {
    var button = document.createElement('button');
    button.setAttribute('role', 'menuitem');
    button.setAttribute('class', 'blocklyNumPadButton' +
        (handlers[buttonText] ? ' blocklyNumPadOp' : '') +
        (buttonText == 'ok' ? ' blocklyNumPadOk' : ''));
    button.setAttribute('style',
        'background:' + buttonColour + ';' +
        'border: 1px solid ' + buttonBorderColour + ';');
    button.setAttribute('data-key', buttonText);
    button.title = titles[buttonText] || buttonText;
    if (buttonText == 'back') {
      var eraseImage = document.createElement('img');
      eraseImage.src = Blockly.FieldNumber.NUMPAD_DELETE_ICON;
      button.appendChild(eraseImage);
    } else if (Blockly.FieldNumber.NUMPAD_ICONS_[buttonText]) {
      button.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" ' +
          'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
          'stroke-linejoin="round" aria-hidden="true">' +
          Blockly.FieldNumber.NUMPAD_ICONS_[buttonText] + '</svg>';
    } else {
      button.innerHTML = buttonText;
    }
    if (buttonText == 'keyboard') {
      /*
       * 系统键盘只在「用户激活」里聚焦才弹，而 touchstart 不算激活（touchend 才算）。
       * 按下时只拦住焦点，抬手再换。按下时的 touchstart 已被 bindEvent_ 取消，
       * 不会再补鼠标事件，所以 mouseup 只有真鼠标才来。
       */
      Blockly.bindEvent_(button, 'mousedown', null, function(e) {
        Blockly.Touch.clearTouchIdentifier();
        e.preventDefault();
      });
      button.addEventListener('touchend', Blockly.FieldNumber.numPadKeyboardTouch_);
      button.addEventListener('mouseup', Blockly.FieldNumber.numPadKeyboardTouch_);
    } else {
      Blockly.bindEvent_(button, 'mousedown', button,
          handlers[buttonText] || Blockly.FieldNumber.numPadButtonTouch);
    }
    // 不许打的键占着位置但不显示，四列的格子不乱。
    if ((buttonText == '.' && !this.decimalAllowed_) ||
        (buttonText == '-' && !this.negativeAllowed_)) {
      button.setAttribute('style', 'visibility: hidden');
    }
    contentDiv.appendChild(button);
  }
  this.bindDoubleTap_();
};

/**
 * 连点两下输入框：换系统键盘。
 *
 * 小键盘开着时输入框是只读的（不然系统键盘也会弹出来）；连点两下或者按小键盘上的键盘键，
 * 去掉只读、重新聚焦一次，系统键盘就出来了，小键盘收起。
 * @private
 */
Blockly.FieldNumber.prototype.bindDoubleTap_ = function() {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  if (!htmlInput || htmlInput.numPadTapWrapper_) {
    return;
  }
  var last = 0;
  htmlInput.numPadTapWrapper_ = Blockly.bindEvent_(htmlInput, 'touchend', null,
      function(e) {
        var now = Date.now();
        if (now - last < Blockly.FieldNumber.DOUBLE_TAP_MS &&
            htmlInput.hasAttribute('readonly')) {
          e.preventDefault();
          Blockly.FieldNumber.switchToKeyboard_();
          last = 0;
        } else {
          last = now;
        }
      });
};

/**
 * 换系统键盘：去掉只读、收起小键盘、在这次点按里重新聚焦。
 * @private
 */
Blockly.FieldNumber.switchToKeyboard_ = function() {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  if (!htmlInput) {
    return;
  }
  htmlInput.removeAttribute('readonly');
  // 只读时挂的那个「第一下按键先清空输入框」（onDocumentKeyDown_）摘掉：现在是正常打字。
  if (htmlInput.onDocumentKeyDownWrapper_) {
    Blockly.unbindEvent_(htmlInput.onDocumentKeyDownWrapper_);
    htmlInput.onDocumentKeyDownWrapper_ = null;
  }
  Blockly.DropDownDiv.hideWithoutAnimation();
  htmlInput.blur();
  htmlInput.focus();
  // 跟桌面上点开参数一样整串选中：直接打就是替换，点一下再放光标。
  htmlInput.select();
};

/**
 * 加一 / 减一：按框里现在的数算，算不出数就从 0 起。
 * @param {Event} e DOM event triggering the touch.
 * @private
 */
Blockly.FieldNumber.numPadStepTouch_ = function(e) {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  var field = Blockly.FieldNumber.activeField_;
  if (htmlInput && field) {
    var by = this.getAttribute('data-key') == 'step+' ? 1 : -1;
    var now = Number(htmlInput.value);
    var next = Math.round(((isFinite(now) ? now : 0) + by) * 1e6) / 1e6;
    if (!field.negativeAllowed_ && next < 0) {
      next = 0;
    }
    var text = String(next);
    Blockly.FieldNumber.updateDisplay_(text, text.length);
  }
  Blockly.Touch.clearTouchIdentifier();
  e.preventDefault();
};

/**
 * 换系统键盘那颗键。
 * @param {Event} e DOM event triggering the touch.
 * @private
 */
Blockly.FieldNumber.numPadKeyboardTouch_ = function(e) {
  Blockly.Touch.clearTouchIdentifier();
  e.preventDefault();
  Blockly.FieldNumber.switchToKeyboard_();
};

/**
 * 确定：跟在键盘上按回车一样收起编辑器，值在收起时写进积木。
 * @param {Event} e DOM event triggering the touch.
 * @private
 */
Blockly.FieldNumber.numPadOkTouch_ = function(e) {
  Blockly.Touch.clearTouchIdentifier();
  e.preventDefault();
  Blockly.WidgetDiv.hide();
  Blockly.DropDownDiv.hideWithoutAnimation();
};

/**
 * Call for when a num-pad number or punctuation button is touched.
 * Determine what the user is inputting and update the text field appropriately.
 * @param {Event} e DOM event triggering the touch.
 */
Blockly.FieldNumber.numPadButtonTouch = function(e) {
  // String of the button (e.g., '7')
  var spliceValue = this.innerHTML;
  // Old value of the text field
  var oldValue = Blockly.FieldTextInput.htmlInput_.value;
  // Determine the selected portion of the text field
  var selectionStart = Blockly.FieldTextInput.htmlInput_.selectionStart;
  var selectionEnd = Blockly.FieldTextInput.htmlInput_.selectionEnd;

  // Splice in the new value
  var newValue = oldValue.slice(0, selectionStart) + spliceValue +
      oldValue.slice(selectionEnd);

  // Set new value and advance the cursor
  Blockly.FieldNumber.updateDisplay_(newValue, selectionStart + spliceValue.length);

  // This is just a click.
  Blockly.Touch.clearTouchIdentifier();

  // Prevent default to not lose input focus
  e.preventDefault();
};

/**
 * Call for when the num-pad erase button is touched.
 * Determine what the user is asking to erase, and erase it.
 * @param {Event} e DOM event triggering the touch.
 */
Blockly.FieldNumber.numPadEraseButtonTouch = function(e) {
  // Old value of the text field
  var oldValue = Blockly.FieldTextInput.htmlInput_.value;
  // Determine what is selected to erase (if anything)
  var selectionStart = Blockly.FieldTextInput.htmlInput_.selectionStart;
  var selectionEnd = Blockly.FieldTextInput.htmlInput_.selectionEnd;

  // If selection is zero-length, shift start to the left 1 character
  if (selectionStart == selectionEnd) {
    selectionStart = Math.max(0, selectionStart - 1);
  }

  // Cut out selected range
  var newValue = oldValue.slice(0, selectionStart) +
      oldValue.slice(selectionEnd);

  Blockly.FieldNumber.updateDisplay_(newValue, selectionStart);

  // This is just a click.
  Blockly.Touch.clearTouchIdentifier();

  // Prevent default to not lose input focus which resets cursors in Chrome
  e.preventDefault();
};

/**
 * Update the displayed value and resize/scroll the text field as needed.
 * @param {string} newValue The new text to display.
 * @param {string} newSelection The new index to put the cursor
 * @private.
 */
Blockly.FieldNumber.updateDisplay_ = function(newValue, newSelection) {
  var htmlInput = Blockly.FieldTextInput.htmlInput_;
  // Updates the display. The actual setValue occurs when editing ends.
  htmlInput.value = newValue;
  // Resize and scroll the text field appropriately
  Blockly.FieldNumber.superClass_.resizeEditor_.call(
      Blockly.FieldNumber.activeField_);
  htmlInput.setSelectionRange(newSelection, newSelection);
  htmlInput.scrollLeft = htmlInput.scrollWidth;
  Blockly.FieldNumber.activeField_.validate_();
};

/**
 * Callback for when the drop-down is hidden.
 */
Blockly.FieldNumber.prototype.onHide_ = function() {
  // Clear accessibility properties
  Blockly.DropDownDiv.content_.removeAttribute('role');
  Blockly.DropDownDiv.content_.removeAttribute('aria-haspopup');
};

Blockly.Field.register('field_number', Blockly.FieldNumber);
