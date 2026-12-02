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
 * @fileoverview Procedure blocks for Scratch.
 */
'use strict';

goog.provide('Blockly.ScratchBlocks.ProcedureUtils');

goog.require('Blockly.Blocks');
goog.require('Blockly.Colours');
goog.require('Blockly.constants');
goog.require('Blockly.ScratchBlocks.VerticalExtensions');

// Serialization and deserialization.

/**
 * The three shapes a custom block can have.  `isreporter` only ever said
 * "round or not", so the shape is written alongside it rather than instead of
 * it: an older project, or 2.0, still reads a hexagonal block as a reporter,
 * which is the closest thing it has.
 * @const
 */
Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE = 'none';
Blockly.ScratchBlocks.ProcedureUtils.RETURN_STRING = 'string';
Blockly.ScratchBlocks.ProcedureUtils.RETURN_BOOLEAN = 'boolean';

/**
 * Read the return type out of a mutation, falling back to what `isreporter`
 * says for mutations written before there was more than one kind of return.
 * @param {!Element} xmlElement XML storage element.
 * @param {boolean} isReporter The already-parsed `isreporter` attribute.
 * @return {string} One of the RETURN_* constants.
 */
Blockly.ScratchBlocks.ProcedureUtils.readReturnType_ = function(xmlElement,
    isReporter) {
  var written = xmlElement.getAttribute('returntype');
  if (written == Blockly.ScratchBlocks.ProcedureUtils.RETURN_BOOLEAN ||
      written == Blockly.ScratchBlocks.ProcedureUtils.RETURN_STRING ||
      written == Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE) {
    return written;
  }
  return isReporter ?
      Blockly.ScratchBlocks.ProcedureUtils.RETURN_STRING :
      Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE;
};

/**
 * Read the per-argument input kinds, padded to the argument count.
 *
 * 每个参数一项：
 *   null                 普通输入框（数字或文本 / 布尔）
 *   ['a', 'b', ...]      下拉菜单，选项表
 *   {"type": "colour"}   颜色：调用块上是调色板（colour_picker），值是 #RRGGBB
 *
 * 整个属性没写 —— 菜单出现之前的所有 mutation —— 就是全都是普通输入框。带 type 的
 * 对象原样留着，哪怕这一版不认识那个 type：认不出的按普通输入框画，但存回去时不丢，
 * 以后的版本再加一种不会被这一版打开一次就抹掉。早于颜色参数的版本读到对象项只当
 * null（它们只认数组），所以在那些版本里颜色参数退化成文本输入框，不报错。
 * @param {!Element} xmlElement XML storage element.
 * @param {number} count How many arguments the procedure has.
 * @return {!Array} One entry per argument.
 */
Blockly.ScratchBlocks.ProcedureUtils.readArgumentOptions_ = function(xmlElement,
    count) {
  var parsed = null;
  var written = xmlElement.getAttribute('argumentoptions');
  if (written) {
    try {
      parsed = JSON.parse(written);
    } catch (e) {
      parsed = null;
    }
  }
  var options = [];
  for (var i = 0; i < count; i++) {
    var entry = Array.isArray(parsed) ? parsed[i] : null;
    if (Array.isArray(entry) && entry.length) {
      options.push(entry.slice());
    } else if (entry && typeof entry == 'object' &&
        typeof entry['type'] == 'string') {
      options.push(JSON.parse(JSON.stringify(entry)));
    } else {
      options.push(null);
    }
  }
  return options;
};

/**
 * 颜色参数在新调用块上的初始值。
 * @type {string}
 * @const
 */
Blockly.ScratchBlocks.ProcedureUtils.COLOUR_ARGUMENT_DEFAULT = '#FF0000';

/*
 * 自制积木的外观：颜色、分类、说明。
 *
 * 一个扩展的积木有自己的颜色、在积木栏里按小标题分组、鼠标停上去有一句说明；自制
 * 积木原来只有一种粉色、平铺一列、什么也不说。这三样都记在 mutation 上 —— 那是自制
 * 积木唯一随作品走、随全局积木同步到别的角色的东西 —— 三个属性都可有可无，没写就
 * 是原来的样子，所以旧作品一字不改就能打开。
 *
 *   colour       #RRGGBB，积木的本色；次色和描边从它推（Blockly.Colours.shadesOf）
 *   category     积木栏「自制积木」里的小标题，同名的排在一起
 *   description  悬停说明
 */

/**
 * 从 mutation 上读外观。不像样的值一律当没写。
 * @param {!Element} xmlElement XML storage element.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.readAppearance_ = function(xmlElement) {
  var colour = xmlElement.getAttribute('colour') || '';
  this.procColour_ = Blockly.Colours.isHex(colour) ? colour.toUpperCase() : '';
  this.procCategory_ = (xmlElement.getAttribute('category') || '').trim();
  this.procDescription_ = xmlElement.getAttribute('description') || '';
  // 「异步运行」也是这样一个可有可无的属性（只有命令积木会有），跟外观一起读写。
  // VM 只认原型块上那一份，调用块上这一份是照抄的副本（scratch-vm/src/engine/async-procedure.js）。
  this.async_ = xmlElement.getAttribute('async') == 'true';
};

/**
 * 把外观写到 mutation 上。空的不写：老作品的 mutation 一字不多。
 * @param {!Element} container XML storage element.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.writeAppearance_ = function(container) {
  if (this.procColour_) {
    container.setAttribute('colour', this.procColour_);
  }
  if (this.procCategory_) {
    container.setAttribute('category', this.procCategory_);
  }
  if (this.procDescription_) {
    container.setAttribute('description', this.procDescription_);
  }
  if (this.async_) {
    container.setAttribute('async', 'true');
  }
};

/**
 * 一个自制积木的颜色该画成哪三档。没配颜色就是「自制积木」类别现在的颜色 ——
 * 现在的，所以换了主题之后再问一次拿到的是新主题的粉。
 * @param {string} colour 本色，或空串。
 * @return {{primary: string, secondary: string, tertiary: string}} 三档颜色。
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.shadesFor_ = function(colour) {
  return colour ? Blockly.Colours.shadesOf(colour) : Blockly.Colours.more;
};

/**
 * 让这块积木穿上自己配的颜色（调用块、原型块、声明块）。
 *
 * 原型块还要把颜色交给它上面的定义帽子：帽子自己没有 mutation，颜色只能从原型块
 * 这儿来；帽子拿到之后再分给定义里的参数积木（见 setStackColour）。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_ = function() {
  // 插入标记是灰的，不管它本来什么色。
  if (this.isInsertionMarker()) {
    return;
  }
  var shades = Blockly.ScratchBlocks.ProcedureUtils.shadesFor_(this.procColour_);
  this.setColour(shades.primary, shades.secondary, shades.tertiary);
  // 插在自己输入里的那些跟色的影子（下拉参数、参数格）也要跟着换。只看直接的
  // 一层：再往里就是别人的积木了，不归这块自制积木管。
  //
  // 按输入口找，不用 getChildren：那里面还有**接在下面的那一块**。下面要是又一块
  // 自制积木，它会再刷它下面的 —— 一长串调用就这么一层层递归下去直到爆栈。
  for (var i = 0, input; input = this.inputList[i]; i++) {
    var kid = input.connection && input.connection.targetBlock();
    if (kid && kid.refreshStackColour_) {
      kid.refreshStackColour_();
    }
  }
  // 只有插在帽子「custom_block」口里的那块（原型块）才把颜色交给帽子。接在帽子
  // 下面的第一块调用块的父积木也是这顶帽子：它要是也交，帽子就穿上了别的积木的
  // 颜色，接着原型块交回来、调用块再交过去，两边颜色不同时永远停不下来。
  var parent = this.getParent();
  if (parent && parent.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE &&
      parent.setStackColour) {
    var slot = parent.getInput('custom_block');
    if (slot && slot.connection && slot.connection.targetBlock() == this) {
      parent.setStackColour(this.procColour_);
    }
  }
};

/**
 * 原型块接到定义帽子上的那一刻，把颜色交给帽子。
 *
 * 装作品时原型块的 mutation 先读（那时它还没有父积木），之后才接上帽子，所以
 * applyProcedureColour_ 里那一步赶不上；这里补上。是积木实例上的自有属性，盖住
 * 原型链上的 setParent。
 * @param {Blockly.Block} newParent New parent block.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.prototypeSetParent_ = function(newParent) {
  Object.getPrototypeOf(this).setParent.call(this, newParent);
  if (newParent && newParent.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE &&
      newParent.setStackColour && !this.isInsertionMarker()) {
    newParent.setStackColour(this.procColour_);
  }
};

/**
 * 定义帽子：整条定义穿上这个颜色。
 *
 * 帽子自己换色，再让定义里每一块「跟着脚本走颜色」的积木（参数积木、返回积木）
 * 重新拿一次颜色。core 那边的 Block.setParent 也会在积木进出这条脚本时叫它们。
 * @param {string} colour 本色，或空串表示回到类别色。
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.definitionSetStackColour_ = function(colour) {
  var changed = this.stackColour_ != colour;
  this.stackColour_ = colour;
  var shades = Blockly.ScratchBlocks.ProcedureUtils.shadesFor_(colour);
  this.setColour(shades.primary, shades.secondary, shades.tertiary);
  if (!changed) {
    return;
  }
  var blocks = this.getDescendants(false);
  for (var i = 0, block; block = blocks[i]; i++) {
    if (block != this && block.refreshStackColour_) {
      block.refreshStackColour_();
    }
  }
  Blockly.ScratchBlocks.ProcedureUtils.refreshLooseArguments_(this.workspace);
};

/**
 * 工作区上单独摆着的参数椭圆重新认一次颜色。
 *
 * 它们不在任何定义下面，定义换色时顺着子树走不到它们，只能从顶层积木里挑出来。
 * 装作品时也靠这一步：椭圆可能比它的定义先装进来，那时还认不出是谁的。
 * @param {Blockly.Workspace} workspace 要刷的工作区。
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.refreshLooseArguments_ = function(
    workspace) {
  if (!workspace || !workspace.getTopBlocks) {
    return;
  }
  var tops = workspace.getTopBlocks(false);
  for (var i = 0, block; block = tops[i]; i++) {
    if (block.refreshStackColour_ && !block.isShadow() &&
        block.type.indexOf('argument_reporter_') == 0) {
      block.refreshStackColour_();
    }
  }
};

/**
 * 定义帽子在主题换色之后把自己的颜色穿回去。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.definitionRefreshStackColour_ = function() {
  var shades = Blockly.ScratchBlocks.ProcedureUtils.shadesFor_(this.stackColour_);
  this.setColour(shades.primary, shades.secondary, shades.tertiary);
  // 读作品时整条定义建好之后会到这儿一次（Xml.domToBlock）：这时才认得出定义里的参数积木是谁的
  Blockly.ScratchBlocks.ProcedureUtils.refreshLazyArguments_(this);
};

/*
 * 「每次读取时重新计算」的参数（argumentoptions 里那一项写 {"type": "lazy"}）。
 *
 * 运行时不在调用时求值，定义里每读一次参数就在调用处重算一遍放进来的积木（见 scratch-vm 的
 * blocks/scratch3_procedures）。积木上的区别只有一处：这种参数的参数积木（原型上的、定义里用着的、
 * 单独摆着的）描边画成虚线 —— 它不是一个定下来的值。调用块上那一格和普通参数一样。
 */

/**
 * argumentoptions 里的一项是不是「每次读取时重新计算」。
 * @param {*} entry 一项。
 * @return {boolean} 是不是。
 */
Blockly.ScratchBlocks.ProcedureUtils.isLazyOption = function(entry) {
  return !!entry && typeof entry == 'object' && !Array.isArray(entry) &&
      entry['type'] == 'lazy';
};

/**
 * 原型块上按名字找一个参数是不是重新计算的。同名时取最后一个（运行时按名字取，后面的盖前面的）。
 * @param {Blockly.Block} prototype 原型块。
 * @param {string} name 参数名。
 * @return {?boolean} 是不是；这块原型没有这个名字时是 null。
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.lazyByName_ = function(prototype, name) {
  var names = prototype && prototype.displayNames_;
  if (!names) {
    return null;
  }
  var index = names.lastIndexOf(name);
  if (index < 0) {
    return null;
  }
  return Blockly.ScratchBlocks.ProcedureUtils.isLazyOption(
      (prototype.argumentOptions_ || [])[index]);
};

/**
 * 一颗参数积木该不该画成「重新计算」的样子。
 *
 * 原型上那颗影子按它插在哪一格认（参数 id）；定义里的按根上那顶帽子的原型、按名字认；单独摆着的
 * 按名字回去找声明了它的定义，都是重新计算的才算（说不清是谁的就不画）。
 * @return {boolean} 是不是。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.argumentIsLazy_ = function() {
  var utils = Blockly.ScratchBlocks.ProcedureUtils;
  var parent = this.getParent();
  if (this.isShadow() && parent &&
      parent.type == Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE) {
    for (var i = 0, input; input = parent.inputList[i]; i++) {
      if (input.connection && input.connection.targetBlock() == this) {
        var at = (parent.argumentIds_ || []).indexOf(input.name);
        return at >= 0 &&
            utils.isLazyOption((parent.argumentOptions_ || [])[at]);
      }
    }
    return false;
  }
  var name = this.getFieldValue('VALUE');
  var root = this.getRootBlock();
  if (root && root.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
    var slot = root.getInput('custom_block');
    return !!utils.lazyByName_(
        slot && slot.connection && slot.connection.targetBlock(), name);
  }
  if (root != this || this.isShadow() || !this.workspace ||
      !this.workspace.getTopBlocks) {
    return false;
  }
  var tops = this.workspace.getTopBlocks(false);
  var found = null;
  for (var j = 0, top; top = tops[j]; j++) {
    if (top.type != Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
      continue;
    }
    var input = top.getInput('custom_block');
    var lazy = utils.lazyByName_(
        input && input.connection && input.connection.targetBlock(), name);
    if (lazy === null) {
      continue;
    }
    if (found !== null && found != lazy) {
      return false;
    }
    found = lazy;
  }
  return !!found;
};

/**
 * 参数积木按现在的位置重画虚线描边（只改描边的画法，不动颜色）。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.applyLazyLook_ = function() {
  if (this.isInsertionMarker() || !this.svgPath_) {
    return;
  }
  var lazy = Blockly.ScratchBlocks.ProcedureUtils.argumentIsLazy_.call(this);
  if (lazy === !!this.lazyLook_) {
    return;
  }
  this.lazyLook_ = lazy;
  /*
   * 描边原本是三级色，和积木本身几乎一个颜色，虚线看不出来；换成半透明的白。写在行内样式上：
   * updateColour 每次换色都会重写 stroke 属性，样式压得住它，换主题、换积木颜色都不用再管。
   */
  var style = this.svgPath_.style;
  if (lazy) {
    this.svgPath_.setAttribute('stroke-dasharray', '3 2');
    style.stroke = 'rgba(255, 255, 255, 0.72)';
  } else {
    this.svgPath_.removeAttribute('stroke-dasharray');
    style.stroke = '';
  }
};

/**
 * 一条定义里所有参数积木重认一次（原型的设置改了、整条定义刚读进来），连带工作区上单独摆着的。
 * 原型一个重新计算的参数都没有、定义里也没画过虚线时什么都不做。
 * @param {Blockly.Block} hat 定义帽子。
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.refreshLazyArguments_ = function(hat) {
  var utils = Blockly.ScratchBlocks.ProcedureUtils;
  var slot = hat && hat.getInput && hat.getInput('custom_block');
  var prototype = slot && slot.connection && slot.connection.targetBlock();
  var options = (prototype && prototype.argumentOptions_) || [];
  var any = options.some(utils.isLazyOption);
  if (!any && !hat.lazyArguments_) {
    return;
  }
  hat.lazyArguments_ = any;
  var blocks = hat.getDescendants(false);
  for (var i = 0, block; block = blocks[i]; i++) {
    if (block.type == 'argument_reporter_boolean' ||
        block.type == 'argument_reporter_string_number') {
      utils.applyLazyLook_.call(block);
    }
  }
  var tops = hat.workspace && hat.workspace.getTopBlocks ?
      hat.workspace.getTopBlocks(false) : [];
  for (var j = 0, top; top = tops[j]; j++) {
    if (top.type == 'argument_reporter_boolean' ||
        top.type == 'argument_reporter_string_number') {
      utils.applyLazyLook_.call(top);
    }
  }
};

/**
 * 参数积木、返回积木：颜色跟着它所在的那条定义走。
 *
 * 原型块里的参数积木是影子，直接问原型块；定义里其余的问根上那顶帽子。不在任何
 * 定义里（拖到一边、在积木栏里）就是类别色。
 * @return {!Object} primary / secondary / tertiary 三个色。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.stackShades_ = function() {
  var colour = '';
  var parent = this.getParent();
  /*
   * 两种情况，只看**直接的**那一层：
   *
   * - 长在自制积木身上的影子（原型块里的参数格、调用块的下拉参数）：问那块积木
   *   自己配的颜色。调用块也算，不只是原型块 —— 不然给一块自制积木配了蓝色，
   *   积木蓝了、它自己的下拉参数还是「自制积木」的红。
   * - 其余的（定义里的参数椭圆、返回积木）：问根上那顶帽子。
   *
   * 父积木**配了颜色**才停在它上面。只判断「有没有这个字段」是不够的：制作积木
   * 那个对话框里的声明块也有 procColour_，但它一直是空串（颜色记在 stackColour_
   * 上），停在它那儿就等于拿到空色、退回「自制积木」的红 —— 表现是改完颜色再加
   * 一个 C 口，新那块还是红的。
   *
   * 也不能沿父链一路往上找：定义 A 的身体里调用了 B，A 的参数椭圆插在 B 的输入里
   * 时，往上走会先撞见 B，于是那颗椭圆穿上了 B 的颜色 —— 它是 A 的参数。
   */
  if (this.isShadow() && parent && parent.procColour_) {
    colour = parent.procColour_;
  } else {
    colour = this.getRootBlock().stackColour_ || '';
  }
  /*
   * 单独摆在工作区上的参数椭圆 —— 从定义的帽子上拖出来的那些。
   *
   * 它脚下没有帽子，问根块问到的是它自己，于是退回「自制积木」的红：拖出来的一刻
   * 颜色就变了。按名字回去找是哪条定义声明了这个参数，跟那条定义的颜色走。
   *
   * 只在它**自己就是根块**时才这么找。插在别的积木里的时候根上那顶帽子才是它该
   * 跟的东西（定义 A 的参数插进了 B 的调用里，那也还是在 A 的身体里）。
   */
  if (!colour && !this.isShadow() && this.getRootBlock() == this) {
    if (this.sourceProcCode_ && this.workspace && Blockly.Procedures &&
        Blockly.Procedures.getPrototypeBlock) {
      var srcProto = Blockly.Procedures.getPrototypeBlock(
          this.sourceProcCode_, this.workspace);
      if (srcProto) {
        colour = srcProto.procColour_ || '';
      } else {
        colour = Blockly.ScratchBlocks.ProcedureUtils.looseArgumentColour_.call(this);
      }
    } else {
      colour = Blockly.ScratchBlocks.ProcedureUtils.looseArgumentColour_.call(this);
    }
  }
  return Blockly.ScratchBlocks.ProcedureUtils.shadesFor_(colour);
};

/**
 * 按参数名回去找是哪条自制积木声明了它，返回那条定义配的颜色。
 *
 * 好几条定义都有同名参数、颜色又各不相同时返回空串：说不清该跟谁，那就谁也不跟，
 * 老老实实用「自制积木」的颜色。
 * @return {string} 十六进制色，找不到就是空串。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.looseArgumentColour_ = function() {
  var name = this.getFieldValue && this.getFieldValue('VALUE');
  var workspace = this.workspace;
  if (!name || !workspace || !workspace.getTopBlocks) {
    return '';
  }
  // 原型块只长在定义帽子下面，看顶层就够了 —— 不用把整个工作区的积木都列一遍。
  var tops = workspace.getTopBlocks(false);
  var found = null;
  for (var i = 0, top; top = tops[i]; i++) {
    if (top.type != Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
      continue;
    }
    var input = top.getInput('custom_block');
    var block = input && input.connection && input.connection.targetBlock();
    if (!block || block.type != Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE ||
        !block.displayNames_) {
      continue;
    }
    if (block.displayNames_.indexOf(name) < 0) {
      continue;
    }
    var c = block.procColour_ || '';
    if (found !== null && found != c) {
      return '';
    }
    found = c;
  }
  return found || '';
};

Blockly.ScratchBlocks.ProcedureUtils.followStackColour_ = function() {
  var shades = Blockly.ScratchBlocks.ProcedureUtils.stackShades_.call(this);
  this.setColour(shades.primary, shades.secondary, shades.tertiary);
  if (this.type == 'argument_reporter_boolean' ||
      this.type == 'argument_reporter_string_number') {
    Blockly.ScratchBlocks.ProcedureUtils.applyLazyLook_.call(this);
  }
};

/**
 * 参数积木接到别处（或者拿下来）时重认一次是不是重新计算的参数：拖进另一条定义、拖到一边。
 * 颜色那条路只在进出上了色的定义时才走（core 的 stackColourMayHaveChanged_），这里不靠它。
 * @param {Blockly.Block} newParent New parent block.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.argumentSetParent_ = function(newParent) {
  Object.getPrototypeOf(this).setParent.call(this, newParent);
  Blockly.ScratchBlocks.ProcedureUtils.applyLazyLook_.call(this);
};

/**
 * 同上，但用深一档的色。
 *
 * 下拉参数画的是「陷在积木里的一个菜单」，所以底色用 secondary 而不是 primary。
 * 它以前是在 init 里写死 Blockly.Colours.more 的，于是换了主题、或者给这块自制积木
 * 单独配了颜色之后，别的都跟着走，只有这个菜单还是原来那个红。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.followStackColourDark_ = function() {
  var shades = Blockly.ScratchBlocks.ProcedureUtils.stackShades_.call(this);
  this.setColour(shades.secondary, shades.secondary, shades.tertiary);
};

/**
 * 这块自制积木配的外观，给编辑器读（积木栏分组、编辑对话框的默认值）。
 * @return {{colour: string, category: string, description: string}} 三样，没配的是空串。
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.getAppearance = function() {
  return {
    colour: this.procColour_ || '',
    category: this.procCategory_ || '',
    description: this.procDescription_ || ''
  };
};

/**
 * Create XML to represent the (non-editable) name and arguments of a procedure
 * call block.
 * @return {!Element} XML storage element.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.callerMutationToDom = function() {
  var container = document.createElement('mutation');
  container.setAttribute('proccode', this.procCode_);
  container.setAttribute('argumentids', JSON.stringify(this.argumentIds_));
  container.setAttribute('warp', JSON.stringify(this.warp_));
  container.setAttribute('isreporter', JSON.stringify(this.isReporter_));
  container.setAttribute('isglobal', JSON.stringify(this.isGlobal_));
  container.setAttribute('targetid', JSON.stringify(this.targetId_));
  container.setAttribute('returntype', this.returnType_ ||
      Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE);
  container.setAttribute('argumentoptions',
      JSON.stringify(this.argumentOptions_ || []));
  Blockly.ScratchBlocks.ProcedureUtils.writeAppearance_.call(this, container);
  return container;
};

/**
 * Parse XML to restore the (non-editable) name and arguments of a procedure
 * call block.
 * @param {!Element} xmlElement XML storage element.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.callerDomToMutation = function(xmlElement) {
  this.procCode_ = xmlElement.getAttribute('proccode');
  this.generateShadows_ =
      JSON.parse(xmlElement.getAttribute('generateshadows'));
  this.argumentIds_ = JSON.parse(xmlElement.getAttribute('argumentids'));
  this.warp_ = JSON.parse(xmlElement.getAttribute('warp'));
  this.isReporter_ = JSON.parse(xmlElement.getAttribute('isreporter'));
  this.isGlobal_ = JSON.parse(xmlElement.getAttribute('isglobal'));
  this.targetId_ = JSON.parse(xmlElement.getAttribute('targetid'));
  this.returnType_ = Blockly.ScratchBlocks.ProcedureUtils.readReturnType_(
      xmlElement, this.isReporter_);
  this.argumentOptions_ = Blockly.ScratchBlocks.ProcedureUtils
      .readArgumentOptions_(xmlElement, this.argumentIds_.length);
  Blockly.ScratchBlocks.ProcedureUtils.readAppearance_.call(this, xmlElement);
  /*
   * 参数名字。调用块自己不存它（mutation 里没有这一项），但积木栏、改定义时交过来的是原型
   * 块的 mutation，里面有 —— 积木堆参数那颗椭圆上要写名字，有就记下；没有（读作品、粘贴）时
   * 椭圆本身连名字一起存在作品里，用不着。
   */
  var names = xmlElement.getAttribute('argumentnames');
  try {
    this.argumentNames_ = names ? JSON.parse(names) : null;
  } catch (e) {
    this.argumentNames_ = null;
  }
  // The caller is one block type for both kinds of return, so which of the two
  // it is has to be applied here rather than in init.
  if (this.setCallerShape_) {
    this.setCallerShape_();
  }
  this.updateDisplay_();
  Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_.call(this);
  Blockly.ScratchBlocks.ProcedureUtils.refreshBodyArguments_.call(this);
  this.setTooltip(this.procDescription_ || '');
};

/**
 * Give a procedures_call_with_return the shape its return type asks for.
 *
 * Both a round and a hexagonal custom block are the same block type -- the VM
 * runs them identically and only the socket they fit differs -- so the shape
 * is set from the mutation instead of from the block definition.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.setCallerShape_ = function() {
  if (this.returnType_ == Blockly.ScratchBlocks.ProcedureUtils.RETURN_BOOLEAN) {
    this.setOutputShape(Blockly.OUTPUT_SHAPE_HEXAGONAL);
    this.setOutput(true, 'Boolean');
  } else {
    this.setOutputShape(Blockly.OUTPUT_SHAPE_ROUND);
    this.setOutput(true, 'String');
  }
};

/**
 * Create XML to represent the (non-editable) name and arguments of a
 * procedures_prototype block or a procedures_declaration block.
 * @param {boolean=} opt_generateShadows Whether to include the generateshadows
 *     flag in the generated XML.  False if not provided.
 * @return {!Element} XML storage element.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.definitionMutationToDom = function(
    opt_generateShadows) {
  var container = document.createElement('mutation');

  if (opt_generateShadows) {
    container.setAttribute('generateshadows', true);
  }
  container.setAttribute('proccode', this.procCode_);
  container.setAttribute('argumentids', JSON.stringify(this.argumentIds_));
  container.setAttribute('argumentnames', JSON.stringify(this.displayNames_));
  container.setAttribute('argumentdefaults',
      JSON.stringify(this.argumentDefaults_));
  container.setAttribute('warp', JSON.stringify(this.warp_));
  container.setAttribute('isreporter', JSON.stringify(this.isReporter_));
  container.setAttribute('isglobal', JSON.stringify(this.isGlobal_));
  container.setAttribute('targetid', JSON.stringify(this.targetId_));
  container.setAttribute('returntype', this.returnType_ ||
      Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE);
  container.setAttribute('argumentoptions',
      JSON.stringify(this.argumentOptions_ || []));
  Blockly.ScratchBlocks.ProcedureUtils.writeAppearance_.call(this, container);
  container.setAttribute('type', Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE);
  return container;
};

/**
 * Parse XML to restore the (non-editable) name and arguments of a
 * procedures_prototype block or a procedures_declaration block.
 * @param {!Element} xmlElement XML storage element.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.definitionDomToMutation = function(xmlElement) {
  this.procCode_ = xmlElement.getAttribute('proccode');
  this.warp_ = JSON.parse(xmlElement.getAttribute('warp'));
  this.isReporter_ = JSON.parse(xmlElement.getAttribute('isreporter'));
  this.isGlobal_ = JSON.parse(xmlElement.getAttribute('isglobal'));
  this.targetId_ = JSON.parse(xmlElement.getAttribute('targetid'));
  var prevArgIds = this.argumentIds_;
  var prevDisplayNames = this.displayNames_;

  this.argumentIds_ = JSON.parse(xmlElement.getAttribute('argumentids'));
  this.displayNames_ = JSON.parse(xmlElement.getAttribute('argumentnames'));
  this.argumentDefaults_ = JSON.parse(
      xmlElement.getAttribute('argumentdefaults'));
  this.returnType_ = Blockly.ScratchBlocks.ProcedureUtils.readReturnType_(
      xmlElement, this.isReporter_);
  this.argumentOptions_ = Blockly.ScratchBlocks.ProcedureUtils
      .readArgumentOptions_(xmlElement, this.argumentIds_.length);
  Blockly.ScratchBlocks.ProcedureUtils.readAppearance_.call(this, xmlElement);
  this.updateDisplay_();
  if (this.updateArgumentReporterNames_) {
    this.updateArgumentReporterNames_(prevArgIds, prevDisplayNames);
  }
  if (this.updateBranchRunners_) {
    this.updateBranchRunners_();
  }
  Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_.call(this);
  this.setTooltip(this.procDescription_ || '');
  // 参数改成 / 不再是「每次读取时重新计算」：定义里用着的参数积木跟着换描边
  var hat = this.getParent();
  if (hat && hat.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
    Blockly.ScratchBlocks.ProcedureUtils.refreshLazyArguments_(hat);
  }
};

// End of serialization and deserialization.

// Shared by all three procedure blocks (procedures_declaration,
// procedures_call, and procedures_prototype).
/**
 * Returns the name of the procedure this block calls, or the empty string if
 * it has not yet been set.
 * @return {string} Procedure name.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.getProcCode = function() {
  return this.procCode_;
};

/**
 * Update the block's structure and appearance to match the internally stored
 * mutation.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.updateDisplay_ = function() {
  var wasRendered = this.rendered;
  this.rendered = false;

  var connectionMap = this.disconnectOldBlocks_();
  this.removeAllInputs_();

  this.createAllInputs_(connectionMap);
  this.deleteShadows_(connectionMap);

  this.rendered = wasRendered;
  if (wasRendered && !this.isInsertionMarker()) {
    this.initSvg();
    this.render();
  }
};

/**
 * Disconnect old blocks from all value inputs on this block, but hold onto them
 * in case they can be reattached later.  Also save the shadow DOM if it exists.
 * The result is a map from argument ID to information that was associated with
 * that argument at the beginning of the mutation.
 * @return {!Object.<string, {shadow: Element, block: Blockly.Block}>} An object
 *     mapping argument IDs to blocks and shadow DOMs.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.disconnectOldBlocks_ = function() {
  // Remove old stuff
  var connectionMap = {};
  for (var i = 0, input; input = this.inputList[i]; i++) {
    if (input.connection) {
      var target = input.connection.targetBlock();
      var saveInfo = {
        shadow: input.connection.getShadowDom(),
        block: target
      };
      connectionMap[input.name] = saveInfo;

      // Remove the shadow DOM, then disconnect the block.  Otherwise a shadow
      // block will respawn instantly, and we'd have to remove it when we remove
      // the input.
      input.connection.setShadowDom(null);
      if (target) {
        input.connection.disconnect();
      }
    }
  }
  return connectionMap;
};

/**
 * Remove all inputs on the block, including dummy inputs.
 * Assumes no input has shadow DOM set.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.removeAllInputs_ = function() {
  // Delete inputs directly instead of with block.removeInput to avoid splicing
  // out of the input list at every index.
  for (var i = 0, input; input = this.inputList[i]; i++) {
    input.dispose();
  }
  this.inputList = [];
};

/**
 * Create all inputs specified by the new procCode, and populate them with
 * shadow blocks or reconnected old blocks as appropriate.
 * @param {!Object.<string, {shadow: Element, block: Blockly.Block}>}
 *     connectionMap An object mapping argument IDs to blocks and shadow DOMs.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.createAllInputs_ = function(connectionMap) {
  // Split the proc into components, by %n, %b, %s, %c and %p (ignoring escaped).
  var procComponents = this.procCode_.split(/(?=[^\\]%[nbscp])/);
  procComponents = procComponents.map(function(c) {
    return c.trim(); // Strip whitespace.
  });
  // Create arguments and labels as appropriate.
  var argumentCount = 0;
  for (var i = 0, component; component = procComponents[i]; i++) {
    var labelText;
    if (component.substring(0, 1) == '%') {
      var argumentType = component.substring(1, 2);
      if (!(argumentType == 'n' || argumentType == 'b' || argumentType == 's' ||
          argumentType == 'c' || argumentType == 'p')) {
        throw new Error(
            'Found an custom procedure with an invalid type: ' + argumentType);
      }
      labelText = component.substring(2).trim();

      var id = this.argumentIds_[argumentCount];

      var input;
      if (argumentType == 'c') {
        // 积木堆参数：一个 C 口，不是一个值。input 名要带 SUBSTACK 前缀，见
        // Blockly.PROCEDURES_BRANCH_INPUT_PREFIX 那条注释。
        input = this.appendStatementInput(
            Blockly.PROCEDURES_BRANCH_INPUT_PREFIX + id);
      } else {
        input = this.appendValueInput(id);
        if (argumentType == 'b') {
          input.setCheck('Boolean');
        }
      }
      this.populateArgument_(argumentType, argumentCount, connectionMap, id,
          input);
      argumentCount++;
    } else {
      labelText = component.trim();
    }
    this.addProcedureLabel_(labelText.replace(/\\%/g, '%'));
  }
};

/**
 * 这个 proccode 里第 index 个参数是不是一个积木堆。
 * @param {string} procCode 自制积木的 proccode。
 * @param {number} index 参数序号，从 0 起。
 * @return {boolean} 是积木堆就是 true。
 */
Blockly.ScratchBlocks.ProcedureUtils.isBranchArgument = function(procCode,
    index) {
  return Blockly.ScratchBlocks.ProcedureUtils.argumentTypes(procCode)[index] ==
      'c';
};

/*
 * 积木堆参数（proccode 里的 %p）。
 *
 * C 型积木上一颗能拖出来的椭圆，像「对 [列表] 里的每个 (项目)」里的「项目」：调用的人把它
 * 拖进口里的身体用，读到的是定义里「执行 (…)」这一次在它那一格上给的值。
 *
 *   - 它属于哪个口按位置定：**它后面最近的那个口**，后面没有口就归前面最近的那个。积木上
 *     看就是「口上面那一行里的椭圆归这个口」，不另存对应关系。VM 那边是同一条规则
 *     （scratch-vm src/util/procedure-branches.js）。
 *   - 调用块上那一格是一颗影子椭圆（PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE），拖它复制
 *     一块；原型块上也有一颗，只是给人看的；声明块上是能改名的那一种。
 *   - 椭圆按参数 **id** 认（mutation 上的 paramid），不按名字：身体里同时有调用处自己
 *     的同名参数、别的 C 型积木的同名参数时，谁是谁不靠猜。名字只是写在上面给人看的。
 *   - 定义里的「执行 (…)」带着这个口每个积木堆参数一格输入，按参数 id 命名（见
 *     updateRunnerInputs_）。
 */

/**
 * 一个 proccode 里每个参数的类型字母，按参数序号。转义过的 \% 不算。
 * @param {string} procCode 自制积木的 proccode。
 * @return {!Array.<string>} n / b / s / c / p。
 */
Blockly.ScratchBlocks.ProcedureUtils.argumentTypes = function(procCode) {
  var holes = (procCode || '').match(/(?:^|[^\\])%([nbscp])/g) || [];
  var types = [];
  for (var i = 0; i < holes.length; i++) {
    types.push(holes[i].charAt(holes[i].length - 1));
  }
  return types;
};

/**
 * 第 index 个参数（一个积木堆参数）归哪个口。
 * @param {!Array.<string>} types argumentTypes 的结果。
 * @param {number} index 参数序号。
 * @return {number} 那个口的参数序号；一个口都没有时是 -1。
 */
Blockly.ScratchBlocks.ProcedureUtils.branchArgumentOwner = function(types,
    index) {
  for (var i = index + 1; i < types.length; i++) {
    if (types[i] == 'c') {
      return i;
    }
  }
  for (var j = index - 1; j >= 0; j--) {
    if (types[j] == 'c') {
      return j;
    }
  }
  return -1;
};

/**
 * 第 branch 个参数（一个口）有哪几个积木堆参数。
 * @param {!Array.<string>} types argumentTypes 的结果。
 * @param {number} branch 口的参数序号。
 * @return {!Array.<number>} 那几个积木堆参数的序号，按出现顺序。
 */
Blockly.ScratchBlocks.ProcedureUtils.branchArgumentsOf = function(types,
    branch) {
  var out = [];
  for (var i = 0; i < types.length; i++) {
    if (types[i] == 'p' &&
        Blockly.ScratchBlocks.ProcedureUtils.branchArgumentOwner(types, i) ==
        branch) {
      out.push(i);
    }
  }
  return out;
};

/**
 * 造一颗积木堆参数椭圆（影子）。
 * @param {!Blockly.Workspace} workspace 放在哪个工作区。
 * @param {string} blockType 哪一型：椭圆，或者声明块上能改名的那一种。
 * @param {string} id 参数 id。
 * @param {string} name 参数名。
 * @param {boolean} render 要不要马上画出来。
 * @return {!Blockly.Block} 新造的积木。
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.newBranchArgument_ = function(workspace,
    blockType, id, name, render) {
  Blockly.Events.disable();
  try {
    var newBlock = workspace.newBlock(blockType);
    if (blockType == Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE) {
      newBlock.setFieldValue(name, 'TEXT');
    } else {
      newBlock.paramId_ = id;
      newBlock.setFieldValue(name, 'VALUE');
    }
    newBlock.setShadow(true);
    if (render) {
      newBlock.initSvg();
      newBlock.render(false);
    }
  } finally {
    Blockly.Events.enable();
  }
  if (Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
  }
  return newBlock;
};

/**
 * 调用块上第 index 个参数叫什么（积木堆参数那颗椭圆要写名字）。
 *
 * 交过来的 mutation 里有名字就用它；没有就去找这块积木的原型块。都找不到返回 null，
 * 那时椭圆保持原来写的名字。
 * @param {number} index 参数序号。
 * @return {?string} 名字。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.callerArgumentName_ = function(index) {
  if (this.argumentNames_ && typeof this.argumentNames_[index] == 'string') {
    return this.argumentNames_[index];
  }
  var ws = this.workspace;
  if (ws && ws.isFlyout && ws.targetWorkspace) {
    ws = ws.targetWorkspace;
  }
  var proto = ws && Blockly.Procedures.getPrototypeBlock ?
      Blockly.Procedures.getPrototypeBlock(this.procCode_, ws) : null;
  if (proto && proto.argumentIds_ && proto.displayNames_) {
    var at = proto.argumentIds_.indexOf(this.argumentIds_[index]);
    if (at != -1 && typeof proto.displayNames_[at] == 'string') {
      return proto.displayNames_[at];
    }
  }
  return null;
};

/**
 * 调用块的口里，拖进去用的那些积木堆参数椭圆跟上现在的名字和颜色。
 *
 * 改了定义之后调用块重建一遍（domToMutation），它上面那几颗影子椭圆已经换好了；身体里
 * 拖出来的那些是用户的积木，名字还是旧的。按参数 id 找，所以只动属于这块积木的。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.refreshBodyArguments_ = function() {
  var types = Blockly.ScratchBlocks.ProcedureUtils.argumentTypes(this.procCode_);
  if (types.indexOf('p') == -1 || !this.argumentNames_) {
    return;
  }
  var names = {};
  for (var i = 0; i < types.length; i++) {
    if (types[i] == 'p' && typeof this.argumentNames_[i] == 'string') {
      names[this.argumentIds_[i]] = this.argumentNames_[i];
    }
  }
  for (var j = 0, input; input = this.inputList[j]; j++) {
    var body = input.type == Blockly.NEXT_STATEMENT && input.connection &&
        input.connection.targetBlock();
    if (!body) {
      continue;
    }
    var blocks = body.getDescendants(false);
    for (var k = 0, block; block = blocks[k]; k++) {
      if (block.type != Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE ||
          block.isShadow() || !(block.paramId_ in names)) {
        continue;
      }
      if (block.getFieldValue('VALUE') != names[block.paramId_]) {
        block.setFieldValue(names[block.paramId_], 'VALUE');
      }
      if (block.refreshStackColour_) {
        block.refreshStackColour_();
      }
    }
  }
};

/**
 * Delete all shadow blocks in the given map.
 * @param {!Object.<string, Blockly.Block>} connectionMap An object mapping
 *     argument IDs to the blocks that were connected to those IDs at the
 *     beginning of the mutation.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.deleteShadows_ = function(connectionMap) {
  // Get rid of all of the old shadow blocks if they aren't connected.
  if (connectionMap) {
    for (var id in connectionMap) {
      var saveInfo = connectionMap[id];
      if (saveInfo) {
        var block = saveInfo['block'];
        if (block && block.isShadow()) {
          block.dispose();
          connectionMap[id] = null;
          // At this point we know which shadow DOMs are about to be orphaned in
          // the VM.  What do we do with that information?
        }
      }
    }
  }
};
// End of shared code.

/**
 * Add a label field with the given text to a procedures_call or
 * procedures_prototype block.
 * @param {string} text The label text.
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.addLabelField_ = function(text) {
  this.appendDummyInput().appendField(text);
};

/**
 * Add a label editor with the given text to a procedures_declaration
 * block.  Editing the text in the label editor updates the text of the
 * corresponding label fields on function calls.
 * @param {string} text The label text.
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.addLabelEditor_ = function(text) {
  if (text) {
    this.appendDummyInput(Blockly.utils.genUid()).
        appendField(new Blockly.FieldTextInputRemovable(text));
  }
};

/**
 * The fixed list of choices the argument at the given index offers, if it is a
 * menu rather than a plain input.
 * @param {number} index The index of the argument.
 * @return {Array.<string>} The choices, or null if this argument is not a menu.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.argumentMenuOptions_ = function(index) {
  var options = this.argumentOptions_ && this.argumentOptions_[index];
  return Array.isArray(options) && options.length ? options : null;
};

/**
 * Whether the argument at the given index takes a colour (a colour picker).
 * @param {number} index The index of the argument.
 * @return {boolean} True for a colour argument.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.argumentIsColour_ = function(index) {
  var options = this.argumentOptions_ && this.argumentOptions_[index];
  return !!options && !Array.isArray(options) && options['type'] == 'colour';
};

/**
 * Which shadow block belongs in the argument at the given index.
 * @param {string} type One of 'b' (boolean), 's' (string) or 'n' (number).
 * @param {number} index The index of the argument.
 * @return {string} The block type, or the empty string for an argument that
 *     takes no shadow at all (a boolean).
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.shadowTypeForArgument_ = function(type,
    index) {
  if (type == 'b') {
    return '';
  }
  if (this.argumentMenuOptions_(index)) {
    return 'procedures_dropdown_arg';
  }
  if (this.argumentIsColour_(index)) {
    return 'colour_picker';
  }
  return type == 'n' ? 'math_number' : 'text';
};

/**
 * Build a DOM node representing a shadow block of the given type.
 * @param {string} type One of 's' (string) or 'n' (number).
 * @param {number=} opt_index The index of the argument, which decides whether
 *     it is a menu.  Treated as a plain input when not given.
 * @return {!Element} The DOM node representing the new shadow block.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.buildShadowDom_ = function(type,
    opt_index) {
  var shadowDom = goog.dom.createDom('shadow');
  var menu = typeof opt_index == 'number' ?
      this.argumentMenuOptions_(opt_index) : null;
  var colour = !menu && typeof opt_index == 'number' &&
      this.argumentIsColour_(opt_index);
  if (menu) {
    var shadowType = 'procedures_dropdown_arg';
    var fieldName = 'VALUE';
    var fieldValue = menu[0];
  } else if (colour) {
    var shadowType = 'colour_picker';
    var fieldName = 'COLOUR';
    var fieldValue = Blockly.ScratchBlocks.ProcedureUtils.COLOUR_ARGUMENT_DEFAULT;
  } else if (type == 'n') {
    var shadowType = 'math_number';
    var fieldName = 'NUM';
    var fieldValue = '1';
  } else {
    var shadowType = 'text';
    var fieldName = 'TEXT';
    var fieldValue = '';
  }
  shadowDom.setAttribute('type', shadowType);
  var fieldDom = goog.dom.createDom('field', null, fieldValue);
  fieldDom.setAttribute('name', fieldName);
  shadowDom.appendChild(fieldDom);
  return shadowDom;
};

/**
 * Create a new shadow block and attach it to the given input.
 * @param {!Blockly.Input} input The value input to attach a block to.
 * @param {string} argumentType One of 'b' (boolean), 's' (string) or
 *     'n' (number).
 * @param {number=} opt_index The index of the argument, which decides whether
 *     it is a menu.  Treated as a plain input when not given.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.attachShadow_ = function(input,
    argumentType, opt_index) {
  if (argumentType == 'n' || argumentType == 's') {
    var menu = typeof opt_index == 'number' ?
        this.argumentMenuOptions_(opt_index) : null;
    var colour = !menu && typeof opt_index == 'number' &&
        this.argumentIsColour_(opt_index);
    var blockType = menu ? 'procedures_dropdown_arg' :
        (colour ? 'colour_picker' :
            (argumentType == 'n' ? 'math_number' : 'text'));
    Blockly.Events.disable();
    try {
      var newBlock = this.workspace.newBlock(blockType);
      if (menu) {
        newBlock.setFieldValue(menu[0], 'VALUE');
      } else if (colour) {
        newBlock.setFieldValue(
            Blockly.ScratchBlocks.ProcedureUtils.COLOUR_ARGUMENT_DEFAULT,
            'COLOUR');
      } else if (argumentType == 'n') {
        newBlock.setFieldValue('1', 'NUM');
      } else {
        newBlock.setFieldValue('', 'TEXT');
      }
      newBlock.setShadow(true);
      if (!this.isInsertionMarker()) {
        newBlock.initSvg();
        newBlock.render(false);
      }
    } finally {
      Blockly.Events.enable();
    }
    if (Blockly.Events.isEnabled()) {
      Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
    }
    newBlock.outputConnection.connect(input.connection);
  }
};

/**
 * Create a new argument reporter block.
 * @param {string} argumentType One of 'b' (boolean), 's' (string) or
 *     'n' (number).
 * @param {string} displayName The name of the argument as provided by the
 *     user, which becomes the text of the label on the argument reporter block.
 * @return {!Blockly.BlockSvg} The newly created argument reporter block.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.createArgumentReporter_ = function(
    argumentType, displayName) {
  if (argumentType == 'n' || argumentType == 's') {
    var blockType = 'argument_reporter_string_number';
  } else {
    var blockType = 'argument_reporter_boolean';
  }
  Blockly.Events.disable();
  try {
    var newBlock = this.workspace.newBlock(blockType);
    newBlock.setShadow(true);
    newBlock.setFieldValue(displayName, 'VALUE');
    if (!this.isInsertionMarker()) {
      newBlock.initSvg();
      newBlock.render(false);
    }
  } finally {
    Blockly.Events.enable();
  }
  if (Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
  }
  return newBlock;
};

/**
 * Populate the argument by attaching the correct child block or shadow to the
 * given input.
 * @param {string} type One of 'b' (boolean), 's' (string) or 'n' (number).
 * @param {number} index The index of this argument into the argument id array.
 * @param {!Object.<string, {shadow: Element, block: Blockly.Block}>}
 *     connectionMap An object mapping argument IDs to blocks and shadow DOMs.
 * @param {string} id The ID of the input to populate.
 * @param {!Blockly.Input} input The newly created input to populate.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnCaller_ = function(type,
    index, connectionMap, id, input) {
  if (type == 'p') {
    // 积木堆参数：一颗影子椭圆，拖它复制一块。原来那颗接回去、换上现在的名字。
    var name = Blockly.ScratchBlocks.ProcedureUtils.callerArgumentName_.call(
        this, index);
    var kept = connectionMap && connectionMap[id];
    var keptBlock = kept && kept['block'];
    if (keptBlock && keptBlock.isShadow() &&
        keptBlock.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE) {
      connectionMap[id] = null;
      keptBlock.paramId_ = id;
      if (name !== null && keptBlock.getFieldValue('VALUE') != name) {
        keptBlock.setFieldValue(name, 'VALUE');
      }
      keptBlock.outputConnection.connect(input.connection);
    } else if (keptBlock && !keptBlock.isShadow()) {
      // 用户自己塞了一块积木进来：还给它，椭圆留作影子，那块拿走了它会回来。
      connectionMap[id] = null;
      keptBlock.outputConnection.connect(input.connection);
      if (kept['shadow']) {
        input.connection.setShadowDom(kept['shadow']);
      }
    } else if (this.generateShadows_) {
      var oval = Blockly.ScratchBlocks.ProcedureUtils.newBranchArgument_(
          this.workspace, Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE, id,
          name || '', !this.isInsertionMarker());
      oval.outputConnection.connect(input.connection);
    }
    return;
  }
  if (type == 'c') {
    // 身体：用户自己塞进来的那段积木，原样接回去。这个口从来不生成影子 ——
    // 空着的 C 口就是空的，和内置的 `重复执行` 一样。
    var carried = connectionMap && connectionMap[input.name];
    var carriedBlock = carried && carried['block'];
    if (carriedBlock && carriedBlock.previousConnection) {
      connectionMap[input.name] = null;
      carriedBlock.previousConnection.connect(input.connection);
    }
    return;
  }
  var oldBlock = null;
  var oldShadow = null;
  if (connectionMap && (id in connectionMap)) {
    var saveInfo = connectionMap[id];
    oldBlock = saveInfo['block'];
    oldShadow = saveInfo['shadow'];
  }

  // An argument that has just become a menu -- or stopped being one -- keeps
  // its input but not its old shadow, because the shadow is a different block
  // now.  Whatever the user dragged in themselves is theirs, and stays.
  var wantedShadow = this.shadowTypeForArgument_(type, index);
  var replacedShadow = false;
  if (oldBlock && oldBlock.isShadow() && oldBlock.type != wantedShadow) {
    // Left in the connection map so deleteShadows_ disposes of it.
    oldBlock = null;
    oldShadow = null;
    replacedShadow = true;
  }
  if (oldShadow && oldShadow.getAttribute('type') != wantedShadow) {
    oldShadow = null;
  }

  // 参数改型（如文本/颜色 -> 布尔）后旧块可能不再兼容新槽的类型检查：不兼容则不强行连接（#664）。
  if (oldBlock && oldBlock.outputConnection &&
      !input.connection.checkType_(oldBlock.outputConnection)) {
    if (oldBlock.isShadow()) {
      oldBlock = null;
      oldShadow = null;
      replacedShadow = true;
    } else {
      connectionMap[input.name] = null;
      oldBlock = null;
      replacedShadow = true;
    }
  }

  if (connectionMap && oldBlock) {
    // Reattach the old block and shadow DOM.
    connectionMap[input.name] = null;
    oldBlock.outputConnection.connect(input.connection);
    if (type != 'b' && this.generateShadows_) {
      var shadowDom = oldShadow || this.buildShadowDom_(type, index);
      input.connection.setShadowDom(shadowDom);
    }
  } else if (this.generateShadows_ || replacedShadow) {
    this.attachShadow_(input, type, index);
  }
};

/**
 * Populate the argument by attaching the correct argument reporter to the given
 * input.
 * @param {string} type One of 'b' (boolean), 's' (string) or 'n' (number).
 * @param {number} index The index of this argument into the argument ID and
 *     argument display name arrays.
 * @param {!Object.<string, {shadow: Element, block: Blockly.Block}>}
 *     connectionMap An object mapping argument IDs to blocks and shadow DOMs.
 * @param {string} id The ID of the input to populate.
 * @param {!Blockly.Input} input The newly created input to populate.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnPrototype_ = function(
    type, index, connectionMap, id, input) {
  if (type == 'p') {
    // 原型块上的积木堆参数：一颗和调用块上一样的椭圆，只给人看（拖不出来，见
    // scratchBlocksUtils.isDuplicateOnDragShadow）。
    var kept = connectionMap && connectionMap[id];
    var keptBlock = kept && kept['block'];
    var oval;
    if (keptBlock && keptBlock.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE) {
      oval = keptBlock;
      oval.paramId_ = id;
      oval.setFieldValue(this.displayNames_[index], 'VALUE');
      connectionMap[id] = null;
    } else {
      oval = Blockly.ScratchBlocks.ProcedureUtils.newBranchArgument_(
          this.workspace, Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE, id,
          this.displayNames_[index], !this.isInsertionMarker());
    }
    input.connection.connect(oval.outputConnection);
    return;
  }
  if (type == 'c') {
    // 原型块的 C 口里躺着一块 `执行 (身体)` 影子。它是用户拿到这块积木的地方：
    // 拖出来是复制一块，和参数椭圆的行为一致（见 gesture.js 的 duplicateOnDrag）。
    var held = connectionMap && connectionMap[input.name];
    var heldBlock = held && held['block'];
    var runner;
    if (heldBlock && heldBlock.type == Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE) {
      runner = heldBlock;
      runner.setFieldValue(this.displayNames_[index], 'VALUE');
      connectionMap[input.name] = null;
    } else {
      runner = this.createBranchRunner_(this.displayNames_[index]);
    }
    // 这个口有积木堆参数时，样板上的「执行」也带着它们的格子，拖出来就能填。
    Blockly.ScratchBlocks.ProcedureUtils.setRunnerArguments_(runner,
        Blockly.ScratchBlocks.ProcedureUtils.runnerArgumentsFor_.call(this,
            index));
    input.connection.connect(runner.previousConnection);
    /*
     * 给这个口记一份影子 DOM。
     *
     * 口里那块「执行 (…)」是用户拿到这块积木的地方，空掉就没法再拿了。挂上之后，不管
     * 它是怎么没的（拖走、被别的积木顶掉再撤走），积木库都会自己再长一块回来 ——
     * respawnShadow_ 就是干这个的。重建时 disconnectOldBlocks_ 会先把它摘掉，不打架。
     */
    var shadowDom = Blockly.Xml.blockToDom(runner);
    shadowDom.removeAttribute('id');
    input.connection.setShadowDom(shadowDom);
    return;
  }
  var oldBlock = null;
  if (connectionMap && (id in connectionMap)) {
    var saveInfo = connectionMap[id];
    oldBlock = saveInfo['block'];
  }

  var oldTypeMatches =
    Blockly.ScratchBlocks.ProcedureUtils.checkOldTypeMatches_(oldBlock, type);
  var displayName = this.displayNames_[index];

  // Decide which block to attach.
  if (connectionMap && oldBlock && oldTypeMatches) {
    // Update the text if needed. The old argument reporter is the same type,
    // and on the same input, but the argument's display name may have changed.
    var argumentReporter = oldBlock;
    argumentReporter.setFieldValue(displayName, 'VALUE');
    connectionMap[input.name] = null;
  } else {
    var argumentReporter = this.createArgumentReporter_(type, displayName);
  }

  // Attach the block.
  input.connection.connect(argumentReporter.outputConnection);
};

/**
 * 造一块 `执行 (身体)`。
 *
 * 和 createArgumentReporter_ 是一对：那个造参数椭圆，这个造身体。两者都是影子块，
 * 都躺在原型块上当「拖出来用」的样板。
 * @param {string} displayName 这个积木堆参数叫什么。
 * @param {string=} opt_blockType 造哪一种：不给就是工作区里那块名字写死的，
 *     声明块传 PROCEDURES_BRANCH_EDITOR_BLOCK_TYPE 换成名字能改的那块。
 * @return {!Blockly.BlockSvg} 新造的积木。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.createBranchRunner_ = function(
    displayName, opt_blockType) {
  Blockly.Events.disable();
  try {
    var newBlock = this.workspace.newBlock(
        opt_blockType || Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE);
    newBlock.setFieldValue(displayName, 'VALUE');
    newBlock.setShadow(true);
    if (!this.isInsertionMarker()) {
      newBlock.initSvg();
      newBlock.render(false);
    }
  } finally {
    Blockly.Events.enable();
  }
  if (Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
  }
  return newBlock;
};

/**
 * Populate the argument by attaching the correct argument editor to the given
 * input.
 * @param {string} type One of 'b' (boolean), 's' (string) or 'n' (number).
 * @param {number} index The index of this argument into the argument id and
 *     argument display name arrays.
 * @param {!Object.<string, {shadow: Element, block: Blockly.Block}>}
 *     connectionMap An object mapping argument IDs to blocks and shadow DOMs.
 * @param {string} id The ID of the input to populate.
 * @param {!Blockly.Input} input The newly created input to populate.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnDeclaration_ = function(
    type, index, connectionMap, id, input) {
  if (type == 'p') {
    // 积木堆参数在声明块上：一颗积木颜色的椭圆，名字能改能删 —— 看得出它和白色的输入格
    // 不是一回事。
    var kept = connectionMap && connectionMap[id];
    var keptBlock = kept && kept['block'];
    var editor;
    if (keptBlock &&
        keptBlock.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE) {
      editor = keptBlock;
      editor.setFieldValue(this.displayNames_[index], 'TEXT');
      connectionMap[id] = null;
    } else {
      editor = Blockly.ScratchBlocks.ProcedureUtils.newBranchArgument_(
          this.workspace, Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE,
          id, this.displayNames_[index], !this.isInsertionMarker());
    }
    input.connection.connect(editor.outputConnection);
    return;
  }
  if (type == 'c') {
    // 积木堆参数在声明块上也是一个 C 口，口里一块「执行 (…)」写着这一格的名字 ——
    // 和原型块上那块唯一的区别是名字这一格能改能删（procedures_branch_editor）。
    // updateDeclarationProcCode_ 就是从那一格读回名字的。
    var held = connectionMap && connectionMap[input.name];
    var heldBlock = held && held['block'];
    var editor;
    if (heldBlock &&
        heldBlock.type == Blockly.PROCEDURES_BRANCH_EDITOR_BLOCK_TYPE) {
      editor = heldBlock;
      editor.setFieldValue(this.displayNames_[index], 'VALUE');
      connectionMap[input.name] = null;
    } else {
      editor = this.createBranchRunner_(this.displayNames_[index],
          Blockly.PROCEDURES_BRANCH_EDITOR_BLOCK_TYPE);
    }
    input.connection.connect(editor.previousConnection);
    return;
  }

  var oldBlock = null;
  if (connectionMap && (id in connectionMap)) {
    var saveInfo = connectionMap[id];
    oldBlock = saveInfo['block'];
  }

  // TODO: This always returns false, because it checks for argument reporter
  // blocks instead of argument editor blocks.  Create a new version for argument
  // editors.
  var oldTypeMatches =
    Blockly.ScratchBlocks.ProcedureUtils.checkOldTypeMatches_(oldBlock, type);
  var displayName = this.displayNames_[index];

  // Decide which block to attach.
  if (oldBlock && oldTypeMatches) {
    var argumentEditor = oldBlock;
    oldBlock.setFieldValue(displayName, 'TEXT');
    connectionMap[input.name] = null;
  } else {
    var argumentEditor = this.createArgumentEditor_(type, displayName);
  }

  // Attach the block.
  input.connection.connect(argumentEditor.outputConnection);
};

/**
 * Check whether the type of the old block corresponds to the given argument
 * type.
 * @param {Blockly.BlockSvg} oldBlock The old block to check.
 * @param {string} type The argument type.  One of 'n', 'n', or 's'.
 * @return {boolean} True if the type matches, false otherwise.
 */
Blockly.ScratchBlocks.ProcedureUtils.checkOldTypeMatches_ = function(oldBlock,
    type) {
  if (!oldBlock) {
    return false;
  }
  if ((type == 'n' || type == 's') &&
      oldBlock.type == 'argument_reporter_string_number') {
    return true;
  }
  if (type == 'b' && oldBlock.type == 'argument_reporter_boolean') {
    return true;
  }
  return false;
};

/**
 * Create an argument editor.
 * An argument editor is a shadow block with a single text field, which is used
 * to set the display name of the argument.
 * @param {string} argumentType One of 'b' (boolean), 's' (string) or
 *     'n' (number).
 * @param {string} displayName The display name  of this argument, which is the
 *     text of the field on the shadow block.
 * @return {!Blockly.BlockSvg} The newly created argument editor block.
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.createArgumentEditor_ = function(
    argumentType, displayName) {
  Blockly.Events.disable();
  try {
    if (argumentType == 'n' || argumentType == 's') {
      var newBlock = this.workspace.newBlock('argument_editor_string_number');
    } else {
      var newBlock = this.workspace.newBlock('argument_editor_boolean');
    }
    newBlock.setFieldValue(displayName, 'TEXT');
    newBlock.setShadow(true);
    if (!this.isInsertionMarker()) {
      newBlock.initSvg();
      newBlock.render(false);
    }
  } finally {
    Blockly.Events.enable();
  }
  if (Blockly.Events.isEnabled()) {
    Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
  }
  return newBlock;
};

/**
 * Update the serializable information on the block based on the existing inputs
 * and their text.
 */
Blockly.ScratchBlocks.ProcedureUtils.updateDeclarationProcCode_ = function() {
  this.procCode_ = '';
  this.displayNames_ = [];
  this.argumentIds_ = [];
  for (var i = 0; i < this.inputList.length; i++) {
    if (i != 0) {
      this.procCode_ += ' ';
    }
    var input = this.inputList[i];
    if (input.type == Blockly.DUMMY_INPUT) {
      // 文字标签里的 % 要转义，否则会被当成参数占位符。
      this.procCode_ += input.fieldRow[0].getValue().replace(/%/g, '\\%');
    } else if (input.type == Blockly.INPUT_VALUE) {
      // Inspect the argument editor.
      var target = input.connection.targetBlock();
      this.displayNames_.push(target.getFieldValue('TEXT'));
      this.argumentIds_.push(input.name);
      if (target.type == 'argument_editor_boolean') {
        this.procCode_ += '%b';
      } else if (target.type ==
          Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE) {
        this.procCode_ += '%p';
      } else {
        this.procCode_ += '%s';
      }
    } else if (input.type == Blockly.NEXT_STATEMENT) {
      // 积木堆参数：一个 C 口。input 名是 SUBSTACK + 参数 id，名字写在口里那块
      // `执行 (…)` 上。
      var runner = input.connection.targetBlock();
      this.displayNames_.push(runner ? runner.getFieldValue('VALUE') : '');
      this.argumentIds_.push(
          input.name.substring(Blockly.PROCEDURES_BRANCH_INPUT_PREFIX.length));
      this.procCode_ += '%c';
    } else {
      throw new Error(
          'Unexpected input type on a procedure mutator root: ' + input.type);
    }
  }
};

/**
 * Focus on the last argument editor or label editor on the block.
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.focusLastEditor_ = function() {
  if (this.inputList.length > 0) {
    var newInput = this.inputList[this.inputList.length - 1];
    if (newInput.type == Blockly.DUMMY_INPUT) {
      newInput.fieldRow[0].showEditor_();
    } else if (newInput.type == Blockly.INPUT_VALUE) {
      // Inspect the argument editor.
      var target = newInput.connection.targetBlock();
      target.getField('TEXT').showEditor_();
    } else if (newInput.type == Blockly.NEXT_STATEMENT) {
      // 积木堆那一格：名字写在口里那块「执行 (…)」上。
      var runner = newInput.connection.targetBlock();
      if (runner && runner.getField('VALUE')) {
        runner.getField('VALUE').showEditor_();
      }
    }
  }
};

/**
 * Externally-visible function to add a label to the procedure declaration.
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.addLabelExternal = function() {
  Blockly.WidgetDiv.hide(true);
  this.procCode_ = this.procCode_ + ' ' + Blockly.Msg.PROCEDURES_LABEL_DEFAULT_NAME;
  this.updateDisplay_();
  this.focusLastEditor_();
};

/**
 * Externally-visible function to add a boolean argument to the procedure
 * declaration.
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.addBooleanExternal = function() {
  Blockly.WidgetDiv.hide(true);
  this.procCode_ = this.procCode_ + ' %b';
  this.displayNames_.push(
      this.freeDisplayName_(Blockly.Msg.PROCEDURES_BOOLEAN_DEFAULT_NAME));
  this.argumentIds_.push(Blockly.utils.genUid());
  this.argumentDefaults_.push('false');
  this.updateDisplay_();
  this.focusLastEditor_();
};

/**
 * Externally-visible function to add a string/number argument to the procedure
 * declaration.
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.addBranchExternal = function() {
  Blockly.WidgetDiv.hide(true);
  this.procCode_ = this.procCode_ + ' %c';
  var taken = {};
  for (var i = 0; i < this.displayNames_.length; i++) {
    taken[this.displayNames_[i]] = true;
  }
  // 一个口就叫「身体」；第二个起改叫「分支 N」，因为这时「身体」不再指得清。
  var name = Blockly.Msg.PROCEDURES_BRANCH_DEFAULT_NAME;
  var n = 2;
  while (taken[name]) {
    name = Blockly.Msg.PROCEDURES_BRANCH_NAME_N.replace('%1', String(n));
    n++;
  }
  this.displayNames_.push(name);
  this.argumentIds_.push(Blockly.utils.genUid());
  this.argumentDefaults_.push('');
  this.updateDisplay_();
  this.focusLastEditor_();
};

/**
 * Externally-visible function to add a string/number argument to the procedure
 * declaration.
 * @public
 */
/**
 * 一个还没被用掉的默认名字：先试 base，被占了就 base2、base3……
 *
 * 参数重名是做不出积木的（提交时会拦下来），所以新加的那一格不该一上来就撞车。
 * @param {string} base 头一个候选。
 * @return {string} 没被占的那个。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.freeDisplayName_ = function(base) {
  var taken = {};
  for (var i = 0; i < this.displayNames_.length; i++) {
    taken[this.displayNames_[i]] = true;
  }
  if (!taken[base]) {
    return base;
  }
  var n = 2;
  while (taken[base + n]) {
    n++;
  }
  return base + n;
};

/**
 * 给积木堆加一个参数（调用的人能把它拖进身体里用）。接在末尾，由编辑器挪到它该在的
 * 位置 —— 它归哪个口看它挨着谁（branchArgumentOwner）。
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.addBranchArgumentExternal = function() {
  Blockly.WidgetDiv.hide(true);
  this.procCode_ = this.procCode_ + ' %p';
  this.displayNames_.push(this.freeDisplayName_(
      Blockly.Msg.PROCEDURES_BRANCH_ARGUMENT_DEFAULT_NAME));
  this.argumentIds_.push(Blockly.utils.genUid());
  this.argumentDefaults_.push('');
  this.updateDisplay_();
  this.focusLastEditor_();
};

Blockly.ScratchBlocks.ProcedureUtils.addStringNumberExternal = function() {
  Blockly.WidgetDiv.hide(true);
  this.procCode_ = this.procCode_ + ' %s';
  this.displayNames_.push(
      this.freeDisplayName_(Blockly.Msg.PROCEDURES_STRING_DEFAULT_NAME));
  this.argumentIds_.push(Blockly.utils.genUid());
  this.argumentDefaults_.push('');
  this.updateDisplay_();
  this.focusLastEditor_();
};

/**
 * Externally-visible function to get the warp on procedure declaration.
 * @return {boolean} The value of the warp_ property.
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.getWarp = function() {
  return this.warp_;
};

/**
 * Externally-visible function to set the warp on procedure declaration.
 * @param {boolean} warp The value of the warp_ property.
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.setWarp = function(warp) {
  this.warp_ = warp;
};

/**
 * Callback to remove a field, only for the declaration block.
 * @param {Blockly.Field} field The field being removed.
 * @public
 */
/**
 * 这一格能不能删。和 removeFieldCallback 里那两条放行条件一字不差。
 *
 * 用来决定编辑这一格时画不画那个垃圾桶 —— 名字那一格删不掉，就不该给它一个按了
 * 没反应的按钮。
 * @param {!Blockly.Field} field 正在编辑的那一格。
 * @return {boolean} 能删就是 true。
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.canRemoveField = function(field) {
  if (this.inputList.length === 1) {
    return false;
  }
  for (var n = 0; n < this.inputList.length; n++) {
    var input = this.inputList[n];
    if (input.connection) {
      continue;
    }
    for (var j = 0; j < input.fieldRow.length; j++) {
      if (input.fieldRow[j] == field) {
        // 第一格是名字，删不掉。
        return n !== 0;
      }
    }
  }
  return true;
};

Blockly.ScratchBlocks.ProcedureUtils.removeFieldCallback = function(field) {
  // Do not delete if there is only one input
  if (this.inputList.length === 1) {
    return;
  }
  var inputNameToRemove = null;
  var isFirst = false;
  for (var n = 0; n < this.inputList.length; n++) {
    var input = this.inputList[n];
    if (input.connection) {
      var target = input.connection.targetBlock();
      if (target.getField(field.name) == field) {
        inputNameToRemove = input.name;
      }
    } else {
      for (var j = 0; j < input.fieldRow.length; j++) {
        if (input.fieldRow[j] == field) {
          inputNameToRemove = input.name;
          isFirst = n === 0;
        }
      }
    }
  }
  if (isFirst) {
    // Do not delete first field if it is a label
    return;
  }
  if (inputNameToRemove) {
    Blockly.WidgetDiv.hide(true);
    this.removeInput(inputNameToRemove);
    // 最后一个口删掉了，积木堆参数就没有口可归了，一起摘掉。
    var hasBranch = false;
    var orphans = [];
    for (var k = 0; k < this.inputList.length; k++) {
      var left = this.inputList[k];
      if (left.type == Blockly.NEXT_STATEMENT) {
        hasBranch = true;
      }
      var held = left.connection && left.connection.targetBlock();
      if (held && held.type == Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE) {
        orphans.push(left.name);
      }
    }
    if (!hasBranch) {
      for (var o = 0; o < orphans.length; o++) {
        this.removeInput(orphans[o]);
      }
    }
    this.onChangeFn();
    this.updateDisplay_();
  }
};

/**
 * Callback to pass removeField up to the declaration block from arguments.
 * @param {Blockly.Field} field The field being removed.
 * @public
 */
Blockly.ScratchBlocks.ProcedureUtils.removeArgumentCallback_ = function(
    field) {
  if (this.parentBlock_ && this.parentBlock_.removeFieldCallback) {
    this.parentBlock_.removeFieldCallback(field);
  }
};

/**
 * Update argument reporter field values after an edit to the prototype mutation
 * using previous argument ids and names.
 * Because the argument reporters only store names and not which argument ids they
 * are linked to, it would not be safe to update all argument reporters on the workspace
 * since they may be argument reporters with the same name from a different procedure.
 * Until there is a more explicit way of identifying argument reporter blocks using ids,
 * be conservative and only update argument reporters that are used in the
 * stack below the prototype, ie the definition.
 * @param {!Array<string>} prevArgIds The previous ordering of argument ids.
 * @param {!Array<string>} prevDisplayNames The previous argument names.
 * @this Blockly.Block
 */
/**
 * 第 index 个参数（一个口）的「执行」该带哪几格：[{id, name}]。
 * @param {number} index 口的参数序号。
 * @return {!Array.<{id: string, name: string}>} 按出现顺序。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.runnerArgumentsFor_ = function(index) {
  var types = Blockly.ScratchBlocks.ProcedureUtils.argumentTypes(this.procCode_);
  var owned = Blockly.ScratchBlocks.ProcedureUtils.branchArgumentsOf(types,
      index);
  var out = [];
  for (var i = 0; i < owned.length; i++) {
    out.push({id: this.argumentIds_[owned[i]],
      name: this.displayNames_[owned[i]]});
  }
  return out;
};

/**
 * 让一块「执行 (…)」带上这几格（积木堆参数）。格子里已经填的东西按参数 id 跟过去。
 * @param {!Blockly.Block} runner 那块「执行」。
 * @param {!Array.<{id: string, name: string}>} args 要带的格子。
 * @return {boolean} 真的变了就是 true。
 * @private
 */
Blockly.ScratchBlocks.ProcedureUtils.setRunnerArguments_ = function(runner,
    args) {
  var ids = [];
  var names = [];
  for (var i = 0; i < args.length; i++) {
    ids.push(args[i].id);
    names.push(args[i].name);
  }
  if (JSON.stringify(ids) == JSON.stringify(runner.branchArgIds_ || []) &&
      JSON.stringify(names) == JSON.stringify(runner.branchArgNames_ || [])) {
    return false;
  }
  var dom = document.createElement('mutation');
  dom.setAttribute('argumentids', JSON.stringify(ids));
  dom.setAttribute('argumentnames', JSON.stringify(names));
  dom.setAttribute('generateshadows', 'true');
  runner.domToMutation(dom);
  return true;
};

/**
 * 原型改了之后，定义里的每一块「执行 (…)」跟着换格子：加了积木堆参数就多一格，删了就少一格，
 * 改名就换字。按参数 id 对，所以填好的值不会跟错格子。
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.updateBranchRunners_ = function() {
  var definitionBlock = this.getParent();
  if (!definitionBlock) {
    return;
  }
  var types = Blockly.ScratchBlocks.ProcedureUtils.argumentTypes(this.procCode_);
  var blocks = definitionBlock.getDescendants(false);
  for (var i = 0, block; block = blocks[i]; i++) {
    if (block.type != Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE || block.isShadow()) {
      continue;
    }
    var at = -1;
    for (var j = 0; j < types.length; j++) {
      if (types[j] == 'c' &&
          this.displayNames_[j] == block.getFieldValue('VALUE')) {
        at = j;
        break;
      }
    }
    var args = at == -1 ? [] :
        Blockly.ScratchBlocks.ProcedureUtils.runnerArgumentsFor_.call(this, at);
    var oldDom = block.mutationToDom();
    var oldText = oldDom ? Blockly.Xml.domToText(oldDom) : '';
    if (!Blockly.ScratchBlocks.ProcedureUtils.setRunnerArguments_(block, args)) {
      continue;
    }
    var newDom = block.mutationToDom();
    var newText = newDom ? Blockly.Xml.domToText(newDom) : '';
    if (oldText != newText && Blockly.Events.isEnabled()) {
      Blockly.Events.fire(new Blockly.Events.BlockChange(
          block, 'mutation', null, oldText, newText));
    }
  }
};

Blockly.ScratchBlocks.ProcedureUtils.updateArgumentReporterNames_ = function(prevArgIds, prevDisplayNames) {
  var nameChanges = [];
  var argReporters = [];
  var definitionBlock = this.getParent();
  if (!definitionBlock) return;

  // Create a list of argument reporters that are descendants of the definition stack (see above comment)
  var allBlocks = definitionBlock.getDescendants(false);
  for (var i = 0; i < allBlocks.length; i++) {
    var block = allBlocks[i];
    // `执行 (身体)` 一起算：积木堆参数改名时，定义里那几块也要跟着改，
    // 不然改完名字它就指着一个不存在的槽。
    if ((block.type === 'argument_reporter_string_number' ||
        block.type === 'argument_reporter_boolean' ||
        block.type === Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE) &&
        !block.isShadow()) { // Exclude arg reporters in the prototype block, which are shadows.
      argReporters.push(block);
    }
  }

  // Create a list of "name changes", including the new name and blocks matching the old name
  // Only search over the current set of argument ids, ignore args that have been removed
  for (var i = 0, id; id = this.argumentIds_[i]; i++) {
    // Find the previous index of this argument id. Could be -1 if it is newly added.
    var prevIndex = prevArgIds.indexOf(id);
    if (prevIndex == -1) continue; // Newly added argument, no corresponding previous argument to update.
    var prevName = prevDisplayNames[prevIndex];
    if (prevName != this.displayNames_[i]) {
      nameChanges.push({
        newName: this.displayNames_[i],
        blocks: argReporters.filter(function(block) {
          return block.getFieldValue('VALUE') == prevName;
        })
      });
    }
  }

  // Finally update the blocks for each name change.
  // Do this after creating the lists to avoid cycles of renaming.
  for (var j = 0, nameChange; nameChange = nameChanges[j]; j++) {
    for (var k = 0, block; block = nameChange.blocks[k]; k++) {
      block.setFieldValue(nameChange.newName, 'VALUE');
    }
  }
};

/**
 * Give the block the shape its return type asks for.
 * @param {boolean} isReporter Whether the procedure returns anything at all.
 * @param {string=} opt_returnType Which shape it returns in: one of the
 *     RETURN_* constants.  A reporter is round when this is not given.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.setIsReporter = function(isReporter,
    opt_returnType) {
  this.setInputsInline(true);
  this.isReporter_ = isReporter;
  this.returnType_ = isReporter ?
      (opt_returnType == Blockly.ScratchBlocks.ProcedureUtils.RETURN_BOOLEAN ?
          Blockly.ScratchBlocks.ProcedureUtils.RETURN_BOOLEAN :
          Blockly.ScratchBlocks.ProcedureUtils.RETURN_STRING) :
      Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE;
  if (isReporter) {
    this.setPreviousStatement(false, null);
    this.setNextStatement(false, null);
    if (this.returnType_ ==
        Blockly.ScratchBlocks.ProcedureUtils.RETURN_BOOLEAN) {
      this.setOutputShape(Blockly.OUTPUT_SHAPE_HEXAGONAL);
      this.setOutput(true, 'Boolean');
    } else {
      this.setOutputShape(Blockly.OUTPUT_SHAPE_ROUND);
      this.setOutput(true, 'String');
    }
  } else {
    this.setPreviousStatement(true, null);
    this.setNextStatement(true, null);
    this.setOutputShape(null);
    this.setOutput(false, null);
  }
};

Blockly.ScratchBlocks.ProcedureUtils.getIsReporter = function() {
  return this.isReporter_;
};

Blockly.ScratchBlocks.ProcedureUtils.setIsGlobal = function(isGlobal) {
  this.isGlobal_ = isGlobal;
};

Blockly.ScratchBlocks.ProcedureUtils.getIsGlobal = function() {
  return this.isGlobal_;
};
Blockly.ScratchBlocks.ProcedureUtils.setTargetId = function(targetId) {
  this.targetId_ = targetId;
};

Blockly.ScratchBlocks.ProcedureUtils.getTargetId = function() {
  return this.targetId_;
};


Blockly.Blocks['procedures_definition'] = {
  /**
   * Block for defining a procedure with no return value.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.PROCEDURES_DEFINITION,
      "args0": [
        {
          "type": "input_statement",
          "name": "custom_block"
        }
      ],
      "extensions": ["colours_more", "shape_hat", "procedure_def_contextmenu"]
    });
    // 整条定义穿的颜色，由底下的原型块交过来（见 prototypeSetParent_）。
    this.stackColour_ = '';
  },
  setStackColour: Blockly.ScratchBlocks.ProcedureUtils.definitionSetStackColour_,
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.definitionRefreshStackColour_
};

Blockly.Blocks['procedures_call'] = {
  /**
   * Block for calling a procedure with no return value.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "extensions": ["colours_more", "shape_statement", "procedure_call_contextmenu"]
    });
    this.procCode_ = '';
    this.argumentIds_ = [];
    // 参数名，只有交过来的 mutation 带着时才有（见 callerDomToMutation），不存。
    this.argumentNames_ = null;
    this.warp_ = false;
    this.returnType_ = Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE;
    this.argumentOptions_ = [];
    // isGlobal_ 没有初值的话，mutationToDom 会写出 isglobal="undefined"，
    // 那串 XML 再读回来 JSON.parse 就抛；全局积木整条链都从这个属性上走。
    this.isGlobal_ = false;
    this.targetId_ = null;
    this.procColour_ = '';
    this.procCategory_ = '';
    this.procDescription_ = '';
  },
  // Appearance: colour, palette heading, tooltip.
  getAppearance: Blockly.ScratchBlocks.ProcedureUtils.getAppearance,
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_,
  // Shared.
  getProcCode: Blockly.ScratchBlocks.ProcedureUtils.getProcCode,
  removeAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.removeAllInputs_,
  disconnectOldBlocks_: Blockly.ScratchBlocks.ProcedureUtils.disconnectOldBlocks_,
  deleteShadows_: Blockly.ScratchBlocks.ProcedureUtils.deleteShadows_,
  createAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.createAllInputs_,
  updateDisplay_: Blockly.ScratchBlocks.ProcedureUtils.updateDisplay_,

  // Exist on all three blocks, but have different implementations.
  mutationToDom: Blockly.ScratchBlocks.ProcedureUtils.callerMutationToDom,
  domToMutation: Blockly.ScratchBlocks.ProcedureUtils.callerDomToMutation,
  populateArgument_: Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnCaller_,
  addProcedureLabel_: Blockly.ScratchBlocks.ProcedureUtils.addLabelField_,

  // Only exists on the external caller.
  attachShadow_: Blockly.ScratchBlocks.ProcedureUtils.attachShadow_,
  buildShadowDom_: Blockly.ScratchBlocks.ProcedureUtils.buildShadowDom_,
  argumentMenuOptions_: Blockly.ScratchBlocks.ProcedureUtils.argumentMenuOptions_,
  argumentIsColour_: Blockly.ScratchBlocks.ProcedureUtils.argumentIsColour_,
  shadowTypeForArgument_: Blockly.ScratchBlocks.ProcedureUtils.shadowTypeForArgument_
};

Blockly.Blocks['procedures_call_with_return'] = {
  /**
   * Block for calling a procedure with no return value.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "extensions": ["colours_more", "output_string", "procedure_call_contextmenu"]
    });
    this.procCode_ = '';
    this.argumentIds_ = [];
    this.argumentNames_ = null;
    this.warp_ = false;
    this.returnType_ = Blockly.ScratchBlocks.ProcedureUtils.RETURN_STRING;
    this.argumentOptions_ = [];
    // isGlobal_ 没有初值的话，mutationToDom 会写出 isglobal="undefined"，
    // 那串 XML 再读回来 JSON.parse 就抛；全局积木整条链都从这个属性上走。
    this.isGlobal_ = false;
    this.targetId_ = null;
    this.procColour_ = '';
    this.procCategory_ = '';
    this.procDescription_ = '';
  },
  // Appearance: colour, palette heading, tooltip.
  getAppearance: Blockly.ScratchBlocks.ProcedureUtils.getAppearance,
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_,
  // Round or hexagonal, decided by the mutation rather than by this definition.
  setCallerShape_: Blockly.ScratchBlocks.ProcedureUtils.setCallerShape_,
  // Shared.
  getProcCode: Blockly.ScratchBlocks.ProcedureUtils.getProcCode,
  removeAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.removeAllInputs_,
  disconnectOldBlocks_: Blockly.ScratchBlocks.ProcedureUtils.disconnectOldBlocks_,
  deleteShadows_: Blockly.ScratchBlocks.ProcedureUtils.deleteShadows_,
  createAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.createAllInputs_,
  updateDisplay_: Blockly.ScratchBlocks.ProcedureUtils.updateDisplay_,

  // Exist on all three blocks, but have different implementations.
  mutationToDom: Blockly.ScratchBlocks.ProcedureUtils.callerMutationToDom,
  domToMutation: Blockly.ScratchBlocks.ProcedureUtils.callerDomToMutation,
  populateArgument_: Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnCaller_,
  addProcedureLabel_: Blockly.ScratchBlocks.ProcedureUtils.addLabelField_,

  // Only exists on the external caller.
  attachShadow_: Blockly.ScratchBlocks.ProcedureUtils.attachShadow_,
  buildShadowDom_: Blockly.ScratchBlocks.ProcedureUtils.buildShadowDom_,
  argumentMenuOptions_: Blockly.ScratchBlocks.ProcedureUtils.argumentMenuOptions_,
  argumentIsColour_: Blockly.ScratchBlocks.ProcedureUtils.argumentIsColour_,
  shadowTypeForArgument_: Blockly.ScratchBlocks.ProcedureUtils.shadowTypeForArgument_
};

Blockly.Blocks['procedures_prototype'] = {
  /**
   * Block for calling a procedure with no return value, for rendering inside
   * define block.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "extensions": ["colours_more", "shape_statement"]
    });

    /* Data known about the procedure. */
    this.procCode_ = '';
    this.displayNames_ = [];
    this.argumentIds_ = [];
    this.argumentDefaults_ = [];
    this.warp_ = false;
    this.returnType_ = Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE;
    this.argumentOptions_ = [];
    // isGlobal_ 没有初值的话，mutationToDom 会写出 isglobal="undefined"，
    // 那串 XML 再读回来 JSON.parse 就抛；全局积木整条链都从这个属性上走。
    this.isGlobal_ = false;
    this.targetId_ = null;
    this.procColour_ = '';
    this.procCategory_ = '';
    this.procDescription_ = '';
  },
  // Appearance: colour, palette heading, tooltip.  The prototype also hands
  // its colour to the definition hat above it when it is plugged in.
  getAppearance: Blockly.ScratchBlocks.ProcedureUtils.getAppearance,
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_,
  setParent: Blockly.ScratchBlocks.ProcedureUtils.prototypeSetParent_,
  // Shared.
  getProcCode: Blockly.ScratchBlocks.ProcedureUtils.getProcCode,
  removeAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.removeAllInputs_,
  disconnectOldBlocks_: Blockly.ScratchBlocks.ProcedureUtils.disconnectOldBlocks_,
  deleteShadows_: Blockly.ScratchBlocks.ProcedureUtils.deleteShadows_,
  createAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.createAllInputs_,
  updateDisplay_: Blockly.ScratchBlocks.ProcedureUtils.updateDisplay_,

  // Exist on all three blocks, but have different implementations.
  mutationToDom: Blockly.ScratchBlocks.ProcedureUtils.definitionMutationToDom,
  domToMutation: Blockly.ScratchBlocks.ProcedureUtils.definitionDomToMutation,
  populateArgument_: Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnPrototype_,
  addProcedureLabel_: Blockly.ScratchBlocks.ProcedureUtils.addLabelField_,

  // Only exists on procedures_prototype.
  createArgumentReporter_: Blockly.ScratchBlocks.ProcedureUtils.createArgumentReporter_,
  createBranchRunner_: Blockly.ScratchBlocks.ProcedureUtils.createBranchRunner_,
  freeDisplayName_: Blockly.ScratchBlocks.ProcedureUtils.freeDisplayName_,
  updateArgumentReporterNames_: Blockly.ScratchBlocks.ProcedureUtils.updateArgumentReporterNames_,
  updateBranchRunners_: Blockly.ScratchBlocks.ProcedureUtils.updateBranchRunners_,
  setIsReporter: Blockly.ScratchBlocks.ProcedureUtils.setIsReporter,
  getIsReporter: Blockly.ScratchBlocks.ProcedureUtils.getIsReporter,
};

Blockly.Blocks['procedures_declaration'] = {
  /**
   * The root block in the procedure declaration editor.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "extensions": ["colours_more", "shape_statement"]
    });
    /* Data known about the procedure. */
    this.procCode_ = '';
    this.displayNames_ = [];
    this.argumentIds_ = [];
    this.argumentDefaults_ = [];
    this.warp_ = false;
    this.isReporter_ = false;
    this.isGlobal_ = false;
    this.targetId_ = '';
    this.returnType_ = Blockly.ScratchBlocks.ProcedureUtils.RETURN_NONE;
    this.argumentOptions_ = [];
    this.procColour_ = '';
    this.procCategory_ = '';
    this.procDescription_ = '';
  },
  // Appearance: colour, palette heading, tooltip.
  getAppearance: Blockly.ScratchBlocks.ProcedureUtils.getAppearance,
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.applyProcedureColour_,
  // Shared.
  getProcCode: Blockly.ScratchBlocks.ProcedureUtils.getProcCode,
  removeAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.removeAllInputs_,
  disconnectOldBlocks_: Blockly.ScratchBlocks.ProcedureUtils.disconnectOldBlocks_,
  deleteShadows_: Blockly.ScratchBlocks.ProcedureUtils.deleteShadows_,
  createAllInputs_: Blockly.ScratchBlocks.ProcedureUtils.createAllInputs_,
  updateDisplay_: Blockly.ScratchBlocks.ProcedureUtils.updateDisplay_,

  // Exist on all three blocks, but have different implementations.
  mutationToDom: Blockly.ScratchBlocks.ProcedureUtils.definitionMutationToDom,
  domToMutation: Blockly.ScratchBlocks.ProcedureUtils.definitionDomToMutation,
  populateArgument_: Blockly.ScratchBlocks.ProcedureUtils.populateArgumentOnDeclaration_,
  addProcedureLabel_: Blockly.ScratchBlocks.ProcedureUtils.addLabelEditor_,

  // Exist on declaration and arguments editors, with different implementations.
  removeFieldCallback: Blockly.ScratchBlocks.ProcedureUtils.removeFieldCallback,
  canRemoveField: Blockly.ScratchBlocks.ProcedureUtils.canRemoveField,

  // Only exist on procedures_declaration.
  createArgumentEditor_: Blockly.ScratchBlocks.ProcedureUtils.createArgumentEditor_,
  createBranchRunner_: Blockly.ScratchBlocks.ProcedureUtils.createBranchRunner_,
  focusLastEditor_: Blockly.ScratchBlocks.ProcedureUtils.focusLastEditor_,
  getWarp: Blockly.ScratchBlocks.ProcedureUtils.getWarp,
  setWarp: Blockly.ScratchBlocks.ProcedureUtils.setWarp,
  freeDisplayName_: Blockly.ScratchBlocks.ProcedureUtils.freeDisplayName_,
  addLabelExternal: Blockly.ScratchBlocks.ProcedureUtils.addLabelExternal,
  addBooleanExternal: Blockly.ScratchBlocks.ProcedureUtils.addBooleanExternal,
  addStringNumberExternal: Blockly.ScratchBlocks.ProcedureUtils.addStringNumberExternal,
  addBranchExternal: Blockly.ScratchBlocks.ProcedureUtils.addBranchExternal,
  addBranchArgumentExternal: Blockly.ScratchBlocks.ProcedureUtils.addBranchArgumentExternal,
  onChangeFn: Blockly.ScratchBlocks.ProcedureUtils.updateDeclarationProcCode_,
  setIsReporter: Blockly.ScratchBlocks.ProcedureUtils.setIsReporter,
  getIsReporter: Blockly.ScratchBlocks.ProcedureUtils.getIsReporter,

  setIsGlobal: Blockly.ScratchBlocks.ProcedureUtils.setIsGlobal,
  getIsGlobal: Blockly.ScratchBlocks.ProcedureUtils.getIsGlobal,
  setTargetId: Blockly.ScratchBlocks.ProcedureUtils.setTargetId,
  getTargetId: Blockly.ScratchBlocks.ProcedureUtils.setTargetId,
};

/**
 * 右键定义里的参数椭圆：换成这条定义的另一个同类参数。
 *
 * 和变量积木右键换变量是一个意思（data.js 的 CUSTOM_CONTEXT_MENU_GET_VARIABLE_MIXIN）：
 * 拖错了参数不用删掉重拖。只列同一条定义、同一种形状的参数 —— 椭圆按名字认参数，别的定义
 * 的名字在这里没有意义，圆的也塞不进六边形的位置。
 * @param {!Array} options List of menu options to add to.
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.switchArgumentMenu_ = function(options) {
  if (this.isInFlyout || this.isCollapsed() || !this.isEditable()) {
    return;
  }
  var root = this.getRootBlock();
  if (!root || root == this || root.type != Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
    return;
  }
  var slot = root.getInput('custom_block');
  var proto = slot && slot.connection && slot.connection.targetBlock();
  if (!proto) {
    return;
  }
  var block = this;
  var current = this.getFieldValue('VALUE');
  var seen = {};
  var choose = function(name) {
    return function() {
      block.setFieldValue(name, 'VALUE');
    };
  };
  for (var i = 0, input; input = proto.inputList[i]; i++) {
    var arg = input.type == Blockly.INPUT_VALUE && input.connection &&
        input.connection.targetBlock();
    if (!arg || arg.type != this.type) {
      continue;
    }
    var name = arg.getFieldValue('VALUE');
    if (!name || name == current || seen[name]) {
      continue;
    }
    seen[name] = true;
    // 和换变量那一串一样排到菜单最后（见编辑器的 contextMenuLayout）
    options.push({enabled: true, text: name, callback: choose(name), group: 'switch'});
  }
};

Blockly.Blocks['argument_reporter_boolean'] = {
  init: function() {
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_label_serializable",
          "name": "VALUE",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "output_boolean"]
    });
  },
  // 颜色跟着它所在的那条定义走（见 followStackColour_）。
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.followStackColour_,
  customContextMenu: Blockly.ScratchBlocks.ProcedureUtils.switchArgumentMenu_,
  // 重新计算的参数画虚线描边（见 applyLazyLook_）
  setParent: Blockly.ScratchBlocks.ProcedureUtils.argumentSetParent_
};

/**
 * 声明块 C 口里的「执行 (…)」：名字是一格可改可删的输入。
 *
 * 和上面那块 procedures_run_branch 是一对，关系同 argument_editor_* 之于
 * argument_reporter_*：对话框里编辑的是积木本身，所以那一格要能打字、能按 ✕ 删掉
 * 整个口；工作区里它只是一块要执行的积木，名字是死的。
 */
Blockly.Blocks[Blockly.PROCEDURES_BRANCH_EDITOR_BLOCK_TYPE] = {
  init: function() {
    // 它是影子，但不是一个白色输入格：名字写在它自己的身体颜色上，所以要白字。
    this.fieldsOnColouredBody_ = true;
    this.jsonInit({
      "message0": Blockly.Msg.PROCEDURES_RUN_BRANCH,
      "args0": [
        {
          "type": "field_input_removable",
          "name": "VALUE",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "shape_statement"]
    });
  },
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.followStackColour_,
  // 按 ✕ 时把整个 C 口从声明块上摘掉，和参数格一样。
  removeFieldCallback: Blockly.ScratchBlocks.ProcedureUtils.removeArgumentCallback_
};

Blockly.Blocks['argument_reporter_string_number'] = {
  init: function() {
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_label_serializable",
          "name": "VALUE",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "output_number", "output_string"]
    });
  },
  // 颜色跟着它所在的那条定义走（见 followStackColour_）。
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.followStackColour_,
  customContextMenu: Blockly.ScratchBlocks.ProcedureUtils.switchArgumentMenu_,
  // 重新计算的参数画虚线描边（见 applyLazyLook_）
  setParent: Blockly.ScratchBlocks.ProcedureUtils.argumentSetParent_
};

/**
 * 「执行 (身体)」—— 把调用者塞进 C 口的那段积木跑一遍。
 *
 * 它躺在原型块的 C 口里当样板，拖出来是复制一块（和参数椭圆一路）。名字里写的是
 * 积木堆参数的名字，运行时按这个名字找到这一次调用塞进来的那段积木。
 */
Blockly.Blocks[Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE] = {
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.PROCEDURES_RUN_BRANCH,
      "args0": [
        {
          "type": "field_label_serializable",
          "name": "VALUE",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "shape_statement"]
    });
    // 这个口的积木堆参数：每个一格输入，按参数 id 命名（见 updateRunnerInputs_）。
    this.branchArgIds_ = [];
    this.branchArgNames_ = [];
  },
  /**
   * 没有积木堆参数时不写 mutation：老作品里的「执行」一字不多。
   * @return {Element} XML storage element.
   * @this Blockly.Block
   */
  mutationToDom: function() {
    if (!this.branchArgIds_.length) {
      return null;
    }
    var container = document.createElement('mutation');
    container.setAttribute('argumentids', JSON.stringify(this.branchArgIds_));
    container.setAttribute('argumentnames', JSON.stringify(this.branchArgNames_));
    return container;
  },
  /**
   * @param {!Element} xmlElement XML storage element.
   * @this Blockly.Block
   */
  domToMutation: function(xmlElement) {
    var ids = [];
    var names = [];
    try {
      ids = JSON.parse(xmlElement.getAttribute('argumentids') || '[]');
      names = JSON.parse(xmlElement.getAttribute('argumentnames') || '[]');
    } catch (e) {
      ids = [];
      names = [];
    }
    Blockly.ScratchBlocks.ProcedureUtils.updateRunnerInputs_.call(this, ids,
        names, xmlElement.getAttribute('generateshadows') == 'true');
  },
  // XML 读入时，子输入在 setShadow 之前才装完；复制拖出时又会 setShadow(false)。
  // 只装字段的动态门禁，不把 editable=false 写进 XML 传给复制出来的真实执行块。
  setShadow: function(shadow) {
    Object.getPrototypeOf(this).setShadow.call(this, shadow);
    Blockly.ScratchBlocks.ProcedureUtils.guardRunnerTemplateInputs_.call(this);
  },
  // 颜色跟着它所在的那条定义走（见 followStackColour_）。
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.followStackColour_
};

/**
 * 原型口内的「执行」只是拖出真实执行块的样板，输入格不是定义的参数默认值。
 * 保留格子与参数 id，只禁止样板的文字编辑；字段门禁不序列化，拖出后自动恢复。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.guardRunnerTemplateInputs_ = function() {
  for (var i = 1; i < this.inputList.length; i++) {
    var input = this.inputList[i];
    var text = input.connection && input.connection.targetBlock();
    var field = text && text.isShadow() && text.type == 'text' &&
        text.getField('TEXT');
    if (!field || field.runnerTemplateGuard_) {
      continue;
    }
    field.runnerTemplateGuard_ = true;
    var editable = field.isCurrentlyEditable;
    var showEditor = field.showEditor_;
    // 每个字段记住自己的原方法，不能让循环里的 var 闭包互相覆盖。
    (function(guarded, wasEditable, wasShowEditor) {
      guarded.isCurrentlyEditable = function() {
        var owner = this.sourceBlock_ && this.sourceBlock_.getParent();
        var prototype = owner && owner.getParent();
        return wasEditable.call(this) && !(owner && owner.isShadow() &&
            owner.type == Blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE &&
            prototype && prototype.type == Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE);
      };
      guarded.showEditor_ = function() {
        if (this.isCurrentlyEditable()) {
          return wasShowEditor.apply(this, arguments);
        }
      };
    })(field, editable, showEditor);
  }
};

/**
 * 「执行 (…)」重建它的积木堆参数格子：「执行 身体 项目 [ ] 序号 [ ]」。
 *
 * 和自制积木自己的 updateDisplay_ 一个做法：先把格子里的东西按输入名（参数 id）拿下来，
 * 重建格子，再按 id 接回去。没了的那一格里用户自己的积木留在原处，影子扔掉。
 * @param {!Array.<string>} ids 参数 id。
 * @param {!Array.<string>} names 参数名，写在每一格前面。
 * @param {boolean} generateShadows 新的格子要不要放一个空的文字格。读作品时是 false，
 *     格子里的东西由作品自己带着。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.updateRunnerInputs_ = function(ids, names,
    generateShadows) {
  var wasRendered = this.rendered;
  this.rendered = false;
  var kept = {};
  // 第一格是「执行 (名字)」那一行，不动。
  while (this.inputList.length > 1) {
    var input = this.inputList[this.inputList.length - 1];
    if (input.connection) {
      var target = input.connection.targetBlock();
      kept[input.name] = {block: target, shadow: input.connection.getShadowDom()};
      input.connection.setShadowDom(null);
      if (target) {
        input.connection.disconnect();
      }
    }
    input.dispose();
    this.inputList.pop();
  }
  for (var i = 0; i < ids.length; i++) {
    var slot = this.appendValueInput(ids[i]);
    slot.appendField(String(names[i] == null ? '' : names[i]));
    var old = kept[ids[i]];
    delete kept[ids[i]];
    if (old && old.block) {
      old.block.outputConnection.connect(slot.connection);
      if (old.shadow) {
        slot.connection.setShadowDom(old.shadow);
      }
    } else if (generateShadows) {
      Blockly.Events.disable();
      try {
        var shadow = this.workspace.newBlock('text');
        shadow.setFieldValue('', 'TEXT');
        shadow.setShadow(true);
        if (wasRendered && !this.isInsertionMarker()) {
          shadow.initSvg();
          shadow.render(false);
        }
      } finally {
        Blockly.Events.enable();
      }
      if (Blockly.Events.isEnabled()) {
        Blockly.Events.fire(new Blockly.Events.BlockCreate(shadow));
      }
      shadow.outputConnection.connect(slot.connection);
    }
  }
  for (var id in kept) {
    if (kept[id].block && kept[id].block.isShadow()) {
      kept[id].block.dispose();
    }
  }
  this.branchArgIds_ = ids.slice();
  this.branchArgNames_ = names.slice();
  Blockly.ScratchBlocks.ProcedureUtils.guardRunnerTemplateInputs_.call(this);
  this.rendered = wasRendered;
  if (wasRendered && !this.isInsertionMarker()) {
    this.initSvg();
    this.render();
  }
};

/**
 * 积木堆参数椭圆该穿什么颜色：和扩展 C 型积木上那颗可拖参数（ccw_hat_parameter）一个画法，
 * 身体用这块自制积木的次色、描边用三级色。
 *
 * 影子（调用块、原型块上那颗）直接跟父积木走。拖进身体里的那颗按参数 id 找这块自制积木：
 * 先往上找包着它的调用块，找不到（单独摆着）再到工作区里找原型或调用块。
 * @private
 * @this Blockly.Block
 */
Blockly.ScratchBlocks.ProcedureUtils.branchArgumentColour_ = function() {
  if (this.isInsertionMarker()) {
    return;
  }
  var parent = this.getParent();
  if (this.isShadow()) {
    if (parent && this.inheritColourFromParent_) {
      this.inheritColourFromParent_(parent);
    }
    return;
  }
  var id = this.paramId_;
  var colour = null;
  for (var b = parent; b && id; b = b.getParent()) {
    if (b.argumentIds_ && b.argumentIds_.indexOf(id) != -1 &&
        typeof b.procColour_ == 'string') {
      colour = b.procColour_;
      break;
    }
  }
  if (colour === null && parent && !this.colourRetry_) {
    /*
     * 读作品、粘贴时积木是自下而上接起来的：接到父积木上的那一刻，父积木自己还没接到
     * 调用块上，往上找不到。等这一轮接完再找一次。
     */
    var block = this;
    this.colourRetry_ = true;
    setTimeout(function() {
      block.colourRetry_ = false;
      if (!block.isDisposed_ && block.workspace) {
        Blockly.ScratchBlocks.ProcedureUtils.branchArgumentColour_.call(block);
      }
    }, 0);
    return;
  }
  if (colour === null && id && this.workspace && this.workspace.getAllBlocks) {
    var all = this.workspace.getAllBlocks(false);
    for (var i = 0, other; other = all[i]; i++) {
      if (other.argumentIds_ && other.procCode_ !== undefined &&
          other.argumentIds_.indexOf(id) != -1 &&
          typeof other.procColour_ == 'string') {
        colour = other.procColour_;
        break;
      }
    }
  }
  var shades = Blockly.ScratchBlocks.ProcedureUtils.shadesFor_(colour || '');
  this.setColour(shades.secondary, shades.tertiary, shades.tertiary);
};

/**
 * 积木堆参数椭圆（见上面 BRANCH ARGUMENTS 那一节）。
 *
 * 名字写在一格标签里，按 mutation 上的参数 id 取值。调用块上那颗是影子，拖出来是同一型的
 * 普通积木，能放进任何圆槽。
 */
Blockly.Blocks[Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE] = {
  init: function() {
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_label_serializable",
          "name": "VALUE",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "output_number", "output_string"]
    });
    // 影子时跟着调用块 / 原型块的颜色走，和 ccw_hat_parameter 一样。
    this.inheritsParentColour_ = true;
    this.paramId_ = '';
  },
  /**
   * @return {!Element} XML storage element.
   * @this Blockly.Block
   */
  mutationToDom: function() {
    var container = document.createElement('mutation');
    container.setAttribute('paramid', this.paramId_ || '');
    return container;
  },
  /**
   * @param {!Element} xmlElement XML storage element.
   * @this Blockly.Block
   */
  domToMutation: function(xmlElement) {
    this.paramId_ = xmlElement.getAttribute('paramid') || '';
  },
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.branchArgumentColour_,
  /**
   * 接到别的积木上（或者拿下来）时重新认一次颜色。
   * @param {Blockly.Block} newParent New parent block.
   * @this Blockly.Block
   */
  setParent: function(newParent) {
    Object.getPrototypeOf(this).setParent.call(this, newParent);
    if (!this.isShadow()) {
      Blockly.ScratchBlocks.ProcedureUtils.branchArgumentColour_.call(this);
    }
  }
};

/**
 * 声明块上的积木堆参数：一颗积木颜色的椭圆，名字那一格能改、能按 ✕ 删掉。
 */
Blockly.Blocks[Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE] = {
  init: function() {
    // 字写在积木自己的颜色上，要白字（和声明块 C 口里那块「执行」一样）。
    this.fieldsOnColouredBody_ = true;
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_input_removable",
          "name": "TEXT",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "output_number", "output_string"]
    });
    this.inheritsParentColour_ = true;
  },
  removeFieldCallback: Blockly.ScratchBlocks.ProcedureUtils.removeArgumentCallback_
};

Blockly.Blocks['argument_editor_boolean'] = {
  init: function() {
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_input_removable",
          "name": "TEXT",
          "text": "foo"
        }
      ],
      "colour": Blockly.Colours.textField,
      "colourSecondary": Blockly.Colours.textField,
      "colourTertiary": Blockly.Colours.textField,
      "extensions": ["output_boolean"]
    });
  },
  // Exist on declaration and arguments editors, with different implementations.
  removeFieldCallback: Blockly.ScratchBlocks.ProcedureUtils.removeArgumentCallback_
};

Blockly.Blocks['argument_editor_string_number'] = {
  init: function() {
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_input_removable",
          "name": "TEXT",
          "text": "foo"
        }
      ],
      "colour": Blockly.Colours.textField,
      "colourSecondary": Blockly.Colours.textField,
      "colourTertiary": Blockly.Colours.textField,
      "extensions": ["output_number", "output_string"]
    });
  },
  // Exist on declaration and arguments editors, with different implementations.
  removeFieldCallback: Blockly.ScratchBlocks.ProcedureUtils.removeArgumentCallback_
};

/**
 * The menu that sits in a custom block's argument when that argument was given
 * a fixed list of choices.
 *
 * It is a shadow with one field and no inputs and no opcode of its own, which
 * is the shape the VM already treats as a constant -- so the chosen text is
 * simply what the argument is worth, and nothing had to be taught to run it.
 *
 * The choices are not stored here.  They belong to the procedure, and one list
 * shared by every call of it is the whole point, so the field asks the block it
 * is plugged into for them each time it opens.
 */
Blockly.Blocks['procedures_dropdown_arg'] = {
  init: function() {
    var block = this;
    var field = new Blockly.FieldDropdown(function() {
      return block.menuOptions_();
    });
    this.appendDummyInput().appendField(field, 'VALUE');
    this.setOutput(true, 'String');
    this.setOutputShape(Blockly.OUTPUT_SHAPE_ROUND);
    this.setColour(Blockly.Colours.more.secondary,
        Blockly.Colours.more.secondary, Blockly.Colours.more.tertiary);
  },

  // 颜色跟着它所在的那条定义走，深一档（见 followStackColourDark_）。
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.followStackColourDark_,

  /**
   * 插到一块积木上的那一刻取一次颜色。
   *
   * 这块积木是调用块自己造出来塞进输入里的，造的时候还没有父积木，问不到颜色；
   * 而它又不在任何「上了色的脚本」里，core 那条 stackColourMayHaveChanged_ 的路也
   * 走不到它。所以在这里补一次。
   * @param {Blockly.Block} newParent New parent block.
   * @this Blockly.Block
   */
  setParent: function(newParent) {
    Object.getPrototypeOf(this).setParent.call(this, newParent);
    if (!this.isInsertionMarker()) {
      this.refreshStackColour_();
    }
  },

  /**
   * The choices this menu offers, read off the call block it is plugged into.
   * @return {!Array.<!Array.<string>>} Option tuples for the dropdown.
   * @private
   * @this Blockly.Block
   */
  menuOptions_: function() {
    var parent = this.getParent();
    if (parent && parent.argumentIds_ && parent.argumentOptions_) {
      var input = parent.getInputWithBlock(this);
      var index = input ? parent.argumentIds_.indexOf(input.name) : -1;
      var options = index > -1 ? parent.argumentOptions_[index] : null;
      if (Array.isArray(options) && options.length) {
        var tuples = [];
        for (var i = 0; i < options.length; i++) {
          tuples.push([String(options[i]), String(options[i])]);
        }
        return tuples;
      }
    }
    // Asked before this block is plugged in -- which happens once, while it is
    // being built -- or after the list was emptied.  Offering what it already
    // holds keeps the value it was loaded with rather than replacing it.
    var current = this.getFieldValue('VALUE');
    current = current == null ? '' : String(current);
    return [[current, current]];
  }
};

Blockly.Blocks['procedures_return'] = {
  /**
   * return block
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.PROCEDURE_RETURN,
      "args0": [
        {
          "type": "input_value",
          "name": "RETURN",
        }
      ],
      "category": Blockly.Categories.more,
      "extensions": ["colours_more","shape_end"]
    });
  },
  // 颜色跟着它所在的那条定义走（见 followStackColour_）。
  refreshStackColour_: Blockly.ScratchBlocks.ProcedureUtils.followStackColour_
};

Blockly.Blocks['ccw_hat_parameter'] = {
  /**
   * hat 身上那颗参数椭圆，名字写在椭圆里。
   *
   * 是一块**标签**，不是一格输入框：这个名字是扩展定下的，运行时按它去 hat 的参数表
   * 里取值，改了就什么也取不到。写成输入框还有个更直接的后果 —— 按在字上是开始打字，
   * 于是这颗椭圆再也拖不出来了，而「从 hat 上把参数拖到脚本里用」本来就是它唯一的
   * 用法（见 scratchBlocksUtils.isDuplicateOnDragShadow）。
   *
   * 两种字段存盘长得一模一样（`<field name="VALUE">`），中间那一版存下的作品照常读。
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({ "message0": " %1",
      "args0": [
        {
          "type": "field_label_serializable",
          "name": "VALUE",
          "text": ""
        }
      ],
      "extensions": ["colours_more", "output_number", "output_string"]
    });
    /*
     * 颜色跟着 hat 走，不吃上面那个 colours_more 的粉。
     *
     * 这个气泡是 hat 身上的一块，不是插进去的一个值 —— 而 hat 属于哪个扩展、配什么
     * 色，只有运行时才知道。写死分类色的结果就是任何扩展的场景 hat 上都嵌着一块粉。
     * colours_more 留着当没爹时（积木栏里、刚拖出来那一下）的兜底色。
     */
    this.inheritsParentColour_ = true;
    this.hatColours_ = null;
  },
  /**
   * 跟色时把这一套颜色记下来：这颗椭圆从 hat 上拖出来变成独立积木后没有父积木了，
   * 颜色得跟着自己走，存盘重载后也要还原成扩展的颜色而不是兜底的粉。
   * @param {!Blockly.BlockSvg} parent hat 积木。
   * @this Blockly.Block
   */
  inheritColourFromParent_: function(parent) {
    this.hatColours_ = [parent.getColourSecondary(), parent.getColourTertiary(),
      parent.getColourTertiary()];
    this.setColour.apply(this, this.hatColours_);
  },
  mutationToDom: function() {
    if (!this.hatColours_) {
      return null;
    }
    var container = document.createElement('mutation');
    container.setAttribute('hatcolours', JSON.stringify(this.hatColours_));
    return container;
  },
  domToMutation: function(xmlElement) {
    var colours;
    try {
      colours = JSON.parse(xmlElement.getAttribute('hatcolours') || 'null');
    } catch (e) {
      return;
    }
    if (Array.isArray(colours) && colours.length === 3 && colours.every(function(c) {
      return /^#[0-9a-f]{6}$/i.test(c);
    })) {
      this.hatColours_ = colours;
      this.setColour.apply(this, colours);
    }
  }
};
// ------------------powered by ccw-----------------------
