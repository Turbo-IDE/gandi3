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

/**
 * @fileoverview Functionality for the right-click context menus.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

/**
 * @name Blockly.ContextMenu
 * @namespace
 */
goog.provide('Blockly.ContextMenu');

goog.require('Blockly.Events.BlockCreate');
goog.require('Blockly.scratchBlocksUtils');
goog.require('Blockly.Procedures');
goog.require('Blockly.utils');
goog.require('Blockly.utils.uiMenu');

goog.require('goog.dom');
goog.require('goog.events');
goog.require('goog.events.EventType');
goog.require('goog.events.KeyCodes');
goog.require('goog.style');
goog.require('goog.ui.Menu');
goog.require('goog.ui.MenuItem');
goog.require('goog.userAgent');


/**
 * Which block is the context menu attached to?
 * @type {Blockly.Block}
 */
Blockly.ContextMenu.currentBlock = null;

/**
 * Opaque data that can be passed to unbindEvent_.
 * @type {Array.<!Array>}
 * @private
 */
Blockly.ContextMenu.eventWrapper_ = [];

/**
 * A list of options that are added dynamically when the menu is displayed.
 * @type {Map.<!Object>}
 * @private
 */
Blockly.ContextMenu.appendedMenuItems_ = new Map();

/**
 * Construct the menu based on the list of options and show the menu.
 * @param {!Event} e Mouse event.
 * @param {!Array.<!Object>} options Array of menu options.
 * @param {boolean} rtl True if RTL, false if LTR.
 */
Blockly.ContextMenu.show = function(e, options, rtl) {
  Blockly.WidgetDiv.show(Blockly.ContextMenu, rtl, null);
  Blockly.ContextMenu.appendDynamicMenuItem(e, options);
  if (!options.length) {
    Blockly.ContextMenu.hide();
    return;
  }
  var menu = Blockly.ContextMenu.populate_(options, rtl);

  goog.events.listen(
      menu, goog.ui.Component.EventType.ACTION, Blockly.ContextMenu.hide);

  Blockly.ContextMenu.position_(menu, e, rtl);
  Blockly.ContextMenu.menu_ = menu;
  Blockly.ContextMenu.armRelease_(e);
  // 1ms delay is required for focusing on context menus because some other
  // mouse event is still waiting in the queue and clears focus.
  setTimeout(function() {menu.getElement().focus();}, 1);
  Blockly.ContextMenu.currentBlock = null;  // May be set by Blockly.Block.
};

/**
 * 正显示着的一级菜单。
 * @type {goog.ui.Menu}
 * @private
 */
Blockly.ContextMenu.menu_ = null;

/**
 * 按住右键（触屏是长按）弹出菜单后不松手，移到一项上再松开，就执行那一项。点开再点照旧。
 *
 * 菜单是按下时弹在指针处的，松手那一刻指针多半正压在第一项上 —— 从前就是因为原地松手
 * 也算数，切换变量、删除老被误触（见 addItem_ 里的 handleContextMenu）。所以松手要同时
 * 满足两条才算选择：离开过按下的位置（RELEASE_SLOP_），按住过一小会儿（RELEASE_MIN_MS_）。
 * @type {number}
 * @private
 */
Blockly.ContextMenu.RELEASE_SLOP_ = 8;

/**
 * @type {number}
 * @private
 */
Blockly.ContextMenu.RELEASE_MIN_MS_ = 150;

/**
 * 正在等松手时，撤掉那几个监听的函数。
 * @type {?function()}
 * @private
 */
Blockly.ContextMenu.releaseOff_ = null;

/**
 * 菜单是被一次还按着的按下弹出来的，就开始等它松手。
 * @param {!Event} e 弹出菜单的那个事件。
 * @private
 */
Blockly.ContextMenu.armRelease_ = function(e) {
  Blockly.ContextMenu.disarmRelease_();
  var type = e && e.type;
  var touch = type == 'touchstart' ||
      (type == 'pointerdown' && e.pointerType == 'touch');
  var mouse = (type == 'mousedown' || type == 'pointerdown') && !touch &&
      Blockly.utils.isRightButton(e);
  if ((!touch && !mouse) || typeof e.clientX != 'number') {
    return;
  }
  var fromX = e.clientX;
  var fromY = e.clientY;
  var since = Date.now();
  var button = e.button;
  var moved = false;
  var pointOf = function(ev) {
    var t = ev.changedTouches && ev.changedTouches[0];
    if (t) {
      return {x: t.clientX, y: t.clientY};
    }
    return typeof ev.clientX == 'number' ? {x: ev.clientX, y: ev.clientY} : null;
  };
  var onMove = function(ev) {
    var p = pointOf(ev);
    if (p && Math.abs(p.x - fromX) + Math.abs(p.y - fromY) >=
        Blockly.ContextMenu.RELEASE_SLOP_) {
      moved = true;
    }
  };
  var onUp = function(ev) {
    if (!touch && ev.button != button) {
      return;
    }
    Blockly.ContextMenu.disarmRelease_();
    var p = pointOf(ev);
    if (!p || !moved || Date.now() - since < Blockly.ContextMenu.RELEASE_MIN_MS_) {
      return;
    }
    var item = Blockly.ContextMenu.itemAt_(p.x, p.y);
    if (!item) {
      return;
    }
    // Windows 在松开右键之后才发 contextmenu。菜单这就收了，那一下会落到菜单底下的
    // 面板上，再弹出一张它自己的菜单。
    if (!touch) {
      Blockly.ContextMenu.swallowContextMenu_();
    }
    if (ev.cancelable) {
      ev.preventDefault();
    }
    item.performActionInternal(ev);
  };
  var moveType = touch ? 'touchmove' : 'mousemove';
  var upTypes = touch ? ['touchend', 'touchcancel'] : ['mouseup'];
  document.addEventListener(moveType, onMove, true);
  for (var i = 0; i < upTypes.length; i++) {
    document.addEventListener(upTypes[i], onUp, true);
  }
  Blockly.ContextMenu.releaseOff_ = function() {
    document.removeEventListener(moveType, onMove, true);
    for (var j = 0; j < upTypes.length; j++) {
      document.removeEventListener(upTypes[j], onUp, true);
    }
  };
};

/**
 * 不再等松手。
 * @private
 */
Blockly.ContextMenu.disarmRelease_ = function() {
  if (Blockly.ContextMenu.releaseOff_) {
    var off = Blockly.ContextMenu.releaseOff_;
    Blockly.ContextMenu.releaseOff_ = null;
    off();
  }
};

/**
 * 吃掉紧跟着的那一次 contextmenu（只等一会儿，没来就作废）。
 * @private
 */
Blockly.ContextMenu.swallowContextMenu_ = function() {
  var timer = 0;
  var eat = function(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    off();
  };
  // 下一次按下之前没来就作废：macOS 不会来，别把下一次右键吃掉。
  var off = function() {
    clearTimeout(timer);
    window.removeEventListener('contextmenu', eat, true);
    window.removeEventListener('mousedown', off, true);
  };
  window.addEventListener('contextmenu', eat, true);
  window.addEventListener('mousedown', off, true);
  timer = setTimeout(off, 400);
};

/**
 * 指针下是哪一个能执行的菜单项（一级菜单或展开着的子菜单里）。
 * 展开子菜单的那一行、置灰的项都不算。
 * @param {number} x 视口坐标。
 * @param {number} y 视口坐标。
 * @return {goog.ui.MenuItem} 那一项，没有就是 null。
 * @private
 */
Blockly.ContextMenu.itemAt_ = function(x, y) {
  var el = document.elementFromPoint(x, y);
  if (!el) {
    return null;
  }
  var menus = [Blockly.ContextMenu.submenu_, Blockly.ContextMenu.menu_];
  for (var i = 0; i < menus.length; i++) {
    var menu = menus[i];
    if (!menu || !menu.getElement() || !menu.getElement().contains(el)) {
      continue;
    }
    for (var j = 0, n = menu.getChildCount(); j < n; j++) {
      var child = menu.getChildAt(j);
      var dom = child && child.getElement();
      if (dom && dom.contains(el)) {
        if (!child.isEnabled() || !child.isVisible() ||
            Blockly.utils.hasClass(dom, 'blocklyContextMenuParent') ||
            typeof child.performActionInternal != 'function') {
          return null;
        }
        return child;
      }
    }
  }
  return null;
};

/**
 * Create the context menu object and populate it with the given options.
 * @param {!Array.<!Object>} options Array of menu options.
 * @param {boolean} rtl True if RTL, false if LTR.
 * @return {!goog.ui.Menu} The menu that will be shown on right click.
 * @private
 */
Blockly.ContextMenu.populate_ = function(options, rtl) {
  /* Here's what one option object looks like:
    {text: 'Make It So',
     enabled: true,
     callback: Blockly.MakeItSo}
  */
  var menu = new goog.ui.Menu();
  menu.setRightToLeft(rtl);
  Blockly.ContextMenu.closeSubmenu_();
  for (var i = 0, option; option = options[i]; i++) {
    if (option.submenu && option.submenu.length) {
      Blockly.ContextMenu.addSubmenuItem_(menu, option, rtl);
    } else {
      Blockly.ContextMenu.addItem_(menu, option, rtl);
    }
  }
  return menu;
};

/**
 * Add one plain option to a menu.
 * @param {!goog.ui.Menu} menu The menu to add to.
 * @param {!Object} option The option: text, enabled, callback, separator.
 * @param {boolean} rtl True if RTL, false if LTR.
 * @return {!goog.ui.MenuItem} The new item.
 * @private
 */
Blockly.ContextMenu.addItem_ = function(menu, option, rtl) {
  var menuItem = new goog.ui.MenuItem(option.text);
  menuItem.setRightToLeft(rtl);
  menu.addChild(menuItem, true);
  menuItem.setEnabled(option.enabled);
  if (option.separator) {
    menuItem.addClassName('goog-menu-separator');
  }
  if (option.enabled) {
    goog.events.listen(
        menuItem, option.eventType || goog.ui.Component.EventType.ACTION, option.callback);
    /*
     * 项上的 contextmenu 事件不当成点击。
     *
     * 右键按下时菜单就在指针附近弹出，Windows 上 contextmenu 事件在松开右键时才来；
     * 从前这里把它当成一次点击，松手时指针底下是哪一项就执行哪一项（切换变量、删除……），
     * 原地松手也算，很容易误触。按住右键移过去松开的选法由 armRelease_ 管，它要求离开过
     * 按下的位置。空函数是为了盖住 goog 默认行为之外的任何转发，不是漏写。
     */
    menuItem.handleContextMenu = function(/* e */) {};
  }
  return menuItem;
};

/**
 * 二级菜单。
 *
 * 选项带 `submenu`（一组普通选项）时，这一行只负责把它的子菜单展开：悬停、点击、
 * 右方向键都展开，悬停到同级别的其它行就收起。子菜单是另一个 goog.ui.Menu，跟一级
 * 菜单并排放在 WidgetDiv 里 —— 一级菜单自己 overflow 裁剪，放不进它里面；放在
 * WidgetDiv 里，菜单整个收起时（hideAndClearDom_）会被一起清掉。
 * @type {goog.ui.Menu}
 * @private
 */
Blockly.ContextMenu.submenu_ = null;

/**
 * 正展开着子菜单的那一行。
 * @type {goog.ui.MenuItem}
 * @private
 */
Blockly.ContextMenu.submenuOwner_ = null;

/**
 * 键盘退回父行时为真：这时的高亮不该再展开子菜单。
 * @type {boolean}
 * @private
 */
Blockly.ContextMenu.keepClosed_ = false;

/**
 * Add an option that opens a submenu.
 * @param {!goog.ui.Menu} menu The parent menu.
 * @param {!Object} option The option; `submenu` is an array of plain options.
 * @param {boolean} rtl True if RTL, false if LTR.
 * @private
 */
Blockly.ContextMenu.addSubmenuItem_ = function(menu, option, rtl) {
  var text = typeof option.text == 'string' ?
      Blockly.utils.createMenuOptionNode(option.text, rtl ? '‹' : '›') : option.text;
  var menuItem = new goog.ui.MenuItem(text);
  menuItem.setRightToLeft(rtl);
  menu.addChild(menuItem, true);
  menuItem.setEnabled(option.enabled !== false);
  menuItem.addClassName('blocklyContextMenuParent');
  if (option.separator) {
    menuItem.addClassName('goog-menu-separator');
  }
  if (option.enabled === false) {
    return;
  }
  var open = function(focus) {
    Blockly.ContextMenu.openSubmenu_(menu, menuItem, option.submenu, rtl, focus);
  };
  // 点这一行不是「选中」：别让 ACTION 冒到一级菜单上把整个菜单收掉。
  goog.events.listen(menuItem, goog.ui.Component.EventType.ACTION, function(e) {
    e.stopPropagation();
    open(true);
  });
  // 同上：右键松手不展开 / 不执行，只认左键点和键盘。
  menuItem.handleContextMenu = function(/* e */) {};
  goog.events.listen(menu, goog.ui.Component.EventType.HIGHLIGHT, function(e) {
    if (e.target == menuItem) {
      if (!Blockly.ContextMenu.keepClosed_) {
        open(false);
      }
    } else if (Blockly.ContextMenu.submenuOwner_ == menuItem) {
      /*
       * 斜着把指针挪向子菜单时会擦过下一行。稍等一下再收：到时候指针已经落在子
       * 菜单上就不收。
       */
      var submenu = Blockly.ContextMenu.submenu_;
      setTimeout(function() {
        if (Blockly.ContextMenu.submenu_ == submenu && submenu &&
            !submenu.getElement().matches(':hover')) {
          Blockly.ContextMenu.closeSubmenu_();
        }
      }, 150);
    }
  });
  // 右方向键（RTL 下是左）进子菜单。
  var handleKey = menuItem.handleKeyEventInternal;
  menuItem.handleKeyEventInternal = function(e) {
    if (e.keyCode == (rtl ? goog.events.KeyCodes.LEFT : goog.events.KeyCodes.RIGHT)) {
      open(true);
      return true;
    }
    return handleKey.call(this, e);
  };
};

/**
 * Show the submenu next to its parent item.
 * @param {!goog.ui.Menu} menu The parent menu.
 * @param {!goog.ui.MenuItem} owner The parent item.
 * @param {!Array.<!Object>} options The submenu's options.
 * @param {boolean} rtl True if RTL, false if LTR.
 * @param {boolean} focus Move keyboard focus into the submenu.
 * @private
 */
Blockly.ContextMenu.openSubmenu_ = function(menu, owner, options, rtl, focus) {
  if (Blockly.ContextMenu.submenuOwner_ != owner) {
    Blockly.ContextMenu.closeSubmenu_();
    var submenu = new goog.ui.Menu();
    submenu.setRightToLeft(rtl);
    for (var i = 0, option; option = options[i]; i++) {
      Blockly.ContextMenu.addItem_(submenu, option, rtl);
    }
    submenu.render(Blockly.WidgetDiv.DIV);
    var element = submenu.getElement();
    Blockly.utils.addClass(element, 'blocklyContextMenu');
    Blockly.utils.addClass(element, 'blocklyContextSubmenu');
    Blockly.bindEventWithChecks_(element, 'contextmenu', null, Blockly.utils.noEvent);
    goog.events.listen(submenu, goog.ui.Component.EventType.ACTION, Blockly.ContextMenu.hide);
    // 左方向键 / Esc 退回一级菜单，别把整个菜单收掉。
    goog.events.listen(element, goog.events.EventType.KEYDOWN, function(e) {
      if (e.keyCode == (rtl ? goog.events.KeyCodes.RIGHT : goog.events.KeyCodes.LEFT) ||
          e.keyCode == goog.events.KeyCodes.ESC) {
        e.preventDefault();
        e.stopPropagation();
        Blockly.ContextMenu.closeSubmenu_();
        // 高亮回父行会发 HIGHLIGHT，别让它又把子菜单打开。
        Blockly.ContextMenu.keepClosed_ = true;
        try {
          owner.setHighlighted(true);
        } finally {
          Blockly.ContextMenu.keepClosed_ = false;
        }
        menu.getElement().focus();
      }
    });
    // 指针从子菜单移回一级菜单的别的行（那一行可能早就高亮着、不会再发 HIGHLIGHT）。
    goog.events.listen(element, 'mouseleave', function() {
      setTimeout(function() {
        if (Blockly.ContextMenu.submenu_ == submenu && !element.matches(':hover') &&
            owner.getElement() && !owner.getElement().matches(':hover') &&
            menu.getElement() && menu.getElement().matches(':hover')) {
          Blockly.ContextMenu.closeSubmenu_();
        }
      }, 150);
    });
    Blockly.ContextMenu.submenu_ = submenu;
    Blockly.ContextMenu.submenuOwner_ = owner;
    Blockly.utils.addClass(owner.getElement(), 'blocklyContextMenuParentOpen');
    Blockly.ContextMenu.positionSubmenu_(owner, submenu, rtl);
    submenu.setAllowAutoFocus(true);
  }
  if (focus) {
    var sub = Blockly.ContextMenu.submenu_;
    sub.getElement().focus();
    sub.highlightFirst();
  }
};

/**
 * Put the submenu beside its parent item, flipping to the other side or
 * shifting up when it would leave the viewport.
 * @param {!goog.ui.MenuItem} owner The parent item.
 * @param {!goog.ui.Menu} submenu The submenu, already rendered.
 * @param {boolean} rtl True if RTL, false if LTR.
 * @private
 */
Blockly.ContextMenu.positionSubmenu_ = function(owner, submenu, rtl) {
  var element = submenu.getElement();
  var div = Blockly.WidgetDiv.DIV.getBoundingClientRect();
  var item = owner.getElement().getBoundingClientRect();
  var size = element.getBoundingClientRect();
  var viewWidth = document.documentElement.clientWidth;
  var viewHeight = document.documentElement.clientHeight;
  // 子菜单第一行对齐父行：往上让出子菜单自己的上内边距。
  var padTop = parseFloat(window.getComputedStyle(element).paddingTop) || 0;
  var gap = 4;
  var left = rtl ? item.left - size.width - gap : item.right + gap;
  if (!rtl && left + size.width > viewWidth) {
    left = item.left - size.width - gap;
  } else if (rtl && left < 0) {
    left = item.right + gap;
  }
  var top = item.top - padTop;
  if (top + size.height > viewHeight) {
    top = viewHeight - size.height;
  }
  top = Math.max(0, top);
  element.style.left = (left - div.left) + 'px';
  element.style.top = (top - div.top) + 'px';
};

/**
 * Close the open submenu, if any.
 * @private
 */
Blockly.ContextMenu.closeSubmenu_ = function() {
  var submenu = Blockly.ContextMenu.submenu_;
  var owner = Blockly.ContextMenu.submenuOwner_;
  Blockly.ContextMenu.submenu_ = null;
  Blockly.ContextMenu.submenuOwner_ = null;
  if (owner && owner.getElement()) {
    Blockly.utils.removeClass(owner.getElement(), 'blocklyContextMenuParentOpen');
  }
  if (submenu) {
    submenu.dispose();
  }
};

/**
 * Add the menu to the page and position it correctly.
 * @param {!goog.ui.Menu} menu The menu to add and position.
 * @param {!Event} e Mouse event for the right click that is making the context
 *     menu appear.
 * @param {boolean} rtl True if RTL, false if LTR.
 * @private
 */
Blockly.ContextMenu.position_ = function(menu, e, rtl) {
  // Record windowSize and scrollOffset before adding menu.
  var viewportBBox = Blockly.utils.getViewportBBox();
  // This one is just a point, but we'll pretend that it's a rect so we can use
  // some helper functions.
  var anchorBBox = {
    top: e.clientY + viewportBBox.top,
    bottom: e.clientY + viewportBBox.top,
    left: e.clientX + viewportBBox.left,
    right: e.clientX + viewportBBox.left
  };

  Blockly.ContextMenu.createWidget_(menu);
  var menuSize = Blockly.utils.uiMenu.getSize(menu);

  if (rtl) {
    Blockly.utils.uiMenu.adjustBBoxesForRTL(viewportBBox, anchorBBox, menuSize);
  }

  Blockly.WidgetDiv.positionWithAnchor(viewportBBox, anchorBBox, menuSize, rtl);
  // Calling menuDom.focus() has to wait until after the menu has been placed
  // correctly.  Otherwise it will cause a page scroll to get the misplaced menu
  // in view.  See issue #1329.
  menu.getElement().focus();
};

/**
 * Create and render the menu widget inside Blockly's widget div.
 * @param {!goog.ui.Menu} menu The menu to add to the widget div.
 * @private
 */
Blockly.ContextMenu.createWidget_ = function(menu) {
  var div = Blockly.WidgetDiv.DIV;
  menu.render(div);
  var menuDom = menu.getElement();
  Blockly.utils.addClass(menuDom, 'blocklyContextMenu');
  // Prevent system context menu when right-clicking a Blockly context menu.
  Blockly.bindEventWithChecks_(
      menuDom, 'contextmenu', null, Blockly.utils.noEvent);
  // Enable autofocus after the initial render to avoid issue #1329.
  menu.setAllowAutoFocus(true);
};

/**
 * Hide the context menu.
 */
Blockly.ContextMenu.hide = function() {
  Blockly.ContextMenu.disarmRelease_();
  Blockly.ContextMenu.menu_ = null;
  Blockly.ContextMenu.closeSubmenu_();
  Blockly.WidgetDiv.hideIfOwner(Blockly.ContextMenu);
  Blockly.ContextMenu.currentBlock = null;
  if (Blockly.ContextMenu.eventWrapper_) {
    Blockly.unbindEvent_(Blockly.ContextMenu.eventWrapper_);
  }
};

/**
 * Create a callback function that creates and configures a block,
 *   then places the new block next to the original.
 * @param {!Blockly.Block} block Original block.
 * @param {!Element} xml XML representation of new block.
 * @return {!Function} Function that creates a block.
 */
Blockly.ContextMenu.callbackFactory = function(block, xml) {
  return function() {
    Blockly.Events.disable();
    try {
      var newBlock = Blockly.Xml.domToBlock(xml, block.workspace);
      // Move the new block next to the old block.
      var xy = block.getRelativeToSurfaceXY();
      if (block.RTL) {
        xy.x -= Blockly.SNAP_RADIUS;
      } else {
        xy.x += Blockly.SNAP_RADIUS;
      }
      xy.y += Blockly.SNAP_RADIUS * 2;
      newBlock.moveBy(xy.x, xy.y);
    } finally {
      Blockly.Events.enable();
    }
    if (Blockly.Events.isEnabled() && !newBlock.isShadow()) {
      Blockly.Events.fire(new Blockly.Events.BlockCreate(newBlock));
    }
    newBlock.select();
  };
};

// Helper functions for creating context menu options.

/**
 * Make a context menu option for deleting the current block.
 * @param {!Blockly.BlockSvg} block The block where the right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.blockDeleteOption = function(block) {
  // Option to delete this block but not blocks lower in the stack.
  // Count the number of blocks that are nested in this block,
  // ignoring shadows and without ordering.
  var descendantCount = block.getDescendants(false, true).length;
  var nextBlock = block.getNextBlock();
  if (nextBlock) {
    // Blocks in the current stack would survive this block's deletion.
    descendantCount -= nextBlock.getDescendants(false, true).length;
  }
  var deleteOption = {
    text: Blockly.utils.createMenuOptionNode(descendantCount == 1 ? Blockly.Msg.DELETE_BLOCK :
      Blockly.Msg.DELETE_X_BLOCKS.replace('%1', String(descendantCount)), '⌫', 'var(--theme-error-color)'),
    /*
     * 「我就是那条删除」。
     *
     * 别处要接管这条（自制积木的定义就要，删它得先问问别的角色还在不在用），从前
     * 只能拿显示文字去比 `Blockly.Msg.DELETE_BLOCK`；可这行字在积木不止一块时是
     * 「删除 N 个积木」，比不上，接管就静静地不生效 —— 定义底下接了脚本（也就是
     * 正常的定义）正好落在这一边。
     */
    isDeleteOption: true,
    enabled: true,
    separator: true,
    callback: function() {
      const ws = block.workspace;
      const doDelete = function() {
        setTimeout(function() {
          ws.fireDeletionListeners(block);
        });
        Blockly.Events.setGroup(true);
        block.dispose(true, true);
        Blockly.Events.setGroup(false);
      };
      // 自制积木的定义走公用那道闸：它会问要不要连调用一起删（见
      // Procedures.canDeleteDefinition），答应了自己回头调 doDelete。
      if (block.type === Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE &&
          !Blockly.Procedures.canDeleteDefinition(block, doDelete)) {
        return false;
      }
      doDelete();
    }
  };
  return deleteOption;
};

/**
 * Make a context menu option for showing help for the current block.
 * @param {!Blockly.BlockSvg} block The block where the right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.blockHelpOption = function(block) {
  var url = (typeof block.helpUrl == 'function') ? block.helpUrl() : block.helpUrl;
  var helpOption = {
    enabled: !!url,
    text: Blockly.Msg.HELP,
    callback: function() {
      block.showHelp_();
    }
  };
  return helpOption;
};

/**
 * Make a context menu option for duplicating the current block.
 * @param {!Blockly.BlockSvg} block The block where the right-click originated.
 * @param {!Event} event Event that caused the context menu to open.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.blockDuplicateOption = function(block, event) {
  var duplicateOption = {
    text: Blockly.utils.createMenuOptionNode(Blockly.Msg.DUPLICATE, goog.userAgent.WINDOWS ? 'Ctrl C' : '⌘ C'),
    enabled: true,
    callback:
        Blockly.scratchBlocksUtils.duplicateAndDragCallback(block, event, undefined, true)
  };
  return duplicateOption;
};

/**
 * Make a context menu option for adding or removing comments on the current
 * block.
 * @param {!Blockly.BlockSvg} block The block where the right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.blockCommentOption = function(block) {
  var commentOption = {
    enabled: !goog.userAgent.IE
  };
  // If there's already a comment, add an option to delete it.
  if (block.comment) {
    commentOption.text = Blockly.Msg.REMOVE_COMMENT;
    commentOption.callback = function() {
      block.setCommentText(null);
    };
  } else {
    // If there's no comment, add an option to create a comment.
    commentOption.text = Blockly.Msg.ADD_COMMENT;
    commentOption.callback = function() {
      block.setCommentText('');
      block.comment.focus();
    };
  }
  return commentOption;
};

/**
 * Make a context menu option for undoing the most recent action on the
 * workspace.
 * @param {!Blockly.WorkspaceSvg} ws The workspace where the right-click
 *     originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.wsUndoOption = function(ws) {
  return {
    text: Blockly.utils.createMenuOptionNode(Blockly.Msg.UNDO, goog.userAgent.WINDOWS ? 'Ctrl Z' : '⌘ Z'),
    enabled: ws.hasUndoStack(),
    callback: ws.undo.bind(ws, false)
  };
};

/**
 * Make a context menu option for crate a frame on the workspace.
 * @param {Blockly.WorkspaceSvg} ws The workspace where the right-click
 *     originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.wsCreateFrameOption = function(ws) {
  return {
    text: Blockly.utils.createMenuOptionNode(Blockly.Msg.CREATE_FRAME, goog.userAgent.WINDOWS ? 'Ctrl A' : '⌘ A'),
    enabled: true,
    callback: function() {
      ws.setWaitingCreateFrameEnabled(true);
    }
  };
};

/**
 * Make a context menu option for duplicating the current frame.
 * @param {!Blockly.Frame} frame The frame where the right-click originated.
 * @param {!Event} event Event that caused the context menu to open.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.frameDuplicateOption = function(frame, event) {
  var deleteOption = {
    text: Blockly.utils.createMenuOptionNode(Blockly.Msg.DUPLICATE, goog.userAgent.WINDOWS ? 'Ctrl C' : '⌘ C'),
    enabled: true,
    callback: Blockly.scratchBlocksUtils.duplicateAndDragFrameCallback(frame, event)
  };
  return deleteOption;
};

Blockly.ContextMenu.frameSetColorOption = function(frame) {
  const element = Blockly.utils.createMenuOptionNode(Blockly.Msg.COLOR);
  const callback = function(color){
    frame.setColor(color);
    Blockly.ContextMenu.hide();
  };
  var deleteOption = {
    text: element,
    enabled: true,
    callback: function(e) {
      e.preventDefault();
      e.stopPropagation();
      Blockly.ColorSelector.show(e.target.element_, frame.color, callback);
    }
  };
  return deleteOption;
};

/**
 * Make a context menu option for deleting the current frame.
 * @param {!Blockly.BlockSvg} frame The frame where the right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.frameDeleteOption = function(frame) {
  var deleteOption = {
    text: Blockly.utils.createMenuOptionNode(Blockly.Msg.DELETE, '⌫', 'var(--theme-error-color)'),
    enabled: true,
    separator: true,
    callback: function() {
      Blockly.Events.setGroup(true);
      frame.dispose();
      Blockly.Events.setGroup(false);
    }
  };
  return deleteOption;
};

/**
 * Make a context menu option for cleaning up blocks on the frame, by
 * aligning them vertically.
 * @param {!Blockly.BlockSvg} frame The frame where the right-click originated.
 * @param {!boolean} enabled True if the option is enabled, false otherwise.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.frameCleanupOption = function(frame, enabled) {
  var deleteOption = {
    text: Blockly.Msg.CLEAN_UP,
    enabled: enabled,
    callback: function() {
      Blockly.Events.setGroup(true);
      frame.cleanUp();
      Blockly.Events.setGroup(false);
    }
  };
  return deleteOption;
};

/**
 * Make a context menu option for shrinking a frame onto its blocks.
 * @param {!Blockly.Frame} frame The frame the right-click originated on.
 * @param {boolean} enabled Whether the option can be chosen.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.frameFitToContentsOption = function(frame, enabled) {
  return {
    text: Blockly.Msg.FRAME_FIT_TO_CONTENTS,
    enabled: enabled,
    callback: function() {
      Blockly.Events.setGroup(true);
      frame.fitToContents();
      Blockly.Events.setGroup(false);
    }
  };
};

/**
 * Make a context menu option for redoing the most recent action on the
 * workspace.
 * @param {!Blockly.WorkspaceSvg} ws The workspace where the right-click
 *     originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.wsRedoOption = function(ws) {
  return {
    text: Blockly.utils.createMenuOptionNode(Blockly.Msg.REDO, goog.userAgent.WINDOWS ? 'Shift Ctrl Z' : '⇧ ⌘ Z'),
    enabled: ws.hasRedoStack(),
    callback: ws.undo.bind(ws, true)
  };
};

/**
 * Make a context menu option for cleaning up blocks on the workspace, by
 * aligning them vertically.
 * @param {!Blockly.WorkspaceSvg} ws The workspace where the right-click
 *     originated.
 * @param {number} numTopBlocks The number of top blocks on the workspace.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.wsCleanupOption = function(ws, numTopBlocks) {
  return {
    text: Blockly.Msg.CLEAN_UP,
    enabled: numTopBlocks > 1,
    callback: ws.cleanUp.bind(ws)
  };
};

/**
 * Helper function for toggling delete state on blocks on the workspace, to be
 * called from a right-click menu.
 * @param {!Array.<!Blockly.BlockSvg>} topBlocks The list of top blocks on the
 *     the workspace.
 * @param {boolean} shouldCollapse True if the blocks should be collapsed, false
 *     if they should be expanded.
 * @private
 */
Blockly.ContextMenu.toggleCollapseFn_ = function(topBlocks, shouldCollapse) {
  // Add a little animation to collapsing and expanding.
  var DELAY = 10;
  var ms = 0;
  for (var i = 0; i < topBlocks.length; i++) {
    var block = topBlocks[i];
    while (block) {
      setTimeout(block.setCollapsed.bind(block, shouldCollapse), ms);
      block = block.getNextBlock();
      ms += DELAY;
    }
  }
};

/**
 * Make a context menu option for collapsing all block stacks on the workspace.
 * @param {boolean} hasExpandedBlocks Whether there are any non-collapsed blocks
 *     on the workspace.
 * @param {!Array.<!Blockly.BlockSvg>} topBlocks The list of top blocks on the
 *     the workspace.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.wsCollapseOption = function(hasExpandedBlocks, topBlocks) {
  return {
    enabled: hasExpandedBlocks,
    text: Blockly.Msg.COLLAPSE_ALL,
    callback: function() {
      Blockly.ContextMenu.toggleCollapseFn_(topBlocks, true);
    }
  };
};

/**
 * Make a context menu option for expanding all block stacks on the workspace.
 * @param {boolean} hasCollapsedBlocks Whether there are any collapsed blocks
 *     on the workspace.
 * @param {!Array.<!Blockly.BlockSvg>} topBlocks The list of top blocks on the
 *     the workspace.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.wsExpandOption = function(hasCollapsedBlocks, topBlocks) {
  return {
    enabled: hasCollapsedBlocks,
    text: Blockly.Msg.EXPAND_ALL,
    callback: function() {
      Blockly.ContextMenu.toggleCollapseFn_(topBlocks, false);
    }
  };
};

/**
 * Make a context menu option for deleting the current workspace comment.
 * @param {!Blockly.WorkspaceCommentSvg} comment The workspace comment where the
 *     right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.commentDeleteOption = function(comment) {
  var deleteOption = {
    text: Blockly.Msg.DELETE,
    enabled: true,
    callback: function() {
      Blockly.Events.setGroup(true);
      comment.dispose(true, true);
      Blockly.Events.setGroup(false);
    }
  };
  return deleteOption;
};

/**
 * Make a context menu option for duplicating the current workspace comment.
 * @param {!Blockly.WorkspaceCommentSvg} comment The workspace comment where the
 *     right-click originated.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.commentDuplicateOption = function(comment) {
  var duplicateOption = {
    text: Blockly.Msg.DUPLICATE,
    enabled: true,
    callback: function() {
      Blockly.duplicate_(comment);
    }
  };
  return duplicateOption;
};

/**
 * Make a context menu option for adding a comment on the workspace.
 * @param {!Blockly.WorkspaceSvg} ws The workspace where the right-click
 *     originated.
 * @param {!Event} e The right-click mouse event.
 * @return {!Object} A menu option, containing text, enabled, and a callback.
 * @package
 */
Blockly.ContextMenu.workspaceCommentOption = function(ws, e) {
  // Helper function to create and position a comment correctly based on the
  // location of the mouse event.
  var addWsComment = function() {
    // Disable events while this comment is getting created
    // so that we can fire a single create event for this comment
    // at the end (instead of CommentCreate followed by CommentMove,
    // which results in unexpected undo behavior).
    var disabled = false;
    if (Blockly.Events.isEnabled()) {
      Blockly.Events.disable();
      disabled = true;
    }
    var comment = new Blockly.WorkspaceCommentSvg(
        ws, '', Blockly.WorkspaceCommentSvg.DEFAULT_SIZE,
        Blockly.WorkspaceCommentSvg.DEFAULT_SIZE, false);

    var injectionDiv = ws.getInjectionDiv();
    // Bounding rect coordinates are in client coordinates, meaning that they
    // are in pixels relative to the upper left corner of the visible browser
    // window.  These coordinates change when you scroll the browser window.
    var boundingRect = injectionDiv.getBoundingClientRect();
    // The client coordinates offset by the injection div's upper left corner.
    var clientOffsetPixels = new goog.math.Coordinate(
        e.clientX - boundingRect.left, e.clientY - boundingRect.top);

    // The offset in pixels between the main workspace's origin and the upper
    // left corner of the injection div.
    var mainOffsetPixels = ws.getOriginOffsetInPixels();

    // The position of the new comment in pixels relative to the origin of the
    // main workspace.
    var finalOffsetPixels = goog.math.Coordinate.difference(clientOffsetPixels,
        mainOffsetPixels);

    // The position of the new comment in main workspace coordinates.
    var finalOffsetMainWs = finalOffsetPixels.scale(1 / ws.scale);

    var commentX = finalOffsetMainWs.x;
    var commentY = finalOffsetMainWs.y;
    comment.moveBy(commentX, commentY);
    if (ws.rendered) {
      comment.initSvg();
      comment.render(false);
      comment.select();
    }
    if (disabled) {
      Blockly.Events.enable();
    }
    Blockly.WorkspaceComment.fireCreateEvent(comment);
  };

  var wsCommentOption = {enabled: true};
  wsCommentOption.text = Blockly.Msg.ADD_COMMENT;
  wsCommentOption.callback = function() {
    addWsComment();
  };
  return wsCommentOption;
};

/**
 * Add a dynamic insertion menu item.
 * @param {!Function} callback The callback function called before menu is displayed if conditions are met.
 * @param {!Object} config The configuration options for the insertion condition.
 * @return {!string} The id of the item.
 */
Blockly.ContextMenu.addDynamicMenuItem = function(callback, config) {
  const id = Blockly.utils.genUid();
  Blockly.ContextMenu.appendedMenuItems_.set(id, {callback, config});
  return id;
};

/**
 * Delete a dynamic insertion menu item.
 * @param {!string} id The id of the item.
 */
Blockly.ContextMenu.deleteDynamicMenuItem = function(id) {
  Blockly.ContextMenu.appendedMenuItems_.delete(id);
};

/**
 * Delete all dynamic insertion menu item.
 */
Blockly.ContextMenu.clearDynamicMenuItems = function() {
  Blockly.ContextMenu.appendedMenuItems_ = [];
};

/**
 * Add a dynamic insertion menu item.
 * @param {!Event} e Mouse event.
 * @param {!Array.<!Object>} options Array of menu options.
 */
Blockly.ContextMenu.appendDynamicMenuItem = function(e, options) {
  let targetFlyout, targetBlock, targetFrame, targetComment, target = null;

  const gesture = Blockly.mainWorkspace.currentGesture_;
  if (gesture) {
    targetFlyout = gesture.flyout_;
    targetBlock = gesture.targetBlock_;
    targetFrame = gesture.startFrame_;
    targetComment = gesture.startBubble_;
    target = targetBlock || targetComment || targetFrame;
  }

  Blockly.ContextMenu.appendedMenuItems_.forEach(item => {
    const {callback, config: { targetNames = [] }} = item;
    const injectable = targetNames.reduce((tag, item) => {
      switch (item) {
        case 'workspace':
          return tag || (!targetFlyout && !target);
        case 'blocks':
          return tag || (!targetFlyout && targetBlock);
        case 'frame':
          return tag || (!targetFlyout && targetFrame) ;
        case 'comment':
          return tag || (!targetFlyout && targetComment);
        case 'toolbox':
          return tag || targetFlyout;
        default:
          break;
      }
    }, false);

    if (injectable) {
      try {
        options = callback(options, target, e);
      } catch (e) {
        console.error('Dynamic menu item insertion failed: ', e);
      }
    }
  });
};

Blockly.ContextMenu.hideBlocks = function(block) {
  return {
    text: '隐藏该段代码',
    enabled: true,
    callback: function() {
      var rootBlock = block.getRootBlock();
      rootBlock.toggleHidden();
    }
  };
};

Blockly.ContextMenu.showBlocks = function(ws) {
  var hiddenBlocks = Object.keys(ws.blockDB_).filter(function(blockId) {
    return ws.blockDB_[blockId].hidden;
  }).map(function(blockId) {
    return ws.blockDB_[blockId];
  });

  return {
    text: '显示隐藏的' + hiddenBlocks.length + '组代码块',
    enabled: Boolean(hiddenBlocks.length),
    callback: function() {
      Blockly.Events.setGroup(true);
      hiddenBlocks.forEach(function(block) {
        block.toggleHidden();
      });
      Blockly.Events.setGroup(false);
    }
  };
};

// End helper functions for creating context menu options.

if (!goog.global['Blockly']) {
  goog.global['Blockly'] = {};
}
if (!goog.global['Blockly']['ContextMenu']) {
  goog.global['Blockly']['ContextMenu'] = {};
}
goog.global['Blockly']['ContextMenu']['show'] = Blockly.ContextMenu.show;
goog.global['Blockly']['ContextMenu']['hide'] = Blockly.ContextMenu.hide;
goog.global['Blockly']['ContextMenu']['addDynamicMenuItem'] = Blockly.ContextMenu.addDynamicMenuItem;
goog.global['Blockly']['ContextMenu']['deleteDynamicMenuItem'] = Blockly.ContextMenu.deleteDynamicMenuItem;
goog.global['Blockly']['ContextMenu']['clearDynamicMenuItems'] = Blockly.ContextMenu.clearDynamicMenuItems;
