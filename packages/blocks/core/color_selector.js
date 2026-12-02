/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2011 Google Inc.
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

'use strict';

/**
 * @name Blockly.ColorSelector
 * @namespace
 */
goog.provide('Blockly.ColorSelector');

goog.require('goog.dom');


/**
 * RGB value list of colors available for selection.
 * @type {Array.<!string>}
 */
Blockly.ColorSelector.colors = [
  "57, 198, 108",
  "45, 140, 255",
  "255, 199, 0",
  "250, 89, 76",
  "111, 86, 249",
  "64, 242, 199",
  "49, 181, 255",
  "238, 70, 211",
  "234, 105, 47",
];

Blockly.ColorSelector.isOpen = false;

/**
 * Host hook for colours outside the swatch list.  When set, the selector shows a
 * last "custom" tile; clicking it hides the selector and calls
 * customPicker(anchorRect, currentColor, apply) -- `apply` takes an "r, g, b"
 * string, the same format the swatches use, so nothing downstream (frame
 * events, VM save, XML) needs to know a colour was custom.
 * @type {?function(!ClientRect, string, function(string))}
 */
Blockly.ColorSelector.customPicker = null;

Blockly.ColorSelector.show = function(target, color, onChange) {
  this.targetNode = target;

  this.setColor(color || this.selectedColor_);
  this.onChange = onChange;
  // The custom tile only exists when the host can open a picker for it.
  this.customOption_.style.display = this.customPicker ? '' : 'none';
  this.isOpen = true;
  this.position_(target);
  this.selectorRoot_.classList.remove('blocklyColorSelectorHidden');
  setTimeout(() => {
    this.closeListener = Blockly.bindEvent_(document, 'mouseup', this, this.handleClose);
  }, 1);
};

Blockly.ColorSelector.hide = function() {
  if (this.isOpen) {
    this.selectorRoot_.classList.add('blocklyColorSelectorHidden');
    Blockly.unbindEvent_(this.closeListener);
    this.onChange = null;
  }
};

Blockly.ColorSelector.createDom = function() {
  this.selectorRoot_ = goog.dom.createDom('div', "blocklyColorSelector blocklyColorSelectorHidden");
  const colorListContainer = goog.dom.createDom("div", "blocklyColorOptions");
  this.colors.forEach((color) => {
    const colorOption = goog.dom.createDom("div", "blocklyColorOption" );
    colorOption.setAttribute('color', color);
    colorOption.style.setProperty("--color", `rgb(${color})`);
    colorListContainer.appendChild(colorOption);
    Blockly.bindEvent_(colorOption, 'mouseup', this, this.onSelect);
  });
  // A colour wheel tile; --color is filled in when the current colour is custom.
  this.customOption_ = goog.dom.createDom("div", "blocklyColorOption blocklyColorOptionCustom");
  Blockly.bindEvent_(this.customOption_, 'mouseup', this, this.onCustom);
  colorListContainer.appendChild(this.customOption_);
  this.selectorRoot_.appendChild(colorListContainer);

  this.setColor(this.colors[0]);

  document.body.appendChild(this.selectorRoot_);
};

Blockly.ColorSelector.handleClose = function(e) {
  if (this.targetNode !== e.target && this.selectorRoot_ && !this.selectorRoot_.contains(e.target)) {
    this.hide();
  }
};

Blockly.ColorSelector.onSelect = function(e) {
  const color = e.target.getAttribute('color');
  this.setColor(color);
  if (this.onChange) {
    this.onChange(color);
  }
  this.hide();
};

Blockly.ColorSelector.onCustom = function(e) {
  if (!this.customPicker) {
    return;
  }
  const picker = this.customPicker;
  const current = this.selectedColor_;
  const anchor = this.customOption_.getBoundingClientRect();
  const onChange = this.onChange;
  this.hide();
  picker(anchor, current, function(color) {
    if (onChange) {
      onChange(color);
    }
  });
};

Blockly.ColorSelector.position_ = function(target) {
  const { width, height } = this.selectorRoot_.getBoundingClientRect();
  const { width: bw, left, bottom, top } = target.getBoundingClientRect();
  const windowWidth = window.innerWidth;
  let pl = left + bw;
  let pt = top;

  if (top < height) {
    pt = bottom;
  }

  if (windowWidth - left - bw < width) {
    pl = left - width;
  }
  this.selectorRoot_.style.left = pl + 'px';
  this.selectorRoot_.style.top = pt + 'px';
};

Blockly.ColorSelector.setColor = function(color) {
  let known = false;
  this.selectorRoot_.querySelectorAll('.blocklyColorOption').forEach((ele) => {
    if (ele === this.customOption_) {
      return;
    }
    if (ele.getAttribute('color') === color) {
      known = true;
      this.selectedColor_ = color;
      ele.className = 'blocklyColorOption blocklyColorOptionSelected';
    } else if (ele.className.includes('blocklyColorOptionSelected')) {
      ele.className = 'blocklyColorOption';
    }
  });
  // A colour that is not a swatch is a custom one: the custom tile wears it.
  if (this.customOption_) {
    const custom = !!color && !known;
    if (custom) {
      this.selectedColor_ = color;
    }
    this.customOption_.className = 'blocklyColorOption blocklyColorOptionCustom' +
        (custom ? ' blocklyColorOptionSelected' : '');
    if (custom) {
      this.customOption_.style.setProperty('--color', 'rgb(' + color + ')');
    } else {
      this.customOption_.style.removeProperty('--color');
    }
  }
};

Blockly.ColorSelector.selectedColor_ = "";
