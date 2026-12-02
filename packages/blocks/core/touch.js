/**
 * @license
 * Visual Blocks Editor
 *
 * Copyright 2016 Google Inc.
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
 * @fileoverview Touch handling for Blockly.
 * @author fenichel@google.com (Rachel Fenichel)
 */
'use strict';

/**
 * @name Blockly.Touch
 * @namespace
 **/
goog.provide('Blockly.Touch');

goog.require('goog.events');
goog.require('goog.events.BrowserFeature');
goog.require('goog.string');


/**
 * Which touch events are we currently paying attention to?
 * @type {DOMString}
 * @private
 */
Blockly.Touch.touchIdentifier_ = null;

/**
 * The TOUCH_MAP lookup dictionary specifies additional touch events to fire,
 * in conjunction with mouse events.
 * @type {Object}
 */
Blockly.Touch.TOUCH_MAP = {};
if (goog.events.BrowserFeature.TOUCH_ENABLED) {
  Blockly.Touch.TOUCH_MAP = {
    'mousedown': ['touchstart'],
    'mousemove': ['touchmove'],
    'mouseup': ['touchend', 'touchcancel']
  };
}

/**
 * PID of queued long-press task.
 * @private
 */
Blockly.longPid_ = 0;

/**
 * Context menus on touch devices are activated using a long-press.
 * Unfortunately the contextmenu touch event is currently (2015) only supported
 * by Chrome.  This function is fired on any touchstart event, queues a task,
 * which after about a second opens the context menu.  The tasks is killed
 * if the touch event terminates early.
 * @param {!Event} e Touch start event.
 * @param {Blockly.Gesture} gesture The gesture that triggered this longStart.
 * @private
 */
Blockly.longStart_ = function(e, gesture) {
  Blockly.longStop_();
  // Punt on multitouch events.
  if (e.changedTouches.length != 1) {
    return;
  }
  Blockly.longPid_ = setTimeout(function() {
    e.button = 2;  // Simulate a right button click.
    // e was a touch event.  It needs to pretend to be a mouse event.
    e.clientX = e.changedTouches[0].clientX;
    e.clientY = e.changedTouches[0].clientY;

    // Let the gesture route the right-click correctly.
    if (gesture) {
      gesture.handleRightClick(e);
    }
  }, Blockly.LONGPRESS);
};

/**
 * Nope, that's not a long-press.  Either touchend or touchcancel was fired,
 * or a drag hath begun.  Kill the queued long-press task.
 * @private
 */
Blockly.longStop_ = function() {
  if (Blockly.longPid_) {
    clearTimeout(Blockly.longPid_);
    Blockly.longPid_ = 0;
  }
};

/**
 * Clear the touch identifier that tracks which touch stream to pay attention
 * to.  This ends the current drag/gesture and allows other pointers to be
 * captured.
 */
Blockly.Touch.clearTouchIdentifier = function() {
  Blockly.Touch.touchIdentifier_ = null;
};

/**
 * Decide whether Blockly should handle or ignore this event.
 * Mouse and touch events require special checks because we only want to deal
 * with one touch stream at a time.  All other events should always be handled.
 * @param {!Event} e The event to check.
 * @return {boolean} True if this event should be passed through to the
 *     registered handler; false if it should be blocked.
 */
Blockly.Touch.shouldHandleEvent = function(e) {
  return !Blockly.Touch.isMouseOrTouchEvent(e) ||
      Blockly.Touch.checkTouchIdentifier(e);
};

/**
 * Get the touch identifier from the given event.  If it was a mouse event, the
 * identifier is the string 'mouse'.
 * @param {!Event} e Mouse event or touch event.
 * @return {string} The touch identifier from the first changed touch, if
 *     defined.  Otherwise 'mouse'.
 */
Blockly.Touch.getTouchIdentifierFromEvent = function(e) {
  return (e.changedTouches && e.changedTouches[0] &&
      e.changedTouches[0].identifier != undefined &&
      e.changedTouches[0].identifier != null) ?
      e.changedTouches[0].identifier : 'mouse';
};

/**
 * Check whether the touch identifier on the event matches the current saved
 * identifier.  If there is no identifier, that means it's a mouse event and
 * we'll use the identifier "mouse".  This means we won't deal well with
 * multiple mice being used at the same time.  That seems okay.
 * If the current identifier was unset, save the identifier from the
 * event.  This starts a drag/gesture, during which touch events with other
 * identifiers will be silently ignored.
 * @param {!Event} e Mouse event or touch event.
 * @return {boolean} Whether the identifier on the event matches the current
 *     saved identifier.
 */
Blockly.Touch.checkTouchIdentifier = function(e) {
  var identifier = Blockly.Touch.getTouchIdentifierFromEvent(e);

  // if (Blockly.touchIdentifier_ )is insufficient because Android touch
  // identifiers may be zero.
  if (Blockly.Touch.touchIdentifier_ != undefined &&
      Blockly.Touch.touchIdentifier_ != null) {
    // We're already tracking some touch/mouse event.  Is this from the same
    // source?
    return Blockly.Touch.touchIdentifier_ == identifier;
  }
  if (e.type == 'mousedown' || e.type == 'touchstart') {
    // No identifier set yet, and this is the start of a drag.  Set it and
    // return.
    Blockly.Touch.touchIdentifier_ = identifier;
    return true;
  }
  // There was no identifier yet, but this wasn't a start event so we're going
  // to ignore it.  This probably means that another drag finished while this
  // pointer was down.
  return false;
};

/**
 * Set an event's clientX and clientY from its first changed touch.  Use this to
 * make a touch event work in a mouse event handler.
 * @param {!Event} e A touch event.
 */
Blockly.Touch.setClientFromTouch = function(e) {
  if (Blockly.utils.startsWith(e.type, 'touch')) {
    // Map the touch event's properties to the event.
    var touchPoint = e.changedTouches[0];
    e.clientX = touchPoint.clientX;
    e.clientY = touchPoint.clientY;
  }
};

/**
 * Check whether a given event is a mouse or touch event.
 * @param {!Event} e An event.
 * @return {boolean} true if it is a mouse or touch event; false otherwise.
 */
Blockly.Touch.isMouseOrTouchEvent = function(e) {
  return Blockly.utils.startsWith(e.type, 'touch') ||
      Blockly.utils.startsWith(e.type, 'mouse');
};

/**
 * Split an event into an array of events, one per changed touch or mouse
 * point.
 * @param {!Event} e A mouse event or a touch event with one or more changed
 * touches.
 * @return {!Array.<!Event>} An array of mouse or touch events.  Each touch
 *     event will have exactly one changed touch.
 */
Blockly.Touch.splitEventByTouches = function(e) {
  var events = [];
  if (e.changedTouches) {
    for (var i = 0; i < e.changedTouches.length; i++) {
      var touch = e.changedTouches[i];
      /*
       * 替身要带上下游用得到的全部字段，不能只挑那五个。
       *
       * 原来手工拼一个 {type, changedTouches, target, stopPropagation,
       * preventDefault} 就交出去，于是 currentTarget、pageX/pageY、button
       * 一律是 undefined。拖积木要读这些：
       *
       * - currentTarget 缺失 → 连接判定拿不到正确的坐标系，松手时积木瞬移到别处；
       * - pageX/pageY 缺失  → 连接高亮算在 (undefined, undefined)，所以能听见
       *   吸附的声音（那只看距离阈值）却拼不上；
       * - 拼上之后那次拖动留下半截状态，工作区自己的拖动也跟着失灵。
       *
       * 必须是**普通对象**：拿原事件当原型（Object.create(e)）会把那些只读的原生
       * 访问器一起继承过来，下游给 clientX 赋值时命中原生 setter，页面在处理
       * touchstart 时当场卡死。
       */
      /*
       * 移动和结束时，target 取**手指此刻压着的**那个元素。
       *
       * 触摸事件的 target 从 touchstart 起就锁死了（W3C 规定，触摸有隐式捕获），
       * 可下游把它当鼠标事件读，而 mousemove 的 target 是跟着指针走的。差别要命：
       * block_dragger 用 `!rootDiv.contains(e.target)` 判断「拖到编辑器外面了没有」，
       * 从积木栏往外拖时 target 永远是积木栏里那个积木，于是每一步都判成「在外面」，
       * 松手时 EndBlockDrag 带着 isOutside=true 发给宿主，宿主照约定把它删掉 ——
       * 表现就是从积木栏拖出来的积木一松手就没了。
       *
       * **但 touchstart 必须留着原来的 target**：Blockly 靠它认出「按下的是哪一个
       * 积木」（Flyout.blockMouseDown_ 是绑在那个积木的 SVG 上的）。换掉它，手势
       * 建起来了却没有 startBlock_，整个拖动无从开始 —— 换掉它的
       * 结果是积木栏里怎么拖都毫无反应。
       */
      var here = null;
      if (e.type !== 'touchstart' &&
          typeof document !== 'undefined' && document.elementFromPoint) {
        here = document.elementFromPoint(touch.clientX, touch.clientY);
      }
      var newEvent = {
        type: e.type,
        changedTouches: [touch],
        touches: e.touches,
        targetTouches: e.targetTouches,
        target: here || e.target,
        currentTarget: e.currentTarget,
        clientX: touch.clientX,
        clientY: touch.clientY,
        pageX: touch.pageX,
        pageY: touch.pageY,
        screenX: touch.screenX,
        screenY: touch.screenY,
        // 触摸没有按键的概念，但下游按鼠标那套读：当成左键。
        button: 0,
        buttons: 1,
        shiftKey: !!e.shiftKey,
        ctrlKey: !!e.ctrlKey,
        altKey: !!e.altKey,
        metaKey: !!e.metaKey,
        bubbles: e.bubbles,
        cancelable: e.cancelable,
        timeStamp: e.timeStamp,
        stopPropagation: function() { e.stopPropagation(); },
        preventDefault: function() { e.preventDefault(); }
      };
      /*
       * 记住这个替身是从哪个原生事件来的。
       *
       * 一次 touchstart 会依次经过积木和工作区，两边各调一次 getGesture，那里靠
       * `gesture.mostRecentEvent_ !== e` 判断「是不是同一次按下」。鼠标流程里冒泡
       * 拿到的是同一个对象所以复用手势；这里每次都新建替身，两边对象不同，手势就
       * 被当成上一次的残留 dispose 掉，连带把 touchIdentifier_ 清空 —— 之后所有
       * touchmove 在 shouldHandleEvent 判 false 被丢弃，积木永远开始不了拖动。
       *
       * 不能靠缓存替身来解决：同一个替身被多个监听器共享，而 setClientFromTouch
       * 会就地改它，改到一半又被另一个监听器读到，页面直接卡死。所以留个来源标记，
       * 由 getGesture 那边比对（见 workspace_svg.js）。
       */
      newEvent.blocklyRawEvent_ = e;
      events[i] = newEvent;
    }
  } else {
    events.push(e);
  }
  return events;
};
