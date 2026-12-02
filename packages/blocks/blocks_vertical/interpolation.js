/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2026 Gandi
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
 * @fileoverview 补帧控制积木。
 *
 * 补帧（动画插值）补不补，引擎本来是自己猜的：位移够大当成瞬移、虚像变化够大当成瞬变。
 * 这几块是作者纠正它的办法。
 *
 * 命名规则：**带「我的」= 只管这个角色**，不带就是整个作品。所以只有 `enabled`
 * 那块没有「我的」—— 它读的确实是作品级的总闸。
 * @author gandi
 */
'use strict';

goog.provide('Blockly.Blocks.interpolation');

goog.require('Blockly.Blocks');
goog.require('Blockly.Colours');
goog.require('Blockly.constants');
goog.require('Blockly.ScratchBlocks.VerticalExtensions');


/**
 * 积木上那枚图标：一串越走越大、越走越实的圆 —— 补出来的中间帧。
 *
 * 和类别图标是同一个图形（gandi-gui 的 blocks/icons/interpolation.svg），那边由主题染色，
 * 这边画在彩色积木上，所以写死白色。
 * @type {string}
 * @const
 */
Blockly.Blocks.INTERPOLATION_ICON_URI = 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none">' +
    '<circle cx="5.2" cy="17.2" r="1.7" stroke="#fff" stroke-width="1.5" opacity=".4"/>' +
    '<circle cx="11.6" cy="13.4" r="2.9" stroke="#fff" stroke-width="1.5" opacity=".68"/>' +
    '<circle cx="17.6" cy="8.4" r="4.2" stroke="#fff" stroke-width="1.5"/></svg>');

/**
 * 把图标插到积木第一行的最前面。
 *
 * 扩展积木是在 JSON 里把图标当成 %1 传进去的（scratch-vm 的 _convertForScratchBlocks），
 * 那样做要把每条文案都改成以 %1 开头，翻译串全得跟着动。这里改在 jsonInit 之后插字段，
 * 文案一个字不用改。
 * @param {!Blockly.Block} block 积木
 */
Blockly.Blocks.interpolationIcon_ = function(block) {
  var input = block.inputList[0];
  if (input) {
    input.insertFieldAt(0, new Blockly.FieldImage(
        Blockly.Blocks.INTERPOLATION_ICON_URI, 24, 24, ''));
  }
};


Blockly.Blocks['interpolation_setmode'] = {
  /**
   * Block to set this sprite's interpolation mode.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_SETMODE,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "MODE",
          "options": [
            [Blockly.Msg.INTERPOLATION_MODE_AUTO, 'auto'],
            [Blockly.Msg.INTERPOLATION_MODE_ON, 'on'],
            [Blockly.Msg.INTERPOLATION_MODE_OFF, 'off']
          ]
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_snap'] = {
  /**
   * Block to pin this sprite's frame-start snapshot to where it is right now,
   * so this one frame is not interpolated.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_SNAP,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "WHAT",
          "options": [
            [Blockly.Msg.INTERPOLATION_SNAP_ALL, 'all'],
            [Blockly.Msg.INTERPOLATION_SNAP_POSITION, 'position'],
            [Blockly.Msg.INTERPOLATION_SNAP_DIRECTION, 'direction'],
            [Blockly.Msg.INTERPOLATION_SNAP_SIZE, 'size'],
            [Blockly.Msg.INTERPOLATION_SNAP_EFFECTS, 'effects']
          ]
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_gotoxy'] = {
  /**
   * Block to go to X, Y without interpolating that move.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_GOTOXY,
      "args0": [
        {
          "type": "input_value",
          "name": "X"
        },
        {
          "type": "input_value",
          "name": "Y"
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_pointindirection'] = {
  /**
   * Block to point in a direction without interpolating the turn.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_POINTINDIRECTION,
      "args0": [
        {
          "type": "input_value",
          "name": "DIRECTION"
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_setsize'] = {
  /**
   * Block to set size without interpolating the change.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_SETSIZE,
      "args0": [
        {
          "type": "input_value",
          "name": "SIZE"
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_seteffect'] = {
  /**
   * Block to set a graphic effect without interpolating the change.
   * 菜单项和原版「将 [ ] 特效设定为」一字不差 —— 同一件事不该有两套叫法。
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_SETEFFECT,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "EFFECT",
          "options": [
            [Blockly.Msg.LOOKS_EFFECT_COLOR, 'COLOR'],
            [Blockly.Msg.LOOKS_EFFECT_FISHEYE, 'FISHEYE'],
            [Blockly.Msg.LOOKS_EFFECT_WHIRL, 'WHIRL'],
            [Blockly.Msg.LOOKS_EFFECT_PIXELATE, 'PIXELATE'],
            [Blockly.Msg.LOOKS_EFFECT_MOSAIC, 'MOSAIC'],
            [Blockly.Msg.LOOKS_EFFECT_BRIGHTNESS, 'BRIGHTNESS'],
            [Blockly.Msg.LOOKS_EFFECT_GHOST, 'GHOST'],
            [Blockly.Msg.LOOKS_EFFECT_SATURATION, 'SATURATION'],
            [Blockly.Msg.LOOKS_EFFECT_LIGHTNESS, 'LIGHTNESS']
          ]
        },
        {
          "type": "input_value",
          "name": "VALUE"
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_settolerance'] = {
  /**
   * Block to override how far a move has to be before it counts as a teleport.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_SETTOLERANCE,
      "args0": [
        {
          "type": "input_value",
          "name": "TOLERANCE"
        }
      ],
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "shape_statement"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};

Blockly.Blocks['interpolation_enabled'] = {
  /**
   * Block to report whether the project has interpolation turned on.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.INTERPOLATION_ENABLED,
      "category": Blockly.Categories.interpolation,
      "extensions": ["colours_interpolation", "output_boolean"]
    });
    Blockly.Blocks.interpolationIcon_(this);
  }
};
