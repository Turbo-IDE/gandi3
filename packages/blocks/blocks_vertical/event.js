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

goog.provide('Blockly.Blocks.event');

goog.require('Blockly.Blocks');
goog.require('Blockly.Colours');
goog.require('Blockly.constants');
goog.require('Blockly.ScratchBlocks.VerticalExtensions');

Blockly.Blocks['event_whentouchingobject'] = {
  /**
   * Block for when a sprite is touching an object.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_WHENTOUCHINGOBJECT,
      "args0": [
        {
          "type": "input_value",
          "name": "TOUCHINGOBJECTMENU"
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_touchingobjectmenu'] = {
  /**
   * "Touching [Object]" Block Menu.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": "%1",
      "args0": [
        {
          "type": "field_dropdown",
          "name": "TOUCHINGOBJECTMENU",
          "options": [
            [Blockly.Msg.SENSING_TOUCHINGOBJECT_POINTER, '_mouse_'],
            [Blockly.Msg.SENSING_TOUCHINGOBJECT_EDGE, '_edge_']
          ]
        }
      ],
      "extensions": ["colours_event", "output_string"]
    });
  }
};

Blockly.Blocks['event_whenflagclicked'] = {
  /**
   * Block for when flag clicked.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "id": "event_whenflagclicked",
      "message0": Blockly.Msg.EVENT_WHENFLAGCLICKED,
      "args0": [
        {
          "type": "field_image",
          "src": Blockly.mainWorkspace.options.pathToMedia + "green-flag.svg",
          "width": 24,
          "height": 24,
          "alt": "flag"
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_whenthisspriteclicked'] = {
  /**
   * Block for when this sprite clicked.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_WHENTHISSPRITECLICKED,
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }

};

Blockly.Blocks['event_whenstageclicked'] = {
  /**
   * Block for when the stage is clicked.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_WHENSTAGECLICKED,
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_whenbroadcastreceived'] = {
  /**
   * Block for when broadcast received.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "id": "event_whenbroadcastreceived",
      "message0": Blockly.Msg.EVENT_WHENBROADCASTRECEIVED,
      "args0": [
        {
          "type": "field_variable",
          "name": "BROADCAST_OPTION",
          "variableTypes": [Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE],
          "variable": Blockly.Msg.DEFAULT_BROADCAST_MESSAGE_NAME
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_whenbackdropswitchesto'] = {
  /**
   * Block for when the current backdrop switched to a selected backdrop.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_WHENBACKDROPSWITCHESTO,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "BACKDROP",
          "options": [
            ['backdrop1', 'BACKDROP1']
          ]
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_whengreaterthan'] = {
  /**
   * Block for when loudness/timer/video motion is greater than the value.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_WHENGREATERTHAN,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "WHENGREATERTHANMENU",
          "options": [
            [Blockly.Msg.EVENT_WHENGREATERTHAN_LOUDNESS, 'LOUDNESS'],
            [Blockly.Msg.EVENT_WHENGREATERTHAN_TIMER, 'TIMER']
          ]
        },
        {
          "type": "input_value",
          "name": "VALUE"
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_broadcast_menu'] = {
  /**
   * Broadcast drop-down menu.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": "%1",
      "args0": [
        {
          "type": "field_variable",
          "name": "BROADCAST_OPTION",
          "variableTypes":[Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE],
          "variable": Blockly.Msg.DEFAULT_BROADCAST_MESSAGE_NAME
        }
      ],
      "colour": Blockly.Colours.event.secondary,
      "colourSecondary": Blockly.Colours.event.secondary,
      "colourTertiary": Blockly.Colours.event.tertiary,
      "extensions": ["output_string"]
    });
  }
};

Blockly.Blocks['event_broadcast'] = {
  /**
   * Block to send a broadcast.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "id": "event_broadcast",
      "message0": Blockly.Msg.EVENT_BROADCAST,
      "args0": [
        {
          "type": "input_value",
          "name": "BROADCAST_INPUT"
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_statement"]
    });
  }
};

Blockly.Blocks['event_broadcastandwait'] = {
  /**
   * Block to send a broadcast.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_BROADCASTANDWAIT,
      "args0": [
        {
          "type":"input_value",
          "name":"BROADCAST_INPUT"
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_statement"]
    });
  }
};

/**
 * 「按下 () 键」那个下拉里有哪些键。
 *
 * 两块积木共用一份（`event_whenkeypressed` 和 `sensing_keyoptions`）—— 它们问的是
 * 同一件事，列表分成两份就一定会走岔。
 *
 * 原版只有空格、四个方向、任意、a–z、0–9。这里在后面接上标点和那几个功能键：VM 的
 * 键盘设备一直认得它们（io/keyboard.js 的 KEY_NAME），只是编辑器里选不出来，于是
 * 「按下 shift 键」这种判断只能靠往那一格里硬拖一段文字。存下来的值就是键名本身，
 * 原版打开这个作品只是选不中那一项，积木本身照样在。
 *
 * @return {!Array.<!Array.<string>>} 下拉的选项，[显示的字, 存下来的值]。
 * @package
 */
Blockly.Blocks.keyOptions_ = function() {
  var options = [
    [Blockly.Msg.EVENT_WHENKEYPRESSED_SPACE, 'space'],
    [Blockly.Msg.EVENT_WHENKEYPRESSED_UP, 'up arrow'],
    [Blockly.Msg.EVENT_WHENKEYPRESSED_DOWN, 'down arrow'],
    [Blockly.Msg.EVENT_WHENKEYPRESSED_RIGHT, 'right arrow'],
    [Blockly.Msg.EVENT_WHENKEYPRESSED_LEFT, 'left arrow'],
    [Blockly.Msg.EVENT_WHENKEYPRESSED_ANY, 'any']
  ];
  var letters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (var i = 0; i < letters.length; i++) {
    options.push([letters[i], letters[i]]);
  }
  // 标点照原样显示 —— 这些键就长这样，没什么可翻译的。
  var marks = ['-', ',', '.', '`', '=', '[', ']', '\\', ';', "'", '/',
    '!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_', '+', '?', '{', '}',
    '<', '>', '|', ':', '"', '~'];
  for (var j = 0; j < marks.length; j++) {
    options.push([marks[j], marks[j]]);
  }
  var named = [
    ['EVENT_WHENKEYPRESSED_ENTER', 'enter'],
    ['EVENT_WHENKEYPRESSED_BACKSPACE', 'backspace'],
    ['EVENT_WHENKEYPRESSED_DELETE', 'delete'],
    ['EVENT_WHENKEYPRESSED_SHIFT', 'shift'],
    ['EVENT_WHENKEYPRESSED_CAPS_LOCK', 'caps lock'],
    ['EVENT_WHENKEYPRESSED_SCROLL_LOCK', 'scroll lock'],
    ['EVENT_WHENKEYPRESSED_CONTROL', 'control'],
    ['EVENT_WHENKEYPRESSED_ESCAPE', 'escape'],
    ['EVENT_WHENKEYPRESSED_INSERT', 'insert'],
    ['EVENT_WHENKEYPRESSED_HOME', 'home'],
    ['EVENT_WHENKEYPRESSED_END', 'end'],
    ['EVENT_WHENKEYPRESSED_PAGE_UP', 'page up'],
    ['EVENT_WHENKEYPRESSED_PAGE_DOWN', 'page down']
  ];
  for (var k = 0; k < named.length; k++) {
    // 没有译文就用键名本身，总比一个空条目强。
    options.push([Blockly.Msg[named[k][0]] || named[k][1], named[k][1]]);
  }
  // 修饰键和功能键同样是键帽名，不翻译。浏览器自己占用的快捷键由运行时放行。
  options.push(['Alt', 'alt'], ['Tab', 'tab']);
  for (var f = 1; f <= 12; f++) {
    options.push(['F' + f, 'f' + f]);
  }
  return options;
};

Blockly.Blocks['event_whenkeypressed'] = {
  /**
   * Block to send a broadcast.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "id": "event_whenkeypressed",
      "message0": Blockly.Msg.EVENT_WHENKEYPRESSED,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "KEY_OPTION",
          "options": Blockly.Blocks.keyOptions_()
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};

Blockly.Blocks['event_whentrue'] = {
  /**
   * Hat: runs when the condition turns true (反馈 #600). Edge-triggered like
   * event_whengreaterthan. Gandi addition.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.EVENT_WHENTRUE,
      "args0": [
        {
          "type": "input_value",
          "name": "CONDITION",
          "check": "Boolean"
        }
      ],
      "category": Blockly.Categories.event,
      "extensions": ["colours_event", "shape_hat"]
    });
  }
};
