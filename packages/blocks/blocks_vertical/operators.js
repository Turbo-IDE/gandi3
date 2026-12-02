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

'use strict';

goog.provide('Blockly.Blocks.operators');

goog.require('Blockly.Blocks');
goog.require('Blockly.Colours');
goog.require('Blockly.constants');
goog.require('Blockly.ScratchBlocks.VerticalExtensions');


Blockly.Blocks['operator_add'] = {
  /**
   * Block for adding two numbers.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_ADD,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM1"
        },
        {
          "type": "input_value",
          "name": "NUM2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_subtract'] = {
  /**
   * Block for subtracting two numbers.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_SUBTRACT,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM1"
        },
        {
          "type": "input_value",
          "name": "NUM2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_multiply'] = {
  /**
   * Block for multiplying two numbers.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_MULTIPLY,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM1"
        },
        {
          "type": "input_value",
          "name": "NUM2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_divide'] = {
  /**
   * Block for dividing two numbers.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_DIVIDE,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM1"
        },
        {
          "type": "input_value",
          "name": "NUM2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_random'] = {
  /**
   * Block for picking a random number.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_RANDOM,
      "args0": [
        {
          "type": "input_value",
          "name": "FROM"
        },
        {
          "type": "input_value",
          "name": "TO"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_lt'] = {
  /**
   * Block for less than comparator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_LT,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND1"
        },
        {
          "type": "input_value",
          "name": "OPERAND2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

Blockly.Blocks['operator_equals'] = {
  /**
   * Block for equals comparator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_EQUALS,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND1"
        },
        {
          "type": "input_value",
          "name": "OPERAND2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

Blockly.Blocks['operator_gt'] = {
  /**
   * Block for greater than comparator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_GT,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND1"
        },
        {
          "type": "input_value",
          "name": "OPERAND2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

/**
 * 运算分类里那几块「操作数个数可变」的积木，尾巴那个 dummy input 的名字。
 *
 * ➕ 必须挂在一个排在所有槽后面的 input 上：Blockly 里一个 input 的字段永远画在
 * 它自己那个插槽的前面，所以想让 ➕ 落在最后一格右边，只能另起一个 input。
 */
Blockly.Blocks.VARIADIC_OPERATOR_TAIL = 'OP_TAIL';

/**
 * 操作数个数的上限。
 *
 * 和 scratch-vm 的 util/extensible-blocks.js 里那个数必须一致 —— 那边夹到 64，
 * 这边放得更宽的话，多出来的槽存下去、跑起来会被 VM 悄悄忽略。
 */
Blockly.Blocks.VARIADIC_OPERATOR_MAX = 64;

/**
 * 把「%1 and %2」这类消息里两个槽中间那段词取出来，拿来当下拉里的选项名。
 *
 * 取消息而不是自己写「与」：这句话是要翻译的，取出来复用，翻译不用改一个字。
 *
 * @param {string} message 带 %1 %2 的消息。
 * @returns {string} 中间那段词。
 */
Blockly.Blocks.variadicSeparator_ = function(message) {
  var text = String(message || '%1 %2');
  var parts = text.split(/%\d+/);
  // 消息里没有 %1 %2 的（翻译写坏了）就整句拿来当那个词，总比一个字都不显示强。
  return (parts[1] || '').trim() || text.replace(/%\d+/g, '').trim();
};

/**
 * 三块可变元数积木各自长什么样。
 *
 *  - `prefix`   槽的 input 名前缀，和 VM 的 variadicInputName 必须一致。
 *  - `ops`      下拉里的选项，`[显示的字, 存下来的值]`。值都是单字符，因为存档降
 *               级时整串运算符是拼成一个字符串写进 mutation 的。
 *               写成函数而不是数组：选项名要翻译，而这个文件加载的时候
 *               `Blockly.Msg` 还不一定填好了，得到用的时候才取。
 *  - `shadow`   新槽里自动垫的占位积木；布尔槽不垫，原版的空六边形也不垫。
 *
 * 三块都是新 opcode。原版的 operator_and / operator_or 一个字都没动。
 */
Blockly.Blocks.VARIADIC_OPERATOR_SPEC = {
  'operator_arithmetic': {
    prefix: 'NUM',
    output: 'output_number',
    shadow: 'math_number',
    shadowField: 'NUM',
    shadowValue: '',
    ops: function() {
      // 用 * 和 / 而不是 × ÷：旁边原版的乘除积木上写的就是这两个记号，同一件事
      // 在两块积木上得长一样。
      return [['+', '+'], ['-', '-'], ['*', '*'], ['/', '/'], ['^', '^']];
    }
  },
  'operator_compare': {
    prefix: 'OPERAND',
    output: 'output_boolean',
    shadow: 'text',
    shadowField: 'TEXT',
    shadowValue: '',
    ops: function() {
      /*
       * ≥ 和 ≤ 原版没有对应的积木，存档降级时写成「不成立(a<b)」；
       * 值仍是单字符，整串运算符要拼成一个字符串（见 VM 的 extensible-blocks）。
       */
      return [['>', '>'], ['<', '<'], ['=', '='], ['≠', '≠'], ['≥', '≥'], ['≤', '≤'], ['≡', '≡']];
    }
  },
  'operator_logic': {
    prefix: 'OPERAND',
    output: 'output_boolean',
    check: 'Boolean',
    ops: function() {
      return [
        [Blockly.Blocks.variadicSeparator_(Blockly.Msg.OPERATORS_AND), '&'],
        [Blockly.Blocks.variadicSeparator_(Blockly.Msg.OPERATORS_OR), '|']
      ];
    }
  }
};

/**
 * 「操作数个数可变」的那几块运算积木共用的一套东西。
 *
 * 四块积木的区别全在上面那张表里，行为一份就够，用 `this.type` 查表 —— Blockly
 * 在调 init 之前就把 type 赋好了。
 *
 * 个数记在 mutation 的 `items` 上。**运算符不记在 mutation 里**，它是字段
 * （OP1、OP2…）—— 字段本来就会序列化，再往 mutation 里抄一份就有两个真相，改个
 * 下拉还得同步发 mutation 事件。存档降级时才从字段读出来写进 mutation，因为拆成
 * 原版嵌套之后运算符藏进了各节的 opcode，字段没了。
 */
Blockly.Blocks.VARIADIC_OPERATOR_MIXIN = {
  /**
   * @this Blockly.Block
   */
  init: function() {
    var spec = Blockly.Blocks.VARIADIC_OPERATOR_SPEC[this.type];
    /*
     * 不走 message0：槽的个数是变的，写死在消息里就没法加。颜色和输出形状仍然
     * 由扩展给，所以两个操作数时和原版长得一模一样。
     */
    this.jsonInit({
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", spec.output]
    });
    this.itemCount_ = 2;
    this.appendVariadicSlot_(1);
    this.appendVariadicSlot_(2);
    this.appendVariadicTail_();
  },
  /**
   * 有几个操作数，记在 mutation 上。
   *
   * 三块都是新 opcode，存档降级和还原全靠 mutation 认人，所以任何时候都写。
   *
   * @returns {!Element} mutation 元素。
   * @this Blockly.Block
   */
  mutationToDom: function() {
    var container = document.createElement('mutation');
    container.setAttribute('items', this.itemCount_);
    return container;
  },
  /**
   * 从 mutation 恢复操作数个数。
   *
   * 这里只建 input，不建 shadow：XML 加载时 `<value name="NUM3">` 里本来就带着
   * 自己的 shadow，Blockly 会在处理完 mutation 之后接上去。这时候自作主张再生一
   * 个就会和 XML 里那个撞车。
   *
   * @param {!Element} xmlElement mutation 元素。
   * @this Blockly.Block
   */
  domToMutation: function(xmlElement) {
    var items = parseInt(xmlElement.getAttribute('items'), 10);
    this.updateVariadicShape_(isNaN(items) ? 2 : items, false);
  },
  /**
   * mutation 的 XML 文本，永远是一个真元素。
   *
   * 发 BlockChange 事件时不能用 mutationToDom 的 null —— VM 那边
   * `mutationAdapter(null)` 会直接抛。
   *
   * @returns {string} XML 文本。
   * @this Blockly.Block
   */
  variadicMutationText_: function() {
    var dom = this.mutationToDom();
    return dom ? Blockly.Xml.domToText(dom) : '<mutation items="2"></mutation>';
  },
  /**
   * 接上第 index 个槽。
   *
   * 第一个槽前面什么都没有，往后每个槽前面挂一个运算符 —— 有下拉的挂下拉，没有
   * 的挂那个写死的词。挂在**后一个**槽上是因为 Blockly 的字段永远画在自己那个插
   * 槽前面。
   *
   * @param {number} index 第几个，1 起。
   * @param {boolean=} opt_withShadow 要不要顺手垫一个占位积木。
   * @private
   * @this Blockly.Block
   */
  appendVariadicSlot_: function(index, opt_withShadow) {
    var spec = Blockly.Blocks.VARIADIC_OPERATOR_SPEC[this.type];
    var input = this.appendValueInput(spec.prefix + index);
    if (spec.check) {
      input.setCheck(spec.check);
    }
    if (index > 1) {
      input.appendField(new Blockly.FieldDropdown(spec.ops()), 'OP' + (index - 1));
    }
    if (opt_withShadow) {
      this.attachVariadicShadow_(input, spec);
    }
  },
  /**
   * 给一个新槽垫一个占位积木。
   *
   * 建 shadow 的过程本身不进事件流（它不是用户单独做的一件事），但**连接那一步
   * 必须开着事件**：VM 那边的 `block.inputs` 只在 `move` 事件里长出来，连接不发
   * 事件的话，编辑器上明明有四个槽，VM 只知道两个 —— 存出去缺操作数、算出来少一
   * 项。
   *
   * 布尔槽（与/或）不垫 —— 原版的空六边形本来就没有 shadow。
   *
   * @param {!Blockly.Input} input 刚建出来的槽。
   * @param {!Object} spec 这块积木的配置。
   * @private
   * @this Blockly.Block
   */
  attachVariadicShadow_: function(input, spec) {
    if (!spec.shadow) {
      return;
    }
    var shadow;
    Blockly.Events.disable();
    try {
      shadow = this.workspace.newBlock(spec.shadow);
      shadow.setFieldValue(spec.shadowValue, spec.shadowField);
      shadow.setShadow(true);
      if (!this.isInsertionMarker()) {
        shadow.initSvg();
        shadow.render(false);
      }
    } finally {
      Blockly.Events.enable();
    }
    if (!Blockly.Events.getGroup()) {
      Blockly.Events.setGroup(true);
    }
    Blockly.Events.fire(new Blockly.Events.Create(shadow));
    shadow.outputConnection.connect(input.connection);
    input.connection.setShadowDom(Blockly.Xml.blockToDom(shadow));
  },
  /**
   * 挂上尾巴：那个 ➕（以及 ➖）。
   *
   * 积木栏里照样画 —— 看得见才知道这块积木能扩展。点了不会有反应，拦在
   * `Blockly.FieldPlus.showEditor_` 里。
   *
   * @private
   * @this Blockly.Block
   */
  appendVariadicTail_: function() {
    var tail = this.appendDummyInput(Blockly.Blocks.VARIADIC_OPERATOR_TAIL);
    // ➖ 只在多于两个时出现 —— 两个是原版的形态，再减就不是这块积木了。
    if (this.itemCount_ > 2) {
      tail.appendField(new Blockly.FieldPlus(function() {
        this.sourceBlock_.removeVariadicItem_();
      }, Blockly.Msg.OPERATORS_VARIADIC_REMOVE || '少一个', true));
    }
    tail.appendField(new Blockly.FieldPlus(function() {
      this.sourceBlock_.addVariadicItem_();
    }, Blockly.Msg.OPERATORS_VARIADIC_ADD || '再加一个'));
  },
  /**
   * 把操作数个数改成 count。
   *
   * @param {number} count 想要几个，会被夹进 [2, 上限]。
   * @param {boolean} withShadows 新槽要不要顺手垫占位积木。用户点 ➕ 时要（新槽
   *     是空的，得有东西填）；XML 加载时不要（见 domToMutation）。
   * @private
   * @this Blockly.Block
   */
  updateVariadicShape_: function(count, withShadows) {
    var spec = Blockly.Blocks.VARIADIC_OPERATOR_SPEC[this.type];
    count = Math.max(2, Math.min(Blockly.Blocks.VARIADIC_OPERATOR_MAX, count));
    if (count === this.itemCount_) {
      return;
    }
    var wasRendered = this.rendered;
    // 尾巴先摘掉，加完槽再挂回去，➕ 才一直在最右边。
    if (this.getInput(Blockly.Blocks.VARIADIC_OPERATOR_TAIL)) {
      this.removeInput(Blockly.Blocks.VARIADIC_OPERATOR_TAIL);
    }
    for (var i = this.itemCount_ + 1; i <= count; i++) {
      this.appendVariadicSlot_(i, withShadows);
    }
    for (var j = this.itemCount_; j > count; j--) {
      var doomed = this.getInput(spec.prefix + j);
      if (doomed && doomed.connection) {
        /*
         * 顺序要紧：先摘掉 shadowDom，再断连接。
         *
         * 反过来的话，disconnect 会走 respawnShadow_ 当场把占位块重新生出来 ——
         * 它的 create/move 事件排在我们的 mutation 事件**后面**到达 VM，于是 VM
         * 刚按新的个数清掉的 input 又被装了回去，留下一个 `block: null` 的孤儿
         * 条目跟着存进 project.json。
         */
        doomed.connection.setShadowDom(null);
        var child = doomed.connection.targetBlock();
        // 用户自己插进去的东西不能跟着槽一起消失 —— 断开，留在工作区上。
        // shadow 是我们自己垫的占位符，跟着槽走没问题。
        if (child && !child.isShadow()) {
          child.unplug();
          if (child.bumpNeighbours_) {
            child.bumpNeighbours_();
          }
        }
      }
      this.removeInput(spec.prefix + j, true);
    }
    this.itemCount_ = count;
    this.appendVariadicTail_();
    if (wasRendered && !this.isInsertionMarker()) {
      this.initSvg();
      this.render();
    }
  },
  /**
   * ➕ 点下去：多一个操作数。
   *
   * @private
   * @this Blockly.Block
   */
  addVariadicItem_: function() {
    if (this.itemCount_ >= Blockly.Blocks.VARIADIC_OPERATOR_MAX) {
      return;
    }
    this.changeVariadicShape_(this.itemCount_ + 1, true);
  },
  /**
   * ➖ 点下去：少一个操作数。
   *
   * @private
   * @this Blockly.Block
   */
  removeVariadicItem_: function() {
    if (this.itemCount_ <= 2) {
      return;
    }
    this.changeVariadicShape_(this.itemCount_ - 1, false);
  },
  /**
   * 改形状并把变更告诉 VM。
   *
   * 改形状和发 mutation 事件包在同一个事件组里，撤销才是一步退回去，而不是先退
   * 掉 shadow 再退掉 input。
   *
   * @param {number} count 新的操作数个数。
   * @param {boolean} withShadows 新槽要不要垫占位积木。
   * @private
   * @this Blockly.Block
   */
  changeVariadicShape_: function(count, withShadows) {
    Blockly.Events.setGroup(true);
    try {
      var from = this.itemCount_;
      var oldMutation = this.variadicMutationText_();
      /*
       * 先只改形状，**mutation 事件发完了**再往新槽里垫占位、再补发下拉的
       * field 事件。
       *
       * 顺序是硬要求，不是讲究：VM 那边收到占位积木的 move 事件时会拿父积木当前
       * 的 mutation 判断「这一格还在不在」（isStaleInput），收到 field 事件时也
       * 要拿它判断「这个下拉该不该有」（isOperatorField）。mutation 要是还没到，
       * 这两样都会被当成过期的东西丢掉 —— 编辑器上明明是三个操作数，VM 只知道两
       * 个，而且不报错。
       */
      this.updateVariadicShape_(count, false);
      var newMutation = this.variadicMutationText_();
      Blockly.Events.fire(new Blockly.Events.BlockChange(
          this, 'mutation', null, oldMutation, newMutation));
      if (count > from) {
        this.publishNewSlots_(from + 1, count, withShadows);
      }
      // 变宽之后可能压到旁边没连上的积木，推开它们。
      if (this.rendered && this.bumpNeighbours_) {
        this.bumpNeighbours_();
      }
    } finally {
      Blockly.Events.setGroup(false);
    }
  },
  /**
   * 把新加出来那几个槽的内容告诉 VM。
   *
   * 两件事：垫占位积木（连接会发 move 事件），以及**补发下拉的 field 事件**。
   * 字段的新增在 Blockly 里没有事件，只有值变了才有，所以不自己补一条的话，新加
   * 的 OP2 永远到不了 VM。
   *
   * @param {number} from 第一个新槽的序号。
   * @param {number} to 最后一个新槽的序号。
   * @param {boolean} withShadows 要不要垫占位积木。
   * @private
   * @this Blockly.Block
   */
  publishNewSlots_: function(from, to, withShadows) {
    var spec = Blockly.Blocks.VARIADIC_OPERATOR_SPEC[this.type];
    for (var i = from; i <= to; i++) {
      var input = this.getInput(spec.prefix + i);
      if (!input) {
        continue;
      }
      if (withShadows) {
        this.attachVariadicShadow_(input, spec);
      }
      var name = 'OP' + (i - 1);
      var field = this.getField(name);
      if (field) {
        /*
         * 旧值必须写 null，不能写和新值一样的东西 —— `Change.isNull()` 判的是
         * `oldValue == newValue`，一样的话这条事件会在 `Blockly.Events.filter`
         * 里被当成空操作**直接扔掉**，VM 永远收不到，下拉就只在编辑器里存在，
         * 而 VM 按默认值算：编辑器显示 `>`，跑起来按 `+` 或者 `=` 算，不报错。
         *
         * null 也正好是撤销时最安全的值：`FieldDropdown.setValue(null)` 直接返
         * 回什么都不做，而这一步的撤销本来就会由 mutation 那条事件把整个槽连同
         * 下拉一起收掉。
         */
        Blockly.Events.fire(new Blockly.Events.BlockChange(
            this, 'field', name, null, field.getValue()));
      }
    }
    if (this.rendered && !this.isInsertionMarker()) {
      this.render();
    }
  }
};

/**
 * 带下拉的算术：( ) [+▾] ( ) [×▾] ( )。
 *
 * 加减乘除合成一块，从左往右算。存档时按这个顺序拆成嵌套的原版加减乘除。
 */
Blockly.Blocks['operator_arithmetic'] =
    Object.assign({}, Blockly.Blocks.VARIADIC_OPERATOR_MIXIN);

/**
 * 带下拉的比较：( ) [>▾] ( ) [>▾] ( )。
 *
 * 三个以上是链式比较，相邻的每一对都要成立。存档时拆成两两比较再用原版「与」串
 * 起来。
 */
Blockly.Blocks['operator_compare'] =
    Object.assign({}, Blockly.Blocks.VARIADIC_OPERATOR_MIXIN);

/**
 * 带下拉的与/或：<> [与▾] <> [或▾] <>。
 *
 * 从左往右算，和算术那块一致：`a 与 b 或 c` 是 `(a 与 b) 或 c`。存档时按这个顺
 * 序拆成嵌套的原版「与」「或」。
 *
 * 原版的 operator_and / operator_or 保持原样，不挂 ➕ —— 两条路做同一件事会让人
 * 犯迷糊，而且给原版积木加 mutation 本身就是风险（老作品和从原版拖过来的积木都
 * 会经过那段代码）。
 */
Blockly.Blocks['operator_logic'] =
    Object.assign({}, Blockly.Blocks.VARIADIC_OPERATOR_MIXIN);

Blockly.Blocks['operator_and'] = {
  /**
   * Block for "and" boolean comparator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_AND,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND1",
          "check": "Boolean"
        },
        {
          "type": "input_value",
          "name": "OPERAND2",
          "check": "Boolean"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

Blockly.Blocks['operator_or'] = {
  /**
   * Block for "or" boolean comparator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_OR,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND1",
          "check": "Boolean"
        },
        {
          "type": "input_value",
          "name": "OPERAND2",
          "check": "Boolean"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

Blockly.Blocks['operator_not'] = {
  /**
   * Block for "not" unary boolean operator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_NOT,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND",
          "check": "Boolean"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

/**
 * 连接积木能连几段，上限。
 *
 * 和 scratch-vm 的 util/extensible-blocks.js 里那个数必须一致 —— 那边夹到 64，
 * 这边放得更宽的话，多出来的格子存下去、跑起来会被 VM 悄悄忽略。
 */
Blockly.Blocks.OPERATOR_JOIN_MAX_ITEMS = 64;

/**
 * 尾巴那个 dummy input 的名字。
 *
 * ➕ 必须挂在一个排在所有格子后面的 input 上：Blockly 里一个 input 的字段永远画
 * 在它自己那个插槽的前面，所以想让 ➕ 落在最后一格右边，只能另起一个 input。
 */
Blockly.Blocks.OPERATOR_JOIN_TAIL = 'JOIN_TAIL';

/**
 * 把「连接 %1 和 %2」拆成前缀、分隔、后缀三段。
 *
 * 拆消息而不是自己写「和」：这句话是要翻译的，中文是「连接 %1 和 %2」，英文是
 * `join %1 %2`，波斯语还是从右往左排的。拆出来复用，第三格往后就沿用同一个分
 * 隔词，翻译不用改一个字。
 *
 * @returns {!Array.<string>} [前缀, 分隔, 后缀]。
 */
Blockly.Blocks.operatorJoinMessageParts_ = function() {
  var parts = String(Blockly.Msg.OPERATORS_JOIN || 'join %1 %2').split(/%\d+/);
  return [parts[0] || '', parts[1] || ' ', parts[2] || ''];
};

Blockly.Blocks['operator_join'] = {
  /**
   * Block for string join operator.
   *
   * 格子数可变：右下角那个 ➕ 点一下多连一段。多出来的格子沿用原版的命名
   * （STRING3、STRING4…），有几个记在 mutation 的 items 上。
   *
   * 前两格仍然走 jsonInit，一个字都没动 —— 颜色、输出形状、output_string 那套
   * 扩展全都保持原样，两格的连接积木和原版长得一模一样、存出去也一模一样。只有
   * 第三格起才是新东西。
   *
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_JOIN,
      "args0": [
        {
          "type": "input_value",
          "name": "STRING1"
        },
        {
          "type": "input_value",
          "name": "STRING2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_string"]
    });
    this.itemCount_ = 2;
    this.appendJoinTail_();
  },
  /**
   * 有几格，记在 mutation 上。
   * @returns {!Element} mutation 元素。
   * @this Blockly.Block
   */
  mutationToDom: function() {
    var container = document.createElement('mutation');
    container.setAttribute('items', this.itemCount_);
    return container;
  },
  /**
   * 从 mutation 恢复格子数。
   *
   * 这里只建 input，不建 shadow：XML 加载时 `<value name="STRING3">` 里本来就
   * 带着自己的 shadow，Blockly 会在处理完 mutation 之后接上去。这时候自作主张
   * 再生一个，就会和 XML 里那个撞车。
   *
   * @param {!Element} xmlElement mutation 元素。
   * @this Blockly.Block
   */
  domToMutation: function(xmlElement) {
    var items = parseInt(xmlElement.getAttribute('items'), 10);
    this.updateJoinShape_(isNaN(items) ? 2 : items, false);
  },
  /**
   * 把格子数改成 count。
   *
   * @param {number} count 想要几格，会被夹进 [2, 上限]。
   * @param {boolean} withShadows 新格子要不要顺手生一个空文本 shadow。
   *     用户点 ➕ 时要（新格子是空的，得有东西填）；XML 加载时不要（见
   *     domToMutation）。
   * @private
   * @this Blockly.Block
   */
  updateJoinShape_: function(count, withShadows) {
    count = Math.max(2, Math.min(Blockly.Blocks.OPERATOR_JOIN_MAX_ITEMS, count));
    if (count === this.itemCount_) {
      return;
    }
    var wasRendered = this.rendered;
    // 尾巴先摘掉，加完格子再挂回去，➕ 才一直在最右边。
    if (this.getInput(Blockly.Blocks.OPERATOR_JOIN_TAIL)) {
      this.removeInput(Blockly.Blocks.OPERATOR_JOIN_TAIL);
    }
    var separator = Blockly.Blocks.operatorJoinMessageParts_()[1];
    for (var i = this.itemCount_ + 1; i <= count; i++) {
      var input = this.appendValueInput('STRING' + i);
      if (separator) {
        input.appendField(separator);
      }
      if (withShadows) {
        this.attachJoinShadow_(input);
      }
    }
    for (var j = this.itemCount_; j > count; j--) {
      var name = 'STRING' + j;
      var doomed = this.getInput(name);
      if (doomed && doomed.connection) {
        /*
         * 顺序要紧：先摘掉 shadowDom，再断连接。
         *
         * 反过来的话，disconnect 会走 respawnShadow_ 当场把占位 shadow 重新生
         * 出来 —— 那个 shadow 的 create/move 事件排在我们的 mutation 事件**后
         * 面**到达 VM，于是 VM 刚按新的格数清掉的 input 又被装了回去，留下一个
         * `block: null` 的孤儿条目跟着存进 project.json。
         *
         * 这条在 procedures 的 disconnectOldBlocks_ 里也是这么写的。
         */
        doomed.connection.setShadowDom(null);
        var child = doomed.connection.targetBlock();
        // 用户自己插进去的东西不能跟着格子一起消失 —— 断开，留在工作区上。
        // shadow 是我们自己生的占位符，跟着格子走没问题。
        if (child && !child.isShadow()) {
          child.outputConnection.disconnect();
          if (child.bumpNeighbours_) {
            child.bumpNeighbours_();
          }
        }
      }
      this.removeInput(name, true);
    }
    this.itemCount_ = count;
    this.appendJoinTail_();
    if (wasRendered && !this.isInsertionMarker()) {
      this.initSvg();
      this.render();
    }
  },
  /**
   * 给一个新格子塞一个空的文本 shadow。
   *
   * 建 shadow 的过程本身不进事件流（它不是用户单独做的一件事），但**连接那一步
   * 必须开着事件**：VM 那边的 `block.inputs` 只在 `move` 事件里长出来，连接不发
   * 事件的话，编辑器上明明有四个格子，VM 只知道两个 —— 存出去缺格子、跑起来少
   * 连一段。
   *
   * 整个「加一格」外面套着一个事件组（见 addJoinItem_），所以撤销仍然是一步。
   *
   * @param {!Blockly.Input} input 刚建出来的格子。
   * @private
   * @this Blockly.Block
   */
  attachJoinShadow_: function(input) {
    var shadow;
    Blockly.Events.disable();
    try {
      shadow = this.workspace.newBlock('text');
      shadow.setFieldValue('', 'TEXT');
      shadow.setShadow(true);
      if (!this.isInsertionMarker()) {
        shadow.initSvg();
        shadow.render(false);
      }
    } finally {
      Blockly.Events.enable();
    }
    if (!Blockly.Events.getGroup()) {
      Blockly.Events.setGroup(true);
    }
    Blockly.Events.fire(new Blockly.Events.Create(shadow));
    shadow.outputConnection.connect(input.connection);
    input.connection.setShadowDom(Blockly.Xml.blockToDom(shadow));
  },
  /**
   * 挂上尾巴：后缀文字加那个 ➕。
   *
   * 积木栏里照样画 —— 看得见才知道这块积木能扩展。点了不会有反应，拦在
   * `Blockly.FieldPlus.showEditor_` 里，那里也写了为什么。
   *
   * @private
   * @this Blockly.Block
   */
  appendJoinTail_: function() {
    var suffix = Blockly.Blocks.operatorJoinMessageParts_()[2];
    var tail = this.appendDummyInput(Blockly.Blocks.OPERATOR_JOIN_TAIL);
    if (suffix) {
      tail.appendField(suffix);
    }
    // ➖ 只在多于两格时出现 —— 两格是原版的形态，再减就不是连接了。
    if (this.itemCount_ > 2) {
      tail.appendField(new Blockly.FieldPlus(function() {
        this.sourceBlock_.removeJoinItem_();
      }, Blockly.Msg.OPERATORS_JOIN_REMOVE || '少连一段', true));
    }
    tail.appendField(new Blockly.FieldPlus(function() {
      this.sourceBlock_.addJoinItem_();
    }, Blockly.Msg.OPERATORS_JOIN_ADD || '再连一段'));
  },
  /**
   * ➕ 点下去：多一格。
   *
   * 改形状和发 mutation 事件包在同一个事件组里，撤销才是一步退回去，而不是先退
   * 掉 shadow 再退掉 input。
   *
   * @private
   * @this Blockly.Block
   */
  addJoinItem_: function() {
    if (this.itemCount_ >= Blockly.Blocks.OPERATOR_JOIN_MAX_ITEMS) {
      return;
    }
    Blockly.Events.setGroup(true);
    try {
      var oldMutation = Blockly.Xml.domToText(this.mutationToDom());
      this.updateJoinShape_(this.itemCount_ + 1, true);
      var newMutation = Blockly.Xml.domToText(this.mutationToDom());
      Blockly.Events.fire(new Blockly.Events.BlockChange(
          this, 'mutation', null, oldMutation, newMutation));
      // 变宽之后可能压到旁边没连上的积木，推开它们。
      if (this.rendered && this.bumpNeighbours_) {
        this.bumpNeighbours_();
      }
    } finally {
      Blockly.Events.setGroup(false);
    }
  },
  /**
   * ➖ 点下去：少一格。
   *
   * 减到两格就停 —— 两格是原版的形态，再减就不是「连接」了。
   *
   * @private
   * @this Blockly.Block
   */
  removeJoinItem_: function() {
    if (this.itemCount_ <= 2) {
      return;
    }
    Blockly.Events.setGroup(true);
    try {
      var oldMutation = Blockly.Xml.domToText(this.mutationToDom());
      this.updateJoinShape_(this.itemCount_ - 1, false);
      var newMutation = Blockly.Xml.domToText(this.mutationToDom());
      Blockly.Events.fire(new Blockly.Events.BlockChange(
          this, 'mutation', null, oldMutation, newMutation));
    } finally {
      Blockly.Events.setGroup(false);
    }
  }
};

Blockly.Blocks['operator_letter_of'] = {
  /**
   * Block for "letter _ of _" operator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_LETTEROF,
      "args0": [
        {
          "type": "input_value",
          "name": "LETTER"
        },
        {
          "type": "input_value",
          "name": "STRING"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_string"]
    });
  }
};

Blockly.Blocks['operator_length'] = {
  /**
   * Block for string length operator.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_LENGTH,
      "args0": [
        {
          "type": "input_value",
          "name": "STRING"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_string"]
    });
  }
};

Blockly.Blocks['operator_contains'] = {
  /**
   * Block for _ contains _ operator
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_CONTAINS,
      "args0": [
        {
          "type": "input_value",
          "name": "STRING1"
        },
        {
          "type": "input_value",
          "name": "STRING2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

Blockly.Blocks['operator_mod'] = {
  /**
   * Block for mod two numbers.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_MOD,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM1"
        },
        {
          "type": "input_value",
          "name": "NUM2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_round'] = {
  /**
   * Block for rounding a numbers.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_ROUND,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_mathop'] = {
  /**
   * Block for "advanced" math ops on a number.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_MATHOP,
      "args0": [
        {
          "type": "field_dropdown",
          "name": "OPERATOR",
          "options": [
            [Blockly.Msg.OPERATORS_MATHOP_ABS, 'abs'],
            [Blockly.Msg.OPERATORS_MATHOP_FLOOR, 'floor'],
            [Blockly.Msg.OPERATORS_MATHOP_CEILING, 'ceiling'],
            [Blockly.Msg.OPERATORS_MATHOP_SQRT, 'sqrt'],
            [Blockly.Msg.OPERATORS_MATHOP_SIN, 'sin'],
            [Blockly.Msg.OPERATORS_MATHOP_COS, 'cos'],
            [Blockly.Msg.OPERATORS_MATHOP_TAN, 'tan'],
            [Blockly.Msg.OPERATORS_MATHOP_ASIN, 'asin'],
            [Blockly.Msg.OPERATORS_MATHOP_ACOS, 'acos'],
            [Blockly.Msg.OPERATORS_MATHOP_ATAN, 'atan'],
            [Blockly.Msg.OPERATORS_MATHOP_LN, 'ln'],
            [Blockly.Msg.OPERATORS_MATHOP_LOG, 'log'],
            [Blockly.Msg.OPERATORS_MATHOP_EEXP, 'e ^'],
            [Blockly.Msg.OPERATORS_MATHOP_10EXP, '10 ^']
          ]
        },
        {
          "type": "input_value",
          "name": "NUM"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

/*
 * 以下是 Gandi 补的运算积木，设计见 gandi-gui-3.0/docs/core-blocks-design.md。
 *
 * operator_power 和 operator_strictequals 不放进积木栏：它们是带下拉的算术 / 比较
 * 积木里 ^ 和 ≡ 存档时的样子（原版没有这两种运算），读回来会收回下拉的一格。只有
 * 收不回去的时候（比如在原版编辑器里动过）才会以这副样子出现在工作区里。
 */

Blockly.Blocks['operator_power'] = {
  /**
   * NUM1 to the power of NUM2.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_POWER,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM1"
        },
        {
          "type": "input_value",
          "name": "NUM2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_strictequals'] = {
  /**
   * Case-sensitive equality.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_STRICTEQUALS,
      "args0": [
        {
          "type": "input_value",
          "name": "OPERAND1"
        },
        {
          "type": "input_value",
          "name": "OPERAND2"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_boolean"]
    });
  }
};

Blockly.Blocks['operator_roundto'] = {
  /**
   * Round to a number of decimal places.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_ROUNDTO,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM"
        },
        {
          "type": "input_value",
          "name": "DIGITS"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_ternary'] = {
  /**
   * If <condition> then (a) else (b), as a reporter.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_TERNARY,
      "args0": [
        {
          "type": "input_value",
          "name": "CONDITION",
          "check": "Boolean"
        },
        {
          "type": "input_value",
          "name": "THEN"
        },
        {
          "type": "input_value",
          "name": "ELSE"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_string"]
    });
  }
};

/*
 * 原版增强第二批的数学积木（反馈 #597），设计见 gandi-gui-3.0/docs/core-blocks-design.md。
 * 运行时在 scratch-vm src/util/core-math.js，解释器和编译器共用。
 */

Blockly.Blocks['operator_sign'] = {
  /**
   * Sign of a number: 1, 0 or -1.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_SIGN,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_clamp'] = {
  /**
   * Clamp a number into a range.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_CLAMP,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM"
        },
        {
          "type": "input_value",
          "name": "MIN"
        },
        {
          "type": "input_value",
          "name": "MAX"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_maprange'] = {
  /**
   * Map a number from one range onto another.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_MAPRANGE,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM"
        },
        {
          "type": "input_value",
          "name": "FROM_LOW"
        },
        {
          "type": "input_value",
          "name": "FROM_HIGH"
        },
        {
          "type": "input_value",
          "name": "TO_LOW"
        },
        {
          "type": "input_value",
          "name": "TO_HIGH"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_log'] = {
  /**
   * Logarithm to any base.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_LOG,
      "args0": [
        {
          "type": "input_value",
          "name": "NUM"
        },
        {
          "type": "input_value",
          "name": "BASE"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_nthroot'] = {
  /**
   * The Nth root of a number.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_NTHROOT,
      "args0": [
        {
          "type": "input_value",
          "name": "N"
        },
        {
          "type": "input_value",
          "name": "NUM"
        }
      ],
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_pi'] = {
  /**
   * The constant π.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_PI,
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};

Blockly.Blocks['operator_e'] = {
  /**
   * The constant e.
   * @this Blockly.Block
   */
  init: function() {
    this.jsonInit({
      "message0": Blockly.Msg.OPERATORS_E,
      "category": Blockly.Categories.operators,
      "extensions": ["colours_operators", "output_number"]
    });
  }
};
