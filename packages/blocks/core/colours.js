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

'use strict';

goog.provide('Blockly.Colours');

Blockly.Colours = {
  // SVG colours: these must be specificed in #RRGGBB style
  // To add an opacity, this must be specified as a separate property (for SVG fill-opacity)
  "motion": {
    "primary": "#4C97FF",
    "secondary": "#4280D7",
    "tertiary": "#3373CC"
  },
  "looks": {
    "primary": "#9966FF",
    "secondary": "#855CD6",
    "tertiary": "#774DCB"
  },
  "sounds": {
    "primary": "#CF63CF",
    "secondary": "#C94FC9",
    "tertiary": "#BD42BD"
  },
  "control": {
    "primary": "#FFAB19",
    "secondary": "#EC9C13",
    "tertiary": "#CF8B17"
  },
  "event": {
    "primary": "#FFBF00",
    "secondary": "#E6AC00",
    "tertiary": "#CC9900"
  },
  "interpolation": {
    "primary": "#12B0C9",
    "secondary": "#0F9DB4",
    "tertiary": "#0D8A9E",
    // 很轻的一道竖向渐变：顶上是青，底下压到偏蓝，像青花瓷
    "gradient": "#1C78B5"
  },
  "sensing": {
    "primary": "#5CB1D6",
    "secondary": "#47A8D1",
    "tertiary": "#2E8EB8"
  },
  "pen": {
    "primary": "#0fBD8C",
    "secondary": "#0DA57A",
    "tertiary": "#0B8E69"
  },
  "operators": {
    "primary": "#59C059",
    "secondary": "#46B946",
    "tertiary": "#389438"
  },
  "data": {
    "primary": "#FF8C1A",
    "secondary": "#FF8000",
    "tertiary": "#DB6E00"
  },
  // This is not a new category, but rather for differentiation
  // between lists and scalar variables.
  "data_lists": {
    "primary": "#FF661A",
    "secondary": "#FF5500",
    "tertiary": "#E64D00"
  },
  "more": {
    "primary": "#FF6680",
    "secondary": "#FF4D6A",
    "tertiary": "#FF3355"
  },
  "text": "#575E75",
  "workspace": "#F9F9F9",
  "toolboxHover": "#4C97FF",
  "toolboxSelected": "#e9eef2",
  "toolboxText": "#575E75",
  "toolbox": "#FFFFFF",
  "flyout": "#F9F9F9",
  "scrollbar": "#CECDCE",
  "scrollbarHover": '#CECDCE',
  "textField": "#FFFFFF",
  "insertionMarker": "#000000",
  "insertionMarkerOpacity": 0.2,
  "dragShadowOpacity": 0.3,
  "stackGlow": "#FFF200",
  "stackGlowSize": 4,
  "stackGlowOpacity": 1,
  "replacementGlow": "#FFFFFF",
  "replacementGlowSize": 2,
  "replacementGlowOpacity": 1,
  "colourPickerStroke": "#FFFFFF",
  // CSS colours: support RGBA
  "fieldShadow": "rgba(0,0,0,0.1)",
  "dropDownShadow": "rgba(0, 0, 0, .3)",
  "numPadBackground": "#547AB2",
  "numPadBorder": "#435F91",
  "numPadActiveBackground": "#435F91",
  "numPadText": "white", // Do not use hex here, it cannot be inlined with data-uri SVG
  "valueReportBackground": "#FFFFFF",
  "valueReportBorder": "#AAAAAA"
};

/**
 * Override the colours in Blockly.Colours with new values basded on the
 * given dictionary.
 * @param {!Object} colours Dictionary of colour properties and new values.
 * @package
 */
Blockly.Colours.overrideColours = function(colours) {
  // Colour overrides provided by the injection
  if (colours) {
    for (var colourProperty in colours) {
      if (colours.hasOwnProperty(colourProperty) &&
          Blockly.Colours.hasOwnProperty(colourProperty)) {
        // If a property is in both colours option and Blockly.Colours,
        // set the Blockly.Colours value to the override.
        // Override Blockly category color object properties with those
        // provided.
        var colourPropertyValue = colours[colourProperty];
        if ((typeof colourPropertyValue == 'object' && colourPropertyValue !== null || typeof colourPropertyValue == 'function')) {
          /*
           * 主题改了这一类的颜色，就把它原来声明的渐变清掉（除非主题自己也给了一个）。
           *
           * 渐变存的是一个绝对的十六进制。留着它的话，换完主题这一类会变成「新主色 →
           * 旧渐变色」—— 两个颜色不再是一套，看着就是脏的。主题没说要渐变，那就是纯色。
           */
          if (colourPropertyValue.primary &&
              !colourPropertyValue.hasOwnProperty('gradient')) {
            delete Blockly.Colours[colourProperty].gradient;
          }
          for (var colourSequence in colourPropertyValue) {
            /*
             * 只认目标上已经有的那几个键 —— 除了 gradient：原来是纯色的类别也该能被
             * 主题加上渐变，而它本来没有这个键。
             */
            if (colourPropertyValue.hasOwnProperty(colourSequence) &&
              (Blockly.Colours[colourProperty].hasOwnProperty(colourSequence) ||
               colourSequence === 'gradient')) {
              Blockly.Colours[colourProperty][colourSequence] =
                  colourPropertyValue[colourSequence];
            }
          }
        } else {
          Blockly.Colours[colourProperty] = colourPropertyValue;
        }
      }
    }
  }
};

/**
 * 一串 #RRGGBB 吗。自制积木的颜色写在 mutation 上，那是作品文件里的字符串，
 * 什么都可能出现；不是这个样子的一律当没写。
 * @param {*} value 要检查的值。
 * @return {boolean} 是六位十六进制的颜色就是 true。
 */
Blockly.Colours.isHex = function(value) {
  return typeof value == 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
};

/**
 * 从一个本色推出次色和深色。
 *
 * 一块积木要三档颜色：身体、输入槽的底、描边。Scratch 自己那套是手调的，大致是
 * 亮度各降 6 和 12 个百分点，这里照这个比例算，跟编辑器主题面板里推类别色的算法
 * （themes/model.ts 的 tripleFrom）一致，所以用户在对话框里看到的预览和积木画出来
 * 的一模一样。
 * @param {string} primary 本色，#RRGGBB。
 * @return {{primary: string, secondary: string, tertiary: string}} 三档颜色。
 */
Blockly.Colours.shadesOf = function(primary) {
  var hsl = Blockly.Colours.hexToHsl_(primary);
  return {
    primary: primary.toUpperCase(),
    secondary: Blockly.Colours.hslToHex_(hsl[0], hsl[1], hsl[2] - 0.06),
    tertiary: Blockly.Colours.hslToHex_(hsl[0], hsl[1], hsl[2] - 0.12)
  };
};

/**
 * #RRGGBB 转 HSL。自己写一份而不是用 goog.color：积木定义那个包不带闭包库。
 * @param {string} hex 六位十六进制颜色。
 * @return {!Array.<number>} [h 0..360, s 0..1, l 0..1]。
 * @private
 */
Blockly.Colours.hexToHsl_ = function(hex) {
  var r = parseInt(hex.substr(1, 2), 16) / 255;
  var g = parseInt(hex.substr(3, 2), 16) / 255;
  var b = parseInt(hex.substr(5, 2), 16) / 255;
  var max = Math.max(r, g, b);
  var min = Math.min(r, g, b);
  var l = (max + min) / 2;
  if (max == min) {
    return [0, 0, l];
  }
  var d = max - min;
  var s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  var h;
  if (max == r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max == g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return [h * 60, s, l];
};

/**
 * HSL 转 #RRGGBB。
 * @param {number} h 色相 0..360。
 * @param {number} s 饱和度 0..1。
 * @param {number} l 亮度 0..1，越界的会被夹住。
 * @return {string} 大写的六位十六进制颜色。
 * @private
 */
Blockly.Colours.hslToHex_ = function(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  s = Math.min(1, Math.max(0, s));
  l = Math.min(1, Math.max(0, l));
  var r, g, b;
  if (s == 0) {
    r = g = b = l;
  } else {
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    var at = function(t) {
      if (t < 0) {
        t += 1;
      }
      if (t > 1) {
        t -= 1;
      }
      if (t < 1 / 6) {
        return p + (q - p) * 6 * t;
      }
      if (t < 1 / 2) {
        return q;
      }
      if (t < 2 / 3) {
        return p + (q - p) * (2 / 3 - t) * 6;
      }
      return p;
    };
    r = at(h + 1 / 3);
    g = at(h);
    b = at(h - 1 / 3);
  }
  var two = function(v) {
    var n = Math.round(v * 255).toString(16).toUpperCase();
    return n.length < 2 ? '0' + n : n;
  };
  return '#' + two(r) + two(g) + two(b);
};

/**
 * The key in Blockly.Colours for a block's category (as Blockly.Categories
 * names it), or null for a category with no entry -- an extension's blocks
 * carry their own colours and are left alone.
 * @param {?string} category The value of block.getCategory().
 * @return {?string} A key of Blockly.Colours.
 */
Blockly.Colours.categoryKey = function(category) {
  if (!category) {
    return null;
  }
  var map = {
    'motion': 'motion',
    'looks': 'looks',
    'sounds': 'sounds',
    'sound': 'sounds',
    'pen': 'pen',
    'data': 'data',
    'data-lists': 'data_lists',
    'data_lists': 'data_lists',
    'events': 'event',
    'event': 'event',
    'control': 'control',
    'sensing': 'sensing',
    'interpolation': 'interpolation',
    'operators': 'operators',
    'more': 'more'
  };
  return map.hasOwnProperty(category) ? map[category] : null;
};
