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
 * @fileoverview Toolbox from whence to create blocks.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

goog.provide('Blockly.Toolbox');

goog.require('Blockly.Events.Ui');
goog.require('Blockly.HorizontalFlyout');
goog.require('Blockly.Touch');
goog.require('Blockly.VerticalFlyout');
goog.require('goog.dom');
goog.require('goog.dom.TagName');
goog.require('goog.events');
goog.require('goog.events.BrowserFeature');
goog.require('goog.html.SafeHtml');
goog.require('goog.html.SafeStyle');
goog.require('goog.math.Rect');
goog.require('goog.style');
goog.require('goog.ui.tree.TreeControl');
goog.require('goog.ui.tree.TreeNode');


/**
 * Class for a Toolbox.
 * Creates the toolbox's DOM.
 * @param {!Blockly.Workspace} workspace The workspace in which to create new
 *     blocks.
 * @constructor
 */
Blockly.Toolbox = function(workspace) {
  /**
   * @type {!Blockly.Workspace}
   * @private
   */
  this.workspace_ = workspace;

  /**
   * Whether toolbox categories should be represented by icons instead of text.
   * @type {boolean}
   * @private
   */
  this.iconic_ = false;

  /**
   * Is RTL vs LTR.
   * @type {boolean}
   */
  this.RTL = workspace.options.RTL;

  /**
   * Whether the toolbox should be laid out horizontally.
   * @type {boolean}
   * @private
   */
  this.horizontalLayout_ = workspace.options.horizontalLayout;

  /**
   * Position of the toolbox and flyout relative to the workspace.
   * @type {number}
   */
  this.toolboxPosition = workspace.options.toolboxPosition;

  /**
   * How the palette arranges itself: 'left', 'right' or 'grid'.
   * Only meaningful in palette mode; see setPaletteLayout.
   * @type {string}
   * @private
   */
  this.paletteLayout_ = 'left';

};

/**
 * @see {@link Blockly.Toolbox.prototype.width}
 * @type {number}
 */
Blockly.Toolbox.prototype.NORMAL_WIDTH = 321;

/**
 * The width category menu
 * @type {number}
 */
Blockly.Toolbox.prototype.NO_FLYOUT_WIDTH = 68;

/**
 * How tall the header bar is, which `.toolboxBody`'s height is written in terms
 * of (`calc(100% - 29px)` in Blockly.Css).  Named here so that the one mode
 * that hides that bar can give the height back rather than repeating the 29.
 * @type {number}
 */
Blockly.Toolbox.HEADER_HEIGHT = 29;

/**
 * The distance from the top of the container
 * 46(marginTop) + 29(toolboxHeader) + 2(border)
 * @type {number}
 */
Blockly.Toolbox.prototype.MARGIN_TOP = 77;

/**
 * The distance from the bottom of the container
 * @type {number}
 */
Blockly.Toolbox.prototype.MARGIN_BOTTOM = 4;

/**
 * The distance from the left of the container
 * @type {number}
 */
Blockly.Toolbox.prototype.MARGIN_LEFT = 4;

/**
 * Width of the toolbox, which changes only in vertical layout.
 * This is the sum of the width of the flyout (250) and the category menu (60).
 * @type {number}
 */
Blockly.Toolbox.prototype.width = Blockly.Toolbox.prototype.NORMAL_WIDTH + Blockly.Toolbox.prototype.MARGIN_LEFT;

/**
 * Height of the toolbox, which changes only in horizontal layout.
 * @type {number}
 */
Blockly.Toolbox.prototype.height = 0;

/**
 * @type {Blockly.Flyout | Blockly.VerticalFlyout | Blockly.HorizontalFlyout | null}
 */
Blockly.Toolbox.prototype.flyout_ = null;

/**
 * The last position {@link this.flyout_} scrolled to
 * @type {number}
 * @private
 */
Blockly.Toolbox.prototype.lastPositionFlyoutScrolledTo_ = Number.MIN_SAFE_INTEGER;

Blockly.Toolbox.prototype.selectedItem_ = null;

/**
 * type of blocks those should be hidden from flyout
 * @type {string[]}
 * @private
 */
Blockly.Toolbox.prototype.ghostBlockTypes_ = [];

/**
 * id of categories those should be hidden from toolbox
 * @type {string[]}
 * @protected
 */
Blockly.Toolbox.prototype.ghostCaregoryIds_ = [];

/**
 * determine if should rerender while arr1 is different from arr2
 * @param {Array.<any> =} arr1 a set of ids or names
 * @param {Array.<any> =} arr2 same as above
 * @return {boolean} true: should rerender
 * @private
 */
Blockly.Toolbox.prototype.shouldRerender_ = function(arr1, arr2) {
  // same object
  if (arr1 === arr2) {
    return false;
  }

  if (arr1 instanceof Array && arr2 instanceof Array) {
    if (arr1.length !== arr2.length) {
      return true;
    }
    // as the same length array, check each item
    for (var i = 0; i < arr1.length; i++) {
      if (!arr2.includes(arr1[i])) {
        return true;
      }
    }
  }

  return false;
};

/**
 * Initializes the toolbox.
 */
Blockly.Toolbox.prototype.init = function() {
  var workspace = this.workspace_;
  var svg = this.workspace_.getParentSvg();

  /**
   * HTML container for the Toolbox menu.
   * @type {Element}
   */
  this.HtmlDiv = goog.dom.createDom(
      goog.dom.TagName.DIV,
      'blocklyToolboxDiv' +
          (workspace.options.nonStickyFlyout ? ' nonStickyFlyout' : '') +
          // A class of its own, so the stylesheet can say things that are true
          // of every palette arrangement rather than repeating them per mode.
          (workspace.options.paletteMode ? ' paletteMode' : '')
  );
  // In palette mode the toolbox is the panel, so it takes all of it.
  if (workspace.options.paletteMode) {
    // Instance values shadow the prototype's, so everything that reads
    // this.MARGIN_* -- including the flyout's height -- follows.
    this.MARGIN_TOP = 0;
    this.MARGIN_BOTTOM = 0;
    this.MARGIN_LEFT = 0;
  }
  this.HtmlDiv.style.width = workspace.options.paletteMode ? '100%' :
      (this.NORMAL_WIDTH + 'px');
  this.toolboxBody_ = goog.dom.createDom(goog.dom.TagName.DIV, 'toolboxBody');
  this.HtmlDiv.appendChild(this.toolboxBody_);
  this.HtmlDiv.setAttribute('dir', workspace.RTL ? 'RTL' : 'LTR');
  svg.parentNode.insertBefore(this.HtmlDiv, svg);
  
  Blockly.bindEvent_(this.toolboxBody_, 'mouseleave', this, this.onMouseLeaveToolbox);
  Blockly.bindEvent_(this.toolboxBody_, 'mouseenter', this, this.onMouseEnterMenu);
  // Clicking on toolbox closes popups.
  Blockly.bindEventWithChecks_(this.HtmlDiv, 'mousedown', this,
      function(e) {
        // Cancel any gestures in progress.
        this.workspace_.cancelCurrentGesture();
        if (Blockly.utils.isRightButton(e) || e.target == this.HtmlDiv) {
          // Close flyout.
          Blockly.hideChaff(false);
        } else {
          // Just close popups.
          Blockly.hideChaff(true);
        }
        Blockly.Touch.clearTouchIdentifier();  // Don't block future drags.
      }, /*opt_noCaptureIdentifier*/ false, /*opt_noPreventDefault*/ true);
  this.createFlyout_();
  this.toolboxHeader_ = new Blockly.Toolbox.Header(this, this.HtmlDiv);
  this.categoryMenu_ = new Blockly.Toolbox.CategoryMenu(this, this.toolboxBody_);
  this.populate_(workspace.options.languageTree);
  this.position();
};

/**
 * Dispose of this toolbox.
 */
Blockly.Toolbox.prototype.dispose = function() {
  this.flyout_.dispose();
  this.categoryMenu_.dispose();
  this.categoryMenu_ = null;
  goog.dom.removeNode(this.HtmlDiv);
  this.workspace_ = null;
  this.lastCategory_ = null;
};

/**
 * Create and configure a flyout based on the main workspace's options.
 * @private
 */
Blockly.Toolbox.prototype.createFlyout_ = function() {
  var workspace = this.workspace_;

  var options = {
    disabledPatternId: workspace.options.disabledPatternId,
    parentWorkspace: workspace,
    RTL: workspace.RTL,
    oneBasedIndex: workspace.options.oneBasedIndex,
    horizontalLayout: workspace.horizontalLayout,
    toolboxPosition: workspace.options.toolboxPosition,
    stackGlowFilterId: workspace.options.stackGlowFilterId
  };

  if (workspace.horizontalLayout) {
    this.flyout_ = new Blockly.HorizontalFlyout(options);
  } else {
    this.flyout_ = new Blockly.VerticalFlyout(options);
  }
  this.flyout_.setParentToolbox(this);
  this.toolboxBody_.appendChild(this.flyout_.createDom('svg'));
  this.flyout_.init(workspace);
};

/**
 * Fill the toolbox with categories and blocks.
 * @param {!Node} newTree DOM tree of blocks.
 * @private
 */
Blockly.Toolbox.prototype.populate_ = function(newTree) {
  this.categoryMenu_.populate(newTree);
  this.showAll_();
  this.setSelectedItem(this.categoryMenu_.categories_[0], false);
};

/**
 * Show all blocks for all categories in the flyout
 * @private
 */
Blockly.Toolbox.prototype.showAll_ = function() {
  var allContents = [];
  for (var i = 0; i < this.categoryMenu_.categories_.length; i++) {
    var category = this.categoryMenu_.categories_[i];

    // create a label node to go at the top of the category
    var labelString = '<xml><label text="' + category.name_ + '"' +
      ' id="' + category.id_ + '"' +
      ' category-label="true"' +
      ' showStatusButton="' + category.showStatusButton_ + '"' +
      ' warningTipText="' + category.warningTipText_ + '"' +
      ' web-class="categoryLabel">' +
      '</label></xml>';
    var labelXML = Blockly.Xml.textToDom(labelString);

    allContents.push(labelXML.firstChild);

    allContents = allContents.concat(category.getContents());
  }
  this.flyout_.show(allContents);
};

/**
 * Hide some blocks from flyout and toolbox
 * @param {Array.<string | number>} blockTypes array of hidden block type attribute
 */
Blockly.Toolbox.prototype.setGhostBlocks = function(blockTypes) {
  if (!blockTypes) return;

  if (this.shouldRerender_(this.ghostBlockTypes_, blockTypes)) {
    this.ghostBlockTypes_ = blockTypes;
    this.refreshSelection();
  }
};

/**
 * Get all ghost block types
 * @return {string[]} block types for hiding
 */
Blockly.Toolbox.prototype.getGhostBlocks = function() {
  return this.ghostBlockTypes_ || [];
};

/**
 * hide some categories from toolbox
 * @param {string[]} ids category ids for hiding
 */
Blockly.Toolbox.prototype.setGhostCategories = function(ids) {
  if (!ids) return;

  if (this.shouldRerender_(this.ghostCaregoryIds_, ids)) {
    this.ghostCaregoryIds_ = ids;
    this.populate_(this.workspace_.options.languageTree);
  }
};

/**
 * Choose how the palette arranges itself.
 *
 * Only palette mode has anything to say here -- the classic toolbox is welded
 * to one side of the workspace, so there is nothing to choose.  A palette is a
 * panel of its own that can be put anywhere, and where it is decides what a
 * sensible arrangement is:
 *
 *   'left'   category strip on the left, blocks to the right of it.  What
 *            Scratch has always done, and right for a palette down the left.
 *   'right'  the mirror of it, for a palette down the right-hand side: the
 *            strip is against the outer edge and the blocks face the work.
 *   'grid'   strip across the top, blocks flowing into as many columns as fit.
 *            For a palette that is wide and short -- along the bottom, or a
 *            window -- where one column would waste most of the room.
 *
 * Everything visual is done in CSS off the class this sets.  What cannot be
 * done in CSS is the arithmetic: in grid mode the strip is above the flyout
 * rather than beside it, so the flyout is that much shorter and that much
 * wider, and both of those are numbers Blockly works out for itself.
 * @param {string} mode One of 'left', 'right', 'grid'.
 */
Blockly.Toolbox.prototype.setPaletteLayout = function(mode) {
  var next = (mode === 'right' || mode === 'grid') ? mode : 'left';
  if (this.paletteLayout_ === next) {
    return;
  }
  this.paletteLayout_ = next;
  if (this.HtmlDiv) {
    this.HtmlDiv.classList.toggle('paletteRight', next === 'right');
    this.HtmlDiv.classList.toggle('paletteGrid', next === 'grid');
  }
  this.position();
};

/**
 * @return {string} How the palette is arranged; see setPaletteLayout.
 */
Blockly.Toolbox.prototype.getPaletteLayout = function() {
  return this.paletteLayout_ || 'left';
};

/**
 * Get the width of the toolbox.
 * @return {number} The width of the toolbox.
 */
Blockly.Toolbox.prototype.getWidth = function() {
  if (this.workspace_.options.nonStickyFlyout) {
    return this.NO_FLYOUT_WIDTH + this.MARGIN_LEFT;
  }
  if (this.workspace_.options.paletteMode) {
    // The toolbox is the whole thing here, so it is as wide as it was given.
    return this.getAvailableWidth_();
  }
  return this.width;
};

/**
 * How much room the toolbox has been given, in palette mode.
 * @return {number} Width in pixels.
 * @private
 */
Blockly.Toolbox.prototype.getAvailableWidth_ = function() {
  /*
   * Measured once, then remembered until something resizes.
   *
   * `clientWidth` is a layout query: asking for it makes the browser lay the
   * page out there and then, and every block written into the flyout since the
   * last answer has to be laid out first.  The flyout asks how wide it is
   * while it is filling itself, so with a palette of two thousand blocks --
   * which is what forty extensions come to -- the reads and the writes
   * interleaved and the whole thing became quadratic: opening one project sat
   * in a single 49-second task, about a third of it inside this function and
   * the two that call it.
   *
   * How wide the panel is does not change while blocks are being added to it.
   * It changes when the panel is resized, and `position` is what says so.
   */
  if (typeof this.availableWidth_ !== 'number') {
    /*
     * The body, not the injection div.
     *
     * The strip and the flyout share the toolbox *body*, which is the
     * injection div less the toolbox's own border -- about two pixels.  Two
     * pixels is enough: the flyout ends up that much wider than the room it
     * has, and `.toolboxBody:hover { overflow: visible }` then shifts every
     * block sideways by them when the pointer arrives.
     */
    var div = this.toolboxBody_ || (this.workspace_.getInjectionDiv &&
        this.workspace_.getInjectionDiv());
    /*
     * However wide the panel actually is.
     *
     * Not floored at NORMAL_WIDTH.  A folded palette does need its full width
     * -- that is what makes hovering a category reveal blocks that are already
     * laid out and the right size -- but the host arranges that by setting the
     * injection div to exactly that width while it is folded (FULL_WIDTH in
     * ToolboxPanel), so it is already in `given`.  Flooring here as well made
     * every palette narrower than 321 lay its blocks out wider than itself;
     * see Flyout.getWidth for what that broke.
     */
    this.availableWidth_ = Math.max(
        140, div && div.clientWidth ? div.clientWidth : this.width);
  }
  return this.availableWidth_;
};

/**
 * Forget the measured width, so the next ask measures again.
 * @package
 */
Blockly.Toolbox.prototype.invalidateWidth = function() {
  this.availableWidth_ = null;
};

/**
 * Get the height of the toolbox, not including the block menu.
 * @return {number} The height of the toolbox.
 */
Blockly.Toolbox.prototype.getHeight = function() {
  return this.categoryMenu_ ? (this.categoryMenu_.getHeight() + this.MARGIN_TOP) : this.MARGIN_TOP;
};

/**
 * Move the toolbox to the edge.
 */
Blockly.Toolbox.prototype.position = function() {
  var treeDiv = this.HtmlDiv;
  if (!treeDiv) {
    // Not initialized yet.
    return;
  }
  // Positioning happens when something about the size may have changed, which
  // is exactly when the measured width stops being true; see
  // getAvailableWidth_.
  this.availableWidth_ = null;
  /*
   * In grid mode the category strip is above the flyout, not beside it, so the
   * room left for blocks is that much shorter.  MARGIN_TOP is what the flyout
   * subtracts to work out its own height, so this is where that is said --
   * without it the flyout thinks it has the whole panel, and the last strip's
   * worth of blocks can never be scrolled into view.
   *
   * Measured rather than assumed: the strip wraps onto a second line in a
   * narrow panel, and how many lines that is depends on the categories this
   * project happens to have.  This runs on resize, not while blocks are being
   * added, so the layout read costs nothing that matters (see
   * getAvailableWidth_ for the version of this that did).
   */
  if (this.workspace_.options.paletteMode) {
    var strip = this.categoryMenu_ && this.categoryMenu_.table;
    // 分类条占的高度，取小数：整数会在缩放下差出一个像素，滚到底时积木栏被顶偏。
    this.stripHeight_ = this.getPaletteLayout() === 'grid' && strip ?
        strip.getBoundingClientRect().height : 0;
  }
  var svg = this.workspace_.getParentSvg();
  var svgSize = Blockly.svgSize(svg);
  if (this.horizontalLayout_) {
    treeDiv.style.left = '0';
    treeDiv.style.height = 'auto';
    treeDiv.style.width = svgSize.width + 'px';
    this.height = treeDiv.offsetHeight;
    if (this.toolboxPosition == Blockly.TOOLBOX_AT_TOP) {  // Top
      treeDiv.style.top = '0';
    } else {  // Bottom
      treeDiv.style.bottom = '0';
    }
  } else {
    if (this.toolboxPosition == Blockly.TOOLBOX_AT_RIGHT) {  // Right
      treeDiv.style.right = '0';
    } else {  // Left
      // The margins are room for the editor chrome that sits above and beside
      // the palette in Gandi 2.0.  In palette mode the panel's own frame is
      // that chrome, so the toolbox starts at the corner and fills the panel.
      var palette = this.workspace_.options.paletteMode;
      var translateX = this.MARGIN_LEFT + this.NO_FLYOUT_WIDTH;
      /*
       * In palette mode the toolbox starts at the corner of the panel.
       *
       * MARGIN_TOP is room for the editor chrome above the palette in Gandi
       * 2.0, and here the panel's own frame is that chrome -- but it is also
       * what the flyout subtracts to work out its height, and in grid mode it
       * carries the height of the category strip (see the top of this
       * function).  Pushing the toolbox down by it as well would move the whole
       * palette down by the height of its own strip.
       */
      var translateY = palette ? 0 : this.MARGIN_TOP;
      treeDiv.style.transform = 'translate(' + translateX + 'px, ' + translateY + 'px)';
      treeDiv.style.margin = (palette ? '0' : '-29px') + ' 0 0 -' +
          this.NO_FLYOUT_WIDTH + 'px';
    }
    treeDiv.style.height = this.workspace_.options.paletteMode ?
        '100%' : 'calc(100% - 52px)';
  }
  /*
   * 积木栏可用高度 = 面板高度 − 底边留白 − 分类条以下实际放得下积木的那一块。
   *
   * 不能用估的（header 有没有、wrap 成几行），要量 toolboxBody 真正的高度，否则
   * 滚到底后拖动边缘调整宽度会让分类条换行，flyout 的滚动范围差几个像素，页面被
   * 顶得略微上移。
   */
  var paletteMetrics = this.workspace_.options.paletteMode && this.toolboxBody_ &&
      this.workspace_.getMetrics();
  if (paletteMetrics) {
    var bodyHeight = this.toolboxBody_.getBoundingClientRect().height -
        this.stripHeight_;
    this.MARGIN_TOP = Math.max(0, Math.round(
        (paletteMetrics.viewHeight - this.MARGIN_BOTTOM - bodyHeight) * 10) / 10);
  }
  this.flyout_.position();
};

/**
 * Unhighlight any previously specified option.
 */
Blockly.Toolbox.prototype.clearSelection = function() {
  this.setSelectedItem(null);
};

/**
 * Adds a style on the toolbox. Usually used to change the cursor.
 * @param {string} style The name of the class to add.
 * @package
 */
Blockly.Toolbox.prototype.addStyle = function(style) {
  Blockly.utils.addClass(/** @type {!Element} */ (this.HtmlDiv), style);
};

/**
 * Removes a style from the toolbox. Usually used to change the cursor.
 * @param {string} style The name of the class to remove.
 * @package
 */
Blockly.Toolbox.prototype.removeStyle = function(style) {
  Blockly.utils.removeClass(/** @type {!Element} */ (this.HtmlDiv), style);
};

/**
 * Return the deletion rectangle for this toolbox.
 * @return {goog.math.Rect} Rectangle in which to delete.
 */
Blockly.Toolbox.prototype.getClientRect = function() {
  if (!this.HtmlDiv) {
    return null;
  }

  // If not an auto closing flyout, always use the (larger) flyout client rect
  if (!this.flyout_.autoClose && !this.workspace_.options.nonStickyFlyout) {
    return this.flyout_.getClientRect();
  }

  // BIG_NUM is offscreen padding so that blocks dragged beyond the toolbox
  // area are still deleted.  Must be smaller than Infinity, but larger than
  // the largest screen size.
  var BIG_NUM = 10000000;
  var toolboxRect = this.HtmlDiv.getBoundingClientRect();

  var x = toolboxRect.left;
  var y = toolboxRect.top;
  var width = toolboxRect.width;
  var height = toolboxRect.height;

  // Assumes that the toolbox is on the SVG edge.  If this changes
  // (e.g. toolboxes in mutators) then this code will need to be more complex.
  if (this.toolboxPosition == Blockly.TOOLBOX_AT_LEFT) {
    return new goog.math.Rect(-BIG_NUM, -BIG_NUM, BIG_NUM + x + width,
        2 * BIG_NUM);
  } else if (this.toolboxPosition == Blockly.TOOLBOX_AT_RIGHT) {
    return new goog.math.Rect(toolboxRect.right - width, -BIG_NUM, BIG_NUM + width, 2 * BIG_NUM);
  } else if (this.toolboxPosition == Blockly.TOOLBOX_AT_TOP) {
    return new goog.math.Rect(-BIG_NUM, -BIG_NUM, 2 * BIG_NUM,
        BIG_NUM + y + height);
  } else {  // Bottom
    return new goog.math.Rect(0, y, 2 * BIG_NUM, BIG_NUM);
  }
};

/**
 * Update the flyout's contents without closing it.  Should be used in response
 * to a change in one of the dynamic categories, such as variables or
 * procedures.
 */
Blockly.Toolbox.prototype.refreshSelection = function() {
  this.showAll_();
};

/**
 * @return {Blockly.Toolbox.Category} the currently selected category.
 */
Blockly.Toolbox.prototype.getSelectedItem = function() {
  return this.selectedItem_;
};

/**
 * @return {string} The name of the currently selected category.
 */
Blockly.Toolbox.prototype.getSelectedCategoryName = function() {
  return this.selectedItem_.name_;
};

/**
 * @return {string} The id of the currently selected category.
 * @public
 */
Blockly.Toolbox.prototype.getSelectedCategoryId = function() {
  return this.selectedItem_.id_;
};

/**
 * @return {number} The distance flyout is scrolled below the top of the currently
 * selected category.
 */
Blockly.Toolbox.prototype.getCategoryScrollOffset = function() {
  var categoryPos = this.getCategoryPositionById(this.getSelectedCategoryId());
  return this.flyout_.getScrollPos() - categoryPos;
};

/**
 * Get the position of a category by name.
 * @param  {string} name The name of the category.
 * @return {number} The position of the category.
 */
Blockly.Toolbox.prototype.getCategoryPositionByName = function(name) {
  var scrollPositions = this.flyout_.categoryScrollPositions;
  for (var i = 0; i < scrollPositions.length; i++) {
    if (name === scrollPositions[i].categoryName) {
      return scrollPositions[i].position;
    }
  }
};

/**
 * Get the position of a category by id.
 * @param  {string} id The id of the category.
 * @return {number} The position of the category.
 * @public
 */
Blockly.Toolbox.prototype.getCategoryPositionById = function(id) {
  var scrollPositions = this.flyout_.categoryScrollPositions;
  for (var i = 0; i < scrollPositions.length; i++) {
    if (id === scrollPositions[i].categoryId) {
      return scrollPositions[i].position;
    }
  }
};

/**
 * Get the length of a category by name.
 * @param  {string} name The name of the category.
 * @return {number} The length of the category.
 */
Blockly.Toolbox.prototype.getCategoryLengthByName = function(name) {
  var scrollPositions = this.flyout_.categoryScrollPositions;
  for (var i = 0; i < scrollPositions.length; i++) {
    if (name === scrollPositions[i].categoryName) {
      return scrollPositions[i].length;
    }
  }
};

/**
 * Get the length of a category by id.
 * @param  {string} id The id of the category.
 * @return {number} The length of the category.
 * @public
 */
Blockly.Toolbox.prototype.getCategoryLengthById = function(id) {
  var scrollPositions = this.flyout_.categoryScrollPositions;
  for (var i = 0; i < scrollPositions.length; i++) {
    if (id === scrollPositions[i].categoryId) {
      return scrollPositions[i].length;
    }
  }
};

/**
 * Set the scroll position of the flyout.
 * @param {number} pos The position to set.
 */
Blockly.Toolbox.prototype.setFlyoutScrollPos = function(pos) {
  this.flyout_.setScrollPos(pos);
};

/**
 * @return {Blockly.Flyout | Blockly.VerticalFlyout | Blockly.HorizontalFlyout | null} toolbox flyout
 */
Blockly.Toolbox.prototype.getFlyout = function() {
  return this.flyout_;
};

/**
 * Set the currently selected category.
 * @param {Blockly.Toolbox.Category} item The category to select.
 * @param {boolean=} opt_shouldScroll Whether to scroll to the selected category. Defaults to true.
 */
Blockly.Toolbox.prototype.setSelectedItem = function(item, opt_shouldScroll) {
  if (typeof opt_shouldScroll === 'undefined') {
    opt_shouldScroll = true;
  }
  if (this.selectedItem_) {
    // They selected a different category but one was already open.  Close it.
    this.selectedItem_.setSelected(false);
  }
  this.selectedItem_ = item;
  if (this.selectedItem_ != null) {
    this.selectedItem_.setSelected(true);
    // Scroll flyout to the top of the selected category
    var categoryId = item.id_;
    if (opt_shouldScroll) {
      this.scrollToCategoryById(categoryId);
    }
  }
};

/**
 * Select and scroll to a category by name.
 * @param {string} name The name of the category to select and scroll to.
 */
Blockly.Toolbox.prototype.setSelectedCategoryByName = function(name) {
  this.selectCategoryByName(name);
  this.scrollToCategoryByName(name);
};

/**
 * Select and scroll to a category by id.
 * @param {string} id The id of the category to select and scroll to.
 * @public
 */
Blockly.Toolbox.prototype.setSelectedCategoryById = function(id) {
  this.selectCategoryById(id);
  this.scrollToCategoryById(id);
};

/**
 * Scroll to a category by name.
 * @param {string} name The name of the category to scroll to.
 * @package
 */
Blockly.Toolbox.prototype.scrollToCategoryByName = function(name) {
  var scrollPositions = this.flyout_.categoryScrollPositions;
  for (var i = 0; i < scrollPositions.length; i++) {
    if (name === scrollPositions[i].categoryName) {
      this.scrollFlyoutToPosition(scrollPositions[i].position);
      return;
    }
  }
};

/**
 * Scroll to a category by id.
 * @param {string} id The id of the category to scroll to.
 * @public
 */
Blockly.Toolbox.prototype.scrollToCategoryById = function(id) {
  var scrollPositions = this.flyout_.categoryScrollPositions;
  for (var i = 0; i < scrollPositions.length; i++) {
    if (id === scrollPositions[i].categoryId) {
      this.scrollFlyoutToPosition(scrollPositions[i].position);
      return;
    }
  }
};

/**
 * Scroll {@link this.flyout_} to a position
 * @param {number} position The position that flyout will scroll to
 */
Blockly.Toolbox.prototype.scrollFlyoutToPosition = function(position) {
  if (this.workspace_.options.nonStickyFlyout && this.lastPositionFlyoutScrolledTo_ === position) {
    this.resetScrollToHideConditions();
    this.flyout_.setVisible(false);
    return;
  }
  this.flyout_.setVisible(true);
  this.flyout_.scrollTo(position);
  this.lastPositionFlyoutScrolledTo_ = position;
};

/**
 * Clean up, next click on menu will display the flyout
 */
Blockly.Toolbox.prototype.resetScrollToHideConditions = function() {
  this.lastPositionFlyoutScrolledTo_ = Number.MIN_SAFE_INTEGER;
};

/**
 * Get a category by its index.
 * @param  {number} index The index of the category.
 * @return {Blockly.Toolbox.Category} the category, or null if there are no categories.
 * @package
 */
Blockly.Toolbox.prototype.getCategoryByIndex = function(index) {
  if (!this.categoryMenu_.categories_) return null;
  return this.categoryMenu_.categories_[index];
};

/**
 * Select a category by name.
 * @param {string} name The name of the category to select.
 * @package
 */
Blockly.Toolbox.prototype.selectCategoryByName = function(name) {
  for (var i = 0; i < this.categoryMenu_.categories_.length; i++) {
    var category = this.categoryMenu_.categories_[i];
    if (name === category.name_) {
      this.selectedItem_.setSelected(false);
      this.selectedItem_ = category;
      this.selectedItem_.setSelected(true);
    }
  }
};

/**
 * Select a category by id.
 * @param {string} id The id of the category to select.
 * @package
 */
Blockly.Toolbox.prototype.selectCategoryById = function(id) {
  for (var i = 0; i < this.categoryMenu_.categories_.length; i++) {
    var category = this.categoryMenu_.categories_[i];
    if (id === category.id_) {
      this.selectedItem_.setSelected(false);
      this.selectedItem_ = category;
      this.selectedItem_.setSelected(true);
    }
  }
};

/**
 * Wrapper function for calling setSelectedItem from a touch handler.
 * @param {Blockly.Toolbox.Category} item The category to select.
 * @return {function} A function that can be passed to bindEvent.
 */
Blockly.Toolbox.prototype.setSelectedItemFactory = function(item) {
  var selectedItem = item;
  return function() {
    // 问的是所有工作区：从代码区拖来的积木落在分类条上松手是删除，不是点分类。
    if (!this.workspace_.isDragging() && !Blockly.Gesture.isDraggingAnywhere()) {
      this.setSelectedItem(selectedItem);
      Blockly.Touch.clearTouchIdentifier();
    }
  };
};

/**
 * Get current toolbox workspace
 * @return {Blockly.Workspace} Workspace of current toolbox
 */
Blockly.Toolbox.prototype.getWorkspace = function() {
  return this.workspace_;
};

Blockly.Toolbox.prototype.onMouseEnterMenu = function() {
  if(this.toolboxHeader_.toolboxIsHide_) {
    this.HtmlDiv.classList.remove('collapsed');
    this.HtmlDiv.style.width = this.NORMAL_WIDTH + 'px';
    var that = this;
    setTimeout(function() {
      that.workspace_.recordCachedAreas();
    }, 300);
  }
};

Blockly.Toolbox.prototype.onMouseLeaveToolbox = function() {
  if(this.toolboxHeader_.toolboxIsHide_ && !Blockly.DropDownDiv.onHide_ && !Blockly.WidgetDiv.owner_) {
    this.HtmlDiv.classList.add('collapsed');
    this.HtmlDiv.style.width = this.NO_FLYOUT_WIDTH + 'px';
    var that = this;
    setTimeout(function() {
      that.workspace_.recordCachedAreas();
    }, 300);
  }
};

// Category menu
/**
 * Class for a table of category titles that will control which category is
 * displayed.
 * @param {Blockly.Toolbox} parent The toolbox that owns the category menu.
 * @param {Element} parentHtml The containing html div.
 * @constructor
 */
Blockly.Toolbox.CategoryMenu = function(parent, parentHtml) {
  this.parent_ = parent;
  this.height_ = 0;
  this.parentHtml_ = parentHtml;
  this.createDom();
  this.categories_ = [];
};

/**
 * @return {number} the height of the category menu.
 */
Blockly.Toolbox.CategoryMenu.prototype.getHeight = function() {
  return this.height_;
};

/**
 * Create the DOM for the category menu.
 */
Blockly.Toolbox.CategoryMenu.prototype.createDom = function() {
  this.table = goog.dom.createDom('div', this.parent_.horizontalLayout_ ?
    'scratchCategoryMenuHorizontal' : 'scratchCategoryMenu');
  var parentNode = this.parentHtml_;
  parentNode.insertBefore(this.table, parentNode.children[0]);
};

/**
 * Fill the toolbox with categories and blocks by creating a new
 * {Blockly.Toolbox.Category} for every category tag in the toolbox xml.
 * @param {Node} domTree DOM tree of blocks, or null.
 */
Blockly.Toolbox.CategoryMenu.prototype.populate = function(domTree) {
  if (!domTree) {
    return;
  }

  // Remove old categories
  this.dispose();
  this.createDom();

  var ghostCategories = this.parent_.ghostCaregoryIds_;

  var categories = [];
  // Find actual categories from the DOM tree.
  for (var i = 0, child; child = domTree.childNodes[i]; i++) {
    if (!child.tagName || child.tagName.toUpperCase() != 'CATEGORY') {
      continue;
    }
    try {
      if (ghostCategories && ghostCategories.length > 0) {
        if (ghostCategories.includes(child.getAttribute('id'))) {
          continue;
        }
      }
    } catch (e) {
      console.error('error on processing ghost categories:', e);
    }
    categories.push(child);
  }

  // Create a single column of categories
  for (var i = 0; i < categories.length; i++) {
    var child = categories[i];
    var row = goog.dom.createDom('div', 'scratchCategoryMenuRow');
    this.table.appendChild(row);
    if (child) {
      this.categories_.push(new Blockly.Toolbox.Category(this, row,
          child));
    }
  }
  this.height_ = this.table.offsetHeight;
};

/**
 * Dispose of this Category Menu and all of its children.
 */
Blockly.Toolbox.CategoryMenu.prototype.dispose = function() {
  for (var i = 0, category; category = this.categories_[i]; i++) {
    category.dispose();
  }
  this.categories_ = [];
  if (this.table) {
    goog.dom.removeNode(this.table);
    this.table = null;
  }
};

// Header
/**
 * Place the menu of utility classes
 * @param {Blockly.Toolbox} parent The toolbox that owns the header.
 * @param {Element} parentHtml The containing html div.
 * @constructor
 */
Blockly.Toolbox.Header = function(parent, parentHtml) {
  this.parent_ = parent;
  this.parentHtml_ = parentHtml;
  this.createDom();
};

/**
 * Create the DOM for a header in the toolbox.
 */
Blockly.Toolbox.Header.prototype.createDom = function() {
  this.container_ = goog.dom.createDom('div', 'toolboxHeader');
  this.toolboxIsHide_ = false;
  this.switch_ = goog.dom.createDom('div', 'toolboxSwitchButton');
  this.container_.appendChild(this.switch_);
  this.parentHtml_.insertBefore(this.container_, this.parent_.toolboxBody_);

  Blockly.bindEvent_(this.switch_, 'mouseup', this, this.triggerToolbox);
};

Blockly.Toolbox.Header.prototype.triggerToolbox = function() {
  this.setCollapsed(!this.toolboxIsHide_);
};

/**
 * Collapse the toolbox to its category strip, or open it again.
 *
 * Split out from the button so a host can decide this for itself -- an editor
 * whose palette is a panel the user can resize wants the panel's own width to
 * decide, not a button the user has to remember.
 * @param {boolean} collapsed Whether to show only the categories.
 */
Blockly.Toolbox.Header.prototype.setCollapsed = function(collapsed) {
  if (this.toolboxIsHide_ === collapsed) {
    return;
  }
  this.toolboxIsHide_ = collapsed;
  var palette = this.parent_.workspace_.options.paletteMode;
  if (collapsed) {
    this.parentHtml_.classList.add('collapsed');
    this.parentHtml_.style.width = this.parent_.NO_FLYOUT_WIDTH + 'px';
  } else {
    this.parentHtml_.classList.remove('collapsed');
    // Wide enough for the blocks whatever the panel says: in a narrow panel
    // this is what floats out over the neighbour.
    var div = this.parent_.workspace_.getInjectionDiv &&
        this.parent_.workspace_.getInjectionDiv();
    var given = div && div.clientWidth ? div.clientWidth : 0;
    this.parentHtml_.style.width =
        palette && given > this.parent_.NORMAL_WIDTH ?
            '100%' : (this.parent_.NORMAL_WIDTH + 'px');
  }
  var that = this;
  setTimeout(function() {
    that.parent_.workspace_.recordCachedAreas();
  }, 300);
};

/**
 * @param {boolean} collapsed Whether to show only the categories.
 */
Blockly.Toolbox.prototype.setCollapsed = function(collapsed) {
  if (this.toolboxHeader_) {
    this.toolboxHeader_.setCollapsed(collapsed);
  }
};

/**
 * @return {boolean} Whether only the categories are showing.
 */
Blockly.Toolbox.prototype.isCollapsed = function() {
  return !!(this.toolboxHeader_ && this.toolboxHeader_.toolboxIsHide_);
};

Blockly.Toolbox.Header.prototype.dispose = function() {
  goog.dom.removeNode(this.switch_);
  this.switch_ = null;
  this.container_ = null;
  this.toolboxIsHide_ = null;
};

// Category
/**
 * Class for the data model of a category in the toolbox.
 * @param {Blockly.Toolbox.CategoryMenu} parent The category menu that owns this
 *     category.
 * @param {Element} parentHtml The containing html div.
 * @param {Node} domTree DOM tree of blocks.
 * @constructor
 */
Blockly.Toolbox.Category = function(parent, parentHtml, domTree) {
  this.parent_ = parent;
  this.parentHtml_ = parentHtml;
  this.name_ = domTree.getAttribute('name');
  this.id_ = domTree.getAttribute('id');
  this.setColour(domTree);
  this.custom_ = domTree.getAttribute('custom');
  this.iconURI_ = domTree.getAttribute('iconURI');
  this.showStatusButton_ = domTree.getAttribute('showStatusButton');
  this.warningTipText_ = domTree.getAttribute('warningTipText');
  this.contents_ = [];
  if (!this.custom_) {
    this.parseContents_(domTree);
  }
  this.createDom();
};

/**
 * Dispose of this category and all of its contents.
 */
Blockly.Toolbox.Category.prototype.dispose = function() {
  if (this.item_) {
    goog.dom.removeNode(this.item_);
    this.item = null;
  }
  this.parent_ = null;
  this.parentHtml_ = null;
  this.contents_ = null;
};

/**
 * Used to determine the css classes for the menu item for this category
 * based on its current state.
 * @private
 * @param {boolean=} selected Indication whether the category is currently selected.
 * @return {string} The css class names to be applied, space-separated.
 */
Blockly.Toolbox.Category.prototype.getMenuItemClassName_ = function(selected) {
  var classNames = [
    'scratchCategoryMenuItem',
    'scratchCategoryId-' + this.id_,
  ];
  // 浅色主题下只给内置分类的图标反色；用专用标记，不依赖它们在分类条里的序号
  // （自制积木分类排在第几个并不固定）。
  if (['motion', 'looks', 'sound', 'events', 'control', 'sensing', 'operators',
    'variables', 'lists', 'myBlocks'].indexOf(this.id_) !== -1) {
    classNames.push('scratchCategoryBuiltin');
  }
  if (selected) {
    classNames.push('categorySelected');
  }
  return classNames.join(' ');
};

/**
 * Create the DOM for a category in the toolbox.
 */
Blockly.Toolbox.Category.prototype.createDom = function() {
  var toolbox = this.parent_.parent_;
  this.item_ = goog.dom.createDom('div',
      {'class': this.getMenuItemClassName_()});
  this.label_ = goog.dom.createDom('div',
      {'class': 'scratchCategoryMenuItemLabel'},
      Blockly.utils.replaceMessageReferences(this.name_));
  if (this.iconURI_) {
    this.bubble_ = goog.dom.createDom('div',
        {'class': 'scratchCategoryItemIcon'});
    this.bubble_.style.backgroundImage = 'url(' + this.iconURI_ + ')';
  } else {
    this.bubble_ = goog.dom.createDom('div',
        {'class': 'scratchCategoryItemBubble'});
    this.bubble_.style.backgroundColor = this.colour_;
    this.bubble_.style.borderColor = this.secondaryColour_;
  }
  
  // Built-in categories follow live theme CSS tokens (--g-cat-*) so custom block
  // colors in Theme Studio immediately update the toolbox category bar (#687).
  var catTokenMap = {
    motion: 'motion',
    looks: 'looks',
    sound: 'sounds',
    events: 'event',
    control: 'control',
    sensing: 'sensing',
    operators: 'operators',
    variables: 'data',
    lists: 'data_lists',
    myBlocks: 'more'
  };
  var catToken = catTokenMap[this.id_];
  var liveColour = catToken ? 'var(--g-cat-' + catToken + ', ' + this.colour_ + ')' : this.colour_;
  var liveSecondary = catToken ? 'var(--g-cat-' + catToken + '-2, ' + this.secondaryColour_ + ')' : this.secondaryColour_;
  if (!this.iconURI_ && this.bubble_) {
    this.bubble_.style.backgroundColor = liveColour;
    this.bubble_.style.borderColor = liveSecondary;
  }
  this.item_.setAttribute('style', '--colour: ' + liveColour + ';--secondaryColour: ' + liveSecondary + ';');
  this.item_.appendChild(this.bubble_);
  this.item_.appendChild(this.label_);
  this.parentHtml_.appendChild(this.item_);
  Blockly.bindEvent_(
      this.item_, 'mouseup', toolbox, toolbox.setSelectedItemFactory(this));
};

/**
 * Set the selected state of this category.
 * @param {boolean} selected Whether this category is selected.
 */
Blockly.Toolbox.Category.prototype.setSelected = function(selected) {
  this.item_.className = this.getMenuItemClassName_(selected);
};

/**
 * Set the contents of this category from DOM.
 * @param {Node} domTree DOM tree of blocks.
 * @constructor
 */
Blockly.Toolbox.Category.prototype.parseContents_ = function(domTree) {
  for (var i = 0, child; child = domTree.childNodes[i]; i++) {
    if (!child.tagName) {
      // Skip
      continue;
    }
    switch (child.tagName.toUpperCase()) {
      case 'BLOCK':
      case 'SHADOW':
      case 'LABEL':
      case 'BUTTON':
      case 'SEP':
      case 'TEXT':
        this.contents_.push(child);
        break;
      default:
        break;
    }
  }
};

/**
 * Get the contents of this category.
 * @return {!Array|string} xmlList List of blocks to show, or a string with the
 *     name of a custom category.
 */
Blockly.Toolbox.Category.prototype.getContents = function() {
  return this.custom_ ? this.custom_ : this.contents_;
};

/**
 * Set the colour of the category's background from a DOM node.
 * @param {Node} node DOM node with "colour" and "secondaryColour" attribute.
 *     Colours are a hex string or hue on a colour wheel (0-360).
 */
Blockly.Toolbox.Category.prototype.setColour = function(node) {
  var colour = node.getAttribute('colour');
  var secondaryColour = node.getAttribute('secondaryColour');
  if ((typeof colour == 'string')) {
    if (colour.match(/^#[0-9a-fA-F]{6}$/)) {
      this.colour_ = colour;
    } else {
      this.colour_ = Blockly.hueToRgb(colour);
    }
    if (secondaryColour.match(/^#[0-9a-fA-F]{6}$/)) {
      this.secondaryColour_ = secondaryColour;
    } else {
      this.secondaryColour_ = Blockly.hueToRgb(secondaryColour);
    }
    this.hasColours_ = true;
  } else {
    this.colour_ = '#000000';
    this.secondaryColour_ = '#000000';
  }
};
