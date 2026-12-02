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
 * @fileoverview Utility functions for handling procedures.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

/**
 * @name Blockly.Procedures
 * @namespace
 **/
goog.provide('Blockly.Procedures');

goog.require('Blockly.Blocks');
goog.require('Blockly.constants');
goog.require('Blockly.Events.BlockChange');
goog.require('Blockly.Field');
goog.require('Blockly.Names');
goog.require('Blockly.Workspace');


/**
 * Constant to separate procedure names from variables and generated functions
 * when running generators.
 * @deprecated Use Blockly.PROCEDURE_CATEGORY_NAME
 */
Blockly.Procedures.NAME_TYPE = Blockly.PROCEDURE_CATEGORY_NAME;

/**
 * Find all user-created procedure definitions in a workspace.
 * @param {!Blockly.Workspace} root Root workspace.
 * @return {!Array.<!Array.<!Array>>} Pair of arrays, the
 *     first contains procedures without return variables, the second with.
 *     Each procedure is defined by a three-element list of name, parameter
 *     list, and return value boolean.
 */
Blockly.Procedures.allProcedures = function(root) {
  var blocks = root.getAllBlocks();
  var proceduresReturn = [];
  var proceduresNoReturn = [];
  for (var i = 0; i < blocks.length; i++) {
    if (blocks[i].getProcedureDef) {
      var tuple = blocks[i].getProcedureDef();
      if (tuple) {
        if (tuple[2]) {
          proceduresReturn.push(tuple);
        } else {
          proceduresNoReturn.push(tuple);
        }
      }
    }
  }
  proceduresNoReturn.sort(Blockly.Procedures.procTupleComparator_);
  proceduresReturn.sort(Blockly.Procedures.procTupleComparator_);
  return [proceduresNoReturn, proceduresReturn];
};

/**
 * Find all user-created procedure definition mutations in a workspace.
 * @param {!Blockly.Workspace} root Root workspace.
 * @return {!Array.<Element>} Array of mutation xml elements.
 * @package
 */
Blockly.Procedures.allProcedureMutations = function(root) {
  var blocks = root.getAllBlocks(false);
  var mutations = root.getAllGlobalProcedureMutations();
  for (var i = 0; i < blocks.length; i++) {
    if (blocks[i].type == Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE) {
      var mutation = blocks[i].mutationToDom(/* opt_generateShadows */ true);
      var proccode = mutation.getAttribute('proccode');
      if (root.getGlobalProcedureMutationByProccode(proccode)){
        //CCW: exclude same procedures in current workspace
        continue;
      }
      if (mutation) {
        mutations.push(mutation);
      }
    }
  }
  return mutations;
};

/**
 * Sorts an array of procedure definition mutations alphabetically.
 * (Does not mutate the given array.)
 * @param {!Array.<Element>} mutations Array of mutation xml elements.
 * @return {!Array.<Element>} Sorted array of mutation xml elements.
 * @private
 */
Blockly.Procedures.sortProcedureMutations_ = function(mutations) {
  var newMutations = mutations.slice();

  newMutations.sort(function(a, b) {
    var procCodeA = a.getAttribute('proccode');
    var procCodeB = b.getAttribute('proccode');

    return Blockly.scratchBlocksUtils.compareStrings(procCodeA, procCodeB);
  });

  return newMutations;
};

/**
 * Comparison function for case-insensitive sorting of the first element of
 * a tuple.
 * @param {!Array} ta First tuple.
 * @param {!Array} tb Second tuple.
 * @return {number} -1, 0, or 1 to signify greater than, equality, or less than.
 * @private
 */
Blockly.Procedures.procTupleComparator_ = function(ta, tb) {
  return Blockly.scratchBlocksUtils.compareStrings(ta[0], tb[0]);
};

/**
 * Ensure two identically-named procedures don't exist.
 * @param {string} name Proposed procedure name.
 * @param {!Blockly.Block} block Block to disambiguate.
 * @return {string} Non-colliding name.
 */
Blockly.Procedures.findLegalName = function(name, block) {
  if (block.isInFlyout) {
    // Flyouts can have multiple procedures called 'do something'.
    return name;
  }
  while (!Blockly.Procedures.isLegalName_(name, block.workspace, block)) {
    // Collision with another procedure.
    var r = name.match(/^(.*?)(\d+)$/);
    if (!r) {
      name += '2';
    } else {
      name = r[1] + (parseInt(r[2], 10) + 1);
    }
  }
  return name;
};

/**
 * Does this procedure have a legal name?  Illegal names include names of
 * procedures already defined.
 * @param {string} name The questionable name.
 * @param {!Blockly.Workspace} workspace The workspace to scan for collisions.
 * @param {Blockly.Block=} opt_exclude Optional block to exclude from
 *     comparisons (one doesn't want to collide with oneself).
 * @return {boolean} True if the name is legal.
 * @private
 */
Blockly.Procedures.isLegalName_ = function(name, workspace, opt_exclude) {
  return !Blockly.Procedures.isNameUsed(name, workspace, opt_exclude);
};

/**
 * Return if the given name is already a procedure name.
 * @param {string} name The questionable name.
 * @param {!Blockly.Workspace} workspace The workspace to scan for collisions.
 * @param {Blockly.Block=} opt_exclude Optional block to exclude from
 *     comparisons (one doesn't want to collide with oneself).
 * @return {boolean} True if the name is used, otherwise return false.
 */
Blockly.Procedures.isNameUsed = function(name, workspace, opt_exclude) {
  var blocks = workspace.getAllBlocks();
  // Iterate through every block and check the name.
  for (var i = 0; i < blocks.length; i++) {
    if (blocks[i] == opt_exclude) {
      continue;
    }
    if (blocks[i].procCode_ && blocks[i].type === Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE) {
      if (Blockly.Names.equals(blocks[i].procCode_, name)) {
        return true;
      }
    }
  }

  var globalProcedureProcCodes = Object.keys(workspace.globalProcedureMap_.procedureMap_)
  for (var i = 0; i < globalProcedureProcCodes.length; i++) {
    if (Blockly.Names.equals(globalProcedureProcCodes[i], name)) {
      return true;
    }
  }

  return false;
};

/**
 * Rename a procedure.  Called by the editable field.
 * @param {string} name The proposed new name.
 * @return {string} The accepted name.
 * @this {Blockly.Field}
 */
Blockly.Procedures.rename = function(name) {
  // Strip leading and trailing whitespace.  Beyond this, all names are legal.
  name = name.replace(/^[\s\xa0]+|[\s\xa0]+$/g, '');

  // Ensure two identically-named procedures don't exist.
  var legalName = Blockly.Procedures.findLegalName(name, this.sourceBlock_);
  var oldName = this.text_;
  if (oldName != name && oldName != legalName) {
    // Rename any callers.
    var blocks = this.sourceBlock_.workspace.getAllBlocks();
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].renameProcedure) {
        blocks[i].renameProcedure(oldName, legalName);
      }
    }
  }
  return legalName;
};

/**
 * 一条自制积木的 mutation 上写的分类名 —— 积木栏里它归在哪条小标题下面。
 * @param {!Element} mutation 自制积木的 mutation。
 * @return {string} 分类名；没分的是空串。
 */
Blockly.Procedures.categoryOf = function(mutation) {
  return (mutation.getAttribute('category') || '').trim();
};

/**
 * 一条自制积木的 mutation 上写的颜色。
 * @param {!Element} mutation 自制积木的 mutation。
 * @return {string} #RRGGBB；没配的是空串。
 */
Blockly.Procedures.colourOf = function(mutation) {
  var colour = mutation.getAttribute('colour') || '';
  return Blockly.Colours.isHex(colour) ? colour.toUpperCase() : '';
};

/**
 * 一组积木「共同的」颜色：配得最多的那一种。都没配就是空串。
 *
 * 分类的小标题前面画一个色点，用的就是它 —— 一个分类里的积木通常一个颜色（编辑
 * 对话框选了分类会把颜色也带上），偶尔有一块不一样也不该让标题失去颜色。
 * @param {!Array.<!Element>} mutations 这一组积木的 mutation。
 * @return {string} #RRGGBB 或空串。
 */
Blockly.Procedures.dominantColour = function(mutations) {
  var tally = {};
  var best = '';
  var bestCount = 0;
  for (var i = 0; i < mutations.length; i++) {
    var colour = Blockly.Procedures.colourOf(mutations[i]);
    if (!colour) {
      continue;
    }
    tally[colour] = (tally[colour] || 0) + 1;
    if (tally[colour] > bestCount) {
      best = colour;
      bestCount = tally[colour];
    }
  }
  return best;
};

/**
 * 把一串 mutation 按分类分组。
 *
 * 没分类的那一组永远排第一，名字是空串；其余按分类名排（自然序，和积木名一样）。
 * 组内保持传入的顺序。
 * @param {!Array.<!Element>} mutations 已经排好序的 mutation。
 * @return {!Array.<{name: string, mutations: !Array.<!Element>}>} 分好的组。
 */
Blockly.Procedures.groupByCategory = function(mutations) {
  var byName = {};
  var names = [];
  for (var i = 0; i < mutations.length; i++) {
    var name = Blockly.Procedures.categoryOf(mutations[i]);
    if (!byName.hasOwnProperty(name)) {
      byName[name] = [];
      names.push(name);
    }
    byName[name].push(mutations[i]);
  }
  names.sort(function(a, b) {
    if (a === '' || b === '') {
      return a === '' ? (b === '' ? 0 : -1) : 1;
    }
    return Blockly.scratchBlocksUtils.compareStrings(a, b);
  });
  var groups = [];
  for (var j = 0; j < names.length; j++) {
    groups.push({name: names[j], mutations: byName[names[j]]});
  }
  return groups;
};

/**
 * 这个工作区看得到的所有自制积木分类，给编辑对话框列建议用。
 *
 * 全局积木（定义在别的角色里的）也算：分类是跨角色的说法，别的模块已经有一个
 * 「战斗」分类，这个角色再建一块战斗积木应该能直接选到它。
 * @param {!Blockly.Workspace} workspace 要看的工作区。
 * @return {!Array.<{name: string, colour: string, count: number}>} 按名字排的分类。
 */
Blockly.Procedures.allCategories = function(workspace) {
  var groups = Blockly.Procedures.groupByCategory(
      Blockly.Procedures.allProcedureMutations(workspace));
  var out = [];
  for (var i = 0, group; group = groups[i]; i++) {
    if (group.name) {
      out.push({
        name: group.name,
        colour: Blockly.Procedures.dominantColour(group.mutations),
        count: group.mutations.length
      });
    }
  }
  return out;
};

/**
 * 这个工作区里定义的、归在某个分类下的原型块（全局积木只算定义在这里的）。
 *
 * 「把这个颜色用到整个分类」要改的就是它们：每一块都走一遍正常的编辑流程，
 * 调用块跟着变、全局的同步到别的角色。
 * @param {!Blockly.Workspace} workspace 要看的工作区。
 * @param {string} category 分类名。
 * @return {!Array.<!Blockly.Block>} 原型块。
 */
Blockly.Procedures.prototypesInCategory = function(workspace, category) {
  var out = [];
  var blocks = workspace.getAllBlocks(false);
  for (var i = 0, block; block = blocks[i]; i++) {
    if (block.type == Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE &&
        (block.procCategory_ || '') == category) {
      out.push(block);
    }
  }
  return out;
};

/**
 * 积木栏里一条分类小标题。
 *
 * 一个 `<label>`，带上分类名和这一组的颜色；编辑器认 `web-class` 把它换成自己的
 * 可折叠标题行（gandi-gui 的 blocks/dynamicCategories），单独跑积木库时它就是一条
 * 普通标题。
 * @param {string} name 分类名。
 * @param {string} colour 这一组的颜色，#RRGGBB 或空串。
 * @return {!Element} label 元素。
 * @private
 */
Blockly.Procedures.makeCategoryLabel_ = function(name, colour) {
  var label = goog.dom.createDom('label');
  label.setAttribute('text', name);
  label.setAttribute('category', name);
  label.setAttribute('web-class', 'procedureCategoryLabel');
  if (colour) {
    label.setAttribute('colour', colour);
  }
  return label;
};

/* ---- 自定义事件 -------------------------------------------------------- */

/**
 * Construct the blocks required by the flyout for the procedure category.
 *
 * 按分类排：没分类的紧跟在「制作新的积木」后面，然后每个分类一条小标题、下面是
 * 它的积木。
 * @param {!Blockly.Workspace} workspace The workspace contianing procedures.
 * @return {!Array.<!Element>} Array of XML block elements.
 */
Blockly.Procedures.flyoutCategory = function(workspace) {
  var xmlList = [];

  // Create call blocks for each procedure defined in the workspace
  var mutations = Blockly.Procedures.allProcedureMutations(workspace);
  mutations = Blockly.Procedures.sortProcedureMutations_(mutations);
  var groups = Blockly.Procedures.groupByCategory(mutations);

  var shouldAddReturn = false;
  for (var g = 0, group; group = groups[g]; g++) {
    if (group.name) {
      xmlList.push(Blockly.Procedures.makeCategoryLabel_(group.name,
          Blockly.Procedures.dominantColour(group.mutations)));
    }
    for (var i = 0; i < group.mutations.length; i++) {
      var mutation = group.mutations[i];
      if (mutation.getAttribute('isreporter') === 'true') {
        // CCW return procedures
        var block_return = goog.dom.createDom('block');
        block_return.setAttribute('type', Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE);
        block_return.setAttribute('gap', 16);
        block_return.appendChild(mutation.cloneNode(true));
        xmlList.push(block_return);
        shouldAddReturn = true;
      } else {
        // <block type="procedures_call">
        //   <mutation ...></mutation>
        // </block>
        var block = goog.dom.createDom('block');
        block.setAttribute('type', Blockly.PROCEDURES_CALL_BLOCK_TYPE);
        block.setAttribute('gap', 16);
        block.appendChild(mutation);
        xmlList.push(block);
      }
    }
  }
  // CCW
  // make return blocks
  if (shouldAddReturn) {
    var block = goog.dom.createDom('block');
    block.setAttribute('type', 'procedures_return');
    block.setAttribute('gap', 16);

    var valueDom = goog.dom.createDom('value');
    valueDom.setAttribute('name', 'RETURN');

    var shadowDom = goog.dom.createDom('shadow');
    shadowDom.setAttribute('type', 'text');

    var fieldDom = goog.dom.createDom('field', null, '');
    fieldDom.setAttribute('name', 'TEXT');

    shadowDom.appendChild(fieldDom);
    valueDom.appendChild(shadowDom);
    block.appendChild(valueDom);
    xmlList.unshift(block);
  }


  Blockly.Procedures.addCreateButton_(workspace, xmlList);
  return xmlList;
};

/**
 * Create the "Make a Block..." button.
 * @param {!Blockly.Workspace} workspace The workspace contianing procedures.
 * @param {!Array.<!Element>} xmlList Array of XML block elements to add to.
 * @private
 */
Blockly.Procedures.addCreateButton_ = function(workspace, xmlList) {
  var button = goog.dom.createDom('button');
  var msg = Blockly.Msg.NEW_PROCEDURE;
  var callbackKey = 'CREATE_PROCEDURE';
  var callback = function() {
    Blockly.Procedures.createProcedureDefCallback_(workspace);
  };
  button.setAttribute('text', msg);
  button.setAttribute('callbackKey', callbackKey);
  workspace.registerButtonCallback(callbackKey, callback);
  xmlList.unshift(button);
};

/**
 * Find all callers of a named procedure.
 * @param {string} name Name of procedure (procCode in scratch-blocks).
 * @param {!Blockly.Workspace} ws The workspace to find callers in.
 * @param {Blockly.Block} definitionRoot The root of the stack where the
 *     procedure is defined, or null when it is defined in another sprite.
 * @param {boolean} allowRecursive True if the search should include recursive
 *     procedure calls.  False if the search should ignore the stack starting
 *     with definitionRoot.
 * @return {!Array.<!Blockly.Block>} Array of caller blocks.
 * @package
 */
Blockly.Procedures.getCallers = function(name, ws, definitionRoot,
    allowRecursive) {
  var allBlocks = [];
  var topBlocks = ws.getTopBlocks();

  // Start by deciding which stacks to investigate.
  for (var i = 0; i < topBlocks.length; i++) {
    var block = topBlocks[i];
    if (definitionRoot && block.id == definitionRoot.id && !allowRecursive) {
      continue;
    }
    allBlocks.push.apply(allBlocks, block.getDescendants(false));
  }

  var callers = [];
  for (var i = 0; i < allBlocks.length; i++) {
    var block = allBlocks[i];
    if (block.type == Blockly.PROCEDURES_CALL_BLOCK_TYPE || block.type == Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE ) {
      var procCode = block.getProcCode();
      if (procCode && procCode == name) {
        callers.push(block);
      }
    }
  }
  return callers;
};

/**
 * 把一个工作区里跟 procCode 有关的积木全部改成新的样子。
 *
 * 跟 mutateCallersAndPrototype 只差一条，但那一条正是全局积木的全部：不要求这个工作区
 * 里有这个积木的定义。定义在别的角色身上时，这个工作区里只有调用块 —— 老路走到
 * getDefineBlock 返回 null，就 alert 一句「No define block on workspace」然后什么也不改，
 * 于是别的角色里摆好的调用块永远停在旧样子。
 *
 * 形状变了（普通块 <-> 返回值块）的调用得换积木类型，domToMutation 做不到，那一步交给
 * reshapeCallers_；两步合在同一个事件组里，所以撤销是一步而不是两步。
 * @param {string} procCode 改之前的 proccode。
 * @param {!Blockly.Workspace} ws 要改的工作区。
 * @param {!Element} mutation 新的 mutation。
 * @package
 */
Blockly.Procedures.applyProcedureMutation = function(procCode, ws, mutation) {
  var outerGroup = Blockly.Events.getGroup();
  // 外面已经开了组就并进去：这一整次同步要能一次撤销干净。
  Blockly.Events.setGroup(outerGroup || true);
  try {
    Blockly.Procedures.reshapeCallers_(procCode, ws, mutation);
    var callers = Blockly.Procedures.getCallers(procCode, ws,
        Blockly.Procedures.getDefineBlock(procCode, ws), true /* allowRecursive */);
    var prototypeBlock = Blockly.Procedures.getPrototypeBlock(procCode, ws);
    if (prototypeBlock) {
      callers.push(prototypeBlock);
    }
    for (var i = 0, caller; caller = callers[i]; i++) {
      var oldMutationDom = caller.mutationToDom();
      var oldMutation = oldMutationDom && Blockly.Xml.domToText(oldMutationDom);
      caller.domToMutation(mutation);
      var newMutationDom = caller.mutationToDom();
      var newMutation = newMutationDom && Blockly.Xml.domToText(newMutationDom);
      if (oldMutation != newMutation) {
        Blockly.Events.fire(new Blockly.Events.BlockChange(
            caller, 'mutation', null, oldMutation, newMutation));
      }
    }
  } finally {
    Blockly.Events.setGroup(outerGroup);
  }
};

/**
 * 这个全局积木还有哪些角色在用。
 *
 * 积木库自己不认识角色，只认识工作区，所以真正的答案由编辑器给（它还要管没打开的角色
 * 和别的场景）。没人接管时退回到从前那样扫一遍 Blockly.getAllTargets()。
 * @param {string} procCode 要问的 proccode。
 * @return {!Array.<string>} 在用它的角色名，一个角色只算一次。
 */
Blockly.Procedures.globalProcedureUsers = function(procCode) {
  var names = [];
  if (typeof Blockly.getAllTargets != 'function') {
    return names;
  }
  var targets = Blockly.getAllTargets() || [];
  for (var i = 0, target; target = targets[i]; i++) {
    if (target.isOriginal === false || !target.blocks) {
      continue;
    }
    for (var blockId in target.blocks._blocks) {
      var block = target.blocks._blocks[blockId];
      if ((block.opcode == Blockly.PROCEDURES_CALL_BLOCK_TYPE ||
          block.opcode == Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE) &&
          block.mutation && block.mutation.proccode === procCode) {
        names.push(target.getName());
        break;
      }
    }
  }
  return names;
};

/**
 * 拦下一次「删掉还有人在用的全局积木」。
 *
 * 默认只有一句 Blockly.Msg 里的话；编辑器接管之后可以把名单一次说完，也可以给一条
 * 「跳过去看看」的路。
 * @param {string} procCode 要删的 proccode。
 * @param {!Array.<string>} users 在用它的角色名。
 */
Blockly.Procedures.refuseGlobalDelete = function(procCode, users) {
  alert(Blockly.Msg.Global_PROCEDURE_USED.replace('%1', users.join('、')));
};

/**
 * 这块定义底下那颗原型块 —— 认它才知道 proccode 和是不是全局的。
 * @param {!Blockly.Block} defBlock 自制积木的定义帽子。
 * @return {Blockly.Block} 原型块；没有就是 null。
 */
Blockly.Procedures.prototypeOf = function(defBlock) {
  for (var i = 0, child; child = defBlock.childBlocks_[i]; i++) {
    if (child.type === Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE) {
      return child;
    }
  }
  return null;
};

/**
 * 删这块定义之前问一句：还有人在用吗？
 *
 * 删一个自制积木有三条路 —— 右键菜单、拖进积木栏、按删除键 —— 从前每条路各写各的
 * 判断，于是漏得五花八门：键盘那条只数了**本工作区**里的调用，全局积木被别的角色用着
 * 也照删不误，删完别人的调用块就指着一个不存在的定义。判断只该有一处。
 *
 * 拦下时这里已经把话说出去了（全局的走 refuseGlobalDelete，本地的走下面那一问），
 * 调用方看见 false 收手就行。
 *
 * 本工作区里还有调用时，给的不是一句「先自己去删干净」，而是一问：要不要连那些调用
 * 一起删。一处处找出来手动删很费劲，而「删掉这块积木」的意思本来就包括「它不再被
 * 调用」。答应了就先把调用删光，再回头做原来那一步（opt_retry）。没给 opt_retry
 * 的调用方问不了，那就还是原来那句话。
 * @param {!Blockly.Block} defBlock 自制积木的定义帽子。
 * @param {function()=} opt_retry 调用都删干净之后再走一遍的那件事。
 * @return {boolean} 能删就是 true。
 */
Blockly.Procedures.canDeleteDefinition = function(defBlock, opt_retry) {
  var proto = Blockly.Procedures.prototypeOf(defBlock);
  if (!proto) {
    // 没有原型块的定义是坏的，让它能被删掉，否则用户清不掉它。
    return true;
  }
  var procCode = proto.getProcCode();
  if (proto.isGlobal_) {
    // 全局积木要问整个作品，而不是这一个工作区：用它的角色多半没打开。
    var users = Blockly.Procedures.globalProcedureUsers(procCode);
    if (users.length) {
      Blockly.Procedures.refuseGlobalDelete(procCode, users);
      return false;
    }
    return true;
  }
  var callers = Blockly.Procedures.getCallers(
      procCode, defBlock.workspace, defBlock, false /* allowRecursive */);
  if (callers.length) {
    if (opt_retry) {
      Blockly.Procedures.askDeleteWithCallers_(callers, opt_retry);
    } else {
      Blockly.alert(Blockly.Msg.PROCEDURE_USED);
    }
    return false;
  }
  return true;
};

/**
 * 「还有 N 处在用，要一起删掉吗？」—— 答应了就删干净，然后回头做原来那件事。
 *
 * 删调用和删定义在同一个事件组里，所以一次 Ctrl+Z 能整个撤回来。
 * @param {!Array.<!Blockly.Block>} callers 用到它的那些调用块。
 * @param {function()} retry 调用都没了之后再走一遍的那件事（通常就是删定义）。
 * @private
 */
Blockly.Procedures.askDeleteWithCallers_ = function(callers, retry) {
  var text = (Blockly.Msg.PROCEDURE_USED_DELETE_ALL || Blockly.Msg.PROCEDURE_USED)
      .replace('%1', String(callers.length));
  Blockly.confirm(text, function(ok) {
    if (!ok) {
      return;
    }
    var group = Blockly.utils.genUid();
    Blockly.Events.setGroup(group);
    for (var i = 0, caller; caller = callers[i]; i++) {
      if (caller.workspace) {
        caller.dispose(true, true);
      }
    }
    /*
     * 删定义也得落在同一组里，一次 Ctrl+Z 才能整个撤回来。各条删除路径的 retry 自己
     * 都会 setGroup(true) 开一个新组（它们也会被单独调用），所以这一段里把「开新组」
     * 改成「接着用这一组」。
     */
    var setGroup = Blockly.Events.setGroup;
    Blockly.Events.setGroup = function(state) {
      setGroup(state === true ? group : state);
    };
    try {
      retry();
    } finally {
      Blockly.Events.setGroup = setGroup;
      setGroup(false);
    }
  });
};

/**
 * 一个全局积木刚被删掉了。
 *
 * 别的角色的工作区各自存着一份「有哪些全局积木」的表（globalProcedureMap_），
 * 那是装作品时填的；没人告诉它们的话，一块已经不存在的积木会一直列在它们的积木栏
 * 里，点出来是个没有定义的调用。删定义的工作区自己会刷新，剩下的由编辑器去办 ——
 * 它才知道现在开着哪些工作区。
 * @param {string} procCode 被删掉的 proccode。
 * @param {Blockly.Workspace=} opt_from 删除发生在哪个工作区。
 */
Blockly.Procedures.globalProcedureDeleted = function(procCode, opt_from) {
  // 默认什么也不做：单独跑积木库时本来就只有一个工作区。
};

/**
 * Find and edit all callers with a procCode using a new mutation.
 *
 * 留着这个名字是因为外面（消费方、插件）还在用它；实际做事的是
 * applyProcedureMutation。
 * @param {string} name Name of procedure (procCode in scratch-blocks).
 * @param {!Blockly.Workspace} ws The workspace to find callers in.
 * @param {!Element} mutation New mutation for the callers.
 * @package
 */
Blockly.Procedures.mutateCallersAndPrototype = function(name, ws, mutation) {
  Blockly.Procedures.applyProcedureMutation(name, ws, mutation);
};

/**
 * Find the definition block for the named procedure.
 * @param {string} procCode The identifier of the procedure.
 * @param {!Blockly.Workspace} workspace The workspace to search.
 * @return {Blockly.Block} The procedure definition block, or null not found.
 * @package
 */
Blockly.Procedures.getDefineBlock = function(procCode, workspace) {
  // Assume that a procedure definition is a top block.
  var blocks = workspace.getTopBlocks(false);
  for (var i = 0; i < blocks.length; i++) {
    if (blocks[i].type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
      // 定义帽子底下没挂原型块的作品是坏的，但坏作品也得打得开。
      var input = blocks[i].getInput('custom_block');
      var prototypeBlock = input && input.connection &&
          input.connection.targetBlock();
      if (prototypeBlock && prototypeBlock.getProcCode && prototypeBlock.getProcCode() == procCode) {
        return blocks[i];
      }
    }
  }
  return null;
};

/**
 * Find the prototype block for the named procedure.
 * @param {string} procCode The identifier of the procedure.
 * @param {!Blockly.Workspace} workspace The workspace to search.
 * @return {Blockly.Block} The procedure prototype block, or null not found.
 * @package
 */
Blockly.Procedures.getPrototypeBlock = function(procCode, workspace) {
  var defineBlock = Blockly.Procedures.getDefineBlock(procCode, workspace);
  if (defineBlock) {
    return defineBlock.getInput('custom_block').connection.targetBlock();
  }
  return null;
};

/**
 * Create a mutation for a brand new custom procedure.
 * @return {Element} The mutation for a new custom procedure
 * @package
 */
Blockly.Procedures.newProcedureMutation = function() {
  var mutationText = '<xml>' +
      '<mutation' +
      ' proccode="' + Blockly.Msg['PROCEDURE_DEFAULT_NAME'] + '"' +
      ' argumentids="[]"' +
      ' argumentnames="[]"' +
      ' argumentdefaults="[]"' +
      ' warp="false"' +
      ' isglobal="false"' +
      // ' targetid="0"' +
      ' returntype="none"' +
      ' argumentoptions="[]"' +
      ' isreporter="false">' +
      '</mutation>' +
      '</xml>';
  return Blockly.Xml.textToDom(mutationText).firstChild;
};

/**
 * Callback to create a new procedure custom command block.
 * @param {!Blockly.Workspace} workspace The workspace to create the new procedure on.
 * @private
 */
Blockly.Procedures.createProcedureDefCallback_ = function(workspace) {
  Blockly.Procedures.externalProcedureDefCallback(
      Blockly.Procedures.newProcedureMutation(),
      Blockly.Procedures.createProcedureCallbackFactory_(workspace),
      false
  );
};

/**
 * Callback factory for adding a new custom procedure from a mutation.
 * @param {!Blockly.Workspace} workspace The workspace to create the new procedure on.
 * @return {function(?Element)} callback for creating the new custom procedure.
 * @private
 */
Blockly.Procedures.createProcedureCallbackFactory_ = function(workspace) {
  return function(mutation) {
    if (mutation) {
      var name = mutation.getAttribute('proccode');
      if (Blockly.Procedures.isNameUsed(name, workspace, null)) {
        Blockly.alert(Blockly.Msg.PROCEDURE_ALREADY_EXISTS.replace('%1', name));
        return false;
      }
      var blockText = '<xml>' +
          '<block type="procedures_definition">' +
          '<statement name="custom_block">' +
          '<shadow type="procedures_prototype">' +
          Blockly.Xml.domToText(mutation) +
          '</shadow>' +
          '</statement>' +
          '</block>' +
          '</xml>';
      var blockDom = Blockly.Xml.textToDom(blockText).firstChild;
      // 外面已经开了组就并进去：编辑器把「新建这块 + 给整个分类换色」放在一个组里，
      // 撤销要一步退干净。
      var outerGroup = Blockly.Events.getGroup();
      Blockly.Events.setGroup(outerGroup || true);
      try {
        var block = Blockly.Xml.domToBlock(blockDom, workspace);
        var scale = workspace.scale; // To convert from pixel units to workspace units
        // Position the block so that it is at the top left of the visible workspace,
        // padded from the edge by 30 units. Position in the top right if RTL.
        var posX = -workspace.scrollX;
        if (workspace.RTL) {
          posX += workspace.getMetrics().contentWidth - 30;
        } else {
          posX += 30;
        }
        block.moveBy(posX / scale, (-workspace.scrollY + 30) / scale);
        block.scheduleSnapAndBump();
      } finally {
        Blockly.Events.setGroup(outerGroup);
      }
      return true;
    }
  };
};

/**
 * Callback to open the modal for editing custom procedures.
 * @param {!Blockly.Block} block The block that was right-clicked.
 * @private
 */
Blockly.Procedures.editProcedureCallback_ = function(block) {
  // Edit can come from one of three block types (call, define, prototype)
  // Normalize by setting the block to the prototype block for the procedure.
  if (block.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
    var input = block.getInput('custom_block');
    if (!input) {
      alert('Bad input'); // TODO: Decide what to do about this.
      return;
    }
    var conn = input.connection;
    if (!conn) {
      alert('Bad connection'); // TODO: Decide what to do about this.
      return;
    }
    var innerBlock = conn.targetBlock();
    if (!innerBlock ||
        !(innerBlock.type == Blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE || innerBlock.type == Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE)) {
      alert('Bad inner block'); // TODO: Decide what to do about this.
      return;
    }
    block = innerBlock;
  } else if (block.type == Blockly.PROCEDURES_CALL_BLOCK_TYPE || block.type == Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE ) {
    // This is a call block, find the prototype corresponding to the procCode.
    // Make sure to search the correct workspace, call block can be in flyout.
    var workspaceToSearch = block.workspace.isFlyout ?
        block.workspace.targetWorkspace : block.workspace;
    block = Blockly.Procedures.getPrototypeBlock(
        block.getProcCode(), workspaceToSearch);
    // If the block does not exist, it means that it is a globally custom block
    // and cannot be edited in the current workspace.
    if (!block) {
      Blockly.utils.toast('This block is not editable for the current sprite');
      return;
    }
  }
  // Block now refers to the procedure prototype block, it is safe to proceed.
  Blockly.Procedures.externalProcedureDefCallback(
      block.mutationToDom(),
      Blockly.Procedures.editProcedureCallbackFactory_(block),
      true,
      block.id
  );
};


/**
 * Callback factory for editing an existing custom procedure.
 * @param {!Blockly.Block} block The procedure prototype block being edited.
 * @return {function(?Element)} Callback for editing the custom procedure.
 * @private
 */
Blockly.Procedures.editProcedureCallbackFactory_ = function(block) {
  return function(mutation) {
    if (mutation) {
      var name = mutation.getAttribute('proccode');
      if (Blockly.Procedures.isNameUsed(name, block.workspace, block)) {
        Blockly.alert(Blockly.Msg.PROCEDURE_ALREADY_EXISTS.replace('%1', name));
        return false;
      }
      Blockly.Procedures.applyProcedureMutation(block.getProcCode(),
          block.workspace, mutation);
      return true;
    }
  };
};

/**
 * Rebuild the calls of a procedure that has changed between returning a value
 * and not returning one.
 *
 * A stack call and a reporter call are two different block types, so those
 * calls cannot be re-mutated into the right thing the way every other edit is
 * applied -- they have to be replaced.  The replacement is left loose where the
 * old one stood, because the socket it was in generally cannot hold the new
 * shape; whatever the user had plugged into its arguments moves across, since
 * losing that silently is the one outcome worth going to trouble to avoid.
 * @param {string} name The procedure's current procCode.
 * @param {!Blockly.Workspace} ws The workspace the calls are in.
 * @param {!Element} mutation The procedure's new mutation.
 * @private
 */
Blockly.Procedures.reshapeCallers_ = function(name, ws, mutation) {
  var wanted = mutation.getAttribute('isreporter') === 'true' ?
      Blockly.PROCEDURES_CALL_WITH_RETURN_BLOCK_TYPE :
      Blockly.PROCEDURES_CALL_BLOCK_TYPE;
  // 定义可能在别的角色身上（全局积木），那时这个工作区里只有调用块。
  var defineBlock = Blockly.Procedures.getDefineBlock(name, ws);
  var callers = Blockly.Procedures.getCallers(name, ws, defineBlock, true);
  var stale = [];
  for (var i = 0, caller; caller = callers[i]; i++) {
    if (caller.type != wanted) {
      stale.push(caller);
    }
  }
  if (!stale.length) {
    return;
  }

  var outerGroup = Blockly.Events.getGroup();
  Blockly.Events.setGroup(outerGroup || true);
  try {
    for (var i = 0, caller; caller = stale[i]; i++) {
      var xy = caller.getRelativeToSurfaceXY();

      // Take the user's own blocks out of the arguments before the call goes,
      // keyed by argument id so they land in the same argument afterwards.
      var kept = {};
      for (var j = 0, input; input = caller.inputList[j]; j++) {
        var target = input.connection && input.connection.targetBlock();
        if (target && !target.isShadow()) {
          input.connection.disconnect();
          kept[input.name] = target;
        }
      }
      caller.dispose(true /* healStack */);

      var dom = goog.dom.createDom('block');
      dom.setAttribute('type', wanted);
      dom.appendChild(mutation.cloneNode(true));
      var replacement = Blockly.Xml.domToBlock(dom, ws);
      replacement.moveBy(xy.x, xy.y);

      for (var id in kept) {
        var input = replacement.getInput(id);
        var block = kept[id];
        // An argument that is gone leaves its block loose on the workspace
        // rather than taking it down with it.
        if (input && input.connection && block.outputConnection &&
            input.connection.checkType_(block.outputConnection)) {
          input.connection.connect(block.outputConnection);
        }
      }
      replacement.scheduleSnapAndBump();
    }
  } finally {
    Blockly.Events.setGroup(outerGroup);
  }
};

/**
 * Callback to create a new procedure custom command block.
 * @public
 */
Blockly.Procedures.externalProcedureDefCallback = function(/** mutator, callback, isEditing */) {
  alert('External procedure editor must be override Blockly.Procedures.externalProcedureDefCallback');
};

/**
 * Make a context menu option for editing a custom procedure.
 * This appears in the context menu for procedure definitions and procedure
 * calls.
 * @param {!Blockly.BlockSvg} block The block where the right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.Procedures.makeEditOption = function(block) {
  var editOption = {
    enabled: true,
    text: Blockly.Msg.EDIT_PROCEDURE,
    callback: function() {
      Blockly.Procedures.editProcedureCallback_(block);
    }
  };
  return editOption;
};

/**
 * Callback to show the procedure definition corresponding to a custom command
 * block.
 * TODO(#1136): Implement.
 * @param {!Blockly.Block} block The block that was right-clicked.
 * @private
 */
Blockly.Procedures.showProcedureDefCallback_ = function(block) {
  alert('TODO(#1136): implement showing procedure definition (procCode was "' +
      block.procCode_ + '")');
};

/**
 * Make a context menu option for showing the definition for a custom procedure,
 * based on a right-click on a custom command block.
 * @param {!Blockly.BlockSvg} block The block where the right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.Procedures.makeShowDefinitionOption = function(block) {
  var option = {
    enabled: true,
    text: Blockly.Msg.SHOW_PROCEDURE_DEFINITION,
    callback: function() {
      Blockly.Procedures.showProcedureDefCallback_(block);
    }
  };
  return option;
};

/**
 * Callback to try to delete a custom block definitions.
 * @param {string} procCode The identifier of the procedure to delete.
 * @param {!Blockly.Block} definitionRoot The root block of the stack that
 *     defines the custom procedure.
 * @return {boolean} True if the custom procedure was deleted, false otherwise.
 * @package
 */
Blockly.Procedures.deleteProcedureDefCallback = function(procCode,
    definitionRoot) {
  var callers = Blockly.Procedures.getCallers(procCode,
      definitionRoot.workspace, definitionRoot, false /* allowRecursive */);
  if (callers.length > 0) {
    return false;
  }

  var workspace = definitionRoot.workspace;

  // Delete the whole stack.
  Blockly.Events.setGroup(true);
  definitionRoot.dispose();
  Blockly.Events.setGroup(false);

  // TODO (#1354) Update this function when '_' is removed
  // Refresh toolbox, so caller doesn't appear there anymore
  workspace.refreshToolboxSelection_();

  return true;
};
