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
 * @fileoverview An SVG that floats on top of the workspace.
 * Blocks are moved into this SVG during a drag, improving performance.
 * The entire SVG is translated using css translation instead of SVG so the
 * blocks are never repainted during drag improving performance.
 * @author katelyn@google.com (Katelyn Mann)
 */

'use strict';

goog.provide('Blockly.WorkspaceDragSurfaceSvg');

goog.require('Blockly.utils');

goog.require('goog.asserts');
goog.require('goog.math.Coordinate');


/**
 * Blocks are moved into this SVG during a drag, improving performance.
 * The entire SVG is translated using css transforms instead of SVG so the
 * blocks are never repainted during drag improving performance.
 * @param {!Element} container Containing element.
 * @constructor
 */
Blockly.WorkspaceDragSurfaceSvg = function(container) {
  this.container_ = container;
  this.createDom();
};

/**
 * The SVG drag surface. Set once by Blockly.WorkspaceDragSurfaceSvg.createDom.
 * @type {Element}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.SVG_ = null;

/**
 * HTML wrapper around the surface SVG.  The transform lives here because only
 * an HTML element gets its own compositor layer.
 * @type {Element}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.div_ = null;

/**
 * Static wrapper that clips the surface to the workspace area.
 * @type {Element}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.clip_ = null;

/**
 * Left edge of the clipping window, in pixels.
 * @type {number}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.clipLeft_ = 0;

/**
 * Top edge of the clipping window, in pixels.
 * @type {number}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.clipTop_ = 0;

/**
 * SVG group inside the drag surface that holds blocks while a drag is in
 * progress. Blocks are moved here by the workspace at start of a drag and moved
 * back into the main SVG at the end of a drag.
 *
 * @type {Element}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.dragGroup_ = null;

/**
 * Containing HTML element; parent of the workspace and the drag surface.
 * @type {Element}
 * @private
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.container_ = null;

/**
 * Create the drag surface and inject it into the container.
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.createDom = function() {
  if (this.SVG_) {
    return;  // Already created.
  }

  /**
  * Dom structure when the workspace is being dragged. If there is no drag in
  * progress, the SVG is empty and the wrapper is display: none.
  *
  * <div class="blocklyWsDragSurface" style=transform:translate3d(...)>
  *   <svg class="blocklyWsDragSurfaceSvg blocklyOverflowVisible">
  *     <g class="blocklyBlockCanvas"></g>
  *     <g class="blocklyBubbleCanvas"></g>
  *   </svg>
  * </div>
  *
  * The transform goes on the div rather than on the svg.  Blink only gives a
  * compositor layer to an HTML element: measured on an 8000-block project,
  * transforming the div costs nothing over an idle frame, transforming the svg
  * costs ~7ms, and transforming the canvas <g> in place (what happens without
  * a surface) costs ~40ms because it re-rasterises everything on screen.
  */
  // Two divs: the outer one is static and clips to the workspace area so the
  // parked canvas cannot paint over the toolbox and flyout, the inner one
  // carries the transform and gets the compositor layer.
  this.clip_ = document.createElement('div');
  this.clip_.className = 'blocklyWsDragSurface';
  this.div_ = document.createElement('div');
  this.div_.className = 'blocklyWsDragSurfaceInner';
  this.clip_.appendChild(this.div_);
  this.SVG_ = Blockly.utils.createSvgElement('svg',
      {
        'xmlns': Blockly.SVG_NS,
        'xmlns:html': Blockly.HTML_NS,
        'xmlns:xlink': 'http://www.w3.org/1999/xlink',
        'version': '1.1',
        'class': 'blocklyWsDragSurfaceSvg blocklyOverflowVisible'
      }, null);
  this.div_.appendChild(this.SVG_);
  this.container_.appendChild(this.clip_);
};

/**
 * Position the clipping window over the workspace area, so the parked canvas
 * is clipped exactly where the workspace svg would clip it.
 * @param {number} left Left edge in pixels, i.e. the toolbox width.
 * @param {number} top Top edge in pixels.
 * @param {number} width Width of the visible workspace in pixels.
 * @param {number} height Height of the visible workspace in pixels.
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.setClipWindow = function(
    left, top, width, height) {
  this.clip_.style.left = left + 'px';
  this.clip_.style.top = top + 'px';
  this.clip_.style.width = width + 'px';
  this.clip_.style.height = height + 'px';
  // The canvas is positioned in whole-viewport coordinates, so shift the
  // content back by the clip origin.
  this.clipLeft_ = left;
  this.clipTop_ = top;
};

/**
 * Cut holes in the surface where the workspace's floating controls sit.
 *
 * 平移、滚轮缩放时整块画布搬到这一层上，这一层是工作区 SVG 后面的兄弟节点，而缩放按钮
 * 和垃圾桶画在 SVG 里面 —— 同级比下来积木就压在按钮上（反馈 #343）。跟文字层
 * （text_layer.js 的 updateChromeClip_）同一个办法：在静止的外层 div 上挖洞，不把按钮
 * 搬出 SVG。外层 div 在拖动中不动，按钮也不动，所以一次手势量一次就够。
 * @param {string} holes Path data of the holes, in this surface's own pixels,
 *     wound against the outer rectangle; '' for none.
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.setHoles = function(holes) {
  var w = parseFloat(this.clip_.style.width) || 0;
  var h = parseFloat(this.clip_.style.height) || 0;
  // 没有洞就别留 clip-path：非矩形裁剪会多一个合成节点，平移全靠合成器。
  this.clip_.style.clipPath = holes && w && h ?
      'path("M0,0H' + w + 'V' + h + 'H0Z' + holes + '")' : '';
};

/**
 * Translate the entire drag surface during a drag.
 * We translate the drag surface instead of the blocks inside the surface
 * so that the browser avoids repainting the SVG.
 * Because of this, the drag coordinates must be adjusted by scale.
 * @param {number} x X translation for the entire surface
 * @param {number} y Y translation for the entire surface
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.translateSurface = function(x, y) {
  // This is a work-around to prevent a the blocks from rendering
  // fuzzy while they are being moved on the drag surface.
  var fixedX = x.toFixed(0);
  var fixedY = y.toFixed(0);

  this.clip_.style.display = 'block';
  this.div_.style.transformOrigin = '';
  Blockly.utils.setCssTransform(this.div_,
      'translate3d(' + (fixedX - this.clipLeft_) + 'px, ' +
      (fixedY - this.clipTop_) + 'px, 0px)');
};

/**
 * Show a scale as well as a translation, for previewing a zoom gesture.
 * The origin is the top left so that the caller can express the whole
 * transform as "scale about 0,0 then translate".
 * @param {number} x X translation in pixels.
 * @param {number} y Y translation in pixels.
 * @param {number} factor Scale relative to what the surface was set up with.
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.previewTransform = function(
    x, y, factor) {
  this.clip_.style.display = 'block';
  this.div_.style.transformOrigin = '0 0';
  Blockly.utils.setCssTransform(this.div_,
      'translate3d(' + (x - this.clipLeft_) + 'px, ' +
      (y - this.clipTop_) + 'px, 0px) scale(' + factor + ')');
};

/**
 * Reports the surface translation in scaled workspace coordinates.
 * Use this when finishing a drag to return blocks to the correct position.
 * @return {!goog.math.Coordinate} Current translation of the surface
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.getSurfaceTranslation = function() {
  var xy = Blockly.utils.getRelativeXY(this.div_);
  xy.x += this.clipLeft_;
  xy.y += this.clipTop_;
  return xy;
};

/**
 * Move the blockCanvas and bubbleCanvas out of the surface SVG and on to
 * newSurface.
 * @param {SVGElement} newSurface The element to put the drag surface contents
 *     into.
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.clearAndHide = function(newSurface) {
  if (!newSurface) {
    throw 'Couldn\'t clear and hide the drag surface: missing new surface.';
  }
  var blockCanvas = this.SVG_.childNodes[0];
  var bubbleCanvas = this.SVG_.childNodes[1];
  if (!blockCanvas || !bubbleCanvas ||
      !Blockly.utils.hasClass(blockCanvas, 'blocklyBlockCanvas') ||
      !Blockly.utils.hasClass(bubbleCanvas, 'blocklyBubbleCanvas')) {
    throw 'Couldn\'t clear and hide the drag surface.  A node was missing.';
  }

  // If there is a previous sibling, put the blockCanvas back right afterwards,
  // otherwise insert it as the first child node in newSurface.
  if (this.previousSibling_ != null) {
    Blockly.utils.insertAfter(blockCanvas, this.previousSibling_);
  } else {
    newSurface.insertBefore(blockCanvas, newSurface.firstChild);
  }

  // Reattach the bubble canvas after the blockCanvas.
  Blockly.utils.insertAfter(bubbleCanvas, blockCanvas);
  // Hide the drag surface.
  this.clip_.style.display = 'none';
  this.div_.style.willChange = '';
  this.div_.style.transformOrigin = '';
  goog.asserts.assert(
      this.SVG_.childNodes.length == 0, 'Drag surface was not cleared.');
  Blockly.utils.setCssTransform(this.div_, '');
  this.previousSibling_ = null;
};

/**
 * Set the SVG to have the block canvas and bubble canvas in it and then
 * show the surface.
 * @param {!Element} blockCanvas The block canvas <g> element from the workspace.
 * @param {!Element} bubbleCanvas The <g> element that contains the bubbles.
 * @param {?Element} previousSibling The element to insert the block canvas &
       bubble canvas after when it goes back in the DOM at the end of a drag.
 * @param {number} width The width of the workspace SVG element.
 * @param {number} height The height of the workspace SVG element.
 * @param {number} scale The scale of the workspace being dragged.
 * @package
 */
Blockly.WorkspaceDragSurfaceSvg.prototype.setContentsAndShow = function(
    blockCanvas, bubbleCanvas, previousSibling, width, height, scale) {
  goog.asserts.assert(
      this.SVG_.childNodes.length == 0, 'Already dragging a block.');
  this.previousSibling_ = previousSibling;
  // Make sure the blocks and bubble canvas are scaled appropriately.
  blockCanvas.setAttribute('transform', 'translate(0, 0) scale(' + scale + ')');
  bubbleCanvas.setAttribute(
      'transform', 'translate(0, 0) scale(' + scale + ')');
  this.SVG_.setAttribute('width', width);
  this.SVG_.setAttribute('height', height);
  this.SVG_.appendChild(blockCanvas);
  this.SVG_.appendChild(bubbleCanvas);
  // Ask for a compositor layer up front so the first move of the gesture does
  // not pay for the promotion.
  this.div_.style.willChange = 'transform';
  this.clip_.style.display = 'block';
};
