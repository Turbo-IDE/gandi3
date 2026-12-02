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
 * @fileoverview 代码框：一个矩形，加一份「哪几串积木归我」的名单。
 *
 * **积木不进框的 DOM。** 成员积木一直挂在工作区画布上、存工作区坐标，跟不在框里的
 * 积木没有任何区别；框自己画在画布最底下的一层（WorkspaceSvg.getFrameLayer），
 * 永远在所有积木下面。
 *
 * 这是整个设计里最要紧的一条。积木一旦搬进框自己的 <g>，它的位置就同时有好几种
 * 说法 —— 画布上、框里、被视口剔除摘下时、在拖动层上 —— getRelativeToSurfaceXY
 * 得为每一种长一个特例，而拖框、折叠、剔除、撤销各走各的那一种，总有一条跟别的
 * 对不上：积木跳位、字画到别处、连接点吸不上、存进作品的坐标是错的。
 *
 * 所以：
 *  - 挪框 = 改矩形 + 每串成员走普通的 BlockSvg.moveBy。连接点、事件、文字层的缓存
 *    都是积木自己那一套，框不替它们算任何东西。
 *  - 拖框时，框的 <g> 和成员积木的根节点一起放上拖动层，松手时原样放回，再 moveBy。
 *  - 折叠 = 成员根节点摘出文档（BlockSvg.setFrameHidden），用的是视口剔除那几个
 *    字段，坐标照样算得出来。
 *  - 锁定 = 成员根节点加一个 pointer-events: none 的 class。
 *
 * 名单只在「用户把积木放下」「用户拉框 / 改框的大小」和撤销、协作事件里变，规则见
 * Blockly.Workspace.prototype.frameForDrop 和 Blockly.Frame.prototype.collectTouching_。
 * 挪框不改名单：框压过去的脚本不会被收进来。
 */
'use strict';

goog.provide('Blockly.Frame');

goog.require('Blockly.Events.FrameCreate');
goog.require('Blockly.Events.FrameDelete');
goog.require('Blockly.Events.FrameRetitle');
goog.require('Blockly.Events.FrameChange');
goog.require('Blockly.Workspace');
goog.require('Blockly.ColorSelector');
goog.require('goog.dom');
goog.require('goog.math.Coordinate');

/**
 * The Frame rect state
 * @typedef {object} FrameRectState
 * @property {number} x - the X coordinate of the frame's top left corner.
 * @property {number} y - the Y coordinate of the frame's top left corner.
 * @property {number} width - the width of the frame's rect.
 * @property {number} height - the height of the frame's rect.
 */

/**
 * Class for a frame.
 * @param {!Blockly.WorkspaceSvg} workspace The workspace to draw the frame on.
 * @param {Object=} opt_options Dictionary of options:
 *     id (reused unless another frame has it), title, color, locked,
 *     isCollapsed, blocks (ids of the stacks it owns), x, y, width, height.
 *     A frame given an id is announced (FrameCreate) straight away; one without
 *     is being drawn by the user and is announced when the drawing ends.
 * @constructor
 */
Blockly.Frame = function(workspace, opt_options) {
  var options = opt_options || {};

  /** @type {!Blockly.WorkspaceSvg} */
  this.workspace = workspace;

  /** The options the frame was created with. */
  this.options = options;

  /** @type {boolean} */
  this.RTL = workspace.RTL;

  var taken = !!(options.id && workspace.getFrameById(options.id));

  /** @type {string} */
  this.id = (options.id && !taken) ? options.id : Blockly.utils.genUid();

  /** @type {string} */
  this.title = options.title || Blockly.Msg.FRAME;

  /** @type {string} */
  this.color = options.color || Blockly.Frame.DEFAULT_COLOR;

  /** @type {boolean} */
  this.locked = !!options.locked;

  /** @type {boolean} */
  this.isCollapsed = !!options.isCollapsed;

  /**
   * Whether the frame has been announced to the rest of the world
   * (FrameCreate).  Nothing about a frame the user is still drawing is worth
   * an event: it is announced once, whole, when the drawing ends.
   * @type {boolean}
   */
  this.rendered = false;

  /** @type {boolean} */
  this.selected = false;

  /** @private {boolean} */
  this.editable_ = true;
  /** @private {boolean} */
  this.deletable_ = true;
  /** @private {boolean} */
  this.movable_ = true;

  /**
   * Whether the stacks this frame owns are out of the document.  Lags
   * isCollapsed by the length of the collapse animation.
   * @private {boolean}
   */
  this.membersHidden_ = this.isCollapsed;

  /**
   * The frame's rectangle in workspace units.  Always normalised: left <= right
   * and top <= bottom.  Written only through setRect_.
   * @private
   */
  this.rect_ = {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0};
  this.setRect_(Number(options.x) || 0, Number(options.y) || 0,
      Number(options.width) || 0, Number(options.height) || 0);

  /**
   * The stacks this frame owns, by id.  Only ever top-level blocks.
   * @type {!Object<string, !Blockly.BlockSvg>}
   */
  this.blockDB_ = {};

  /** @type {!Object<string, SVGElement>} */
  this.resizeButtons = {};

  this.createDom_();
  workspace.addTopFrame(this);

  var ids = options.blocks || [];
  for (var i = 0; i < ids.length; i++) {
    var block = workspace.getBlockById(ids[i]);
    // A stack another frame already owns stays with it.
    if (block && !block.frame_ && Blockly.Frame.canOwn_(block)) {
      this.attachBlock_(block);
    }
  }

  if (options.id) {
    this.rendered = true;
    Blockly.Events.fire(new Blockly.Events.FrameCreate(this));
  }
  // A frame counts towards the scrollable area, and is often much larger than
  // the scripts in it.  The scrollbars convert every scroll through a ratio
  // measured against that area; left measured without the frame, a vertical
  // wheel scroll also moved the workspace sideways, a little more each notch.
  if (workspace.resizeContents) {
    workspace.resizeContents();
  }
};

/**
 * The colour a new frame gets, as the "r, g, b" the stylesheet expects.
 * @const {string}
 */
Blockly.Frame.DEFAULT_COLOR = '45, 140, 255';

/**
 * Height of the bar a collapsed frame shows in place of its blocks, in
 * workspace units.
 * @const
 */
Blockly.Frame.COLLAPSED_HEIGHT = 32;

/**
 * How long collapsing and expanding take, in milliseconds.
 *
 * Long enough to read as one thing folding into another rather than as the
 * blocks disappearing; short enough that a user collapsing several frames in
 * a row is never waiting on it.  Set to 0 to switch the animation off.
 * @type {number}
 */
Blockly.Frame.COLLAPSE_ANIMATION_MS = 190;

/**
 * Slack left round the blocks when a frame is fitted to its contents, in
 * workspace units.
 * @const
 */
Blockly.Frame.CONTENT_PADDING = 32;

/**
 * Class name put on the root of every stack a locked frame owns.
 * @const {string}
 */
Blockly.Frame.LOCKED_MEMBER_CLASS = 'blocklyFrameLockedMember';

/**
 * The title of the frame.
 * @type {string}
 */
Blockly.Frame.prototype.title = '';

/**
 * Smallest frame that can be drawn or resized to, in workspace units.
 * @type {number}
 * @private
 */
Blockly.Frame.prototype.minWidth_ = 20;

/**
 * @type {number}
 * @private
 */
Blockly.Frame.prototype.minHeight_ = 20;

/**
 * Size of a corner resize handle, in workspace units at scale 1.
 * @type {number}
 * @private
 */
Blockly.Frame.prototype.resizeButtonWidth_ = 8;

/**
 * @type {number}
 * @private
 */
Blockly.Frame.prototype.resizeButtonHeight_ = 8;

/**
 * Height of the title bar, in screen pixels (it counter-scales).
 * @type {number}
 * @private
 */
Blockly.Frame.prototype.titleInputHeight_ = 24;

/**
 * The resize handles' border colour.
 * @type {string}
 * @private
 */
Blockly.Frame.prototype.borderColor_ = 'var(--theme-brand-color, #2D8CFF)';

/**
 * Whether the frame is being dragged.
 * @type {boolean}
 * @private
 */
Blockly.Frame.prototype.isDragging_ = false;

/**
 * Whether this frame's own drawing -- fill, title, bar and resize handles --
 * is currently in the document.
 * @type {boolean}
 * @private
 */
Blockly.Frame.prototype.intersects_ = true;

/**
 * Whether this frame's labels are currently drawn as their own SVG text
 * rather than on the workspace's label canvas.  Read by Blockly.TextLayer.
 * @type {boolean}
 * @package
 */
Blockly.Frame.prototype.blocksOnOwnText_ = false;

/**
 * Whether the user has asked their system for less animation.
 * @return {boolean} True if animation should be skipped.
 * @private
 */
Blockly.Frame.prefersReducedMotion_ = function() {
  return !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
};

/**
 * Whether a block is one a frame can own: a whole stack, on a workspace that
 * has frames.
 * @param {Blockly.Block} block The block.
 * @return {boolean} True if a frame may own it.
 * @private
 */
Blockly.Frame.canOwn_ = function(block) {
  return !!block && !!block.workspace && !block.getParent() &&
      (!block.getRemovableToFrame || block.getRemovableToFrame());
};

/* ---- DOM ------------------------------------------------------------------ */

/**
 * Create the frame's DOM.
 *
 * The group is placed at the frame's top-left corner less the title bar and
 * half a handle -- translate(left - 4, top - 28) -- so that the fill sits at
 * (4, 28) inside it, the title bar above it and the handles straddling its
 * edges.  The title and the handles counter-scale through --scale.
 * @private
 */
Blockly.Frame.prototype.createDom_ = function() {
  var ws = this.workspace;
  var layer = ws.getFrameLayer ? ws.getFrameLayer() : ws.svgBlockCanvas_;
  /** @type {SVGElement} */
  this.frameGroup_ = Blockly.utils.createSvgElement('g',
      {'class': 'blocklyFrame'}, layer);
  if (this.locked) {
    Blockly.utils.addClass(this.frameGroup_, 'blocklyFrameLocked');
  }
  // Set on the frame rather than on the block canvas so that changing the zoom
  // does not invalidate the style of every block on the workspace.
  this.frameGroup_.style.setProperty('--scale', ws.scale);
  // The stylesheet tints the fill, the highlight and the collapsed bar from
  // this one value.
  this.frameGroup_.style.setProperty('--frame-color', this.color);
  if (this.frameGroup_.dataset) {
    this.frameGroup_.dataset.id = this.id;
  }

  /** @type {SVGElement} */
  this.svgRect_ = Blockly.utils.createSvgElement('rect',
      {
        'class': 'blocklyFrameRectangle',
        'stroke': 'transparent',
        'fill': 'rgba(' + this.color + ',0.12)',
        'x': this.resizeButtonWidth_ / 2,
        'y': this.titleInputHeight_ + this.resizeButtonHeight_ / 2,
        'width': this.rect_.width,
        'height': this.rect_.height
      },
      this.frameGroup_);
  this.svgRect_.tooltip = this;

  // Double-clicking on the blank area of the frame selects it.
  Blockly.bindEvent_(this.svgRect_, 'mousedown', this, function(e) {
    if (Blockly.locked || this.locked) {
      return;
    }
    var now = Date.now();
    var delta = now - (e.target.getAttribute('last-down') || now);
    e.target.setAttribute('last-down', now);
    if (delta > 0 && delta < 250) {
      this.select();
    }
  });

  Blockly.bindEventWithChecks_(this.frameGroup_, 'mousedown', null,
      this.onMouseDown_.bind(this));

  /**
   * Avoid using the following styles in Safari + foreignObject:
   * position (you can use position: fixed, but this will cause overflow issues)
   * webkit-transform-style
   * webkit-backface-visibility
   * transition
   * transform
   */
  this.foreignObject_ = Blockly.utils.createSvgElement('foreignObject', {
    'class': 'blocklyFrameForeignObject',
    'x': this.resizeButtonWidth_ / 2,
    'y': 0,
    'height': 0,
    'width': 0
  }, this.frameGroup_);
  this.foreignObjectBody_ = document.createElementNS(Blockly.HTML_NS, 'body');
  this.foreignObjectBody_.setAttribute('xmlns', Blockly.HTML_NS);
  this.foreignObjectBody_.className = 'blocklyMinimalBody blocklyFrameForeignObjectBody';
  this.foreignObject_.appendChild(this.foreignObjectBody_);
  this.createCollapseButton_();
  this.createTitleEditor_();
  this.createLockButton_();
  this.createMenuButton_();
  this.createResizeGroup_();
  this.createCollapsedContent_();

  this.applyRect_();
  if (this.isCollapsed) {
    this.applyCollapsedState_(false);
  }
};

/**
 * @private
 */
Blockly.Frame.prototype.createCollapseButton_ = function() {
  this.collapseButton_ = document.createElementNS(Blockly.HTML_NS, 'div');
  this.collapseButton_.className = 'blocklyFrameActionButton blocklyFrameCollapseButton';
  Blockly.bindEventWithChecks_(this.collapseButton_, 'mousedown', this, function(e) {
    if (e.button === 0) {
      this.triggerChangeCollapsed();
    }
  });
  this.foreignObjectBody_.appendChild(this.collapseButton_);
};

/**
 * The bar a collapsed frame shows in place of its blocks.
 * @private
 */
Blockly.Frame.prototype.createCollapsedContent_ = function() {
  this.collapseContentForeignObject_ = Blockly.utils.createSvgElement('foreignObject', {
    'class': 'blocklyFrameCollapsedContent',
    'x': this.resizeButtonWidth_ / 2,
    'y': this.titleInputHeight_ + this.resizeButtonHeight_ / 2,
    'height': Blockly.Frame.COLLAPSED_HEIGHT,
    'width': this.rect_.width
  }, this.frameGroup_);
  this.collapseContentForeignObjectBody_ = document.createElementNS(Blockly.HTML_NS, 'body');
  this.collapseContentForeignObjectBody_.setAttribute('xmlns', Blockly.HTML_NS);
  this.collapseContentForeignObjectBody_.className = 'blocklyMinimalBody blocklyFrameForeignObjectBody';
  this.collapseContentForeignObject_.appendChild(this.collapseContentForeignObjectBody_);

  this.collapseContent_ = document.createElementNS(Blockly.HTML_NS, 'div');
  this.collapseContent_.className = 'collapsedContent';
  // 一个取自代码框颜色的小圆点，加一行字。
  this.collapseContentDot_ = document.createElementNS(Blockly.HTML_NS, 'span');
  this.collapseContentDot_.className = 'collapsedContentDot';
  this.collapseContentText_ = document.createElementNS(Blockly.HTML_NS, 'span');
  this.collapseContentText_.className = 'collapsedContentText';
  this.collapseContent_.appendChild(this.collapseContentDot_);
  this.collapseContent_.appendChild(this.collapseContentText_);
  // 折叠起来之后，这条就是这个代码框在屏幕上的全部 —— 点它展开。
  Blockly.bindEventWithChecks_(this.collapseContent_, 'mousedown', this, function(e) {
    // Left button only: a right-click belongs to the context menu.
    if (Blockly.locked || this.locked || e.button !== 0) {
      return;
    }
    this.triggerChangeCollapsed();
    e.stopPropagation();
  });
};

/**
 * Put the collapsed bar's summary in step with what the frame owns.
 * @private
 */
Blockly.Frame.prototype.updateCollapsedContent_ = function() {
  if (!this.collapseContentText_) {
    return;
  }
  var blockCount = this.getBlocksCount();
  var scriptCount = Object.keys(this.blockDB_).length;
  // "12 blocks" says nothing about whether the frame holds one script or six,
  // which is the thing a collapsed frame is hiding.  One script reads better
  // without the second half.
  var summary = scriptCount > 1 && Blockly.Msg.FRAME_COLLAPSED_SUMMARY ?
      Blockly.Msg.FRAME_COLLAPSED_SUMMARY
          .replace('%1', String(blockCount))
          .replace('%2', String(scriptCount)) :
      Blockly.Msg.COLLAPSED_X_BLOCKS.replace('%1', String(blockCount));
  this.collapseContentText_.textContent = summary;
};

/**
 * @private
 */
Blockly.Frame.prototype.createLockButton_ = function() {
  this.lockButton_ = document.createElementNS(Blockly.HTML_NS, 'div');
  this.lockButton_.className = 'blocklyFrameActionButton blocklyFrameLockButton';
  Blockly.bindEventWithChecks_(this.lockButton_, 'mousedown', this, function(e) {
    if (e.button === 0) {
      this.triggerChangeLock();
    }
  });
  this.foreignObjectBody_.appendChild(this.lockButton_);
};

/**
 * @private
 */
Blockly.Frame.prototype.createMenuButton_ = function() {
  this.menuButton_ = document.createElementNS(Blockly.HTML_NS, 'div');
  this.menuButton_.className = 'blocklyFrameActionButton blocklyFrameMenuButton';
  Blockly.bindEventWithChecks_(this.menuButton_, 'mousedown', this, function(e) {
    if (Blockly.locked || this.locked) {
      return;
    }
    this.showContextMenu_(e);
    e.stopPropagation();
  });
  this.foreignObjectBody_.appendChild(this.menuButton_);
};

/**
 * Create the editor for the frame's title.
 * @private
 */
Blockly.Frame.prototype.createTitleEditor_ = function() {
  // Width adaptive input box
  var titleWrapper = goog.dom.createDom('div', {'class': 'blocklyFrameTitleWrapper'});
  var titleInput = goog.dom.createDom('input', {
    'class': 'blocklyFrameTitleInput',
    'dir': this.workspace.RTL ? 'RTL' : 'LTR',
    'maxlength': 200
  });
  var inputWrapper = goog.dom.createDom('div', {'class': 'blocklyFrameInputWrapper'});
  this.titleInput_ = titleInput;
  this.titleInput_.tooltip = this;
  inputWrapper.appendChild(titleInput);
  titleWrapper.appendChild(inputWrapper);
  titleInput.value = this.title;
  this.resizeTitleInputWidth();

  // Clicking on the title selects the frame.
  Blockly.bindEvent_(inputWrapper, 'mousedown', this, function() {
    if (Blockly.locked || this.locked) {
      return;
    }
    this.select();
  });

  // Double-clicking on it edits it.
  Blockly.bindEvent_(inputWrapper, 'mouseup', this, function(e) {
    if (Blockly.locked || this.locked) {
      return;
    }
    var now = Date.now();
    var delta = now - (e.target.getAttribute('last-down') || now);
    e.target.setAttribute('last-down', now);
    if (delta > 0 && delta < 250) {
      this.titleInput_.style['pointer-events'] = 'auto';
      this.titleInput_.focus();
    }
  });

  this.foreignObjectBody_.appendChild(titleWrapper);

  // Don't zoom with mousewheel.
  Blockly.bindEventWithChecks_(titleInput, 'wheel', this, function(e) {
    e.stopPropagation();
  });
  Blockly.bindEventWithChecks_(titleInput, 'change', this, function(e) {
    var newValue = e.target.value;
    if (!newValue.trim()) {
      e.target.value = this.title;
    } else if (this.title != newValue) {
      this.onTitleChange(newValue);
    }
  });
  Blockly.bindEventWithChecks_(titleInput, 'keydown', this, function(e) {
    // Press Enter to finish input while typing the title
    if (e.keyCode === 13) {
      e.target.blur();
    }
  });
  Blockly.bindEventWithChecks_(titleInput, 'blur', this, function(e) {
    e.target.style['pointer-events'] = 'none';
  });
  Blockly.bindEventWithChecks_(titleInput, 'input', this, this.onInputTitle);
};

/**
 * Create the resize handles: four edges and four corners.
 * @return {!Element} The resize group.
 * @private
 */
Blockly.Frame.prototype.createResizeGroup_ = function() {
  /** @type {SVGElement} */
  this.resizeGroup_ = Blockly.utils.createSvgElement('g', {
    'class': 'frameResizeButtons',
    'transform': 'translate(0,' + this.titleInputHeight_ + ')'
  }, this.frameGroup_);

  var lineWidth = 10;
  var halfLineWidth = lineWidth / 2;
  var handleHalf = this.resizeButtonHeight_ / 2;
  var edges = [
    ['t', 'frameResizeHandleTopOrBottom', 'resizeHandleStrokeVerticalGradient'],
    ['r', 'frameResizeHandleLeftOrRight', 'resizeHandleStrokeHorizontalGradient'],
    ['b', 'frameResizeHandleTopOrBottom', 'resizeHandleStrokeVerticalGradient'],
    ['l', 'frameResizeHandleLeftOrRight', 'resizeHandleStrokeHorizontalGradient']
  ];
  for (var i = 0; i < edges.length; i++) {
    var dir = edges[i][0];
    var vertical = dir === 't' || dir === 'b';
    var edge = Blockly.utils.createSvgElement('rect', {
      'class': edges[i][1],
      'fill': 'url(#' + edges[i][2] + ')',
      'x': vertical ? 4 : 4 - halfLineWidth,
      'y': vertical ? handleHalf - halfLineWidth : handleHalf,
      'width': vertical ? 0 : lineWidth,
      'height': vertical ? lineWidth : 0
    }, this.resizeGroup_);
    // The grab area counter-scales, so an edge stays equally easy to catch at
    // every zoom level.
    if (vertical) {
      edge.style.height = 'calc(' + lineWidth + 'px / var(--scale))';
    } else {
      edge.style.width = 'calc(' + lineWidth + 'px / var(--scale))';
    }
    Blockly.bindEventWithChecks_(edge, 'mousedown', null,
        this.resizeHandleMouseDown_.bind(this, dir));
    this.resizeButtons[dir] = edge;
  }
  this.resizeButtons.l.style.x = 'calc(4px - (' + halfLineWidth + 'px / var(--scale)))';
  this.resizeButtons.t.style.y = 'calc(' + handleHalf + 'px - (' + halfLineWidth + 'px / var(--scale)))';

  var corners = [
    ['tl', 'blocklyResizeButtonNW'],
    ['tr', 'blocklyResizeButtonNE'],
    ['br', 'blocklyResizeButtonSE'],
    ['bl', 'blocklyResizeButtonSW']
  ];
  for (var j = 0; j < corners.length; j++) {
    var corner = Blockly.utils.createSvgElement('rect', {
      'class': corners[j][1],
      'stroke': this.borderColor_,
      'fill': '#FFFFFF',
      'x': 0,
      'y': 0,
      'height': this.resizeButtonHeight_,
      'width': this.resizeButtonWidth_
    }, this.resizeGroup_);
    Blockly.bindEventWithChecks_(corner, 'mousedown', null,
        this.resizeHandleMouseDown_.bind(this, corners[j][0]));
    this.resizeButtons[corners[j][0]] = corner;
  }
  return this.resizeGroup_;
};

/* ---- Geometry ------------------------------------------------------------- */

/**
 * Set the frame's rectangle.  A negative size is turned round, so the
 * rectangle is always stored with its top-left corner first.
 * @param {number} x Left edge, in workspace units.
 * @param {number} y Top edge, in workspace units.
 * @param {number} width Width, in workspace units.
 * @param {number} height Height, in workspace units.
 * @private
 */
Blockly.Frame.prototype.setRect_ = function(x, y, width, height) {
  if (width < 0) {
    x += width;
    width = -width;
  }
  if (height < 0) {
    y += height;
    height = -height;
  }
  var r = this.rect_;
  r.left = x;
  r.top = y;
  r.width = width;
  r.height = height;
  r.right = x + width;
  r.bottom = y + height;
};

/**
 * Draw the frame where its rectangle says it is.
 * @private
 */
Blockly.Frame.prototype.applyRect_ = function() {
  if (!this.frameGroup_) {
    return;
  }
  var xy = this.getFrameGroupRelativeXY();
  this.frameGroup_.setAttribute('transform', 'translate(' + xy.x + ',' + xy.y + ')');
  this.updateFrameRectSize();
  if (this.collapseContentForeignObject_) {
    this.collapseContentForeignObject_.setAttribute('width', this.rect_.width);
  }
  this.updateTitleBoxSize();
  this.updateResizeButtonsPosition();
  // Whether the frame's own drawing is on screen is decided from its
  // rectangle; see IntersectionObserver.checkFrames_.
  if (this.workspace && this.workspace.queueIntersectionCheck) {
    this.workspace.queueIntersectionCheck();
  }
};

/**
 * Size the fill to the rectangle.  The collapse animation drives the height
 * itself while it runs.
 */
Blockly.Frame.prototype.updateFrameRectSize = function() {
  this.svgRect_.setAttribute('width', this.rect_.width);
  if (!this.collapseAnimation_) {
    this.svgRect_.setAttribute('height', this.rect_.height);
  }
};

/**
 * Update the title box size.
 */
Blockly.Frame.prototype.updateTitleBoxSize = function() {
  if (!this.foreignObject_) {
    return;
  }
  var width = this.getWidth();
  this.foreignObject_.setAttribute('height', this.titleInputHeight_);
  this.foreignObject_.setAttribute('width', width * this.workspace.scale);
  if (width < 40) {
    width = 40;
    this.foreignObjectBody_.classList.add('blocklyFrameForeignObjectBodyMini');
  } else {
    this.foreignObjectBody_.classList.remove('blocklyFrameForeignObjectBodyMini');
  }
  this.foreignObject_.style.setProperty('--frame-title-width', width + 'px');
};

/**
 * Put every resize handle on the edge or corner it belongs to.
 */
Blockly.Frame.prototype.updateResizeButtonsPosition = function() {
  var width = this.getWidth();
  var height = this.getHeight();
  var b = this.resizeButtons;
  b.tr.setAttribute('x', width);
  b.bl.setAttribute('y', height);
  b.br.setAttribute('x', width);
  b.br.setAttribute('y', height);

  b.t.setAttribute('width', width);
  b.r.style.x = 'calc(' + (width + 4) + 'px - (5px / var(--scale)))';
  b.r.setAttribute('height', height);
  b.b.style.y = 'calc(' + (height + 4) + 'px - (5px / var(--scale)))';
  b.b.setAttribute('width', width);
  b.l.setAttribute('height', height);
};

/**
 * Where the frame's group sits: its top-left corner less half a handle and
 * the title bar.  Worked out from the rectangle, never read back off the DOM,
 * so it answers the same while the frame is on the drag surface.
 * @return {!goog.math.Coordinate} Workspace coordinates.
 */
Blockly.Frame.prototype.getFrameGroupRelativeXY = function() {
  return new goog.math.Coordinate(
      this.rect_.left - this.resizeButtonWidth_ / 2,
      this.rect_.top - this.resizeButtonHeight_ / 2 - this.titleInputHeight_);
};

/**
 * Same as getFrameGroupRelativeXY.
 * @return {!goog.math.Coordinate} Workspace coordinates.
 */
Blockly.Frame.prototype.computeFrameRelativeXY = function() {
  return this.getFrameGroupRelativeXY();
};

/**
 * The frame's top-left corner.  Kept for callers that used to add it to the
 * position of a block inside the frame; blocks are in workspace coordinates
 * now, and nothing in the frame's DOM moves them.
 * @return {!goog.math.Coordinate} Workspace coordinates.
 */
Blockly.Frame.prototype.getBlockGroupRelativeXY = function() {
  return new goog.math.Coordinate(this.rect_.left, this.rect_.top);
};

/**
 * Returns the coordinates of a bounding box describing everything the frame
 * draws: title bar, fill (or collapsed bar) and handles.
 * Coordinate system: workspace coordinates.
 * @return {!{topLeft: goog.math.Coordinate, bottomRight: goog.math.Coordinate}}
 *    Object with top left and bottom right coordinates of the bounding box.
 */
Blockly.Frame.prototype.getBoundingRectangle = function() {
  var xy = this.getFrameGroupRelativeXY();
  var width = this.getWidth() + this.resizeButtonWidth_;
  var height = (this.isCollapsed ? Blockly.Frame.COLLAPSED_HEIGHT : this.getHeight()) +
      this.resizeButtonHeight_ + this.titleInputHeight_;
  return {
    topLeft: new goog.math.Coordinate(xy.x, xy.y),
    bottomRight: new goog.math.Coordinate(xy.x + width, xy.y + height)
  };
};

/**
 * Return the root node of the SVG or null if none exists.
 * @return {Element} The root SVG node (probably a group).
 */
Blockly.Frame.prototype.getSvgRoot = function() {
  return this.frameGroup_;
};

/**
 * Get the width of the frame.
 * @return {number} The width.
 */
Blockly.Frame.prototype.getWidth = function() {
  return this.rect_.width;
};

/**
 * Get the height of the frame.
 * @return {number} The height.
 */
Blockly.Frame.prototype.getHeight = function() {
  return this.rect_.height;
};

/**
 * Get the width and height of the frame.
 * @return {!{height: number, width: number}} Object with height and width properties.
 */
Blockly.Frame.prototype.getHeightWidth = function() {
  return {height: this.getHeight(), width: this.getWidth()};
};

/**
 * The frame's rectangle, as it is saved and sent in events.
 * @return {!FrameRectState} Object with x, y, width and height properties.
 */
Blockly.Frame.prototype.getBoundingFrameRect = function() {
  return {
    x: this.rect_.left,
    y: this.rect_.top,
    width: this.rect_.width,
    height: this.rect_.height
  };
};

/**
 * Transform the frame's group.  Its position normally follows the rectangle
 * (see applyRect_); this is for callers that animate it themselves.
 * @param {number} x The x coordinate of the translation in workspace units.
 * @param {number} y The y coordinate of the translation in workspace units.
 */
Blockly.Frame.prototype.translate = function(x, y) {
  this.frameGroup_.setAttribute('transform', 'translate(' + x + ',' + y + ')');
};

/* ---- Events --------------------------------------------------------------- */

/**
 * Fire an event when the frame changes.
 * @param {string} element One of 'rect', 'blocks', 'color', 'locked',
 *     'collapsed'.
 * @param {*} oldValue Previous value of element.
 * @param {*} newValue New value of element.
 */
Blockly.Frame.prototype.fireFrameChange = function(element, oldValue, newValue) {
  Blockly.Events.fire(new Blockly.Events.FrameChange(this, element, oldValue, newValue));
};

/**
 * Announce a change of rectangle, if there was one.
 * @param {!FrameRectState} oldRect The rectangle before the change.
 * @private
 */
Blockly.Frame.prototype.fireRectChange_ = function(oldRect) {
  if (!this.rendered || !Blockly.Events.isEnabled()) {
    return;
  }
  var newRect = this.getBoundingFrameRect();
  if (oldRect.x === newRect.x && oldRect.y === newRect.y &&
      oldRect.width === newRect.width && oldRect.height === newRect.height) {
    return;
  }
  this.fireFrameChange('rect', oldRect, newRect);
};

/**
 * Announce a change of membership, if there was one.  The event carries the
 * whole list both ways: that is what the VM stores, and what undo restores.
 * @param {!Array.<string>} oldIds The ids of the stacks owned before.
 * @private
 */
Blockly.Frame.prototype.fireMembersChange_ = function(oldIds) {
  if (!this.rendered || !Blockly.Events.isEnabled()) {
    return;
  }
  var newIds = this.getBlockIds();
  if (oldIds.length === newIds.length) {
    var same = true;
    for (var i = 0; i < oldIds.length; i++) {
      if (!this.blockDB_[oldIds[i]]) {
        same = false;
        break;
      }
    }
    if (same) {
      return;
    }
  }
  this.fireFrameChange('blocks', {blocks: oldIds}, {blocks: newIds});
};

/* ---- Membership ----------------------------------------------------------- */

/**
 * Returns the ids of the stacks the frame owns.
 * @return {!Array.<string>} The block ids.
 */
Blockly.Frame.prototype.getBlockIds = function() {
  return Object.keys(this.blockDB_);
};

/**
 * The stacks the frame owns.
 * @return {!Array.<!Blockly.BlockSvg>} Their top blocks.
 * @private
 */
Blockly.Frame.prototype.getMembers_ = function() {
  var out = [];
  for (var id in this.blockDB_) {
    out.push(this.blockDB_[id]);
  }
  return out;
};

/**
 * How many blocks the frame holds, not counting shadows.
 * @return {number} The count.
 */
Blockly.Frame.prototype.getBlocksCount = function() {
  var count = 0;
  for (var id in this.blockDB_) {
    var blocks = this.blockDB_[id].getDescendants(false);
    for (var i = 0; i < blocks.length; i++) {
      if (!blocks[i].isShadow()) {
        count++;
      }
    }
  }
  return count;
};

/**
 * Take a stack on, without announcing it.
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 * @return {boolean} True if the frame did not already own it.
 * @private
 */
Blockly.Frame.prototype.attachBlock_ = function(block) {
  var existing = this.blockDB_[block.id];
  if (existing === block) {
    return false;
  }
  if (existing) {
    // A block that was disposed of and made again under the same id.
    this.detachBlock_(existing);
  }
  if (block.frame_ && block.frame_ !== this) {
    block.frame_.removeBlock(block);
  }
  this.blockDB_[block.id] = block;
  block.frame_ = this;
  this.syncMemberState_(block);
  if (this.isCollapsed) {
    this.updateCollapsedContent_();
  }
  return true;
};

/**
 * Let a stack go, without announcing it.  Whatever the frame did to it --
 * took it out of the document, hid its connections, locked it -- is undone.
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 * @return {boolean} True if the frame owned it.
 * @private
 */
Blockly.Frame.prototype.detachBlock_ = function(block) {
  if (!block || this.blockDB_[block.id] !== block) {
    return false;
  }
  delete this.blockDB_[block.id];
  if (block.frame_ === this) {
    block.frame_ = null;
  }
  Blockly.Frame.applyStackState_(block, false, false, false, false);
  if (this.isCollapsed) {
    this.updateCollapsedContent_();
  }
  return true;
};

/**
 * Add a stack to the frame.
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 */
Blockly.Frame.prototype.addBlock = function(block) {
  if (!this.workspace || !Blockly.Frame.canOwn_(block)) {
    return;
  }
  var oldIds = this.getBlockIds();
  if (this.attachBlock_(block)) {
    this.fireMembersChange_(oldIds);
  }
};

/**
 * Remove a stack from the frame.
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 */
Blockly.Frame.prototype.removeBlock = function(block) {
  if (!this.workspace || !block) {
    return;
  }
  var oldIds = this.getBlockIds();
  if (this.detachBlock_(block)) {
    this.fireMembersChange_(oldIds);
  }
};

/**
 * Make the frame own exactly these stacks.  What undo, redo and collaborators'
 * edits call: the event says what the list was, so the list is what is
 * restored, rather than asking the drop rules again.
 * @param {!Array.<string>} ids Ids of the top blocks.  Ids of blocks that do
 *     not exist, or are not top-level, are skipped.
 */
Blockly.Frame.prototype.setBlockIds = function(ids) {
  if (!this.workspace) {
    return;
  }
  var oldIds = this.getBlockIds();
  var want = Object.create(null);
  for (var i = 0; i < ids.length; i++) {
    want[ids[i]] = true;
  }
  var changed = false;
  var members = this.getMembers_();
  for (var j = 0; j < members.length; j++) {
    if (!want[members[j].id]) {
      changed = this.detachBlock_(members[j]) || changed;
    }
  }
  for (var k = 0; k < ids.length; k++) {
    var block = this.workspace.getBlockById(ids[k]);
    if (block && Blockly.Frame.canOwn_(block)) {
      changed = this.attachBlock_(block) || changed;
    }
  }
  if (changed) {
    this.fireMembersChange_(oldIds);
  }
};

/**
 * Put one stack in the state this frame's own state asks for.
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 * @private
 */
Blockly.Frame.prototype.syncMemberState_ = function(block) {
  Blockly.Frame.applyStackState_(block,
      this.membersHidden_,
      this.locked,
      // Nothing may snap onto a stack that cannot be seen or cannot be edited.
      this.locked || this.isCollapsed,
      // Comment bubbles go the moment the frame starts folding: they float
      // above everything and would sit over the collapsed bar.
      this.isCollapsed);
};

/**
 * Put every stack the frame owns in the state the frame asks for.
 * @private
 */
Blockly.Frame.prototype.syncAllMembers_ = function() {
  var members = this.getMembers_();
  for (var i = 0; i < members.length; i++) {
    this.syncMemberState_(members[i]);
  }
};

/**
 * What a frame does to a stack it owns, all in one place so that letting the
 * stack go undoes exactly that.
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 * @param {boolean} hidden Out of the document (the frame is collapsed).
 * @param {boolean} locked Unclickable (the frame is locked).
 * @param {boolean} connectionsHidden Out of the connection database.
 * @param {boolean} commentsHidden Comment bubbles hidden.
 * @private
 */
Blockly.Frame.applyStackState_ = function(block, hidden, locked, connectionsHidden,
    commentsHidden) {
  if (!block.workspace || !block.rendered) {
    return;
  }
  var root = block.getSvgRoot();
  if (root) {
    if (locked) {
      Blockly.utils.addClass(root, Blockly.Frame.LOCKED_MEMBER_CLASS);
    } else {
      Blockly.utils.removeClass(root, Blockly.Frame.LOCKED_MEMBER_CLASS);
    }
  }
  var connectionsChange = !!block.frameConnectionsHidden_ !== connectionsHidden;
  var commentsChange = !!block.frameCommentsHidden_ !== commentsHidden;
  if (connectionsChange || commentsChange) {
    var blocks = block.getDescendants(false);
    for (var i = 0; i < blocks.length; i++) {
      if (connectionsChange && connectionsHidden) {
        var connections = blocks[i].getConnections_(true);
        for (var j = 0; j < connections.length; j++) {
          connections[j].setHidden(true);
        }
      }
      var comment = blocks[i].comment;
      if (commentsChange && comment && comment.setDisplay) {
        comment.setDisplay(commentsHidden ? 'none' : 'block');
      }
    }
    if (connectionsChange && !connectionsHidden) {
      // Unhiding goes through Blockly's own walk, which leaves the insides of
      // a collapsed block hidden as they should be.
      var own = block.getConnections_(false);
      for (var k = 0; k < own.length; k++) {
        own[k].unhideAll();
      }
    }
    block.frameConnectionsHidden_ = connectionsHidden;
    block.frameCommentsHidden_ = commentsHidden;
  }
  if (block.setFrameHidden) {
    block.setFrameHidden(hidden);
  }
};

/**
 * Take every untouched stack this frame's rectangle touches, and -- when the
 * user has just resized it -- let go of the ones it no longer touches at all.
 *
 * This is the rule for the frame's rectangle changing under the user's hand
 * (drawing one, dragging a handle): the user is looking at what the frame
 * covers, so a corner over a tenth of a block counts.  A stack being dropped
 * goes by its anchor instead; see Blockly.Workspace.prototype.frameForDrop.
 * Stacks another frame owns are never taken.
 *
 * @param {boolean} evict Whether stacks no longer touched leave.
 * @return {boolean} True if the membership changed.
 * @private
 */
Blockly.Frame.prototype.collectTouching_ = function(evict) {
  if (!this.workspace || this.isCollapsed || this.locked) {
    return false;
  }
  var oldIds = this.getBlockIds();
  var changed = false;
  var tops = this.workspace.getTopBlocks(false);
  for (var i = 0; i < tops.length; i++) {
    var block = tops[i];
    if (!Blockly.Frame.canOwn_(block)) {
      continue;
    }
    if (block.frame_ === this) {
      if (evict && !this.overlapsBlock(block)) {
        changed = this.detachBlock_(block) || changed;
      }
    } else if (!block.frame_ && this.overlapsBlock(block)) {
      changed = this.attachBlock_(block) || changed;
    }
  }
  if (changed) {
    this.fireMembersChange_(oldIds);
  }
  return changed;
};

/**
 * The point on a stack that decides which frame, if any, it is dropped into.
 *
 * The head block's own centre, not the whole stack's.  A script is dragged by
 * its head and dropped where its head lands; a stack several screens tall has
 * its centre of area far below the frame the user just dropped it into.
 *
 * @param {!Blockly.BlockSvg} block The top block of a stack.
 * @return {!{x: number, y: number}} The anchor, in workspace units.
 * @package
 */
Blockly.Frame.prototype.getBlockAnchor = function(block) {
  var xy = block.getRelativeToSurfaceXY();
  var width = block.width || 0;
  var height = block.height || 0;
  return {
    // In RTL a block's origin is its right-hand edge.
    x: this.RTL ? xy.x - width / 2 : xy.x + width / 2,
    y: xy.y + height / 2
  };
};

/**
 * Whether this frame's rectangle contains the given block's anchor point.
 * @param {!Blockly.BlockSvg} block The top block of a stack.
 * @return {boolean} True if the block belongs inside this frame.
 * @package
 */
Blockly.Frame.prototype.containsAnchorOf = function(block) {
  var anchor = this.getBlockAnchor(block);
  var r = this.rect_;
  return anchor.x > r.left && anchor.x < r.right &&
      anchor.y > r.top && anchor.y < r.bottom;
};

/**
 * Whether this frame's rectangle touches the stack at all.  Measured against
 * the whole stack: the user drawing a frame is looking at everything it
 * covers, not at a point.
 * @param {!Blockly.BlockSvg} block The top block of a stack.
 * @return {boolean} True if this frame's rectangle touches the stack.
 * @package
 */
Blockly.Frame.prototype.overlapsBlock = function(block) {
  var bounds = block.getCachedStackBounds();
  // In RTL a block's origin is its right-hand edge.
  var left = this.RTL ? bounds.x - bounds.width : bounds.x;
  var right = left + bounds.width;
  var top = bounds.y;
  var bottom = top + bounds.height;
  var r = this.rect_;
  return left < r.right && r.left < right && top < r.bottom && r.top < bottom;
};

/**
 * Show or hide this frame as the one a dragged block would drop into.
 * @param {boolean} highlighted True to highlight.
 * @package
 */
Blockly.Frame.prototype.setHighlighted = function(highlighted) {
  if (highlighted === this.highlighted_ || !this.frameGroup_) {
    return;
  }
  this.highlighted_ = highlighted;
  if (highlighted) {
    Blockly.utils.addClass(this.frameGroup_, 'blocklyFrameHighlight');
  } else {
    Blockly.utils.removeClass(this.frameGroup_, 'blocklyFrameHighlight');
  }
};

/* ---- Moving and sizing ---------------------------------------------------- */

/**
 * Move the frame, and everything it owns, by a relative offset.
 * @param {number} dx Horizontal offset in workspace units.
 * @param {number} dy Vertical offset in workspace units.
 */
Blockly.Frame.prototype.moveBy = function(dx, dy) {
  if (!this.workspace || (!dx && !dy)) {
    return;
  }
  var ws = this.workspace;
  // One resize at the end, not one per stack.
  var resizes = ws.resizesEnabled_ !== false;
  if (resizes && ws.setResizesEnabled) {
    ws.setResizesEnabled(false);
  }
  var oldRect = this.getBoundingFrameRect();
  this.setRect_(this.rect_.left + dx, this.rect_.top + dy,
      this.rect_.width, this.rect_.height);
  this.applyRect_();
  this.fireRectChange_(oldRect);
  var members = this.getMembers_();
  for (var i = 0; i < members.length; i++) {
    // A stack hanging under an insertion marker for the moment is moved with
    // the marker's stack, not on its own.
    if (!members[i].getParent()) {
      members[i].moveBy(dx, dy);
    }
  }
  if (resizes && ws.setResizesEnabled) {
    ws.setResizesEnabled(true);
  } else {
    ws.resizeContents();
  }
};

/**
 * Set the frame's rectangle, leaving its stacks where they are.
 * @param {!FrameRectState} rect The new rectangle, in workspace units.
 */
Blockly.Frame.prototype.setBoundingClientRect = function(rect) {
  if (!this.workspace || !rect) {
    return;
  }
  var oldRect = this.getBoundingFrameRect();
  this.setRect_(Number(rect.x) || 0, Number(rect.y) || 0,
      Number(rect.width) || 0, Number(rect.height) || 0);
  this.applyRect_();
  this.fireRectChange_(oldRect);
  this.workspace.resizeContents();
};

/**
 * Resize this frame so that it encloses the blocks it owns.
 *
 * @param {boolean=} opt_growOnly Only ever make the frame bigger.  This is
 *     what runs after a drop: a frame that owns a stack should be drawn round
 *     it, but shrinking one because the user happened to move a block is a
 *     change they did not ask for.
 * @return {boolean} True if the frame's rectangle changed.
 * @package
 */
Blockly.Frame.prototype.fitToContents = function(opt_growOnly) {
  if (!this.workspace || this.isCollapsed) {
    return false;
  }
  var members = this.getMembers_();
  if (!members.length) {
    return false;
  }
  var pad = Blockly.Frame.CONTENT_PADDING;
  var left = Infinity;
  var top = Infinity;
  var right = -Infinity;
  var bottom = -Infinity;
  for (var i = 0; i < members.length; i++) {
    var bounds = members[i].getCachedStackBounds();
    var x = this.RTL ? bounds.x - bounds.width : bounds.x;
    left = Math.min(left, x);
    top = Math.min(top, bounds.y);
    right = Math.max(right, x + bounds.width);
    bottom = Math.max(bottom, bounds.y + bounds.height);
  }
  var r = this.rect_;
  if (opt_growOnly) {
    // Only when something is actually hanging out of the frame.  Enforcing the
    // padding on every drop would resize frames the user sized by hand.
    if (left >= r.left && top >= r.top && right <= r.right && bottom <= r.bottom) {
      return false;
    }
    left = Math.min(left - pad, r.left);
    top = Math.min(top - pad, r.top);
    right = Math.max(right + pad, r.right);
    bottom = Math.max(bottom + pad, r.bottom);
  } else {
    left -= pad;
    top -= pad;
    right += pad;
    bottom += pad;
  }
  // Sub-pixel differences are not worth an event and an undo entry.
  if (Math.abs(left - r.left) < 1 && Math.abs(top - r.top) < 1 &&
      Math.abs(right - r.right) < 1 && Math.abs(bottom - r.bottom) < 1) {
    return false;
  }
  this.setBoundingClientRect({
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  });
  return true;
};

/**
 * Clean up the frame by ordering its stacks in columns, and fit the frame
 * round them.
 */
Blockly.Frame.prototype.cleanUp = function() {
  if (!this.workspace || this.isCollapsed) {
    return;
  }
  var ws = this.workspace;
  ws.setResizesEnabled(false);
  var ownGroup = !Blockly.Events.getGroup();
  if (ownGroup) {
    Blockly.Events.setGroup(true);
  }
  var padding = 50;
  var gapY = 72;
  var gapX = 96;
  var height = padding;
  var width = 0;
  var columns = this.getOrderedBlockColumns().cols;
  var cursorX = padding;
  for (var c = 0; c < columns.length; c++) {
    var cursorY = padding;
    var maxWidth = 0;
    var blocks = columns[c].blocks;
    for (var i = 0; i < blocks.length; i++) {
      var block = blocks[i];
      var xy = block.getRelativeToSurfaceXY();
      var x = this.rect_.left + cursorX;
      var y = this.rect_.top + cursorY;
      if (x !== xy.x || y !== xy.y) {
        block.moveBy(x - xy.x, y - xy.y);
      }
      var size = block.getHeightWidth();
      cursorY += size.height + gapY;
      maxWidth = Math.max(maxWidth, size.width);
    }
    width += maxWidth + 2 * padding;
    height = Math.max(height, cursorY - gapY + padding);
    cursorX += maxWidth + gapX;
  }
  this.setBoundingClientRect({
    x: this.rect_.left,
    y: this.rect_.top,
    width: width,
    height: height
  });
  if (ownGroup) {
    Blockly.Events.setGroup(false);
  }
  ws.setResizesEnabled(true);
};

/**
 * Split the frame's stacks into columns by position.
 * @return {{cols: !Array, orphans: !Object, maxWidths: !Object}} The columns,
 *     left to right, each sorted top to bottom.
 */
Blockly.Frame.prototype.getOrderedBlockColumns = function() {
  var blocks = this.getMembers_();
  var cols = [];
  var TOLERANCE = 256;
  for (var i = 0; i < blocks.length; i++) {
    var block = blocks[i];
    if (block.hidden) {
      continue;
    }
    var position = block.getRelativeToSurfaceXY();
    var bestCol = null;
    var bestError = TOLERANCE;
    for (var j = 0; j < cols.length; j++) {
      var err = Math.abs(position.x - cols[j].x);
      if (err < bestError) {
        bestError = err;
        bestCol = cols[j];
      }
    }
    if (bestCol) {
      // Re-average the column as more items get added.
      bestCol.x = (bestCol.x * bestCol.count + position.x) / ++bestCol.count;
      bestCol.blocks.push(block);
    } else {
      cols.push({x: position.x, count: 1, blocks: [block]});
    }
  }
  cols.sort(function(a, b) {
    return a.x - b.x;
  });
  for (var k = 0; k < cols.length; k++) {
    cols[k].blocks.sort(function(a, b) {
      return a.getRelativeToSurfaceXY().y - b.getRelativeToSurfaceXY().y;
    });
  }
  return {cols: cols, orphans: {x: -999999, count: 0, blocks: []}, maxWidths: {}};
};

/* ---- Dragging ------------------------------------------------------------- */

/**
 * Move the frame and the stacks it owns onto the drag surface.
 *
 * They go on it as one group, the frame first so that it paints under its
 * blocks.  Each stack keeps its own transform: the surface is translated by
 * the drag, and BlockSvg.getRelativeToSurfaceXY adds that translation for
 * anything inside the group, so a stack reports where it is being dragged to
 * without anything being recomputed.  A stack the viewport pass has taken out
 * of the document is pointed at the group instead, so that if the drag
 * brings it on screen it comes back riding with the rest.
 *
 * The stacks are marked as being dragged, exactly as a dragged stack is: the
 * viewport pass and the label canvas then ask them where they are rather than
 * reading their cached bounds, the canvas hands their labels back to their
 * own text (it lies under the drag surface), and scripts they pass over do
 * the same.  Nothing else on the workspace has moved, so nothing else's
 * cached geometry is thrown away.
 * @package
 */
Blockly.Frame.prototype.moveToDragSurface_ = function() {
  var ws = this.workspace;
  var surface = ws.blockDragSurface_;
  var canvas = ws.getCanvas();
  var bundle = Blockly.utils.createSvgElement('g',
      {'class': 'blocklyFrameDragBundle'}, null);
  this.dragBundle_ = bundle;
  bundle.appendChild(this.frameGroup_);
  var members = this.getMembers_().filter(function(block) {
    return !block.frameHidden_ && block.getSvgRoot();
  });
  // Paint order: overlapping stacks keep the same one on top.
  members.sort(function(a, b) {
    return (a.getSvgRoot().blocklyZOrder_ || 0) - (b.getSvgRoot().blocklyZOrder_ || 0);
  });
  this.draggedMembers_ = members;
  for (var i = 0; i < members.length; i++) {
    members[i].beingDragged_ = true;
    var root = members[i].getSvgRoot();
    if (root.parentNode === canvas) {
      bundle.appendChild(root);
    } else if (!root.parentNode && members[i].detachedParent_ === canvas) {
      members[i].detachedParent_ = bundle;
      root.blocklyDetachedFrom_ = bundle;
    }
  }
  if (surface) {
    surface.setBlocksAndShow(bundle);
    surface.translateSurface(0, 0);
    // Only the frame's fill gets the drag shadow; filtering a group that can
    // hold thousands of blocks costs a frame's worth of time on every move.
    surface.getGroup().setAttribute('filter', 'none');
    this.svgRect_.setAttribute('filter', 'url(#' + surface.dragShadowFilterId_ + ')');
  } else {
    canvas.appendChild(bundle);
  }
};

/**
 * Put the frame and its stacks back where they came from, exactly as they
 * were before the drag.  Moving them to where the drag ended is moveBy's job,
 * so that it goes through the same path -- and fires the same events -- as
 * every other move.
 * @package
 */
Blockly.Frame.prototype.moveOffDragSurface_ = function() {
  var bundle = this.dragBundle_;
  if (!bundle) {
    return;
  }
  var ws = this.workspace;
  var surface = ws.blockDragSurface_;
  var canvas = ws.getCanvas();
  this.svgRect_.removeAttribute('filter');
  var layer = ws.getFrameLayer ? ws.getFrameLayer() : canvas;
  layer.appendChild(this.frameGroup_);
  var members = this.draggedMembers_ || [];
  for (var i = 0; i < members.length; i++) {
    var block = members[i];
    block.beingDragged_ = false;
    var root = block.getSvgRoot();
    if (!root) {
      continue;
    }
    if (root.parentNode === bundle) {
      Blockly.BlockSvg.reinsertIntoGroup_(canvas, root);
    } else if (block.detachedParent_ === bundle) {
      block.detachedParent_ = canvas;
      if (!root.parentNode) {
        root.blocklyDetachedFrom_ = canvas;
      }
    }
  }
  // Anything left is not a stack this frame owns; nothing should be, but it
  // must not vanish with the bundle.
  while (bundle.firstChild) {
    canvas.appendChild(bundle.firstChild);
  }
  if (surface && bundle.parentNode === surface.getGroup()) {
    surface.getGroup().setAttribute('filter', 'url(#' + surface.dragShadowFilterId_ + ')');
    surface.clearAndHide();
  } else if (bundle.parentNode) {
    bundle.parentNode.removeChild(bundle);
  }
  this.dragBundle_ = null;
  this.draggedMembers_ = null;
  // The labels go back on the canvas, wherever the stacks end up.
  if (ws.textLayer) {
    ws.textLayer.invalidate();
    ws.textLayer.scheduleDraw();
  }
  if (ws.queueIntersectionCheck) {
    ws.queueIntersectionCheck();
  }
};

/**
 * Show the frame dragged by an offset from where the drag began.
 * @param {!goog.math.Coordinate} delta The offset, in workspace units.
 * @package
 */
Blockly.Frame.prototype.moveDuringDrag = function(delta) {
  var surface = this.workspace.blockDragSurface_;
  if (!this.dragBundle_) {
    return;
  }
  if (surface && this.dragBundle_.parentNode === surface.getGroup()) {
    surface.translateSurface(delta.x, delta.y);
  } else {
    this.dragBundle_.setAttribute('transform',
        'translate(' + delta.x + ',' + delta.y + ')');
  }
  // The dragged stacks are asked where they are (see moveToDragSurface_);
  // the canvas has to repaint in full to hand back the labels of whatever
  // they now cover, but no other stack's geometry has changed.
  var ws = this.workspace;
  if (ws.textLayer) {
    ws.textLayer.invalidate();
    ws.textLayer.scheduleDraw();
  }
  if (ws.queueIntersectionCheck) {
    ws.queueIntersectionCheck();
  }
};

/**
 * Adds or removes the dragging state.
 * @param {boolean} adding True if adding, false if removing.
 * @package
 */
Blockly.Frame.prototype.setDragging = function(adding) {
  this.isDragging_ = adding;
  if (adding) {
    this.reattachIfDetached();
    Blockly.utils.addClass(this.frameGroup_, 'blocklyDragging');
    this.onStartResizeRect_();
  } else {
    Blockly.utils.removeClass(this.frameGroup_, 'blocklyDragging');
    this.onStopResizeRect_();
  }
};

/**
 * Adds or removes the resizing state.
 * @param {boolean} adding True if adding, false if removing.
 * @package
 */
Blockly.Frame.prototype.setResizing = function(adding) {
  if (adding) {
    Blockly.utils.addClass(this.frameGroup_, 'frameResizing');
    this.onStartResizeRect_();
  } else {
    Blockly.utils.removeClass(this.frameGroup_, 'frameResizing');
    this.onStopResizeRect_();
  }
};

/**
 * @private
 */
Blockly.Frame.prototype.onStartResizeRect_ = function() {
  this.foreignObject_.style['pointer-events'] = 'none';
};

/**
 * @private
 */
Blockly.Frame.prototype.onStopResizeRect_ = function() {
  this.foreignObject_.style['pointer-events'] = '';
};

/* ---- Drawing and resizing by hand ----------------------------------------- */

/**
 * Convert a mouse event's position to workspace coordinates.
 * @param {!Event} e The event.
 * @return {!{x: number, y: number}} Workspace coordinates.
 * @private
 */
Blockly.Frame.prototype.mouseToWorkspace_ = function(e) {
  var canvas = this.workspace.getCanvas();
  var m = canvas && canvas.getScreenCTM && canvas.getScreenCTM();
  if (m && m.a && m.d) {
    return {x: (e.clientX - m.e) / m.a, y: (e.clientY - m.f) / m.d};
  }
  return Blockly.utils.getMouseVectorPosition(e, this.workspace);
};

/**
 * Start resizing the frame from one of its handles, or -- when
 * takeOverSubEvents is set -- start drawing a new frame from the mouse.
 * @param {string} dir Which handle: t, r, b, l, tl, tr, br or bl.
 * @param {!Event} e Mouse down event or touch start event.
 * @param {boolean=} takeOverSubEvents The frame is being drawn, and the
 *     gesture that created it forwards the moves and the release.
 * @private
 */
Blockly.Frame.prototype.resizeHandleMouseDown_ = function(dir, e, takeOverSubEvents) {
  if (!this.workspace || Blockly.locked) {
    return;
  }
  if (!takeOverSubEvents && (this.locked || this.isCollapsed || e.button === 2)) {
    // A right-click on a handle belongs to the frame's menu.
    return;
  }
  var ws = this.workspace;
  var mouse = this.mouseToWorkspace_(e);
  if (takeOverSubEvents) {
    this.setRect_(mouse.x, mouse.y, 0, 0);
    this.applyRect_();
  }
  this.resizing_ = {
    dir: dir,
    creating: !!takeOverSubEvents,
    startMouse: mouse,
    startRect: {
      left: this.rect_.left,
      top: this.rect_.top,
      right: this.rect_.right,
      bottom: this.rect_.bottom
    },
    oldRect: this.getBoundingFrameRect()
  };
  ws.setResizesEnabled(false);
  ws.setResizingFrame(true);
  this.select();
  this.setResizing(true);
  if (!takeOverSubEvents) {
    this.resizeButtonMouseMoveBindData_ = Blockly.bindEventWithChecks_(document,
        'mousemove', null, this.resizeButtonMouseMove_.bind(this, dir));
    this.resizeButtonMouseUpBindData_ = Blockly.bindEventWithChecks_(document,
        'mouseup', null, this.resizeButtonMouseUp_.bind(this, dir));
  }
  e.preventDefault();
  e.stopPropagation();
};

/**
 * Follow the mouse while resizing or drawing the frame.
 *
 * Worked out from where the mouse went down rather than from the last move,
 * so that a move lost off the edge of the workspace, or a scroll in the
 * middle of the gesture, costs nothing.
 * @param {string} dir Which handle.
 * @param {!Event} e Mouse move event.
 * @private
 */
Blockly.Frame.prototype.resizeButtonMouseMove_ = function(dir, e) {
  var state = this.resizing_;
  if (!state || !this.workspace) {
    return;
  }
  var mouse = this.mouseToWorkspace_(e);
  var dx = mouse.x - state.startMouse.x;
  var dy = mouse.y - state.startMouse.y;
  var s = state.startRect;
  if (state.creating) {
    // Drawn from the corner the mouse went down on, in any direction.
    this.setRect_(s.left, s.top, dx, dy);
  } else {
    var min = this.minWidth_;
    var minH = this.minHeight_;
    var left = s.left;
    var right = s.right;
    var top = s.top;
    var bottom = s.bottom;
    if (dir.indexOf('l') !== -1) {
      left = Math.min(s.left + dx, s.right - min);
    }
    if (dir.indexOf('r') !== -1) {
      right = Math.max(s.right + dx, s.left + min);
    }
    if (dir.indexOf('t') !== -1) {
      top = Math.min(s.top + dy, s.bottom - minH);
    }
    if (dir.indexOf('b') !== -1) {
      bottom = Math.max(s.bottom + dy, s.top + minH);
    }
    this.setRect_(left, top, right - left, bottom - top);
  }
  this.applyRect_();
};

/**
 * Finish resizing or drawing the frame.
 * @param {string} dir Which handle.
 * @param {!Event} e Mouse up event.
 * @param {boolean=} _takeOverSubEvents Unused; the frame knows whether it is
 *     being drawn.
 * @private
 */
Blockly.Frame.prototype.resizeButtonMouseUp_ = function(dir, e, _takeOverSubEvents) {
  var state = this.resizing_;
  if (!state) {
    return;
  }
  this.resizeButtonMouseMove_(dir, e);
  this.endResize_();
  if (state.creating) {
    this.finishCreate_();
  } else {
    Blockly.Events.setGroup(true);
    this.fireRectChange_(state.oldRect);
    // A handle dragged over a script takes it, and one dragged off a script
    // lets it go -- the same rule as drawing the frame.
    this.collectTouching_(true);
    Blockly.Events.setGroup(false);
  }
  if (this.workspace) {
    this.workspace.setResizesEnabled(true);
  }
};

/**
 * Stop listening to a resize, whatever becomes of it.
 * @private
 */
Blockly.Frame.prototype.endResize_ = function() {
  this.resizing_ = null;
  if (this.resizeButtonMouseMoveBindData_) {
    Blockly.unbindEvent_(this.resizeButtonMouseMoveBindData_);
    this.resizeButtonMouseMoveBindData_ = null;
  }
  if (this.resizeButtonMouseUpBindData_) {
    Blockly.unbindEvent_(this.resizeButtonMouseUpBindData_);
    this.resizeButtonMouseUpBindData_ = null;
  }
  if (this.frameGroup_) {
    this.setResizing(false);
  }
  if (this.workspace) {
    this.workspace.setResizingFrame(false);
  }
};

/**
 * The user has finished drawing this frame: keep it, or throw it away if it
 * is too small to be one.
 * @private
 */
Blockly.Frame.prototype.finishCreate_ = function() {
  var ws = this.workspace;
  if (this.getWidth() < this.minWidth_ || this.getHeight() < this.minHeight_) {
    this.cancelCreate_();
    return;
  }
  // Everything the new frame touches and nobody owns is its, and the frame is
  // drawn round all of it -- announced once, in one event, as it ends up.
  this.collectTouching_(false);
  this.fitToContents(true);
  this.rendered = true;
  Blockly.Events.fire(new Blockly.Events.FrameCreate(this));
  ws.setResizesEnabled(true);
};

/**
 * Throw away a frame the user was drawing.  It was never announced, so
 * nothing about it is announced now either.
 * @package
 */
Blockly.Frame.prototype.cancelCreate_ = function() {
  if (!this.workspace) {
    return;
  }
  var ws = this.workspace;
  if (this.resizing_) {
    this.endResize_();
  }
  Blockly.Events.disable();
  try {
    this.dispose(true);
  } finally {
    Blockly.Events.enable();
  }
  ws.setResizesEnabled(true);
};

/* ---- Selection and interaction -------------------------------------------- */

/**
 * Get whether this frame is editable or not.
 * @return {boolean} True if editable.
 */
Blockly.Frame.prototype.isEditable = function() {
  return this.editable_ && !(this.workspace && this.workspace.options.readOnly);
};

/**
 * Get whether this frame is deletable or not.
 * @return {boolean} True if deletable.
 */
Blockly.Frame.prototype.isDeletable = function() {
  return this.deletable_ && !(this.workspace && this.workspace.options.readOnly);
};

/**
 * Get whether this frame is movable or not.
 * @return {boolean} True if movable.
 */
Blockly.Frame.prototype.isMovable = function() {
  return this.movable_ && !(this.workspace && this.workspace.options.readOnly);
};

/**
 * Set whether this frame is movable or not.
 * @param {boolean} movable True if movable.
 */
Blockly.Frame.prototype.setMovable = function(movable) {
  this.movable_ = movable;
};

/**
 * Set whether this frame is editable or not.
 * @param {boolean} editable True if editable.
 */
Blockly.Frame.prototype.setEditable = function(editable) {
  this.editable_ = editable;
};

/**
 * Select this frame.  Highlight it visually.
 */
Blockly.Frame.prototype.select = function() {
  if (Blockly.locked || !this.workspace || Blockly.selected == this) {
    return;
  }
  var oldId = null;
  if (Blockly.selected) {
    oldId = Blockly.selected.id;
    // Unselect any previously selected object.
    Blockly.Events.disable();
    try {
      Blockly.selected.unselect();
    } finally {
      Blockly.Events.enable();
    }
  }
  this.selected = true;
  var event = new Blockly.Events.Ui(null, 'selected', oldId, this.id);
  event.workspaceId = this.workspace.id;
  Blockly.Events.fire(event);
  Blockly.selected = this;
  this.addSelect();
};

/**
 * Unselect this frame.  Remove its highlighting.
 */
Blockly.Frame.prototype.unselect = function() {
  if (Blockly.selected != this) {
    return;
  }
  this.selected = false;
  var event = new Blockly.Events.Ui(null, 'selected', this.id, null);
  event.workspaceId = this.workspace.id;
  Blockly.Events.fire(event);
  Blockly.selected = null;
  this.removeSelect();
};

/**
 * Show the frame as selected.  A selected frame comes in front of the other
 * frames, or its handles could be under another frame's fill and not be
 * there to take hold of.
 */
Blockly.Frame.prototype.addSelect = function() {
  this.reattachIfDetached();
  Blockly.utils.addClass(this.frameGroup_, 'frameSelected');
  if (this.workspace && this.workspace.setFrameToFront) {
    this.workspace.setFrameToFront(this);
  }
};

/**
 * Show the frame as not selected.
 */
Blockly.Frame.prototype.removeSelect = function() {
  if (this.frameGroup_) {
    Blockly.utils.removeClass(this.frameGroup_, 'frameSelected');
  }
};

/**
 * Handle a mouse-down on the frame group.
 *
 * A frame that is not selected lets the press through to the workspace, so
 * that dragging on the blank inside of a frame pans the workspace as it does
 * anywhere else.  A selected frame is dragged; a right-click always opens the
 * frame's menu.
 * @param {!Event} e Mouse down event or touch start event.
 * @private
 */
Blockly.Frame.prototype.onMouseDown_ = function(e) {
  if (!this.workspace || this.locked || e.ctrlKey || e.metaKey) {
    return;
  }
  if (this.workspace.waitingCreateFrame) {
    // The workspace starts drawing the new frame here, over this one.
    return;
  }
  if (Blockly.selected == this || this.selected || e.button === 2) {
    if (!this.workspace.hasGesture()) {
      var gesture = this.workspace.getGesture(e);
      if (gesture) {
        gesture.handleFrameStart(e, this);
      }
    }
  }
};

/**
 * Update the cursor over this frame by adding or removing a class.
 * @param {boolean} letMouseThrough True if the frame should ignore pointer
 *     events, false otherwise.
 * @package
 */
Blockly.Frame.prototype.setMouseThroughStyle = function(letMouseThrough) {
  if (letMouseThrough) {
    Blockly.utils.addClass(this.frameGroup_, 'blocklyDraggingMouseThrough');
  } else {
    Blockly.utils.removeClass(this.frameGroup_, 'blocklyDraggingMouseThrough');
  }
};

/**
 * Show the context menu for this frame.
 * @param {!Event} e Mouse event.
 * @private
 */
Blockly.Frame.prototype.showContextMenu_ = function(e) {
  if (!this.workspace || this.workspace.options.readOnly) {
    return;
  }
  var frame = this;
  var menuOptions = [];
  if (this.isEditable()) {
    var enableCleanup = !this.isCollapsed && Object.keys(this.blockDB_).length > 0;
    menuOptions.push(Blockly.ContextMenu.frameDuplicateOption(frame, e));
    menuOptions.push(Blockly.ContextMenu.frameCleanupOption(frame, enableCleanup));
    menuOptions.push(Blockly.ContextMenu.frameFitToContentsOption(frame, enableCleanup));
    menuOptions.push(Blockly.ContextMenu.frameSetColorOption(frame, e));
    menuOptions.push(Blockly.ContextMenu.frameDeleteOption(frame, e));
  }
  Blockly.ContextMenu.show(e, menuOptions, this.RTL);
  Blockly.ContextMenu.currentFrame = this;
};

/* ---- Title, colour, lock -------------------------------------------------- */

/**
 * Handle the frame's title being edited.
 * @param {string} newTitle The new title of the frame
 */
Blockly.Frame.prototype.onTitleChange = function(newTitle) {
  Blockly.Events.fire(new Blockly.Events.FrameRetitle(this, newTitle));
  this.title = newTitle;
};

/**
 * @private
 */
Blockly.Frame.prototype.onInputTitle = function() {
  this.resizeTitleInputWidth();
};

/**
 * The font the title is drawn in; see .blocklyFrameTitleWrapper in css.js.
 * @const {string}
 */
Blockly.Frame.TITLE_FONT = '12px "PingFang SC", sans-serif';

/**
 * Size the title input to its content.
 *
 * Measured with canvas text metrics, not the input's scrollWidth: a frame is
 * often made while its workspace is not on screen -- a sprite's page loading
 * in the background -- and without layout scrollWidth is 0, which squeezed
 * the title down to a sliver of its first character.
 */
Blockly.Frame.prototype.resizeTitleInputWidth = function() {
  if (!this.titleInput_) {
    return;
  }
  var ctx = Blockly.Frame.measureContext_;
  if (!ctx) {
    ctx = Blockly.Frame.measureContext_ =
        document.createElement('canvas').getContext('2d');
  }
  ctx.font = Blockly.Frame.TITLE_FONT;
  var width = ctx.measureText(this.titleInput_.value || '').width;
  this.titleInput_.style.width = Math.ceil(width) + 10 + 'px';
};

/**
 * Shared context for measuring titles.
 * @type {CanvasRenderingContext2D}
 * @private
 */
Blockly.Frame.measureContext_ = null;

/**
 * Set the title of the frame.
 * @param {string} newTitle The new title of the frame.
 */
Blockly.Frame.prototype.setTitle = function(newTitle) {
  if (this.title != newTitle) {
    Blockly.Events.fire(new Blockly.Events.FrameRetitle(this, newTitle));
    this.title = newTitle;
    this.titleInput_.value = this.title;
    // The input is sized to its content, and only the input event does that --
    // so a title arriving from anywhere but the keyboard has to size it here.
    this.resizeTitleInputWidth();
    this.updateTitleBoxSize();
  }
};

/**
 * Set the color of the frame.
 * @param {string} color The new color of the frame, as "r, g, b".
 */
Blockly.Frame.prototype.setColor = function(color) {
  if (this.color !== color) {
    this.fireFrameChange('color', {color: this.color}, {color: color});
    this.color = color;
    this.frameGroup_.style.setProperty('--frame-color', color);
    this.svgRect_.setAttribute('fill', 'rgba(' + color + ',0.12)');
  }
};

/**
 * Lock or unlock the frame.  A locked frame and everything it owns cannot be
 * clicked, dragged or edited, and nothing can be snapped onto its stacks.
 * @param {boolean} locked True to lock.
 */
Blockly.Frame.prototype.setLocked = function(locked) {
  locked = !!locked;
  if (!this.workspace || locked === this.locked) {
    return;
  }
  this.fireFrameChange('locked', {locked: this.locked}, {locked: locked});
  this.locked = locked;
  if (locked) {
    Blockly.utils.addClass(this.frameGroup_, 'blocklyFrameLocked');
  } else {
    Blockly.utils.removeClass(this.frameGroup_, 'blocklyFrameLocked');
  }
  this.syncAllMembers_();
};

/**
 * Toggle lock state -- the lock button.
 */
Blockly.Frame.prototype.triggerChangeLock = function() {
  if (Blockly.locked) {
    return;
  }
  Blockly.Events.setGroup(true);
  this.setLocked(!this.locked);
  Blockly.Events.setGroup(false);
};

/* ---- Collapsing ----------------------------------------------------------- */

/**
 * Collapse or expand the frame.
 * @param {boolean} collapsed True to collapse.
 * @param {boolean=} opt_animate Animate the change.
 */
Blockly.Frame.prototype.setCollapsed = function(collapsed, opt_animate) {
  collapsed = !!collapsed;
  if (!this.workspace || collapsed === this.isCollapsed) {
    return;
  }
  this.fireFrameChange('collapsed', {collapsed: this.isCollapsed}, {collapsed: collapsed});
  this.isCollapsed = collapsed;
  this.applyCollapsedState_(!!opt_animate);
  this.workspace.resizeContents();
  this.workspace.queueIntersectionCheck();
};

/**
 * Toggle collapsed state.
 * @param {Event|boolean=} isCollapsed The state to go to.  A boolean means the
 *     change came from somewhere other than the user's own click and is
 *     applied without animation; anything else toggles, animated.
 */
Blockly.Frame.prototype.triggerChangeCollapsed = function(isCollapsed) {
  if (Blockly.locked || this.locked) {
    return;
  }
  var programmatic = typeof isCollapsed === 'boolean';
  var newStatus = programmatic ? isCollapsed : !this.isCollapsed;
  if (newStatus === this.isCollapsed) {
    return;
  }
  Blockly.Events.setGroup(true);
  this.setCollapsed(newStatus, !programmatic);
  // 只有用户点的这一下才带着下面的东西走。撤销、重做、协作来的事件、载入作品走的是
  // setCollapsed 本身：它们回放的是当时已经记下的那几条挪动事件，在这里再挪一遍就挪两次了。
  if (!programmatic) {
    this.shiftNeighboursBelow_(newStatus);
  }
  Blockly.Events.setGroup(false);
};

/**
 * 折叠 / 展开之后，让这个框下面的东西跟着上移 / 下移，不在原地留一个空洞（或压在展开的内容上）。
 *
 * 框折起来以后矩形的高度不变（rect_），只是画成一条 COLLAPSED_HEIGHT 高的条，所以差额是
 * 矩形高度减去这条的高度。「下面」指：顶边在这个框底边以下、横向和它有重叠的别的框和不属于
 * 任何框的积木串。属于别的框的积木跟着它们的框走，不在这里单独挪。
 *
 * 展开时底边按折起来的样子算：折起来时挪上去的东西正好贴在那里。挪动走普通的 moveBy，
 * 事件和这一次折叠在同一个事件组里，一次撤销全部回去。
 *
 * @param {boolean} collapsed 刚折叠（true）还是刚展开（false）。
 * @private
 */
Blockly.Frame.prototype.shiftNeighboursBelow_ = function(collapsed) {
  var ws = this.workspace;
  var r = this.rect_;
  var delta = r.height - Blockly.Frame.COLLAPSED_HEIGHT;
  if (!ws || delta <= 0) {
    return;
  }
  var dy = collapsed ? -delta : delta;
  var edge = collapsed ? r.bottom : r.bottom - delta;
  // 顶边允许差一点点：紧挨着贴在框底下的东西，坐标常常差半个像素。
  var from = edge - 2;
  var movers = [];
  var frames = ws.getAllFrames();
  for (var i = 0; i < frames.length; i++) {
    var other = frames[i];
    if (other === this) {
      continue;
    }
    var o = other.rect_;
    if (o.top >= from && o.left < r.right && o.right > r.left) {
      movers.push(other);
    }
  }
  var tops = ws.getTopBlocks(false);
  for (var j = 0; j < tops.length; j++) {
    var block = tops[j];
    if (block.frame_ || block.isInsertionMarker()) {
      continue;
    }
    var xy = block.getRelativeToSurfaceXY();
    var size = block.getHeightWidth();
    var left = this.RTL ? xy.x - size.width : xy.x;
    if (xy.y >= from && left < r.right && left + size.width > r.left) {
      movers.push(block);
    }
  }
  if (!movers.length) {
    return;
  }
  var resizes = ws.resizesEnabled_ !== false;
  if (resizes && ws.setResizesEnabled) {
    ws.setResizesEnabled(false);
  }
  for (var k = 0; k < movers.length; k++) {
    movers[k].moveBy(0, dy);
  }
  if (resizes && ws.setResizesEnabled) {
    ws.setResizesEnabled(true);
  } else {
    ws.resizeContents();
  }
};

/**
 * Put the frame's drawing and its stacks into whatever isCollapsed now says.
 *
 * Collapsing takes the stacks out of the document rather than hiding them.
 * Blink lays out SVG text under display:none exactly as it does under
 * display:block, so hiding bought almost nothing; out of the document, a
 * collapsed frame's blocks cost nothing per frame at all.
 *
 * @param {boolean} animate Whether to animate the change.
 * @private
 */
Blockly.Frame.prototype.applyCollapsedState_ = function(animate) {
  var collapsed = this.isCollapsed;
  this.stopCollapseAnimation_();
  this.collapseContentForeignObject_.setAttribute('width', this.rect_.width);
  if (collapsed) {
    Blockly.utils.addClass(this.frameGroup_, 'blocklyFrameCollapsed');
    this.updateCollapsedContent_();
    if (!this.collapseContent_.parentNode) {
      this.collapseContentForeignObjectBody_.appendChild(this.collapseContent_);
    }
  } else {
    Blockly.utils.removeClass(this.frameGroup_, 'blocklyFrameCollapsed');
    this.svgRect_.style.display = '';
    // Back in the document before anything is drawn: a detached block cannot
    // be animated.
    this.setMembersHidden_(false);
  }
  this.resizeGroup_.style.display = collapsed ? 'none' : '';
  // Connections and comment bubbles follow the new state at once; only the
  // blocks themselves wait for the animation.
  this.syncAllMembers_();
  this.runCollapseAnimation_(animate);
};

/**
 * Take the frame's stacks out of the document, or put them back.
 * @param {boolean} hidden True to take them out.
 * @private
 */
Blockly.Frame.prototype.setMembersHidden_ = function(hidden) {
  if (this.membersHidden_ === hidden) {
    return;
  }
  this.membersHidden_ = hidden;
  this.syncAllMembers_();
  var ws = this.workspace;
  if (ws && ws.textLayer) {
    ws.textLayer.invalidate();
    ws.textLayer.scheduleDraw();
  }
  if (ws && ws.queueIntersectionCheck) {
    ws.queueIntersectionCheck();
  }
};

/**
 * Stop a collapse animation half way and leave everything it touched as it
 * would be at rest.
 * @private
 */
Blockly.Frame.prototype.stopCollapseAnimation_ = function() {
  if (!this.collapseAnimation_) {
    return;
  }
  window.cancelAnimationFrame(this.collapseAnimation_);
  this.collapseAnimation_ = null;
  this.setBlocksAlpha_('');
  this.collapseContentForeignObject_.style.opacity = '';
  this.collapseContentForeignObject_.style.display = '';
  this.svgRect_.setAttribute('height', this.rect_.height);
  this.setLabelsOnOwnText_(false);
};

/**
 * Set the opacity of the stacks this frame owns.
 * @param {string} alpha An opacity, or the empty string to clear it.
 * @private
 */
Blockly.Frame.prototype.setBlocksAlpha_ = function(alpha) {
  var members = this.getMembers_();
  for (var i = 0; i < members.length; i++) {
    var root = members[i].getSvgRoot();
    if (root) {
      root.style.opacity = alpha;
    }
  }
};

/**
 * Fold the frame's blocks into its collapsed bar, or unfold them.
 *
 * The blocks fade while the frame's fill shrinks to the height of the bar, so
 * the two read as one thing folding.  They leave the document only once the
 * animation is over: a detached block cannot be drawn.
 *
 * @param {boolean} animate Whether to animate rather than jump.
 * @private
 */
Blockly.Frame.prototype.runCollapseAnimation_ = function(animate) {
  var collapsing = this.isCollapsed;
  var short = Blockly.Frame.COLLAPSED_HEIGHT;
  var bar = this.collapseContentForeignObject_;
  var self = this;

  var settle = function() {
    self.collapseAnimation_ = null;
    self.setBlocksAlpha_('');
    bar.style.opacity = '';
    bar.style.display = '';
    self.svgRect_.setAttribute('height', self.rect_.height);
    if (collapsing) {
      self.setMembersHidden_(true);
      self.svgRect_.style.display = 'none';
    } else if (self.collapseContent_.parentNode) {
      self.collapseContentForeignObjectBody_.removeChild(self.collapseContent_);
    }
    self.setLabelsOnOwnText_(false);
  };

  if (!animate || !Blockly.Frame.COLLAPSE_ANIMATION_MS ||
      Blockly.Frame.prefersReducedMotion_() || !window.requestAnimationFrame) {
    settle();
    return;
  }

  var full = this.rect_.height;
  // Both directions run forwards, from the state the frame is leaving to the
  // one it is entering, so the easing reads the same way round either way.
  var fromHeight = collapsing ? full : short;
  var toHeight = collapsing ? short : full;
  // The bar is hidden by a class rule while the frame is expanded; an inline
  // display outranks it for as long as the animation needs it on screen.
  bar.style.display = 'block';
  // Labels are painted on the TextLayer canvas, which has no opacity per
  // stack: for the length of the animation they go back to their own <text>
  // so that they fade with their blocks.
  this.setLabelsOnOwnText_(true);
  var start = Date.now();
  var duration = Blockly.Frame.COLLAPSE_ANIMATION_MS;

  var step = function() {
    if (!self.workspace || self.isCollapsed !== collapsing) {
      // Disposed, or toggled again mid-animation; whoever did that owns the
      // frame's state now.
      self.collapseAnimation_ = null;
      return;
    }
    var t = (Date.now() - start) / duration;
    if (t >= 1) {
      settle();
      self.workspace.queueIntersectionCheck();
      return;
    }
    // easeOutCubic: most of the distance early, so the frame answers the
    // click at once and only the last few pixels are eased.
    var e = 1 - Math.pow(1 - t, 3);
    self.svgRect_.setAttribute('height', fromHeight + (toHeight - fromHeight) * e);
    // Text crossfading against text is mush, so the two halves do not
    // overlap: the blocks are gone by 60% of the way in and the bar arrives
    // after that, and the other way round on the way out.
    var blockAlpha;
    var barAlpha;
    if (collapsing) {
      blockAlpha = Math.max(0, 1 - t / 0.6);
      barAlpha = 1 - blockAlpha;
    } else {
      blockAlpha = Math.max(0, (t - 0.6) / 0.4);
      barAlpha = Math.max(0, 1 - t / 0.4);
    }
    self.setBlocksAlpha_(String(blockAlpha));
    bar.style.opacity = String(barAlpha);
    self.collapseAnimation_ = window.requestAnimationFrame(step);
  };
  this.collapseAnimation_ = window.requestAnimationFrame(step);
};

/**
 * Hand this frame's labels back to their own SVG text, or to the label canvas.
 *
 * The canvas paints every label on the workspace as one display item, but it
 * has no opacity of its own per stack and it lies under the drag surface.  For
 * the length of a collapse animation or a drag these stacks paint their own
 * text again.
 *
 * @param {boolean} own True to draw the labels as SVG text.
 * @private
 */
Blockly.Frame.prototype.setLabelsOnOwnText_ = function(own) {
  if (own === this.blocksOnOwnText_ || !this.workspace) {
    return;
  }
  this.blocksOnOwnText_ = own;
  if (this.workspace.bumpGeometryGeneration) {
    this.workspace.bumpGeometryGeneration();
  }
  if (this.workspace.textLayer) {
    this.workspace.textLayer.invalidate();
    this.workspace.textLayer.draw();
  }
};

/* ---- Culling -------------------------------------------------------------- */

/**
 * Put the frame's own drawing in the document, or take it out.
 *
 * A frame is a rectangle, a live HTML <input> inside a foreignObject, a
 * collapsed bar and eight resize handles.  Off screen that is a dozen nodes
 * laid out on every frame of every pan, for something nobody can see.  The
 * blocks it owns are culled separately, on their own bounds, like any other.
 *
 * @param {boolean} intersects Whether the frame is within the viewport.
 * @package
 */
Blockly.Frame.prototype.setIntersects = function(intersects) {
  if (intersects === this.intersects_ || !this.frameGroup_) {
    return;
  }
  if (!intersects) {
    // Never cull what the user is holding, has selected, or is typing into.
    if (this.selected || this.isDragging_ || this.resizing_ ||
        (this.titleInput_ && document.activeElement === this.titleInput_)) {
      return;
    }
  }
  this.intersects_ = intersects;
  var chrome = [
    this.svgRect_,
    this.foreignObject_,
    this.resizeGroup_,
    this.collapseContentForeignObject_
  ];
  for (var i = 0; i < chrome.length; i++) {
    var node = chrome[i];
    if (!node) {
      continue;
    }
    if (intersects) {
      // In paint order: the fill first, the collapsed bar last.
      this.frameGroup_.appendChild(node);
    } else if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
  }
};

/**
 * Put the frame's drawing back in the document if culling took it out, so
 * that it can be measured, dragged or edited.
 * @package
 */
Blockly.Frame.prototype.reattachIfDetached = function() {
  if (!this.intersects_) {
    this.setIntersects(true);
  }
};

/* ---- Disposal ------------------------------------------------------------- */

/**
 * Dispose of this frame.
 * @param {?boolean} retainBlocks Keep the stacks the frame owns; otherwise
 *     they are deleted with it.
 */
Blockly.Frame.prototype.dispose = function(retainBlocks) {
  if (!this.workspace) {
    // The frame has already been deleted.
    return;
  }
  var ws = this.workspace;
  if (this.dragBundle_) {
    this.moveOffDragSurface_();
  }
  if (this.resizing_) {
    this.endResize_();
  }
  this.stopCollapseAnimation_();
  if (ws.highlightedFrame_ === this) {
    ws.highlightedFrame_ = null;
  }
  var members = this.getMembers_();

  // Announced before the blocks go: undo runs the group backwards, so the
  // blocks come back first and the frame, coming back after them, finds them.
  if (this.rendered) {
    Blockly.Events.fire(new Blockly.Events.FrameDelete(this));
  }
  // From here on nothing about this frame is news.
  this.rendered = false;

  for (var i = 0; i < members.length; i++) {
    this.detachBlock_(members[i]);
  }
  if (!retainBlocks) {
    for (var j = 0; j < members.length; j++) {
      var block = members[j];
      if (block.workspace) {
        ws.fireDeletionListeners(block);
        block.dispose(false, true);
      }
    }
  }

  if (Blockly.selected === this) {
    Blockly.selected = null;
  }
  this.selected = false;
  goog.dom.removeNode(this.frameGroup_);
  this.frameGroup_ = null;
  this.svgRect_ = null;
  this.blockDB_ = {};
  this.workspace = null;

  ws.removeTopFrame(this);
  ws.resizeContents();
};
