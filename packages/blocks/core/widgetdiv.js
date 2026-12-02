/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2013 Google Inc.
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
 * @fileoverview A div that floats on top of Blockly.  This singleton contains
 *     temporary HTML UI widgets that the user is currently interacting with.
 *     E.g. text input areas, colour pickers, context menus.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

/**
 * @name Blockly.WidgetDiv
 * @namespace
 **/
goog.provide('Blockly.WidgetDiv');

goog.require('Blockly.Css');
goog.require('goog.dom');
goog.require('goog.dom.TagName');
goog.require('goog.style');


/**
 * The HTML container.  Set once by Blockly.WidgetDiv.createDom.
 * @type {Element}
 */
Blockly.WidgetDiv.DIV = null;

/**
 * The object currently using this container.
 * @type {Object}
 * @private
 */
Blockly.WidgetDiv.owner_ = null;

/**
 * Optional cleanup function set by whichever object uses the widget.
 * This is called as soon as a dispose is desired. If the dispose should
 * be animated, the animation should start on the call of dispose_.
 * @type {Function}
 * @private
 */
Blockly.WidgetDiv.dispose_ = null;

/**
 * Optional function called at the end of a dispose animation.
 * Set by whichever object is using the widget.
 * @type {Function}
 * @private
 */
Blockly.WidgetDiv.disposeAnimationFinished_ = null;

/**
 * Timer ID for the dispose animation.
 * @type {number}
 * @private
 */
Blockly.WidgetDiv.disposeAnimationTimer_ = null;

/**
 * Length of time in seconds for the dispose animation.
 * @type {number}
 * @private
 */
Blockly.WidgetDiv.disposeAnimationTimerLength_ = 0;


/**
 * Create the widget div and inject it onto the page.
 */
Blockly.WidgetDiv.createDom = function() {
  if (Blockly.WidgetDiv.DIV) {
    return;  // Already created.
  }
  // Create an HTML container for popup overlays (e.g. editor widgets).
  Blockly.WidgetDiv.DIV =
      goog.dom.createDom(goog.dom.TagName.DIV, 'blocklyWidgetDiv');
  document.body.appendChild(Blockly.WidgetDiv.DIV);
};

/**
 * 盯着「占用者所属的那块工作区还看不看得见」的定时器。
 * @type {number}
 * @private
 */
Blockly.WidgetDiv.hostWatchTimer_ = null;

/**
 * 多久查一次工作区还看不看得见，毫秒。
 *
 * 轮询而不是监听：这块浮层可能被任何东西藏起来（标签页切走、祖先 display:none、
 * visibility:hidden、content-visibility），没有哪一个事件能全覆盖，而它只在编辑器
 * 开着的那几秒里跑，代价可以忽略。
 * @const
 */
Blockly.WidgetDiv.HOST_WATCH_MS = 250;

/**
 * 一个元素现在是不是真的画在屏幕上。
 *
 * **不能用 `offsetWidth > 0` 判断**：标签页被切走时，那些面板往往还挂在 DOM 上、盒子
 * 也还是有尺寸的，只是被 `visibility` 或者别的方式藏了起来。
 * @param {Element} el 要看的元素。
 * @return {boolean} 看得见返回 true。
 */
Blockly.WidgetDiv.isHostVisible_ = function(el) {
  if (!el) {
    // 占用者没说自己挂在哪儿，那就没什么可判的，当它看得见。
    return true;
  }
  if (el.isConnected === false) {
    return false;
  }
  if (el.checkVisibility) {
    return el.checkVisibility({
      visibilityProperty: true, contentVisibilityAuto: true,
      checkVisibilityCSS: true
    });
  }
  // 老浏览器兜底：只查得出 display:none 这一类。
  return !!(el.getClientRects && el.getClientRects().length);
};

/**
 * 占用者所属的那块工作区现在还看得见吗。
 * @return {boolean} 看得见（或者无从判断）返回 true。
 */
Blockly.WidgetDiv.isOwnerVisible = function() {
  var owner = Blockly.WidgetDiv.owner_;
  var host = owner && owner.getHostElement_ && owner.getHostElement_();
  return Blockly.WidgetDiv.isHostVisible_(host);
};

/**
 * 开始盯着工作区。
 * @private
 */
Blockly.WidgetDiv.startHostWatch_ = function() {
  Blockly.WidgetDiv.stopHostWatch_();
  var owner = Blockly.WidgetDiv.owner_;
  if (!owner || !owner.getHostElement_) {
    return;
  }
  Blockly.WidgetDiv.hostWatchTimer_ = window.setInterval(function() {
    if (!Blockly.WidgetDiv.isVisible()) {
      Blockly.WidgetDiv.stopHostWatch_();
      return;
    }
    if (!Blockly.WidgetDiv.isOwnerVisible()) {
      /*
       * 工作区被切走了（换标签页、换角色、面板被关掉），可这块浮层是挂在 document
       * 上的，跟那个面板没有父子关系，自己一无所知 —— 于是它会一直浮在造型编辑器
       * 上面，用户怎么点都关不掉。
       *
       * 收起走的是正常路径：值照常提交回字段，用户切走前打的字不会丢。已经看不见了
       * 就别再花两百毫秒放收起动画（见 wantsDisposeAnimation_）。
       */
      Blockly.WidgetDiv.hide(true);
    }
  }, Blockly.WidgetDiv.HOST_WATCH_MS);
};

/**
 * 不盯了。
 * @private
 */
Blockly.WidgetDiv.stopHostWatch_ = function() {
  if (Blockly.WidgetDiv.hostWatchTimer_) {
    window.clearInterval(Blockly.WidgetDiv.hostWatchTimer_);
    Blockly.WidgetDiv.hostWatchTimer_ = null;
  }
};

/**
 * Initialize and display the widget div.  Close the old one if needed.
 * @param {!Object} newOwner The object that will be using this container.
 * @param {boolean} rtl Right-to-left (true) or left-to-right (false).
 * @param {Function=} opt_dispose Optional cleanup function to be run when the widget
 *   is closed. If the dispose is animated, this function must start the animation.
 * @param {Function=} opt_disposeAnimationFinished Optional cleanup function to be run
 *   when the widget is done animating and must disappear.
 * @param {number=} opt_disposeAnimationTimerLength Length of animation time in seconds
     if a dispose animation is provided.
 */
Blockly.WidgetDiv.show = function(newOwner, rtl, opt_dispose,
    opt_disposeAnimationFinished, opt_disposeAnimationTimerLength) {
  Blockly.WidgetDiv.hide();
  Blockly.WidgetDiv.owner_ = newOwner;
  // An editor opens over the text its field is showing, and that text may be
  // painted on the label canvas rather than by the field itself.  Repaint so
  // the field takes its own text back before the editor covers it.
  Blockly.WidgetDiv.repaintLabels_(newOwner);
  Blockly.WidgetDiv.dispose_ = opt_dispose;
  Blockly.WidgetDiv.disposeAnimationFinished_ = opt_disposeAnimationFinished;
  Blockly.WidgetDiv.disposeAnimationTimerLength_ = opt_disposeAnimationTimerLength;
  // Temporarily move the widget to the top of the screen so that it does not
  // cause a scrollbar jump in Firefox when displayed.
  var xy = goog.style.getViewportPageOffset(document);
  Blockly.WidgetDiv.DIV.style.top = xy.y + 'px';
  Blockly.WidgetDiv.DIV.style.direction = rtl ? 'rtl' : 'ltr';
  Blockly.WidgetDiv.DIV.style.display = 'block';
  Blockly.WidgetDiv.startHostWatch_();
};

/**
 *  Repositions the widgetDiv on window resize. If it doesn't know how to
 *  calculate the new position, it wll just hide it instead.
 */
Blockly.WidgetDiv.repositionForWindowResize = function() {
  /*
   * 让占用者先自己摆。
   *
   * 长文本展开面板不是贴着字段画的（它有自己的尺寸、绕着积木避让），底下那套「按
   * 字段的包围盒摆过去」会把它一把打回药丸的位置和高度。
   */
  var owner = Blockly.WidgetDiv.owner_;
  if (owner && owner.repositionWidget_ && owner.repositionWidget_()) {
    return;
  }
  // This condition mainly catches the widget div when it is being used as a
  // text input.  It is important not to close it in this case because on Android,
  // when a field is focused, the soft keyboard opens triggering a window resize
  // event and we want the widget div to stick around so users can type into it.
  if (Blockly.WidgetDiv.owner_
      && Blockly.WidgetDiv.owner_.getScaledBBox_
      && Blockly.WidgetDiv.owner_.getSize) {
    var widgetScaledBBox = Blockly.WidgetDiv.owner_.getScaledBBox_();
    var widgetSize = Blockly.WidgetDiv.owner_.getSize();
    Blockly.WidgetDiv.positionInternal_(widgetScaledBBox.left, widgetScaledBBox.top,
        widgetSize.height);
  } else {
    Blockly.WidgetDiv.hide();
  }
};

/**
 * Destroy the widget and hide the div.
 * @param {boolean=} opt_noAnimate If set, animation will not be run for the hide.
 */
Blockly.WidgetDiv.hide = function(opt_noAnimate) {
  var wasOwner = Blockly.WidgetDiv.owner_;
  /*
   * 占用者可以否决「不要动画」。
   *
   * `Blockly.hideChaff` 是拿 true 调进来的 —— 一开始拖动就该立刻让路，对一个贴在字
   * 段上的小编辑器这没问题。但长文本展开面板是一整块浮起来的东西，收起动画是它的一
   * 部分：点面板外面提交时「啪」地消失，用户会以为自己刚才弄丢了什么。
   */
  if (opt_noAnimate && wasOwner && wasOwner.wantsDisposeAnimation_ &&
      wasOwner.wantsDisposeAnimation_()) {
    opt_noAnimate = false;
  }
  if (wasOwner) {
    // Give the label canvas the field back once the editor is out of the way.
    setTimeout(function() {
      Blockly.WidgetDiv.repaintLabels_(wasOwner);
    }, 0);
  }

  if (Blockly.WidgetDiv.disposeAnimationTimer_) {
    // An animation timer is set already.
    // This happens when a previous widget was animating out,
    // but Blockly is hiding the widget to create a new one.
    // So, short-circuit the animation and clear the timer.
    window.clearTimeout(Blockly.WidgetDiv.disposeAnimationTimer_);
    Blockly.WidgetDiv.disposeAnimationFinished_ && Blockly.WidgetDiv.disposeAnimationFinished_();
    Blockly.WidgetDiv.disposeAnimationFinished_ = null;
    Blockly.WidgetDiv.disposeAnimationTimer_ = null;
    Blockly.WidgetDiv.owner_ = null;
    Blockly.WidgetDiv.hideAndClearDom_();
  } else if (Blockly.WidgetDiv.isVisible()) {
    // No animation timer set, but the widget is visible
    // Start animation out (or immediately hide)
    Blockly.WidgetDiv.dispose_ && Blockly.WidgetDiv.dispose_();
    Blockly.WidgetDiv.dispose_ = null;
    // If we want to animate out, set the appropriate timer for final dispose.
    if (Blockly.WidgetDiv.disposeAnimationFinished_ && !opt_noAnimate) {
      Blockly.WidgetDiv.disposeAnimationTimer_ = window.setTimeout(
          Blockly.WidgetDiv.hide, // Come back to hide and take the first branch.
          Blockly.WidgetDiv.disposeAnimationTimerLength_ * 1000
      );
    } else {
      // No timer provided (or no animation desired) - auto-hide the DOM now.
      Blockly.WidgetDiv.disposeAnimationFinished_ && Blockly.WidgetDiv.disposeAnimationFinished_();
      Blockly.WidgetDiv.disposeAnimationFinished_ = null;
      Blockly.WidgetDiv.owner_ = null;
      Blockly.WidgetDiv.hideAndClearDom_();
    }
  }
};

/**
 * Repaint the label canvas of the workspace a field belongs to, if it has one.
 * @param {Object} owner Whatever is using the widget; only fields matter here.
 * @private
 */
Blockly.WidgetDiv.repaintLabels_ = function(owner) {
  var block = owner && owner.sourceBlock_;
  var workspace = block && block.workspace;
  if (workspace && workspace.textLayer) {
    // Nothing moved, so the layer would otherwise leave the canvas alone.
    workspace.textLayer.invalidate();
    workspace.textLayer.draw();
  }
};

/**
 * Hide all DOM for the WidgetDiv, and clear its children.
 * @private
 */
Blockly.WidgetDiv.hideAndClearDom_ = function() {
  Blockly.WidgetDiv.stopHostWatch_();
  Blockly.WidgetDiv.DIV.style.display = 'none';
  Blockly.WidgetDiv.DIV.style.left = '';
  Blockly.WidgetDiv.DIV.style.top = '';
  Blockly.WidgetDiv.DIV.style.height = '';
  goog.dom.removeChildren(Blockly.WidgetDiv.DIV);
};

/**
 * Is the container visible?
 * @return {boolean} True if visible.
 */
Blockly.WidgetDiv.isVisible = function() {
  return !!Blockly.WidgetDiv.owner_;
};

/**
 * Destroy the widget and hide the div if it is being used by the specified
 *   object.
 * @param {!Object} oldOwner The object that was using this container.
 */
Blockly.WidgetDiv.hideIfOwner = function(oldOwner) {
  if (Blockly.WidgetDiv.owner_ == oldOwner) {
    Blockly.WidgetDiv.hide();
  }
};

/**
 * 收起属于某个工作区的编辑器。
 *
 * 承载工作区的那个面板被切走 / 卸载时调这个，别调 `Blockly.hideChaff` —— 这个应用里
 * 同时开着好几个工作区，hideChaff 会把别的、还看得见的那个工作区上正开着的编辑器也
 * 一起关掉。
 *
 * 值照常提交（走 dispose_ 那条路），用户切走前打的字不会丢。
 * @param {Object} workspace 被切走的那个工作区。
 */
Blockly.WidgetDiv.hideIfWorkspace = function(workspace) {
  var owner = Blockly.WidgetDiv.owner_;
  var block = owner && owner.sourceBlock_;
  if (workspace && block && block.workspace === workspace) {
    // 都看不见了，收起动画放给谁看，直接收。
    Blockly.WidgetDiv.hide(true);
  }
  var dd = Blockly.DropDownDiv;
  if (dd && dd.owner_ && dd.owner_.sourceBlock_ &&
      dd.owner_.sourceBlock_.workspace === workspace) {
    dd.hideWithoutAnimation();
  }
};

/**
 * Position the widget at a given location.  Prevent the widget from going
 * offscreen top or left (right in RTL).
 * @param {number} anchorX Horizontal location (window coordinates, not body).
 * @param {number} anchorY Vertical location (window coordinates, not body).
 * @param {!goog.math.Size} windowSize Height/width of window.
 * @param {!goog.math.Coordinate} scrollOffset X/y of window scrollbars.
 * @param {boolean} rtl True if RTL, false if LTR.
 */
Blockly.WidgetDiv.position = function(anchorX, anchorY, windowSize,
    scrollOffset, rtl) {
  // Don't let the widget go above the top edge of the window.
  if (anchorY < scrollOffset.y) {
    anchorY = scrollOffset.y;
  }
  if (rtl) {
    // Don't let the widget go right of the right edge of the window.
    if (anchorX > windowSize.width + scrollOffset.x) {
      anchorX = windowSize.width + scrollOffset.x;
    }
  } else {
    // Don't let the widget go left of the left edge of the window.
    if (anchorX < scrollOffset.x) {
      anchorX = scrollOffset.x;
    }
  }
  Blockly.WidgetDiv.positionInternal_(anchorX, anchorY, windowSize.height);
};

/**
 * Set the widget div's position and height.  This function does nothing clever:
 * it will not ensure that your widget div ends up in the visible window.
 * @param {number} x Horizontal location (window coordinates, not body).
 * @param {number} y Vertical location (window coordinates, not body).
 * @param {number} height The height of the widget div (pixels).
 * @private
 */
Blockly.WidgetDiv.positionInternal_ = function(x, y, height) {
  Blockly.WidgetDiv.DIV.style.left = x + 'px';
  Blockly.WidgetDiv.DIV.style.top = y + 'px';
  Blockly.WidgetDiv.DIV.style.height = height + 'px';
};

/**
 * Position the widget div based on an anchor rectangle.
 * The widget should be placed adjacent to but not overlapping the anchor
 * rectangle.  The preferred position is directly below and aligned to the left
 * (ltr) or right (rtl) side of the anchor.
 * @param {!Object} viewportBBox The bounding rectangle of the current viewport,
 *     in window coordinates.
 * @param {!Object} anchorBBox The bounding rectangle of the anchor, in window
 *     coordinates.
 * @param {!goog.math.Size} widgetSize The size of the widget that is inside the
 *     widget div, in window coordinates.
 * @param {boolean} rtl Whether the workspace is in RTL mode.  This determines
 *     horizontal alignment.
 * @package
 */
Blockly.WidgetDiv.positionWithAnchor = function(viewportBBox, anchorBBox,
    widgetSize, rtl) {
  var y = Blockly.WidgetDiv.calculateY_(viewportBBox, anchorBBox, widgetSize);
  var x = Blockly.WidgetDiv.calculateX_(viewportBBox, anchorBBox, widgetSize,
      rtl);

  if (y < 0) {
    Blockly.WidgetDiv.positionInternal_(x, 0, widgetSize.height + y);
  }
  else {
    Blockly.WidgetDiv.positionInternal_(x, y, widgetSize.height);
  }
};

/**
 * Calculate an x position (in window coordinates) such that the widget will not
 * be offscreen on the right or left.
 * @param {!Object} viewportBBox The bounding rectangle of the current viewport,
 *     in window coordinates.
 * @param {!Object} anchorBBox The bounding rectangle of the anchor, in window
 *     coordinates.
 * @param {goog.math.Size} widgetSize The dimensions of the widget inside the
 *     widget div.
 * @param {boolean} rtl Whether the Blockly workspace is in RTL mode.
 * @return {number} A valid x-coordinate for the top left corner of the widget
 *     div, in window coordinates.
 * @private
 */
Blockly.WidgetDiv.calculateX_ = function(viewportBBox, anchorBBox, widgetSize,
    rtl) {
  if (rtl) {
    // Try to align the right side of the field and the right side of the widget.
    var widgetLeft = anchorBBox.right - widgetSize.width;
    // Don't go offscreen left.
    var x = Math.max(widgetLeft, viewportBBox.left);
    // But really don't go offscreen right:
    return Math.min(x, viewportBBox.right - widgetSize.width);
  } else {
    // Try to align the left side of the field and the left side of the widget.
    // Don't go offscreen right.
    var x = Math.min(anchorBBox.left,
        viewportBBox.right - widgetSize.width);
    // But left is more important, because that's where the text is.
    return Math.max(x, viewportBBox.left);
  }
};

/**
 * Calculate a y position (in window coordinates) such that the widget will not
 * be offscreen on the top or bottom.
 * @param {!Object} viewportBBox The bounding rectangle of the current viewport,
 *     in window coordinates.
 * @param {!Object} anchorBBox The bounding rectangle of the anchor, in window
 *     coordinates.
 * @param {goog.math.Size} widgetSize The dimensions of the widget inside the
 *     widget div.
 * @return {number} A valid y-coordinate for the top left corner of the widget
 *     div, in window coordinates.
 * @private
 */
Blockly.WidgetDiv.calculateY_ = function(viewportBBox, anchorBBox, widgetSize) {
  // Flip the widget vertically if off the bottom.
  if (anchorBBox.bottom + widgetSize.height >=
      viewportBBox.bottom) {
    // The bottom of the widget is at the top of the field.
    return anchorBBox.top - widgetSize.height;
    // The widget could go off the top of the window, but it would also go off
    // the bottom.  The window is just too small.
  } else {
    // The top of the widget is at the bottom of the field.
    return anchorBBox.bottom;
  }
};
