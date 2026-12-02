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
 * @fileoverview Variable input field.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.FieldVariable');

goog.require('Blockly.FieldDropdown');
goog.require('Blockly.Msg');
goog.require('Blockly.VariableModel');
goog.require('Blockly.Variables');
goog.require('goog.asserts');
goog.require('goog.string');


/**
 * Class for a variable's dropdown field.
 * @param {?string} varname The default name for the variable.  If null,
 *     a unique variable name will be generated.
 * @param {Function=} opt_validator A function that is executed when a new
 *     option is selected.  Its sole argument is the new option value.
 * @param {Array.<string>} opt_variableTypes A list of the types of variables to
 *     include in the dropdown.
 * @extends {Blockly.FieldDropdown}
 * @constructor
 */
Blockly.FieldVariable = function(varname, opt_validator, opt_variableTypes) {
  // The FieldDropdown constructor would call setValue, which might create a
  // spurious variable.  Just do the relevant parts of the constructor.
  this.menuGenerator_ = Blockly.FieldVariable.dropdownCreate;
  this.size_ = new goog.math.Size(Blockly.BlockSvg.FIELD_WIDTH,
      Blockly.BlockSvg.FIELD_HEIGHT);
  this.setValidator(opt_validator);
  // TODO (blockly #1499): Add opt_default_type to match default value.
  // If not set, ''.
  this.defaultVariableName = (varname || '');
  var hasSingleVarType = opt_variableTypes && (opt_variableTypes.length == 1);
  this.defaultType_ = hasSingleVarType ? opt_variableTypes[0] : '';
  this.variableTypes = opt_variableTypes;
  this.addArgType('variable');

  this.value_ = null;
};
goog.inherits(Blockly.FieldVariable, Blockly.FieldDropdown);

/**
 * Construct a FieldVariable from a JSON arg object,
 * dereferencing any string table references.
 * @param {!Object} options A JSON object with options (variable,
 *                          variableTypes, and defaultType).
 * @returns {!Blockly.FieldVariable} The new field instance.
 * @package
 * @nocollapse
 */
Blockly.FieldVariable.fromJson = function(options) {
  var varname = Blockly.utils.replaceMessageReferences(options['variable']);
  var variableTypes = options['variableTypes'];
  return new Blockly.FieldVariable(varname, null, variableTypes);
};

/**
 * Initialize everything needed to render this field.  This includes making sure
 * that the field's value is valid.
 * @public
 */
Blockly.FieldVariable.prototype.init = function() {
  if (this.fieldGroup_) {
    // Dropdown has already been initialized once.
    return;
  }
  Blockly.FieldVariable.superClass_.init.call(this);

  // TODO (blockly #1010): Change from init/initModel to initView/initModel
  this.initModel();
};

/**
 * Initialize the model for this field if it has not already been initialized.
 * If the value has not been set to a variable by the first render, we make up a
 * variable rather than let the value be invalid.
 * @package
 */
Blockly.FieldVariable.prototype.initModel = function() {
  if (this.variable_) {
    return; // Initialization already happened.
  }
  this.workspace_ = this.sourceBlock_.workspace;
  // Initialize this field if it's in a broadcast block in the flyout
  var variable = this.initFlyoutBroadcast_(this.workspace_);
  if (!variable) {
    var variable = Blockly.Variables.getOrCreateVariablePackage(
        this.workspace_, null, this.defaultVariableName, this.defaultType_);
  }
  // Don't fire a change event for this setValue.  It would have null as the
  // old value, which is not valid.
  Blockly.Events.disable();
  try {
    this.setValue(variable.getId());
  } finally {
    Blockly.Events.enable();
  }
};

/**
 * Initialize broadcast blocks in the flyout.
 * Implicit deletion of broadcast messages from the scratch vm may cause
 * broadcast blocks in the flyout to change which variable they display as the
 * selected option when the workspace is refreshed.
 * Re-sort the broadcast messages by name, and set the field value to the id
 * of the variable that comes first in sorted order.
 * @param {!Blockly.Workspace} workspace The flyout workspace containing the
 * broadcast block.
 * @return {string} The variable of type 'broadcast_msg' that comes
 * first in sorted order.
 */
Blockly.FieldVariable.prototype.initFlyoutBroadcast_ = function(workspace) {
  // Using shorter name for this constant
  var broadcastMsgType = Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE;
  var broadcastVars = workspace.getVariablesOfType(broadcastMsgType);
  if(workspace.isFlyout && this.defaultType_ == broadcastMsgType &&
      broadcastVars.length != 0) {
    broadcastVars.sort(Blockly.VariableModel.compareByName);
    return broadcastVars[0];
  }
};

/**
 * Dispose of this field.
 * @public
 */
Blockly.FieldVariable.dispose = function() {
  Blockly.FieldVariable.superClass_.dispose.call(this);
  this.workspace_ = null;
  this.variableMap_ = null;
};

/**
 * Attach this field to a block.
 * @param {!Blockly.Block} block The block containing this field.
 */
Blockly.FieldVariable.prototype.setSourceBlock = function(block) {
  goog.asserts.assert(!block.isShadow(),
      'Variable fields are not allowed to exist on shadow blocks.');
  Blockly.FieldVariable.superClass_.setSourceBlock.call(this, block);
};

/**
 * Get the variable's ID.
 * @return {string} Current variable's ID.
 */
Blockly.FieldVariable.prototype.getValue = function() {
  return this.variable_ ? this.variable_.getId() : null;
};

/**
 * Get the text from this field, which is the selected variable's name.
 * @return {string} The selected variable's name, or the empty string if no
 *     variable is selected.
 */
Blockly.FieldVariable.prototype.getText = function() {
  return this.variable_ ? this.variable_.name : '';
};

/**
 * Get the variable model for the selected variable.
 * Not guaranteed to be in the variable map on the workspace (e.g. if accessed
 * after the variable has been deleted).
 * @return {?Blockly.VariableModel} the selected variable, or null if none was
 *     selected.
 * @package
 */
Blockly.FieldVariable.prototype.getVariable = function() {
  return this.variable_;
};

/**
 * Set the variable ID.
 * @param {string} id New variable ID, which must reference an existing
 *     variable.
 */
Blockly.FieldVariable.prototype.setValue = function(id) {
  var workspace = this.sourceBlock_.workspace;
  var variable = Blockly.Variables.getVariable(workspace, id);

  if (!variable) {
    throw new Error('Variable id doesn\'t point to a real variable!  ID was ' +
        id);
  }
  // Type checks!
  var type = variable.type;
  if (!this.typeIsAllowed_(type)) {
    throw new Error('Variable type doesn\'t match this field!  Type was ' +
        type);
  }
  if (this.sourceBlock_ && Blockly.Events.isEnabled()) {
    var oldValue = this.variable_ ? this.variable_.getId() : null;
    Blockly.Events.fire(new Blockly.Events.BlockChange(
        this.sourceBlock_, 'field', this.name, oldValue, id));
  }
  this.variable_ = variable;
  this.value_ = id;
  this.setText(variable.name);
};

/**
 * Check whether the given variable type is allowed on this field.
 * @param {string} type The type to check.
 * @return {boolean} True if the type is in the list of allowed types.
 * @private
 */
Blockly.FieldVariable.prototype.typeIsAllowed_ = function(type) {
  var typeList = this.getVariableTypes_();
  if (!typeList) {
    return true; // If it's null, all types are valid.
  }
  for (var i = 0; i < typeList.length; i++) {
    if (type == typeList[i]) {
      return true;
    }
  }
  return false;
};

/**
 * Return a list of variable types to include in the dropdown.
 * @return {!Array.<string>} Array of variable types.
 * @throws {Error} if variableTypes is an empty array.
 * @private
 */
Blockly.FieldVariable.prototype.getVariableTypes_ = function() {
  // TODO (#1513): Try to avoid calling this every time the field is edited.
  var variableTypes = this.variableTypes;
  if (variableTypes === null) {
    // If variableTypes is null, return all variable types.
    if (this.sourceBlock_) {
      var workspace = this.sourceBlock_.workspace;
      return workspace.getVariableTypes();
    }
  }
  variableTypes = variableTypes || [''];
  if (variableTypes.length == 0) {
    // Throw an error if variableTypes is an empty list.
    var name = this.getText();
    throw new Error('\'variableTypes\' of field variable ' +
      name + ' was an empty list');
  }
  return variableTypes;
};

/* ---- 变量名里的分类（`分类//名字`）怎么显示 --------------------------------- */

/*
 * 名字一个字都不改：`玩家数据//分数` 就是这个变量的名字，存档、协作、TurboWarp 和
 * Scratch 里看到的都是它，不同分类下因此可以有同名的「分数」。这里只管积木上怎么画：
 *
 *   - 只写名字（`分数`）；
 *   - 同一个工作区里同种变量有同名的，名字后面跟一行小号淡色的分类，好分清是哪个；
 *   - 积木栏里变量已经收在分类标题底下，那几块读数积木只写名字。
 *
 * 真名挂在 tooltip 上：「变量与列表」这类按名字找变量的积木，要填的是真名。
 */

/** 分类小字的字号，相对于名字。 */
Blockly.FieldVariable.CATEGORY_SCALE = 0.72;

/** 分类小字的不透明度。 */
Blockly.FieldVariable.CATEGORY_OPACITY = 0.6;

/**
 * 积木栏里的变量是不是按分类收在标题底下。编辑器关掉「标题可折叠」时没有标题，
 * 这时积木栏里的读数积木也得按重名规则带分类，不然两个「分数」分不出来。
 * @type {boolean}
 */
Blockly.FieldVariable.paletteGroupedByCategory = true;

/**
 * 积木栏是给哪个工作区生成的。积木栏工作区自己的变量表在生成完之后是空的（编辑器
 * 每次都清掉），积木栏里「将 [分数] 设为」这种积木数重名得到这里数。没设时退回
 * flyout 的 targetWorkspace。
 * @type {Blockly.Workspace}
 */
Blockly.FieldVariable.paletteSourceWorkspace = null;

/**
 * 把变量名拆成分类和名字。分类是最后一个 `//` 之前的整段，两段都不能空；
 * 以 `:` 结尾的不算分类（`https://…` 这种名字照原样显示）。编辑器那边
 * （gandi-gui 的 blocks/variables.ts `categoryOfName`）用同一条规则给积木栏分组。
 * @param {string} name 变量名。
 * @return {?Array.<string>} [分类, 名字]，没有分类时为 null。
 */
Blockly.FieldVariable.splitCategory = function(name) {
  if (typeof name != 'string') {
    return null;
  }
  var at = name.lastIndexOf('//');
  if (at <= 0 || at >= name.length - 2) {
    return null;
  }
  var category = name.slice(0, at);
  if (category.charAt(category.length - 1) == ':') {
    return null;
  }
  return [category, name.slice(at + 2)];
};

/**
 * 工作区里某种变量有几个叫这个名字（去掉分类之后）。
 *
 * 每个变量字段画一次就要问一次，所以按变量表的版本号缓存一张计数表：几千块积木
 * 全部重画时不能每块都把变量表扫一遍。
 * @param {!Blockly.Workspace} workspace 工作区。
 * @param {string} type 变量种类。
 * @param {string} shortName 去掉分类的名字。
 * @return {number} 个数。
 * @private
 */
Blockly.FieldVariable.shortNameCount_ = function(workspace, type, shortName) {
  var map = workspace.getVariableMap && workspace.getVariableMap();
  if (!map) {
    return 0;
  }
  var cache = map.shortNameCounts_;
  if (!cache || cache.revision !== map.revision_) {
    cache = map.shortNameCounts_ = {
      revision: map.revision_,
      byType: Object.create(null)
    };
  }
  var counts = cache.byType[type];
  if (!counts) {
    counts = cache.byType[type] = Object.create(null);
    var list = map.getVariablesOfType(type);
    for (var i = 0; i < list.length; i++) {
      var parts = Blockly.FieldVariable.splitCategory(list[i].name);
      var key = parts ? parts[1] : list[i].name;
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  return counts[shortName] || 0;
};

/**
 * 一个变量字段该画成哪几段。
 * @param {!Blockly.Field} field FieldVariable 或 FieldVariableGetter。
 * @return {?Array.<string>} null 表示按原样画整个名字；[名字] 或 [名字, 分类]。
 * @private
 */
Blockly.FieldVariable.labelSegments_ = function(field) {
  var block = field.sourceBlock_;
  // 从右往左的界面里分段的位置要整个反过来算，没有这种语言的需求，照原样画
  if (!block || block.RTL) {
    return null;
  }
  var variable = field.getVariable && field.getVariable();
  if (!variable || variable.type == Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE) {
    return null;
  }
  var parts = Blockly.FieldVariable.splitCategory(field.text_);
  if (!parts) {
    return null;
  }
  var workspace = block.workspace;
  if (workspace.isFlyout && Blockly.FieldVariable.paletteGroupedByCategory &&
      field instanceof Blockly.FieldVariableGetter) {
    return [parts[1]];
  }
  // 积木栏自己的变量表是空的（编辑器每次生成都清掉），重名要到它服务的工作区里数
  var counted = workspace.isFlyout ?
      (Blockly.FieldVariable.paletteSourceWorkspace || workspace.targetWorkspace) :
      workspace;
  if (counted &&
      Blockly.FieldVariable.shortNameCount_(counted, variable.type, parts[1]) > 1) {
    return [parts[1], parts[0]];
  }
  return [parts[1]];
};

/**
 * 变量字段的 getDisplayText_：按 labelSegments_ 拼出要显示的整串。
 *
 * 名字那一段仍走原来的那条路（省略号、按宽度截断），所以先把 text_ 换成名字再调。
 * 带分类时把两段各自的文字和字号记在 <text> 上，`Blockly.Field.getCachedWidth`
 * 按段量宽度：分类是小字，按整串量会多出一截空白，下拉箭头也会跟着往右跑。
 * @param {!Blockly.Field} field 字段。
 * @param {!Function} base 父类的 getDisplayText_。
 * @return {string} 显示的文字。
 * @private
 */
Blockly.FieldVariable.displayText_ = function(field, base) {
  var segments = Blockly.FieldVariable.labelSegments_(field);
  var element = field.textElement_;
  field.labelSegments_ = segments;
  field.labelParts_ = null;
  if (element) {
    element.blocklySegments_ = null;
  }
  if (!segments) {
    return base.call(field);
  }
  var full = field.text_;
  field.text_ = segments[0];
  try {
    var text = base.call(field);
  } finally {
    field.text_ = full;
  }
  if (segments.length > 1) {
    var NBSP = Blockly.Field.NBSP;
    var category = NBSP + NBSP + segments[1].replace(/\s/g, NBSP);
    field.labelParts_ = [text, category];
    if (element) {
      element.blocklySegments_ = [
        {text: text, scale: 1},
        {text: category, scale: Blockly.FieldVariable.CATEGORY_SCALE}
      ];
    }
    text += category;
  }
  return text;
};

/**
 * 变量字段的 render_ 画完之后：带分类的拆成两个 tspan，挂上真名的 tooltip。
 *
 * 拆开的字段留在 SVG 里画，不交给 TextLayer（它一个字段只画一种颜色和字号），
 * 见 block_svg.js 的 collectLabelItemsOwn_。只有重名的那几个会拆，数量很少。
 * @param {!Blockly.Field} field 字段。
 * @private
 */
Blockly.FieldVariable.paintLabel_ = function(field) {
  var element = field.textElement_;
  if (!element) {
    return;
  }
  var parts = field.labelParts_;
  if (parts) {
    while (element.firstChild) {
      element.removeChild(element.firstChild);
    }
    Blockly.utils.createSvgElement('tspan', {}, element).textContent = parts[0];
    Blockly.utils.createSvgElement('tspan', {
      'font-size': Blockly.FieldVariable.CATEGORY_SCALE + 'em',
      'fill-opacity': Blockly.FieldVariable.CATEGORY_OPACITY
    }, element).textContent = parts[1];
  }
  if (field.labelSegments_) {
    field.setTruncatedTooltip_(field.text_);
    field.categoryTooltip_ = true;
  } else if (field.categoryTooltip_) {
    field.categoryTooltip_ = false;
    if (!field.textTruncated_) {
      field.setTruncatedTooltip_('');
    }
  }
};

/**
 * 变量表变了（新建、改名、删除）之后，重名的情况可能跟着变：新建一个「敌人数据//分数」，
 * 原来那些「玩家数据//分数」的积木就该带上分类。攒到下一轮再扫一遍工作区，只重画
 * 显示文字真的变了的积木；装作品时变量是一个一个建的，不能每建一个就扫一遍。
 * @param {Blockly.Workspace} workspace 变量表所在的工作区。
 * @package
 */
Blockly.FieldVariable.scheduleRelabel = function(workspace) {
  if (!workspace || !workspace.rendered || workspace.isFlyout ||
      workspace.relabelPending_) {
    return;
  }
  workspace.relabelPending_ = true;
  setTimeout(function() {
    workspace.relabelPending_ = false;
    if (!workspace.rendered || !workspace.getAllBlocks) {
      return;
    }
    var blocks = workspace.getAllBlocks(false);
    for (var i = 0; i < blocks.length; i++) {
      var block = blocks[i];
      var stale = false;
      for (var j = 0, input; input = block.inputList[j]; j++) {
        for (var k = 0, field; field = input.fieldRow[k]; k++) {
          if (!field.textElement_ || !(field instanceof Blockly.FieldVariable ||
              field instanceof Blockly.FieldVariableGetter)) {
            continue;
          }
          var was = field.labelSegments_ ? field.labelSegments_.length : 0;
          var now = Blockly.FieldVariable.labelSegments_(field);
          if (was != (now ? now.length : 0)) {
            field.size_.width = 0;
            stale = true;
          }
        }
      }
      if (stale && block.rendered) {
        block.render();
      }
    }
  }, 0);
};

Blockly.FieldVariable.prototype.getDisplayText_ = function() {
  return Blockly.FieldVariable.displayText_(this,
      Blockly.FieldVariable.superClass_.getDisplayText_);
};

Blockly.FieldVariable.prototype.render_ = function() {
  Blockly.FieldVariable.superClass_.render_.call(this);
  Blockly.FieldVariable.paintLabel_(this);
};

/**
 * 下拉里的变量按分类分组：没有分类的排在最前面，每个分类一行小标题，底下只写名字。
 * 第三项是给 FieldDropdown 的附加信息：`header` 是标题行（点不了），`search` 是搜索
 * 框按什么匹配（真名，所以搜分类也搜得到），`indent` 是往里缩一格。
 * @param {!Array.<!Blockly.VariableModel>} variables 已按名字排好的变量。
 * @return {!Array} 下拉选项。
 * @private
 */
Blockly.FieldVariable.groupedOptions_ = function(variables) {
  var plain = [];
  var groups = Object.create(null);
  var order = [];
  for (var i = 0; i < variables.length; i++) {
    var variable = variables[i];
    var parts = Blockly.FieldVariable.splitCategory(variable.name);
    if (!parts) {
      plain.push([variable.name, variable.getId()]);
      continue;
    }
    if (!groups[parts[0]]) {
      groups[parts[0]] = [];
      order.push(parts[0]);
    }
    groups[parts[0]].push([parts[1], variable.getId(),
      {search: variable.name, indent: true}]);
  }
  order.sort(Blockly.scratchBlocksUtils.compareStrings);
  var options = plain;
  for (var j = 0; j < order.length; j++) {
    options.push([order[j], Blockly.FieldVariable.HEADER_ID_PREFIX + order[j],
      {header: true}]);
    options = options.concat(groups[order[j]]);
  }
  return options;
};

/**
 * 分组标题行的值的前缀。标题点不了，这个值不会被选中；取一个名字里打不出来的
 * 开头，免得和哪个变量的 id 撞上。
 * @const
 */
Blockly.FieldVariable.HEADER_ID_PREFIX = '\u0000header:';

/**
 * Return a sorted list of variable names for variable dropdown menus.
 * Include a special option at the end for creating a new variable name.
 * @return {!Array.<string>} Array of variable names.
 * @this {Blockly.FieldVariable}
 */
Blockly.FieldVariable.dropdownCreate = function() {
  if (!this.variable_) {
    throw new Error('Tried to call dropdownCreate on a variable field with no' +
        ' variable selected.');
  }
  var variableModelList = [];
  var name = this.getText();
  var workspace = null;
  if (this.sourceBlock_) {
    workspace = this.sourceBlock_.workspace;
  }
  if (workspace) {
    var variableTypes = this.getVariableTypes_();
    var variableModelList = [];
    // Get a copy of the list, so that adding rename and new variable options
    // doesn't modify the workspace's list.
    for (var i = 0; i < variableTypes.length; i++) {
      var variableType = variableTypes[i];
      var variables = workspace.getVariablesOfType(variableType);
      variableModelList = variableModelList.concat(variables);

      var potentialVarMap = workspace.getPotentialVariableMap();
      if (potentialVarMap) {
        var potentialVars = potentialVarMap.getVariablesOfType(variableType);
        variableModelList = variableModelList.concat(potentialVars);
      }
    }
  }
  variableModelList.sort(Blockly.VariableModel.compareByName);

  var options = [];
  if (this.defaultType_ == Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE) {
    for (var i = 0; i < variableModelList.length; i++) {
      // Set the uuid as the internal representation of the variable.
      options[i] = [variableModelList[i].name, variableModelList[i].getId()];
    }
  } else {
    options = Blockly.FieldVariable.groupedOptions_(variableModelList);
    var named = Blockly.FieldVariable.splitCategory(name);
    if (named) {
      name = named[0] + ' / ' + named[1];
    }
  }
  /*
   * 功能项（新建 / 改名 / 删除）放在最上面，变量列表跟在后面。
   *
   * 作品里变量能有上百个，功能项放在末尾就得把整个列表翻到底才找得到。
   */
  var actions = [];
  if (this.defaultType_ == Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE) {
    actions.push(
        [Blockly.Msg.NEW_BROADCAST_MESSAGE, Blockly.NEW_BROADCAST_MESSAGE_ID]);
    /*
     * 消息也能改名。
     *
     * 从前这里只有「新消息」：一条消息起错了名字就只能新建一条、把所有用到的地方
     * 挨个改过去、再让旧的那条自己消失。改名走的是变量那条路（RENAME_VARIABLE_ID），
     * 两边在 onItemSelected 里是同一个分支。
     *
     * 没有「删除消息」：消息没有被任何积木用到时自己就没了，这是 Scratch 一直以来
     * 的规矩，不改。
     */
    actions.push(
        [Blockly.Msg.RENAME_BROADCAST_MESSAGE, Blockly.RENAME_VARIABLE_ID]);
  } else {
    // Scalar variables and lists have the same backing action, but the option
    // text is different.
    if (this.defaultType_ == Blockly.LIST_VARIABLE_TYPE) {
      var renameText = Blockly.Msg.RENAME_LIST;
      var deleteText = Blockly.Msg.DELETE_LIST;
    } else {
      var renameText = Blockly.Msg.RENAME_VARIABLE;
      var deleteText = Blockly.Msg.DELETE_VARIABLE;
    }
    actions.push([renameText, Blockly.RENAME_VARIABLE_ID]);
    if (deleteText) {
      actions.push(
          [
            deleteText.replace('%1', name),
            Blockly.DELETE_VARIABLE_ID
          ]);
    }
  }
  options = actions.concat(options);

  return options;
};

/**
 * Handle the selection of an item in the variable dropdown menu.
 * Special case the 'Rename variable...', 'Delete variable...',
 * and 'New message...' options.
 * In the rename case, prompt the user for a new name.
 * @param {!goog.ui.Menu} menu The Menu component clicked.
 * @param {!goog.ui.MenuItem} menuItem The MenuItem selected within menu.
 */
Blockly.FieldVariable.prototype.onItemSelected = function(menu, menuItem) {
  var id = menuItem.getValue();
  if (this.sourceBlock_ && this.sourceBlock_.workspace) {
    var workspace = this.sourceBlock_.workspace;
    if (id == Blockly.RENAME_VARIABLE_ID) {
      // Rename variable.
      Blockly.Variables.renameVariable(workspace, this.variable_);
      return;
    } else if (id == Blockly.DELETE_VARIABLE_ID) {
      // Delete variable.
      workspace.deleteVariableById(this.variable_.getId());
      return;
    } else if (id == Blockly.NEW_BROADCAST_MESSAGE_ID) {
      var thisField = this;
      var updateField = function(varId) {
        if (varId) {
          thisField.setValue(varId);
        }
      };
      Blockly.Variables.createVariable(workspace, updateField,
          Blockly.BROADCAST_MESSAGE_VARIABLE_TYPE);
      return;
    }

    // TODO (blockly #1529): Call any validation function, and allow it to override.
  }
  this.setValue(id);
};

/**
 * Overrides referencesVariables(), indicating this field refers to a variable.
 * @return {boolean} True.
 * @package
 * @override
 */
Blockly.FieldVariable.prototype.referencesVariables = function() {
  return true;
};

Blockly.Field.register('field_variable', Blockly.FieldVariable);
