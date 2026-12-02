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
 * @fileoverview 积木上那个彩色小圆点开的拾色面板。
 *
 * 原版只有三条 HSV 滑杆。三条滑杆够用，但有两件事是拿滑杆做不到的：
 *
 * - **照着舞台上的东西取色**。「碰到颜色 ◯ ?」几乎总是要跟舞台上已经存在的某个
 *   像素对上，靠眼睛推三条滑杆是猜。吸管按钮的挂钩（activateEyedropper_）本来
 *   就在这个文件里，只是宿主一直没接；这里把按钮的位置和样式重做了一遍。
 * - **把颜色抄进来 / 抄出去**。设计稿给的是 `#FF6680`，不是「色相 97 饱和度 60」。
 *
 * 所以面板变成：顶上一行（预览 + 十六进制输入 + 吸管），中间三条滑杆，底下两排
 * 色板（固定预设 + 最近用过的）。不管从哪条路进来，写回字段的都是同一个
 * `#RRGGBB` 字符串 —— 老工程存的就是这个，格式不能变。
 *
 * 样式全部走 CSS 变量（`--theme-*`，见 core/css.js），因为宿主是深色的：这里
 * 以前写死 `DropDownDiv.setColour('#ffffff', '#dddddd')`，于是深色编辑器上弹出
 * 来一块纯白的板子。
 *
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.FieldColourSlider');

goog.require('Blockly.Field');
goog.require('Blockly.DropDownDiv');
goog.require('goog.dom');
goog.require('goog.events');
goog.require('goog.style');
goog.require('goog.color');
goog.require('goog.ui.Slider');

/**
 * Class for a slider-based colour input field.
 * @param {string} colour The initial colour in '#rrggbb' format.
 * @param {Function=} opt_validator A function that is executed when a new
 *     colour is selected.  Its sole argument is the new colour value.  Its
 *     return value becomes the selected colour, unless it is undefined, in
 *     which case the new colour stands, or it is null, in which case the change
 *     is aborted.
 * @extends {Blockly.Field}
 * @constructor
 */
Blockly.FieldColourSlider = function(colour, opt_validator) {
  Blockly.FieldColourSlider.superClass_.constructor.call(this, colour, opt_validator);
  this.addArgType('colour');

  // Flag to track whether or not the slider callbacks should execute
  this.sliderCallbacksEnabled_ = false;
};
goog.inherits(Blockly.FieldColourSlider, Blockly.Field);

/**
 * Construct a FieldColourSlider from a JSON arg object.
 * @param {!Object} options A JSON object with options (colour).
 * @returns {!Blockly.FieldColourSlider} The new field instance.
 * @package
 * @nocollapse
 */
Blockly.FieldColourSlider.fromJson = function(options) {
  return new Blockly.FieldColourSlider(options['colour']);
};

/**
 * Function to be called if eyedropper can be activated.
 * If defined, an eyedropper button will be added to the color picker.
 * The button calls this function with a callback to update the field value.
 * BEWARE: This is not a stable API, so it is being marked as private. It may change.
 * @private
 */
Blockly.FieldColourSlider.activateEyedropper_ = null;

/**
 * 固定色板，两行各九格。
 *
 * 第一版抄的是 Scratch 积木分类的主色，结果一眼就能挑出毛病：橙红和红、琥珀和
 * 黄挨得太近，还多出一个棕 —— 十八格里有好几格在抢同一块颜色，等于白占位置。
 *
 * 现在是**按色相等距铺开**：十二个色相每 30° 一格，饱和度和明度拉齐，谁也不跟谁
 * 撞；再加一个棕（去饱和的暗橙，肤色木头这类东西只能从这儿取），最后五格灰阶。
 * 灰阶单独列出来是因为纯黑纯白用滑杆特别难推准 —— 得把亮度推到底或者把饱和度
 * 推到底才行。
 * @type {!Array.<string>}
 */
Blockly.FieldColourSlider.PRESETS = [
  '#FF4D4D', '#FF8C33', '#FFD500', '#A5E82D', '#3FC63F',
  '#16C79A', '#2BC9D6', '#3FA9FF', '#3B5BFF',
  '#9B5BFF', '#E05BE0', '#FF5C99', '#8C6239',
  '#FFFFFF', '#B9BFC9', '#7A8396', '#4A5163', '#000000'
];

/**
 * 这个颜色是不是固定色板上已经有的。
 *
 * 「最近用过」拿它过滤：色板上点过的颜色不该再在下面一行冒出来一遍。用户第一眼
 * 看到的就是这个 —— 一片格子里莫名其妙有两个橙、两个红，而他并不知道下面那行是
 * 另一组东西。
 * @param {string} colour 规范化过的 '#RRGGBB'。
 * @return {boolean} 真表示固定色板上已经有了。
 * @private
 */
Blockly.FieldColourSlider.isPreset_ = function(colour) {
  return Blockly.FieldColourSlider.PRESETS.indexOf(colour) >= 0;
};

/**
 * 「最近用过」最多记几个。正好一行 —— 多了要换行，面板会忽高忽低。
 * @type {number}
 */
Blockly.FieldColourSlider.RECENT_LIMIT = 9;

/**
 * 最近用过的颜色，新的在前。
 *
 * 存在类上而不是实例上：换一块积木点开，用户期待看到的还是刚才调出来的那几个色。
 * @type {!Array.<string>}
 * @private
 */
Blockly.FieldColourSlider.recent_ = [];

/**
 * 最近用过的颜色是否已经从 localStorage 读过一次。
 * @type {boolean}
 * @private
 */
Blockly.FieldColourSlider.recentLoaded_ = false;

/**
 * localStorage 的键。跨会话记住不是必需的，所以读写都包在 try 里 —— 隐私模式、
 * 存储被策略禁掉、配额满，任何一条都不该让拾色面板打不开。
 * @type {string}
 * @const
 * @private
 */
Blockly.FieldColourSlider.RECENT_KEY_ = 'gandi.blocks.recentColours';

/**
 * 把最近用过的颜色读回来。
 * @private
 */
Blockly.FieldColourSlider.loadRecent_ = function() {
  if (Blockly.FieldColourSlider.recentLoaded_) {
    return;
  }
  Blockly.FieldColourSlider.recentLoaded_ = true;
  try {
    var raw = window.localStorage.getItem(Blockly.FieldColourSlider.RECENT_KEY_);
    var list = raw ? JSON.parse(raw) : null;
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) {
        // 存进去的东西不保证还是我们写的那个样子（用户改过、旧版本写的），过一遍解析。
        // 旧版本存进去的列表里可能还有固定色板上的颜色，这里一并滤掉。
        var hex = Blockly.FieldColourSlider.parseHex_(list[i]);
        if (hex && !Blockly.FieldColourSlider.isPreset_(hex)) {
          Blockly.FieldColourSlider.recent_.push(hex);
        }
      }
    }
  } catch (e) {
    // 读不到就算了，这一栏空着而已。
  }
};

/**
 * 记一笔最近用过的颜色。
 * @param {string} colour 颜色，'#RRGGBB'。
 * @private
 */
Blockly.FieldColourSlider.rememberRecent_ = function(colour) {
  var hex = Blockly.FieldColourSlider.parseHex_(colour);
  if (!hex || Blockly.FieldColourSlider.isPreset_(hex)) {
    /*
     * 固定色板上已经有的颜色不往这儿记。记了就是同一个色在面板里出现两次，而两
     * 排格子之间没有任何东西告诉读者它们是两回事 —— 看上去就只是「这片色板里怎么
     * 有两个橙」。
     */
    return;
  }
  Blockly.FieldColourSlider.loadRecent_();
  var list = Blockly.FieldColourSlider.recent_;
  for (var i = list.length - 1; i >= 0; i--) {
    if (list[i] == hex) {
      list.splice(i, 1);
    }
  }
  list.unshift(hex);
  list.length = Math.min(list.length, Blockly.FieldColourSlider.RECENT_LIMIT);
  try {
    window.localStorage.setItem(
        Blockly.FieldColourSlider.RECENT_KEY_, JSON.stringify(list));
  } catch (e) {
    // 存不下也不影响这一次会话。
  }
};

/**
 * 把用户打进来的东西解析成规范的 '#RRGGBB'。
 *
 * 认四种写法：#FF6680、FF6680、#F68、F68。三位缩写按 CSS 的规矩每位翻倍，不是
 * 补零 —— #F68 是 #FF6688 而不是 #F06080。
 * @param {string} text 用户输入，或者外面传进来的值。
 * @return {?string} 规范化后的大写 '#RRGGBB'；认不出来是 null。
 * @private
 */
Blockly.FieldColourSlider.parseHex_ = function(text) {
  if (typeof text != 'string') {
    return null;
  }
  // 顺手吃掉粘贴常见的脏字符：首尾空白、末尾分号、包在引号里的值。
  var s = text.replace(/^\s+|\s+$/g, '').replace(/^["']|["';]+$/g, '');
  s = s.replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(s)) {
    return null;
  }
  return '#' + s.toUpperCase();
};

/**
 * Install this field on a block.
 * @param {!Blockly.Block} block The block containing this field.
 */
Blockly.FieldColourSlider.prototype.init = function(block) {
  if (this.fieldGroup_) {
    // Colour slider has already been initialized once.
    return;
  }
  Blockly.FieldColourSlider.superClass_.init.call(this, block);
  this.setValue(this.getValue());
};

/**
 * Return the current colour.
 * @return {string} Current colour in '#rrggbb' format.
 */
Blockly.FieldColourSlider.prototype.getValue = function() {
  return this.colour_;
};

/**
 * Set the colour.
 * @param {string} colour The new colour in '#rrggbb' format.
 */
Blockly.FieldColourSlider.prototype.setValue = function(colour) {
  if (this.sourceBlock_ && Blockly.Events.isEnabled() &&
      this.colour_ != colour) {
    Blockly.Events.fire(new Blockly.Events.BlockChange(
        this.sourceBlock_, 'field', this.name, this.colour_, colour));
  }
  this.colour_ = colour;
  if (this.sourceBlock_) {
    // Set the primary, secondary and tertiary colour to this value.
    // The renderer expects to be able to use the secondary colour as the fill for a shadow.
    this.sourceBlock_.setColour(colour, colour, this.sourceBlock_.getColourTertiary());
  }
  this.updateSliderHandles_();
  this.updateDom_();
};

/**
 * 换一个颜色，并且把面板里那三个 HSV 分量一起改掉。
 *
 * 滑杆是唯一一条「HSV 才是真相」的路：拖色相的时候饱和度和亮度必须原样留着，
 * 哪怕颜色已经黑到看不出色相。所以面板打开期间 hue_/saturation_/brightness_ 是
 * 独立存的一份状态。滑杆之外的每条路（十六进制、色板、吸管）改的是 RGB，改完
 * 必须把这份状态同步过去，否则下一次拖滑杆会把颜色弹回原样。
 * @param {string} colour 颜色，'#RRGGBB'。
 * @private
 */
Blockly.FieldColourSlider.prototype.setColourFromHex_ = function(colour) {
  var hsv = goog.color.hexToHsv(colour);
  this.hue_ = hsv[0];
  this.saturation_ = hsv[1];
  this.brightness_ = hsv[2];
  this.applyColour_(colour);
};

/**
 * 走一遍校验函数再写回字段。所有改色的路都汇到这里。
 * @param {string} colour 颜色，'#RRGGBB'。
 * @private
 */
Blockly.FieldColourSlider.prototype.applyColour_ = function(colour) {
  var value = colour;
  if (this.sourceBlock_) {
    // Call any validation function, and allow it to override.
    value = this.callValidator(value);
  }
  if (value !== null) {
    this.setValue(value);
  }
};

/**
 * Create the hue, saturation or value CSS gradient for the slide backgrounds.
 * @param {string} channel Either "hue", "saturation" or "value".
 * @return {Array} Array colour hex colour stops for the given channel
 * @private
 */
Blockly.FieldColourSlider.prototype.createColourStops_ = function(channel) {
  var stops = [];
  for (var n = 0; n <= 360; n += 20) {
    switch (channel) {
      case 'hue':
        stops.push(goog.color.hsvToHex(n, this.saturation_, this.brightness_));
        break;
      case 'saturation':
        stops.push(goog.color.hsvToHex(this.hue_, n / 360, this.brightness_));
        break;
      case 'brightness':
        stops.push(goog.color.hsvToHex(this.hue_, this.saturation_, 255 * n / 360));
        break;
      default:
        throw new Error("Unknown channel for colour sliders: " + channel);
    }
  }
  return stops;
};

/**
 * Set the gradient CSS properties for the given node and channel
 * @param {Node} node The DOM node the gradient will be set on.
 * @param {string} channel Either "hue", "saturation" or "value".
 * @private
 */
Blockly.FieldColourSlider.prototype.setGradient_ = function(node, channel) {
  var gradient = this.createColourStops_(channel).join(',');
  /*
   * 只留标准写法。带前缀那四条用的是 `left` 这种老语法，现在的 Chromium 认不得，
   * 整条声明会被丢掉 —— 而它们排在标准写法后面，等于把对的那条覆盖没了。
   */
  goog.style.setStyle(node, 'background',
      'linear-gradient(to right, ' + gradient + ')');
};

/**
 * Update the readouts and slider backgrounds after value has changed.
 * @private
 */
Blockly.FieldColourSlider.prototype.updateDom_ = function() {
  if (!this.hueSlider_) {
    return;
  }
  // Update the slider backgrounds
  this.setGradient_(this.hueSlider_.getElement(), 'hue');
  this.setGradient_(this.saturationSlider_.getElement(), 'saturation');
  this.setGradient_(this.brightnessSlider_.getElement(), 'brightness');

  // Update the readouts
  this.hueReadout_.textContent = Math.floor(100 * this.hue_ / 360).toFixed(0);
  this.saturationReadout_.textContent = Math.floor(100 * this.saturation_).toFixed(0);
  this.brightnessReadout_.textContent = Math.floor(100 * this.brightness_ / 255).toFixed(0);

  var colour = String(this.getValue()).toUpperCase();
  if (this.preview_) {
    this.preview_.style.background = colour;
  }
  if (this.hexInput_) {
    this.hexInput_.classList.remove('scratchColourPickerHexBad');
    /*
     * 正在打字的时候不许动输入框：用户敲到 `#FF6` 那一瞬是合法的三位缩写，回写
     * 成 `#FFFF66` 会把光标顶到末尾，再敲一位就成了别的颜色。
     */
    if (document.activeElement !== this.hexInput_) {
      this.hexInput_.value = colour;
    }
  }
  this.updateSwatchSelection_();
};

/**
 * 给跟当前颜色一致的那一格色板加上选中态。
 * @private
 */
Blockly.FieldColourSlider.prototype.updateSwatchSelection_ = function() {
  if (!this.swatches_) {
    return;
  }
  var current = String(this.getValue()).toUpperCase();
  for (var i = 0; i < this.swatches_.length; i++) {
    var swatch = this.swatches_[i];
    swatch.classList.toggle(
        'scratchColourPickerSwatchOn', swatch.getAttribute('data-colour') == current);
  }
};

/**
 * Update the slider handle positions from the current field value.
 * @private
 */
Blockly.FieldColourSlider.prototype.updateSliderHandles_ = function() {
  if (this.hueSlider_) {
    // Don't let the following calls to setValue for each of the sliders
    // trigger the slider callbacks (which then call setValue on this field again
    // unnecessarily)
    this.sliderCallbacksEnabled_ = false;
    this.hueSlider_.setValue(this.hue_);
    this.saturationSlider_.setValue(this.saturation_);
    this.brightnessSlider_.setValue(this.brightness_);
    this.sliderCallbacksEnabled_ = true;
  }
};

/**
 * Get the text from this field.  Used when the block is collapsed.
 * @return {string} Current text.
 */
Blockly.FieldColourSlider.prototype.getText = function() {
  var colour = this.colour_;
  // Try to use #rgb format if possible, rather than #rrggbb.
  var m = colour.match(/^#(.)\1(.)\2(.)\3$/);
  if (m) {
    colour = '#' + m[1] + m[2] + m[3];
  }
  return colour;
};

/**
 * 做一条滑杆：标签 + 读数 + 滑杆本体。
 * @param {!Element} parent 面板。
 * @param {string} labelText 标签文字。
 * @param {!goog.ui.Slider} slider 已经配好上下限的滑杆。
 * @return {!Element} 读数节点，值变了要往里写数字。
 * @private
 */
Blockly.FieldColourSlider.prototype.createSliderRow_ = function(parent, labelText, slider) {
  var labelContainer = document.createElement('div');
  labelContainer.setAttribute('class', 'scratchColourPickerLabel');
  var label = document.createElement('span');
  label.setAttribute('class', 'scratchColourPickerLabelText');
  label.textContent = labelText;
  var readout = document.createElement('span');
  readout.setAttribute('class', 'scratchColourPickerReadout');
  labelContainer.appendChild(label);
  labelContainer.appendChild(readout);
  parent.appendChild(labelContainer);
  slider.setMoveToPointEnabled(true);
  slider.render(parent);
  return readout;
};

/**
 * Factory for creating the different slider callbacks
 * @param {string} channel One of "hue", "saturation" or "brightness"
 * @return {function} the callback for slider update
 * @private
 */
Blockly.FieldColourSlider.prototype.sliderCallbackFactory_ = function(channel) {
  var thisField = this;
  return function(event) {
    if (!thisField.sliderCallbacksEnabled_) return;
    var channelValue = event.target.getValue();
    switch (channel) {
      case 'hue':
        thisField.hue_ = channelValue;
        break;
      case 'saturation':
        thisField.saturation_ = channelValue;
        break;
      case 'brightness':
        thisField.brightness_ = channelValue;
        break;
    }
    thisField.applyColour_(
        goog.color.hsvToHex(thisField.hue_, thisField.saturation_, thisField.brightness_));
  };
};

/**
 * Activate the eyedropper, passing in a callback for setting the field value.
 * @private
 */
Blockly.FieldColourSlider.prototype.activateEyedropperInternal_ = function() {
  var thisField = this;
  Blockly.FieldColourSlider.activateEyedropper_(function(value) {
    var hex = Blockly.FieldColourSlider.parseHex_(value);
    if (!hex) {
      // 取消（按了 Esc、点到舞台外面）就什么都不做，颜色留在用户本来调好的那个。
      return;
    }
    thisField.setColourFromHex_(hex);
  });
};

/**
 * 做顶上那一行：预览色块、十六进制输入框、吸管按钮。
 * @param {!Element} parent 面板。
 * @private
 */
Blockly.FieldColourSlider.prototype.createHeaderDom_ = function(parent) {
  var thisField = this;
  var row = document.createElement('div');
  row.setAttribute('class', 'scratchColourPickerHeader');

  this.preview_ = document.createElement('div');
  this.preview_.setAttribute('class', 'scratchColourPickerPreview');
  row.appendChild(this.preview_);

  var input = document.createElement('input');
  input.setAttribute('class', 'scratchColourPickerHex');
  input.setAttribute('type', 'text');
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('maxlength', '7');
  input.setAttribute('placeholder', '#RRGGBB');
  this.hexInput_ = input;
  row.appendChild(input);

  /*
   * 边打边生效，但**不**边打边回写（回写那段在 updateDom_ 里躲开了焦点）。打到
   * 一半不合法（`#F`、空串、粘进来一句话）就只把框标红，字段一个字节都不动 ——
   * 积木上的颜色不能因为用户还没打完就变黑，更不能写进一个存不回工程的值。
   */
  this.hexInputKey_ = Blockly.bindEventWithChecks_(input, 'input', this, function() {
    var hex = Blockly.FieldColourSlider.parseHex_(input.value);
    if (hex) {
      thisField.setColourFromHex_(hex);
    } else {
      input.classList.add('scratchColourPickerHexBad');
    }
  });
  // 失焦时把框里的字恢复成规范写法，顺便把没打完的半截丢掉。
  this.hexBlurKey_ = Blockly.bindEventWithChecks_(input, 'blur', this, function() {
    input.classList.remove('scratchColourPickerHexBad');
    input.value = String(thisField.getValue()).toUpperCase();
  });
  this.hexKeyKey_ = Blockly.bindEventWithChecks_(input, 'keydown', this, function(e) {
    if (e.keyCode == goog.events.KeyCodes.ENTER) {
      input.blur();
    } else if (e.keyCode == goog.events.KeyCodes.ESC) {
      input.value = String(thisField.getValue()).toUpperCase();
      input.blur();
      Blockly.DropDownDiv.hide();
    }
    // 别让按键冒到工作区去：Delete 在那边是「删掉选中的积木」。
    e.stopPropagation();
  });

  if (Blockly.FieldColourSlider.activateEyedropper_) {
    var button = document.createElement('button');
    button.setAttribute('class', 'scratchEyedropper');
    button.setAttribute('title',
        Blockly.Msg.COLOUR_EYEDROPPER_TOOLTIP || 'Pick a color from the stage');
    /*
     * 图标内联，不用 media/eyedropper.svg。那张图把线色写死成 #575E75（浅色底上
     * 的深灰），放在深色面板上几乎看不见，而 <img> 里的颜色 CSS 改不了。内联之
     * 后描边是 currentColor，深浅两套主题都跟着走。形状跟宿主通用拾色器里那颗
     * 吸管是同一个（gandi-gui 的 ui/ColourPicker.tsx），两处得长得一样。
     */
    button.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">' +
        '<path d="M10.6 2.2a2 2 0 0 1 2.9 2.9l-1.2 1.2 1 1-1.4 1.4-1-1L5.4 13.2H2.8v-2.6' +
        'l5.5-5.5-1-1L8.7 2.7l1 1 .9-.9Z" fill="none" stroke="currentColor" ' +
        'stroke-width="1.3" stroke-linejoin="round"></path></svg>';
    row.appendChild(button);
    Blockly.FieldColourSlider.eyedropperEventData_ =
        Blockly.bindEventWithChecks_(button, 'click', this,
            this.activateEyedropperInternal_);
  }

  parent.appendChild(row);
};

/**
 * 做一排色板。
 * @param {!Element} parent 面板。
 * @param {!Array.<string>} colours 这一排的颜色。
 * @param {string} extraClass 额外的类名，用来区分固定预设和「最近用过」。
 * @private
 */
Blockly.FieldColourSlider.prototype.createSwatchRow_ = function(parent, colours, extraClass) {
  var thisField = this;
  var row = document.createElement('div');
  row.setAttribute('class', 'scratchColourPickerSwatches ' + extraClass);
  for (var i = 0; i < colours.length; i++) {
    var hex = Blockly.FieldColourSlider.parseHex_(colours[i]);
    if (!hex) {
      continue;
    }
    var swatch = document.createElement('button');
    swatch.setAttribute('class', 'scratchColourPickerSwatch');
    swatch.setAttribute('title', hex);
    swatch.setAttribute('data-colour', hex);
    swatch.style.background = hex;
    row.appendChild(swatch);
    this.swatches_.push(swatch);
    /*
     * 用 mousedown 而不是 click：色板按下去要立刻见效，而且这样十六进制输入框的
     * blur 会先跑完，不会出现「点了色板、blur 又把旧值写回输入框」的次序问题。
     */
    this.swatchKeys_.push(Blockly.bindEventWithChecks_(
        swatch, 'mousedown', this, (function(colour) {
          return function(e) {
            thisField.setColourFromHex_(colour);
            // 别让焦点落到按钮上，也别让这一下被当成工作区上的拖拽起手。
            e.preventDefault();
            e.stopPropagation();
          };
        })(hex)));
  }
  parent.appendChild(row);
};

/**
 * Create hue, saturation and brightness sliders under the colour field.
 * @private
 */
Blockly.FieldColourSlider.prototype.showEditor_ = function() {
  if (Blockly.locked) return;
  Blockly.DropDownDiv.hideWithoutAnimation();
  Blockly.DropDownDiv.clearContent();
  var div = Blockly.DropDownDiv.getContentDiv();

  var panel = document.createElement('div');
  panel.setAttribute('class', 'scratchColourPicker');
  div.appendChild(panel);

  this.swatches_ = [];
  this.swatchKeys_ = [];

  // Init color component values that are used while the editor is open
  // in order to keep the slider values stable.
  var hsv = goog.color.hexToHsv(this.getValue());
  this.hue_ = hsv[0];
  this.saturation_ = hsv[1];
  this.brightness_ = hsv[2];

  this.createHeaderDom_(panel);

  this.hueSlider_ = new goog.ui.Slider();
  this.hueSlider_.setUnitIncrement(5);
  this.hueSlider_.setMinimum(0);
  this.hueSlider_.setMaximum(360);
  this.hueReadout_ = this.createSliderRow_(
      panel, Blockly.Msg.COLOUR_HUE_LABEL, this.hueSlider_);

  this.saturationSlider_ = new goog.ui.Slider();
  this.saturationSlider_.setUnitIncrement(0.01);
  this.saturationSlider_.setStep(0.001);
  this.saturationSlider_.setMinimum(0);
  this.saturationSlider_.setMaximum(1.0);
  this.saturationReadout_ = this.createSliderRow_(
      panel, Blockly.Msg.COLOUR_SATURATION_LABEL, this.saturationSlider_);

  this.brightnessSlider_ = new goog.ui.Slider();
  this.brightnessSlider_.setUnitIncrement(2);
  this.brightnessSlider_.setMinimum(0);
  this.brightnessSlider_.setMaximum(255);
  this.brightnessReadout_ = this.createSliderRow_(
      panel, Blockly.Msg.COLOUR_BRIGHTNESS_LABEL, this.brightnessSlider_);

  this.createSwatchRow_(
      panel, Blockly.FieldColourSlider.PRESETS, 'scratchColourPickerPresets');
  Blockly.FieldColourSlider.loadRecent_();
  if (Blockly.FieldColourSlider.recent_.length) {
    /*
     * 「最近用过」得有个标题才读得出是另一组。三排格子挨在一起，第三排在读者眼
     * 里就是同一张色板的第三行 —— 分隔线也不够，线上下都是格子，看不出上面那两
     * 排是固定的、下面这排是你自己调出来的。所以破例给一个两三个字的标签。
     * 空的时候标签和分隔线一起不画，别留一条空槽。
     */
    var heading = document.createElement('div');
    heading.setAttribute('class', 'scratchColourPickerSectionLabel');
    heading.textContent = Blockly.Msg.COLOUR_RECENT_LABEL || 'Recent';
    panel.appendChild(heading);
    this.createSwatchRow_(
        panel, Blockly.FieldColourSlider.recent_, 'scratchColourPickerRecent');
  }

  /*
   * 面板的底色和描边走主题变量，别写死：宿主是深色的，而且用户可以自定义主题。
   * setColour 写的是行内样式，行内样式一样认 var()。
   */
  Blockly.DropDownDiv.setColour(
      'var(--theme-color-300, #2e3644)', 'var(--theme-color-100, #566276)');
  var parentBlock = this.sourceBlock_ && this.sourceBlock_.parentBlock_;
  Blockly.DropDownDiv.setCategory(
      parentBlock ? parentBlock.getCategory() : this.sourceBlock_.getCategory());

  var thisField = this;
  Blockly.DropDownDiv.showPositionedByBlock(this, this.sourceBlock_, function() {
    /*
     * 收起来的时候才记一笔「最近用过」。拖滑杆路过的每一个颜色都记的话，这一排
     * 会全是同一个色相上的渐变，等于没有。
     */
    Blockly.FieldColourSlider.rememberRecent_(thisField.getValue());
  });

  // Set value updates the slider positions
  // Do this before attaching callbacks to avoid extra events from initial set
  this.setValue(this.getValue());

  // Enable callbacks for the sliders
  this.sliderCallbacksEnabled_ = true;

  Blockly.FieldColourSlider.hueChangeEventKey_ = goog.events.listen(this.hueSlider_,
      goog.ui.Component.EventType.CHANGE,
      this.sliderCallbackFactory_('hue'));
  Blockly.FieldColourSlider.saturationChangeEventKey_ = goog.events.listen(this.saturationSlider_,
      goog.ui.Component.EventType.CHANGE,
      this.sliderCallbackFactory_('saturation'));
  Blockly.FieldColourSlider.brightnessChangeEventKey_ = goog.events.listen(this.brightnessSlider_,
      goog.ui.Component.EventType.CHANGE,
      this.sliderCallbackFactory_('brightness'));
};

/**
 * 面板收起、或者字段被删掉时，把这一轮挂上去的监听器全部解开。
 */
Blockly.FieldColourSlider.prototype.dispose = function() {
  if (Blockly.FieldColourSlider.hueChangeEventKey_) {
    goog.events.unlistenByKey(Blockly.FieldColourSlider.hueChangeEventKey_);
  }
  if (Blockly.FieldColourSlider.saturationChangeEventKey_) {
    goog.events.unlistenByKey(Blockly.FieldColourSlider.saturationChangeEventKey_);
  }
  if (Blockly.FieldColourSlider.brightnessChangeEventKey_) {
    goog.events.unlistenByKey(Blockly.FieldColourSlider.brightnessChangeEventKey_);
  }
  if (Blockly.FieldColourSlider.eyedropperEventData_) {
    Blockly.unbindEvent_(Blockly.FieldColourSlider.eyedropperEventData_);
    Blockly.FieldColourSlider.eyedropperEventData_ = null;
  }
  if (this.hexInputKey_) {
    Blockly.unbindEvent_(this.hexInputKey_);
    Blockly.unbindEvent_(this.hexBlurKey_);
    Blockly.unbindEvent_(this.hexKeyKey_);
    this.hexInputKey_ = null;
  }
  if (this.swatchKeys_) {
    for (var i = 0; i < this.swatchKeys_.length; i++) {
      Blockly.unbindEvent_(this.swatchKeys_[i]);
    }
    this.swatchKeys_ = null;
    this.swatches_ = null;
  }
  this.hexInput_ = null;
  this.preview_ = null;
  Blockly.Events.setGroup(false);
  Blockly.FieldColourSlider.superClass_.dispose.call(this);
};

Blockly.Field.register('field_colour_slider', Blockly.FieldColourSlider);
