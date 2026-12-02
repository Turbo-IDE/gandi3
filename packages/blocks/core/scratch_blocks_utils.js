/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2018 Google Inc.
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
 * @fileoverview Utility methods for Scratch Blocks but not Blockly.
 * @author fenichel@google.com (Rachel Fenichel)
 */
'use strict';

/**
 * @name Blockly.scratchBlocksUtils
 * @namespace
 **/
goog.provide('Blockly.scratchBlocksUtils');


/**
 * Measure some text using a canvas in-memory.
 * Does not exist in Blockly, but needed in scratch-blocks
 * @param {string} fontSize E.g., '10pt'
 * @param {string} fontFamily E.g., 'Arial'
 * @param {string} fontWeight E.g., '600'
 * @param {string} text The actual text to measure
 * @return {number} Width of the text in px.
 * @package
 */
Blockly.scratchBlocksUtils.measureText = function(fontSize, fontFamily,
    fontWeight, text) {
  var canvas = document.createElement('canvas');
  var context = canvas.getContext('2d');
  context.font = fontWeight + ' ' + fontSize + ' ' + fontFamily;
  return context.measureText(text).width;
};

/**
 * Encode a string's HTML entities.
 * E.g., <a> -> &lt;a&gt;
 * Does not exist in Blockly, but needed in scratch-blocks
 * @param {string} rawStr Unencoded raw string to encode.
 * @return {string} String with HTML entities encoded.
 * @package
 */
Blockly.scratchBlocksUtils.encodeEntities = function(rawStr) {
  // CC-BY-SA https://stackoverflow.com/questions/18749591/encode-html-entities-in-javascript
  return rawStr.replace(/[\u00A0-\u9999<>&]/gim, function(i) {
    return '&#' + i.charCodeAt(0) + ';';
  });
};

/**
 * Re-assign obscured shadow blocks new IDs to prevent collisions
 * Scratch specific to help the VM handle deleting obscured shadows.
 * @param {Blockly.Block} block the root block to be processed.
 * @package
 */
Blockly.scratchBlocksUtils.changeObscuredShadowIds = function(block) {
  var blocks = block.getDescendants(false);
  for (var i = blocks.length - 1; i >= 0; i--) {
    var descendant = blocks[i];
    for (var j = 0; j < descendant.inputList.length; j++) {
      var connection = descendant.inputList[j].connection;
      if (connection) {
        var shadowDom = connection.getShadowDom();
        if (shadowDom) {
          shadowDom.setAttribute('id', Blockly.utils.genUid());
          connection.setShadowDom(shadowDom);
        }
      }
    }
  }
};

/**
 * Whether a block is both a shadow block and an argument reporter.  These
 * blocks have special behaviour in scratch-blocks: they're duplicated when
 * dragged, and they are rendered slightly differently from normal shadow
 * blocks.
 * @param {!Blockly.BlockSvg} block The block that should be used to make this
 *     decision.
 * @return {boolean} True if the block should be duplicated on drag.
 * @package
 */
/**
 * 这块积木是不是长在一块自制积木的**原型**上（定义帽子里那块显示积木长相的东西）。
 *
 * 原型只是一张「这块积木长什么样」的图：上面那些参数椭圆和 C 口里的「执行 (…)」是
 * 摆着给人拖的样板，不是代码。两件事要靠它区分 —— 谁拖出去会复制一份，以及哪些地方
 * 根本不该接东西。
 * @param {Blockly.Block} block 要问的积木。
 * @return {boolean} 在原型上就是 true。
 */
Blockly.scratchBlocksUtils.isOnProcedurePrototype = function(block) {
  for (var b = block; b && b.getParent; b = b.getParent()) {
    if (b.type == Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE) {
      return true;
    }
  }
  return false;
};

Blockly.scratchBlocksUtils.isShadowArgumentReporter = function(block) {
  return (block.isShadow() && (block.type == 'argument_reporter_boolean' ||
      block.type == 'argument_reporter_string_number' || block.type == 'ccw_hat_parameter' ||
      block.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE ||
      block.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE));
};

/**
 * 拖它一下就复制一块的影子。
 *
 * 参数椭圆是这样（上面那个函数），原型块 C 口里那块 `执行 (身体)` 也是：它们都躺在
 * 定义帽子上当样板，用户从那儿把它们拖进定义里。
 *
 * 和 isShadowArgumentReporter 分开是因为那个函数还管**渲染**（把影子画成普通积木的
 * 样子，见 block_render_svg_vertical 的四处），而 `执行 (身体)` 是一块堆叠积木，
 * 本来就该照普通堆叠积木画，不需要那套特殊处理。
 * @param {!Blockly.BlockSvg} block 要判断的积木。
 * @return {boolean} 拖它要复制就是 true。
 * @package
 */
Blockly.scratchBlocksUtils.isDuplicateOnDragShadow = function(block) {
  /*
   * 「拖出去留下一份」是**原型上的样板**才有的待遇。
   *
   * 不加这一条的话，一块跑到别处去的影子（比如被挤出 C 口、被抱进别的积木里）会一直
   * 保着这个身份：每拖一次复制一份，拖进垃圾桶也只是又复制一份，删都删不掉。
   */
  /*
   * hat 上那颗参数椭圆（ccw_hat_parameter）也是样板，但它不长在原型上 —— 它长在扩展
   * 自己的 hat 积木上。上面那一条「必须在原型上」把它一起拦掉了，结果扩展的 hat 参数
   * 拖不出来，而那是它唯一的用法。
   *
   * 它不会跑到别处去：这一型只以影子的身份待在 hat 的输入里，没有「被挤出来」那一说。
   */
  if (block.isShadow() && block.type == 'ccw_hat_parameter') {
    return true;
  }
  /*
   * 积木堆参数椭圆（C 型自制积木上那几颗）：只有**调用块**上的那颗是样板，拖它复制一块放进
   * 身体里用。原型块上那颗只是给人看这块积木长什么样 —— 定义里用不上它（值是定义自己在
   * 「执行」上给的），按住它拖的是整条定义；对话框里那颗是改名字的输入格。
   */
  if (block.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE ||
      block.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE) {
    var owner = block.isShadow() && block.getParent();
    return !!owner && block.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE &&
        (owner.type == Blockly.PROCEDURES_CALL_BLOCK_TYPE ||
        owner.type == Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE);
  }
  /*
   * 扩展自己的「可复制参数」影子。
   *
   * 社区扩展（高级数据结构、SharkPool 的 JSON 等）让 C 型积木上的参数能拖出来的做法是
   * 改写 isShadowArgumentReporter，让它对自己的影子类型也说「是」—— 在原版 scratch-blocks
   * 里拖拽复制就是看这个函数的。这里的判断挪到了本函数，所以照样听它的：它对一块不是
   * 自制积木参数的影子说「是」，那就是扩展声明的样板，拖它复制一块。
   */
  if (block.isShadow() && block.type != 'argument_reporter_boolean' &&
      block.type != 'argument_reporter_string_number' &&
      Blockly.scratchBlocksUtils.isShadowArgumentReporter(block)) {
    return true;
  }
  if (!Blockly.scratchBlocksUtils.isOnProcedurePrototype(block)) {
    return false;
  }
  return Blockly.scratchBlocksUtils.isShadowArgumentReporter(block) ||
      (block.isShadow() &&
          block.type == Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE);
};

/**
 * Compare strings with natural number sorting.
 * @param {string} str1 First input.
 * @param {string} str2 Second input.
 * @return {number} -1, 0, or 1 to signify greater than, equality, or less than.
 */
Blockly.scratchBlocksUtils.compareStrings = function(str1, str2) {
  return str1.localeCompare(str2, [], {
    sensitivity: 'base',
    numeric: true
  });
};

/**
 * Determine if this block can be recycled in the flyout.  Blocks that have no
 * variablees and are not dynamic shadows can be recycled.
 * @param {Blockly.Block} block The block to check.
 * @return {boolean} True if the block can be recycled.
 * @package
 */
Blockly.scratchBlocksUtils.blockIsRecyclable = function(block) {
  // If the block needs to parse mutations, never recycle.
  if (block.mutationToDom && block.domToMutation) {
    return false;
  }

  for (var i = 0; i < block.inputList.length; i++) {
    var input = block.inputList[i];
    for (var j = 0; j < input.fieldRow.length; j++) {
      var field = input.fieldRow[j];
      // No variables.
      if (field instanceof Blockly.FieldVariable ||
          field instanceof Blockly.FieldVariableGetter) {
        return false;
      }
      if (field instanceof Blockly.FieldDropdown ||
          field instanceof Blockly.FieldNumberDropdown ||
          field instanceof Blockly.FieldTextDropdown) {
        if (field.isOptionListDynamic()) {
          return false;
        }
      }
    }
    // Check children.
    if (input.connection) {
      var child = input.connection.targetBlock();
      if (child && !Blockly.scratchBlocksUtils.blockIsRecyclable(child)) {
        return false;
      }
    }
  }
  return true;
};


/**
 * Creates a callback function for a click on the "duplicate" context menu
 * option in Scratch Blocks.  The block is duplicated and attached to the mouse,
 * which acts as though it were pressed and mid-drag.  Clicking the mouse
 * releases the new dragging block.
 * @param {!Blockly.BlockSvg} oldBlock The block that will be duplicated.
 * @param {!Event} event Event that caused the context menu to open.
 * @param {string} endBlockId End of the duplicate block
 * @param {boolean=} clearClipboard clear the clipboard
 * @return {Function} A callback function that duplicates the block and starts a
 *     drag.
 * @package
 */
Blockly.scratchBlocksUtils.duplicateAndDragCallback = function(oldBlock, event, endBlockId, clearClipboard) {
  var isMouseEvent = Blockly.Touch.getTouchIdentifierFromEvent(event) === 'mouse';
  return function(e, mouseRelativePosition) {
    // Give the context menu a chance to close.
    setTimeout(function() {
      var ws = oldBlock.workspace;
      var svgRootOld = oldBlock.getSvgRoot();
      if (!svgRootOld) {
        throw new Error('oldBlock is not rendered.');
      }

      // Create the new block by cloning the block in the flyout (via XML).
      var xml = Blockly.Xml.blockToDom(oldBlock, false, endBlockId);
      // The target workspace would normally resize during domToBlock, which
      // will lead to weird jumps.
      // Resizing will be enabled when the drag ends.
      ws.setResizesEnabled(false);

      // Disable events and manually emit events after the block has been
      // positioned and has had its shadow IDs fixed (Scratch-specific).
      Blockly.Events.disable();
      try {
        // Using domToBlock instead of domToWorkspace means that the new block
        // will be placed at position (0, 0) in main workspace units.
        var newBlock = Blockly.Xml.domToBlock(xml, ws);

        // Scratch-specific: Give shadow dom new IDs to prevent duplicating on paste
        Blockly.scratchBlocksUtils.changeObscuredShadowIds(newBlock);

        var svgRootNew = newBlock.getSvgRoot();
        if (!svgRootNew) {
          throw new Error('newBlock is not rendered.');
        }

        // The position of the old block in workspace coordinates.
        var oldBlockPosWs = mouseRelativePosition || oldBlock.getRelativeToSurfaceXY();

        // Place the new block as the same position as the old block.
        // TODO: Offset by the difference between the mouse position and the upper
        // left corner of the block.
        newBlock.moveBy(oldBlockPosWs.x, oldBlockPosWs.y);
        if (!isMouseEvent) {
          var offsetX = ws.RTL ? -100 : 100;
          var offsetY = 100;
          newBlock.moveBy(offsetX, offsetY); // Just offset the block for touch.
        }
      } finally {
        Blockly.Events.enable();
      }

      if (Blockly.Events.isEnabled()) {
        Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
      }
      if (isMouseEvent) {
        // e is not a real mouseEvent/touchEvent/pointerEvent.  It's an event
        // created by the context menu and has the coordinates of the mouse
        // click that opened the context menu.
        // Use svgRootNew as target instead of the context menu item (e.target),
        // which lives outside injectionDiv and would otherwise mark the drag as
        // isOutside=true and trigger an undo that deletes the duplicated block
        // if dropped before moving onto the workspace.
        var fakeEvent = {
          clientX: event.clientX,
          clientY: event.clientY,
          type: 'mousedown',
          preventDefault: function() {
            e.preventDefault();
          },
          stopPropagation: function() {
            e.stopPropagation();
          },
          target: svgRootNew
        };
        ws.startDragWithFakeEvent(fakeEvent, newBlock);
      } else {
        ws.setResizesEnabled(true);
      }
      if (clearClipboard) {
        Blockly.clipboardBatchElements = [];
      }
    }, 0);
  };
};

/**
 * Creates a callback function for a click on the "duplicate" context menu
 * option in Scratch Frames.  The frame is duplicated and attached to the mouse,
 * which acts as though it were pressed and mid-drag.  Clicking the mouse
 * releases the new dragging frame.
 * @param {!Blockly.Frame} oldFrame The frame that will be duplicated.
 * @param {!Event} event Event that caused the context menu to open.
 * @return {Function} A callback function that duplicates the frame and starts a
 *     drag.
 * @package
 */
Blockly.scratchBlocksUtils.duplicateAndDragFrameCallback = function(oldFrame, event) {
  var isMouseEvent = Blockly.Touch.getTouchIdentifierFromEvent(event) === 'mouse';

  return function(e) {
    // Give the context menu a chance to close.
    setTimeout(function() {
      var newFrame = Blockly.scratchBlocksUtils.duplicateFrame(oldFrame, isMouseEvent);
      if (isMouseEvent) {
        // e is not a real mouseEvent/touchEvent/pointerEvent.  It's an event
        // created by the context menu and has the coordinates of the mouse
        // click that opened the context menu.
        var fakeEvent = {
          clientX: event.clientX,
          clientY: event.clientY,
          type: 'mousedown',
          preventDefault: function() {
            e.preventDefault();
          },
          stopPropagation: function() {
            e.stopPropagation();
          },
          target: e.target
        };
        oldFrame.workspace.startDragFrameWithFakeEvent(fakeEvent, newFrame);
      }
    }, 0);
  };
};

/**
 * Duplicate the frame.
 * @param {!Blockly.Frame} oldFrame The frame that will be duplicated.
 * @param {!boolean} isMouseEvent Whether is mouse event.
 * @return {Blockly.Frame} The duplicated frame.
 * @package
 */
Blockly.scratchBlocksUtils.duplicateFrame = function(oldFrame, isMouseEvent) {
  var ws = oldFrame.workspace;
  var svgRootOld = oldFrame.getSvgRoot();
  if (!svgRootOld) {
    throw new Error('Old frame is not rendered.');
  }

  // Create the new frame by cloning the frame in the flyout (via XML).
  var xml = Blockly.Xml.frameToDom(oldFrame, true);
  // The target workspace would normally resize during domToBlock, which
  // will lead to weird jumps.
  // Resizing will be enabled when the drag ends.
  ws.setResizesEnabled(false);

  // Disable events and manually emit events after the frame has been
  // positioned and has had its shadow IDs fixed (Scratch-specific).
  Blockly.Events.disable();
  try {
    var blocks = [];
    for (var j = 0, xmlBlock; xmlBlock = xml.children[j]; j++) {
      var id = Blockly.utils.genUid();
      // Reset the blocks ID
      xmlBlock.setAttribute('id', id);
      blocks.push(id);
    
      const newBlock = Blockly.Xml.domToBlock(xmlBlock, oldFrame.workspace);
      // Scratch-specific: Give shadow dom new IDs to prevent duplicating on paste
      Blockly.scratchBlocksUtils.changeObscuredShadowIds(newBlock);

      // The position of the old block in workspace coordinates.
      var blockX = parseInt(xmlBlock.getAttribute('x'), 10);
      var blockY = parseInt(xmlBlock.getAttribute('y'), 10);
      // Place the new block as the same position as the old block.
      newBlock.moveBy(blockX, blockY);
    }
    xml.setAttribute('blocks', blocks.join(' '));
    // Using domToFrame instead of domToWorkspace means that the new frame
    // will be placed at position (0, 0) in main workspace units.
    var newFrame = Blockly.Xml.domToFrame(xml, ws);

    var svgRootNew = newFrame.getSvgRoot();
    if (!svgRootNew) {
      throw new Error('New frame is not rendered.');
    }

    if (!isMouseEvent) {
      var offsetX = ws.RTL ? -100 : 100;
      var offsetY = 100;
      newFrame.moveBy(offsetX, offsetY); // Just offset the block for touch.
    }
  } finally {
    Blockly.Events.enable();
  }

  if (Blockly.Events.isEnabled()) {
    Blockly.Events.setGroup(true);
    for (const key in newFrame.blockDB_) {
      const newBlock = newFrame.blockDB_[key];
      Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
    }
    Blockly.Events.fire(new Blockly.Events.FrameCreate(newFrame));
    Blockly.Events.setGroup(false);
  }

  newFrame.select();
  return newFrame;
};
