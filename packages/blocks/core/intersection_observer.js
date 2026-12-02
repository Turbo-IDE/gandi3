'use strict';

goog.provide('Blockly.IntersectionObserver');

Blockly.IntersectionObserver = function(workspace) {
  this.workspace = workspace;
  this.observing = [];
  this.intersectionCheckQueued = false;
  this.checkForIntersections = this.checkForIntersections.bind(this);
};

Blockly.IntersectionObserver.prototype.observe = function(block) {
  var index = this.observing.indexOf(block);
  if (index === -1) {
    this.observing.push(block);
  }
};

Blockly.IntersectionObserver.prototype.unobserve = function(block) {
  var index = this.observing.indexOf(block);
  if (index !== -1) {
    this.observing = this.observing.filter(function(i) {
      return i !== block;
    });
  }
};

Blockly.IntersectionObserver.prototype.dispose = function() {
  this.observing = [];
  this.workspace = null;
};

Blockly.IntersectionObserver.prototype.queueIntersectionCheck = function() {
  if (this.intersectionCheckQueued) {
    return;
  }
  this.intersectionCheckQueued = true;
  /*
   * A flyout waits for the frame; a workspace does not.
   *
   * A microtask runs once per event, and a spun wheel delivers events faster
   * than the screen refreshes -- so the palette was rearranging its document
   * several times per frame, and each time invalidated the layer it is drawn
   * on.  Once per frame is as often as it can possibly matter.
   *
   * The workspace keeps the microtask: its check is what decides whether the
   * blocks under a drag are in the document at all, and that has to have
   * happened before the code that asked for it carries on.
   */
  if (this.workspace && this.workspace.isFlyout &&
      window.requestAnimationFrame) {
    window.requestAnimationFrame(this.checkForIntersections);
    return;
  }
  // Check for intersections on the next microtick
  // Prefer to use the native method when available, otherwise fallback to a Promise-based polyfill
  if (window.queueMicrotask) {
    window.queueMicrotask(this.checkForIntersections);
  } else {
    // eslint-disable-next-line no-undef
    Promise.resolve().then(this.checkForIntersections);
  }
};

/**
 * Below this zoom level block labels are dropped from the DOM.
 *
 * Text is the largest single cost of a frame full of blocks, but dropping it
 * is visible, so the line belongs where the text has stopped being readable
 * rather than where it first costs anything.  Panning 8000 blocks, labels
 * shown versus hidden:
 *
 *     0.60   18.9ms vs 17.2ms   median 16.5
 *     0.46   22.1ms vs 17.9ms   median 16.7
 *     0.35   26.0ms vs 18.3ms   median 19.7
 *     0.25   34.6ms vs 21.1ms   median 26.0
 *
 * At 0.5 this was hiding labels while they were still legible and still
 * running at 60fps -- reported as a bug, reasonably.  At 0.3 a 12pt label
 * renders at under 4pt, and that is also where keeping it starts costing
 * whole frames.  Set to 0 to keep labels at every zoom level.
 * @const
 */
Blockly.IntersectionObserver.TEXT_MIN_SCALE = 0.3;

/**
 * Whether the part of a stack hanging below the viewport is detached.
 * @type {boolean}
 */
Blockly.IntersectionObserver.TAIL_CULL = true;

/**
 * Extra height, in workspace units, kept at each end of the visible part of a
 * stack.  The tail walk can only cut between blocks, so a block straddling the
 * edge of the viewport would otherwise be trimmed and leave a visible gap.
 * Measured: at 96 the bottom row of a long script still went missing, because
 * a cut spans a run of blocks rather than a single one.
 * @type {number}
 */
Blockly.IntersectionObserver.TAIL_CULL_PAD = 240;

/**
 * How much slack to attach at the start of a gesture, as a fraction of the
 * larger viewport dimension.
 *
 * Slack is not free: everything it attaches is content the compositor has to
 * raster and translate.  At 0.3 this more than doubled the document the moment
 * the mouse went down on a viewport full of scripts, which cost more per frame
 * than it saved, so it is deliberately small.
 * @type {number}
 */
Blockly.IntersectionObserver.GESTURE_MARGIN = 0.05;

/**
 * Whether culling pauses while a gesture has the canvas on a compositor layer.
 *
 * Freezing looks attractive, since every attach and detach invalidates that
 * layer, but it only works if enough slack is attached up front to pan into,
 * and on a dense viewport that slack costs more per frame than the churn it
 * avoids.  Sizing the slack towards the direction of travel does not rescue it
 * either: shaking the workspace back and forth reverses direction faster than
 * the attached set can be re-armed, and the canvas goes blank behind the
 * mouse.  Kept as a switch for comparing the two, but off by default.
 * @type {boolean}
 */
Blockly.IntersectionObserver.FREEZE_DURING_GESTURE = false;

/**
 * How much slack a flyout keeps attached, as a multiple of its own height.
 *
 * The trade-off is the opposite way round from the workspace.  A workspace is
 * wide and its viewport can be dense, so slack attaches a great deal of
 * content; a flyout is one narrow column of small blocks, and a screen's worth
 * of slack is a few dozen of them.
 *
 * What it buys is quiet.  Every attach and detach invalidates the compositor
 * layer the palette is drawn on, and the whole palette is rastered again --
 * SVG text and gradients, on the GPU.  Scrolling with a margin of a few pixels
 * crossed a block boundary several times a frame, so the palette was re-
 * rastered several times a frame, and on a real GPU that is enough to saturate
 * it: the editor, the browser and the mouse cursor all go into slow motion,
 * which a headless run never shows because it rasters on the CPU.
 *
 * With a screen of slack either way, a scroll re-arranges the document about
 * once per screenful instead of continuously.
 * @type {number}
 */
Blockly.IntersectionObserver.FLYOUT_MARGIN = 1.0;

/**
 * Whether off-screen stacks are detached at all.  Turning this off restores
 * everything to the document, which is the pre-optimisation behaviour and is
 * useful for comparing the two side by side.
 * @param {boolean} enabled True to detach off-screen stacks.
 */
Blockly.IntersectionObserver.prototype.setEnabled = function(enabled) {
  this.enabled = enabled;
  if (!enabled) {
    for (var i = 0; i < this.observing.length; i++) {
      this.observing[i].setIntersects(true);
      this.observing[i].setLabelsHidden(false);
    }
    var frames = this.workspace && this.workspace.topFrames_;
    for (var f = 0; frames && f < frames.length; f++) {
      if (frames[f].setIntersects) {
        frames[f].setIntersects(true);
      }
    }
  } else {
    this.queueIntersectionCheck();
  }
};

Blockly.IntersectionObserver.prototype.enabled = true;

/**
 * Set while the pre-gesture pass runs.
 * @type {boolean}
 * @private
 */
Blockly.IntersectionObserver.prototype.priming_ = false;

/**
 * Attach a viewport of slack around the visible area, then let the gesture
 * freeze the set.
 * @package
 */
Blockly.IntersectionObserver.prototype.primeForGesture = function() {
  this.priming_ = true;
  try {
    this.checkForIntersections();
  } finally {
    this.priming_ = false;
  }
};

/**
 * Re-apply tail culling to a single stack, ignoring the gesture freeze.
 *
 * Rendering a block has to put a culled stack back together to lay it out.
 * Without this, the first render during a drag leaves the entire script in the
 * layout tree for the rest of the gesture, because the freeze stops the normal
 * pass from trimming it again.
 *
 * @param {!Blockly.BlockSvg} block The top block of the stack.
 * @package
 */
Blockly.IntersectionObserver.prototype.recullStack = function(block) {
  if (!this.workspace || !this.enabled ||
      !Blockly.IntersectionObserver.TAIL_CULL) {
    return;
  }
  var workspace = this.workspace;
  var workspaceScale = workspace.scale;
  var workspaceHeight = workspace.getParentSvg().height.baseVal.value;
  var workspaceWidth = workspace.getParentSvg().width.baseVal.value;
  if (workspace.isDragSurfaceActive_) {
    var canvasPos = workspace.workspaceDragSurface_.getSurfaceTranslation();
    // Keep the slack primeForGesture handed out, so the attached set stays
    // stable for the rest of the gesture instead of thrashing every frame.
    var margin = Math.max(workspaceWidth, workspaceHeight) *
        Blockly.IntersectionObserver.GESTURE_MARGIN;
  } else {
    var canvasPos = Blockly.utils.getRelativeXY(workspace.getCanvas());
    var margin = 12 * workspaceScale;
  }
  var bounds = block.getCachedStackBounds();
  var pad = Blockly.IntersectionObserver.TAIL_CULL_PAD;
  block.setTailCull(
      (-margin - canvasPos.y) / workspaceScale - bounds.y - pad,
      (workspaceHeight + margin - canvasPos.y) / workspaceScale - bounds.y +
          pad);
};

/**
 * Cull, then repaint the labels of whatever is now attached.
 *
 * The repaint lives here rather than in Blockly.WorkspaceSvg.translate because
 * both run on every pan frame, and drawing from both painted the canvas twice
 * a frame -- measured at 2.01 draws a frame, 3.7ms of the 21.6ms frame.
 * Culling runs in a microtask after the translate, so this is still the same
 * frame and the labels do not lag the blocks.
 */
Blockly.IntersectionObserver.prototype.checkForIntersections = function() {
  try {
    this.checkForIntersections_();
  } finally {
    if (this.workspace && this.workspace.textLayer) {
      this.workspace.textLayer.draw();
    }
  }
};

/**
 * @private
 */
Blockly.IntersectionObserver.prototype.checkForIntersections_ = function() {
  this.intersectionCheckQueued = false;

  if (!this.workspace || !this.enabled) {
    return;
  }
  if (Blockly.IntersectionObserver.FREEZE_DURING_GESTURE &&
      this.workspace.isDragSurfaceActive_ && !this.priming_) {
    // The canvas is on a compositor layer, which only pays off while the layer
    // stays put: every attach or detach invalidates it and re-rasterises
    // everything on screen.  Panning hard was doing that dozens of times a
    // frame.  Nothing changes until the gesture settles.
    return;
  }

  var workspace = this.workspace;
  var workspaceScale = workspace.scale;
  var hideLabels =
      workspaceScale < Blockly.IntersectionObserver.TEXT_MIN_SCALE;
  var RTL = workspace.RTL;
  var workspaceHeight = workspace.getParentSvg().height.baseVal.value;
  var workspaceWidth = workspace.getParentSvg().width.baseVal.value;
  if (workspace.isDragSurfaceActive_) {
    // The surface's transform lives on its HTML wrapper, not on its svg.
    var canvasPos = workspace.workspaceDragSurface_.getSurfaceTranslation();
  } else {
    var canvasPos = Blockly.utils.getRelativeXY(workspace.getCanvas());
  }

  // Allow blocks to go slightly offscreen so that effects such as glow do not
  // get cut off.
  //
  // While a gesture is in flight the margin grows to a whole viewport.  The
  // canvas is on a compositor layer then, which only pays off if the layer
  // stays put: every attach and detach invalidates it and re-rasterises
  // everything on screen.  Panning hard was doing that dozens of times a
  // frame.  A viewport of slack means the attached set barely changes during
  // the gesture, and it is trimmed back when the gesture settles.
  var margin = 12 * workspaceScale;
  if (this.workspace.isFlyout) {
    // A screen either way; see FLYOUT_MARGIN.
    margin = workspaceHeight * Blockly.IntersectionObserver.FLYOUT_MARGIN;
  }
  if (this.priming_) {
    // One pass before the gesture freezes, attaching a viewport of slack so a
    // pan does not run straight into blank canvas.
    margin = Math.max(workspaceWidth, workspaceHeight) *
        Blockly.IntersectionObserver.GESTURE_MARGIN;
  }

  for (var i = 0; i < this.observing.length; i++) {
    var block = this.observing[i];
    // Bounds come from a cache keyed on the workspace's geometry generation.
    // Recomputing them walks the whole stack and parses transform attributes
    // out of the DOM, and this loop runs on every scroll and zoom frame.
    var bounds = block.getCachedStackBounds();
    var sizeWidth = bounds.width * workspaceScale;
    var sizeHeight = bounds.height * workspaceScale;
    var origin = canvasPos;
    var posX, posY;
    if (block.beingDragged_) {
      // A dragged stack is drawn on the block drag surface, so the cached
      // bounds -- taken where the drag began -- answer for somewhere it is not.
      // getRelativeToSurfaceXY already adds the surface's translation, so it
      // reports where the stack really is in workspace coordinates and the
      // usual canvas origin still applies.  Taking the surface's own position
      // as the origin instead was wrong by exactly the canvas translation, and
      // trimmed a screen's worth off the top of whatever was being dragged.
      var xy = block.getRelativeToSurfaceXY();
      posX = RTL ? xy.x - bounds.width : xy.x;
      posX *= workspaceScale;
      posY = xy.y * workspaceScale;
    } else {
      posX = bounds.x;
      if (RTL) {
        posX -= bounds.width;
      }
      posX *= workspaceScale;
      posY = bounds.y * workspaceScale;
    }

    var visible = true;
    if (origin.y + posY - margin > workspaceHeight) {
      visible = false;
    } else if (origin.x + posX - margin > workspaceWidth) {
      visible = false;
    } else if (origin.x + posX + sizeWidth + margin < 0) {
      visible = false;
    } else if (origin.y + posY + sizeHeight + margin < 0) {
      visible = false;
    }

    block.setIntersects(visible);
    if (visible) {
      // Trim the tail first: a stack can be taller than the viewport many
      // times over, and label hiding has to run over whatever is left
      // attached afterwards.  bounds.y is the stack's top in workspace units;
      // convert the bottom of the viewport into the same space.
      if (Blockly.IntersectionObserver.TAIL_CULL) {
        // Convert the viewport's top and bottom edges into offsets from the
        // top of this stack, in workspace units.  The walk can only cut on a
        // block boundary, so without a couple of blocks of padding the last
        // partly-visible row at each edge was being trimmed away.
        var pad = Blockly.IntersectionObserver.TAIL_CULL_PAD;
        // posY is the stack's top relative to origin, which is the surface for
        // a dragged stack and the canvas for everything else.
        var stackTop = (origin.y + posY) / workspaceScale;
        block.setTailCull(
            (-margin) / workspaceScale - stackTop - pad,
            (workspaceHeight + margin) / workspaceScale - stackTop + pad);
      } else {
        block.setTailCull(-Infinity, Infinity);
      }
      block.setLabelsHidden(hideLabels);
    }
  }

  this.checkFrames_(canvasPos, margin, workspaceWidth, workspaceHeight,
      workspaceScale);
};

/**
 * Detach the drawing of any frame that is off screen.
 *
 * Frames are counted separately from blocks and in far smaller numbers, so
 * this is a plain loop over the workspace's frames rather than anything
 * kept incrementally.  What it saves is not the rectangle -- one node -- but
 * the foreignObject each frame carries, with a live HTML <input> in it, and
 * the eight resize handles: a dozen laid-out nodes per frame, off screen,
 * every frame of every pan.
 *
 * @param {!goog.math.Coordinate} canvasPos Where the block canvas sits.
 * @param {number} margin Slack round the viewport, in pixels.
 * @param {number} width The viewport's width in pixels.
 * @param {number} height The viewport's height in pixels.
 * @param {number} scale The workspace's scale.
 * @private
 */
Blockly.IntersectionObserver.prototype.checkFrames_ = function(canvasPos,
    margin, width, height, scale) {
  var frames = this.workspace.topFrames_;
  if (!frames || this.workspace.isFlyout) {
    return;
  }
  for (var i = 0; i < frames.length; i++) {
    var frame = frames[i];
    if (!frame.getBoundingRectangle || !frame.setIntersects) {
      continue;
    }
    var box = frame.getBoundingRectangle();
    var x = box.topLeft.x * scale;
    var y = box.topLeft.y * scale;
    var w = (box.bottomRight.x - box.topLeft.x) * scale;
    var h = (box.bottomRight.y - box.topLeft.y) * scale;
    var visible = !(canvasPos.y + y - margin > height ||
        canvasPos.x + x - margin > width ||
        canvasPos.x + x + w + margin < 0 ||
        canvasPos.y + y + h + margin < 0);
    frame.setIntersects(visible);
  }
};
