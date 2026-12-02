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
 * @fileoverview Methods for graphically rendering a block as SVG.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.BlockSvg');

goog.require('Blockly.Block');
goog.require('Blockly.BlockAnimations');
goog.require('Blockly.ContextMenu');
goog.require('Blockly.Events.Ui');
goog.require('Blockly.Events.BlockMove');
goog.require('Blockly.Events.CommentMove');
goog.require('Blockly.Grid');
goog.require('Blockly.RenderedConnection');
goog.require('Blockly.scratchBlocksUtils');
goog.require('Blockly.Tooltip');
goog.require('Blockly.Touch');
goog.require('Blockly.utils');

goog.require('goog.Timer');
goog.require('goog.asserts');
goog.require('goog.dom');
goog.require('goog.math.Coordinate');


/**
 * Class for a block's SVG representation.
 * Not normally called directly, workspace.newBlock() is preferred.
 * @param {!Blockly.Workspace} workspace The block's workspace.
 * @param {?string} prototypeName Name of the language object containing
 *     type-specific functions for this block.
 * @param {string=} opt_id Optional ID.  Use this ID if provided, otherwise
 *     create a new ID.  If the ID conflicts with an in-use ID, a new one will
 *     be generated.
 * @extends {Blockly.Block}
 * @constructor
 */
Blockly.BlockSvg = function(workspace, prototypeName, opt_id) {
  // Create core elements for the block.
  /**
   * @type {SVGElement}
   * @private
   */
  this.svgGroup_ = Blockly.utils.createSvgElement('g', {}, null);
  /** @type {SVGElement} */
  this.svgPath_ = Blockly.utils.createSvgElement('path',
      {'class': 'blocklyPath blocklyBlockBackground'},
      this.svgGroup_);
  this.svgPath_.tooltip = this;

  /** @type {boolean} */
  this.rendered = false;

  /**
   * Whether to move the block to the drag surface when it is dragged.
   * True if it should move, false if it should be translated directly.
   * @type {boolean}
   * @private
   */
  this.useDragSurface_ = Blockly.utils.is3dSupported() && !!workspace.blockDragSurface_;

  Blockly.Tooltip.bindMouseEvents(this.svgPath_);
  Blockly.BlockSvg.superClass_.constructor.call(this,
      workspace, prototypeName, opt_id);

  // Expose this block's ID on its top-level SVG group.
  if (this.svgGroup_.dataset) {
    this.svgGroup_.dataset.id = this.id;
  }
};
goog.inherits(Blockly.BlockSvg, Blockly.Block);

/**
 * Height of this block, not including any statement blocks above or below.
 * Height is in workspace units.
 */
Blockly.BlockSvg.prototype.height = 0;

/**
 * Width of this block, including any connected value blocks.
 * Width is in workspace units.
 */
Blockly.BlockSvg.prototype.width = 0;

/**
 * Minimum width of block if insertion marker; comes from inserting block.
 * @type {number}
 */
Blockly.BlockSvg.prototype.insertionMarkerMinWidth_ = 0;

/**
 * Opacity of this block between 0 and 1.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.prototype.opacity_ = 1;

/**
 * Original location of block being dragged.
 * @type {goog.math.Coordinate}
 * @private
 */
Blockly.BlockSvg.prototype.dragStartXY_ = null;

/**
 * Whether the block glows as if running.
 * @type {boolean}
 * @private
 */
Blockly.BlockSvg.prototype.isGlowingBlock_ = false;

/**
 * Whether the block's whole stack glows as if running.
 * @type {boolean}
 * @private
 */
Blockly.BlockSvg.prototype.isGlowingStack_ = false;

/**
 * Constant for identifying rows that are to be rendered inline.
 * Don't collide with Blockly.INPUT_VALUE and friends.
 * @const
 */
Blockly.BlockSvg.INLINE = -1;

Blockly.BlockSvg.prototype.hidden = false;
/**
 * Create and initialize the SVG representation of the block.
 * May be called more than once.
 */
Blockly.BlockSvg.prototype.initSvg = function() {
  goog.asserts.assert(this.workspace.rendered, 'Workspace is headless.');
  if (!this.isInsertionMarker()) { // Insertion markers not allowed to have inputs or icons
    // Input shapes are empty holes drawn when a value input is not connected.
    for (var i = 0, input; input = this.inputList[i]; i++) {
      input.init();
      input.initOutlinePath(this.svgGroup_);
    }
    var icons = this.getIcons();
    for (i = 0; i < icons.length; i++) {
      icons[i].createIcon();
    }
  }
  this.updateColour();
  this.updateMovable();
  if (!this.workspace.options.readOnly && !this.eventsInit_) {
    Blockly.bindEventWithChecks_(
        this.getSvgRoot(), 'mousedown', this, this.onMouseDown_);
  }
  this.eventsInit_ = true;

  if (!this.getSvgRoot().parentNode) {
    Blockly.BlockSvg.appendToGroup(this.workspace.getCanvas(),
        this.getSvgRoot());
  }
};

/**
 * Select this block.  Highlight it visually.
 */
Blockly.BlockSvg.prototype.select = function() {
  if(Blockly.locked) return;
  if (this.isShadow() && this.getParent()) {
    // Shadow blocks should not be selected.
    this.getParent().select();
    return;
  }
  if (Blockly.selected == this) {
    return;
  }
  var oldId = null;
  if (Blockly.selected) {
    oldId = Blockly.selected.id;
    // Unselect any previously selected block.
    Blockly.Events.disable();
    try {
      Blockly.selected.unselect();
    } finally {
      Blockly.Events.enable();
    }
  }
  var event = new Blockly.Events.Ui(null, 'selected', oldId, this.id);
  event.workspaceId = this.workspace.id;
  Blockly.Events.fire(event);
  Blockly.selected = this;
  this.addSelect();
};

/**
 * Unselect this block.  Remove its highlighting.
 */
Blockly.BlockSvg.prototype.unselect = function() {
  if (Blockly.selected != this) {
    return;
  }
  var event = new Blockly.Events.Ui(null, 'selected', this.id, null);
  event.workspaceId = this.workspace.id;
  Blockly.Events.fire(event);
  Blockly.selected = null;
  this.removeSelect();
};

/**
 * Glow only this particular block, to highlight it visually as if it's running.
 * @param {boolean} isGlowingBlock Whether the block should glow.
 */
Blockly.BlockSvg.prototype.setGlowBlock = function(isGlowingBlock) {
  this.isGlowingBlock_ = isGlowingBlock;
  this.updateColour();
};

/**
 * Glow the stack starting with this block, to highlight it visually as if it's running.
 * @param {boolean} isGlowingStack Whether the stack starting with this block should glow.
 */
Blockly.BlockSvg.prototype.setGlowStack = function(isGlowingStack) {
  this.isGlowingStack_ = isGlowingStack;
  // Update the applied SVG filter if the property has changed
  var svg = this.getSvgRoot();
  if (this.isGlowingStack_ && !svg.hasAttribute('filter')) {
    var stackGlowFilterId = this.workspace.options.stackGlowFilterId || 'blocklyStackGlowFilter';
    svg.setAttribute('filter', 'url(#' + stackGlowFilterId + ')');
  } else if (!this.isGlowingStack_ && svg.hasAttribute('filter')) {
    svg.removeAttribute('filter');
  }
};

/**
 * Block's mutator icon (if any).
 * @type {Blockly.Mutator}
 */
Blockly.BlockSvg.prototype.mutator = null;

/**
 * Block's comment icon (if any).
 * @type {Blockly.Comment}
 */
Blockly.BlockSvg.prototype.comment = null;

/**
 * Block's warning icon (if any).
 * @type {Blockly.Warning}
 */
Blockly.BlockSvg.prototype.warning = null;

/**
 * Returns a list of mutator, comment, and warning icons.
 * @return {!Array} List of icons.
 */
Blockly.BlockSvg.prototype.getIcons = function() {
  var icons = [];
  if (this.mutator) {
    icons.push(this.mutator);
  }
  if (this.comment) {
    icons.push(this.comment);
  }
  if (this.warning) {
    icons.push(this.warning);
  }
  return icons;
};

/**
 * Make a list of all of the icons (comment, warning, and mutator) that are
 * on this block and its descendants.  Moving an icon moves the bubble that
 * extends from it if that bubble is open.
 * @return {!Array.<!Object>} The list of all icons and their locations.
 */
Blockly.BlockSvg.prototype.initIconData = function() {
  // Build a list of icons that need to be moved and where they started.
  var dragIconData = [];
  var descendants = this.getDescendants(false);
  for (var i = 0, descendant; descendant = descendants[i]; i++) {
    var icons = descendant.getIcons();
    for (var j = 0; j < icons.length; j++) {
      const icon = icons[j];
      const data = {
        // goog.math.Coordinate with x and y properties (workspace coordinates).
        location: icon.getIconLocation(),
        // Blockly.Icon
        icon,
        currentLocation: null,
      };
      const setCurrentLocation = () => {
        data.currentLocation = icon.isVisible() ? icon.bubble_.comment.currentLocation() : null;
        if (!data.currentLocation) {
          requestAnimationFrame(setCurrentLocation);
        }
      };
      setCurrentLocation();
      dragIconData.push(data);
    }
  }
  return dragIconData;
};

Blockly.BlockSvg.prototype.intersects_ = true;

/**
 * Counter handing out paint-order keys to block groups.  A stack that leaves
 * the document has to come back in the same place, not on top of its
 * neighbours.
 * @private
 */
Blockly.BlockSvg.nextZOrder_ = 0;

/**
 * Append a block's SVG to a group and give it the frontmost paint order.
 * @param {!Element} parent Group to append to.
 * @param {!Element} root The block's SVG group.
 * @package
 */
Blockly.BlockSvg.appendToGroup = function(parent, root) {
  root.blocklyZOrder_ = Blockly.BlockSvg.nextZOrder_++;
  parent.appendChild(root);
};

/**
 * Put a block's SVG back into a group at its recorded paint order.
 * @param {!Element} parent Group to insert into.
 * @param {!Element} root The block's SVG group.
 * @private
 */
Blockly.BlockSvg.reinsertIntoGroup_ = function(parent, root) {
  if (root.blocklyZOrder_ === undefined) {
    Blockly.BlockSvg.appendToGroup(parent, root);
    return;
  }
  var children = parent.childNodes;
  for (var i = 0; i < children.length; i++) {
    var order = children[i].blocklyZOrder_;
    if (order !== undefined && order > root.blocklyZOrder_) {
      parent.insertBefore(root, children[i]);
      return;
    }
  }
  parent.appendChild(root);
};

/**
 * Show or hide a top-level stack that has scrolled out of the viewport.
 *
 * The stack is detached from the document rather than hidden with
 * display:none.  Blink still runs style recalculation and SVG text layout over
 * display:none subtrees, and on a large project that is the dominant cost of
 * every zoom frame -- the labels the user cannot see are the ones being laid
 * out.  Only leaving the document avoids it.
 * @param {boolean} intersects Whether the stack is within the viewport.
 */
Blockly.BlockSvg.prototype.setIntersects = function(intersects) {
  if (intersects === this.intersects_) {
    return;
  }
  if (intersects && this.frameHidden_) {
    // Out of the document because its frame is collapsed; only the frame puts
    // it back (setFrameHidden).
    return;
  }
  var root = this.getSvgRoot();
  if (!root) {
    this.intersects_ = intersects;
    return;
  }
  if (intersects) {
    var parent = this.detachedParent_;
    this.detachedParent_ = null;
    if (parent && !root.parentNode) {
      root.blocklyDetachedFrom_ = null;
      /*
       * A palette has no paint order to keep: its blocks sit in rows and never
       * overlap, and a dragged one is on the drag surface.  Looking for the
       * right place walks every child of the canvas, and a palette rebuild
       * puts every one of its blocks back in turn (VerticalFlyout.layout_) --
       * with two thousand blocks that walk was quadratic, half a second of a
       * rebuild.  Appending is the same picture.
       */
      if (this.workspace.isFlyout) {
        Blockly.BlockSvg.appendToGroup(parent, root);
      } else {
        Blockly.BlockSvg.reinsertIntoGroup_(parent, root);
      }
      /*
       * A block in a flyout has an invisible rectangle behind it, covering the
       * whole row, so that the gaps in the block's own outline are still
       * somewhere you can take hold of it.  It belongs immediately before its
       * block -- behind it -- and it goes back there with it.
       */
      if (this.flyoutRect_ && !this.flyoutRect_.parentNode && root.parentNode) {
        // Wherever the block actually landed -- reinsertIntoGroup_ decides
        // that, and it is not always the group it was asked about.
        root.parentNode.insertBefore(this.flyoutRect_, root);
      }
    }
  } else {
    // Never pull the stack the user is holding out from under them.
    if (this.beingDragged_ ||
        (this.workspace.isDragging && this.workspace.isDragging())) {
      return;
    }
    if (!root.parentNode) {
      return;
    }
    this.detachedParent_ = root.parentNode;
    /*
     * 在根节点上留一条「从哪儿摘的」，给 getRelativeToSurfaceXY 的那趟走用。
     *
     * 摘出视口的是**整条脚本的根**，它没有「上一块积木」可问（blocklyCulledParent_
     * 管的是被剪掉的尾巴），那趟走到这里就断了。摘走的地方通常就是工作区画布，
     * 接上去立刻就停；拖代码框时是临时装着框和它的积木的那个组，接上去才加得上
     * 拖动的位移。
     */
    root.blocklyDetachedFrom_ = root.parentNode;
    root.parentNode.removeChild(root);
    if (this.flyoutRect_ && this.flyoutRect_.parentNode) {
      this.flyoutRect_.parentNode.removeChild(this.flyoutRect_);
    }
  }
  this.intersects_ = intersects;
};

/**
 * Put this stack back in the document if it is currently detached, so that it
 * can be measured and laid out.  The next intersection check detaches it again
 * if it is still off-screen.
 * @package
 */
Blockly.BlockSvg.prototype.reattachIfDetached = function() {
  if (!this.intersects_) {
    this.setIntersects(true);
  }
  // A stack can have blanked blocks and no cut tail -- scrolled to the bottom
  // of a script, everything above it is blanked and there is nothing below to
  // cut -- so both have to be checked, or it gets laid out with its own
  // drawing missing.
  if ((this.culledTails_ && this.culledTails_.length) ||
      (this.blankedBlocks_ && this.blankedBlocks_.length)) {
    this.setTailCull(-Infinity, Infinity);
  }
};

/**
 * How much further than asked each tail-cull walk trims, in workspace units.
 *
 * Deciding what to trim means walking the whole stack, so without this every
 * scrolled frame paid for a walk of the entire script.  Overshooting lets the
 * answer be reused for the next few frames.
 *
 * Larger is not better: the extra range is content left in the document for
 * the compositor to carry.  Measured while wheel-scrolling a 19899-block
 * project, average frame / p95 / peak DOM:
 *
 *     0    33.4ms / 45.6 / 5293      (a walk every frame)
 *   120    21.1ms / 34.3 / 5517
 *   200    19.6ms / 36.4 / 5723
 *   600    20.0ms / 45.7 / 7174
 *  1600    21.3ms / 69.4 / 10461
 *
 * @type {number}
 */
Blockly.BlockSvg.TAIL_CULL_HYSTERESIS = 200;

/**
 * Top of the range the last tail-cull walk covers, in workspace units.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.prototype.cullWindowTop_ = 0;

/**
 * Bottom of the range the last tail-cull walk covers, in workspace units.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.prototype.cullWindowBottom_ = 0;

/**
 * Workspace geometry generation the cull window was computed against, or -1
 * when there is nothing cached.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.prototype.cullWindowGeneration_ = -1;

/**
 * Whether the user is currently dragging this block.  Culling skips it: its
 * drawing is on the drag surface while its workspace coordinates still point
 * at where the drag began.
 * @type {boolean}
 * @private
 */
Blockly.BlockSvg.prototype.beingDragged_ = false;

/**
 * Detach the part of this stack that hangs below `limitY`.
 *
 * Viewport culling works on whole top-level stacks, which does nothing for a
 * project that is one very long script.  Because a next-connected block is a
 * child of the block above it, detaching the first block past the bottom of
 * the viewport takes the entire tail with it in one operation.
 *
 * Blocks above the viewport cannot be detached the same way -- they are
 * ancestors of the visible ones -- so this only trims downwards.
 * @param {number} limitY How far below the top of this stack to keep, in
 *     workspace units.  Infinity restores the whole stack.
 * @package
 */
Blockly.BlockSvg.prototype.setTailCull = function(top, bottom) {
  // A non-finite edge means there is nothing to trim on that side, so calling
  // this with no arguments -- or with the old single-argument form -- restores
  // rather than blanking the whole stack.
  if (!isFinite(top)) {
    top = -Infinity;
  }
  if (!isFinite(bottom)) {
    bottom = Infinity;
  }

  // Deciding what to trim means walking the whole stack, which on a script of
  // several thousand blocks costs more than the frame it is trying to save.
  // Scrolling a little does not change which blocks belong in the document, so
  // each walk keeps a margin beyond what was asked for and the result is reused
  // until the viewport reaches the edge of it.
  var generation = this.workspace ? this.workspace.geometryGeneration_ : -1;
  var trimming = bottom !== Infinity || top !== -Infinity;
  if (trimming && this.cullWindowGeneration_ === generation &&
      top >= this.cullWindowTop_ && bottom <= this.cullWindowBottom_) {
    return;
  }

  var cuts = [];
  var blanks = [];
  if (trimming) {
    var slack = Blockly.BlockSvg.TAIL_CULL_HYSTERESIS;
    top -= slack;
    bottom += slack;
    this.collectTailCuts_(0, top, bottom, cuts, blanks);
    this.cullWindowTop_ = top;
    this.cullWindowBottom_ = bottom;
    this.cullWindowGeneration_ = generation;
  } else {
    this.cullWindowGeneration_ = -1;
  }
  var previousCuts = this.culledTails_ || [];
  var previousBlanks = this.blankedBlocks_ || [];
  var cutsSame = cuts.length === previousCuts.length;
  for (var i = 0; cutsSame && i < cuts.length; i++) {
    if (cuts[i] !== previousCuts[i].block) {
      cutsSame = false;
    }
  }
  var blanksSame = blanks.length === previousBlanks.length;
  for (var i = 0; blanksSame && i < blanks.length; i++) {
    if (blanks[i] !== previousBlanks[i]) {
      blanksSame = false;
    }
  }
  if (cutsSame && blanksSame) {
    return;
  }
  // Label hiding walks the attached part of the stack, so it has to be undone
  // before the attached part changes -- otherwise labels in a part that comes
  // back are left showing, and labels in a part that goes away are recorded
  // against nodes that are no longer in the document.
  this.setLabelsHidden(false);

  // Cuts have to come back before the blanks are touched: a cut hides a whole
  // subtree, and a block inside it must not be blanked while detached.  When
  // the cut points have not moved -- the usual case, since the top and bottom
  // boundaries cross block edges at different times -- putting the tail back
  // only to detach it again is thousands of nodes of pure waste.
  if (!cutsSame) {
    this.restoreTailCuts_();
  }

  // Scrolling moves the boundary by a block or two, so tearing the whole set
  // down and rebuilding it was doing thousands of DOM operations to change a
  // handful.  Only the difference is applied.
  var token = ++Blockly.BlockSvg.blankMarkToken_;
  for (var i = 0; i < blanks.length; i++) {
    blanks[i].blankMark_ = token;
  }
  for (var i = 0; i < previousBlanks.length; i++) {
    if (previousBlanks[i].blankMark_ !== token) {
      previousBlanks[i].setBlanked(false);
    }
  }
  for (var i = 0; i < blanks.length; i++) {
    blanks[i].setBlanked(true);
  }
  this.blankedBlocks_ = blanks;
  if (!cutsSame) {
    for (var i = 0; i < cuts.length; i++) {
      this.cutAt_(cuts[i]);
    }
  }
};

/**
 * Counter handing out a fresh mark for each blank-set diff.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.blankMarkToken_ = 0;

/**
 * Mark identifying the last blank set this block was part of.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.prototype.blankMark_ = -1;

/**
 * Find where this stack leaves the viewport, descending into substacks.
 *
 * Walking only the next-chain misses the common shape of a big script: a hat
 * with everything inside one `if` or `forever`, where the next-chain is two
 * blocks long and the body is thousands.  Each statement input is walked at
 * its own offset, so a cut can land inside a substack.
 * @param {number} y Offset of this block from the top of the stack.
 * @param {number} limitY How far down to keep, in workspace units.
 * @param {!Array.<!Blockly.BlockSvg>} cuts Blocks to detach, appended to.
 * @private
 */
Blockly.BlockSvg.prototype.collectTailCuts_ = function(y, top, bottom,
    cuts, blanks) {
  var block = this;
  while (block) {
    var height = block.height;
    if (y > bottom) {
      // This block and everything after it hangs below the viewport, and the
      // rest of the script is a DOM descendant, so one detach takes the lot.
      /*
       * 整串的顶块不剪（幽灵积木）。
       *
       * 整串都在视口下面时，把整串摘出文档是 setIntersects 的事：它记着
       * intersects_ 和 detachedParent_，滚回来时由它插回去。在这里把顶块剪掉，
       * intersects_ 还是 true，setIntersects 两头都会提前返回；剪下的记录
       * restoreTailCuts_ 又只认「还挂在原来那块父积木底下」的，顶块没有父积木，
       * 永远不往回放 —— 整串积木的图形从此不在文档里，文字层照样按缓存的位置
       * 画字，一屏只剩漂浮的文字。重画后同一任务里被挪到视口下方的一串（重做一次
       * 拖出、撤销、协作同步）会走到这里：重画安排的重剔先于挪动排的可见性检查。
       */
      if (block.getParent()) {
        cuts.push(block);
      }
      return;
    }
    if (y + height < top) {
      // Entirely above the viewport.  The block itself cannot be detached --
      // everything below it in the script hangs off it -- but its own outline
      // and fields can go, and each substack is a separate branch that can be
      // detached whole.  setBlanked takes the substacks with everything else
      // it owns, so there is no need to look at the inputs at all: scanning
      // them for every block above the viewport was most of the cost of this
      // walk once a script had been scrolled a long way down.
      blanks.push(block);
    } else {
      for (var i = 0, input; input = block.inputList[i]; i++) {
        if (input.type === Blockly.NEXT_STATEMENT && input.connection) {
          var child = input.connection.targetBlock();
          if (child && child.rendered) {
            var offset = input.connection.offsetInBlock_;
            child.collectTailCuts_(y + (offset ? offset.y : 0), top, bottom,
                cuts, blanks);
          }
        }
      }
    }
    var next = block.getNextBlock();
    if (!next) {
      return;
    }
    // getHeightWidth 叠一块积木时扣掉的是一个凹槽的高度（NOTCH_HEIGHT，默认
    // 2 个网格单位 = 8），这里原先写死 4，等于每块多算 4 个单位。一屏之内看不
    // 出来，可长脚本上误差是累加的：1300 块的链子到底部已经差了 4800 单位，于是
    // 走到几千像素深处时 y 早就越过了 bottom，还在视口里的那一段被当成「挂在视口
    // 下面」整条摘掉 —— 积木体消失、canvas 上的标签还在。凹槽高度还能被主题改
    // （applyShape 里的 notchHeight），所以读常量而不是写死。
    y += height - Blockly.BlockSvg.NOTCH_HEIGHT;
    block = next;
  }
};

/**
 * Remove or restore a block's own outline and fields, leaving its group in
 * place as the container for the blocks below it.
 *
 * A block scrolled off the top cannot be detached, because the rest of the
 * script hangs off it in the DOM.  Taking away just its own drawing keeps the
 * tree intact and still stops the browser laying it out.
 * @param {boolean} blank True to strip the block's own drawing.
 * @package
 */
Blockly.BlockSvg.prototype.setBlanked = function(blank) {
  var root = this.getSvgRoot();
  if (!root || !!root.blocklyBlanked_ === blank) {
    return;
  }
  if (blank) {
    // Only the next block has to stay: it is the one the rest of the script
    // hangs off.  Everything else the block owns -- its outline, its fields,
    // its inputs and their reporters, and its substacks -- is invisible too
    // and goes with it.  That matters for the wide blocks a real project is
    // full of, where the inputs outnumber the block's own drawing many times
    // over.
    var next = this.getNextBlock();
    var keep = next ? next.getSvgRoot() : null;
    var kidOf = new Map();
    for (var c = 0; c < this.childBlocks_.length; c++) {
      var kidSvg = this.childBlocks_[c].getSvgRoot();
      if (kidSvg) {
        kidOf.set(kidSvg, this.childBlocks_[c]);
      }
    }
    var removed = [];
    var node = root.firstChild;
    while (node) {
      var following = node.nextSibling;
      if (node !== keep) {
        // 子积木的 SVG 记下是哪块积木的：还原时它要是已经不归这块积木管了，就不能往回放。
        removed.push({node: node, next: following, block: kidOf.get(node) || null});
        root.removeChild(node);
      }
      node = following;
    }
    root.blocklyBlanked_ = removed;
    /*
     * 摘下来的子积木（参数里的积木、影子、C 形积木里的子栈）要记住自己是从哪块
     * 积木底下摘走的，和 cutAt_ 摘尾巴时一样。
     *
     * 不记的话，getRelativeToSurfaceXY 往上走到这个没有父节点的根就停了，把它
     * 相对于父积木的那点位移当成了整个工作区里的绝对位置。这块积木本身看不见
     * 倒无所谓，可它的父积木还在文档里、还会被重排 —— 换主题、改变量名、改字体
     * 都会把每块积木重排一遍。重排时 tighten_ 拿这个错的位置去算「该挪多少」，
     * 就把绝对坐标写进了子积木的 transform。之后一滚回来、把摘下的还回去，参数
     * 积木和影子就飘到离父积木半个屏幕远的地方；自制积木的定义帽子底下那块
     * 原型积木也是这么飘走的，看上去就是「定义」后面空了一截。文字层按这个
     * 位置画字，字也跟着画到了视口中间，成了别的积木上的残影。
     */
    var kids = this.childBlocks_;
    for (var k = 0; k < kids.length; k++) {
      var kidRoot = kids[k] !== next ? kids[k].getSvgRoot() : null;
      if (kidRoot && !kidRoot.parentNode) {
        kidRoot.blocklyCulledParent_ = this;
      }
    }
    if (this.workspace) {
      this.workspace.blankedCount_++;
    }
  } else {
    var removed = root.blocklyBlanked_;
    for (var i = removed.length - 1; i >= 0; i--) {
      var entry = removed[i];
      /*
       * 空白期间离开了这块积木的子积木（反馈 #453）。
       *
       * 被空白化的积木看不见，可它的子积木照样会被挪走：撤销、重做、协作同步、另一页的
       * 镜像重放都会把一块参数积木或 C 口里的一串接到别处去。setParent 把它的 SVG 搬到
       * 新地方，可这份存档还记着它 —— 原先不管三七二十一插回来，那串积木在逻辑上已经是
       * 独立的一串（或者在别的积木里），图形却又挂回了这块积木底下：拖这块积木它跟着走，
       * 这块积木被剔出视口它跟着消失，删掉这块积木它的图形也被一起带走。它挪走以后要是
       * 又被剔除摘下了文档（独立的一串滚出视口），parentNode 是空的，光看 parentNode
       * 认不出来，所以按逻辑父子判断：还是这块积木的子积木、图形还是这一份，才放回来。
       */
      if (entry.block && (entry.block.getParent() !== this ||
          entry.block.getSvgRoot() !== entry.node)) {
        continue;
      }
      if (entry.next && entry.next.parentNode === root) {
        root.insertBefore(entry.node, entry.next);
      } else {
        root.appendChild(entry.node);
      }
      // 回到文档里就按父节点走，标记作废。
      entry.node.blocklyCulledParent_ = null;
    }
    root.blocklyBlanked_ = null;
    if (this.workspace) {
      this.workspace.blankedCount_--;
    }
  }
};

/**
 * Detach one block's subtree, remembering where it goes back.
 * @param {!Blockly.BlockSvg} block Block to detach.
 * @private
 */
Blockly.BlockSvg.prototype.cutAt_ = function(block) {
  var root = block.getSvgRoot();
  if (!root || !root.parentNode) {
    return;
  }
  // Walking up the DOM stops at a detached root, so remember what it hangs
  // from.  getRelativeToSurfaceXY asks that block where it is when the walk
  // ends here, which keeps every block in the detached part positioned.
  //
  // The block, not its coordinates.  Caching the position instead meant that
  // anything moving the stack above a cut left every block below it reporting
  // where it used to be -- after one drag into a 4000 block script, 3588 of
  // them answered wrongly.  Asking the parent costs a walk that only detached
  // blocks pay for, and they are off screen.
  root.blocklyCulledParent_ = block.getParent();
  if (!this.culledTails_) {
    this.culledTails_ = [];
  }
  this.culledTails_.push({
    block: block,
    parent: root.parentNode,
    next: root.nextSibling
  });
  root.parentNode.removeChild(root);
  if (this.workspace) {
    this.workspace.tailCullCount_++;
  }
};

/**
 * Hand over the cut and blanked bookkeeping for blocks that have just moved
 * from one stack to another.
 *
 * Both lists live on the stack's top block, so splitting a stack leaves the
 * old top holding records for blocks it no longer owns.  Nothing would put
 * those blocks back if the old stack were then disposed of, and they would
 * stay out of the document for good.
 *
 * @param {!Blockly.BlockSvg} oldRoot Top block the records are filed under.
 * @param {!Blockly.BlockSvg} newRoot Top block they belong to now.
 * @private
 */
Blockly.BlockSvg.moveCullRecords_ = function(oldRoot, newRoot) {
  var cuts = oldRoot.culledTails_;
  if (cuts && cuts.length) {
    var keep = [];
    for (var i = 0; i < cuts.length; i++) {
      if (cuts[i].block.getRootBlock() === newRoot) {
        if (!newRoot.culledTails_) {
          newRoot.culledTails_ = [];
        }
        newRoot.culledTails_.push(cuts[i]);
      } else {
        keep.push(cuts[i]);
      }
    }
    oldRoot.culledTails_ = keep;
  }
  var blanks = oldRoot.blankedBlocks_;
  if (blanks && blanks.length) {
    var keptBlanks = [];
    for (var j = 0; j < blanks.length; j++) {
      if (blanks[j].getRootBlock() === newRoot) {
        if (!newRoot.blankedBlocks_) {
          newRoot.blankedBlocks_ = [];
        }
        newRoot.blankedBlocks_.push(blanks[j]);
      } else {
        keptBlanks.push(blanks[j]);
      }
    }
    oldRoot.blankedBlocks_ = keptBlanks;
  }
};

/**
 * Put every detached part of this stack back where it came from.
 * @private
 */
Blockly.BlockSvg.prototype.restoreTailCuts_ = function() {
  var cuts = this.culledTails_;
  if (!cuts || !cuts.length) {
    return;
  }
  // Innermost cuts were made last, so undo them first: a cut inside a subtree
  // that is itself detached has to go back before its container does.
  for (var i = cuts.length - 1; i >= 0; i--) {
    var entry = cuts[i];
    var root = entry.block.getSvgRoot();
    // 和 setBlanked 还原时同一条规矩：摘下来以后接到别处去了的（又被别的剔除摘下了文档，
    // parentNode 一样是空的），归它现在的父积木 / 画布管，不往原处放。
    var owner = entry.block.getParent();
    if (root && !root.parentNode && owner && owner.getSvgRoot() === entry.parent) {
      if (entry.next && entry.next.parentNode === entry.parent) {
        entry.parent.insertBefore(root, entry.next);
      } else {
        entry.parent.appendChild(root);
      }
    }
    if (root) {
      root.blocklyCulledParent_ = null;
    }
    if (this.workspace) {
      this.workspace.tailCullCount_--;
    }
  }
  this.culledTails_ = [];
};

/**
 * Restore the drawing of every block this stack blanked.
 * @private
 */
Blockly.BlockSvg.prototype.restoreBlanks_ = function() {
  var blanks = this.blankedBlocks_;
  if (!blanks || !blanks.length) {
    return;
  }
  for (var i = 0; i < blanks.length; i++) {
    blanks[i].setBlanked(false);
  }
  this.blankedBlocks_ = [];
};

/**
 * Detach or restore every label in this stack.
 *
 * Below TEXT_MIN_SCALE a 12pt label renders at a few points and is unreadable,
 * but Blink still pays full SVG text layout for it -- and zooming out is
 * exactly when the most blocks are on screen.  Field widths come from canvas
 * metrics, so the layout stays correct while the labels are gone.
 * @param {boolean} hidden True to detach this stack's <text> elements.
 * @package
 */
Blockly.BlockSvg.prototype.setLabelsHidden = function(hidden) {
  var root = this.getSvgRoot();
  if (!root || !!root.blocklyHiddenText_ == hidden) {
    return;
  }
  if (hidden) {
    var texts = root.querySelectorAll('text');
    var saved = [];
    for (var i = 0; i < texts.length; i++) {
      var text = texts[i];
      saved.push({node: text, parent: text.parentNode, next: text.nextSibling});
      text.parentNode.removeChild(text);
    }
    root.blocklyHiddenText_ = saved;
  } else {
    var saved = root.blocklyHiddenText_;
    for (var i = 0; i < saved.length; i++) {
      var entry = saved[i];
      // A re-render may have moved things around since the label was pulled.
      if (entry.next && entry.next.parentNode == entry.parent) {
        entry.parent.insertBefore(entry.node, entry.next);
      } else {
        entry.parent.appendChild(entry.node);
      }
    }
    root.blocklyHiddenText_ = null;
  }
};

Blockly.BlockSvg.prototype.updateIntersectionObserver = function() {
  if (this.workspace.intersectionObserver) {
    if (this.frameHidden_) {
      this.workspace.intersectionObserver.unobserve(this);
    } else if (this.getParent()) {
      this.workspace.intersectionObserver.unobserve(this);
      if (!this.intersects_) {
        this.setIntersects(true);
      }
    } else {
      this.workspace.intersectionObserver.observe(this);
    }
  }
};

/**
 * Set parent of this block to be a new block or null.
 * @param {Blockly.BlockSvg} newParent New parent block.
 */
Blockly.BlockSvg.prototype.setParent = function(newParent) {
  var oldParent = this.parentBlock_;
  if (newParent == oldParent) {
    return;
  }
  // This used to put the whole stack back together first, because a detached
  // tail remembered its position as a number and moving the stack above it
  // left every block below reporting where it used to be.  It remembers the
  // block it hangs from now, so the tail can stay detached -- which matters:
  // dragging into a 4000 block script restored and re-trimmed the script
  // thirteen times, moving 800000 nodes around the document, and cost 30.5ms
  // a frame with a 154ms tail.  Leaving it detached is 17.8ms and 35ms, for
  // byte-identical geometry.
  //
  // What the tail cannot do is stay filed under a stack it is no longer part
  // of, so the records move with it.  Disposal unsets the workspace on its way
  // through here, so check before reaching for it.
  var oldRoot = this.workspace &&
      (this.workspace.tailCullCount_ || this.workspace.blankedCount_) ?
      this.getRootBlock() : null;
  Blockly.Field.startCache();
  Blockly.BlockSvg.superClass_.setParent.call(this, newParent);
  Blockly.Field.stopCache();
  if (oldRoot) {
    var newRoot = this.getRootBlock();
    if (newRoot !== oldRoot) {
      Blockly.BlockSvg.moveCullRecords_(oldRoot, newRoot);
    }
  }

  var svgRoot = this.getSvgRoot();

  // Bail early if workspace is clearing, or we aren't rendered.
  // We won't need to reattach ourselves anywhere.
  if (this.workspace.isClearing || !svgRoot) {
    return;
  }

  // A frame owns whole stacks, so a stack that has just become part of
  // another one is not one of its any more.  Here rather than after the
  // connection: the membership change has to reach the event queue before the
  // move that connects this block, so that undo -- which runs backwards --
  // unplugs the block first and gives it back to the frame after.
  //
  // Not for an insertion marker.  A block dragged above a stack shows where it
  // would go by hanging the stack under a marker for as long as it hovers
  // there, with events off; taking the stack out of its frame for that would
  // lose it for good, silently, the moment the drag moved on.
  if (newParent && this.frame_ && !newParent.isInsertionMarker()) {
    this.frame_.removeBlock(this);
  }

  this.updateIntersectionObserver();

  var oldXY = this.getRelativeToSurfaceXY();
  if (newParent) {
    newParent.getSvgRoot().appendChild(svgRoot);
    // 挂到新父积木底下了，之前被摘下时记的「原父积木」不再作数。
    svgRoot.blocklyCulledParent_ = null;
    var newXY = this.getRelativeToSurfaceXY();
    // Move the connections to match the child's new position.
    this.moveConnections_(newXY.x - oldXY.x, newXY.y - oldXY.y);
    // If we are a shadow block, inherit tertiary colour.
    if (this.isShadow()) {
      if (this.inheritsParentColour_) {
        this.inheritColourFromParent_(newParent);
      } else {
        this.setColour(this.getColour(), this.getColourSecondary(),
            newParent.getColourTertiary());
      }
    }
  }
  // If we are losing a parent, we want to move our DOM element to the
  // root of the workspace.
  else if (oldParent) {
    Blockly.BlockSvg.appendToGroup(this.workspace.getCanvas(), svgRoot);
    this.translate(oldXY.x, oldXY.y);
    // Cut out of a stack a locked or collapsed frame had taken out of the
    // connection database: on its own it has to be connectable again.
    var own = this.previousConnection || this.outputConnection;
    if (own && own.hidden_ && this.rendered) {
      var connections = this.getConnections_(false);
      for (var i = 0; i < connections.length; i++) {
        connections[i].unhideAll();
      }
    }
  }
};

/**
 * Return the coordinates of the top-left corner of this block relative to the
 * drawing surface's origin (0,0), in workspace units.
 * If the block is on the workspace, (0, 0) is the origin of the workspace
 * coordinate system.
 * This does not change with workspace scale.
 * @return {!goog.math.Coordinate} Object with .x and .y properties in
 *     workspace coordinates.
 */
Blockly.BlockSvg.prototype.getRelativeToSurfaceXY = function() {
  // The drawing surface is relative to either the workspace canvas
  // or to the drag surface group.
  var x = 0;
  var y = 0;

  /*
   * 已经销毁的积木身上没有工作区。
   *
   * dispose 会把 `workspace` 置空，而 `useDragSurface_` 是建的时候定下的、一直是
   * 真，于是「拿一下拖动层」在这种积木上就是读 null 的属性 —— 抛出去正好落在面板
   * 装载积木的 try 里，整页变成一句「积木加载失败」。而问的这件事本身有答案：没有
   * 工作区就没有拖动层，这块积木的位置照样能从 SVG 上一层层加出来。
   */
  var dragSurface = this.workspace && this.workspace.blockDragSurface_;
  var dragSurfaceGroup = (this.useDragSurface_ && dragSurface) ?
      dragSurface.getGroup() : null;

  var element = this.getSvgRoot();
  if (element) {
    do {
      // Loop through this block and every parent.
      var xy = Blockly.utils.getRelativeXY(element);
      x += xy.x;
      y += xy.y;
      // If this element is the current element on the drag surface, include
      // the translation of the drag surface itself.
      if (dragSurface && dragSurface.getCurrentBlock() == element) {
        var surfaceTranslation = dragSurface.getSurfaceTranslation();
        x += surfaceTranslation.x;
        y += surfaceTranslation.y;
      }
      if (element.blocklyDetachedFrom_ && !element.parentNode) {
        /*
         * 整条脚本被摘出了文档（移出视口，或者所在的代码框折叠了）：从它被摘走
         * 的那个组接着往上走。
         *
         * 那个组是工作区画布时，下面的循环条件自己会停住；是拖代码框时临时装它
         * 的那个组时，接着走就会加上拖动层的位移。
         *
         * 只在**真的还摘着**的时候认这条线：已经被放回去（或者挪到了别的父节点）
         * 的，照常走它自己的父链。
         */
        element = element.blocklyDetachedFrom_;
        continue;
      }
      if (element.blocklyCulledParent_ && !element.parentNode) {
        // This subtree is detached because it hangs outside the viewport; the
        // walk cannot go any further, so ask the block it was cut from where
        // it is now.  Asking rather than remembering is what keeps this right
        // when something moves the stack above the cut.
        //
        // Only while it really is detached: a block that has since been put
        // under another parent (a procedure re-creating its inputs, say) has
        // a parent chain to walk, and the stale marker must not override it.
        var cutFrom = element.blocklyCulledParent_.getRelativeToSurfaceXY();
        x += cutFrom.x;
        y += cutFrom.y;
        break;
      }
      element = element.parentNode;
    } while (element && element != this.workspace.getCanvas() &&
        element != dragSurfaceGroup);
  }
  return new goog.math.Coordinate(x, y);
};

/**
 * Whether this block is one a frame is allowed to take in.
 *
 * The gate is the workspace's frames option, not its categories: an editor
 * that keeps its palette in a window of its own injects the canvas with no
 * toolbox at all, and gating on the toolbox meant every block on such a
 * workspace refused to be adopted -- a frame drawn round a script collected
 * nothing, and so moved and collapsed without it.
 *
 * @param {boolean=} ignoreParentBlock Whether a block attached to another
 *     block still counts; a frame owns whole stacks, so normally it does not.
 * @return {boolean} True if a frame may take this block.
 */
Blockly.BlockSvg.prototype.getRemovableToFrame = function(ignoreParentBlock) {
  var tag = !this.isShadow_ && !this.isInsertionMarker_ && this.workspace
    && this.workspace.options.frames !== false;
  if (ignoreParentBlock) {
    return tag;
  }
  return tag && !this.parentBlock_;
};

/**
 * Move a block by a relative offset.
 * @param {number} dx Horizontal offset in workspace units.
 * @param {number} dy Vertical offset in workspace units.
 */
Blockly.BlockSvg.prototype.moveBy = function(dx, dy) {
  goog.asserts.assert(!this.parentBlock_, 'Block has parent.');
  var eventsEnabled = Blockly.Events.isEnabled();
  if (eventsEnabled) {
    var event = new Blockly.Events.BlockMove(this);
    var dragIconData = this.initIconData(this);
  }
  var xy = this.getRelativeToSurfaceXY();
  this.translate(xy.x + dx, xy.y + dy);
  this.moveConnections_(dx, dy);
  if (eventsEnabled) {
    event.recordNew();
    Blockly.Events.fire(event);
    this.fireIconsMoveEvent(dragIconData);
  }
  this.workspace.resizeContents();
  // A move that is not a drag -- an undo, a clean-up, a frame being moved --
  // neither renders nor scrolls, which are the two things that otherwise get
  // the viewport pass and the label canvas to look again: the stack could be
  // left culled where it has come into view, and its labels painted where it
  // was.  One check per task, however many stacks move.
  if (this.workspace.queueIntersectionCheck) {
    this.workspace.queueIntersectionCheck();
  }
};

/**
 * Does nothing: a block in a frame lives on the workspace canvas like any
 * other (see Blockly.Frame).  Kept for callers that still ask.
 * @param {string} _container Unused.
 */
Blockly.BlockSvg.prototype.moveBlockToContainer = function(_container) {
};

/**
 * File this stack in whichever frame it is over, as if it had just been
 * dropped there.
 * @return {boolean} True if the stack is now in a frame.
 */
Blockly.BlockSvg.prototype.requestMoveInFrame = function() {
  if (this.workspace && this.workspace.updateFrameMembership) {
    this.workspace.updateFrameMembership([this]);
  }
  return !!this.frame_;
};

/**
 * Take this stack out of its frame.
 */
Blockly.BlockSvg.prototype.requestMoveOutFrame = function() {
  if (this.frame_) {
    this.frame_.removeBlock(this);
  }
};

/**
 * Take this stack out of the document because the frame that owns it is
 * collapsed, or put it back.
 *
 * Uses the same fields as viewport culling (detachedParent_,
 * blocklyDetachedFrom_), so its position is worked out the same way while it
 * is out; but the viewport pass does not see it, and cannot put it back.
 * @param {boolean} hidden True to take it out.
 * @package
 */
Blockly.BlockSvg.prototype.setFrameHidden = function(hidden) {
  if (hidden === this.frameHidden_ || !this.workspace) {
    return;
  }
  var observer = this.workspace.intersectionObserver;
  var root = this.getSvgRoot();
  if (hidden) {
    this.frameHidden_ = true;
    if (observer) {
      observer.unobserve(this);
    }
    if (root && root.parentNode) {
      this.detachedParent_ = root.parentNode;
      root.blocklyDetachedFrom_ = root.parentNode;
      root.parentNode.removeChild(root);
    }
    this.intersects_ = false;
  } else {
    this.frameHidden_ = false;
    this.setIntersects(true);
    if (observer && !this.getParent()) {
      observer.observe(this);
      observer.queueIntersectionCheck();
    }
  }
  // The label canvas keeps what it painted until something says the blocks
  // have moved, and leaving the document moves nothing.
  if (this.workspace.bumpGeometryGeneration) {
    this.workspace.bumpGeometryGeneration();
  }
};

/**
 * Whether the frame that owns this stack has taken it out of the document.
 * @type {boolean}
 * @package
 */
Blockly.BlockSvg.prototype.frameHidden_ = false;

/**
 * Transforms a block by setting the translation on the transform attribute
 * of the block's SVG.
 * @param {number} x The x coordinate of the translation in workspace units.
 * @param {number} y The y coordinate of the translation in workspace units.
 */
Blockly.BlockSvg.prototype.translate = function(x, y) {
  this.getSvgRoot().setAttribute('transform',
      'translate(' + x + ',' + y + ')');
  if (this.workspace) {
    this.workspace.bumpGeometryGeneration();
  }
};

/**
 * Position and stack size of this block, reused until some block's geometry
 * changes.  Recomputing walks the whole stack and parses transform attributes
 * out of the DOM, which is too expensive to repeat for every top-level stack
 * on every scroll and zoom frame.
 * @return {!{x: number, y: number, width: number, height: number}} Bounds in
 *     workspace units.
 * @package
 */
Blockly.BlockSvg.prototype.getCachedStackBounds = function() {
  var generation = this.workspace ? this.workspace.geometryGeneration_ : -1;
  if (this.stackBoundsGeneration_ !== generation) {
    var xy = this.getRelativeToSurfaceXY();
    var size = this.getHeightWidth();
    this.stackBounds_ = {x: xy.x, y: xy.y,
                         width: size.width, height: size.height};
    this.stackBoundsGeneration_ = generation;
  }
  return this.stackBounds_;
};

/**
 * Every static label in this stack, positioned relative to the top block.
 *
 * Blockly.TextLayer paints these once a frame, so this walk -- which descends
 * the whole stack and parses a transform out of the DOM per block -- is done
 * once per geometry generation and reused until something moves.
 *
 * Culled tails are included.  The walk cannot see which blocks the tail cull
 * has detached, but everything it detaches is outside the viewport, and the
 * layer skips items outside the viewport before drawing them.
 *
 * @return {!Array.<!{x: number, y: number, text: string, el: !Element}>} Label
 *     positions in workspace units, relative to this block's origin.
 * @package
 */
Blockly.BlockSvg.prototype.getCachedLabelItems = function() {
  var generation = this.workspace ? this.workspace.geometryGeneration_ : -1;
  if (this.labelItemsGeneration_ !== generation) {
    this.labelItems_ = [];
    Blockly.BlockSvg.collectLabelItems_(this, 0, 0, this.labelItems_);
    // Grouped by look, so painting a stack sets the canvas fill and font once
    // per group instead of once per label.  Labels never overlap each other,
    // so the order they are painted in does not matter.
    this.labelItems_.sort(function(a, b) {
      return a.style < b.style ? -1 : a.style > b.style ? 1 : 0;
    });
    this.labelItemsGeneration_ = generation;
  }
  return this.labelItems_;
};

/**
 * @type {number}
 * @private
 */
Blockly.BlockSvg.prototype.labelItemsGeneration_ = -1;

/**
 * Collect one block's labels and recurse into everything attached to it.
 * @param {!Blockly.BlockSvg} block The block to collect from.
 * @param {number} offsetX This block's x, relative to the top of the stack.
 * @param {number} offsetY This block's y, relative to the top of the stack.
 * @param {!Array} out Collected items.
 * @private
 */
/**
 * Which of the handful of looks a field's text can have, read off its classes
 * rather than out of the style engine.  getComputedStyle on every field would
 * cost more than it saves; these are the only rules in css.js that touch the
 * fill or the size of block text.
 * @param {!Blockly.Field} field The field.
 * @return {string} A key Blockly.TextLayer maps to a fill and a font.
 * @package
 */
Blockly.BlockSvg.labelStyle_ = function(field) {
  var cls = field.textElement_.getAttribute('class') || '';
  var small = cls.indexOf('blocklyTextTruncated') !== -1;
  // .blocklyDropdownText and .blocklyEditableLabel are white on the block's
  // own colour; text sitting directly in an editable or non-editable field
  // group is the theme's text colour on the field's pale background.
  var dark = cls.indexOf('blocklyDropdownText') === -1 &&
      cls.indexOf('blocklyEditableLabel') === -1;
  if (dark) {
    var groupCls = field.fieldGroup_ ?
        (field.fieldGroup_.getAttribute('class') || '') : '';
    dark = groupCls.indexOf('blocklyEditableText') !== -1 ||
        groupCls.indexOf('blocklyNonEditableText') !== -1;
  }
  return (dark ? 'dark' : 'light') + (small ? '-small' : '');
};

Blockly.BlockSvg.collectLabelItems_ = function(block, offsetX, offsetY, out) {
  // 沿 next 走的那一段是循环，不是递归：一条几千块的积木链递归到几千层就
  // "Maximum call stack size exceeded"，整串脚本装不出来。嵌在输入里的
  // （C 形积木的内层、参数里的积木）仍然递归，那个深度是几十层的量级。
  while (block) {
    Blockly.BlockSvg.collectLabelItemsOwn_(block, offsetX, offsetY, out);
    var next = block.rendered ? block.getNextBlock() : null;
    if (!next) {
      return;
    }
    var nextRel = Blockly.utils.getRelativeXY(next.getSvgRoot());
    offsetX += nextRel.x;
    offsetY += nextRel.y;
    block = next;
  }
};

/**
 * One block's own labels and those of the blocks in its inputs -- not the
 * blocks below it; see collectLabelItems_.
 * @param {!Blockly.BlockSvg} block The block.
 * @param {number} offsetX X of the block in canvas coordinates.
 * @param {number} offsetY Y of the block in canvas coordinates.
 * @param {!Array} out Where the items go.
 * @private
 */
Blockly.BlockSvg.collectLabelItemsOwn_ = function(block, offsetX, offsetY, out) {
  if (!block.rendered) {
    return;
  }
  /*
   * An insertion marker has no words of its own, but it is not the end of the
   * walk.
   *
   * While a drag is held over a script the marker takes that script: a hat
   * held above a stack connects the stack to the marker's next connection, and
   * a C block held around one puts it in the marker's input.  The script is
   * then part of the marker's stack, and stopping here stopped painting it --
   * so its labels, which stay hidden for as long as the canvas is painting
   * them, were hidden and painted by nobody.  The block the user was aiming at
   * lost its words until the drag moved off it.
   */
  var marker = block.isInsertionMarker();
  /*
   * 戴着猫头的积木，标签留在 SVG 里，不收进画布。
   *
   * 画布盖在整个工作区上面，所以积木 SVG 里的任何东西都在文字下面 —— 猫头上的
   * 配饰（垂下来的玉簪、帽檐）本该压住「当」这几个字，收进画布之后反被字穿了过去。
   * 帽子积木一屏也就几块，把它们退回 SVG 文字对帧时间没有可测的影响；那一轮优化
   * 针对的是一屏近两千条标签。
   */
  var raised = !!(Blockly.CatBlocks && Blockly.CatBlocks.isOn() &&
      block[Blockly.CatBlocks.FACE_KEY]);
  for (var i = 0, input; input = block.inputList[i]; i++) {
    for (var j = 0, field; !marker && (field = input.fieldRow[j]); j++) {
      if (!field.visible_ || !field.textElement_ ||
          field.layerX_ === undefined) {
        continue;
      }
      var text = field.textElement_.textContent;
      if (!text) {
        continue;
      }
      // Take the anchor off the element rather than recomputing it.  The x is
      // not simply half the field: Blockly.Field.render_ backs it off by the
      // width of a dropdown arrow and floors it at half FIELD_WIDTH inside a
      // shadow block.  Recomputing put dropdown labels 3px out.  Reading an
      // attribute costs nothing -- it is not a layout query -- and this runs
      // once per geometry generation, not once per frame.
      var anchorX = parseFloat(field.textElement_.getAttribute('x')) || 0;
      var anchorY = parseFloat(field.textElement_.getAttribute('y')) || 0;
      out.push({
        x: offsetX + field.layerX_ + anchorX,
        y: offsetY + field.layerY_ + anchorY,
        text: text,
        el: field.textElement_,
        field: field,
        // 分成几段画的字（变量名后面的小号分类）留给 SVG：画布一个字段只画一种字号
        raised: raised || field.textElement_.childElementCount > 0,
        style: Blockly.BlockSvg.labelStyle_(field)
      });
    }
    var child = input.connection && input.connection.targetBlock();
    if (child) {
      var rel = Blockly.utils.getRelativeXY(child.getSvgRoot());
      Blockly.BlockSvg.collectLabelItems_(child, offsetX + rel.x,
          offsetY + rel.y, out);
    }
  }
};

/**
 * Move this block to its workspace's drag surface, accounting for positioning.
 * Generally should be called at the same time as setDragging_(true).
 * Does nothing if useDragSurface_ is false.
 * @param {!Event} e The most recent move event.
 * @private
 */
Blockly.BlockSvg.prototype.moveToDragSurface_ = function(e) {
  // Whatever the user is holding has to be whole, whether or not a drag
  // surface is in use.  A block dragged out of the flyout is created at the
  // workspace origin and only then moved under the cursor, so while a long
  // script is scrolled far down the new block is briefly thousands of pixels
  // above the viewport and gets its drawing stripped; nothing walks it again
  // once the drag has started, so it stayed invisible until it was dropped.
  this.reattachIfDetached();
  if (!this.useDragSurface_) {
    return;
  }
  // The translation for drag surface blocks,
  // is equal to the current relative-to-surface position,
  // to keep the position in sync as it move on/off the surface.
  // This is in workspace coordinates.
  var xy = this.getRelativeToSurfaceXY();
  this.clearTransformAttributes_();
  this.workspace.blockDragSurface_.translateSurface(xy.x, xy.y);
  // Execute the move on the top-level SVG component
  this.workspace.blockDragSurface_.setBlocksAndShow(this.getSvgRoot(), this.isBatchElement, e);
};

/**
 * Move this block back to the workspace block canvas.
 * Generally should be called at the same time as setDragging_(false).
 * Does nothing if useDragSurface_ is false.
 * @param {!goog.math.Coordinate} newXY The position the block should take on
 *     on the workspace canvas, in workspace coordinates.
 * @private
 */
Blockly.BlockSvg.prototype.moveOffDragSurface_ = function(newXY) {
  if (!this.useDragSurface_) {
    return;
  }
  // Translate to current position, turning off 3d.
  this.translate(newXY.x, newXY.y);
  this.workspace.blockDragSurface_.clearAndHide(this.workspace.getCanvas());
};

/**
 * Move this block during a drag, taking into account whether we are using a
 * drag surface to translate blocks.
 * This block must be a top-level block.
 * @param {!goog.math.Coordinate} newLoc The location to translate to, in
 *     workspace coordinates.
 * @param {boolean} selfDrag Whether}
 * @package
 */
Blockly.BlockSvg.prototype.moveDuringDrag = function(newLoc, selfDrag) {
  if (this.useDragSurface_ && !selfDrag && this.workspace) {
    this.workspace.blockDragSurface_.translateSurface(newLoc.x, newLoc.y);
  } else {
    this.svgGroup_.translate_ = 'translate(' + newLoc.x + ',' + newLoc.y + ')';
    this.svgGroup_.setAttribute('transform',
        this.svgGroup_.translate_);
  }
  // A drag moves the block by translating the drag surface, not the block, so
  // none of the usual invalidation runs.  Blockly.TextLayer would take the
  // frame's fast path -- nothing has moved, shift the canvas -- and the
  // stack's labels would sit where the drag began while the block itself is
  // somewhere else.
  if (this.workspace && this.workspace.bumpGeometryGeneration) {
    this.workspace.bumpGeometryGeneration();
    if (this.workspace.textLayer) {
      this.workspace.textLayer.scheduleDraw();
    }
  }
};

/**
 * Clear the block of transform="..." attributes.
 * Used when the block is switching from 3d to 2d transform or vice versa.
 * @private
 */
Blockly.BlockSvg.prototype.clearTransformAttributes_ = function() {
  Blockly.utils.removeAttribute(this.getSvgRoot(), 'transform');
};

/**
 * Snap this block to the nearest grid point.
 */
Blockly.BlockSvg.prototype.snapToGrid = function() {
  if (!this.workspace) {
    return;  // Deleted block.
  }
  if (this.workspace.isDragging()) {
    return;  // Don't bump blocks during a drag.
  }
  if (this.getParent()) {
    return;  // Only snap top-level blocks.
  }
  if (this.isInFlyout) {
    return;  // Don't move blocks around in a flyout.
  }
  var grid = this.workspace.getGrid();
  if (!grid || !grid.shouldSnap()) {
    return;  // Config says no snapping.
  }
  var spacing = grid.getSpacing();
  var half = spacing / 2;
  var xy = this.getRelativeToSurfaceXY();
  var dx = Math.round((xy.x - half) / spacing) * spacing + half - xy.x;
  var dy = Math.round((xy.y - half) / spacing) * spacing + half - xy.y;
  dx = Math.round(dx);
  dy = Math.round(dy);
  if (dx != 0 || dy != 0) {
    this.moveBy(dx, dy);
  }
};

/**
 * Returns the coordinates of a bounding box describing the dimensions of this
 * block and any blocks stacked below it.
 * Coordinate system: workspace coordinates.
 * @return {!{topLeft: goog.math.Coordinate, bottomRight: goog.math.Coordinate}}
 *    Object with top left and bottom right coordinates of the bounding box.
 */
Blockly.BlockSvg.prototype.getBoundingRectangle = function() {
  var blockXY = this.getRelativeToSurfaceXY();
  var blockBounds = this.getHeightWidth();
  var topLeft;
  var bottomRight;
  if (this.RTL) {
    topLeft = new goog.math.Coordinate(blockXY.x - blockBounds.width,
        blockXY.y);
    bottomRight = new goog.math.Coordinate(blockXY.x,
        blockXY.y + blockBounds.height);
  } else {
    topLeft = new goog.math.Coordinate(blockXY.x, blockXY.y);
    bottomRight = new goog.math.Coordinate(blockXY.x + blockBounds.width,
        blockXY.y + blockBounds.height);
  }

  return {topLeft: topLeft, bottomRight: bottomRight};
};

/**
 * Set block opacity for SVG rendering.
 * @param {number} opacity Intended opacity, betweeen 0 and 1
 */
Blockly.BlockSvg.prototype.setOpacity = function(opacity) {
  this.opacity_ = opacity;
  if (this.rendered) {
    this.updateColour();
  }
};

/**
 * Get block opacity for SVG rendering.
 * @return {number} Intended opacity, betweeen 0 and 1
 */
Blockly.BlockSvg.prototype.getOpacity = function() {
  return this.opacity_;
};

/**
 * Set whether the block is collapsed or not.
 * @param {boolean} collapsed True if collapsed.
 */
Blockly.BlockSvg.prototype.setCollapsed = function(collapsed) {
  if (this.collapsed_ == collapsed) {
    return;
  }
  var renderList = [];
  // Show/hide the inputs.
  for (var i = 0, input; input = this.inputList[i]; i++) {
    renderList.push.apply(renderList, input.setVisible(!collapsed));
  }

  var COLLAPSED_INPUT_NAME = '_TEMP_COLLAPSED_INPUT';
  if (collapsed) {
    var icons = this.getIcons();
    for (var i = 0; i < icons.length; i++) {
      icons[i].setVisible(false);
    }
    var text = this.toString(Blockly.COLLAPSE_CHARS);
    this.appendDummyInput(COLLAPSED_INPUT_NAME).appendField(text).init();
  } else {
    this.removeInput(COLLAPSED_INPUT_NAME);
    // Clear any warnings inherited from enclosed blocks.
    this.setWarningText(null);
  }
  Blockly.BlockSvg.superClass_.setCollapsed.call(this, collapsed);

  if (!renderList.length) {
    // No child blocks, just render this block.
    renderList[0] = this;
  }
  if (this.rendered) {
    for (var i = 0, block; block = renderList[i]; i++) {
      block.render();
    }
    // Don't bump neighbours.
    // Although bumping neighbours would make sense, users often collapse
    // all their functions and store them next to each other.  Expanding and
    // bumping causes all their definitions to go out of alignment.
  }
};

/**
 * Open the next (or previous) FieldTextInput.
 * @param {Blockly.Field|Blockly.Block} start Current location.
 * @param {boolean} forward If true go forward, otherwise backward.
 */
Blockly.BlockSvg.prototype.tab = function(start, forward) {
  var list = this.createTabList_();
  var i = list.indexOf(start);
  if (i == -1) {
    // No start location, start at the beginning or end.
    i = forward ? -1 : list.length;
  }
  var target = list[forward ? i + 1 : i - 1];
  if (!target) {
    // Ran off of list.
    // If there is an output, tab up to that block.
    var outputBlock = this.outputConnection && this.outputConnection.targetBlock();
    if (outputBlock) {
      outputBlock.tab(this, forward);
    } else { // Otherwise, go to next / previous block, depending on value of `forward`
      var block = forward ? this.getNextBlock() : this.getPreviousBlock();
      if (block) {
        block.tab(this, forward);
      }
    }
  } else if (target instanceof Blockly.Field) {
    target.showEditor_();
  } else {
    target.tab(null, forward);
  }
};

/**
 * Create an ordered list of all text fields and connected inputs.
 * @return {!Array.<!Blockly.FieldTextInput|!Blockly.Input>} The ordered list.
 * @private
 */
Blockly.BlockSvg.prototype.createTabList_ = function() {
  // This function need not be efficient since it runs once on a keypress.
  var list = [];
  for (var i = 0, input; input = this.inputList[i]; i++) {
    for (var j = 0, field; field = input.fieldRow[j]; j++) {
      if (field instanceof Blockly.FieldTextInput) {
        // TODO(# 1276): Also support dropdown fields.
        list.push(field);
      }
    }
    if (input.connection) {
      var block = input.connection.targetBlock();
      if (block) {
        list.push(block);
      }
    }
  }
  return list;
};

/**
 * Handle a mouse-down on an SVG block.
 * @param {!Event} e Mouse down event or touch start event.
 * @private
 */
Blockly.BlockSvg.prototype.onMouseDown_ = function(e) {
  var frame = this.isInFrame();
  // When a block belongs to a frame and the frame is selected,
  // attempting to click and drag the block should move the entire frame.
  if (!frame || !frame.boxed) {
    var gesture = this.workspace && this.workspace.getGesture(e);
    if (gesture) {
      gesture.handleBlockStart(e, this);
    }
  }
};

/**
 * Load the block's help page in a new window.
 * @private
 */
Blockly.BlockSvg.prototype.showHelp_ = function() {
  var url = (typeof this.helpUrl == 'function') ? this.helpUrl() : this.helpUrl;
  if (url) {
    // @todo rewrite
    alert(url);
  }
};


/**
 * Show the context menu for this block.
 * @param {!Event} e Mouse event.
 * @private
 */
Blockly.BlockSvg.prototype.showContextMenu_ = function(e) {
  if (this.workspace.options.readOnly || !this.contextMenu) {
    return;
  }
  // Save the current block in a variable for use in closures.
  var block = this;
  var menuOptions = window.__XIGUA_SHORTCUT ? [Blockly.ContextMenu.hideBlocks(block)] : [];
  if (this.isDeletable() && this.isMovable() && !block.isInFlyout) {
    menuOptions.push(
        Blockly.ContextMenu.blockDuplicateOption(block, e));
    if (this.isEditable() && this.workspace.options.comments) {
      menuOptions.push(Blockly.ContextMenu.blockCommentOption(block));
    }
    menuOptions.push(Blockly.ContextMenu.blockDeleteOption(block));
  } else if (this.parentBlock_ && this.isShadow_) {
    this.parentBlock_.showContextMenu_(e);
    return;
  }

  // Allow the block to add or modify menuOptions.
  if (this.customContextMenu) {
    this.customContextMenu(menuOptions);
  }
  Blockly.ContextMenu.show(e, menuOptions, this.RTL);
  Blockly.ContextMenu.currentBlock = this;
};

/**
 * Move the connections for this block and all blocks attached under it.
 * Also update any attached bubbles.
 * @param {number} dx Horizontal offset from current location, in workspace
 *     units.
 * @param {number} dy Vertical offset from current location, in workspace
 *     units.
 * @private
 */
Blockly.BlockSvg.prototype.moveConnections_ = function(dx, dy) {
  if (!this.rendered) {
    // Rendering is required to lay out the blocks.
    // This is probably an invisible block attached to a collapsed block.
    return;
  }
  if (this.childBlocks_.length &&
      this.moveConnectionsInBulk_(dx, dy)) {
    return;
  }
  var myConnections = this.getConnections_(false);
  for (var i = 0; i < myConnections.length; i++) {
    myConnections[i].moveBy(dx, dy);
  }
  var icons = this.getIcons();
  for (i = 0; i < icons.length; i++) {
    icons[i].computeIconLocation();
  }

  // Recurse through all blocks attached under this one.
  for (i = 0; i < this.childBlocks_.length; i++) {
    this.childBlocks_[i].moveConnections_(dx, dy);
  }
};

/**
 * Number of connections below which the per-connection path is cheaper.
 * Bulk shifting walks every connection on the workspace once; moving them one
 * at a time is a memmove per connection, which wins for small subtrees.
 * @const
 */
Blockly.BlockSvg.BULK_MOVE_THRESHOLD = 64;

/**
 * Counter handing out a fresh mark for each bulk move.
 * @type {number}
 * @private
 */
Blockly.BlockSvg.bulkMoveToken_ = 0;

/**
 * Move every connection under this block by re-sorting each database once,
 * instead of splicing each connection out and back in individually.
 *
 * Dragging a block over a long script moves the whole script's connections on
 * every frame; doing that one at a time is O(blocks x connections).
 *
 * @param {number} dx Horizontal offset, in workspace units.
 * @param {number} dy Vertical offset, in workspace units.
 * @return {boolean} True if the move was handled here, false if the caller
 *     should fall back to moving connections one at a time.
 * @private
 */
Blockly.BlockSvg.prototype.moveConnectionsInBulk_ = function(dx, dy) {
  // Stamping each connection with a token makes the database scan below a
  // plain integer compare per entry, where a hash lookup would not be.
  var token = ++Blockly.BlockSvg.bulkMoveToken_;
  // Walk the subtree once, noting which databases are involved.  Connections
  // outside any database (flyout blocks, hidden connections) just get their
  // coordinates updated, which is what moveTo would have done.
  var dbs = [];
  var loose = [];
  var icons = [];
  var total = 0;
  var stack = [this];
  while (stack.length) {
    var block = stack.pop();
    if (!block.rendered) {
      // Matches the early return in moveConnections_: skip it and its subtree.
      continue;
    }
    var connections = block.getConnections_(false);
    for (var i = 0; i < connections.length; i++) {
      var connection = connections[i];
      total++;
      if (connection.inDB_ && connection.db_) {
        connection.bulkMoveMark_ = token;
        if (dbs.indexOf(connection.db_) == -1) {
          dbs.push(connection.db_);
        }
      } else {
        loose.push(connection);
      }
    }
    var blockIcons = block.getIcons();
    for (i = 0; i < blockIcons.length; i++) {
      icons.push(blockIcons[i]);
    }
    for (i = 0; i < block.childBlocks_.length; i++) {
      stack.push(block.childBlocks_[i]);
    }
  }
  if (total < Blockly.BlockSvg.BULK_MOVE_THRESHOLD) {
    return false;
  }
  for (i = 0; i < dbs.length; i++) {
    dbs[i].shiftConnections(token, dx, dy);
  }
  for (i = 0; i < loose.length; i++) {
    loose[i].x_ += dx;
    loose[i].y_ += dy;
  }
  for (i = 0; i < icons.length; i++) {
    icons[i].computeIconLocation();
  }
  return true;
};

/**
 * Recursively adds or removes the dragging class to this node and its children.
 * @param {boolean} adding True if adding, false if removing.
 * @package
 */
Blockly.BlockSvg.prototype.setDragging = function(adding) {
  // Culling must leave the stack the user is holding alone.  Its drawing lives
  // on the drag surface while its workspace coordinates stay where the drag
  // began, so the viewport test answers for a position the block is no longer
  // at, and a block dragged out of the flyout -- created at the origin -- gets
  // stripped on the first frame and never put back.
  this.beingDragged_ = adding;
  if (adding) {
    this.reattachIfDetached();
    var group = this.getSvgRoot();
    group.translate_ = '';
    Blockly.draggingConnections_ =
        Blockly.draggingConnections_.concat(this.getConnections_(true));
    Blockly.utils.addClass(
        /** @type {!Element} */ (this.svgGroup_), 'blocklyDragging');
  } else {
    Blockly.draggingConnections_ = [];
    Blockly.utils.removeClass(
        /** @type {!Element} */ (this.svgGroup_), 'blocklyDragging');
  }
  // Recurse through all blocks attached under this one.
  for (var i = 0; i < this.childBlocks_.length; i++) {
    this.childBlocks_[i].setDragging(adding);
  }
};

/**
 * Add or remove the UI indicating if this block is movable or not.
 */
Blockly.BlockSvg.prototype.updateMovable = function() {
  if (this.isMovable()) {
    Blockly.utils.addClass(
        /** @type {!Element} */ (this.svgGroup_), 'blocklyDraggable');
  } else {
    Blockly.utils.removeClass(
        /** @type {!Element} */ (this.svgGroup_), 'blocklyDraggable');
  }
};

/**
 * Set whether this block is movable or not.
 * @param {boolean} movable True if movable.
 */
Blockly.BlockSvg.prototype.setMovable = function(movable) {
  Blockly.BlockSvg.superClass_.setMovable.call(this, movable);
  this.updateMovable();
};

/**
 * Set whether this block is editable or not.
 * @param {boolean} editable True if editable.
 */
Blockly.BlockSvg.prototype.setEditable = function(editable) {
  Blockly.BlockSvg.superClass_.setEditable.call(this, editable);
  var icons = this.getIcons();
  for (var i = 0; i < icons.length; i++) {
    icons[i].updateEditable();
  }
};

/**
 * Set whether this block is a shadow block or not.
 * @param {boolean} shadow True if a shadow.
 */
Blockly.BlockSvg.prototype.setShadow = function(shadow) {
  var wasShadow = this.isShadow();
  Blockly.BlockSvg.superClass_.setShadow.call(this, shadow);
  this.updateColour();
  if (this.rendered && wasShadow !== this.isShadow()) {
    this.render();
  }
};

/**
 * Set whether this block is an insertion marker block or not.
 * @param {boolean} insertionMarker True if an insertion marker.
 * @param {Number=} opt_minWidth Optional minimum width of the marker.
 */
Blockly.BlockSvg.prototype.setInsertionMarker = function(insertionMarker, opt_minWidth) {
  Blockly.BlockSvg.superClass_.setInsertionMarker.call(this, insertionMarker);
  this.insertionMarkerMinWidth_ = opt_minWidth;
  this.updateColour();
};

/**
 * Return the root node of the SVG or null if none exists.
 * @return {Element} The root SVG node (probably a group).
 */
Blockly.BlockSvg.prototype.getSvgRoot = function() {
  return this.svgGroup_;
};

/**
 * Dispose of this block.
 * @param {boolean} healStack If true, then try to heal any gap by connecting
 *     the next statement with the previous statement.  Otherwise, dispose of
 *     all children of this block.
 * @param {boolean} animate If true, show a disposal animation and sound.
 */
Blockly.BlockSvg.prototype.dispose = function(healStack, animate) {
  if (!this.workspace) {
    // The block has already been deleted.
    return;
  }
  /*
   * 走之前先把自己从「空白化」里摘出来。
   *
   * setBlanked(true) 把这块积木的绘制子节点摘下来存进 blocklyBlanked_，同时
   * workspace.blankedCount_++；只有还原时才 --。可 dispose 是直接把 svgGroup_
   * 整个拿掉走人 —— 既不还原，也不减那个计数。于是每销毁一块正处于空白状态的
   * 积木，blankedCount_ 就永久多 1。
   *
   * 那个计数是渲染那边判断「还要不要重算剔除窗口」的依据（见
   * block_render_svg_vertical.js 里的 tailCullCount_ || blankedCount_）。它一旦
   * 虚高，就一直以为还有积木等着还原，剔除窗口跟着算歪，被剥掉绘制的积木没人还
   * 回来 —— 屏幕上就是只剩文字、没有积木背景。文字画在工作区共享的文字层上，不
   * 随积木的子节点一起被摘走，所以它还留着。
   *
   * 拖动删积木最容易撞上：拖出视口的积木先被空白化，松手一删，计数就漏一个。删
   * 得越多漏得越多 —— 这也是为什么它偶发，而且要「犯过好些次」之后才显形。
   */
  var svgRoot = this.getSvgRoot();
  if (svgRoot && svgRoot.blocklyBlanked_) {
    // 只有 setBlanked(false) 才是它的逆操作。reattachIfDetached 看的是栈根上的
    // blankedBlocks_ 清单，跟节点自己身上的这份存档不是一回事，指望不上。
    this.setBlanked(false);
  }
  if (this.culledTails_ && this.culledTails_.length) {
    // culledTails_ 是一样的账：setTailCull 摘走时 tailCullCount_++，只有还原时
    // 才 --。一并还清。
    this.setTailCull(-Infinity, Infinity);
  }
  if (this.frame_) {
    // Before the delete event: undo runs the group backwards, so the block is
    // made again first and then given back to its frame.
    if (this.workspace.isClearing) {
      this.frame_.detachBlock_(this);
    } else {
      this.frame_.removeBlock(this);
    }
  }
  Blockly.Tooltip.hide();
  Blockly.Field.startCache();
  // Save the block's workspace temporarily so we can resize the
  // contents once the block is disposed.
  var blockWorkspace = this.workspace;
  // If this block is being dragged, unlink the mouse events.
  if (Blockly.selected == this) {
    this.unselect();
    this.workspace.cancelCurrentGesture();
  }
  // If this block has a context menu open, close it.
  if (Blockly.ContextMenu.currentBlock == this) {
    Blockly.ContextMenu.hide();
  }

  if (animate && this.rendered) {
    this.unplug(healStack);
    Blockly.BlockAnimations.disposeUiEffect(this);
  }
  // Stop rerendering.
  this.rendered = false;

  Blockly.Events.disable();
  try {
    var icons = this.getIcons();
    for (var i = 0; i < icons.length; i++) {
      icons[i].dispose();
    }
  } finally {
    Blockly.Events.enable();
  }
  Blockly.BlockSvg.superClass_.dispose.call(this, healStack);

  if (blockWorkspace.intersectionObserver) {
    blockWorkspace.intersectionObserver.unobserve(this);
  }
  goog.dom.removeNode(this.svgGroup_);
  /*
   * 少了一块积木，也是几何变了。
   *
   * `geometryGeneration_` 本来只由 render 和 translate 推动 —— 那两件事都是「积木动
   * 了」。删掉一块积木一件都不占：SVG 没了，可 TextLayer.draw 的快速路径看的是代数
   * （scale、generation、原点都没变），于是它只把画布平移一下就返回，上一帧的字原样
   * 留在那儿。表现就是工作区上飘着一行「当　　被点击」——只有字，没有积木形状，因为
   * 绿旗是 SVG <image> 而标签画在 canvas 上。
   *
   * 放在这里而不是各条删除路径上：删积木最终都要过 dispose，这是唯一的收口。重画本
   * 身会合并到一帧上，所以删一千块也只重画一次。
   */
  if (blockWorkspace.bumpGeometryGeneration) {
    blockWorkspace.bumpGeometryGeneration();
    if (blockWorkspace.textLayer) {
      blockWorkspace.textLayer.scheduleDraw();
    }
  }
  blockWorkspace.resizeContents();
  // Sever JavaScript to DOM connections.
  this.svgGroup_ = null;
  this.svgPath_ = null;
  Blockly.Field.stopCache();
};

/**
 * Enable or disable a block.
 */
Blockly.BlockSvg.prototype.updateDisabled = function() {
  // not supported
};

/**
 * Returns the comment on this block (or '' if none).
 * @return {string} Block's comment.
 */
Blockly.BlockSvg.prototype.getCommentText = function() {
  if (this.comment) {
    var comment = this.comment.getText();
    // Trim off trailing whitespace.
    return comment.replace(/\s+$/, '').replace(/ +\n/g, '\n');
  }
  return '';
};

/**
 * Set this block's comment text.
 * @param {?string} text The text, or null to delete.
 * @param {string=} commentId Id of the comment, or a new one will be generated if not provided.
 * @param {number=} commentX Optional x position for scratch comment in workspace coordinates
 * @param {number=} commentY Optional y position for scratch comment in workspace coordinates
 * @param {boolean=} minimized Optional minimized state for scratch comment, defaults to false
 */
Blockly.BlockSvg.prototype.setCommentText = function(text, commentId,
    commentX, commentY, minimized) {
  var changedState = false;
  if ((typeof text == 'string')) {
    if (!this.comment) {
      this.comment = new Blockly.ScratchBlockComment(this, text, commentId,
          commentX, commentY, minimized);
      changedState = true;
    } else {
      this.comment.setText(/** @type {string} */ (text));
    }
  } else {
    if (this.comment) {
      this.comment.dispose();
      changedState = true;
    }
  }
  if (changedState && this.rendered) {
    this.render();
    if ((typeof text == 'string')) {
      this.comment.setVisible(true);
    }
    // Adding or removing a comment icon will cause the block to change shape.
    this.bumpNeighbours_();
  }
};

/**
 * Set this block's warning text.
 * @param {?string} text The text, or null to delete.
 * @param {string=} opt_id An optional ID for the warning text to be able to
 *     maintain multiple warnings.
 */
Blockly.BlockSvg.prototype.setWarningText = function(text, opt_id) {
  if (!this.setWarningText.pid_) {
    // Create a database of warning PIDs.
    // Only runs once per block (and only those with warnings).
    this.setWarningText.pid_ = Object.create(null);
  }
  var id = opt_id || '';
  if (!id) {
    // Kill all previous pending processes, this edit supersedes them all.
    for (var n in this.setWarningText.pid_) {
      clearTimeout(this.setWarningText.pid_[n]);
      delete this.setWarningText.pid_[n];
    }
  } else if (this.setWarningText.pid_[id]) {
    // Only queue up the latest change.  Kill any earlier pending process.
    clearTimeout(this.setWarningText.pid_[id]);
    delete this.setWarningText.pid_[id];
  }
  if (this.workspace.isDragging()) {
    // Don't change the warning text during a drag.
    // Wait until the drag finishes.
    var thisBlock = this;
    this.setWarningText.pid_[id] = setTimeout(function() {
      if (thisBlock.workspace) {  // Check block wasn't deleted.
        delete thisBlock.setWarningText.pid_[id];
        thisBlock.setWarningText(text, id);
      }
    }, 100);
    return;
  }
  if (this.isInFlyout) {
    text = null;
  }

  var changedState = false;
  if ((typeof text == 'string')) {
    if (!this.warning) {
      this.warning = new Blockly.Warning(this);
      changedState = true;
    }
    this.warning.setText(/** @type {string} */ (text), id);
  } else {
    // Dispose all warnings if no ID is given.
    if (this.warning && !id) {
      this.warning.dispose();
      changedState = true;
    } else if (this.warning) {
      var oldText = this.warning.getText();
      this.warning.setText('', id);
      var newText = this.warning.getText();
      if (!newText) {
        this.warning.dispose();
      }
      changedState = oldText != newText;
    }
  }
  if (changedState && this.rendered) {
    this.render();
    // Adding or removing a warning icon will cause the block to change shape.
    this.bumpNeighbours_();
  }
};

/**
 * Give this block a mutator dialog.
 * @param {Blockly.Mutator} mutator A mutator dialog instance or null to remove.
 */
Blockly.BlockSvg.prototype.setMutator = function(mutator) {
  if (this.mutator && this.mutator !== mutator) {
    this.mutator.dispose();
  }
  if (mutator) {
    mutator.block_ = this;
    this.mutator = mutator;
    mutator.createIcon();
  }
};

/**
 * Select this block.  Highlight it visually.
 */
Blockly.BlockSvg.prototype.addSelect = function() {
  Blockly.utils.addClass(
      /** @type {!Element} */ (this.svgGroup_), 'blocklySelected');
};

/**
 * Unselect this block.  Remove its highlighting.
 */
Blockly.BlockSvg.prototype.removeSelect = function() {
  Blockly.utils.removeClass(
      /** @type {!Element} */ (this.svgGroup_),  'blocklySelected');
};

/**
 * Update the cursor over this block by adding or removing a class.
 * @param {boolean} letMouseThrough True if the blocks should ignore pointer
 *     events, false otherwise.
 * @package
 */
Blockly.BlockSvg.prototype.setMouseThroughStyle = function(letMouseThrough) {
  if (letMouseThrough) {
    Blockly.utils.addClass(/** @type {!Element} */ (this.svgGroup_),
        'blocklyDraggingMouseThrough');
  } else {
    Blockly.utils.removeClass(/** @type {!Element} */ (this.svgGroup_),
        'blocklyDraggingMouseThrough');
  }
};

/**
 * Update the cursor over this block by adding or removing a class.
 * @param {boolean} enable True if the delete cursor should be shown, false
 *     otherwise.
 * @package
 */
Blockly.BlockSvg.prototype.setDeleteStyle = function(enable) {
  if (enable) {
    Blockly.utils.addClass(/** @type {!Element} */ (this.svgGroup_),
        'blocklyDraggingDelete');
  } else {
    Blockly.utils.removeClass(/** @type {!Element} */ (this.svgGroup_),
        'blocklyDraggingDelete');
  }
};

// Overrides of functions on Blockly.Block that take into account whether the
// block has been rendered.

/**
 * Change the colour of a block.
 * @param {number|string} colour HSV hue value, or #RRGGBB string.
 * @param {number|string} colourSecondary Secondary HSV hue value, or #RRGGBB
 *    string.
 * @param {number|string} colourTertiary Tertiary HSV hue value, or #RRGGBB
 *    string.
 */
Blockly.BlockSvg.prototype.setColour = function(colour, colourSecondary,
    colourTertiary) {
  Blockly.BlockSvg.superClass_.setColour.call(this, colour, colourSecondary,
      colourTertiary);

  if (this.rendered) {
    this.updateColour();
  }

  // 父积木换色了，跟色的影子得一起换，否则换主题之后它还停在旧色上。
  for (var i = 0, child; child = this.childBlocks_[i]; i++) {
    if (!child.isShadow()) {
      continue;
    }
    if (child.inheritsParentColour_) {
      child.inheritColourFromParent_(this);
    } else {
      // 普通影子（输入槽里那格）的描边是接上来的那一刻从父积木抄的三级色 ——
      // 见 setParent。父积木后来换了色就没人再通知它，白格子外面会一直箍着上一个
      // 颜色的圈。这里补上，规则和 setParent 里那条一模一样。
      child.setColour(child.getColour(), child.getColourSecondary(),
          this.getColourTertiary());
    }
    // 正在被编辑的那一格身上压着一层「选中色」（showEditor_ 把三级色写进
    // shadowColour_）。它也是旧色，一起换掉。
    if (child.getShadowColour()) {
      child.setShadowColour(child.getColourTertiary());
    }
  }
};

/**
 * 让这块影子穿上父积木的颜色。
 *
 * 有些影子不是「插进去的一个值」，而是父积木身上的一块 —— 比如场景 hat 上写参数名
 * 的那个气泡。这种影子若钉死一个分类色（它原本是 more 的粉），扩展自己配了别的色
 * 就会打架，何况它跟着哪块积木走并不固定。取父积木的次色当身体、三级色当描边，正
 * 好是内嵌输入槽的画法，扩展换了主题色它也跟着走。
 *
 * 要这个待遇的影子在 init 里把 `inheritsParentColour_` 打开。
 * @param {!Blockly.BlockSvg} parent 它现在挂在谁身上。
 * @private
 */
Blockly.BlockSvg.prototype.inheritColourFromParent_ = function(parent) {
  this.setColour(parent.getColourSecondary(), parent.getColourTertiary(),
      parent.getColourTertiary());
};

/**
 * Move this block to the front of the visible workspace.
 * <g> tags do not respect z-index so SVG renders them in the
 * order that they are in the DOM.  By placing this block first within the
 * block group's <g>, it will render on top of any other blocks.
 * @package
 */
Blockly.BlockSvg.prototype.bringToFront = function() {
  /*
   * 把一棵含有焦点的子树搬个位置，浏览器会让那个元素失焦。
   *
   * 积木里可以长着一个真的输入框（就地改字段，见 field_textinput 的
   * showInlineEditor_），而「点一下字段」这条路末尾正好要调这里 —— 不接住的话就是
   * 点进去立刻又退出来。搬完把焦点放回原处。
   */
  var focused = document.activeElement;
  var svgRoot = this.getSvgRoot();
  var keepFocus = focused && focused !== document.body &&
      svgRoot && svgRoot.contains(focused);

  var block = this;
  do {
    var root = block.getSvgRoot();
    // A stack culled out of the viewport is not in the document, so there is
    // nothing to raise it above.
    if (root.parentNode) {
      Blockly.BlockSvg.appendToGroup(root.parentNode, root);
    }
    block = block.getParent();
  } while (block);

  if (keepFocus && document.activeElement !== focused) {
    try {
      focused.focus();
    } catch (e) {
      // 元素已经不在文档里了，随它去。
    }
  }
};

/**
 * Set whether this block can chain onto the bottom of another block.
 * @param {boolean} newBoolean True if there can be a previous statement.
 * @param {(string|Array.<string>|null)=} opt_check Statement type or
 *     list of statement types.  Null/undefined if any type could be connected.
 */
Blockly.BlockSvg.prototype.setPreviousStatement = function(newBoolean,
    opt_check) {
  Blockly.BlockSvg.superClass_.setPreviousStatement.call(this, newBoolean,
      opt_check);

  if (this.rendered) {
    this.render();
    this.bumpNeighbours_();
  }
};

/**
 * Set whether another block can chain onto the bottom of this block.
 * @param {boolean} newBoolean True if there can be a next statement.
 * @param {(string|Array.<string>|null)=} opt_check Statement type or
 *     list of statement types.  Null/undefined if any type could be connected.
 */
Blockly.BlockSvg.prototype.setNextStatement = function(newBoolean, opt_check) {
  Blockly.BlockSvg.superClass_.setNextStatement.call(this, newBoolean,
      opt_check);

  if (this.rendered) {
    this.render();
    this.bumpNeighbours_();
  }
};

/**
 * Set whether this block returns a value.
 * @param {boolean} newBoolean True if there is an output.
 * @param {(string|Array.<string>|null)=} opt_check Returned type or list
 *     of returned types.  Null or undefined if any type could be returned
 *     (e.g. variable get).
 */
Blockly.BlockSvg.prototype.setOutput = function(newBoolean, opt_check) {
  Blockly.BlockSvg.superClass_.setOutput.call(this, newBoolean, opt_check);

  if (this.rendered) {
    this.render();
    this.bumpNeighbours_();
  }
};

/**
 * Set whether value inputs are arranged horizontally or vertically.
 * @param {boolean} newBoolean True if inputs are horizontal.
 */
Blockly.BlockSvg.prototype.setInputsInline = function(newBoolean) {
  Blockly.BlockSvg.superClass_.setInputsInline.call(this, newBoolean);

  if (this.rendered) {
    this.render();
    this.bumpNeighbours_();
  }
};

/**
 * Remove an input from this block.
 * @param {string} name The name of the input.
 * @param {boolean=} opt_quiet True to prevent error if input is not present.
 * @throws {goog.asserts.AssertionError} if the input is not present and
 *     opt_quiet is not true.
 */
Blockly.BlockSvg.prototype.removeInput = function(name, opt_quiet) {
  Blockly.BlockSvg.superClass_.removeInput.call(this, name, opt_quiet);

  if (this.rendered) {
    this.render();
    // Removing an input will cause the block to change shape.
    this.bumpNeighbours_();
  }
};

/**
 * Move a numbered input to a different location on this block.
 * @param {number} inputIndex Index of the input to move.
 * @param {number} refIndex Index of input that should be after the moved input.
 */
Blockly.BlockSvg.prototype.moveNumberedInputBefore = function(
    inputIndex, refIndex) {
  Blockly.BlockSvg.superClass_.moveNumberedInputBefore.call(this, inputIndex,
      refIndex);

  if (this.rendered) {
    this.render();
    // Moving an input will cause the block to change shape.
    this.bumpNeighbours_();
  }
};

/**
 * Add a value input, statement input or local variable to this block.
 * @param {number} type Either Blockly.INPUT_VALUE or Blockly.NEXT_STATEMENT or
 *     Blockly.DUMMY_INPUT.
 * @param {string} name Language-neutral identifier which may used to find this
 *     input again.  Should be unique to this block.
 * @return {!Blockly.Input} The input object created.
 * @private
 */
Blockly.BlockSvg.prototype.appendInput_ = function(type, name) {
  var input = Blockly.BlockSvg.superClass_.appendInput_.call(this, type, name);

  if (this.rendered) {
    this.render();
    // Adding an input will cause the block to change shape.
    this.bumpNeighbours_();
  }
  return input;
};

/**
 * Returns connections originating from this block.
 * @param {boolean} all If true, return all connections even hidden ones.
 *     Otherwise, for a non-rendered block return an empty list, and for a
 *     collapsed block don't return inputs connections.
 * @return {!Array.<!Blockly.Connection>} Array of connections.
 * @package
 */
Blockly.BlockSvg.prototype.getConnections_ = function(all) {
  var myConnections = [];
  if (all || this.rendered) {
    if (this.outputConnection) {
      myConnections.push(this.outputConnection);
    }
    if (this.previousConnection) {
      myConnections.push(this.previousConnection);
    }
    if (this.nextConnection) {
      myConnections.push(this.nextConnection);
    }
    if (all || !this.collapsed_) {
      for (var i = 0, input; input = this.inputList[i]; i++) {
        if (input.connection) {
          myConnections.push(input.connection);
        }
      }
    }
  }
  return myConnections;
};

/**
 * Create a connection of the specified type.
 * @param {number} type The type of the connection to create.
 * @return {!Blockly.RenderedConnection} A new connection of the specified type.
 * @private
 */
Blockly.BlockSvg.prototype.makeConnection_ = function(type) {
  return new Blockly.RenderedConnection(this, type);
};

/**
 * Bump unconnected blocks out of alignment.  Two blocks which aren't actually
 * connected should not coincidentally line up on screen.
 * @private
 */
Blockly.BlockSvg.prototype.bumpNeighbours_ = function() {
  if (!this.workspace) {
    return;  // Deleted block.
  }
  if (this.workspace.isDragging()) {
    return;  // Don't bump blocks during a drag.
  }
  var rootBlock = this.getRootBlock();
  if (rootBlock.isInFlyout) {
    return;  // Don't move blocks around in a flyout.
  }
  // Loop through every connection on this block.
  var myConnections = this.getConnections_(false);
  for (var i = 0, connection; connection = myConnections[i]; i++) {

    // Spider down from this block bumping all sub-blocks.
    if (connection.isConnected() && connection.isSuperior()) {
      connection.targetBlock().bumpNeighbours_();
    }

    var neighbours = connection.neighbours_(Blockly.SNAP_RADIUS);
    for (var j = 0, otherConnection; otherConnection = neighbours[j]; j++) {

      // If both connections are connected, that's probably fine.  But if
      // either one of them is unconnected, then there could be confusion.
      if (!connection.isConnected() || !otherConnection.isConnected()) {
        // Only bump blocks if they are from different tree structures.
        if (otherConnection.getSourceBlock().getRootBlock() != rootBlock) {

          // Always bump the inferior block.
          if (connection.isSuperior()) {
            otherConnection.bumpAwayFrom_(connection);
          } else {
            connection.bumpAwayFrom_(otherConnection);
          }
        }
      }
    }
  }
};

/**
 * Schedule snapping to grid and bumping neighbours to occur after a brief
 * delay.
 * @package
 */
Blockly.BlockSvg.prototype.scheduleSnapAndBump = function() {
  var block = this;
  // Ensure that any snap and bump are part of this move's event group.
  var group = Blockly.Events.getGroup();

  setTimeout(function() {
    Blockly.Events.setGroup(group);
    block.snapToGrid();
    Blockly.Events.setGroup(false);
  }, Blockly.BUMP_DELAY / 2);

  setTimeout(function() {
    Blockly.Events.setGroup(group);
    block.bumpNeighbours_();
    Blockly.Events.setGroup(false);
  }, Blockly.BUMP_DELAY);
};

/**
 * Fire a move event at the end of a block drag.
 * @param {Array.<!Object>} iconData A list of all of the icons (comment, warning, and mutator) that are
   * on this block and its descendants.
 */
Blockly.BlockSvg.prototype.fireIconsMoveEvent = function(iconData) {
  for (var i = 0; i < iconData.length; i++) {
    var data = iconData[i];
    // It's possible that comment has already been deleted (in collaborative scenarios)
    if (data.currentLocation && data.icon.bubble_) {
      var event = new Blockly.Events.CommentMove(data.icon.bubble_.comment);
      event.setOldCoordinate(data.currentLocation);
      event.recordNew();
      Blockly.Events.fire(event);
    }
  }
};

Blockly.BlockSvg.prototype.toggleHidden = function(hidden) {
  this.hidden = hidden !== undefined ? hidden : !this.hidden;
  this.render();

  var BlockHiddenEvent = new Blockly.Events.BlockHidden(this, this.hidden);
  Blockly.Events.fire(BlockHiddenEvent);
};
